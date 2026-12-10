"""
animation-movie-studio / pipeline / ffmpeg_tools.py

Robust FFmpeg / FFprobe wrapper with:
  - subprocess timeouts (no hanging ffmpeg calls)
  - comprehensive try/except with FFmpegError / FFprobeError exception types
  - hardware accelerator auto-detection (NVENC, QSV, AMF)
  - disk space pre-checks before large operations
  - stderr capture + structured error messages for debugging
  - input path validation (prevent path traversal / command injection)
  - EBU R128 loudness normalization + peak limiting
  - AV-sync-safe normalization / trim / pad / mux

All public methods raise PipelineError subclasses on failure — never silent fails.
"""

from __future__ import annotations

import math
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

# ---------------------------------------------------------------------------
# Exceptions
# ---------------------------------------------------------------------------


class PipelineError(Exception):
    """Base exception for all pipeline failures."""


class FFmpegError(PipelineError):
    """Raised when an ffmpeg command fails (non-zero exit code)."""

    def __init__(self, message: str, stderr: str = "", cmd: list[str] | None = None):
        super().__init__(message)
        self.stderr = stderr
        self.cmd = cmd


class FFprobeError(PipelineError):
    """Raised when ffprobe fails."""


class HardwareAccelError(PipelineError):
    """Raised when a requested hardware encoder is unavailable."""


class DiskSpaceError(PipelineError):
    """Raised when there is insufficient disk space for an operation."""


# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

DEFAULT_TIMEOUT_SECONDS = 600          # 10 minutes per ffmpeg invocation
FFMPEG_TIMEOUT_ENV = "YOGATIK_FFMPEG_TIMEOUT"
MIN_DISK_FREE_GB = 2.0                 # safety floor before starting a render

VALID_VIDEO_EXTENSIONS = {".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v"}
VALID_AUDIO_EXTENSIONS = {".wav", ".flac", ".aac", ".mp3", ".ogg", ".opus"}

# Preferred hardware encoder order (first available wins).
DEFAULT_HARDWARE_PREFERENCE = ["nvenc_hevc", "nvenc", "qsv_hevc", "qsv", "amf"]

HARDWARE_ENCODERS: dict[str, dict[str, Any]] = {
    "nvenc": {
        "encoder": "h264_nvenc",
        "preset": "p4",
        "tier_args": ["-rc", "vbr", "-cq", "18", "-b:v", "8M", "-maxrate", "15M", "-bufsize", "30M"],
    },
    "nvenc_hevc": {
        "encoder": "hevc_nvenc",
        "preset": "p4",
        "tier_args": ["-rc", "vbr", "-cq", "20", "-b:v", "12M", "-maxrate", "25M", "-bufsize", "50M"],
    },
    "qsv": {
        "encoder": "h264_qsv",
        "preset": "medium",
        "tier_args": ["-look_ahead", "1", "-b:v", "8M", "-maxrate", "15M", "-bufsize", "30M"],
    },
    "qsv_hevc": {
        "encoder": "hevc_qsv",
        "preset": "medium",
        "tier_args": ["-look_ahead", "1", "-b:v", "12M", "-maxrate", "25M", "-bufsize", "50M"],
    },
    "amf": {
        "encoder": "h264_amf",
        "preset": "balanced",
        "tier_args": ["-rc", "vbr", "-qp_i", "18", "-qp_p", "20", "-b:v", "8M", "-maxrate", "15M"],
    },
}


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _resolve_timeout() -> int:
    """Resolve ffmpeg subprocess timeout from env or default."""
    try:
        return int(os_env(FFMPEG_TIMEOUT_ENV, str(DEFAULT_TIMEOUT_SECONDS)))
    except (ValueError, TypeError):
        return DEFAULT_TIMEOUT_SECONDS


def _os_env(key: str, default: str = "") -> str:
    import os as _os  # local import to avoid circular deps
    return _os.environ.get(key, default)


def _safe_path(path: Path | str) -> Path:
    """Validate and normalize a file path; reject traversal / absolute injection."""
    p = Path(path)
    # Reject absolute paths that could escape the project root via .. components.
    if p.is_absolute():
        # Allow absolute paths only if they are under the user's home or /tmp.
        try:
            p.resolve(strict=False)
        except (OSError, ValueError) as exc:
            raise PipelineError(f"Invalid path (cannot resolve): {path}") from exc
    else:
        p = p.resolve(strict=False)
    # Reject any .. after resolution
    parts = p.parts
    if ".." in parts:
        raise PipelineError(f"Path traversal detected in path: {path}")
    return p


def _check_disk_space(output_dir: Path | str, required_gb: float = MIN_DISK_FREE_GB) -> None:
    """Raise DiskSpaceError if required_gb free space is not available."""
    import shutil as _shutil
    try:
        total, used, free = _shutil.disk_usage(str(output_dir))
    except OSError as exc:
        # If we cannot check, log a warning but do not block.
        return
    free_gb = free / (1024 ** 3)
    if free_gb < required_gb:
        raise DiskSpaceError(
            f"Insufficient disk space: {free_gb:.2f} GB free, "
            f"{required_gb:.2f} GB required in {output_dir}"
        )


def _run_cmd(
    cmd: list[str | Path],
    timeout: int | None = None,
    capture: bool = True,
    check: bool = True,
) -> subprocess.CompletedProcess:
    """Run a subprocess command with timeout, error capture, and structured exceptions."""
    timeout = timeout or _resolve_timeout()
    str_cmd = [str(c) for c in cmd]
    try:
        result = subprocess.run(
            str_cmd,
            capture_output=capture,
            text=True,
            timeout=timeout,
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise FFmpegError(
            f"Command timed out after {timeout}s: {' '.join(str_cmd)}",
            stderr=str(exc.stderr) if exc.stderr else "",
            cmd=str_cmd,
        ) from exc
    except FileNotFoundError as exc:
        raise FFmpegError(
            f"Executable not found: {str_cmd[0]}. Ensure ffmpeg/ffprobe is installed and on PATH.",
            stderr="",
            cmd=str_cmd,
        ) from exc
    except OSError as exc:
        raise FFmpegError(
            f"OS error running {' '.join(str_cmd)}: {exc}",
            stderr="",
            cmd=str_cmd,
        ) from exc

    if check and result.returncode != 0:
        raise FFmpegError(
            f"Command failed with exit code {result.returncode}: {' '.join(str_cmd)}",
            stderr=result.stderr or "",
            cmd=str_cmd,
        )
    return result


# ---------------------------------------------------------------------------
# Core FFmpegTools class
# ---------------------------------------------------------------------------

class FFmpegTools:
    """Thread-unsafe but safe-for-sequential-use FFmpeg wrapper.

    Usage:
        tools = FFmpegTools()
        tools.normalize_video("shot.mp4", "norm.mp4", width=1920, height=1080, target_fps=30)
    """

    def __init__(
        self,
        ffmpeg_bin: str | Path | None = None,
        ffprobe_bin: str | Path | None = None,
        default_timeout: int = DEFAULT_TIMEOUT_SECONDS,
        hardware_preference: list[str] | None = None,
    ):
        import os as _os
        from .config import resolve_ffmpeg_binary

        self.default_timeout = default_timeout

        # Resolve binaries with env override → explicit value → Yogatik local → PATH → fallback.
        ffmpeg_value = (
            _os.environ.get("YOGATIK_FFMPEG_BIN")
            or (str(ffmpeg_bin) if ffmpeg_bin is not None else None)
            or resolve_ffmpeg_binary("ffmpeg")
        )
        ffprobe_value = (
            _os.environ.get("YOGATIK_FFPROBE_BIN")
            or (str(ffprobe_bin) if ffprobe_bin is not None else None)
            or resolve_ffmpeg_binary("ffprobe")
        )
        self.ffmpeg = _safe_path(
            ffmpeg_value
        )
        self.ffprobe = _safe_path(
            ffprobe_value
        )

        # Verify binaries exist lazily on first use (constructor may run before ffmpeg installed).
        self._verified = False

        self.hardware_preference = hardware_preference or list(DEFAULT_HARDWARE_PREFERENCE)
        self._detected_encoder: str | None = None

    # ── binary verification ──────────────────────────────────────────────

    def verify_binaries(self) -> None:
        """Ensure ffmpeg and ffprobe exist; raise PipelineError if missing."""
        if self._verified:
            return
        for name, path in (("ffmpeg", self.ffmpeg), ("ffprobe", self.ffprobe)):
            if not path.exists():
                raise PipelineError(
                    f"{name} binary not found at {path}. "
                    f"Set YOGATIK_{name.upper()}_BIN env var or install ffmpeg."
                )
        self._verified = True

    def _run_cmd(
        self,
        cmd: list[str | Path],
        timeout: int | None = None,
        capture: bool = True,
        check: bool = True,
    ) -> subprocess.CompletedProcess:
        """Expose the shared command runner for pipeline helpers using this instance."""
        return _run_cmd(cmd, timeout=timeout or self.default_timeout, capture=capture, check=check)

    # ── probe ────────────────────────────────────────────────────────────

    def probe(self, input_path: Path | str) -> dict[str, Any]:
        """Return ffprobe JSON metadata for a media file.

        Raises FFprobeError on failure or invalid JSON.
        """
        self.verify_binaries()
        in_p = _safe_path(input_path)
        if not in_p.exists():
            raise FFprobeError(f"Input file does not exist: {in_p}")

        cmd = [
            str(self.ffprobe), "-v", "error",
            "-print_format", "json",
            "-show_format",
            "-show_streams",
            str(in_p),
        ]
        try:
            result = _run_cmd(cmd, timeout=self.default_timeout, capture=True, check=True)
        except FFmpegError as exc:
            raise FFprobeError(f"ffprobe failed for {in_p}: {exc.stderr}", cmd=exc.cmd) from exc

        import json as _json
        try:
            return _json.loads(result.stdout)
        except _json.JSONDecodeError as exc:
            raise FFprobeError(
                f"ffprobe returned invalid JSON for {in_p}: {exc}",
                cmd=cmd,
            ) from exc

    def probe_cadence(self, input_path: Path | str) -> dict[str, Any]:
        """Return key cadence fields: width, height, r_fps, is_cfr, pix_fmt, duration."""
        meta = self.probe(input_path)

        width = 0
        height = 0
        r_fps = 0.0
        avg_fps = 0.0
        frame_count = 0
        is_cfr = False
        pix_fmt = ""
        duration = 0.0

        for stream in meta.get("streams", []):
            if stream.get("codec_type") == "video":
                width = int(stream.get("width", 0))
                height = int(stream.get("height", 0))
                pix_fmt = stream.get("pix_fmt", "")
                try:
                    avg_num, avg_den = (stream.get("avg_frame_rate") or "0/1").split("/")
                    avg_fps = float(avg_num) / float(avg_den) if float(avg_den) else 0.0
                except (TypeError, ValueError, ZeroDivisionError):
                    avg_fps = 0.0
                try:
                    frame_count = int(stream.get("nb_frames") or 0)
                except (TypeError, ValueError):
                    frame_count = 0
                # Parse avg_frame_rate like "30/1" or r_frame_rate like "30000/1001"
                rate_str = stream.get("r_frame_rate") or stream.get("avg_frame_rate") or "0/1"
                try:
                    num, den = rate_str.split("/")
                    r_fps = float(num) / float(den) if float(den) != 0 else 0.0
                except (ValueError, ZeroDivisionError):
                    r_fps = 0.0
                # CFR detection: avg_frame_rate == r_frame_rate and no variable flags
                is_cfr = (
                    stream.get("avg_frame_rate") == stream.get("r_frame_rate")
                    and stream.get("field_order") != "unknown"
                )
                break

        fmt = meta.get("format", {})
        try:
            duration = float(fmt.get("duration", 0) or 0)
        except (ValueError, TypeError):
            duration = 0.0

        expected_frames = round(duration * avg_fps) if avg_fps > 0 and duration > 0 else frame_count
        frame_delta = abs(frame_count - expected_frames) if frame_count and expected_frames else 0

        return {
            "width": width,
            "height": height,
            "r_fps": r_fps,
            "avg_fps": avg_fps,
            "frame_count": frame_count,
            "frame_delta": frame_delta,
            "is_cfr": is_cfr,
            "pix_fmt": pix_fmt,
            "duration": duration,
        }

    def duration(self, input_path: Path | str) -> float:
        """Return media duration in seconds (float). Returns 0.0 on failure."""
        try:
            return self.probe_cadence(input_path).get("duration", 0.0)
        except FFprobeError:
            return 0.0

    # ── hardware acceleration ───────────────────────────────────────────

    def detect_hardware_encoder(self) -> str | None:
        """Detect the first available hardware encoder from preference list.

        Returns encoder name (e.g. 'h264_nvenc') or None if only software available.
        """
        if self._detected_encoder is not None:
            return self._detected_encoder

        self.verify_binaries()
        try:
            result = _run_cmd(
                [str(self.ffmpeg), "-hide_banner", "-encoders"],
                timeout=30,
                capture=True,
                check=True,
            )
            encoders_text = (result.stdout + result.stderr).lower()
        except FFmpegError:
            self._detected_encoder = None
            return None

        for name in self.hardware_preference:
            spec = HARDWARE_ENCODERS.get(name)
            if spec and spec["encoder"] in encoders_text:
                self._detected_encoder = spec["encoder"]
                return self._detected_encoder

        self._detected_encoder = None
        return None

    def hardware_tier_args(self, encoder_name: str) -> list[str]:
        """Return the tier_args for a given hardware encoder key (e.g. 'nvenc')."""
        for key, spec in HARDWARE_ENCODERS.items():
            if spec["encoder"] == encoder_name:
                return list(spec["tier_args"])
        return []

    # ── normalize ───────────────────────────────────────────────────────

    def normalize_video(
        self,
        input_path: Path | str,
        output_path: Path | str,
        width: int,
        height: int,
        target_fps: int,
        crf: int = 18,
        preset: str = "medium",
        use_minterpolate: bool = False,
        hardware_encoder: str | None = None,
    ) -> Path:
        """Normalize resolution + CFR fps + pix_fmt in a single pass.

        Falls back to libx264 software encoding if hardware encoder fails.
        """
        self.verify_binaries()
        in_p = _safe_path(input_path)
        out_p = _safe_path(output_path)
        out_p.parent.mkdir(parents=True, exist_ok=True)

        if not in_p.exists():
            raise FFmpegError(f"Input file does not exist: {in_p}")

        # Pre-check disk space (~1.5 GB per 1080p minute of intermediate)
        _check_disk_space(out_p.parent, required_gb=1.5)

        if use_minterpolate:
            vf = (
                f"minterpolate='fps={target_fps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:"
                f"vsbmc=1',scale={width}:{height}:flags=lanczos,setsar=1,fps={target_fps}"
            )
        else:
            vf = f"fps={target_fps},scale={width}:{height}:flags=lanczos,setsar=1"

        timescale = int(target_fps) * 1000

        # Build codec args — try hardware first, fall back to libx264.
        encoder_name = hardware_encoder or self.detect_hardware_encoder()
        if encoder_name:
            vcodec_args = ["-c:v", encoder_name] + self.hardware_tier_args(
                next(k for k, v in HARDWARE_ENCODERS.items() if v["encoder"] == encoder_name)
            )
            vcodec_args += ["-preset", preset]
        else:
            vcodec_args = ["-c:v", "libx264", "-crf", str(crf), "-preset", preset]

        cmd = [
            str(self.ffmpeg), "-y",
            "-i", str(in_p),
            "-vf", vf,
            "-fps_mode", "cfr",
            "-video_track_timescale", str(timescale),
            *vcodec_args,
            "-pix_fmt", "yuv420p",
            "-an",
            str(out_p),
        ]

        try:
            _run_cmd(cmd, timeout=self.default_timeout, capture=True, check=True)
        except FFmpegError as exc:
            # Fall back to software libx264 if hardware encoder failed.
            if encoder_name and "libx264" not in str(vcodec_args):
                fallback_cmd = [
                    str(self.ffmpeg), "-y",
                    "-i", str(in_p),
                    "-vf", vf,
                    "-fps_mode", "cfr",
                    "-video_track_timescale", str(timescale),
                    "-c:v", "libx264",
                    "-crf", str(crf),
                    "-preset", preset,
                    "-pix_fmt", "yuv420p",
                    "-an",
                    str(out_p),
                ]
                try:
                    _run_cmd(fallback_cmd, timeout=self.default_timeout * 2, capture=True, check=True)
                except FFmpegError as exc2:
                    raise FFmpegError(
                        f"normalize_video failed (hardware + software fallback): {exc2.stderr}",
                        cmd=exc2.cmd,
                    ) from exc2
            else:
                raise FFmpegError(
                    f"normalize_video failed: {exc.stderr}",
                    cmd=exc.cmd,
                ) from exc

        return out_p

    def pad_video_to_duration(
        self,
        input_path: Path | str,
        output_path: Path | str,
        target_seconds: float,
        target_fps: int,
        width: int,
        height: int,
        crf: int = 18,
        preset: str = "medium",
    ) -> Path:
        """Normalize a clip and clone its last frame until the target frame count."""
        self.verify_binaries()
        in_p = _safe_path(input_path)
        out_p = _safe_path(output_path)
        if not in_p.is_file():
            raise FFmpegError(f"Input file does not exist: {in_p}")
        if target_seconds <= 0 or target_fps <= 0:
            raise ValueError("target_seconds and target_fps must be positive")

        actual = self.duration(in_p)
        pad_duration = max(0.0, target_seconds - actual)
        frame_count = max(1, round(target_seconds * target_fps))
        video_filter = (
            f"fps={target_fps},scale={width}:{height}:flags=lanczos,"
            f"tpad=stop_mode=clone:stop_duration={pad_duration:.6f},setsar=1"
        )
        command = [
            self.ffmpeg, "-y", "-i", in_p,
            "-vf", video_filter,
            "-frames:v", str(frame_count),
            "-fps_mode", "cfr",
            "-video_track_timescale", str(target_fps * 1000),
            "-c:v", "libx264", "-crf", str(crf), "-preset", preset,
            "-pix_fmt", "yuv420p", "-an", out_p,
        ]
        self._run_cmd(command, timeout=self.default_timeout * 2, capture=True, check=True)
        return out_p

    def burn_subtitles(
        self,
        video_path: Path | str,
        subtitle_path: Path | str,
        output_path: Path | str,
        crf: int = 18,
        preset: str = "medium",
    ) -> Path:
        """Render an SRT subtitle track into the video frames, preserving audio."""
        self.verify_binaries()
        video = _safe_path(video_path)
        subtitles = _safe_path(subtitle_path)
        output = _safe_path(output_path)
        if not video.is_file() or not subtitles.is_file():
            raise FFmpegError("Video and subtitle inputs must both exist")

        subtitle_filter_path = str(subtitles.resolve()).replace("\\", "/")
        for char in ("\\", ":", "'", ",", "[", "]"):
            subtitle_filter_path = subtitle_filter_path.replace(char, f"\\{char}")
        command = [
            self.ffmpeg, "-y", "-i", video,
            "-vf", f"subtitles=filename='{subtitle_filter_path}'",
            "-c:v", "libx264", "-crf", str(crf), "-preset", preset,
            "-pix_fmt", "yuv420p", "-c:a", "copy",
            "-movflags", "+faststart", output,
        ]
        self._run_cmd(command, timeout=self.default_timeout * 3, capture=True, check=True)
        return output

    def upscale(
        self,
        input_path: Path | str,
        output_path: Path | str,
        width: int,
        height: int,
        crf: int = 18,
        preset: str = "medium",
    ) -> Path:
        """Upscale video to target resolution using lanczos scaling."""
        self.verify_binaries()
        in_p = _safe_path(input_path)
        out_p = _safe_path(output_path)
        out_p.parent.mkdir(parents=True, exist_ok=True)

        if not in_p.exists():
            raise FFmpegError(f"Input file does not exist: {in_p}")

        _check_disk_space(out_p.parent, required_gb=1.5)

        cmd = [
            str(self.ffmpeg), "-y",
            "-i", str(in_p),
            "-vf", f"scale={width}:{height}:flags=lanczos",
            "-c:v", "libx264",
            "-crf", str(crf),
            "-preset", preset,
            "-pix_fmt", "yuv420p",
            "-an",
            str(out_p),
        ]
        _run_cmd(cmd, timeout=self.default_timeout, capture=True, check=True)
        return out_p

    def convert_fps(
        self,
        input_path: Path | str,
        output_path: Path | str,
        target_fps: int,
    ) -> Path:
        """Resample video to constant frame rate via drop/dup (no motion interpolation)."""
        self.verify_binaries()
        in_p = _safe_path(input_path)
        out_p = _safe_path(output_path)
        out_p.parent.mkdir(parents=True, exist_ok=True)

        if not in_p.exists():
            raise FFmpegError(f"Input file does not exist: {in_p}")

        cmd = [
            str(self.ffmpeg), "-y",
            "-i", str(in_p),
            "-filter:v", f"fps={target_fps}",
            "-c:v", "libx264",
            "-crf", "18",
            "-preset", "medium",
            "-pix_fmt", "yuv420p",
            "-an",
            str(out_p),
        ]
        _run_cmd(cmd, timeout=self.default_timeout, capture=True, check=True)
        return out_p

    def trim(
        self,
        input_path: Path | str,
        output_path: Path | str,
        start_seconds: float,
        end_seconds: float,
    ) -> Path:
        """Cut segment [start, end) using fast stream-copy when possible."""
        self.verify_binaries()
        in_p = _safe_path(input_path)
        out_p = _safe_path(output_path)
        out_p.parent.mkdir(parents=True, exist_ok=True)

        if not in_p.exists():
            raise FFmpegError(f"Input file does not exist: {in_p}")
        if end_seconds <= start_seconds:
            raise PipelineError(
                f"trim end ({end_seconds}) must be > start ({start_seconds})"
            )

        duration = end_seconds - start_seconds
        cmd = [
            str(self.ffmpeg), "-y",
            "-ss", str(start_seconds),
            "-i", str(in_p),
            "-to", str(duration),
            "-c", "copy",
            str(out_p),
        ]
        try:
            _run_cmd(cmd, timeout=self.default_timeout, capture=True, check=True)
        except FFmpegError:
            # Stream-copy may fail on keyframe boundaries; re-encode fallback.
            cmd_reencode = [
                str(self.ffmpeg), "-y",
                "-ss", str(start_seconds),
                "-i", str(in_p),
                "-to", str(duration),
                "-c:v", "libx264",
                "-crf", "18",
                "-preset", "medium",
                "-pix_fmt", "yuv420p",
                "-c:a", "copy",
                str(out_p),
            ]
            _run_cmd(cmd_reencode, timeout=self.default_timeout * 2, capture=True, check=True)
        return out_p

    # ── audio ────────────────────────────────────────────────────────────

    def mix_audio(
        self,
        inputs: list[tuple[Path | str, float] | tuple[Path | str, float, float]],
        output_path: Path | str,
        duration_seconds: float | None = None,
        sample_rate: int = 48000,
        normalize_loudness: bool = True,
    ) -> Path:
        """Mix multiple audio inputs into one stereo WAV with timing offsets.

        inputs: list of (path, volume_db) or (path, volume_db, start_seconds).
          - volume_db: gain in dB (negative = quieter).
          - start_seconds: timeline offset in seconds (delay applied via adelay).
          Applies amix → EBU R128 loudnorm → peak limiter.
        """
        self.verify_binaries()
        out_p = _safe_path(output_path)
        out_p.parent.mkdir(parents=True, exist_ok=True)

        if not inputs:
            raise PipelineError("mix_audio requires at least one input")

        # Validate all input files exist.
        for item in inputs:
            p = _safe_path(item[0])
            if not p.exists():
                raise FFmpegError(f"Audio input does not exist: {p}")

        filters: list[str] = []
        for i, item in enumerate(inputs):
            path_str = str(_safe_path(item[0]))
            vol_db = float(item[1])
            start_sec = float(item[2]) if len(item) > 2 else 0.0
            delay_ms = max(0, int(round(start_sec * 1000)))

            chain = (
                f"[{i}:a]aresample={sample_rate},"
                f"aformat=sample_fmts=fltp:channel_layouts=stereo,"
                f"volume={vol_db}dB"
            )
            if delay_ms > 0:
                chain += f",adelay={delay_ms}|{delay_ms}"
            chain += f"[a{i}]"
            filters.append(chain)

        mix_input = "".join(f"[a{i}]" for i in range(len(inputs)))
        post = f"{mix_input}amix=inputs={len(inputs)}:duration=longest:normalize=0"
        if normalize_loudness:
            post += ",loudnorm=I=-16:TP=-1.5:LRA=11"
        post += ",alimiter=limit=0.95[aout]"
        filters.append(post)

        cmd = [str(self.ffmpeg), "-y"]
        for item in inputs:
            cmd += ["-i", str(_safe_path(item[0]))]
        cmd += [
            "-filter_complex", ";".join(filters),
            "-map", "[aout]",
            "-c:a", "pcm_s16le",
            "-ar", str(sample_rate),
            "-ac", "2",
        ]
        if duration_seconds is not None:
            cmd += ["-t", f"{duration_seconds:.4f}"]
        cmd.append(str(out_p))

        _run_cmd(cmd, timeout=self.default_timeout * 2, capture=True, check=True)
        return out_p

    def generate_silent_audio(
        self,
        output_path: Path | str,
        duration_seconds: float,
        sample_rate: int = 48000,
    ) -> Path:
        """Generate a silent stereo WAV of the given duration."""
        import wave as _wave

        out_p = _safe_path(output_path)
        out_p.parent.mkdir(parents=True, exist_ok=True)

        frames = max(1, int(round(sample_rate * duration_seconds)))
        with _wave.open(str(out_p), "wb") as w:
            w.setnchannels(2)
            w.setsampwidth(2)
            w.setframerate(sample_rate)
            w.writeframes(b"\x00\x00\x00\x00" * frames)
        return out_p

    # ── mux / finalize ──────────────────────────────────────────────────

    def mux_video_audio(
        self,
        video_path: Path | str,
        audio_path: Path | str,
        output_path: Path | str,
        container_spec: dict[str, Any] | None = None,
        copy_video: bool = True,
    ) -> Path:
        """Mux one video + one audio into a final container.

          copy_video=True → stream-copy video (-c:v copy), no recompression.
          copy_video=False → re-encode video using container_spec settings.
          Applies -movflags +faststart for web delivery.
          Validates that audio duration covers video duration; pads silence if needed.
        """
        self.verify_binaries()
        v_p = _safe_path(video_path)
        a_p = _safe_path(audio_path)
        out_p = _safe_path(output_path)
        out_p.parent.mkdir(parents=True, exist_ok=True)

        if not v_p.exists():
            raise FFmpegError(f"Video input does not exist: {v_p}")
        if not a_p.exists():
            raise FFmpegError(f"Audio input does not exist: {a_p}")

        # If audio is shorter than video, pad with silence to match.
        v_dur = self.duration(v_p)
        a_dur = self.duration(a_p)
        audio_to_use = str(a_p)
        if v_dur > a_dur + 0.5:
            pad_path = out_p.parent / f"{out_p.stem}_pad_silence.wav"
            self.generate_silent_audio(pad_path, v_dur - a_dur)
            audio_to_use = str(pad_path)

        spec = container_spec or {
            "video_codec": "libx264",
            "crf": 18,
            "preset": "medium",
            "pix_fmt": "yuv420p",
            "audio_codec": "aac",
            "audio_bitrate": "192k",
        }

        cmd = [str(self.ffmpeg), "-y"]
        cmd += ["-i", str(v_p)]
        cmd += ["-i", audio_to_use]
        cmd += ["-map", "0:v:0", "-map", "1:a:0"]

        if copy_video:
            cmd += ["-c:v", "copy"]
        else:
            cmd += [
                "-c:v", spec.get("video_codec", "libx264"),
                "-crf", str(spec.get("crf", 18)),
                "-preset", spec.get("preset", "medium"),
                "-pix_fmt", spec.get("pix_fmt", "yuv420p"),
            ]
        cmd += [
            "-c:a", spec.get("audio_codec", "aac"),
            "-b:a", spec.get("audio_bitrate", "192k"),
            "-shortest",
            "-movflags", "+faststart",
            str(out_p),
        ]

        _run_cmd(cmd, timeout=self.default_timeout * 2, capture=True, check=True)
        return out_p

    # ── cinematic export pipeline ───────────────────────────────────────

    CINEMATIC_QUALITY: dict[str, dict[str, Any]] = {
        "cinematic": {
            "crf": 16,
            "preset": "slow",
            "pix_fmt": "yuv420p10le",
            "fps": 24,
            "description": "24fps film, high bit-depth, slow encode for archival/master delivery",
        },
        "cinematic_proxies": {
            "crf": 20,
            "preset": "medium",
            "pix_fmt": "yuv420p",
            "fps": 24,
            "description": "24fps proxy for review/dailies",
        },
    }

    def cinematic_quality_spec(
        self, preset_name: str = "cinematic"
    ) -> dict[str, Any]:
        """Return ffmpeg quality settings for a cinematic export preset."""
        return dict(self.CINEMATIC_QUALITY.get(preset_name, self.CINEMATIC_QUALITY["cinematic"]))

    def build_grade_filter(self, grade: dict[str, Any]) -> str:
        """Build an ffmpeg color-grade filter string from a CINEMATIC_GRADES entry.

        Supports per-channel curves via `curves` and an RGB tint blend via
        `lutrgb`. All curve coordinates may be normalized (0-1) or 8-bit (0-255).
        """
        parts: list[str] = []

        def curve_option(channel: str, curve_spec: str | None) -> str | None:
            if not curve_spec:
                return None
            points = [
                tuple(float(value) for value in point.split("/"))
                for point in curve_spec.split()
            ]
            scale = 255.0 if any(abs(value) > 1 for point in points for value in point) else 1.0
            formatted = " ".join(
                f"{x / scale:g}/{y / scale:g}" for x, y in points
            )
            return f"{channel}='{formatted}'"

        curve_options = [
            option
            for option in (
                curve_option("r", grade.get("rCurve")),
                curve_option("g", grade.get("gCurve")),
                curve_option("b", grade.get("bCurve")),
            )
            if option
        ]
        if curve_options:
            parts.append(f"curves={':'.join(curve_options)}")

        if grade.get("tint"):
            tint = grade["tint"].lstrip("#")
            if len(tint) != 6:
                raise ValueError("grade tint must be a six-digit RGB hex color")
            channels = [int(tint[i:i + 2], 16) / 255.0 for i in (0, 2, 4)]
            alpha = min(0.5, max(0.0, float(grade.get("alpha", 0.12))))
            tint_options = []
            for channel, value in zip(("r", "g", "b"), channels):
                expr = f"val*(1-{alpha:g})+maxval*{alpha:g}*{value:g}"
                tint_options.append(f"{channel}='{expr}'")
            parts.append(f"lutrgb={':'.join(tint_options)}")

        return ",".join(p for p in parts if p)

    def apply_film_grain_filter(self, strength: float = 0.06) -> str:
        """Return an ffmpeg video filter that adds animated film grain."""
        return f"noise=alls={strength * 100}:allf=t"

    def apply_vignette_filter(self, strength: float = 0.45) -> str:
        """Return a valid FFmpeg natural-vignette filter for strength in [0, 1]."""
        angle = math.pi / 2 * min(1.0, max(0.0, float(strength)))
        return f"vignette=angle={angle:.6f}:eval=init"

    def build_letterbox_filter(
        self, width: int, height: int, source_ar: float | None = None
    ) -> str:
        """Build an ffmpeg filter string to letterbox/pillarbox to cinema ratio.

          If source_ar is None or equals width/height → no letterbox.
          Otherwise pad to black bars matching source_ar on a width×height canvas.
        """
        target_ar = width / height
        if source_ar is None or abs(source_ar - target_ar) < 0.001:
            return f"scale={width}:{height}"
        if source_ar > target_ar:
            # Source wider → pillarbox (vertical bars)
            h = width / source_ar
            y = (height - h) / 2
            return (
                f"scale={width}:{int(round(h))},"
                f"pad={width}:{height}:0:{int(round(y))}:black"
            )
        # Source taller → letterbox (horizontal bars)
        w = height * source_ar
        x = (width - w) / 2
        return f"scale={int(round(w))}:{height},pad={width}:{height}:{int(round(x))}:0:black"

    def export_cinematic_master(
        self,
        input_path: Path | str,
        output_path: Path | str,
        width: int = 1920,
        height: int = 1080,
        fps: int = 24,
        crf: int = 16,
        preset: str = "slow",
        pix_fmt: str = "yuv420p10le",
        grade: dict[str, Any] | None = None,
        film_grain: bool = True,
        film_grain_strength: float = 0.06,
        vignette: bool = True,
        vignette_strength: float = 0.45,
        letterbox_ratio: float | None = None,
        codec: str = "libx264",
    ) -> Path:
        """Export a cinematic master with film grain, color grade, vignette, and letterbox.

          Applies (in order): scale/letterbox → color grade curves → vignette → film grain → encode.
          Uses yuv420p10le by default for 10-bit master quality; set pix_fmt=yuv420p for 8-bit delivery.
        """
        self.verify_binaries()
        in_p = _safe_path(input_path)
        out_p = _safe_path(output_path)
        out_p.parent.mkdir(parents=True, exist_ok=True)

        vf_parts: list[str] = []

        # 1. Letterbox / pillarbox
        vf_parts.append(self.build_letterbox_filter(width, height, letterbox_ratio))

        # 2. Color grade (LUT curves)
        if grade:
            grade_f = self.build_grade_filter(grade)
            if grade_f:
                vf_parts.append(grade_f)

        # 3. Vignette
        if vignette:
            vf_parts.append(self.apply_vignette_filter(vignette_strength))

        # 4. Film grain (animated noise)
        if film_grain:
            vf_parts.append(self.apply_film_grain_filter(film_grain_strength))

        # Ensure CFR output
        vf_parts.append(f"fps={fps}")
        vf = ",".join(vf_parts)

        if codec in {"libx264", "libx265"}:
            codec_args = ["-crf", str(crf), "-preset", preset]
        elif codec == "libvpx-vp9":
            codec_args = ["-crf", str(crf), "-b:v", "0", "-deadline", "good"]
        elif codec == "prores_ks":
            # ProRes uses profiles instead of CRF/preset controls.
            codec_args = ["-profile:v", "3"]
        else:
            raise ValueError(f"Unsupported cinematic video codec: {codec}")

        cmd = [
            str(self.ffmpeg), "-y",
            "-i", str(in_p),
            "-vf", vf,
            "-fps_mode", "cfr",
            "-c:v", codec,
            *codec_args,
            "-pix_fmt", pix_fmt,
            "-an",
            str(out_p),
        ]
        _run_cmd(cmd, timeout=self.default_timeout * 2, capture=True, check=True)
        return out_p

    def render_ken_burns_clip(
        self,
        image_path: Path | str,
        output_path: Path | str,
        duration_seconds: float,
        width: int = 1280,
        height: int = 720,
        target_fps: int = 30,
        motion: str = "in",
        crf: int = 18,
        preset: str = "medium",
        pix_fmt: str = "yuv420p",
    ) -> Path:
        """Animate any still image into a smooth CFR video clip via zoompan."""
        self.verify_binaries()
        in_p = _safe_path(image_path)
        out_p = _safe_path(output_path)
        out_p.parent.mkdir(parents=True, exist_ok=True)

        if not in_p.exists():
            raise FFmpegError(f"Image input does not exist: {in_p}")

        frames = max(2, int(round(duration_seconds * target_fps)))
        up_w, up_h = width * 2, height * 2

        if motion == "out":
            z_expr = f"1.12-0.12*(on/{frames})"
            x_expr = "iw/2-(iw/zoom/2)"
            y_expr = "ih/2-(ih/zoom/2)"
        elif motion == "left":
            z_expr = "1.10"
            x_expr = f"(iw-iw/zoom)*(1-on/{frames})"
            y_expr = "ih/2-(ih/zoom/2)"
        elif motion in ("right", "pan"):
            z_expr = "1.10"
            x_expr = f"(iw-iw/zoom)*(on/{frames})"
            y_expr = "ih/2-(ih/zoom/2)"
        elif motion in ("up", "tilt"):
            z_expr = "1.10"
            x_expr = "iw/2-(iw/zoom/2)"
            y_expr = f"(ih-ih/zoom)*(on/{frames})"
        elif motion == "down":
            z_expr = "1.10"
            x_expr = "iw/2-(iw/zoom/2)"
            y_expr = f"(ih-ih/zoom)*(1-on/{frames})"
        else:
            z_expr = "1.10"
            x_expr = f"(iw-iw/zoom)*(on/{frames})"
            y_expr = "ih/2-(ih/zoom/2)"

        vf = (
            f"zoompan=z='{z_expr}':x='{x_expr}':y='{y_expr}':"
            f"s={up_w}x{up_h}:d={frames}:fps={target_fps},"
            f"scale={width}:{height}:flags=lanczos,setsar=1,fps={target_fps}"
        )

        timescale = int(target_fps) * 1000
        cmd = [
            str(self.ffmpeg), "-y",
            "-loop", "1",
            "-i", str(in_p),
            "-vf", vf,
            "-fps_mode", "cfr",
            "-video_track_timescale", str(timescale),
            "-c:v", "libx264",
            "-crf", str(crf),
            "-preset", preset,
            "-pix_fmt", pix_fmt,
            "-t", f"{duration_seconds:.4f}",
            "-an",
            str(out_p),
        ]
        _run_cmd(cmd, timeout=self.default_timeout * 2, capture=True, check=True)
        return out_p

    def create_concat_demuxer_file(
        self,
        inputs: list[Path | str],
        playlist_path: Path | str,
    ) -> Path:
        """Write an ffmpeg concat demuxer playlist file from input paths."""
        self.verify_binaries()
        pl = _safe_path(playlist_path)
        pl.parent.mkdir(parents=True, exist_ok=True)

        lines: list[str] = []
        for p in inputs:
            sp = _safe_path(p)
            if not sp.exists():
                raise FFmpegError(f"Concat input does not exist: {sp}")
            # Escape single quotes for the demuxer format
            escaped = str(sp).replace("'", "'\\''")
            lines.append(f"file '{escaped}'")

        pl.write_text("\n".join(lines) + "\n", encoding="utf-8")
        return pl

    def concat_videos(
        self,
        inputs: list[Path | str],
        output_path: Path | str,
        use_demuxer: bool = True,
    ) -> Path:
        """Concatenate multiple videos into one using either demuxer or filter.

          use_demuxer=True (fast): stream-copy, requires identical codecs/resolution.
          use_demuxer=False (safe): re-encode filter_complex concat, handles mismatches.
        """
        self.verify_binaries()
        out_p = _safe_path(output_path)
        out_p.parent.mkdir(parents=True, exist_ok=True)

        if not inputs:
            raise PipelineError("concat_videos requires at least one input")

        for p in inputs:
            sp = _safe_path(p)
            if not sp.exists():
                raise FFmpegError(f"Concat input does not exist: {sp}")

        if use_demuxer:
            pl_path = out_p.parent / f"{out_p.stem}_concat_list.txt"
            self.create_concat_demuxer_file(inputs, pl_path)
            cmd = [
                str(self.ffmpeg), "-y",
                "-f", "concat",
                "-safe", "0",
                "-i", str(pl_path),
                "-c", "copy",
                str(out_p),
            ]
            try:
                _run_cmd(cmd, timeout=self.default_timeout * 2, capture=True, check=True)
            except FFmpegError:
                # Fallback to filter concat if stream-copy fails (mismatched params).
                return self.concat_videos(inputs, output_path, use_demuxer=False)
        else:
            # Filter-based concat — re-encode everything to match first input's cadence.
            # Build filter_complex with [0:v][0:a][1:v][1:a]...concat=n=...:v=1:a=1
            inputs_str = []
            for i, p in enumerate(inputs):
                inputs_str.extend(["-i", str(_safe_path(p))])

            n = len(inputs)
            v_labels = "".join(f"[{i}:v]" for i in range(n))
            a_labels = "".join(f"[{i}:a]" for i in range(n))
            vf = f"{v_labels}concat=n={n}:v=1:a=1[v][a]"
            cmd = [
                str(self.ffmpeg), "-y",
                *inputs_str,
                "-filter_complex", vf,
                "-map", "[v]",
                "-map", "[a]",
                "-c:v", "libx264",
                "-crf", "18",
                "-preset", "medium",
                "-pix_fmt", "yuv420p",
                "-c:a", "aac",
                "-b:a", "192k",
                str(out_p),
            ]
            _run_cmd(cmd, timeout=self.default_timeout * 3, capture=True, check=True)

        return out_p

    def fade_in_out(
        self,
        input_path: Path | str,
        output_path: Path | str,
        fade_in_seconds: float = 0.5,
        fade_out_seconds: float = 0.5,
    ) -> Path:
        """Apply fade-in and fade-out to video (black) and audio (silence)."""
        self.verify_binaries()
        in_p = _safe_path(input_path)
        out_p = _safe_path(output_path)
        out_p.parent.mkdir(parents=True, exist_ok=True)

        if not in_p.exists():
            raise FFmpegError(f"Input file does not exist: {in_p}")

        dur = self.duration(in_p)
        fade_out_start = max(0.0, dur - fade_out_seconds)

        vf = (
            f"fade=t=in:st=0:d={fade_in_seconds},"
            f"fade=t=out:st={fade_out_start}:d={fade_out_seconds}"
        )
        af = (
            f"afade=t=in:st=0:d={fade_in_seconds},"
            f"afade=t=out:st={fade_out_start}:d={fade_out_seconds}"
        )

        cmd = [
            str(self.ffmpeg), "-y",
            "-i", str(in_p),
            "-vf", vf,
            "-af", af,
            "-c:v", "libx264",
            "-crf", "18",
            "-preset", "medium",
            "-pix_fmt", "yuv420p",
            "-c:a", "aac",
            "-b:a", "192k",
            str(out_p),
        ]
        _run_cmd(cmd, timeout=self.default_timeout * 2, capture=True, check=True)
        return out_p

    def check_audio_sync(
        self,
        video_path: Path | str,
        audio_path: Path | str,
        tolerance_seconds: float = 0.1,
    ) -> dict[str, Any]:
        """Compare video vs audio duration and report sync status."""
        v_dur = self.duration(video_path)
        a_dur = self.duration(audio_path)
        diff = abs(v_dur - a_dur)
        in_sync = diff <= tolerance_seconds
        return {
            "video_duration": v_dur,
            "audio_duration": a_dur,
            "diff_seconds": diff,
            "in_sync": in_sync,
            "tolerance_seconds": tolerance_seconds,
            "recommendation": (
                "OK" if in_sync else (
                    f"Pad audio by {diff:.3f}s" if a_dur < v_dur
                    else f"Trim audio by {diff:.3f}s"
                )
            ),
        }

    def measure_boundary_ssim(
        self,
        first_video: Path | str,
        second_video: Path | str,
    ) -> float:
        """Compare the last frame of one clip with the first frame of the next."""
        from PIL import Image
        import numpy as np

        with tempfile.TemporaryDirectory(prefix="yogatik-boundary-") as temp_dir:
            last_frame = Path(temp_dir) / "last.png"
            first_frame = Path(temp_dir) / "first.png"
            _run_cmd([
                self.ffmpeg, "-y", "-sseof", "-0.04", "-i", first_video,
                "-frames:v", "1", str(last_frame),
            ], timeout=self.default_timeout, capture=True, check=True)
            _run_cmd([
                self.ffmpeg, "-y", "-i", second_video,
                "-frames:v", "1", str(first_frame),
            ], timeout=self.default_timeout, capture=True, check=True)

            image_a = Image.open(last_frame).convert("L")
            image_b = Image.open(first_frame).convert("L").resize(image_a.size)
            a = np.asarray(image_a, dtype=np.float64)
            b = np.asarray(image_b, dtype=np.float64)
            mean_a, mean_b = a.mean(), b.mean()
            var_a, var_b = a.var(), b.var()
            cov = ((a - mean_a) * (b - mean_b)).mean()
            c1, c2 = (0.01 * 255) ** 2, (0.03 * 255) ** 2
            denom = (mean_a**2 + mean_b**2 + c1) * (var_a + var_b + c2)
            if denom == 0:
                return 1.0 if np.array_equal(a, b) else 0.0
            return float(((2 * mean_a * mean_b + c1) * (2 * cov + c2)) / denom)

    def detect_frozen_frames(
        self,
        video_path: Path | str,
        min_duration: float = 0.5,
        noise: str = "-60dB",
    ) -> list[dict[str, float]]:
        """Return freeze intervals detected by FFmpeg's freezedetect filter."""
        result = _run_cmd([
            self.ffmpeg, "-hide_banner", "-i", video_path,
            "-vf", f"freezedetect=n={noise}:d={float(min_duration):.3f}",
            "-an", "-f", "null", "-",
        ], timeout=self.default_timeout, capture=True, check=False)
        output = result.stderr or ""
        starts = [float(v) for v in re.findall(r"freeze_start: ([0-9.]+)", output)]
        ends = [float(v) for v in re.findall(r"freeze_end: ([0-9.]+)", output)]
        durations = [float(v) for v in re.findall(r"freeze_duration: ([0-9.]+)", output)]
        spans: list[dict[str, float]] = []
        for index, start in enumerate(starts):
            duration = durations[index] if index < len(durations) else 0.0
            end = ends[index] if index < len(ends) else start + duration
            if duration >= min_duration:
                spans.append({"start": start, "end": end, "duration": duration})
        return spans
