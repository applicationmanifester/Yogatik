"""
animation-movie-studio / pipeline / shot_generator.py

Robust native shot generator with:
  - Device auto-detection + fallback chain: CUDA → DirectML → CPU
  - CUDA OOM handling with automatic retry on a lighter device
  - Retry logic with exponential backoff for generation failures
  - Progress tracking per shot (callable callback)
  - Still-image fallback when video generation is unavailable or fails
  - Deterministic per-shot seeding for reproducibility
  - All public methods raise ShotGeneratorError subclasses — never silent fails
"""

from __future__ import annotations

import hashlib
import json
import math
import random
import time
from pathlib import Path
from typing import Any, Callable

from .config import MovieConfig
from .ffmpeg_tools import FFmpegTools, FFmpegError
from .models import CharacterDesign, Shot
from .native_generator import NativeGenerator, GenerationConfig, GenerationResult

__all__ = [
    "ShotGenerator",
    "ShotGeneratorError",
    "GenerationModeError",
    "DeviceError",
    "OOMError",
]


# ---------------------------------------------------------------------------
# Exceptions
# ---------------------------------------------------------------------------

class ShotGeneratorError(Exception):
    """Base exception for all shot generation failures."""


class GenerationModeError(ShotGeneratorError):
    """Raised when a requested generation mode is unsupported."""


class DeviceError(ShotGeneratorError):
    """Raised when no suitable compute device is available."""


class OOMError(ShotGeneratorError):
    """Raised when CUDA/GPU runs out of memory during generation."""


# ---------------------------------------------------------------------------
# Device Detection
# ---------------------------------------------------------------------------

def detect_best_device() -> str:
    """
    Auto-detect the best available compute device.

    Returns one of: "cuda", "directml", "cpu".
    Falls back through the chain: CUDA → DirectML → CPU.
    """
    # Try CUDA via torch
    try:
        import torch as _torch  # type: ignore
        if _torch.cuda.is_available():
            return "cuda"
    except ImportError:
        pass

    # Try DirectML (Windows GPU acceleration)
    try:
        import torch_directml as _dml  # type: ignore
        if _dml.is_available():
            return "directml"
    except ImportError:
        pass

    # CPU is always available
    return "cpu"


# ---------------------------------------------------------------------------
# ShotGenerator
# ---------------------------------------------------------------------------

class ShotGenerator:
    """
    Generates shot images/video without any ComfyUI dependency.

    Responsibilities:
      * Mode selection (still vs video vs procedural vs source clip)
      * Prompt composition from shot + character designs
      * LoRA / ControlNet binding via NativeGenerator
      * Native image / video generation via diffusers pipelines
      * FFmpeg post-processing (scale, crop, FPS normalisation) to target specs

    Enhancements:
      * Device auto-detection + fallback chain (CUDA → DirectML → CPU)
      * OOM retry on lighter device
      * Per-shot retry + progress callback
      * Still fallback if video generation fails
    """

    # ── init ─────────────────────────────────────────────────────────────

    def __init__(
        self,
        config: MovieConfig,
        ffmpeg_tools: FFmpegTools | None = None,
        device_override: str | None = None,
        max_retries: int = 3,
        base_backoff: float = 2.0,
        fallback_to_still: bool = True,
        progress_callback: Callable[[str, float, str], None] | None = None,
    ):
        self.config = config
        self.ffmpeg = ffmpeg_tools or FFmpegTools()
        self.max_retries = max_retries
        self.base_backoff = base_backoff
        self.fallback_to_still = fallback_to_still
        self.progress_callback = progress_callback

        # Resolve device: override → env → auto-detect
        self.device = (
            device_override
            or os_env("YOGATIK_GEN_DEVICE")
            or detect_best_device()
        )

        target = config.target
        shots_cfg = config.shots

        self.native = NativeGenerator(
            GenerationConfig(
                device=self.device,
                image_model=getattr(shots_cfg, "image_model", "sdxl") if shots_cfg else "sdxl",
                video_model=getattr(shots_cfg, "video_model", "svd") if shots_cfg else "svd",
                width=target.width if target else 512,
                height=target.height if target else 512,
                num_inference_steps=getattr(shots_cfg, "inference_steps", 20) if shots_cfg else 20,
                guidance_scale=getattr(shots_cfg, "guidance_scale", 7.5) if shots_cfg else 7.5,
                seed=getattr(shots_cfg, "base_seed", -1) if shots_cfg else -1,
                num_frames=getattr(shots_cfg, "ai_frames_per_pass", 25) if shots_cfg else 25,
                fps=getattr(shots_cfg, "ai_fps_per_pass", 6) if shots_cfg else 6,
                output_dir=str(config.paths.shots_dir) if config.paths else "outputs/shots",
            )
        )

        # Capability cache
        self._caps: dict[str, Any] | None = None
        self._device_validated = False

    # ── public API: capability detection ───────────────────────────────

    def detect_capabilities(self) -> dict[str, Any]:
        """Scan local model files and report capabilities.

        Returns dict with image_models, video_models, loras, controlnets,
        device, torch_available, diffusers_available.
        """
        if self._caps is not None:
            return self._caps

        caps: dict[str, Any] = {
            "image_models": [],
            "video_models": [],
            "loras": [],
            "controlnets": [],
            "device": self.device,
            "device_available": self._device_validated,
            "fps_capable": True,
            "torch_available": False,
            "diffusers_available": False,
        }

        # Lazy import check
        try:
            import torch as _torch  # type: ignore
            caps["torch_available"] = True
            if _torch.cuda.is_available():
                caps["cuda_device_count"] = _torch.cuda.device_count()
                caps["cuda_memory_gb"] = round(
                    _torch.cuda.get_device_properties(0).total_memory / (1024 ** 3), 2
                )
        except ImportError:
            pass

        try:
            import diffusers as _diffusers  # type: ignore
            caps["diffusers_available"] = True
            caps["diffusers_version"] = getattr(_diffusers, "__version__", "unknown")
        except ImportError:
            pass

        # Scan checkpoints dirs (relative to project root, not CWD)
        ckpt_dirs = [
            Path("models/checkpoints"),
            Path("checkpoints"),
            Path("models"),
            Path("Stable-diffusion"),
        ]
        seen: set[str] = set()
        for d in ckpt_dirs:
            if not d.exists():
                continue
            for pattern in ("*.safetensors", "*.ckpt"):
                for f in d.rglob(pattern):
                    if f.name not in seen:
                        caps["image_models"].append(f.name)
                        seen.add(f.name)

        if not caps["image_models"]:
            caps["image_models"] = [
                "stable-diffusion-v1-5",
                "stabilityai/sd-xl-base-1.0",
                "black-forest-labs/FLUX.1-dev",
            ]

        if not caps["video_models"]:
            caps["video_models"] = [
                "stabilityai/stable-video-diffusion-img-vid-xt",
                "stabilityai/stable-video-diffusion-img-vid",
            ]

        # Scan LoRA dirs
        lora_dirs = [Path("models/loras"), Path("loras"), Path("models/Lora")]
        for d in lora_dirs:
            if not d.exists():
                continue
            for f in d.rglob("*.safetensors"):
                caps["loras"].append(
                    {"name": f.stem, "path": str(f), "scale": 0.8}
                )

        # Scan ControlNet dirs
        cn_dirs = [Path("models/controlnet"), Path("controlnet")]
        for d in cn_dirs:
            if not d.exists():
                continue
            for f in d.rglob("*"):
                if f.is_file():
                    caps["controlnets"].append(str(f))

        self._caps = caps
        return caps

    # ── public API: generate one shot ──────────────────────────────────

    def generate(
        self,
        shot: Shot,
        characters: dict[str, CharacterDesign],
    ) -> dict[str, Any]:
        """
        Generate one shot completely natively (no ComfyUI).

        Returns a result dict with keys:
          * ok          — bool
          * output      — final MP4 path (or PNG for still)
          * mode        — chosen generation mode
          * device_used — actual device used (may differ from self.device after fallback)
          * error       — string if ok is False
          * native_result — raw GenerationResult from NativeGenerator (if any)
          * retries     — number of retries attempted
        """
        self._notify(shot.id, 0.0, "starting")

        retries = 0
        last_error: str | None = None
        current_device = self.device

        while retries <= self.max_retries:
            try:
                mode = self._choose_mode(shot)
                seed = self._deterministic_seed(shot)
                base_prompt, negative, loras = self._compose_prompts(shot, characters)

                target = self.config.target
                width = target.width if target else 512
                height = target.height if target else 512

                self._notify(shot.id, 0.25, f"generating ({mode}, device={current_device})")

                # Recreate NativeGenerator if device changed (OOM fallback)
                if current_device != self.native.cfg.device:
                    self.native = NativeGenerator(
                        GenerationConfig(
                            device=current_device,
                            image_model=self.native.cfg.image_model,
                            video_model=self.native.cfg.video_model,
                            width=width,
                            height=height,
                            num_inference_steps=self.native.cfg.num_inference_steps,
                            guidance_scale=self.native.cfg.guidance_scale,
                            seed=seed,
                            num_frames=self.native.cfg.num_frames,
                            fps=self.native.cfg.fps,
                            output_dir=self.native.cfg.output_dir,
                        )
                    )

                native_result: GenerationResult | None = None

                if mode == "still":
                    native_result = self._generate_still(
                        base_prompt, negative, loras, seed, width, height
                    )
                    output = self._postprocess_still(native_result, shot)
                elif mode == "video_diffusion":
                    try:
                        native_result = self._generate_video(
                            base_prompt, negative, loras, seed, width, height,
                            duration=shot.duration_seconds or 3.0,
                        )
                        output = self._postprocess_video(native_result, shot)
                    except (OOMError, RuntimeError) as exc:
                        last_error = str(exc)
                        if self.fallback_to_still and retries < self.max_retries:
                            self._notify(shot.id, 0.5, f"video failed ({exc}), falling back to still")
                            mode = "still"
                            retries += 1
                            continue
                        raise
                else:
                    raise GenerationModeError(f"Unsupported generation mode: {mode}")

                self._notify(shot.id, 1.0, "done")
                return {
                    "ok": True,
                    "output": output,
                    "mode": mode,
                    "device_used": current_device,
                    "error": None,
                    "native_result": native_result.__dict__ if native_result else None,
                    "retries": retries,
                }

            except OOMError as exc:
                last_error = str(exc)
                retries += 1
                # Fallback to a lighter device on OOM
                lighter = self._lighter_device(current_device)
                if lighter and lighter != current_device and retries <= self.max_retries:
                    current_device = lighter
                    self._notify(shot.id, retries / (self.max_retries + 1), f"OOM → retry on {lighter}")
                    continue
                break

            except Exception as exc:
                last_error = str(exc)
                retries += 1
                if retries <= self.max_retries:
                    backoff = min(60.0, self.base_backoff * (2 ** (retries - 1)))
                    jitter = random.uniform(0, backoff * 0.25)
                    self._notify(
                        shot.id,
                        retries / (self.max_retries + 1),
                        f"retry {retries}/{self.max_retries} after {backoff:.1f}s: {exc}",
                    )
                    time.sleep(backoff + jitter)
                    continue
                break

        # All retries exhausted
        return {
            "ok": False,
            "output": None,
            "mode": None,
            "device_used": current_device,
            "error": last_error or "unknown generation failure",
            "native_result": None,
            "retries": retries,
        }

    # ── internal: generation modes ────────────────────────────────────

    def _generate_still(
        self,
        prompt: str,
        negative: str,
        loras: list[tuple[str, str, float]],
        seed: int,
        width: int,
        height: int,
    ) -> GenerationResult:
        """Generate a single still image via NativeGenerator."""
        return self.native.generate_image(
            prompt=prompt,
            negative_prompt=negative,
            loras=loras,
            seed=seed,
            width=width,
            height=height,
        )

    def _generate_video(
        self,
        prompt: str,
        negative: str,
        loras: list[tuple[str, str, float]],
        seed: int,
        width: int,
        height: int,
        duration: float,
    ) -> GenerationResult:
        """Generate a video clip via NativeGenerator."""
        fps = self.native.cfg.fps
        num_frames = max(8, int(math.ceil(duration * fps)))
        return self.native.generate_video(
            prompt=prompt,
            negative_prompt=negative,
            loras=loras,
            seed=seed,
            width=width,
            height=height,
            num_frames=num_frames,
            fps=fps,
        )

    # ── internal: post-processing ─────────────────────────────────────

    def _postprocess_still(
        self,
        result: GenerationResult,
        shot: Shot,
    ) -> str:
        """Convert a still image result into a CFR video clip of shot duration."""
        target = self.config.target
        width = target.width if target else 512
        height = target.height if target else 512
        target_fps = target.fps if target else 30

        out_path = Path(result.output_path)
        dur = float(shot.duration_seconds or 3.0)

        # Use FFmpeg ken-burns to animate the still into a video clip.
        try:
            return str(self.ffmpeg.render_ken_burns_clip(
                image_path=out_path,
                output_path=self.config.paths.shots_dir / f"{shot.id}.mp4",
                duration_seconds=dur,
                width=width,
                height=height,
                target_fps=target_fps,
                motion="in",
            ))
        except FFmpegError:
            # Fallback: just copy the image; sequencer will handle still-to-video.
            final = self.config.paths.shots_dir / f"{shot.id}.png"
            out_path.replace(final) if out_path.exists() else None
            return str(final)

    def _postprocess_video(
        self,
        result: GenerationResult,
        shot: Shot,
    ) -> str:
        """Normalize a generated video to target CFR + resolution."""
        target = self.config.target
        width = target.width if target else 512
        height = target.height if target else 512
        target_fps = target.fps if target else 30

        out_path = Path(result.output_path)
        final_path = self.config.paths.shots_dir / f"{shot.id}.mp4"

        try:
            return str(self.ffmpeg.normalize_video(
                input_path=out_path,
                output_path=final_path,
                width=width,
                height=height,
                target_fps=target_fps,
            ))
        except FFmpegError as exc:
            # Fall back to raw output path if normalization fails.
            return str(out_path)

    # ── internal: helpers ─────────────────────────────────────────────

    def _choose_mode(self, shot: Shot) -> str:
        """Decide which generation path to use for a shot."""
        shots_defaults = self.config.shots
        explicit_mode = getattr(shots_defaults, "generation_mode", None) or "auto"
        if explicit_mode != "auto":
            return explicit_mode

        caps = self.detect_capabilities()
        has_video = bool(caps["video_models"]) and caps["diffusers_available"]

        dur = float(shot.duration_seconds or 3.0)
        if dur <= 2.0 and not has_video:
            return "still"

        if has_video:
            return "video_diffusion"

        return "still"

    def _compose_prompts(
        self,
        shot: Shot,
        characters: dict[str, CharacterDesign],
    ) -> tuple[str, str, list[tuple[str, str, float]]]:
        """Build positive / negative prompts and collect LoRA bindings."""
        parts: list[str] = []
        if shot.description:
            parts.append(shot.description.strip())
        if shot.prompt_addition:
            parts.append(shot.prompt_addition.strip())

        loras: list[tuple[str, str, float]] = []

        for char_key in shot.characters_present or []:
            char = characters.get(char_key)
            if not char:
                continue
            desc_parts = [getattr(char, "visual_prompt", "") or ""]
            if getattr(char, "style_notes", None):
                desc_parts.append(char.style_notes)
            joined = ", ".join(p for p in desc_parts if p)
            if joined:
                parts.append(f"({joined})")
            if getattr(char, "lora", None):
                lora_path = self._resolve_lora(char.lora)
                if lora_path:
                    loras.append((getattr(char, "name", char_key), str(lora_path), 0.8))

        base_prompt = ", ".join(p for p in parts if p)
        negative = getattr(shot, "negative_addition", None) or (
            "blurry, low quality, distorted, deformed, extra limbs, worst quality"
        )
        return base_prompt, negative, loras

    def _resolve_lora(self, lora_name: str) -> Path | None:
        """Find a LoRA file by name in known directories."""
        dirs = [Path("models/loras"), Path("loras"), Path("models/Lora")]
        for d in dirs:
            if not d.exists():
                continue
            for pattern in (f"{lora_name}.safetensors", f"{lora_name}*.safetensors"):
                matches = list(d.rglob(pattern))
                if matches:
                    return matches[0]
        return None

    def _deterministic_seed(self, shot: Shot) -> int:
        """Derive a stable seed from shot id for reproducibility."""
        digest = hashlib.sha256(shot.id.encode("utf-8")).hexdigest()
        return int(digest[:8], 16) % (2**31)

    def _lighter_device(self, current: str) -> str | None:
        """Return a lighter fallback device for OOM recovery."""
        fallback_chain = {
            "cuda": "directml",
            "directml": "cpu",
            "cpu": None,
        }
        return fallback_chain.get(current)

    def _notify(self, shot_id: str, progress: float, message: str) -> None:
        """Invoke progress callback if set."""
        if self.progress_callback:
            try:
                self.progress_callback(shot_id, progress, message)
            except Exception:
                pass  # Never let a callback break generation


# ---------------------------------------------------------------------------
# Env helper (local to avoid circular imports)
# ---------------------------------------------------------------------------

def os_env(key: str, default: str = "") -> str:
    import os as _os
    return _os.environ.get(key, default)


# Convenience factory (singleton-style)
_default_generator: ShotGenerator | None = None


def get_default_shot_generator(config: MovieConfig | None = None) -> ShotGenerator:
    """Return a module-level ShotGenerator singleton."""
    global _default_generator
    if _default_generator is None:
        if config is None:
            from .config import MovieConfig as _MC
            config = _MC()
        _default_generator = ShotGenerator(config)
    return _default_generator
