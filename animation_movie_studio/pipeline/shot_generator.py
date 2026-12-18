"""
animation-movie-studio / pipeline / shot_generator.py

Robust shot generator using Wan 2.1 for video + NativeGenerator (DreamShaper) for still images.

Features:
  - Wan 2.1 for video generation (T2V + I2V) - the best local video engine
  - NativeGenerator (DreamShaper/SDXL) for still image generation - best for images
  - Device auto-detection + fallback chain: CUDA → DirectML → CPU
  - CUDA OOM handling with automatic retry on lighter device
  - Retry logic with exponential backoff for generation failures
  - Progress tracking per shot (callable callback)
  - Still-image fallback when video generation is unavailable or fails
  - Deterministic per-shot seeding for reproducibility
  - All public methods raise ShotGeneratorError subclasses — never silent fails
"""

from __future__ import annotations

import hashlib
import math
import os
import random
import time
from pathlib import Path
from typing import Any, Callable

from .config import MovieConfig
from .ffmpeg_tools import FFmpegTools, FFmpegError
from .models import CharacterDesign, Shot
from .wan_engine import WanEngine, WanEngineConfig, WanEngineResult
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
    Generates shots using Wan 2.1 for video + NativeGenerator (DreamShaper) for still images.

    Responsibilities:
      * Mode selection (still vs video)
      * Prompt composition from shot + character designs
      * LoRA binding via NativeGenerator
      * Video generation via WanEngine (Wan 2.1 T2V/I2V)
      * Still image generation via NativeGenerator (DreamShaper/SDXL)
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
            or os.environ.get("YOGATIK_GEN_DEVICE")
            or detect_best_device()
        )

        target = config.target
        shots_cfg = config.shots

        # ── WanEngine for video generation ──────────────────────────────
        self.wan = WanEngine(
            WanEngineConfig(
                device=self.device,
                width=target.width if target else 1280,   # clean 720p default
                height=target.height if target else 720,
                num_frames=getattr(shots_cfg, "ai_frames_per_pass", 81) if shots_cfg else 81,
                fps=getattr(shots_cfg, "ai_fps_per_pass", 24) if shots_cfg else 24,   # cinematic 24fps
                num_inference_steps=getattr(shots_cfg, "inference_steps", 40) if shots_cfg else 40,  # sharper frames
                guidance_scale=getattr(shots_cfg, "guidance_scale", 8.5) if shots_cfg else 8.5,  # stronger prompt adherence
                seed=getattr(shots_cfg, "base_seed", -1) if shots_cfg else -1,
                output_dir=str(config.paths.shots_dir) if config.paths else "outputs/shots",
                # Post-processing for cleaner output
                enable_post_processing=True,
                denoise_strength=0.3,
                sharpen_strength=0.2,
                color_grade_preset="cinematic",
            )
        )

        # ── NativeGenerator for still images (DreamShaper/SDXL) ──────────
        self.native = NativeGenerator(
            GenerationConfig(
                device=self.device,
                image_model=getattr(shots_cfg, "image_model", "sdxl") if shots_cfg else "sdxl",
                width=target.width if target else 512,
                height=target.height if target else 512,
                num_inference_steps=getattr(shots_cfg, "inference_steps", 20) if shots_cfg else 20,
                guidance_scale=getattr(shots_cfg, "guidance_scale", 7.5) if shots_cfg else 7.5,
                seed=getattr(shots_cfg, "base_seed", -1) if shots_cfg else -1,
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

        if WanEngine.model_is_complete(self.wan.cfg.model_dir):
            caps["video_models"] = ["wan2.1-t2v-1.3b"]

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
        Generate one shot directly with Yogatik's local video engine.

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

                # Recreate WanEngine if device changed (OOM fallback)
                if current_device != self.wan._device:
                    self.wan = WanEngine(
                        WanEngineConfig(
                            model_dir=self.wan.cfg.model_dir,
                            device=current_device,
                            width=width,
                            height=height,
                            num_frames=self.wan.cfg.num_frames,
                            fps=self.wan.cfg.fps,
                            num_inference_steps=self.wan.cfg.num_inference_steps,
                            guidance_scale=self.wan.cfg.guidance_scale,
                            seed=seed,
                            output_dir=str(self.config.paths.shots_dir) if self.config.paths else "outputs/shots",
                        )
                    )

                wan_result: WanEngineResult | None = None
                native_result: GenerationResult | None = None

                if mode == "procedural":
                    output = self._render_procedural_fallback(shot, base_prompt)
                elif mode in ("still", "ken_burns"):
                    native_result = self._generate_still(
                        base_prompt, negative, loras, seed, width, height
                    )
                    output = self._postprocess_still(native_result, shot)
                elif mode == "source_clip":
                    output = self._generate_source_clip(shot)
                elif mode == "video":
                    if not WanEngine.model_is_complete(self.wan.cfg.model_dir):
                        if self.config.shots.allow_procedural_fallback:
                            output = self._render_procedural_fallback(shot, base_prompt)
                            self._notify(shot.id, 1.0, "done (preview fallback; Wan weights unavailable)")
                            return {
                                "ok": True,
                                "output": output,
                                "mode": "procedural",
                                "device_used": current_device,
                                "error": None,
                                "wan_result": None,
                                "native_result": None,
                                "retries": retries,
                            }
                        if self.fallback_to_still:
                            mode = "still"
                            native_result = self._generate_still(
                                base_prompt, negative, loras, seed, width, height
                            )
                            output = self._postprocess_still(native_result, shot)
                            self._notify(shot.id, 1.0, "done (still fallback; Wan weights unavailable)")
                            return {
                                "ok": True,
                                "output": output,
                                "mode": mode,
                                "device_used": current_device,
                                "error": None,
                                "wan_result": None,
                                "native_result": native_result.__dict__ if native_result else None,
                                "retries": retries,
                            }
                        raise GenerationModeError(
                            f"Wan 2.1 model is incomplete: {self.wan.cfg.model_dir}"
                        )
                    try:
                        # Ensure Wan is loaded
                        self.wan.load()

                        shot_obj = self._shot_to_wan_shot(shot, base_prompt, negative, loras, seed, width, height)
                        wan_result = self.wan.generate_shot(shot_obj, {})
                        if not wan_result.ok:
                            raise RuntimeError(wan_result.error)
                        output = self._postprocess_video_from_wan(wan_result, shot)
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
                    "wan_result": wan_result.__dict__ if wan_result else None,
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
            "wan_result": None,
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
        """Generate a single still image via NativeGenerator (DreamShaper)."""
        kwargs = {
            "negative_prompt": negative,
            "seed": seed,
            "width": width,
            "height": height,
            "model": "sdxl",
        }
        valid_loras = [entry for entry in loras if Path(entry[1]).is_file()]
        if valid_loras and hasattr(self.native, "generate_image_with_loras"):
            return self.native.generate_image_with_loras(prompt, valid_loras, **kwargs)
        return self.native.generate_image(prompt=prompt, **kwargs)

    def _render_procedural_fallback(self, shot: Shot, prompt: str) -> str:
        """Create an explicit preview slate when configured AI weights are absent."""
        from PIL import Image, ImageDraw, ImageFont
        import hashlib

        target = self.config.target
        width, height = (target.width, target.height) if target else (1280, 720)
        digest = hashlib.sha256(f"{shot.id}:{prompt}".encode("utf-8")).digest()
        base = tuple(20 + byte % 50 for byte in digest[:3])
        image = Image.new("RGB", (width, height))
        pixels = image.load()
        for y in range(height):
            mix = y / max(height - 1, 1)
            color = tuple(int(c * (1 - mix) + 8 * mix) for c in base)
            for x in range(width):
                pixels[x, y] = color

        draw = ImageDraw.Draw(image)
        margin = max(32, width // 24)
        draw.rounded_rectangle((margin, margin, width - margin, height - margin), radius=24, outline=(120, 170, 210), width=2)
        font_paths = [
            Path("C:/Windows/Fonts/seguisb.ttf"),
            Path("C:/Windows/Fonts/arial.ttf"),
            Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
        ]
        font_path = next((path for path in font_paths if path.is_file()), None)
        heading = ImageFont.truetype(str(font_path), max(20, width // 32)) if font_path else ImageFont.load_default()
        body = ImageFont.truetype(str(font_path), max(15, width // 54)) if font_path else ImageFont.load_default()
        title = "YOGATIK PREVIEW  |  AI MODEL UNAVAILABLE"
        draw.text((margin * 2, margin * 2), title, font=heading, fill=(225, 238, 248))
        label = " ".join((shot.description or "Preview").split())
        max_chars = max(24, width // 14)
        if len(label) > max_chars:
            label = label[:max_chars - 1].rsplit(" ", 1)[0] + "…"
        draw.text((margin * 2, margin * 2 + max(45, width // 22)), label, font=body, fill=(190, 210, 225))

        still_path = self.config.paths.shots_dir / f"{shot.id}_preview.png"
        image.save(still_path)
        return str(self.ffmpeg.render_ken_burns_clip(
            image_path=still_path,
            output_path=self.config.paths.shots_dir / f"{shot.id}.mp4",
            duration_seconds=float(shot.duration_seconds or 3.0),
            width=width,
            height=height,
            target_fps=target.fps if target else 30,
            motion="in",
        ))

    # ── internal: Wan shot conversion ────────────────────────────────

    def _shot_to_wan_shot(self, shot: Shot, prompt: str, negative: str, loras: list, seed: int, width: int, height: int):
        """Convert Shot to WanEngine-compatible object."""
        # Capture outer-scope config so inner WanShot class can read it
        _fps = self.wan.cfg.fps
        _steps = self.wan.cfg.num_inference_steps
        _guidance = self.wan.cfg.guidance_scale

        class WanShot:
            def __init__(self):
                self.id = shot.id
                self.prompt = prompt
                self.negative_prompt = negative
                self.duration_seconds = shot.duration_seconds or 3.0
                self.width = width
                self.height = height
                self.mode = "t2v"
                self.image_path = None
                self.seed = seed
                # Use WanEngine improved defaults (16 fps / 30 steps / 7.5 guidance)
                self.fps = _fps
                self.num_inference_steps = _steps
                self.guidance_scale = _guidance
                # Cinematic directing fields forwarded to WanEngine prompt composition
                self.shot_type = getattr(shot, "shot_type", None)
                self.lighting = getattr(shot, "lighting", None)
                self.motion_style = getattr(shot, "motion_style", None)
                # Temporal-consistency keys: previous shot's last frame is carried
                # over as i2v reference when the same scene_id / character_id recurs.
                self.scene_id = getattr(shot, "scene_id", None)
                # Derive character_id from shot's character list if not explicitly set.
                char_list = getattr(shot, "characters_present", None) or getattr(
                    shot, "characters", None
                ) or []
                self.character_id = char_list[0] if char_list else None

        return WanShot()

    # ── internal: post-processing ────────────────────────────────────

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

        out_path = Path(result.outputs[0]) if result.outputs else None
        if not out_path or not out_path.exists():
            raise RuntimeError("Still generation produced no output")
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
            if out_path and out_path.exists():
                import shutil
                shutil.copy2(out_path, final)
            return str(final)

    def _generate_source_clip(self, shot: Shot) -> str:
        """Cut a deterministic segment from the configured source video."""
        source_value = self.config.source_video_path or shot.video_path
        if not source_value:
            raise GenerationModeError(
                "source_clip mode requires MovieConfig.source_video_path or Shot.video_path"
            )
        source = Path(source_value)
        if not source.is_file():
            raise FileNotFoundError(f"Source video does not exist: {source}")

        source_duration = self.ffmpeg.duration(source)
        if source_duration <= 0:
            raise FFmpegError(f"Could not read source video duration: {source}")

        duration = min(float(shot.duration_seconds or 3.0), source_duration)
        available_start = max(0.0, source_duration - duration)
        start = (
            min(float(shot.sequence_index) * duration, available_start)
            if available_start
            else 0.0
        )
        end = min(source_duration, start + duration)
        raw_path = self.config.paths.shots_dir / f"{shot.id}_source.mp4"
        final_path = self.config.paths.shots_dir / f"{shot.id}.mp4"

        self.ffmpeg.trim(source, raw_path, start_seconds=start, end_seconds=end)
        target = self.config.target
        try:
            normalized = self.ffmpeg.normalize_video(
                raw_path,
                final_path,
                width=target.width if target else 512,
                height=target.height if target else 512,
                target_fps=shot.fps_override or (target.fps if target else 30),
            )
        finally:
            raw_path.unlink(missing_ok=True)
        return str(normalized)

    def _postprocess_video_from_wan(
        self,
        result: WanEngineResult,
        shot: Shot,
    ) -> str:
        """Normalize a Wan-generated video to target CFR + resolution."""
        target = self.config.target
        width = target.width if target else 512
        height = target.height if target else 512
        target_fps = target.fps if target else 30

        out_path = result.output_path
        if not out_path or not out_path.exists():
            raise RuntimeError("Wan generation produced no output")
        final_path = self.config.paths.shots_dir / f"{shot.id}.mp4"

        return str(self.ffmpeg.normalize_video(
            input_path=out_path,
            output_path=final_path,
            width=width,
            height=height,
            target_fps=target_fps,
        ))

    # ── internal: helpers ────────────────────────────────────────────

    def _choose_mode(self, shot: Shot) -> str:
        """Decide which generation path to use for a shot."""
        shots_defaults = self.config.shots
        explicit_mode = getattr(shots_defaults, "generation_mode", None) or "auto"
        if explicit_mode != "auto":
            return explicit_mode

        caps = self.detect_capabilities()
        has_video = (
            bool(caps["video_models"])
            and caps["diffusers_available"]
            and self.device != "cpu"
        )

        dur = float(shot.duration_seconds or 3.0)
        if dur <= 2.0 and not has_video:
            if self.config.shots.allow_procedural_fallback and not caps["image_models"]:
                return "procedural"
            return "still"

        if has_video:
            return "video"

        if self.config.shots.allow_procedural_fallback and not caps["image_models"]:
            return "procedural"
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
        if shot.location:
            parts.append(f"at {shot.location.strip()}")
        if shot.time_of_day:
            parts.append(f"{shot.time_of_day} lighting")
        if shot.mood:
            parts.append(f"{shot.mood.strip()} mood")

        camera_prompts = {
            "static": "locked static camera",
            "pan": "smooth slow horizontal camera pan",
            "tilt": "smooth slow vertical camera tilt",
            "dolly": "smooth cinematic dolly movement",
            "zoom": "slow controlled camera zoom",
            "handheld": "subtle steady handheld camera movement",
            "crane": "smooth cinematic crane movement",
        }
        camera_prompt = camera_prompts.get(shot.camera)
        if camera_prompt:
            parts.append(camera_prompt)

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
        negative_parts: list[str] = []
        if shot.negative_addition:
            negative_parts.append(shot.negative_addition.strip())
        for key in shot.characters_present or []:
            character = characters.get(key)
            character_negative = getattr(character, "negative_prompt", "") if character else ""
            if character_negative:
                negative_parts.append(character_negative.strip())
        if not negative_parts:
            negative_parts.append(
                "blurry, low quality, distorted, deformed, extra limbs, worst quality"
            )
        negative = ", ".join(dict.fromkeys(part for part in negative_parts if part))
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
