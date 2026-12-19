"""
animation-movie-studio / pipeline / video_memory.py

Memory-management utilities for local LLM video generation on CPU/low-VRAM systems.

Provides:
  * apply_cpu_offload(pipe)          - sequential CPU offload + VAE tiling + attention slicing
  * estimate_vram_needed(...)        - rough RAM/VRAM budget estimator
  * clear_pipeline(pipe)             - move pipeline off GPU/CPU and free memory
  * ModelContext                     - context manager that loads/unloads a pipeline

The target environment here is CPU-only (torch 2.12.0+cpu, no CUDA), so all
optimizations target system RAM rather than GPU VRAM. The same code path works
on CUDA machines where sequential_cpu_offload() moves weights between GPU and RAM.
"""

from __future__ import annotations

import gc
import logging
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any, Optional

import torch

logger = logging.getLogger("yogatik.video_memory")


@dataclass
class VideoMemoryBudget:
    """Rough memory budget for a video generation job."""

    model_weights_gb: float
    vae_activation_gb: float
    unet_activation_gb: float
    text_encoder_gb: float
    output_frames_gb: float
    overhead_gb: float = 2.0

    @property
    def total_gb(self) -> float:
        return (
            self.model_weights_gb
            + self.vae_activation_gb
            + self.unet_activation_gb
            + self.text_encoder_gb
            + self.output_frames_gb
            + self.overhead_gb
        )


def estimate_vram_needed(
    *,
    num_frames: int,
    height: int,
    width: int,
    model_weights_gb: float = 2.6,          # Wan 2.1 1.3B ~2.6GB fp32
    vae_latent_channels: int = 4,
    vae_scale_factor: int = 8,
    unet_channels: int = 16,
    text_encoder_gb: float = 1.0,           # T5/CLIP text encoder overhead
    dtype_bytes: int = 4,                   # fp32 on CPU
) -> VideoMemoryBudget:
    """Estimate the system-RAM needed for one video generation job.

    The dominant term on CPU is the diffusion UNet/transformer activations plus
    the decoded output frames. Sequential CPU offload keeps weights on system RAM
    and only brings layers to the compute device during their forward pass.
    """
    latent_h = height // vae_scale_factor
    latent_w = width // vae_scale_factor

    # VAE activations (encode/decode the latent space)
    vae_activation_gb = (
        num_frames * vae_latent_channels * latent_h * latent_w * dtype_bytes
    ) / (1024**3)

    # UNet/transformer activations per denoising step (rough upper bound)
    unet_activation_gb = (
        num_frames * unet_channels * latent_h * latent_w * dtype_bytes
    ) / (1024**3)

    # Decoded output frames (RGB, before encoding to video)
    output_frames_gb = (num_frames * 3 * height * width * dtype_bytes) / (1024**3)

    return VideoMemoryBudget(
        model_weights_gb=model_weights_gb,
        vae_activation_gb=vae_activation_gb,
        unet_activation_gb=unet_activation_gb,
        text_encoder_gb=text_encoder_gb,
        output_frames_gb=output_frames_gb,
    )


def apply_cpu_offload(pipe: Any) -> Any:
    """Apply every available memory-saving optimization to a diffusers pipeline.

    Order matters:
      1. enable_attention_slicing("max")   - slice attention to reduce peak activation
      2. enable_vae_tiling()               - decode VAE in tiles (lower RAM)
      3. enable_vae_slicing()              - slice VAE channel dimension
      4. enable_sequential_cpu_offload()   - offload each block between forward passes

    Returns the (mutated) pipe for chaining.
    """
    if pipe is None:
        return pipe

    # --- attention slicing ---------------------------------------------------
    try:
        pipe.enable_attention_slicing("max")
        logger.debug("attention_slicing=max enabled")
    except Exception as exc:  # pragma: no cover - best-effort
        logger.debug("attention_slicing not supported: %s", exc)

    # --- VAE tiling / slicing -----------------------------------------------
    vae = getattr(pipe, "vae", None)
    if vae is not None:
        try:
            pipe.enable_vae_tiling()
            logger.debug("vae_tiling enabled")
        except Exception as exc:
            logger.debug("vae_tiling not supported: %s", exc)
        try:
            pipe.enable_vae_slicing()
            logger.debug("vae_slicing enabled")
        except Exception as exc:
            logger.debug("vae_slicing not supported: %s", exc)

    # --- sequential CPU offload (the big one for CPU/low-VRAM) --------------
    try:
        pipe.enable_sequential_cpu_offload()
        logger.debug("sequential_cpu_offload enabled")
    except Exception as exc:
        logger.debug("sequential_cpu_offload not supported: %s", exc)

    return pipe


def clear_pipeline(pipe: Optional[Any]) -> None:
    """Move a pipeline off the compute device and release Python references.

 Safe to call on None. After this, torch.cuda.empty_cache() (no-op on CPU) and
 gc.collect() are invoked to nudge the allocator.
 """
    if pipe is None:
        return

    try:
        # diffusers pipelines expose .to("cpu") to move everything back to RAM
        pipe.to("cpu")
    except Exception as exc:  # pragma: no cover - best-effort
        logger.debug("pipe.to('cpu') failed: %s", exc)

    try:
        del pipe
    except Exception:  # pragma: no cover
        pass

    gc.collect()
    try:
        import torch as _torch

        if _torch.cuda.is_available():
            _torch.cuda.empty_cache()
    except Exception:  # pragma: no cover
        pass


@contextmanager
def ModelContext(pipe_getter, label: str = "model"):
    """Context manager that yields a pipeline and guarantees cleanup on exit.

    Usage:
        with ModelContext(lambda: load_wan_pipeline(), "wan-t2v") as pipe:
            frames = pipe(prompt=..., ...).frames
    # pipe is cleared automatically here
    """
    pipe = None
    try:
        pipe = pipe_getter()
        yield pipe
    finally:
        logger.info("releasing %s pipeline from memory", label)
        clear_pipeline(pipe)
