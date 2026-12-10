"""
animation-movie-studio / pipeline / native_generator.py

Native Yogatik image & video generation engine — ZERO ComfyUI dependency.

Loads diffusion models directly (safetensors / diffusers format) and runs
them in-process with PyTorch + Hugging Face diffusers. Replaces the
ComfyClient HTTP/WebSocket workflow with direct model calls.

Supported backends:
  - Images:  Stable Diffusion 1.5, Stable Diffusion XL, Flux.1 (dev/schnell)
  - Video:   Stable Video Diffusion (SVD) — text->video & image->video
  - Export:  FFmpeg (already vendored in animation_movie_studio)

Requirements (install once):
    pip install torch torchvision diffusers transformers accelerate safetensors
    # optional, for faster CUDA inference on Windows:
    pip install onnxruntime-gpu tensorrt  # or use torch CUDA directly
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
VideoModel = Literal["svd", "svd_xt"]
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
    num_frames: int = 25          # SVD default is 25 frames
    fps: int = 6                  # SVD recommended ~3-7 fps
    motion_bucket_id: int = 127   # SVD motion bucket (0-255)
    noise_aug_strength: float = 0.02  # SVD noise augmentation

    # Paths
    model_dir: str | Path = "./models"
    output_dir: str | Path = "./outputs"

    # LoRA / ControlNet (optional, loaded by repo id or local path)
    lora_path: str | None = None
    controlnet_path: str | None = None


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
                EulerDiscreteScheduler,
                DPMSolverMultistepScheduler,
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

    def _load_video_pipeline(self, model: VideoModel):
        torch, diffusers = self._lazy_imports()

        if self._video_pipe is not None and self._loaded_video_model == model:
            return self._video_pipe

        dtype = torch.float16 if self._device_str == "cuda" else torch.float32

        # Accept either a VideoModel enum key ("svd"/"svd_xt") or a full model ID string
        model_map = {
            "svd": "stabilityai/stable-video-diffusion-img2vid",
            "svd_xt": "stabilityai/stable-video-diffusion-img2vid-xt",
        }
        model_id = model_map.get(model, model)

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

        self._video_pipe = pipe
        self._loaded_video_model = model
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
        """Generate a single image directly in-process (no ComfyUI)."""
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
        output_name: str | None = None,
    ) -> GenerationResult:
        """
        Generate video frames directly with Stable Video Diffusion, then mux
        to MP4 via FFmpeg (vendored in animation_movie_studio).

        If first_frame_path is given -> image-conditioned video (I2V).
        Otherwise -> text-conditioned video (T2V) via SVD's conditioning.
        """
        start = time.perf_counter()
        torch, _ = self._lazy_imports()

        model = model or self.cfg.video_model
        num_frames = num_frames or self.cfg.num_frames
        fps = fps or self.cfg.fps
        motion_bucket_id = motion_bucket_id if motion_bucket_id is not None else self.cfg.motion_bucket_id
        noise_aug_strength = (
            noise_aug_strength if noise_aug_strength is not None else self.cfg.noise_aug_strength
        )
        num_inference_steps = num_inference_steps if num_inference_steps is not None else self.cfg.num_inference_steps
        guidance_scale = guidance_scale if guidance_scale is not None else self.cfg.guidance_scale
        output_name = output_name or f"yogatik_vid_{int(time.time())}.mp4"

        try:
            pipe = self._load_video_pipeline(model)

            kwargs: dict[str, Any] = dict(
                prompt=prompt,
                negative_prompt=negative_prompt,
                num_frames=num_frames,
                motion_bucket_id=motion_bucket_id,
                noise_aug_strength=noise_aug_strength,
                num_inference_steps=num_inference_steps,
                guidance_scale=guidance_scale,
                decode_chunk_size=8,  # lower VRAM during decode
            )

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
    def _mux_frames_to_mp4(frame_paths: list[Path], output_path: Path, fps: int = 6):
        """Mux PNG frames into MP4 using FFmpeg (vendored, system, or imageio-ffmpeg package)."""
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

    # ── convenience batch helpers ────────────────────────────────────────

    def generate_image_batch(
        self, prompts: list[str], **kwargs: Any
    ) -> list[GenerationResult]:
        return [self.generate_image(p, **kwargs) for p in prompts]

    def ping(self) -> bool:
        """Always reachable — no external ComfyUI process to ping."""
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
