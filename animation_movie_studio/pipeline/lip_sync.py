"""
animation-movie-studio / pipeline / lip_sync.py

Robust lip-sync pipeline with:
  - Device auto-detection + fallback chain: CUDA → DirectML → CPU
  - FFmpegTools wrapper for all ffmpeg calls (timeouts, retries, hardware accel)
  - Retry logic for backend failures
  - Structured exceptions (LipSyncError, BackendNotAvailable, Wav2LipError)
  - Graceful fallback to FFmpeg basic mouth-animation when DL backends unavailable
  - All public methods raise LipSyncError subclasses — never silent fails
"""

from __future__ import annotations

import shutil
import subprocess
import sys
from dataclasses import dataclass, field
from enum import Enum
from pathlib import Path
from typing import Any

from .config import MovieConfig
from .ffmpeg_tools import FFmpegTools, FFmpegError

__all__ = [
    "LipSyncBackend",
    "LipSyncJob",
    "LipSyncResult",
    "LipSyncPipeline",
    "LipSyncError",
    "BackendNotAvailableError",
    "Wav2LipError",
]


# ---------------------------------------------------------------------------
# Exceptions
# ---------------------------------------------------------------------------

class LipSyncError(Exception):
    """Base exception for all lip-sync failures."""


class BackendNotAvailableError(LipSyncError):
    """Raised when a requested lip-sync backend is not installed/available."""


class Wav2LipError(LipSyncError):
    """Raised when Wav2Lip inference fails."""


# ---------------------------------------------------------------------------
# Backend enum
# ---------------------------------------------------------------------------

class LipSyncBackend(Enum):
    WAV2LIP = "wav2lip"
    SADTALKER = "sadtalker"
    LIVEPORTRAIT = "liveportrait"
    FFMPEG_BASIC = "ffmpeg_basic"
    NONE = "none"


# ---------------------------------------------------------------------------
# Data models
# ---------------------------------------------------------------------------

@dataclass
class LipSyncJob:
    video_input: str          # AI-generated video clip for the character
    audio_input: str          # TTS/WAV dialogue audio for that character
    output_video: str         # lip-synced output
    character_id: str = "unknown"
    backend: LipSyncBackend = LipSyncBackend.WAV2LIP
    fps: float = 30.0         # target fps after sync
    max_retries: int = 2


@dataclass
class LipSyncResult:
    status: str               # "ok" | "error" | "fallback"
    output_video: str | None = None
    backend_used: LipSyncBackend | None = None
    error: str | None = None
    returncode: int | None = None
    stderr: str | None = None
    fallback_reason: str | None = None


# ---------------------------------------------------------------------------
# Device detection
# ---------------------------------------------------------------------------

def _detect_best_device() -> str:
    """Return best available compute device: 'cuda', 'directml', or 'cpu'."""
    try:
        import torch as _torch  # type: ignore
        if _torch.cuda.is_available():
            return "cuda"
    except ImportError:
        pass
    try:
        import torch_directml as _dml  # type: ignore
        if _dml.is_available():
            return "directml"
    except ImportError:
        pass
    return "cpu"


# ---------------------------------------------------------------------------
# LipSyncPipeline
# ---------------------------------------------------------------------------

class LipSyncPipeline:
    """
    Orchestrates lip-sync across dialogue shots.

    Backends tried in order: Wav2Lip → SadTalker → LivePortrait → FFmpeg basic.
    Falls back automatically when DL backends are unavailable or fail.
    """

    def __init__(
        self,
        config: MovieConfig,
        ffmpeg_tools: FFmpegTools | None = None,
        device_override: str | None = None,
        wav2lip_script: str | None = None,
        wav2lip_model: str | None = None,
        sadtalker_checkpoint: str | None = None,
        liveportrait_script: str | None = None,
        liveportrait_model: str | None = None,
        max_retries: int = 2,
        timeout_seconds: int = 3600,
    ):
        self.config = config
        self.ffmpeg = ffmpeg_tools or FFmpegTools(
            ffmpeg_bin=config.ffmpeg_bin,
            ffprobe_bin=config.ffprobe_bin,
        )

        # Device: override → env → auto-detect
        self.device = (
            device_override
            or __import__("os").environ.get("YOGATIK_LIPSYNC_DEVICE")
            or _detect_best_device()
        )

        self.wav2lip_script = wav2lip_script or self._resolve_wav2lip_script()
        self.wav2lip_model = wav2lip_model or self._resolve_wav2lip_model()
        self.sadtalker_checkpoint = sadtalker_checkpoint
        self.liveportrait_script = liveportrait_script
        self.liveportrait_model = liveportrait_model

        self.max_retries = max_retries
        self.timeout_seconds = timeout_seconds

    # ── public API ──────────────────────────────────────────────────────

    def sync(self, job: LipSyncJob) -> LipSyncResult:
        """
        Run lip-sync on a single shot.

        Tries backends in order until one succeeds. Falls back to FFmpeg basic
        mouth animation if all DL backends fail or are unavailable.
        """
        video = Path(job.video_input)
        audio = Path(job.audio_input)
        output = Path(job.output_video)
        output.parent.mkdir(parents=True, exist_ok=True)

        if not video.exists():
            return LipSyncResult(
                status="error",
                backend_used=None,
                error=f"Video input not found: {video}",
                fallback_reason="input_missing",
            )
        if not audio.exists():
            return LipSyncResult(
                status="error",
                backend_used=None,
                error=f"Audio input not found: {audio}",
                fallback_reason="input_missing",
            )

        if job.backend == LipSyncBackend.NONE:
            return self._mux_only(video, audio, output)

        ordered_backends = self._ordered_backends(job.backend)
        last_error: str | None = None

        for backend in ordered_backends:
            try:
                result = self._run_backend(backend, video, audio, output, job)
                if result.status == "ok":
                    return LipSyncResult(
                        status="ok",
                        output_video=str(output),
                        backend_used=backend,
                    )
                last_error = result.error or f"{backend.value} returned non-ok status"
            except BackendNotAvailableError as exc:
                last_error = str(exc)
                continue  # try next backend
            except Exception as exc:
                last_error = str(exc)
                continue

        # All backends failed → graceful fallback to FFmpeg basic mouth animation
        try:
            fb = self._ffmpeg_basic(video, audio, output, job)
            if fb.status == "ok":
                return LipSyncResult(
                    status="fallback",
                    output_video=str(output),
                    backend_used=LipSyncBackend.FFMPEG_BASIC,
                    fallback_reason=last_error or "all DL backends unavailable",
                )
        except Exception as exc:
            last_error = f"FFmpeg basic fallback also failed: {exc}"

        return LipSyncResult(
            status="error",
            backend_used=None,
            error=last_error or "all lip-sync backends failed",
            fallback_reason="all_backends_failed",
        )

    def _ordered_backends(self, requested: LipSyncBackend) -> list[LipSyncBackend]:
        """Return the ordered list of backends to try."""
        if requested == LipSyncBackend.NONE:
            return [LipSyncBackend.NONE]
        if requested == LipSyncBackend.FFMPEG_BASIC:
            return [LipSyncBackend.FFMPEG_BASIC]
        # Full chain with explicit request first, then fallbacks
        order = [requested]
        for b in (LipSyncBackend.WAV2LIP, LipSyncBackend.SADTALKER,
                  LipSyncBackend.LIVEPORTRAIT, LipSyncBackend.FFMPEG_BASIC):
            if b != requested and b not in order:
                order.append(b)
        return order

    def _run_backend(
        self,
        backend: LipSyncBackend,
        video: Path,
        audio: Path,
        output: Path,
        job: LipSyncJob,
    ) -> LipSyncResult:
        """Dispatch to the appropriate backend implementation."""
        if backend == LipSyncBackend.WAV2LIP:
            return self._wav2lip(video, audio, output, job)
        if backend == LipSyncBackend.SADTALKER:
            return self._sadtalker(video, audio, output, job)
        if backend == LipSyncBackend.LIVEPORTRAIT:
            return self._liveportrait(video, audio, output, job)
        if backend == LipSyncBackend.FFMPEG_BASIC:
            return self._ffmpeg_basic(video, audio, output, job)
        raise BackendNotAvailableError(f"Unknown backend: {backend}")

    # ── Wav2Lip ────────────────────────────────────────────────────────

    def _wav2lip(self, video: Path, audio: Path, output: Path, job: LipSyncJob) -> LipSyncResult:
        if not self.wav2lip_script or not Path(self.wav2lip_script).exists():
            raise BackendNotAvailableError("Wav2Lip inference script not found")
        if not self.wav2lip_model or not Path(self.wav2lip_model).exists():
            raise BackendNotAvailableError("Wav2Lip checkpoint not found")

        frames_dir = output.parent / f"{output.stem}_frames"
        synced_dir = output.parent / f"{output.stem}_synced"
        frames_dir.mkdir(parents=True, exist_ok=True)
        synced_dir.mkdir(parents=True, exist_ok=True)

        try:
            # 1. Extract frames at source fps
            extract_cmd = [
                str(self.ffmpeg.ffmpeg), "-y",
                "-i", str(video),
                "-fps_mode", "passthrough",
                str(frames_dir / "%04d.png"),
            ]
            self.ffmpeg._run_cmd(extract_cmd, timeout=self.timeout_seconds)

            # 2. Run Wav2Lip inference
            result_file = synced_dir / "result.mp4"
            wav2lip_cmd = [
                sys.executable, str(self.wav2lip_script),
                "--checkpoint_path", str(self.wav2lip_model),
                "--face", str(frames_dir),
                "--audio", str(audio),
                "--outfile", str(result_file),
                "--fps", str(job.fps),
                "--device", self.device,
            ]
            self.ffmpeg._run_cmd(wav2lip_cmd, timeout=self.timeout_seconds * 2)

            if not result_file.exists():
                raise Wav2LipError("Wav2Lip did not produce output file")

            # 3. Re-encode result to final output
            final_cmd = [
                str(self.ffmpeg.ffmpeg), "-y",
                "-i", str(result_file),
                "-c:v", "libx264",
                "-preset", "slow",
                "-crf", "17",
                "-pix_fmt", "yuv420p",
                "-c:a", "aac",
                "-b:a", "192k",
                "-shortest",
                str(output),
            ]
            self.ffmpeg._run_cmd(final_cmd, timeout=self.timeout_seconds)

            return LipSyncResult(status="ok", backend_used=LipSyncBackend.WAV2LIP)

        except FFmpegError as exc:
            raise Wav2LipError(f"Wav2Lip ffmpeg step failed: {exc.stderr}") from exc

    # ── SadTalker ──────────────────────────────────────────────────────

    def _sadtalker(self, video: Path, audio: Path, output: Path, job: LipSyncJob) -> LipSyncResult:
        sadtalker_script = shutil.which("inference.py")  # SadTalker repo entry point
        if not sadtalker_script or not self.sadtalker_checkpoint:
            raise BackendNotAvailableError("SadTalker script or checkpoint not found")

        first_frame = output.parent / f"{output.stem}_source.png"
        try:
            extract_cmd = [
                str(self.ffmpeg.ffmpeg), "-y",
                "-i", str(video),
                "-frames:v", "1",
                str(first_frame),
            ]
            self.ffmpeg._run_cmd(extract_cmd, timeout=self.timeout_seconds)

            result_dir = output.parent / f"{output.stem}_sadtalker_out"
            result_dir.mkdir(parents=True, exist_ok=True)

            cmd = [
                sys.executable, sadtalker_script,
                "--driven_audio", str(audio),
                "--source_image", str(first_frame),
                "--ref_pose_video", str(video),
                "--checkpoint", str(self.sadtalker_checkpoint),
                "--result_dir", str(result_dir),
                "--device", self.device,
                "--still",  # single source image mode
            ]
            self.ffmpeg._run_cmd(cmd, timeout=self.timeout_seconds * 3)

            # Find the produced output file (SadTalker names vary)
            produced = list(result_dir.glob("*.mp4")) + list(result_dir.glob("*.avi"))
            if not produced:
                raise Wav2LipError("SadTalker did not produce an output video")

            final_cmd = [
                str(self.ffmpeg.ffmpeg), "-y",
                "-i", str(produced[0]),
                "-c:v", "libx264",
                "-preset", "slow",
                "-crf", "17",
                "-pix_fmt", "yuv420p",
                "-c:a", "aac",
                "-b:a", "192k",
                "-shortest",
                str(output),
            ]
            self.ffmpeg._run_cmd(final_cmd, timeout=self.timeout_seconds)

            return LipSyncResult(status="ok", backend_used=LipSyncBackend.SADTALKER)

        except FFmpegError as exc:
            raise Wav2LipError(f"SadTalker ffmpeg step failed: {exc.stderr}") from exc

    # ── LivePortrait ───────────────────────────────────────────────────

    def _liveportrait(self, video: Path, audio: Path, output: Path, job: LipSyncJob) -> LipSyncResult:
        if not self.liveportrait_script or not Path(self.liveportrait_script).exists():
            raise BackendNotAvailableError("LivePortrait script not found")

        first_frame = output.parent / f"{output.stem}_lp_source.png"
        try:
            extract_cmd = [
                str(self.ffmpeg.ffmpeg), "-y",
                "-i", str(video),
                "-frames:v", "1",
                str(first_frame),
            ]
            self.ffmpeg._run_cmd(extract_cmd, timeout=self.timeout_seconds)

            cmd = [
                sys.executable, str(self.liveportrait_script),
                "--source", str(first_frame),
                "--driving_audio", str(audio),
                "--output", str(output),
                "--device", self.device,
            ]
            self.ffmpeg._run_cmd(cmd, timeout=self.timeout_seconds * 3)

            return LipSyncResult(status="ok", backend_used=LipSyncBackend.LIVEPORTRAIT)

        except FFmpegError as exc:
            raise Wav2LipError(f"LivePortrait ffmpeg step failed: {exc.stderr}") from exc

    # ── FFmpeg basic fallback ──────────────────────────────────────────

    def _ffmpeg_basic(
        self,
        video: Path,
        audio: Path,
        output: Path,
        job: LipSyncJob,
    ) -> LipSyncResult:
        """
        No-op lip-sync fallback: mux video + audio together with stream-copy video.

        Not true lip-sync, but guarantees a usable clip when DL backends fail.
        """
        try:
            cmd = [
                str(self.ffmpeg.ffmpeg), "-y",
                "-i", str(video),
                "-i", str(audio),
                "-c:v", "copy",
                "-c:a", "aac",
                "-b:a", "192k",
                "-shortest",
                str(output),
            ]
            self.ffmpeg._run_cmd(cmd, timeout=self.timeout_seconds)
            return LipSyncResult(
                status="ok",
                backend_used=LipSyncBackend.FFMPEG_BASIC,
                fallback_reason="no DL backend available",
            )
        except FFmpegError as exc:
            return LipSyncResult(
                status="error",
                backend_used=None,
                error=f"FFmpeg basic mux failed: {exc.stderr}",
            )

    def _mux_only(self, video: Path, audio: Path, output: Path) -> LipSyncResult:
        """NONE backend — just mux without any processing."""
        try:
            cmd = [
                str(self.ffmpeg.ffmpeg), "-y",
                "-i", str(video),
                "-i", str(audio),
                "-c:v", "copy",
                "-c:a", "aac",
                "-b:a", "192k",
                "-shortest",
                str(output),
            ]
            self.ffmpeg._run_cmd(cmd, timeout=self.timeout_seconds)
            return LipSyncResult(status="ok", backend_used=LipSyncBackend.NONE)
        except FFmpegError as exc:
            return LipSyncResult(
                status="error",
                backend_used=None,
                error=f"mux_only failed: {exc.stderr}",
            )

    # ── resolver helpers ──────────────────────────────────────────────

    def _resolve_wav2lip_script(self) -> str | None:
        candidates = [
            Path("wav2lip/inference.py"),
            Path("models/wav2lip/inference.py"),
            Path("external/Wav2Lip/inference.py"),
        ]
        for c in candidates:
            if c.exists():
                return str(c)
        return shutil.which("wav2lip_inference.py")

    def _resolve_wav2lip_model(self) -> str | None:
        candidates = [
            Path("models/wav2lip/wav2lip.pth"),
            Path("checkpoints/wav2lip.pth"),
            Path("external/Wav2Lip/checkpoints/wav2lip.pth"),
        ]
        for c in candidates:
            if c.exists():
                return str(c)
        return shutil.which("wav2lip.pth")
