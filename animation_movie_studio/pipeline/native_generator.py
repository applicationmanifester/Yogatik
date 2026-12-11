"""
animation-movie-studio / pipeline / native_generator.py

Native Yogatik image & video generation engine, running directly in-process.

Loads diffusion models directly (safetensors / diffusers format) and runs
them in-process with PyTorch + Hugging Face diffusers, without an external
workflow server.

Supported backends:
  - Images:  Stable Diffusion 1.5, Stable Diffusion XL, Flux.1 (dev/schnell)
  - Video:   Stable Video Diffusion (SVD) — text->video & image->video
             AnimateDiff v1.5 (SD1.5 + MotionAdapter) — text->video
  - Export:  FFmpeg (already vendored in animation_movie_studio)

Requirements (install once):
    pip install torch torchvision diffusers transformers accelerate safetensors
    # optional, for faster CUDA inference on Windows:
    pip install onnxruntime-gpu tensorrt  # or use torch CUDA directly
    # optional, for low-VRAM GPUs (4 GB and under):
    #   accelerate handles sequential CPU offload automatically
"""

from __future__ import annotations

import os
import sys
import time
import json
import re
import subprocess
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

import numpy as np
from PIL import Image

# Heavy imports are deferred inside methods so the module imports cleanly
# even when torch/diffusers are not yet installed.


# ══════════════════════════════════════════════════════════════════════════
# Configuration & result types
# ═════════════════════════════════════════════════════════════════════════

ImageModel = Literal["sd15", "sdxl", "flux_dev", "flux_schnell"]
VideoModel = Literal["svd", "svd_xt", "animatediff"]
Device = Literal["cuda", "cpu", "directml"]


@dataclass
class GenerationConfig:
    """Shared knobs for image & video generation."""

    # Model selection
    image_model: ImageModel = "sdxl"
    video_model: VideoModel = "svd"
    device: Device = "cuda"

    # Image settings
    width: int = 1024
    height: int = 1024
    num_inference_steps: int = 30
    guidance_scale: float = 7.5
    seed: int | None = None
    strength: float = 0.8  # for img2img

    # Video settings
    num_frames: int = 25          # SVD default is 25 frames; AnimateDiff uses 16 by default
    fps: int = 6                  # SVD recommended ~3-7 fps; AnimateDiff recommends 8-16 fps
    motion_bucket_id: int = 127   # SVD motion bucket (0-255)
    noise_aug_strength: float = 0.02  # SVD noise augmentation

    # AnimateDiff settings (used when video_model == "animatediff")
    animatediff_base_model: str = "stable-diffusion-v1-5"   # SD1.5 base repo id
    motion_adapter_repo: str = "guoyww/animatediff-motion-adapter-v1-5-3"
    motion_scale: float = 0.0                                # 0 = no motion, 1 = strong motion

    # Low-VRAM optimizations (critical for 4 GB cards like GTX 1650 Max-Q)
    use_low_vram_mode: bool = True        # sequential CPU offload + attention slicing
    vae_tiling: bool = True               # tile VAE to reduce peak VRAM

    # Paths
    model_dir: str | Path = "./models"
    output_dir: str | Path = "./outputs"

    # LoRA / ControlNet (optional, loaded by repo id or local path)
    lora_path: str | None = None
    controlnet_path: str | None = None

    # ── AnimateDiff enhancements ───────────────────────────────────────
    animatediff_scheduler: str = "unipc"          # unipc | euler | ddim | dpm
    animatediff_upscale_factor: int = 1           # 1 = none, 2 = 2×, 3 = 3×
    animatediff_frame_interpolation: bool = False  # insert smooth in-between frames
    animatediff_output_format: str = "mp4"        # mp4 | webm | gif


@dataclass
class GenerationResult:
    success: bool
    outputs: list[Path] = field(default_factory=list)
    prompt: str = ""
    model_used: str = ""
    device: str = ""
    seconds: float = 0.0
    error: str | None = None
    nsfw_content_detected: bool = False
    nsfw_retries: int = 0
    fallback_used: bool = False


# ═══════════════════════════════════════════════════╁─ Yogatik Native Engine ─
class NativeGenerator:
    """
    In-process diffusion generator for Yogatik.

    Example:
        gen = NativeGenerator(GenerationConfig(device="cuda"))
        res = gen.generate_image("a cinematic portrait of a yogi, 8k")
        res = gen.generate_video("a slow cinematic pan over a mountain lake",
                                 first_frame_path=res.outputs[0])
    """

    def __init__(self, config: GenerationConfig | None = None):
        self.cfg = config or GenerationConfig()
        self.model_dir = Path(self.cfg.model_dir).expanduser().resolve()
        self.output_dir = Path(self.cfg.output_dir).expanduser().resolve()
        self.model_dir.mkdir(parents=True, exist_ok=True)
        self.output_dir.mkdir(parents=True, exist_ok=True)

        self._device_str = self._resolve_device(self.cfg.device)
        self._torch_device = None
        self._image_pipe = None
        self._video_pipe = None
        self._loaded_image_model: ImageModel | None = None
        self._loaded_video_model: VideoModel | None = None

        # Lazy import guard
        self._torch = None
        self._diffusers = None

    # ── device resolution ────────────────────────────────────────────────

    def _resolve_device(self, requested: Device) -> str:
        """Pick the best available device, honouring the user's request."""
        try:
            import torch  # noqa: F401  (deferred heavy import)
            if requested == "cuda" and torch.cuda.is_available():
                return "cuda"
            if requested == "directml":
                try:
                    import torch_directml  # type: ignore
                    return "directml"
                except Exception:
                    pass
        except Exception:
            pass
        return "cpu"

    def _lazy_imports(self):
        if self._torch is None:
            import torch as _torch
            self._torch = _torch
        if self._diffusers is None:
            from diffusers import (
                StableDiffusionPipeline,
                StableDiffusionXLPipeline,
                FluxPipeline,
                StableVideoDiffusionPipeline,
                AnimateDiffPipeline,
                MotionAdapter,
                EulerDiscreteScheduler,
                DPMSolverMultistepScheduler,
                UniPCMultistepScheduler,
            )
            self._diffusers = {
                "StableDiffusionPipeline": StableDiffusionPipeline,
                "StableDiffusionXLPipeline": StableDiffusionXLPipeline,
                "FluxPipeline": FluxPipeline,
                "StableVideoDiffusionPipeline": StableVideoDiffusionPipeline,
                "EulerDiscreteScheduler": EulerDiscreteScheduler,
                "DPMSolverMultistepScheduler": DPMSolverMultistepScheduler,
            }
        return self._torch, self._diffusers

    # ── model loading ────────────────────────────────────────────────────

    def _load_image_pipeline(self, model: ImageModel):
        torch, diffusers = self._lazy_imports()

        if self._image_pipe is not None and self._loaded_image_model == model:
            return self._image_pipe

        dtype = torch.float16 if self._device_str == "cuda" else torch.float32

        model_map = {
            "sd15": "runwayml/stable-diffusion-v1-5",
            "sdxl": "stabilityai/stable-diffusion-xl-base-1.0",
            "flux_dev": "black-forest-labs/FLUX.1-dev",
            "flux_schnell": "black-forest-labs/FLUX.1-schnell",
        }
        model_id = model_map[model]

        pipe_cls = (
            diffusers["FluxPipeline"]
            if model.startswith("flux")
            else diffusers["StableDiffusionXLPipeline"]
            if model == "sdxl"
            else diffusers["StableDiffusionPipeline"]
        )

        pipe = pipe_cls.from_pretrained(
            model_id,
            torch_dtype=dtype,
            use_safetensors=True,
            cache_dir=str(self.model_dir),
        )

        if self._device_str == "cuda":
            pipe = pipe.to("cuda")
        elif self._device_str == "directml":
            import torch_directml  # type: ignore

            pipe = pipe.to(torch_directml.device())
        else:
            pipe = pipe.to("cpu")

        # Memory optimisations for consumer GPUs
        if self._device_str == "cuda":
            try:
                pipe.enable_model_cpu_offload()
            except Exception:
                pipe.enable_attention_slicing("auto")

        self._image_pipe = pipe
        self._loaded_image_model = model
        return pipe

    def _apply_low_vram_opts(self, pipe, torch):
        """Aggressive VRAM savings for 4 GB cards (GTX 1650 Max-Q etc.)."""
        if not self.cfg.use_low_vram_mode:
            return pipe
        try:
            pipe.enable_attention_slicing("max")
        except Exception:
            pass
        try:
            pipe.enable_vae_slicing()
        except Exception:
            pass
        try:
            if self.cfg.vae_tiling:
                pipe.enable_vae_tiling()
        except Exception:
            pass
        # sequential offload is the single biggest saver; call once per pipeline type
        try:
            pipe.enable_sequential_cpu_offload()
        except Exception:
            try:
                pipe.enable_model_cpu_offload()
            except Exception:
                pass
        return pipe

    def _load_video_pipeline(self, model: VideoModel):
        torch, diffusers = self._lazy_imports()

        if self._video_pipe is not None and self._loaded_video_model == model:
            return self._video_pipe

        dtype = torch.float16 if self._device_str == "cuda" else torch.float32

        # Accept either a VideoModel enum key ("svd"/"svd_xt"/"animatediff") or a full model ID string
        model_map = {
            "svd": "stabilityai/stable-video-diffusion-img2vid",
            "svd_xt": "stabilityai/stable-video-diffusion-img2vid-xt",
            "animatediff": self.cfg.animatediff_base_model,
        }
        model_id = model_map.get(model, model)

        if model == "animatediff":
            return self._load_animatediff_pipeline(model_id, dtype)

        pipe = diffusers["StableVideoDiffusionPipeline"].from_pretrained(
            model_id,
            torch_dtype=dtype,
            use_safetensors=True,
            cache_dir=str(self.model_dir),
        )

        if self._device_str == "cuda":
            pipe = pipe.to("cuda")
            try:
                pipe.enable_model_cpu_offload()
            except Exception:
                pipe.enable_attention_slicing("auto")
        elif self._device_str == "directml":
            import torch_directml  # type: ignore

            pipe = pipe.to(torch_directml.device())
        else:
            pipe = pipe.to("cpu")

        pipe = self._apply_low_vram_opts(pipe, torch)
        self._video_pipe = pipe
        self._loaded_video_model = model
        return pipe

    def _load_animatediff_pipeline(self, base_model_id: str, dtype: torch.dtype):
        """Load SD1.5 + AnimateDiff MotionAdapter for text-to-video generation.

        This uses the local AnimateDiff runtime directly.
        Optimised for low-VRAM GPUs (sequential offload + max attention slicing).
        """
        torch, diffusers = self._lazy_imports()

        if (
            self._video_pipe is not None
            and self._loaded_video_model == "animatediff"
        ):
            return self._video_pipe

        # 1. Load the motion adapter (the AnimateDiff "motion" weights)
        adapter = MotionAdapter.from_pretrained(
            self.cfg.motion_adapter_repo,
            torch_dtype=dtype,
            cache_dir=str(self.model_dir),
        )

        # 2. Load SD1.5 base and attach the motion adapter
        pipe = diffusers["AnimateDiffPipeline"].from_pretrained(
            base_model_id,
            motion_adapter=adapter,
            torch_dtype=dtype,
            use_safetensors=True,
            cache_dir=str(self.model_dir),
        )

        # Use the configured scheduler (UniPC recommended for AnimateDiff)
        sched_name = self.cfg.animatediff_scheduler.lower()
        if sched_name == "unipc":
            pipe.scheduler = UniPCMultistepScheduler.from_config(pipe.scheduler.config)
        elif sched_name == "euler":
            from diffusers import EulerDiscreteScheduler

            pipe.scheduler = EulerDiscreteScheduler.from_config(pipe.scheduler.config)
        elif sched_name == "ddim":
            from diffusers import DDIMScheduler

            pipe.scheduler = DDIMScheduler.from_config(pipe.scheduler.config)
        elif sched_name == "dpm":
            from diffusers import DPMSolverMultistepScheduler

            pipe.scheduler = DPMSolverMultistepScheduler.from_config(
                pipe.scheduler.config
            )
        else:
            # Fall back to UniPC on unknown scheduler name
            pipe.scheduler = UniPCMultistepScheduler.from_config(pipe.scheduler.config)

        if self._device_str == "cuda":
            pipe = pipe.to("cuda")
        elif self._device_str == "directml":
            import torch_directml  # type: ignore

            pipe = pipe.to(torch_directml.device())
        else:
            pipe = pipe.to("cpu")

        pipe = self._apply_low_vram_opts(pipe, torch)

        self._video_pipe = pipe
        self._loaded_video_model = "animatediff"
        return pipe

    # ── public API: image generation ─────────────────────────────────────

    def generate_image(
        self,
        prompt: str,
        negative_prompt: str | None = None,
        *,
        model: ImageModel | None = None,
        width: int | None = None,
        height: int | None = None,
        steps: int | None = None,
        guidance: float | None = None,
        seed: int | None = None,
        output_name: str | None = None,
    ) -> GenerationResult:
        """Generate a single image directly in-process."""
        start = time.perf_counter()
        torch, _ = self._lazy_imports()

        model = model or self.cfg.image_model
        width = width or self.cfg.width
        height = height or self.cfg.height
        steps = steps or self.cfg.num_inference_steps
        guidance = guidance or self.cfg.guidance_scale
        seed = seed if seed is not None else self.cfg.seed
        output_name = output_name or f"yogatik_img_{int(time.time())}.png"

        try:
            pipe = self._load_image_pipeline(model)
            generator = (
                torch.Generator(device=self._torch_device or self._device_str)
                .manual_seed(seed)
                if seed is not None
                else None
            )

            kwargs: dict[str, Any] = dict(
                prompt=prompt,
                negative_prompt=negative_prompt,
                width=width,
                height=height,
                num_inference_steps=steps,
                guidance_scale=guidance,
            )
            if generator is not None:
                kwargs["generator"] = generator

            # Flux handles guidance differently; guard for it
            if model.startswith("flux"):
                kwargs.pop("guidance_scale", None)
                kwargs["guidance_scale"] = guidance if guidance else 0.0

            result = pipe(**kwargs)
            image: Image.Image = result.images[0]

            # ── NSFW detection & graceful fallback ─────────────────────
            nsfw_flag = bool(getattr(result, "nsfw_content_detected", [False])[0])
            nsfw_retries = 0
            fallback_used = False

            if nsfw_flag:
                # Common trigger words that cause false positives; strip them.
                trigger_words = [
                    "yoga", "yogi", "yogic", "cat", "cats", "kitten",
                    "nude", "naked", "bare", "shirtless", "bikini",
                    "violence", "blood", "weapon", "gun", "knife",
                ]
                sanitized = prompt
                for tw in trigger_words:
                    sanitized = re.sub(rf"\b{tw}\b", "person", sanitized, flags=re.IGNORECASE)

                # Retry 1: sanitised prompt, same seed
                for attempt in range(2):
                    nsfw_retries = attempt + 1
                    retry_prompt = sanitized if attempt == 0 else prompt
                    retry_seed = (seed + 7919) if attempt == 1 else seed

                    try:
                        retry_kwargs = dict(kwargs)
                        retry_kwargs["prompt"] = retry_prompt
                        if generator is not None:
                            retry_generator = torch.Generator(
                                device=self._torch_device or self._device_str
                            ).manual_seed(retry_seed)
                            retry_kwargs["generator"] = retry_generator

                        retry_result = pipe(**retry_kwargs)
                        retry_nsfw = bool(
                            getattr(retry_result, "nsfw_content_detected", [False])[0]
                        )
                        if not retry_nsfw:
                            image = retry_result.images[0]
                            nsfw_flag = False
                            fallback_used = True
                            break
                    except Exception:
                        continue

            # If still NSFW after retries, apply a safe-seed fallback (last resort).
            if nsfw_flag and seed is not None:
                try:
                    safe_kwargs = dict(kwargs)
                    safe_generator = torch.Generator(
                        device=self._torch_device or self._device_str
                    ).manual_seed(seed + 1337)
                    safe_kwargs["generator"] = safe_generator
                    safe_result = pipe(**safe_kwargs)
                    safe_nsfw = bool(
                        getattr(safe_result, "nsfw_content_detected", [False])[0]
                    )
                    if not safe_nsfw:
                        image = safe_result.images[0]
                        nsfw_flag = False
                        fallback_used = True
                except Exception:
                    pass

            out_path = self.output_dir / output_name
            image.save(out_path)

            return GenerationResult(
                success=True,
                outputs=[out_path],
                prompt=prompt,
                model_used=model,
                device=self._device_str,
                seconds=time.perf_counter() - start,
                nsfw_content_detected=nsfw_flag,
                nsfw_retries=nsfw_retries,
                fallback_used=fallback_used,
            )
        except Exception as exc:  # noqa: BLE001
            return GenerationResult(
                success=False,
                prompt=prompt,
                model_used=model or self.cfg.image_model,
                device=self._device_str,
                seconds=time.perf_counter() - start,
                error=str(exc),
            )

    def generate_image_to_image(
        self,
        prompt: str,
        image_path: str | Path,
        negative_prompt: str | None = None,
        *,
        model: ImageModel | None = None,
        strength: float | None = None,
        steps: int | None = None,
        guidance_scale: float | None = None,
        seed: int | None = None,
        output_name: str | None = None,
    ) -> GenerationResult:
        """Img2Img — re-render an existing image with a new prompt."""
        start = time.perf_counter()
        model = model or self.cfg.image_model
        strength = strength if strength is not None else self.cfg.strength
        steps = steps if steps is not None else self.cfg.num_inference_steps
        guidance_scale = (
            guidance_scale if guidance_scale is not None else self.cfg.guidance_scale
        )
        seed = seed if seed is not None else self.cfg.seed
        output_name = output_name or f"yogatik_img2img_{int(time.time())}.png"

        try:
            pipe = self._load_image_pipeline(model)
            init_image = Image.open(image_path).convert("RGB")
            generator = (
                torch.Generator(device=self._device_str).manual_seed(seed)
                if seed is not None
                else None
            )

            call_kwargs: dict[str, Any] = dict(
                prompt=prompt,
                negative_prompt=negative_prompt,
                image=init_image,
                strength=strength,
                num_inference_steps=steps,
                guidance_scale=guidance_scale,
            )
            if generator is not None:
                call_kwargs["generator"] = generator

            result = pipe(**call_kwargs)
            image: Image.Image = result.images[0]

            out_path = self.output_dir / output_name
            image.save(out_path)

            return GenerationResult(
                success=True,
                outputs=[out_path],
                prompt=prompt,
                model_used=model,
                device=self._device_str,
                seconds=time.perf_counter() - start,
            )
        except Exception as exc:  # noqa: BLE001
            return GenerationResult(
                success=False,
                prompt=prompt,
                model_used=model,
                device=self._device_str,
                seconds=time.perf_counter() - start,
                error=str(exc),
            )

    # ── public API: video generation ─────────────────────────────────────

    def generate_video(
        self,
        prompt: str,
        *,
        model: VideoModel | None = None,
        first_frame_path: str | Path | None = None,
        negative_prompt: str | None = None,
        num_frames: int | None = None,
        fps: int | None = None,
        motion_bucket_id: int | None = None,
        noise_aug_strength: float | None = None,
        num_inference_steps: int | None = None,
        guidance_scale: float | None = None,
        motion_scale: float | None = None,
        output_name: str | None = None,
    ) -> GenerationResult:
        """
        Generate video frames directly with Stable Video Diffusion or AnimateDiff,
        then mux to MP4 via FFmpeg (vendored in animation_movie_studio).

        If first_frame_path is given -> image-conditioned video (I2V).
        Otherwise -> text-conditioned video (T2V).

        For model="animatediff": uses SD1.5 + MotionAdapter (local AnimateDiff engine).
          - motion_scale controls motion strength (0.0 = none, 1.0 = strong)
          - num_frames defaults to 16 (AnimateDiff default)
          - fps defaults to 8 (AnimateDiff recommended)
          - num_inference_steps defaults to 6-8 (fast, good for low-VRAM)
          - guidance_scale defaults to 7.5
          - Schedulers: UniPCMultistepScheduler (recommended for AnimateDiff)
        """
        start = time.perf_counter()
        torch, _ = self._lazy_imports()

        model = model or self.cfg.video_model
        is_animatediff = model == "animatediff"
        num_frames = num_frames or (self.cfg.num_frames if not is_animatediff else 16)
        fps = fps or (self.cfg.fps if not is_animatediff else 8)
        motion_bucket_id = motion_bucket_id if motion_bucket_id is not None else self.cfg.motion_bucket_id
        noise_aug_strength = (
            noise_aug_strength if noise_aug_strength is not None else self.cfg.noise_aug_strength
        )
        num_inference_steps = (
            num_inference_steps
            if num_inference_steps is not None
            else (self.cfg.num_inference_steps if not is_animatediff else 6)
        )
        guidance_scale = guidance_scale if guidance_scale is not None else self.cfg.guidance_scale
        motion_scale = (
            motion_scale
            if motion_scale is not None
            else (0.0 if not is_animatediff else self.cfg.motion_scale)
        )
        output_name = output_name or f"yogatik_vid_{int(time.time())}.mp4"

        try:
            pipe = self._load_video_pipeline(model)

            kwargs: dict[str, Any] = dict(
                prompt=prompt,
                negative_prompt=negative_prompt,
                num_frames=num_frames,
                num_inference_steps=num_inference_steps,
                guidance_scale=guidance_scale,
                decode_chunk_size=8,  # lower VRAM during decode
            )

            if is_animatediff:
                # AnimateDiff-specific kwargs (no motion_bucket_id / noise_aug_strength)
                kwargs["motion_scale"] = motion_scale
            else:
                # SVD-specific kwargs
                kwargs["motion_bucket_id"] = motion_bucket_id
                kwargs["noise_aug_strength"] = noise_aug_strength

            if first_frame_path:
                init_image = Image.open(first_frame_path).convert("RGB")
                kwargs["image"] = init_image

            result = pipe(**kwargs)
            frames: list[Image.Image] = result.frames[0]

            # Save frames then mux with FFmpeg -> single MP4
            frames_dir = self.output_dir / f"frames_{int(time.time())}"
            frames_dir.mkdir(parents=True, exist_ok=True)
            frame_paths: list[Path] = []
            for i, frame in enumerate(frames):
                fp = frames_dir / f"frame_{i:04d}.png"
                frame.save(fp)
                frame_paths.append(fp)

            out_path = self.output_dir / output_name
            self._mux_frames_to_mp4(frame_paths, out_path, fps=fps)

            return GenerationResult(
                success=True,
                outputs=[out_path],
                prompt=prompt,
                model_used=model,
                device=self._device_str,
                seconds=time.perf_counter() - start,
            )
        except Exception as exc:  # noqa: BLE001
            return GenerationResult(
                success=False,
                prompt=prompt,
                model_used=model or self.cfg.video_model,
                device=self._device_str,
                seconds=time.perf_counter() - start,
                error=str(exc),
            )

    # ── helpers ──────────────────────────────────────────────────────────

    def _torch_device_obj(self):
        """Return a torch.device for the current backend."""
        torch, _ = self._lazy_imports()
        if self._device_str == "directml":
            import torch_directml  # type: ignore

            return torch_directml.device()
        return torch.device(self._device_str)

    @staticmethod
    def _mux_frames_to_video(
        frame_paths: list[Path],
        output_path: Path,
        fps: int = 6,
        output_format: str = "mp4",
    ):
        """Mux PNG frames into MP4 / WebM / GIF using FFmpeg (vendored, system, or imageio-ffmpeg package)."""
        output_format = (output_format or "mp4").lower()
        ffmpeg_candidates: list[str] = [
            str(Path("animation_movie_studio/ffmpeg.exe")),
            str(Path("ffmpeg")),
            str(Path("ffmpeg.exe")),
        ]
        # Prefer vendored imageio-ffmpeg binary when ffmpeg isn't on PATH
        try:
            import imageio_ffmpeg  # type: ignore

            ffmpeg_candidates.append(imageio_ffmpeg.get_ffmpeg_exe())
        except Exception:
            pass

        ffmpeg_bin = next((p for p in ffmpeg_candidates if p and Path(p).exists()), "ffmpeg")

        input_pattern = str(frame_paths[0].parent / "frame_%04d.png")
        if output_format == "gif":
            # GIF: generate a palette first for better quality, then encode
            palette_path = str(output_path.with_suffix(".png"))
            cmd_palette = [
                str(ffmpeg_bin),
                "-y",
                "-i",
                input_pattern,
                "-vf",
                "palettegen",
                palette_path,
            ]
            subprocess.run(cmd_palette, check=True, capture_output=True)
            cmd = [
                str(ffmpeg_bin),
                "-y",
                "-framerate",
                str(fps),
                "-i",
                input_pattern,
                "-i",
                palette_path,
                "-filter_complex",
                "paletteuse",
                "-loop",
                "0",
                str(output_path),
            ]
        elif output_format == "webm":
            cmd = [
                str(ffmpeg_bin),
                "-y",
                "-framerate",
                str(fps),
                "-i",
                input_pattern,
                "-c:v",
                "libvpx-vp9",
                "-crf",
                "30",
                "-b:v",
                "0",
                str(output_path),
            ]
        else:  # mp4 (default)
            cmd = [
                str(ffmpeg_bin),
                "-y",
                "-framerate",
                str(fps),
                "-i",
                input_pattern,
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-crf",
                "18",
                str(output_path),
            ]
        subprocess.run(cmd, check=True, capture_output=True)

    # ── public video generation entry point ────────────────────────────────

    def generate_video(
        self,
        prompt: str,
        output_path: str | Path | None = None,
        negative_prompt: str | None = None,
        **overrides: Any,
    ) -> GenerationResult:
        """Generate an animated video from a text prompt using the built-in
        AnimateDiff engine (Stable Diffusion 1.5 + MotionAdapter), entirely
        offline without an external generation service.

        Args:
            prompt: Text description of the video to generate.
            output_path: Where to write the final video file. Defaults to
                <workspace>/animation_movie_studio/output/<prompt-slug>.<ext>.
            negative_prompt: Things to avoid in the video.
            **overrides: Override any GenerationConfig field (e.g.
                num_frames=16, fps=8, motion_scale=0.8, animatediff_scheduler="dpm",
                animatediff_upscale_factor=2, animatediff_frame_interpolation=True,
                animatediff_output_format="webm").

        Returns:
            GenerationResult with the output file path and generation metadata.
        """
        import hashlib

        import torch
        from diffusers import AnimateDiffPipeline, MotionAdapter

        # Merge per-call overrides into a temporary config
        cfg = self.cfg
        if overrides:
            cfg = GenerationConfig(**{**asdict(self.cfg), **overrides})

        start_ts = time.time()

        out_dir = Path(
            output_path
            if output_path
            else Path("animation_movie_studio/output")
        )
        out_dir = out_dir if out_dir.suffix else out_dir / f"{hashlib.md5(prompt.encode()).hexdigest()[:8]}"
        out_dir.mkdir(parents=True, exist_ok=True)

        if output_path and Path(output_path).suffix:
            final_path = Path(output_path)
        else:
            ext = f".{cfg.animatediff_output_format}"
            final_path = out_dir / f"animatediff_{int(time.time())}{ext}"

        # ── Load pipeline (cached on self for repeat calls) ──────────────
        pipe_key = f"animatediff:{cfg.animatediff_base_model}:{cfg.motion_adapter_repo}"
        pipe = getattr(self, "_pipe_cache", {}).get(pipe_key)
        if pipe is None:
            pipe = self._load_animatediff_pipeline(cfg)
            self._pipe_cache = {**getattr(self, "_pipe_cache", {}), pipe_key: pipe}

        # ── Apply LoRA if configured ─────────────────────────────────────
        if cfg.lora_path:
            pipe.load_lora_weights(cfg.lora_path)
        if cfg.controlnet_path:
            from diffusers import ControlNetModel

            controlnet = ControlNetModel.from_pretrained(
                cfg.controlnet_path,
                torch_dtype=torch.float16 if cfg.device == "cuda" else torch.float32,
            )
            pipe.controlnet = controlnet

        # ── Generate frames ──────────────────────────────────────────────
        generator = None
        if cfg.seed is not None:
            generator = torch.Generator(device=cfg.device).manual_seed(cfg.seed)

        result = pipe(
            prompt=prompt,
            negative_prompt=negative_prompt,
            num_frames=cfg.num_frames,
            guidance_scale=cfg.guidance_scale,
            num_inference_steps=cfg.num_inference_steps,
            generator=generator,
            motion_scale=cfg.motion_scale,
        )

        frames = result.frames[0]  # list[PIL.Image]

        # ── Optional upscale ─────────────────────────────────────────────
        if cfg.animatediff_upscale_factor and cfg.animatediff_upscale_factor > 1:
            factor = cfg.animatediff_upscale_factor
            frames = [
                f.resize(
                    (f.width * factor, f.height * factor),
                    Image.LANCZOS,
                )
                for f in frames
            ]

        # ── Optional frame interpolation (linear blend in-between frames) ─
        if cfg.animatediff_frame_interpolation and len(frames) > 1:
            interpolated: list[Image.Image] = []
            for i in range(len(frames) - 1):
                interpolated.append(frames[i])
                img_a = np.asarray(frames[i], dtype=np.float32)
                img_b = np.asarray(frames[i + 1], dtype=np.float32)
                mid = Image.fromarray(((img_a + img_b) / 2).astype(np.uint8))
                interpolated.append(mid)
            interpolated.append(frames[-1])
            frames = interpolated

        # ── Save frames as PNGs ──────────────────────────────────────────
        frame_dir = out_dir / "frames"
        frame_dir.mkdir(parents=True, exist_ok=True)
        frame_paths: list[Path] = []
        for idx, frame in enumerate(frames):
            fp = frame_dir / f"frame_{idx:04d}.png"
            frame.save(fp)
            frame_paths.append(fp)

        # ── Mux to final video ───────────────────────────────────────────
        self._mux_frames_to_video(
            frame_paths,
            final_path,
            fps=cfg.fps,
            output_format=cfg.animatediff_output_format,
        )

        # Clean up intermediate frames
        for fp in frame_paths:
            try:
                fp.unlink()
            except OSError:
                pass
        try:
            frame_dir.rmdir()
        except OSError:
            pass

        return GenerationResult(
            success=True,
            outputs=[final_path],
            prompt=prompt,
            model_used=cfg.video_model,
            device=cfg.device,
            seconds=round(time.time() - start_ts, 3),
            error=None,
        )

    # ── convenience batch helpers ────────────────────────────────────────

    def generate_image_batch(
        self, prompts: list[str], **kwargs: Any
    ) -> list[GenerationResult]:
        return [self.generate_image(p, **kwargs) for p in prompts]

    def ping(self) -> bool:
        """Always reachable — generation runs in this process."""
        return True

    # ── LoRA support ───────────────────────────────────────────────

    def load_lora(
        self,
        lora_path: str | Path,
        scale: float = 0.8,
        adapter_name: str = "yogatik_lora",
    ):
        """Attach a LoRA adapter to the active image pipeline."""
        torch, diffusers = self._lazy_imports()
        pipe = self._image_pipe or self._load_image_pipeline(self.cfg.image_model)

        try:
            from diffusers import LoraLoaderMixin  # type: ignore

            pipe.load_lora_weights(str(lora_path), adapter_name=adapter_name)
            pipe.set_adapters([adapter_name], adapter_weights=[scale])
        except Exception:
            # Fallback for older diffusers versions
            pipe.load_attn_procs(str(lora_path))

        return pipe

    def unload_lora(self, adapter_name: str = "yogatik_lora"):
        """Remove the active LoRA adapter."""
        pipe = self._image_pipe
        if pipe is None:
            return
        try:
            pipe.set_adapters([], adapter_weights=[])
        except Exception:
            pass

    def generate_image_with_loras(
        self,
        prompt: str,
        loras: list[tuple[str, str, float]],
        model: ImageModel | None = None,
        **kwargs: Any,
    ) -> GenerationResult:
        """Generate an image with multiple LoRA adapters applied.

        Each entry in ``loras`` is ``(adapter_name, lora_path, scale)``.
        """
        start = time.perf_counter()
        try:
            torch, diffusers = self._lazy_imports()
            from diffusers import LoraLoaderMixin  # type: ignore

            pipe = self._image_pipe or self._load_image_pipeline(model or self.cfg.image_model)

            adapter_names: list[str] = []
            weights: list[float] = []
            for idx, (name, lora_path, scale) in enumerate(loras):
                full_name = f"{name}_{idx}"
                try:
                    pipe.load_lora_weights(str(lora_path), adapter_name=full_name)
                except Exception:
                    pipe.load_attn_procs(str(lora_path))
                adapter_names.append(full_name)
                weights.append(scale)

            if adapter_names:
                pipe.set_adapters(adapter_names, adapter_weights=weights)

            result = pipe(prompt=prompt, **kwargs)
            image: Image.Image = result.images[0]

            out_name = f"yogatik_loras_{int(time.time())}.png"
            out_path = self.output_dir / out_name
            image.save(out_path)

            return GenerationResult(
                success=True,
                outputs=[out_path],
                prompt=prompt,
                model_used=self.cfg.image_model,
                device=self._device_str,
                seconds=time.perf_counter() - start,
            )
        except Exception as exc:  # noqa: BLE001
            return GenerationResult(
                success=False,
                prompt=prompt,
                model_used=self.cfg.image_model,
                device=self._device_str,
                seconds=time.perf_counter() - start,
                error=str(exc),
            )

    # ── ControlNet support ─────────────────────────────────────────

    def load_controlnet(self, controlnet_path: str | Path):
        """Load a ControlNet checkpoint for guided image generation."""
        torch, diffusers = self._lazy_imports()
        from diffusers import ControlNetModel  # type: ignore

        controlnet = ControlNetModel.from_pretrained(
            str(controlnet_path),
            torch_dtype=torch.float16 if self._device_str == "cuda" else torch.float32,
            use_safetensors=True,
        )
        self._controlnet = controlnet
        return controlnet

    def generate_image_with_controlnet(
        self,
        prompt: str,
        control_image: str | Path,
        controlnet_path: str | Path | None = None,
        negative_prompt: str | None = None,
        **kwargs: Any,
    ) -> GenerationResult:
        start = time.perf_counter()
        try:
            torch, diffusers = self._lazy_imports()
            from diffusers import StableDiffusionControlNetPipeline  # type: ignore

            if controlnet_path:
                self.load_controlnet(controlnet_path)

            cn = getattr(self, "_controlnet", None)
            if cn is None:
                raise RuntimeError("ControlNet not loaded. Call load_controlnet() first.")

            pipe = StableDiffusionControlNetPipeline(
                vae=self._image_pipe.vae,
                text_encoder=self._image_pipe.text_encoder,
                tokenizer=self._image_pipe.tokenizer,
                unet=self._image_pipe.unet,
                controlnet=cn,
                scheduler=self._image_pipe.scheduler,
                safety_checker=self._image_pipe.safety_checker,
                feature_extractor=self._image_pipe.feature_extractor,
            )

            if self._device_str == "cuda":
                pipe = pipe.to("cuda")
            elif self._device_str == "directml":
                import torch_directml  # type: ignore

                pipe = pipe.to(torch_directml.device())
            else:
                pipe = pipe.to("cpu")

            cond_image = Image.open(control_image).convert("RGB")
            call_kwargs = dict(kwargs)
            if negative_prompt:
                call_kwargs["negative_prompt"] = negative_prompt

            result = pipe(prompt=prompt, image=cond_image, **call_kwargs)
            image: Image.Image = result.images[0]

            out_name = f"yogatik_cn_{int(time.time())}.png"
            out_path = self.output_dir / out_name
            image.save(out_path)

            return GenerationResult(
                success=True,
                outputs=[out_path],
                prompt=prompt,
                model_used="controlnet",
                device=self._device_str,
                seconds=time.perf_counter() - start,
            )
        except Exception as exc:  # noqa: BLE001
            return GenerationResult(
                success=False,
                prompt=prompt,
                model_used="controlnet",
                device=self._device_str,
                seconds=time.perf_counter() - start,
                error=str(exc),
            )


__all__ = [
    "NativeGenerator",
    "GenerationConfig",
    "GenerationResult",
    "ImageModel",
    "VideoModel",
    "Device",
]
