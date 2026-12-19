"""
animation-movie-studio / pipeline / wan_engine.py

Wan 2.1-only video engine — the single best local video generator in this stack.
Replaces ShotGenerator + UnifiedVideoEngine backend switching.

Wan-only local generation; no alternate temporal or still-image fallback.
If Wan cannot produce video, it raises — no silent degradation to inferior backends.
"""

from __future__ import annotations

import hashlib
import json
import logging
from pathlib import Path
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional

logger = logging.getLogger(__name__)

from .air_llm_video import Wan2V1VideoGenerator, WanVideoResult

DEFAULT_WAN_MODEL_DIR = (
    Path(__file__).resolve().parents[1] / "models" / "wan2.1-t2v-1.3b"
)


@dataclass
class WanEngineConfig:
    """Configuration for the Wan-only engine."""

    model_dir: str | Path = field(default_factory=lambda: DEFAULT_WAN_MODEL_DIR)
    device: str = "auto"          # auto | cuda | directml | cpu
    dtype: str = "auto"           # auto | fp16 | fp32 | bf16 | None (let torch decide)
    width: int = 1280             # clean 720p default (was 832x480)
    height: int = 720
    num_frames: int = 81
    fps: int = 24                 # cinematic 24fps default (was 16)
    num_inference_steps: int = 40 # more steps = sharper frames (was 30)
    guidance_scale: float = 8.5   # stronger prompt adherence (was 7.5)
    seed: Optional[int] = None
    output_dir: str | Path = "outputs/wan"
    crf: int = 16                 # higher quality (was 18)
    preset: str = "slow"          # slower encoder preset = better compression (was medium)
    max_retries: int = 3
    # Temporal consistency: reuse previous shot's last frame as i2v reference
    enable_i2v_consistency: bool = True
    # Cinematic prompt enrichment
    enable_cinematic_prompting: bool = True
    # Motion bucket hint for Wan (0-255); higher = more motion
    motion_bucket_id: int = 140   # slightly more motion for natural movement
    # Post-processing for cleaner output
    enable_post_processing: bool = True   # denoise + sharpen + color grade
    denoise_strength: float = 0.3         # light denoise to reduce compression grain
    sharpen_strength: float = 0.2         # subtle sharpen for edge clarity
    enable_upscale: bool = False          # 2x upscale to 1080p/4K when desired
    upscale_factor: int = 2               # 2x upscale multiplier
    color_grade_preset: str | None = None # e.g. "cinematic", "warm", "cool", "vibrant", "muted"


@dataclass
class WanEngineResult:
    """Result from generating a shot."""

    ok: bool = False
    output_path: Optional[Path] = None
    mode: str = ""                    # "t2v" or "i2v"
    device_used: str = ""
    error: Optional[str] = None
    retries: int = 0
    generation_time_sec: float = 0.0
    peak_vram_mb: float = 0.0
    fps: int = 24
    frames_count: int = 0
    prompt: str = ""
    metadata: dict[str, Any] = field(default_factory=dict)


class WanEngine:
    """
    Wan 2.1 text-to-video / image-to-video engine.

    This is the ONLY video backend kept in the stack. It replaces the old
    ShotGenerator (NativeGenerator + still fallback) and UnifiedVideoEngine
    (AnimateDiff and SVD switching).

    Usage:
        engine = WanEngine(WanEngineConfig())
        engine.load()
        result = engine.generate_shot(shot, characters)
    """

    def __init__(self, config: WanEngineConfig | None = None):
        self.cfg = config or WanEngineConfig()
        self.cfg.output_dir = Path(self.cfg.output_dir)
        self.cfg.output_dir.mkdir(parents=True, exist_ok=True)

        self._device = self._detect_device(self.cfg.device)
        self._wan: Optional[Wan2V1VideoGenerator] = None
        self._loaded = False

        # Optional progress callback: on_progress(shot_id, progress_float, status_str)
        self.on_progress: Optional[Any] = None

        # Temporal consistency: last generated frame (path) per scene/character for i2v carryover
        self._last_reference_frame: dict[str, Path] = {}
        self._last_shot_size: Optional[tuple[int, int]] = None

    # ── device detection ──────────────────────────────────────────────

    @staticmethod
    def _detect_device(preferred: str) -> str:
        """Auto-detect the best available device: CUDA → DirectML → CPU."""
        if preferred != "auto":
            return preferred

        try:
            import torch

            if torch.cuda.is_available():
                return "cuda"
        except Exception:
            pass

        try:
            import torch_directml  # type: ignore

            return "directml"
        except Exception:
            pass

        return "cpu"

    @property
    def device(self) -> str:
        return self._device

    @staticmethod
    def model_is_complete(model_dir: str | Path) -> bool:
        """Check required configs and every checkpoint shard before model load."""
        root = Path(model_dir)
        required_configs = (
            "model_index.json",
            "scheduler/scheduler_config.json",
            "text_encoder/config.json",
            "tokenizer/tokenizer.json",
            "transformer/config.json",
            "vae/config.json",
        )
        if any(not (root / item).is_file() for item in required_configs):
            return False

        def weights_complete(index_path: Path, weights_dir: Path) -> bool:
            if index_path.is_file():
                try:
                    weight_map = json.loads(index_path.read_text(encoding="utf-8"))["weight_map"]
                    shards = set(weight_map.values())
                    return bool(shards) and all((weights_dir / shard).is_file() for shard in shards)
                except (OSError, ValueError, KeyError, TypeError):
                    return False
            return any(
                file.is_file()
                for pattern in ("*.safetensors", "*.bin", "*.pt")
                for file in weights_dir.glob(pattern)
            )

        return (
            weights_complete(
                root / "transformer" / "diffusion_pytorch_model.safetensors.index.json",
                root / "transformer",
            )
            and weights_complete(
                root / "text_encoder" / "model.safetensors.index.json",
                root / "text_encoder",
            )
            and weights_complete(
                root / "vae" / "diffusion_pytorch_model.safetensors.index.json",
                root / "vae",
            )
        )

    # ── pipeline loading ──────────────────────────────────────────────

    def load(self) -> None:
        """Load the Wan 2.1 T2V/I2V pipeline into memory."""
        if self._loaded and self._wan is not None:
            return

        if not self.model_is_complete(self.cfg.model_dir):
            raise FileNotFoundError(
                f"Wan 2.1 checkpoint files are missing under {self.cfg.model_dir}"
            )

        logger.info("Loading Wan 2.1 on device=%s ...", self._device)

        dtype_map: dict[str, Optional[Any]] | None = None
        try:
            import torch as _torch

            dtype_map = {
                "fp16": _torch.float16,
                "fp32": _torch.float32,
                "bf16": _torch.bfloat16,
            }
        except Exception:
            dtype_map = None

        resolved_dtype: Optional[Any] = None
        if self.cfg.dtype != "auto" and dtype_map is not None:
            resolved_dtype = dtype_map.get(self.cfg.dtype)

        self._wan = Wan2V1VideoGenerator(
            model_dir=str(self.cfg.model_dir),
            device=self._device,
            dtype=resolved_dtype,
        )
        self._wan.load()
        self._loaded = True
        logger.info("Wan 2.1 loaded successfully on %s", self._device)

    def unload(self) -> None:
        """Release the pipeline and free VRAM/RAM."""
        if self._wan is not None:
            try:
                unload_fn = getattr(self._wan, "unload", None)
                if unload_fn is not None:
                    unload_fn()
            except Exception as exc:
                logger.debug("Wan unload warning: %s", exc)
        self._wan = None
        self._loaded = False

        try:
            import torch as _torch

            if _torch.cuda.is_available():
                _torch.cuda.empty_cache()
        except Exception:
            pass

    # ── public API: generate one shot ─────────────────────────────────

    def generate_shot(
        self,
        shot: Any,
        characters: dict[str, Any] | None = None,
    ) -> WanEngineResult:
        """
        Generate one shot completely via Wan 2.1.

        Parameters
        ----------
        shot : Any
            Shot-like object with attributes: id, prompt, negative_prompt,
            duration_seconds, width, height, mode ("t2v" or "i2v"),
            image_path (for i2v), seed.
        characters : dict[str, Any], optional
            Character designs (used to enrich the prompt).

        Returns
        -------
        WanEngineResult
            Result with output_path pointing to the final MP4.
        """
        start_time = time.time()
        shot_id = getattr(shot, "id", None) or str(uuid.uuid4())
        characters = characters or {}

        self._notify(shot_id, 0.0, "starting")

        # Compose prompt from shot + characters
        prompt = self._compose_prompt(shot, characters)
        negative_prompt = self._compose_negative_prompt(shot)

        # Resolve dimensions and generation params from shot overrides or config
        width = int(getattr(shot, "width", None) or self.cfg.width)
        height = int(getattr(shot, "height", None) or self.cfg.height)
        num_frames = int(getattr(shot, "num_frames", None) or self.cfg.num_frames)
        fps = int(getattr(shot, "fps", None) or self.cfg.fps)
        steps = int(getattr(shot, "num_inference_steps", None) or self.cfg.num_inference_steps)
        guidance = float(getattr(shot, "guidance_scale", None) or self.cfg.guidance_scale)

        # Resolve seed — deterministic per shot if not provided explicitly
        seed = getattr(shot, "seed", None)
        if seed is None and self.cfg.seed is not None:
            seed = self.cfg.seed
        if seed is None:
            seed = self._deterministic_seed(str(shot_id))

        mode = getattr(shot, "mode", None) or "t2v"

        # ── temporal consistency: carry over previous frame as i2v reference ──
        ref_key = getattr(shot, "scene_id", None) or getattr(shot, "character_id", None) or str(shot_id)
        if (
            self.cfg.enable_i2v_consistency
            and mode == "t2v"
            and ref_key in self._last_reference_frame
        ):
            mode = "i2v"
            shot.image_path = self._last_reference_frame[ref_key]
            logger.info(
                "Shot %s: switching to i2v using reference frame %s",
                shot_id,
                shot.image_path,
            )

        retries = 0
        last_error: Optional[str] = None

        while retries <= self.cfg.max_retries:
            try:
                if not self._loaded:
                    self.load()

                self._notify(
                    shot_id,
                    0.25,
                    f"generating ({mode}, device={self._device})",
                )

                if mode == "i2v":
                    image_path = getattr(shot, "image_path", None)
                    if not image_path:
                        raise ValueError("i2v mode requires shot.image_path")
                    result: WanVideoResult = self._generate_i2v(
                        prompt=prompt,
                        negative_prompt=negative_prompt,
                        image_path=str(image_path),
                        width=width,
                        height=height,
                        num_frames=num_frames,
                        fps=fps,
                        steps=steps,
                        guidance=guidance,
                        seed=int(seed),
                    )
                else:
                    result = self._generate_t2v(
                        prompt=prompt,
                        negative_prompt=negative_prompt,
                        width=width,
                        height=height,
                        num_frames=num_frames,
                        fps=fps,
                        steps=steps,
                        guidance=guidance,
                        seed=int(seed),
                    )

                # Save to MP4 via Wan's built-in exporter (imageio-ffmpeg or ffmpeg CLI)
                output_path = (
                    self.cfg.output_dir
                    / f"{shot_id}_{mode}_{uuid.uuid4().hex[:8]}.mp4"
                )
                saved_path = Wan2V1VideoGenerator.save_video(
                    frames=result.frames,
                    output_path=output_path,
                    fps=int(result.fps or fps),
                )

                # ── post-process for cleaner output (denoise, sharpen, color grade, upscale) ──
                if self.cfg.enable_post_processing:
                    try:
                        processed_path = self._post_process_video(
                            input_path=saved_path,
                            shot_id=shot_id,
                            upscale=self.cfg.enable_upscale,
                            upscale_factor=self.cfg.upscale_factor,
                            denoise_strength=self.cfg.denoise_strength,
                            sharpen_strength=self.cfg.sharpen_strength,
                            color_grade=self.cfg.color_grade_preset,
                        )
                        if processed_path and processed_path != saved_path:
                            saved_path = processed_path
                            logger.info(
                                "Shot %s: post-processed video saved to %s",
                                shot_id,
                                saved_path,
                            )
                    except Exception as _pp_exc:
                        logger.warning(
                            "Shot %s: post-processing failed, using raw output: %s",
                            shot_id,
                            _pp_exc,
                        )

                # ── persist last frame as reference for i2v temporal consistency ──
                try:
                    from PIL import Image as _PILImage
                    import numpy as _np

                    last_frame = result.frames[-1]
                    arr = _np.asarray(last_frame)
                    if arr.dtype != _np.uint8:
                        arr = (_np.clip(arr, 0, 1) * 255).astype(_np.uint8)
                    ref_img = _PILImage.fromarray(arr)
                    ref_dir = Path(self.cfg.output_dir) / "references"
                    ref_dir.mkdir(parents=True, exist_ok=True)
                    ref_path = ref_dir / f"{shot_id}_ref.png"
                    ref_img.save(ref_path)
                    self._last_reference_frame[ref_key] = ref_path
                    self._last_shot_size = (int(result.size[0]) if result.size else width,
                                            int(result.size[1]) if result.size else height)
                except Exception as _ref_exc:
                    logger.debug("Could not persist reference frame for %s: %s", shot_id, _ref_exc)

                elapsed = time.time() - start_time
                self._notify(shot_id, 1.0, "done")

                return WanEngineResult(
                    ok=True,
                    output_path=saved_path,
                    mode=mode,
                    device_used=self._device,
                    error=None,
                    retries=retries,
                    generation_time_sec=elapsed,
                    fps=int(result.fps or fps),
                    frames_count=len(result.frames),
                    prompt=prompt,
                    metadata={
                        "model": result.model or "wan-2.1",
                        "size": list(result.size) if result.size else [width, height],
                        "steps": steps,
                        "guidance": guidance,
                        "seed": int(seed),
                        "crf": self.cfg.crf,
                    },
                )

            except Exception as exc:
                last_error = str(exc)
                retries += 1
                if retries <= self.cfg.max_retries:
                    backoff = min(float(2 ** retries), 30.0)
                    logger.warning(
                        "Wan shot %s failed (retry %d/%d after %.1fs): %s",
                        shot_id,
                        retries,
                        self.cfg.max_retries,
                        backoff,
                        exc,
                    )
                    self._notify(
                        shot_id,
                        0.5,
                        f"retry {retries}/{self.cfg.max_retries}: {exc}",
                    )
                    time.sleep(backoff)
                else:
                    break

        elapsed = time.time() - start_time
        return WanEngineResult(
            ok=False,
            output_path=None,
            mode=mode,
            device_used=self._device,
            error=last_error or "unknown generation failure",
            retries=retries,
            generation_time_sec=elapsed,
            fps=fps,
            prompt=prompt,
            metadata={"crf": self.cfg.crf},
        )

    # ── internal: generation modes ────────────────────────────────

    def _generate_t2v(
        self,
        prompt: str,
        negative_prompt: str,
        width: int,
        height: int,
        num_frames: int,
        fps: int,
        steps: int,
        guidance: float,
        seed: int,
    ) -> WanVideoResult:
        assert self._wan is not None, "Wan pipeline not loaded"
        return self._wan.generate_t2v(
            prompt=prompt,
            negative_prompt=negative_prompt,
            width=width,
            height=height,
            num_frames=num_frames,
            fps=fps,
            num_inference_steps=steps,
            guidance_scale=guidance,
            seed=seed,
        )

    def _generate_i2v(
        self,
        prompt: str,
        negative_prompt: str,
        image_path: str | Path,
        width: int,
        height: int,
        num_frames: int,
        fps: int,
        steps: int,
        guidance: float,
        seed: int,
    ) -> WanVideoResult:
        assert self._wan is not None, "Wan pipeline not loaded"
        return self._wan.generate_i2v(
            image_path=str(image_path),
            prompt=prompt,
            negative_prompt=negative_prompt,
            width=width,
            height=height,
            num_frames=num_frames,
            fps=fps,
            num_inference_steps=steps,
            guidance_scale=guidance,
            seed=seed,
        )

    # ── helpers ──────────────────────────────────────────────────────

    def _compose_prompt(self, shot: Any, characters: dict[str, Any]) -> str:
        base = getattr(shot, "prompt", "") or getattr(shot, "description", "") or ""
        if not base.strip():
            base = "A cinematic scene"

        # Enrich with character descriptions if available
        char_details: list[str] = []
        for char_id, design in (characters or {}).items():
            if isinstance(design, dict):
                name = design.get("name", char_id)
                desc = design.get("visual_prompt") or design.get("visual_description", "")
                style = design.get("style_notes", "")
            else:
                name = getattr(design, "name", char_id)
                desc = getattr(design, "visual_prompt", "")
                style = getattr(design, "style_notes", "")
            details = ", ".join(part for part in (str(desc).strip(), str(style).strip()) if part)
            fragment = f"{name}: {details}" if details else str(name)
            if fragment.lower() not in base.lower():
                char_details.append(fragment)

        if char_details:
            base += ". Characters: " + "; ".join(char_details)

        # ── cinematic enrichment (only when enabled) ─────────────────
        if self.cfg.enable_cinematic_prompting:
            shot_type = getattr(shot, "shot_type", None) or ""
            camera_move = getattr(shot, "camera_move", None) or getattr(shot, "camera", None) or ""
            lighting = getattr(shot, "lighting", None) or ""
            motion_style = getattr(shot, "motion_style", None) or ""

            # Derive lighting from time_of_day / location when not explicitly set
            if not lighting:
                tod = getattr(shot, "time_of_day", None) or ""
                loc = getattr(shot, "location", None) or ""
                mood = getattr(shot, "mood", None) or ""
                derived = ", ".join(p for p in (tod, loc, mood) if p)
                if derived:
                    lighting = derived

            enrich_parts: list[str] = []
            if shot_type:
                enrich_parts.append(f"Shot type: {shot_type}.")
            if camera_move:
                enrich_parts.append(f"Camera movement: {camera_move}.")
            if lighting:
                enrich_parts.append(f"Lighting/setting: {lighting}.")
            if motion_style:
                enrich_parts.append(f"Motion style: {motion_style}.")

            # Additional free-form prompt addition carried on the shot
            addition = getattr(shot, "prompt_addition", None) or ""
            if addition:
                enrich_parts.append(addition.rstrip(".") + ".")

            # Quality / stability modifiers that work well with Wan 2.1
            enrich_parts.append(
                "High quality, smooth temporal motion, consistent character appearance, "
                "stable framing, cinematic film grain."
            )

            if enrich_parts:
                base = base.rstrip() + " " + " ".join(enrich_parts)

        return base.strip()

    def _compose_negative_prompt(self, shot: Any) -> str:
        """Build a strong negative prompt to suppress common Wan 2.1 artifacts."""
        user_neg = getattr(shot, "negative_addition", "") or getattr(shot, "negative_prompt", "") or ""
        base_neg = (
            "morphing, distorted face, extra limbs, flickering, jittery camera, "
            "shaky video, morphing objects, warping, melting, duplicate characters, "
            "blurry low resolution, deformed hands, missing limbs, inconsistent "
            "character design, sudden scene changes, floating objects, low frame rate "
            "stutter, compress artifacts, watermark, text overlay"
        )
        parts = [p for p in [user_neg.strip(), base_neg] if p and p.strip()]
        return "; ".join(parts)

    def _post_process_video(
        self,
        input_path: str | Path,
        shot_id: str,
        upscale: bool = False,
        upscale_factor: int = 2,
        denoise_strength: float = 0.3,
        sharpen_strength: float = 0.2,
        color_grade: Optional[str] = None,
    ) -> str | Path:
        """Apply ffmpeg post-processing filters for cleaner video output.

        Pipeline: denoise (hqdn3d) → sharpen (unsharp) → color grade → optional upscale.
        Output is written next to the input with a '.clean' suffix; returns the new path
        (or input path unchanged if ffmpeg is unavailable or processing fails).
        """
        from pathlib import Path as _Path
        import shutil

        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            return input_path

        inp = _Path(input_path)
        out = inp.with_stem(inp.stem + ".clean")

        # Build filter chain
        filters: list[str] = []

        # 1. Denoise — reduce compression grain / temporal noise
        if denoise_strength > 0:
            # hqdn3d spatial + temporal strength; map 0-1 to reasonable filter values
            spat = max(1.0, 1.0 + denoise_strength * 2.0)
            temp = max(1.0, 1.0 + denoise_strength * 1.5)
            filters.append(f"hqdn3d={spat:.2f}:{temp:.2f}")

        # 2. Sharpen — subtle edge clarity
        if sharpen_strength > 0:
            # unsharp: luma strength, luma threshold
            luma_strength = 1.0 + sharpen_strength * 2.0
            filters.append(f"unsharp=lx={luma_strength:.2f}:ly={luma_strength:.2f}")

        # 3. Color grade preset
        if color_grade:
            if color_grade == "cinematic":
                # Slight contrast lift + teal/orange-ish warmth
                filters.append("curves=levels=0:0.16:0.5:1:1")
                filters.append("colorbalance=rs=0.02:gs=0.0:bs=-0.02")
            elif color_grade == "warm":
                filters.append("colorbalance=rs=0.03:gs=0.01:bs=-0.02")
            elif color_grade == "cool":
                filters.append("colorbalance=rs=-0.02:gs=0.0:bs=0.03")
            elif color_grade == "vibrant":
                filters.append("eq=saturation=1.2:contrast=1.1")
            elif color_grade == "muted":
                filters.append("eq=saturation=0.75:contrast=0.95")

        # 4. Optional upscale (2x) with lanczos for crisp edges
        if upscale and upscale_factor > 1:
            w_expr = f"iw*{upscale_factor}"
            h_expr = f"ih*{upscale_factor}"
            filters.append(f"scale={w_expr}:{h_expr}:flags=lanczos")

        if not filters:
            return input_path

        filter_str = ",".join(filters)

        cmd = [
            ffmpeg,
            "-y",
            "-i",
            str(inp),
            "-vf",
            filter_str,
            "-c:v",
            "libx264",
            "-crf",
            str(self.cfg.crf),
            "-preset",
            self.cfg.preset,
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            str(out),
        ]

        try:
            subprocess.run(cmd, check=True, capture_output=True, text=True, timeout=300)
            return out
        except subprocess.CalledProcessError as exc:
            logger.warning(
                "Shot %s: ffmpeg post-processing failed: %s",
                shot_id,
                exc.stderr.strip() if exc.stderr else str(exc),
            )
            return input_path

    def _deterministic_seed(self, shot_id: str) -> int:
        digest = hashlib.sha256(shot_id.encode("utf-8")).hexdigest()[:8]
        return int(digest, 16) % (2**31 - 1)

    def _notify(self, shot_id: str, progress: float, status: str) -> None:
        """Hook for progress callbacks — set engine.on_progress to receive updates."""
        callback = getattr(self, "on_progress", None)
        if callback is not None:
            try:
                callback(shot_id, float(progress), str(status))
            except Exception:
                pass


__all__ = ["WanEngine", "WanEngineConfig", "WanEngineResult"]
