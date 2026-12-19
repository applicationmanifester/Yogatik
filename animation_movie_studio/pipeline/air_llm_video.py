"""
animation-movie-studio / pipeline / air_llm_video.py

Wan 2.1 (T2V + I2V) local video generation engine.

Uses the *downloaded* `wan2.1-t2v-1.3b` model folder via HuggingFace diffusers.
Provides:

  Wan2V1VideoGenerator
    - load_t2v(model_dir)        -> WanPipeline        (text -> video)
    - load_i2v(model_dir)        -> WanImageToVideoPipeline  (image + text -> video)
    - generate_t2v(...)          -> list[PIL.Image] frames
    - generate_i2v(...)          -> list[PIL.Image] frames
    - save_video(frames, path)   -> MP4 via imageio/ffmpeg

All pipelines are wrapped with memory optimisations for CPU-only / low-VRAM:
  * enable_attention_slicing("max")
  * enable_vae_tiling() / enable_vae_slicing()
  * enable_sequential_cpu_offload()
"""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import List, Optional, Tuple

import torch
from PIL import Image

from .video_memory import apply_cpu_offload, estimate_vram_needed, clear_pipeline

logger = logging.getLogger("yogatik.air_llm_video")

# Quality-oriented defaults for local LLM video rendering.
# Wan 2.1 natively supports ~49 frames at native resolution; AnimateDiff works best at shorter loopable clips.
DEFAULT_NUM_FRAMES = 49
DEFAULT_HEIGHT = 720
DEFAULT_WIDTH = 1280         # Wan 2.1 prefers width % 16 == 0; 1280 = 80*16
DEFAULT_NUM_STEPS = 35
DEFAULT_GUIDANCE_SCALE = 6.5

# Wan 2.1 expects FPS in its config; we write MP4 at this rate.
DEFAULT_FPS = 12

# Model-family presets — overrides the global defaults above when a preset is selected.
MODEL_PRESETS: dict[str, dict] = {
    "wan": {
        "dtype": torch.float16,
        "steps": 40,
        "guidance": 6.0,
        "frames": 81,
        "height": 720,
        "width": 1280,
        "fps": 12,
        "vae_tiling": True,
        "vae_slicing": True,
        "negative_prompt": (
            "flickering, morphing, distorted, low-resolution, blurry, "
            "jittery, inconsistent anatomy, watermark, text, logo"
        ),
    },
    "animatediff": {
        "dtype": torch.float16,
        "steps": 30,
        "guidance": 7.5,
        "frames": 16,
        "height": 576,
        "width": 1024,
        "fps": 8,
        "motion_bucket": 127,
        "vae_tiling": True,
        "vae_slicing": True,
        "negative_prompt": (
            "flickering, morphing, distorted, low-resolution, blurry, "
            "jittery, inconsistent anatomy, watermark, text, logo"
        ),
    },
}


@dataclass
class WanVideoResult:
    frames: List[Image.Image]
    fps: int
    size: Tuple[int, int]
    prompt: str
    negative_prompt: Optional[str]
    num_inference_steps: int
    model: str  # "wan-2.1-t2v-1.3b" | "wan-2.1-i2v-1.3b"


class Wan2V1VideoGenerator:
    """Wan 2.1 text-to-video and image-to-video generator (local, diffusers-backed)."""

    def __init__(self, model_dir: str | Path, device: str = "cpu", dtype: torch.dtype = torch.float16):
        self.model_dir = Path(model_dir)
        self.device = device
        self.dtype = dtype
        self._t2v_pipe: Optional[object] = None
        self._i2v_pipe: Optional[object] = None

    # ------------------------------------------------------------------ loaders

    def load_t2v(self) -> object:
        """Load Wan 2.1 T2V pipeline (text -> video). Cached after first load."""
        if self._t2v_pipe is not None:
            return self._t2v_pipe

        from diffusers import WanPipeline

        logger.info("Loading Wan 2.1 T2V pipeline from %s", self.model_dir)
        pipe = WanPipeline.from_pretrained(
            str(self.model_dir),
            torch_dtype=self.dtype,
            use_safetensors=True,
        )
        pipe = pipe.to(self.device)
        apply_cpu_offload(pipe)
        pipe.enable_vae_slicing()
        pipe.enable_vae_tiling()
        self._t2v_pipe = pipe
        logger.info("Wan 2.1 T2V pipeline loaded (offload=%s, vae_tiling/slicing=on)", self.device)
        return pipe

    def load_i2v(self) -> object:
        """Load Wan 2.1 I2V pipeline (image + text -> video). Cached after first load."""
        if self._i2v_pipe is not None:
            return self._i2v_pipe

        from diffusers import WanImageToVideoPipeline

        logger.info("Loading Wan 2.1 I2V pipeline from %s", self.model_dir)
        pipe = WanImageToVideoPipeline.from_pretrained(
            str(self.model_dir),
            torch_dtype=self.dtype,
            use_safetensors=True,
        )
        pipe = pipe.to(self.device)
        apply_cpu_offload(pipe)
        pipe.enable_vae_slicing()
        pipe.enable_vae_tiling()
        self._i2v_pipe = pipe
        logger.info("Wan 2.1 I2V pipeline loaded (offload=%s, vae_tiling/slicing=on)", self.device)
        return pipe

    def unload_all(self) -> None:
        """Release both pipelines from memory."""
        if self._t2v_pipe is not None:
            clear_pipeline(self._t2v_pipe)
            self._t2v_pipe = None
        if self._i2v_pipe is not None:
            clear_pipeline(self._i2v_pipe)
            self._i2v_pipe = None

    # ---------------------------------------------------------------- generation

    def generate_t2v(
        self,
        prompt: str,
        *,
        negative_prompt: Optional[str] = None,
        num_frames: int = DEFAULT_NUM_FRAMES,
        height: int = DEFAULT_HEIGHT,
        width: int = DEFAULT_WIDTH,
        num_inference_steps: int = DEFAULT_NUM_STEPS,
        guidance_scale: float = DEFAULT_GUIDANCE_SCALE,
        seed: Optional[int] = None,
    ) -> WanVideoResult:
        """Generate video frames from a text prompt using Wan 2.1 T2V."""
        pipe = self.load_t2v()

        generator = None
        if seed is not None:
            generator = torch.Generator(device=self.device).manual_seed(seed)

        # Diffusers >=0.33: `output_type="pil"` returns PIL images directly.
        result = pipe(
            prompt=prompt,
            negative_prompt=negative_prompt,
            num_frames=num_frames,
            height=height,
            width=width,
            num_inference_steps=num_inference_steps,
            guidance_scale=guidance_scale,
            generator=generator,
            output_type="pil",
        )

        frames: List[Image.Image] = result.frames  # type: ignore[attr-defined]
        logger.info(
            "Wan T2V generated %d frames (%dx%d) from prompt=%r",
            len(frames), width, height, prompt,
        )
        return WanVideoResult(
            frames=frames,
            fps=DEFAULT_FPS,
            size=(width, height),
            prompt=prompt,
            negative_prompt=negative_prompt,
            num_inference_steps=num_inference_steps,
            model="wan-2.1-t2v-1.3b",
        )

    def generate_i2v(
        self,
        image: Image.Image,
        prompt: str,
        *,
        negative_prompt: Optional[str] = None,
        num_frames: int = DEFAULT_NUM_FRAMES,
        height: int = DEFAULT_HEIGHT,
        width: int = DEFAULT_WIDTH,
        num_inference_steps: int = DEFAULT_NUM_STEPS,
        guidance_scale: float = DEFAULT_GUIDANCE_SCALE,
        strength: float = 0.7,
        seed: Optional[int] = None,
    ) -> WanVideoResult:
        """Generate video frames from an input image + prompt using Wan 2.1 I2V."""
        pipe = self.load_i2v()

        # Resize input image to the generation size so the VAE accepts it.
        image = image.convert("RGB").resize((width, height))

        generator = None
        if seed is not None:
            generator = torch.Generator(device=self.device).manual_seed(seed)

        result = pipe(
            image=image,
            prompt=prompt,
            negative_prompt=negative_prompt,
            num_frames=num_frames,
            height=height,
            width=width,
            num_inference_steps=num_inference_steps,
            guidance_scale=guidance_scale,
            strength=strength,
            generator=generator,
            output_type="pil",
        )

        frames: List[Image.Image] = result.frames  # type: ignore[attr-defined]
        logger.info(
            "Wan I2V generated %d frames (%dx%d) from prompt=%r",
            len(frames), width, height, prompt,
        )
        return WanVideoResult(
            frames=frames,
            fps=DEFAULT_FPS,
            size=(width, height),
            prompt=prompt,
            negative_prompt=negative_prompt,
            num_inference_steps=num_inference_steps,
            model="wan-2.1-i2v-1.3b",
        )

    # ------------------------------------------------------------------ export

    @staticmethod
    def save_video(
        frames: List[Image.Image],
        output_path: str | Path,
        fps: int = DEFAULT_FPS,
    ) -> Path:
        """Save a list of PIL frames to an MP4 file.

        Tries imageio-ffmpeg first, then falls back to writing individual PNG
        frames plus an ffmpeg CLI call if available.
        """
        output_path = Path(output_path)
        output_path.parent.mkdir(parents=True, exist_ok=True)

        if not frames:
            raise ValueError("No frames to save")

        size = frames[0].size  # (width, height)

        # --- try imageio-ffmpeg ------------------------------------------------
        try:
            import imageio  # type: ignore

            writer = imageio.get_writer(
                str(output_path), fps=fps, codec="libx264",
                ffmpeg_params=["-pix_fmt", "yuv420p", "-crf", "18"],
            )
            for frame in frames:
                writer.append_data(frame.convert("RGB"))
            writer.close()
            logger.info("Saved %d-frame video to %s via imageio", len(frames), output_path)
            return output_path
        except Exception as exc:  # pragma: no cover - fallback path
            logger.debug("imageio-ffmpeg unavailable (%s); trying ffmpeg CLI", exc)

        # --- fallback: write PNGs + ffmpeg CLI ----------------------------------
        tmp_dir = output_path.parent / (output_path.stem + "_frames")
        tmp_dir.mkdir(parents=True, exist_ok=True)
        for idx, frame in enumerate(frames):
            frame.save(tmp_dir / f"frame_{idx:04d}.png")

        import subprocess

        cmd = [
            "ffmpeg", "-y",
            "-framerate", str(fps),
            "-i", str(tmp_dir / "frame_%04d.png"),
            "-c:v", "libx264",
            "-pix_fmt", "yuv420p",
            "-crf", "18",
            str(output_path),
        ]
        try:
            subprocess.run(cmd, check=True, capture_output=True)
            logger.info("Saved %d-frame video to %s via ffmpeg CLI", len(frames), output_path)
        except FileNotFoundError:
            logger.warning(
                "ffmpeg not found; leaving %d PNG frames in %s (no MP4 produced)",
                len(frames), tmp_dir,
            )
            return tmp_dir / "frame_0000.png"
        except subprocess.CalledProcessError as exc:
            logger.error("ffmpeg failed: %s", exc.stderr.decode() if exc.stderr else exc)
            raise

        # cleanup temp frames
        try:
            for f in tmp_dir.iterdir():
                f.unlink()
            tmp_dir.rmdir()
        except Exception:  # pragma: no cover
            pass

        return output_path


# ============================================================================
# Backward-compatible aliases / wrappers
# ============================================================================
# The older unified_video.py imports `AirLLMVideoRenderer` and `AirLLMVideoResult`
# from this module. We keep those names working by wrapping the new generators.

from dataclasses import dataclass as _dataclass
from typing import List as _List


@_dataclass
class AirLLMVideoResult:
    """Backward-compatible result wrapper used by unified_video.py."""

    success: bool = False
    engine_used: str = "airllm"
    outputs: _List[str] = None  # type: ignore[assignment]
    prompt: str = ""
    generation_time_sec: float = 0.0
    peak_vram_mb: float = 0.0
    frames_per_second: float = 0.0
    error: Optional[str] = None
    config: Optional[object] = None
    metadata: dict = None  # type: ignore[assignment]

    def __post_init__(self):
        if self.outputs is None:
            self.outputs = []
        if self.metadata is None:
            self.metadata = {}


class AirLLMVideoRenderer:
    """Backward-compatible renderer wrapping Wan 2.1 or AnimateDiff.

    Constructor signature matches what unified_video.py used to pass:

        AirLLMVideoRenderer(
            model_id=...,          # Wan model dir OR AnimateDiff base model dir
            model_family="wan" | "animatediff",
            device=...,
            dtype=...,
            mode=...,              # offload mode string (kept for compat)
            max_vram_mb=...,       # kept for compat
            output_dir=...,        # where MP4s are written
            motion_adapter_path=...,  # only for animatediff
        )
    """

    def __init__(
        self,
        model_id: str | Path,
        model_family: str = "wan",
        device: str = "cpu",
        dtype: Optional[torch.dtype] = None,
        mode: str = "sequential_cpu_offload",
        max_vram_mb: int = 8000,
        output_dir: str | Path = "./animation_movie_studio/outputs",
        motion_adapter_path: Optional[str | Path] = None,
    ):
        self.model_id = Path(model_id)
        self.model_family = model_family.lower()
        self.device = device
        self.dtype = dtype or torch.float16
        self.mode = mode
        self.max_vram_mb = max_vram_mb
        self.output_dir = Path(output_dir)
        self.motion_adapter_path = Path(motion_adapter_path) if motion_adapter_path else None

        self._wan: Optional[Wan2V1VideoGenerator] = None
        self._animatediff: Optional[AnimateDiffVideoGenerator] = None
        self._last_output_path: Optional[Path] = None

    # ------------------------------------------------------------------ load

    def load_pipeline(self) -> None:
        if self.model_family == "animatediff":
            if self._animatediff is None:
                base = self.model_id
                adapter = self.motion_adapter_path or (
                    Path("animation_movie_studio/models/animatediff-motion-adapter-v1-5-3")
                )
                self._animatediff = AnimateDiffVideoGenerator(
                    base_model_path=base,
                    adapter_path=adapter,
                    device=self.device,
                    dtype=self.dtype,
                )
            self._animatediff.load()
        else:
            # default: Wan 2.1 T2V/I2V
            if self._wan is None:
                self._wan = Wan2V1VideoGenerator(
                    model_dir=self.model_id,
                    device=self.device,
                    dtype=self.dtype,
                )

    # ---------------------------------------------------------------- generate

    def generate_video(
        self,
        prompt: str,
        *,
        negative_prompt: Optional[str] = None,
        num_frames: int = DEFAULT_NUM_FRAMES,
        height: int = DEFAULT_HEIGHT,
        width: int = DEFAULT_WIDTH,
        num_inference_steps: int = DEFAULT_NUM_STEPS,
        guidance_scale: float = DEFAULT_GUIDANCE_SCALE,
        seed: Optional[int] = None,
        image: Optional[Image.Image] = None,
        preset: Optional[str] = None,
    ) -> AirLLMVideoResult:
        """Generate video and save to MP4. Returns an AirLLMVideoResult."""
        # Apply model-family preset if requested (overrides explicit params only if they are defaults).
        if preset is not None:
            p = MODEL_PRESETS.get(preset.lower())
            if p:
                if num_frames == DEFAULT_NUM_FRAMES:
                    num_frames = p["frames"]
                if height == DEFAULT_HEIGHT:
                    height = p["height"]
                if width == DEFAULT_WIDTH:
                    width = p["width"]
                if num_inference_steps == DEFAULT_NUM_STEPS:
                    num_inference_steps = p["steps"]
                if guidance_scale == DEFAULT_GUIDANCE_SCALE:
                    guidance_scale = p["guidance"]
                if negative_prompt is None:
                    negative_prompt = p.get("negative_prompt")

        import time as _time

        t0 = _time.perf_counter()
        self.output_dir.mkdir(parents=True, exist_ok=True)

        try:
            if self.model_family == "animatediff":
                pipe = self._animatediff or self._get_animatediff()
                if image is not None:
                    res = pipe.generate_i2v(
                        image=image, prompt=prompt, negative_prompt=negative_prompt,
                        num_frames=num_frames, height=height, width=width,
                        num_inference_steps=num_inference_steps,
                        guidance_scale=guidance_scale, seed=seed,
                    )
                else:
                    res = pipe.generate_t2v(
                        prompt=prompt, negative_prompt=negative_prompt,
                        num_frames=num_frames, height=height, width=width,
                        num_inference_steps=num_inference_steps,
                        guidance_scale=guidance_scale, seed=seed,
                    )
            else:
                pipe = self._wan or self._get_wan()
                if image is not None:
                    res = pipe.generate_i2v(
                        image=image, prompt=prompt, negative_prompt=negative_prompt,
                        num_frames=num_frames, height=height, width=width,
                        num_inference_steps=num_inference_steps,
                        guidance_scale=guidance_scale, seed=seed,
                    )
                else:
                    res = pipe.generate_t2v(
                        prompt=prompt, negative_prompt=negative_prompt,
                        num_frames=num_frames, height=height, width=width,
                        num_inference_steps=num_inference_steps,
                        guidance_scale=guidance_scale, seed=seed,
                    )

            # Save MP4.
            out_name = f"airllm_{self.model_family}_{int(_time.time())}.mp4"
            out_path = self.output_dir / out_name
            saved = self.save_video(res.frames, out_path, fps=res.fps)
            self._last_output_path = Path(saved)

            gen_time = _time.perf_counter() - t0
            return AirLLMVideoResult(
                success=True,
                engine_used=f"airllm_{self.model_family}",
                outputs=[str(saved)],
                prompt=res.prompt,
                generation_time_sec=gen_time,
                peak_vram_mb=0.0,
                frames_per_second=(len(res.frames) / gen_time) if gen_time > 0 else 0.0,
                metadata={
                    "model": res.model,
                    "backend": res.backend if hasattr(res, "backend") else self.model_family,
                    "fps": res.fps,
                    "size": res.size,
                    "num_frames": len(res.frames),
                },
            )

        except Exception as exc:  # pragma: no cover - report via result
            gen_time = _time.perf_counter() - t0
            logger.exception("AirLLMVideoRenderer.generate_video failed")
            return AirLLMVideoResult(
                success=False,
                engine_used=f"airllm_{self.model_family}",
                outputs=[],
                prompt=prompt,
                generation_time_sec=gen_time,
                peak_vram_mb=0.0,
                frames_per_second=0.0,
                error=str(exc),
            )

    # ---------------------------------------------------------------- long video (latent windowing)

    def generate_long_video(
        self,
        prompt: str,
        *,
        total_seconds: float = 6.0,
        chunk_frames: int = 24,
        overlap_frames: int = 4,
        negative_prompt: Optional[str] = None,
        num_inference_steps: int = DEFAULT_NUM_STEPS,
        guidance_scale: float = DEFAULT_GUIDANCE_SCALE,
        seed: Optional[int] = None,
        preset: Optional[str] = None,
    ) -> AirLLMVideoResult:
        """Generate a longer video by windowing overlapping latent chunks.

        Splits the request into overlapping chunks, conditions each subsequent
        chunk on the last frame of the previous one (image-to-video continuity),
        then concatenates with crossfade. Best for Wan 2.1 I2V continuity.
        """
        import time as _time

        t0 = _time.perf_counter()
        self.output_dir.mkdir(parents=True, exist_ok=True)

        if preset is not None:
            p = MODEL_PRESETS.get(preset.lower())
            if p:
                if num_inference_steps == DEFAULT_NUM_STEPS:
                    num_inference_steps = p["steps"]
                if guidance_scale == DEFAULT_GUIDANCE_SCALE:
                    guidance_scale = p["guidance"]
                if negative_prompt is None:
                    negative_prompt = p.get("negative_prompt")

        fps = DEFAULT_FPS
        total_frames = max(chunk_frames, int(total_seconds * fps))
        chunk_frames = min(chunk_frames, total_frames)
        overlap_frames = min(overlap_frames, chunk_frames // 2)

        try:
            pipe = self._wan or self._get_wan()
            frames_out: list = []
            last_frame_image = None
            chunk_start = 0

            while chunk_start < total_frames:
                n_frames_this_chunk = min(chunk_frames, total_frames - chunk_start)
                if last_frame_image is not None:
                    res = pipe.generate_i2v(
                        image=last_frame_image,
                        prompt=prompt,
                        negative_prompt=negative_prompt,
                        num_frames=n_frames_this_chunk,
                        height=DEFAULT_HEIGHT,
                        width=DEFAULT_WIDTH,
                        num_inference_steps=num_inference_steps,
                        guidance_scale=guidance_scale,
                        seed=seed,
                    )
                else:
                    res = pipe.generate_t2v(
                        prompt=prompt,
                        negative_prompt=negative_prompt,
                        num_frames=n_frames_this_chunk,
                        height=DEFAULT_HEIGHT,
                        width=DEFAULT_WIDTH,
                        num_inference_steps=num_inference_steps,
                        guidance_scale=guidance_scale,
                        seed=seed,
                    )

                chunk_frames_list = list(res.frames)
                if frames_out and overlap_frames > 0:
                    # Crossfade the overlapping region.
                    blend = overlap_frames
                    for i in range(blend):
                        alpha = (i + 1) / (blend + 1)
                        idx = len(frames_out) - blend + i
                        if 0 <= idx < len(frames_out):
                            a = frames_out[idx].convert("RGBA")
                            b = chunk_frames_list[i].convert("RGBA")
                            blended = Image.blend(a, b, alpha)
                            frames_out[idx] = blended.convert("RGB")

                frames_out.extend(chunk_frames_list[overlap_frames:] if frames_out else chunk_frames_list)
                last_frame_image = chunk_frames_list[-1]
                chunk_start += n_frames_this_chunk - overlap_frames

            out_name = f"airllm_long_{self.model_family}_{int(_time.time())}.mp4"
            out_path = self.output_dir / out_name
            saved = self.save_video(frames_out, out_path, fps=fps)
            self._last_output_path = Path(saved)

            gen_time = _time.perf_counter() - t0
            return AirLLMVideoResult(
                success=True,
                engine_used=f"airllm_long_{self.model_family}",
                outputs=[str(saved)],
                prompt=prompt,
                generation_time_sec=gen_time,
                peak_vram_mb=0.0,
                frames_per_second=(len(frames_out) / gen_time) if gen_time > 0 else 0.0,
                metadata={
                    "model": res.model,
                    "backend": res.backend if hasattr(res, "backend") else self.model_family,
                    "fps": fps,
                    "size": [DEFAULT_WIDTH, DEFAULT_HEIGHT],
                    "num_frames": len(frames_out),
                },
            )

        except Exception as exc:
            gen_time = _time.perf_counter() - t0
            logger.exception("AirLLMVideoRenderer.generate_long_video failed")
            return AirLLMVideoResult(
                success=False,
                engine_used=f"airllm_long_{self.model_family}",
                outputs=[],
                prompt=prompt,
                generation_time_sec=gen_time,
                peak_vram_mb=0.0,
                frames_per_second=0.0,
                error=str(exc),
            )

    # ------------------------------------------------------------------ helpers

    def _get_wan(self) -> Wan2V1VideoGenerator:
        if self._wan is None:
            self._wan = Wan2V1VideoGenerator(
                model_dir=self.model_id, device=self.device, dtype=self.dtype,
            )
        return self._wan

    def _get_animatediff(self) -> AnimateDiffVideoGenerator:
        if self._animatediff is None:
            self._animatediff = AnimateDiffVideoGenerator(
                base_model_path=self.model_id,
                adapter_path=self.motion_adapter_path or Path(
                    "animation_movie_studio/models/animatediff-motion-adapter-v1-5-3"
                ),
                device=self.device,
                dtype=self.dtype,
            )
        return self._animatediff

    # ------------------------------------------------------------------ unload

    def unload_all(self) -> None:
        if self._wan is not None:
            self._wan.unload_all()
            self._wan = None
        if self._animatediff is not None:
            self._animatediff.unload()
            self._animatediff = None

    # Alias kept for compatibility with code that calls .unload_all()
    def unload(self) -> None:
        self.unload_all()


# Public alias so `from air_llm_video import Wan2V1VideoGenerator as AirLLMVideoRenderer` works too.
AirLLMVideoRenderer.__module__ = __name__
