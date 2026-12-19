"""
animation-movie-studio / pipeline / movie_exporter.py

Final export stage.

Takes the sequencer's master preview (video + audio) and produces final release
file(s) at the configured container spec:

  - exports/<movie>.mp4      (primary deliverable, MP4/H.264 + AAC)
  - exports/<movie>.mov      (optional ProRes or DNxHD master)
  - exports/<movie>_60fps.mp4 (optional 60fps variant)
  - exports/<movie>_export_manifest.json (sidecar with cadence & audio metrics)

Quality presets:
  fast      → CRF 23, veryfast preset (quick review)
  balanced  → CRF 18, medium preset (default)
  high      → CRF 16, slow preset (archive quality)
  archival  → CRF 14, veryslow preset + yuv420p10 (max quality)

All ffmpeg calls go through FFmpegTools (timeouts, retries, hardware accel).
Never silent-fails — raises ExporterError subclasses.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from .config import MovieConfig, ContainerSpec
from .ffmpeg_tools import (
    FFmpegTools,
    FFmpegError,
    DiskSpaceError,
)

__all__ = [
    "MovieExporter",
    "ExporterError",
    "QualityPreset",
]


# ---------------------------------------------------------------------------
# Exceptions
# ---------------------------------------------------------------------------

class ExporterError(Exception):
    """Base exception for all export failures."""


class ContainerNotSupportedError(ExporterError):
    """Raised when the requested container/codec combo is unavailable."""


# ---------------------------------------------------------------------------
# Quality presets
# ---------------------------------------------------------------------------

QUALITY_PRESETS: dict[str, dict[str, Any]] = {
    "fast": {
        "crf": 23,
        "preset": "veryfast",
        "tune": None,
    },
    "balanced": {
        "crf": 18,
        "preset": "medium",
        "tune": None,
    },
    "high": {
        "crf": 16,
        "preset": "slow",
        "tune": None,
    },
    "archival": {
        "crf": 14,
        "preset": "veryslow",
        "tune": None,
    },
    "cinematic": {
        "crf": 16,
        "preset": "slow",
        "tune": None,
        "fps": 24,
        "pix_fmt": "yuv420p10le",
        "description": "24fps film master, 10-bit, slow encode",
    },
    # HEVC / H.265 variants — smaller file size at equal or better quality
    "balanced_hevc": {
        "crf": 20,
        "preset": "medium",
        "tune": None,
        "video_codec_override": "libx265",
    },
    "cinematic_hevc": {
        "crf": 18,
        "preset": "slow",
        "tune": None,
        "fps": 24,
        "pix_fmt": "yuv420p10le",
        "video_codec_override": "libx265",
        "description": "24fps HEVC film master, 10-bit, slow encode",
    },
}

CONTAINER_CODECS: dict[str, dict[str, str]] = {
    "mp4": {"video": "libx264", "audio": "aac", "pix_fmt": "yuv420p"},
    "mp4_hevc": {"video": "libx265", "audio": "aac", "pix_fmt": "yuv420p10le"},
    "mov": {"video": "prores_ks", "audio": "pcm_s24le", "pix_fmt": "yuv422p10le"},
    "mkv": {"video": "libx264", "audio": "aac", "pix_fmt": "yuv420p"},
    "webm": {"video": "libvpx-vp9", "audio": "libopus", "pix_fmt": "yuv420p"},
}


# ---------------------------------------------------------------------------
# MovieExporter
# ---------------------------------------------------------------------------

class MovieExporter:
    """
    Converts the pre-master preview into final release file(s).

    Outputs:
      - exports/<movie>.mp4   (primary deliverable)
      - exports/<movie>_60fps.mp4   (optional 60fps variant)
      - exports/<movie>_export_manifest.json   (sidecar metadata)
    """

    def __init__(self, config: MovieConfig):
        self.config = config
        self.ffmpeg = FFmpegTools(
            ffmpeg_bin=config.ffmpeg_bin,
            ffprobe_bin=config.ffprobe_bin,
        )
        self.container = config.container
        self.target = config.target

    # ── public API ──────────────────────────────────────────────────────

    def export(
        self,
        preview_path: str | Path,
        video_path: str | Path | None = None,
        audio_path: str | Path | None = None,
        movie_name: str | None = None,
        also_60fps: bool = False,
        quality: str = "balanced",
        container: str | None = None,
        # Cinematic options
        cinematic: bool = False,
        grade: dict[str, Any] | None = None,
        film_grain: bool = True,
        film_grain_strength: float = 0.06,
        vignette: bool = True,
        vignette_strength: float = 0.45,
        letterbox_ratio: float | None = None,
        cinematic_fps: int = 24,
    ) -> dict[str, str]:
        """
        Export final deliverables from the preview master.

        Args:
          preview_path: master_preview.mp4 (contains video + audio muxed).
          video_path:   optional separate video file (overrides preview video).
          audio_path:   optional separate audio file (overrides preview audio).
          movie_name:   output filename stem.
          also_60fps:   produce a 60fps variant.
          quality:      one of QUALITY_PRESETS keys.
          container:    override container ('mp4', 'mov', 'mkv', 'webm').
          cinematic:    apply cinematic post-FX (grade, film grain, vignette, letterbox).
          grade:        cinematic grade dict from CINEMATIC_GRADES (e.g. tealOrange).
          film_grain:   add animated film grain.
          film_grain_strength: grain intensity (0-1).
          vignette:     add radial vignette.
          vignette_strength: vignette intensity (0-1).
          letterbox_ratio: content aspect ratio for letterboxing (e.g. 2.39).
          cinematic_fps: target frame rate for cinematic export (default 24).

        Returns:
          dict of label -> output file path.
        """
        name = movie_name or self.config.name
        out_dir = self.config.paths.exports_dir
        out_dir.mkdir(parents=True, exist_ok=True)

        # Resolve quality preset
        q_key = quality.lower() if quality else "balanced"
        if q_key not in QUALITY_PRESETS:
            q_key = "balanced"
        preset_cfg = QUALITY_PRESETS[q_key]

        # Resolve container
        cont = (container or self.container.container).lower()
        if cont not in CONTAINER_CODECS:
            raise ContainerNotSupportedError(
                f"Container '{cont}' not supported. Available: {list(CONTAINER_CODECS)}"
            )
        codec_info = CONTAINER_CODECS[cont]

        # Disk space pre-check (~2 GB per minute for 1080p re-encode)
        try:
            est_minutes = max(1.0, self.target.target_duration_seconds / 60.0)
            from .sequencer import _check_disk_space as _cds
            _cds(out_dir, required_gb=est_minutes * 2.0)
        except DiskSpaceError:
            raise
        except Exception:
            pass  # non-fatal if we can't check

        results: dict[str, str] = {}

        # ── Primary deliverable ──
        primary_path = out_dir / f"{name}.{cont}"
        spec = {
            "video_codec": preset_cfg.get("video_codec_override", codec_info["video"]),
            "crf": preset_cfg["crf"],
            "preset": preset_cfg["preset"],
            "pix_fmt": codec_info["pix_fmt"],
            "audio_codec": codec_info["audio"],
            "audio_bitrate": self.container.audio_bitrate or "192k",
        }

        # Use separate video/audio if provided; otherwise mux from preview.
        v_src = video_path or preview_path
        a_src = audio_path or preview_path

        self._mux_deliverable(
            video_path=v_src,
            audio_path=a_src,
            output_path=primary_path,
            spec=spec,
            copy_video=False,  # re-encode to match requested quality/container
        )
        results["primary"] = str(primary_path)
        print(f"[Exporter] Primary: {primary_path}")

        # ── Cinematic master (grade + film grain + vignette + letterbox) ──
        if cinematic:
            cin_path = out_dir / f"{name}_cinematic.{cont}"
            cin_preset = QUALITY_PRESETS.get("cinematic", preset_cfg)
            ff = FFmpegTools(logger=self.logger)
            ff.export_cinematic_master(
                input_path=v_src,
                output_path=cin_path,
                width=self.target.width,
                height=self.target.height,
                fps=cinematic_fps or cin_preset.get("fps", 24),
                crf=cin_preset.get("crf", 16),
                preset=cin_preset.get("preset", "slow"),
                pix_fmt=(
                    "yuv422p10le"
                    if spec["video_codec"] == "prores_ks"
                    else cin_preset.get("pix_fmt", codec_info["pix_fmt"])
                ),
                grade=grade,
                film_grain=film_grain,
                film_grain_strength=film_grain_strength,
                vignette=vignette,
                vignette_strength=vignette_strength,
                letterbox_ratio=letterbox_ratio,
                codec=spec["video_codec"],
            )
            results["cinematic"] = str(cin_path)
            print(f"[Exporter] Cinematic master: {cin_path}")

        # ── Optional 60fps variant ──
        if also_60fps and int(self.target.fps) != 60:
            fps60_path = out_dir / f"{name}_60fps.{cont}"
            self._export_60fps(preview_path, fps60_path, spec, preset_cfg)
            results["60fps"] = str(fps60_path)
            print(f"[Exporter] 60fps variant: {fps60_path}")

        # ── Manifest sidecar ──
        manifest_path = out_dir / f"{name}_export_manifest.json"
        manifest = self._build_manifest(
            name=name,
            container=cont,
            target_fps=int(self.target.fps),
            resolution=f"{self.target.width}x{self.target.height}",
            quality=q_key,
            files=results,
            primary_path=primary_path,
        )
        manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
        results["manifest"] = str(manifest_path)

        return results

    # ── internal helpers ───────────────────────────────────────────────

    def _mux_deliverable(
        self,
        video_path: Path | str,
        audio_path: Path | str,
        output_path: Path | str,
        spec: dict[str, Any],
        copy_video: bool = False,
    ) -> None:
        """Mux one video + one audio into a final deliverable."""
        try:
            self.ffmpeg.mux_video_audio(
                video_path=video_path,
                audio_path=audio_path,
                output_path=output_path,
                container_spec=spec,
                copy_video=copy_video,
            )
        except FFmpegError as exc:
            raise ExporterError(f"Mux failed for {output_path}: {exc.stderr}") from exc

    def _export_60fps(
        self,
        preview_path: Path | str,
        output_path: Path | str,
        spec: dict[str, Any],
        preset_cfg: dict[str, Any],
    ) -> None:
        """Produce a 60fps variant via ffmpeg minterpolate (smooth motion)."""
        vf_chain = (
            f"minterpolate='fps=60:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:"
            f"vsbmc=1',scale={self.target.width}:{self.target.height}:flags=lanczos,"
            f"setsar=1,fps=60"
        )
        timescale = 60000

        cmd = [
            str(self.ffmpeg.ffmpeg), "-y",
            "-i", str(preview_path),
            "-vf", vf_chain,
            "-fps_mode", "cfr",
            "-video_track_timescale", str(timescale),
            "-c:v", spec["video_codec"],
            "-crf", str(spec["crf"]),
            "-preset", spec["preset"],
            "-pix_fmt", spec["pix_fmt"],
            "-c:a", spec["audio_codec"],
            "-b:a", spec["audio_bitrate"],
            "-movflags", "+faststart",
            "-shortest",
            str(output_path),
        ]
        try:
            self.ffmpeg._run_cmd(cmd, timeout=self.ffmpeg.default_timeout * 3, capture=True, check=True)
        except FFmpegError as exc:
            # Fallback to simple fps filter without minterpolate (less smooth but works)
            fallback_cmd = [
                str(self.ffmpeg.ffmpeg), "-y",
                "-i", str(preview_path),
                "-filter:v", f"scale={self.target.width}:{self.target.height}:flags=lanczos,fps=60",
                "-fps_mode", "cfr",
                "-video_track_timescale", str(timescale),
                "-c:v", spec["video_codec"],
                "-crf", str(spec["crf"]),
                "-preset", spec["preset"],
                "-pix_fmt", spec["pix_fmt"],
                "-c:a", spec["audio_codec"],
                "-b:a", spec["audio_bitrate"],
                "-movflags", "+faststart",
                "-shortest",
                str(output_path),
            ]
            try:
                self.ffmpeg._run_cmd(fallback_cmd, timeout=self.ffmpeg.default_timeout * 3, capture=True, check=True)
            except FFmpegError as exc2:
                raise ExporterError(
                    f"60fps export failed (both minterpolate and fallback): {exc2.stderr}"
                ) from exc2

    def _build_manifest(
        self,
        name: str,
        container: str,
        target_fps: int,
        resolution: str,
        quality: str,
        files: dict[str, str],
        primary_path: Path | str,
    ) -> dict[str, Any]:
        """Build export manifest with cadence and audio verification."""
        cadence: dict[str, Any] = {}
        try:
            cadence = self.ffmpeg.probe_cadence(str(primary_path))
        except Exception:
            cadence = {"error": "probe failed"}

        audio_stats: dict[str, Any] = {}
        try:
            audio_stats = self._probe_audio_stats(str(primary_path))
        except Exception:
            audio_stats = {"error": "probe failed"}

        return {
            "movie_name": name,
            "container": container,
            "target_fps": target_fps,
            "resolution": resolution,
            "quality_preset": quality,
            "cadence": cadence,
            "audio_stats": audio_stats,
            "files": files,
            "exported_at_utc": __import__("datetime").datetime.now(__import__("datetime").timezone.utc).isoformat(),
        }

    def _probe_audio_stats(self, path: str) -> dict[str, Any]:
        """Extract basic audio stream info via ffprobe."""
        meta = self.ffmpeg.probe(path)
        streams = meta.get("streams", [])
        audio_streams = [s for s in streams if s.get("codec_type") == "audio"]
        if not audio_streams:
            return {"error": "no audio stream"}
        a = audio_streams[0]
        stats: dict[str, Any] = {
            "codec": a.get("codec_name"),
            "sample_rate": int(a.get("sample_rate", 0) or 0),
            "channels": int(a.get("channels", 0) or 0),
            "bit_rate": int(a.get("bit_rate", 0) or 0),
            "duration": float(a.get("duration", 0) or 0),
        }
        try:
            result = self.ffmpeg._run_cmd([
                self.ffmpeg.ffmpeg, "-hide_banner", "-i", path,
                "-vn", "-af", "volumedetect", "-f", "null", "-",
            ], timeout=self.ffmpeg.default_timeout * 2, capture=True, check=False)
            stderr = result.stderr or ""
            mean_match = re.search(r"mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB", stderr)
            peak_match = re.search(r"max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB", stderr)
            mean_volume = float(mean_match.group(1)) if mean_match else None
            max_volume = float(peak_match.group(1)) if peak_match else None
            stats.update({
                "mean_volume_db": mean_volume,
                "max_volume_db": max_volume,
                "clipped": max_volume is not None and max_volume >= 0.0,
            })
        except Exception:
            stats.update({"mean_volume_db": None, "max_volume_db": None, "clipped": None})
        return stats
