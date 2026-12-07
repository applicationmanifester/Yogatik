"""
animation-movie-studio / pipeline / frame_interpolator.py

Frame interpolation pipeline to convert AI-generated low-fps video (typically
8-24 fps from SVD/Hunyuan/Wan2.1) into smooth 30 or 60 fps output for feature
films.

Supports multiple backends:
  - RIFE (Real-Time Intermediate Flow Estimation) - best quality, GPU accelerated
  - VFIM / FILM - frame interpolation via deep learning
  - FFmpeg minterpolate - CPU fallback, motion-compensated frame interpolation

For a 3-hour movie at 60fps = 648,000 frames. AI models generate ~8-24 frames
per clip. This module:
  1. Takes raw AI video clips (low fps)
  2. Interpolates intermediate frames to reach target fps
  3. Outputs clean, artifact-minimized intermediate files for ffmpeg assembly
"""

from __future__ import annotations

import math
import shutil
import subprocess
from dataclasses import dataclass
from enum import Enum
from pathlib import Path

from .config import resolve_ffmpeg_binary, resolve_rife_paths


class InterpolationBackend(Enum):
    RIFE = "rife"
    FFMPEG_MINTERPOLATE = "ffmpeg_minterpolate"
    NONE = "none"


@dataclass
class InterpolationJob:
    input_video: str
    output_video: str
    source_fps: float
    target_fps: float
    backend: InterpolationBackend = InterpolationBackend.RIFE
    scale_factor: float = 1.0  # 1.0 = no upscale, 2.0 = 2x via interpolator


class FrameInterpolator:
    """
    Orchestrates frame interpolation for animation clips.

    Usage:
        interp = FrameInterpolator(ffmpeg_path="/path/to/ffmpeg")
        job = InterpolationJob(
            input_video="shot_001_raw.mp4",
            output_video="shot_001_60fps.mp4",
            source_fps=8.0,
            target_fps=60.0,
            backend=InterpolationBackend.RIFE,
        )
        interp.interpolate(job)
    """

    def __init__(self, ffmpeg_path: str | None = None, rife_model_dir: str | None = None):
        self.ffmpeg_path = ffmpeg_path or resolve_ffmpeg_binary("ffmpeg")
        auto_rife_bin, auto_rife_model = resolve_rife_paths()
        self.rife_bin = auto_rife_bin
        self.rife_model_dir = rife_model_dir or auto_rife_model

    def interpolate(self, job: InterpolationJob) -> dict:
        """
        Run frame interpolation on a single clip.

        Returns a dict with status, output path, and any stderr.
        """
        input_path = Path(job.input_video)
        output_path = Path(job.output_video)
        output_path.parent.mkdir(parents=True, exist_ok=True)

        if job.backend == InterpolationBackend.NONE:
            # Just copy / remux without interpolation
            return self._copy_clip(input_path, output_path, job.target_fps)

        if job.backend == InterpolationBackend.RIFE:
            return self._interpolate_rife(job, input_path, output_path)

        if job.backend == InterpolationBackend.FFMPEG_MINTERPOLATE:
            return self._interpolate_ffmpeg(job, input_path, output_path)

        raise ValueError(f"Unknown backend: {job.backend}")

    def _copy_clip(self, input_path: Path, output_path: Path, target_fps: float) -> dict:
        """Resample to constant frame rate without motion interpolation."""
        fps_int = max(1, int(round(target_fps)))
        cmd = [
            self.ffmpeg_path, "-y",
            "-i", str(input_path),
            "-vf", f"fps={target_fps}",
            "-fps_mode", "cfr",
            "-video_track_timescale", str(fps_int * 1000),
            "-c:v", "libx264",
            "-preset", "fast",
            "-crf", "18",
            "-pix_fmt", "yuv420p",
            "-c:a", "copy",
            str(output_path),
        ]
        res = self._run_ffmpeg(cmd)
        res["method"] = "cfr_resample"
        return res

    def _interpolate_rife(self, job: InterpolationJob, input_path: Path, output_path: Path) -> dict:
        """
        RIFE frame interpolation.

        Requires the rife-ncnn-vulkan binary and model files.
        Falls back to ffmpeg minterpolate if RIFE is unavailable.
        """
        rife_bin = self.rife_bin or shutil.which("rife-ncnn-vulkan") or shutil.which("rife")
        if not rife_bin or not self.rife_model_dir:
            return self._interpolate_ffmpeg(job, input_path, output_path)

        frames_dir = output_path.parent / f"{output_path.stem}_frames"
        interpolated_dir = output_path.parent / f"{output_path.stem}_interp"
        frames_dir.mkdir(parents=True, exist_ok=True)
        interpolated_dir.mkdir(parents=True, exist_ok=True)

        try:
            extract_cmd = [
                self.ffmpeg_path, "-y",
                "-i", str(input_path),
                "-fps_mode", "passthrough",
                str(frames_dir / "%06d.png"),
            ]
            res = self._run_cmd(extract_cmd)
            if res["returncode"] != 0:
                return res

            src_frames = len(list(frames_dir.glob("*.png")))
            if src_frames < 2:
                return self._copy_clip(input_path, output_path, job.target_fps)

            src_fps = max(1.0, float(job.source_fps or 16.0))
            target_frames = max(src_frames, int(math.ceil(src_frames * (job.target_fps / src_fps))))

            rife_cmd = [
                rife_bin,
                "-m", self.rife_model_dir,
                "-i", str(frames_dir),
                "-o", str(interpolated_dir),
                "-n", str(target_frames),
            ]
            res = self._run_cmd(rife_cmd)
            if res["returncode"] != 0:
                return self._interpolate_ffmpeg(job, input_path, output_path)

            fps_int = max(1, int(round(job.target_fps)))
            encode_cmd = [
                self.ffmpeg_path, "-y",
                "-framerate", str(job.target_fps),
                "-i", str(interpolated_dir / "%08d.png"),
                "-fps_mode", "cfr",
                "-video_track_timescale", str(fps_int * 1000),
                "-c:v", "libx264",
                "-preset", "slow",
                "-crf", "17",
                "-pix_fmt", "yuv420p",
                str(output_path),
            ]
            res = self._run_ffmpeg(encode_cmd)
            res["method"] = "rife"
            return res
        finally:
            shutil.rmtree(frames_dir, ignore_errors=True)
            shutil.rmtree(interpolated_dir, ignore_errors=True)

    def _interpolate_ffmpeg(self, job: InterpolationJob, input_path: Path, output_path: Path) -> dict:
        """
        FFmpeg minterpolate - motion-compensated frame interpolation.
        """
        fps_filter = f"minterpolate=fps={job.target_fps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1"
        fps_int = max(1, int(round(job.target_fps)))

        cmd = [
            self.ffmpeg_path, "-y",
            "-i", str(input_path),
            "-vf", fps_filter,
            "-fps_mode", "cfr",
            "-video_track_timescale", str(fps_int * 1000),
            "-c:v", "libx264",
            "-preset", "slow",
            "-crf", "18",
            "-pix_fmt", "yuv420p",
            "-an",
            str(output_path),
        ]
        res = self._run_ffmpeg(cmd)
        res["method"] = "ffmpeg_minterpolate"
        return res

    def interpolate_batch(self, jobs: list[InterpolationJob]) -> list[dict]:
        """Run interpolation on multiple clips sequentially."""
        results = []
        for job in jobs:
            results.append(self.interpolate(job))
        return results

    def _run_cmd(self, cmd: list[str]) -> dict:
        try:
            proc = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                timeout=3600,  # 1 hour per command max
            )
            return {
                "returncode": proc.returncode,
                "stdout": proc.stdout,
                "stderr": proc.stderr,
                "cmd": " ".join(cmd),
            }
        except subprocess.TimeoutExpired:
            return {
                "returncode": -1,
                "stdout": "",
                "stderr": "Command timed out after 1 hour",
                "cmd": " ".join(cmd),
            }
        except Exception as e:
            return {
                "returncode": -1,
                "stdout": "",
                "stderr": str(e),
                "cmd": " ".join(cmd),
            }

    def _run_ffmpeg(self, cmd: list[str]) -> dict:
        res = self._run_cmd(cmd)
        res["tool"] = "ffmpeg"
        return res


__all__ = [
    "InterpolationBackend",
    "InterpolationJob",
    "FrameInterpolator",
]
