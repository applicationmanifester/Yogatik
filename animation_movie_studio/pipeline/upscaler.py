"""
animation-movie-studio / pipeline / upscaler.py

Video upscaling pipeline for feature-film delivery.

AI video models typically output 512x512, 768x768, or 1280x720. For a theatrical
or streaming feature film, we need 1080p or 4K (3840x2160).

Supports:
  - Real-ESRGAN (anime/animation-optimized upscaling)
  - FFmpeg lanczos/bicubic scaling (CPU fallback)
  - Tiled processing for 4K on limited VRAM
  - Per-shot upscaling before sequencer assembly
"""

from __future__ import annotations

import shutil
import subprocess
from dataclasses import dataclass
from enum import Enum
from pathlib import Path

from .config import resolve_ffmpeg_binary


class UpscaleBackend(Enum):
    REAL_ESRGAN = "realesrgan"
    FFMPEG_LANCZOS = "ffmpeg_lanczos"
    FFMPEG_BICUBIC = "ffmpeg_bicubic"
    NONE = "none"


@dataclass
class UpscaleJob:
    input_video: str
    output_video: str
    target_width: int = 3840
    target_height: int = 2160
    backend: UpscaleBackend = UpscaleBackend.REAL_ESRGAN
    tile_size: int = 512  # for Real-ESRGAN tiled processing
    fps: float = 60.0


class VideoUpscaler:
    """
    Upscales AI-generated video clips to feature-film resolution.

    For a 3-hour movie, every shot must be upscaled before final assembly.
    This processes shots independently so they can be distributed across GPUs.
    """

    def __init__(
        self,
        ffmpeg_path: str | None = None,
        realesrgan_model: str | None = None,  # e.g. "RealESRGAN_x4plus"
        device: str = "cuda",
        tile: int = 512,
    ):
        self.ffmpeg_path = ffmpeg_path or resolve_ffmpeg_binary("ffmpeg")
        self.realesrgan_model = realesrgan_model
        self.device = device
        self.tile = tile

    def upscale(self, job: UpscaleJob) -> dict:
        input_path = Path(job.input_video)
        output_path = Path(job.output_video)
        output_path.parent.mkdir(parents=True, exist_ok=True)

        if not input_path.exists():
            return {"status": "error", "error": f"Input not found: {input_path}"}

        if job.backend == UpscaleBackend.NONE:
            return self._copy(input_path, output_path, job.fps)

        if job.backend == UpscaleBackend.REAL_ESRGAN:
            return self._realesrgan(job, input_path, output_path)

        if job.backend == UpscaleBackend.FFMPEG_LANCZOS:
            return self._ffmpeg_scale(job, input_path, output_path, "lanczos")

        if job.backend == UpscaleBackend.FFMPEG_BICUBIC:
            return self._ffmpeg_scale(job, input_path, output_path, "bicubic")

        raise ValueError(f"Unknown upscale backend: {job.backend}")

    def _copy(self, input_path: Path, output_path: Path, fps: float) -> dict:
        cmd = [
            self.ffmpeg_path, "-y",
            "-i", str(input_path),
            "-r", str(fps),
            "-c:v", "libx264",
            "-preset", "fast",
            "-crf", "18",
            "-c:a", "copy",
            str(output_path),
        ]
        return self._run(cmd)

    def _realesrgan(self, job: UpscaleJob, input_path: Path, output_path: Path) -> dict:
        """
        Real-ESRGAN video upscaling.

        Requires realesrgan-ncnn-vulkan binary + model files.
        Works on extracted frames for tiled processing, then re-encodes.
        """
        rbin = shutil.which("realesrgan-ncnn-vulkan") or shutil.which("realesrgan")
        if not rbin or not self.realesrgan_model:
            return self._ffmpeg_scale(job, input_path, output_path, "lanczos")

        frames_dir = output_path.parent / f"{output_path.stem}_frames"
        frames_dir.mkdir(parents=True, exist_ok=True)

        # Extract frames
        extract_cmd = [
            self.ffmpeg_path, "-y",
            "-i", str(input_path),
            "-fps_mode", "passthrough",
            str(frames_dir / "%04d.png"),
        ]
        res = self._run(extract_cmd)
        if res["returncode"] != 0:
            return res

        # Upscale frames with Real-ESRGAN
        upscaled_dir = output_path.parent / f"{output_path.stem}_upscaled"
        upscaled_dir.mkdir(parents=True, exist_ok=True)

        r_cmd = [
            rbin,
            "-m", self.realesrgan_model,
            "-i", str(frames_dir),
            "-o", str(upscaled_dir),
            "-s", "4",  # 4x upscale; combine with ffmpeg scale if target isn't exactly 4x
            "-t", str(self.tile),
            "-d", self.device,
        ]
        res = self._run(r_cmd)
        if res["returncode"] != 0:
            return res

        # Re-encode to target resolution and fps
        fps_int = max(1, int(round(job.fps)))
        scale_filter = f"scale={job.target_width}:{job.target_height}:flags=lanczos,setsar=1"
        encode_cmd = [
            self.ffmpeg_path, "-y",
            "-framerate", str(job.fps),
            "-i", str(upscaled_dir / "%04d.png"),
            "-filter:v", scale_filter,
            "-fps_mode", "cfr",
            "-video_track_timescale", str(fps_int * 1000),
            "-c:v", "libx264",
            "-preset", "slow",
            "-crf", "17",
            "-pix_fmt", "yuv420p",
            "-c:a", "copy",
            str(output_path),
        ]
        try:
            return self._run(encode_cmd)
        finally:
            shutil.rmtree(frames_dir, ignore_errors=True)
            shutil.rmtree(upscaled_dir, ignore_errors=True)

    def _ffmpeg_scale(self, job: UpscaleJob, input_path: Path, output_path: Path, algo: str) -> dict:
        """Pure ffmpeg scaling (lanczos/bicubic) — CPU fallback, no AI models needed."""
        fps_int = max(1, int(round(job.fps)))
        scale_filter = f"fps={job.fps},scale={job.target_width}:{job.target_height}:flags={algo},setsar=1"
        cmd = [
            self.ffmpeg_path, "-y",
            "-i", str(input_path),
            "-filter:v", scale_filter,
            "-fps_mode", "cfr",
            "-video_track_timescale", str(fps_int * 1000),
            "-c:v", "libx264",
            "-preset", "slow",
            "-crf", "18",
            "-pix_fmt", "yuv420p",
            "-c:a", "copy",
            str(output_path),
        ]
        return self._run(cmd)

    def upscale_batch(self, jobs: list[UpscaleJob]) -> list[dict]:
        return [self.upscale(j) for j in jobs]

    def _run(self, cmd: list[str]) -> dict:
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=3600)
            return {
                "returncode": proc.returncode,
                "stdout": proc.stdout,
                "stderr": proc.stderr,
                "cmd": " ".join(cmd),
                "status": "ok" if proc.returncode == 0 else "error",
            }
        except subprocess.TimeoutExpired:
            return {
                "returncode": -1,
                "stdout": "",
                "stderr": "Command timed out after 1 hour",
                "cmd": " ".join(cmd),
                "status": "error",
            }
        except Exception as e:
            return {
                "returncode": -1,
                "stdout": "",
                "stderr": str(e),
                "cmd": " ".join(cmd),
                "status": "error",
            }


__all__ = [
    "UpscaleBackend",
    "UpscaleJob",
    "VideoUpscaler",
]
