"""
animation-movie-studio / pipeline / movie_exporter.py

Final export stage.

Takes the sequencer's master_preview.mp4 and produces the deliverable
feature-length file(s) at the configured container spec (MP4 default, MOV optional),
including a 60fps variant if requested.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from .config import MovieConfig, ContainerSpec
from .ffmpeg_tools import FFmpegTools


class MovieExporter:
    """
    Converts the pre-master preview into final release file(s).

    Outputs:
      - exports/<movie>.mp4   (or .mov)
      - exports/<movie>_60fps.mp4   (optional 60fps deliverable)
    """

    def __init__(self, config: MovieConfig):
        self.config = config
        self.ffmpeg = FFmpegTools(
            ffmpeg_bin=config.ffmpeg_bin,
            ffprobe_bin=config.ffprobe_bin,
        )

    def export(self, preview_path: str | Path,
               movie_name: str | None = None,
               also_60fps: bool = False) -> dict[str, str]:
        """
        Export final deliverables from the preview master.

        Returns dict of label -> output file path.
        """
        name = movie_name or self.config.name
        out_dir = self.config.paths.exports_dir
        out_dir.mkdir(parents=True, exist_ok=True)

        results: dict[str, str] = {}

        spec = {
            "video_codec": self.config.container.video_codec,
            "crf": self.config.container.crf,
            "preset": self.config.container.preset,
            "pix_fmt": self.config.container.pix_fmt,
            "audio_codec": self.config.container.audio_codec,
            "audio_bitrate": self.config.container.audio_bitrate,
        }

        # Primary deliverable at target fps (stream-copy video & audio when MP4/H.264 already matches)
        primary_ext = self.config.container.container
        primary_path = out_dir / f"{name}.{primary_ext}"
        preview_cadence = self.ffmpeg.probe_cadence(preview_path)
        can_copy_video = (
            preview_cadence.get("width") == self.config.target.width
            and preview_cadence.get("height") == self.config.target.height
            and abs(preview_cadence.get("r_fps", 0) - self.config.target.fps) < 0.05
            and preview_cadence.get("is_cfr", False)
        )
        self.ffmpeg.mux_video_audio(
            video_path=preview_path,
            audio_path=preview_path,
            output_path=primary_path,
            container_spec=spec,
            copy_video=can_copy_video,
        )
        results["primary"] = str(primary_path)

        # Optional 60fps deliverable
        if also_60fps and self.config.target.fps != 60:
            fps60_path = out_dir / f"{name}_60fps.{primary_ext}"
            cmd = [
                self.ffmpeg.ffmpeg, "-y",
                "-i", str(preview_path),
                "-filter:v", "fps=60",
                "-fps_mode", "cfr",
                "-video_track_timescale", "60000",
                "-c:v", spec["video_codec"],
                "-crf", str(spec["crf"]),
                "-preset", spec["preset"],
                "-pix_fmt", spec["pix_fmt"],
                "-c:a", "copy",
                "-movflags", "+faststart",
                "-shortest",
                str(fps60_path),
            ]
            import subprocess
            subprocess.run(cmd, check=True, capture_output=True)
            results["60fps"] = str(fps60_path)

        # Write a manifest sidecar with cadence & audio verification metrics
        primary_cadence = self.ffmpeg.probe_cadence(primary_path)
        audio_stats = self.ffmpeg.probe_audio_stats(primary_path)
        manifest = {
            "movie_name": name,
            "container": primary_ext,
            "target_fps": self.config.target.fps,
            "resolution": f"{self.config.target.width}x{self.config.target.height}",
            "cadence": primary_cadence,
            "audio_stats": audio_stats,
            "files": results,
        }
        manifest_path = out_dir / f"{name}_export_manifest.json"
        manifest_path.write_text(__import__("json").dumps(manifest, indent=2), encoding="utf-8")
        results["manifest"] = str(manifest_path)

        return results


__all__ = ["MovieExporter"]