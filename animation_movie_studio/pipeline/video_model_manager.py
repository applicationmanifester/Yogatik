"""
animation-movie-studio / pipeline / video_model_manager.py

Wan 2.1-only video model manager.

Provides a single entry point for generating video with Wan 2.1 T2V/I2V.
Wan-only model manager. If Wan cannot produce video, it raises.

Usage:
    mgr = VideoModelManager(models_dir="animation_movie_studio/models")
    result = mgr.generate(
        mode="t2v",
        prompt="a cinematic shot of a yoga studio at sunrise",
        num_frames=16,
        height=480, width=832,
    )
    mgr.save_video(result.frames, "outputs/my_video.mp4", fps=result.fps)
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from enum import Enum
import torch
from pathlib import Path
from typing import List, Optional, Tuple

from PIL import Image

from .air_llm_video import Wan2V1VideoGenerator, WanVideoResult, DEFAULT_FPS as WAN_FPS
from .video_memory import estimate_vram_needed, apply_cpu_offload
from .model_downloader import get_model, ModelDownloader, ensure_model

logger = logging.getLogger("yogatik.video_model_manager")


class VideoMode(str, Enum):
    T2V = "t2v"   # text -> video
    I2V = "i2v"   # image + text -> video


@dataclass
class VideoGenerateResult:
    """Unified result from Wan 2.1."""
    frames: List[Image.Image]
    fps: int
    size: Tuple[int, int]
    prompt: str
    negative_prompt: Optional[str]
    num_inference_steps: int
    model: str            # e.g. "wan-2.1-t2v-1.3b"
    mode: str             # "t2v" | "i2v"


@dataclass
class VideoModelManagerConfig:
    models_dir: str | Path = "animation_movie_studio/models"
    device: str = "cpu"
    dtype: str = "float32"      # "float32" | "float16"
    default_num_frames: int = 81
    default_height: int = 480
    default_width: int = 832
    default_num_steps: int = 20
    default_guidance_scale: float = 6.0
    auto_download_models: bool = True        # auto-download missing models from HF Hub
    hf_token: Optional[str] = None           # HuggingFace access token for gated models


class VideoModelManager:
    """High-level manager for Wan 2.1 video generation."""

    def __init__(self, config: Optional[VideoModelManagerConfig] = None):
        self.config = config or VideoModelManagerConfig()
        self.models_dir = Path(self.config.models_dir)

        # Resolve model folder paths using the model-downloader registry
        wan_entry = get_model("wan21-t2v-1.3b")
        self.wan_model_dir = (
            self.models_dir / wan_entry.local_subdir
            if wan_entry else self.models_dir / "wan21-t2v-1.3b"
        )

        # HuggingFace downloader (auto-downloads missing models on first load).
        self._downloader = ModelDownloader(
            models_dir=self.models_dir,
            hf_token=self.config.hf_token,
        )

        # Cached Wan instance
        self._wan: Optional[Wan2V1VideoGenerator] = None

        self.dtype = (
            torch.float16 if self.config.dtype == "float16" else torch.float32
        )

    # ------------------------------------------------------------------ properties

    @property
    def torch_dtype(self):
        return self.dtype

    def wan_available(self) -> bool:
        return self._downloader.is_downloaded("wan21-t2v-1.3b")

    def ensure_wan_downloaded(self, force: bool = False) -> Path:
        """Guarantee the Wan 2.1 model is present, downloading if needed."""
        if not self.config.auto_download_models and not self.wan_available():
            raise FileNotFoundError(
                f"Wan 2.1 model not found at {self.wan_model_dir}. "
                "Set auto_download_models=True or download manually with download_wan21.py."
            )
        return self._downloader.download("wan21-t2v-1.3b", force=force)

    # ------------------------------------------------------------------ backend accessors

    def _get_wan(self) -> Wan2V1VideoGenerator:
        if self._wan is None:
            self.ensure_wan_downloaded()
            self._wan = Wan2V1VideoGenerator(
                model_dir=self.wan_model_dir,
                device=self.config.device,
                dtype=self.dtype,
            )
        return self._wan

    # ------------------------------------------------------------------ main API

    def generate(
        self,
        prompt: str,
        *,
        mode: VideoMode | str = VideoMode.T2V,
        image: Optional[Image.Image] = None,
        negative_prompt: Optional[str] = None,
        num_frames: Optional[int] = None,
        height: Optional[int] = None,
        width: Optional[int] = None,
        num_inference_steps: Optional[int] = None,
        guidance_scale: Optional[float] = None,
        seed: Optional[int] = None,
    ) -> VideoGenerateResult:
        """Generate video frames using Wan 2.1.

        Parameters
        ----------
        prompt : str
            Text prompt for video generation.
        mode : VideoMode
            "t2v" (text-to-video) or "i2v" (image-to-video).
        image : PIL.Image, optional
            Required for I2V mode.
        negative_prompt : str, optional
        num_frames : int, optional
        height : int, optional
        width : int, optional
        num_inference_steps : int, optional
        guidance_scale : float, optional
        seed : int, optional

        Returns
        -------
        VideoGenerateResult with frames, fps, size, prompt, backend="wan", model, mode.
        """
        mode = VideoMode(mode)

        num_frames = num_frames or self.config.default_num_frames
        height = height or self.config.default_height
        width = width or self.config.default_width
        num_inference_steps = num_inference_steps or self.config.default_num_steps
        guidance_scale = guidance_scale or self.config.default_guidance_scale

        # Ensure Wan is available
        if not self.wan_available():
            if not self.config.auto_download_models:
                raise RuntimeError(
                    "Wan 2.1 model not available. "
                    "Download Wan 2.1 (download_wan21.py) or set auto_download_models=True."
                )
            self.ensure_wan_downloaded()

        # Memory budget estimate (informational)
        try:
            budget = estimate_vram_needed(
                num_frames=num_frames,
                height=height,
                width=width,
            )
            logger.info(
                "Estimated RAM for generation: %.2f GB (weights %.2f + activations %.2f + output %.2f)",
                budget.total_gb, budget.model_weights_gb,
                budget.vae_activation_gb + budget.unet_activation_gb,
                budget.output_frames_gb,
            )
        except Exception as exc:  # pragma: no cover - best effort
            logger.debug("memory estimate failed: %s", exc)

        # Dispatch to Wan
        pipe = self._get_wan()
        if mode == VideoMode.T2V:
            res: WanVideoResult = pipe.generate_t2v(
                prompt=prompt,
                negative_prompt=negative_prompt,
                num_frames=num_frames,
                height=height,
                width=width,
                num_inference_steps=num_inference_steps,
                guidance_scale=guidance_scale,
                seed=seed,
            )
        else:
            if image is None:
                raise ValueError("image is required for I2V mode")
            res = pipe.generate_i2v(
                image=image,
                prompt=prompt,
                negative_prompt=negative_prompt,
                num_frames=num_frames,
                height=height,
                width=width,
                num_inference_steps=num_inference_steps,
                guidance_scale=guidance_scale,
                seed=seed,
            )

        return VideoGenerateResult(
            frames=res.frames,
            fps=res.fps,
            size=res.size,
            prompt=res.prompt,
            negative_prompt=res.negative_prompt,
            num_inference_steps=res.num_inference_steps,
            model=res.model,
            mode=mode.value,
        )

    # ------------------------------------------------------------------ export / lifecycle

    def save_video(
        self,
        frames: List[Image.Image],
        output_path: str | Path,
        fps: int = 8,
    ):
        """Save frames to MP4 using Wan's built-in exporter."""
        from .air_llm_video import Wan2V1VideoGenerator as _Wan
        return _Wan.save_video(frames, output_path, fps=fps)

    def unload_all(self) -> None:
        if self._wan is not None:
            self._wan.unload_all()
            self._wan = None
        logger.info("Wan video backend unloaded from RAM")
