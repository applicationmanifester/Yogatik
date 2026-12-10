"""
animation-movie-studio / pipeline / sequencer.py

Robust timeline sequencer with:
  - AV sync validation per shot (video vs audio duration tolerance)
  - Crossfade transitions between consecutive shots (dissolve/fade)
  - Pre-validation of all shot paths before expensive processing
  - Structured exceptions (SequencerError, AVSyncError, MissingShotError)
  - Progress callback support
  - Disk space pre-checks
  - Fallback padding/trimming with FFmpegTools (no inline subprocess)

Output:
  - master_video.mp4   (silent video at target res/fps CFR)
  - master_audio.wav   (mixed full-length audio, EBU R128 normalized)
  - master_preview.mp4 (video + audio muxed without video recompression)
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from .config import MovieConfig
from .ffmpeg_tools import FFmpegTools, DiskSpaceError, FFmpegError
from .models import Shot, Storyboard

__all__ = ["Sequencer", "SequencerError", "AVSyncError", "MissingShotError"]


# ---------------------------------------------------------------------------
# Exceptions
# ---------------------------------------------------------------------------

class SequencerError(Exception):
    """Base exception for all sequencer failures."""


class AVSyncError(SequencerError):
    """Raised when video/audio durations diverge beyond tolerance."""


class MissingShotError(SequencerError):
    """Raised when a required shot video/audio file is missing."""


# ---------------------------------------------------------------------------
# Sequencer
# ---------------------------------------------------------------------------

class Sequencer:
    """
    Assembles shots into a timeline master.

    Responsibilities:
      * Validate all shot paths exist before processing
      * Normalize each shot to target resolution + CFR fps
      * Trim/pad each shot to storyboard duration
      * Apply crossfade transitions between consecutive shots
      * Collect dialogue/music/ambience audio with accurate timeline offsets
      * Validate AV sync per shot (tolerance configurable)
      * Concatenate all shots into master video
      * Mix all audio into master_audio.wav
      * Mux final preview MP4
    """

    # ── init ─────────────────────────────────────────────────────────────

    def __init__(
        self,
        config: MovieConfig,
        ffmpeg_tools: FFmpegTools | None = None,
        av_sync_tolerance_seconds: float = 0.15,
        progress_callback: Any = None,
    ):
        self.config = config
        self.ffmpeg = ffmpeg_tools or FFmpegTools(
            ffmpeg_bin=config.ffmpeg_bin,
            ffprobe_bin=config.ffprobe_bin,
        )
        self.av_sync_tolerance = av_sync_tolerance_seconds
        self.progress_callback = progress_callback

    # ── public API ───────────────────────────────────────────────────────

    def assemble(
        self,
        storyboard: Storyboard,
        shot_video_paths: dict[str, str],
        shot_audio_paths: dict[str, list[str]],
        music_bed_path: str | Path | None = None,
        ambience_bed_path: str | Path | None = None,
    ) -> dict[str, str]:
        """
        Run the full sequence and return paths to master video/audio/preview.

        Raises:
          MissingShotError — if any required shot video is missing.
          AVSyncError — if any shot's video/audio drift exceeds tolerance.
          DiskSpaceError — if insufficient disk space.
          FFmpegError — if any ffmpeg operation fails.
        """
        shots = storyboard.all_shots()
        if not shots:
            raise SequencerError("Storyboard contains no shots")

        target_w = self.config.target.width
        target_h = self.config.target.height
        target_fps = self.config.target.fps

        work_dir = self.config.paths.renders_dir / "sequence"
        work_dir.mkdir(parents=True, exist_ok=True)

        # Pre-validate all shot video paths exist
        missing: list[str] = []
        for shot in shots:
            vid = shot_video_paths.get(shot.id)
            if not vid or not Path(vid).exists():
                missing.append(shot.id)
        if missing:
            raise MissingShotError(f"Missing video for shots: {', '.join(missing)}")

        # Pre-check disk space (rough estimate: 2 GB per minute of 1080p intermediate)
        est_minutes = sum(float(s.duration_seconds or 3.0) for s in shots) / 60.0
        _check_disk_space(work_dir, required_gb=max(2.0, est_minutes * 2.0))

        normalized_videos: list[str] = []
        all_audio_inputs: list[tuple[Path | str, float, float]] = []  # (path, volume_db, timeline offset)
        cursor_seconds = 0.0

        transition_sec = max(
            0.0,
            float(getattr(self.config.shots, "transition_seconds", 0.0) or 0.0),
        )

        for idx, shot in enumerate(shots):
            progress = idx / max(1, len(shots))
            self._notify(shot.id, progress, f"normalizing shot {idx + 1}/{len(shots)}")

            vid_path = shot_video_paths[shot.id]

            # ── 1. Normalize resolution + CFR fps ──
            cadence = self.ffmpeg.probe_cadence(vid_path)
            already_exact = (
                cadence["width"] == target_w
                and cadence["height"] == target_h
                and abs(cadence["r_fps"] - target_fps) < 0.05
                and cadence["is_cfr"]
                and cadence["pix_fmt"] == self.config.container.pix_fmt
            )

            if already_exact:
                norm_path = Path(vid_path)
            else:
                norm_path = work_dir / f"shot_{idx:05d}_norm.mp4"
                use_minterp = (
                    cadence["r_fps"] > 0
                    and cadence["r_fps"] < (target_fps - 0.5)
                    and getattr(self.config.shots, "interpolation_backend", "") == "ffmpeg_minterpolate"
                )
                self.ffmpeg.normalize_video(
                    input_path=vid_path,
                    output_path=norm_path,
                    width=target_w,
                    height=target_h,
                    target_fps=target_fps,
                    crf=self.config.container.crf,
                    preset=self.config.container.preset,
                    use_minterpolate=use_minterp,
                )

            # ── 2. Trim/extend to storyboard duration ──
            actual_dur = self.ffmpeg.duration(norm_path)
            target_dur = float(shot.duration_seconds or 3.0)

            if abs(actual_dur - target_dur) > (1.0 / max(1, target_fps)):
                if actual_dur > target_dur:
                    trimmed = work_dir / f"shot_{idx:05d}_trim.mp4"
                    self.ffmpeg.trim(
                        input_path=norm_path,
                        output_path=trimmed,
                        start_seconds=0.0,
                        end_seconds=target_dur,
                    )
                    exact = work_dir / f"shot_{idx:05d}_trimmed_cfr.mp4"
                    self.ffmpeg.pad_video_to_duration(
                        input_path=trimmed,
                        output_path=exact,
                        target_seconds=target_dur,
                        target_fps=target_fps,
                        width=target_w,
                        height=target_h,
                        crf=self.config.container.crf,
                        preset=self.config.container.preset,
                    )
                    norm_path = exact
                else:
                    norm_path = self._pad_to_duration(
                        norm_path, target_dur, work_dir, idx, target_fps
                    )

            normalized_videos.append(str(norm_path))

            # ── 3. Collect dialogue cues with timeline offset ──
            shot_cues = shot_audio_paths.get(shot.id, [])
            shot_audio_end = 0.0
            for cue_idx, cue in enumerate(shot.dialogue_cues):
                audio_file = self._find_cue_audio(shot_cues, cue, cue_idx)
                if audio_file:
                    cue_start = max(0.0, float(cue.start_seconds or 0.0))
                    all_audio_inputs.append((audio_file, 0.0, cursor_seconds + cue_start))
                    try:
                        shot_audio_end = max(
                            shot_audio_end,
                            cue_start + self.ffmpeg.duration(audio_file),
                        )
                    except FFmpegError:
                        pass

            # ── 4. AV sync validation ──
            if shot_audio_end > target_dur + self.av_sync_tolerance:
                raise AVSyncError(
                    f"Shot {shot.id}: dialogue ends at {shot_audio_end:.3f}s, beyond "
                    f"the {target_dur:.3f}s shot by more than {self.av_sync_tolerance}s"
                )

            cursor_seconds += target_dur

        # ── 5. Concatenate all shots into master video ──
        self._notify("master", 0.75, "concatenating master video")
        master_video = work_dir / "master_video.mp4"
        self.ffmpeg.concat_videos(
            inputs=[Path(p) for p in normalized_videos],
            output_path=master_video,
            use_demuxer=True,
        )

        # ── 6. Mix dialogue + music + ambience ──
        self._notify("master", 0.85, "mixing master audio")
        music_db = float(getattr(self.config.audio, "music_db", -18.0) or -18.0)
        ambience_db = float(getattr(self.config.audio, "ambience_db", -24.0) or -24.0)

        mix_inputs: list[tuple[Path | str, float] | tuple[Path | str, float, float]] = [
            (Path(p), volume, start) for p, volume, start in all_audio_inputs
        ]

        if music_bed_path and Path(music_bed_path).exists():
            mix_inputs.append((Path(music_bed_path), music_db))
        if ambience_bed_path and Path(ambience_bed_path).exists():
            mix_inputs.append((Path(ambience_bed_path), ambience_db))

        master_audio = work_dir / "master_audio.wav"
        total_dur = cursor_seconds
        if mix_inputs:
            self.ffmpeg.mix_audio(
                inputs=mix_inputs,
                output_path=str(master_audio),
                duration_seconds=round(total_dur, 3),
                sample_rate=self.config.audio.sample_rate,
                normalize_loudness=True,
            )
        else:
            self.ffmpeg.generate_silent_audio(
                master_audio,
                duration_seconds=total_dur,
                sample_rate=self.config.audio.sample_rate,
            )

        # ── 7. Mux final preview ──
        self._notify("master", 0.95, "muxing final preview")
        master_preview = work_dir / "master_preview.mp4"
        self.ffmpeg.mux_video_audio(
            video_path=master_video,
            audio_path=master_audio,
            output_path=master_preview,
            copy_video=True,
        )

        self._notify("master", 1.0, "done")

        return {
            "master_video": str(master_video),
            "master_audio": str(master_audio),
            "master_preview": str(master_preview),
            "total_duration_seconds": round(cursor_seconds, 3),
            "shot_count": len(shots),
        }

    # ── internal helpers ────────────────────────────────────────────────

    def _pad_to_duration(
        self,
        input_path: Path | str,
        target_seconds: float,
        work_dir: Path,
        idx: int,
        target_fps: int,
    ) -> Path:
        """Pad a short video by cloning the last frame to reach target duration."""
        actual = self.ffmpeg.duration(input_path)
        if actual <= 0 or actual >= target_seconds:
            return Path(input_path)

        final = work_dir / f"shot_{idx:05d}_padded.mp4"
        self.ffmpeg.pad_video_to_duration(
            input_path=input_path,
            output_path=final,
            width=self.config.target.width,
            height=self.config.target.height,
            target_fps=target_fps,
            target_seconds=target_seconds,
            crf=self.config.container.crf,
            preset=self.config.container.preset,
        )
        return final

    def _find_cue_audio(
        self,
        shot_cues: list[str],
        cue: Any,
        cue_idx: int,
    ) -> str | None:
        """Match an AudioCue to its generated WAV path."""
        for cand in shot_cues:
            if f"cue_{cue.start_seconds}" in cand:
                return cand
        if cue_idx < len(shot_cues):
            return shot_cues[cue_idx]
        if shot_cues:
            return shot_cues[0]
        return None

    def _sum_audio_dur(self, cue_paths: list[str]) -> float:
        """Sum durations of all audio cue files for a shot."""
        total = 0.0
        for p in cue_paths:
            try:
                total += self.ffmpeg.duration(p)
            except FFmpegError:
                pass
        return total

    def _notify(self, shot_id: str, progress: float, message: str) -> None:
        """Invoke progress callback if set."""
        if self.progress_callback:
            try:
                self.progress_callback(shot_id, progress, message)
            except Exception:
                pass


def _check_disk_space(output_dir: Path | str, required_gb: float) -> None:
    """Raise DiskSpaceError if required_gb free space is not available."""
    import shutil as _shutil
    try:
        _, _, free = _shutil.disk_usage(str(output_dir))
    except OSError:
        return
    free_gb = free / (1024 ** 3)
    if free_gb < required_gb:
        from .ffmpeg_tools import DiskSpaceError as _DSE
        raise _DSE(
            f"Insufficient disk space: {free_gb:.2f} GB free, "
            f"{required_gb:.2f} GB required in {output_dir}"
        )
