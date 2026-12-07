"""
animation-movie-studio / pipeline / sequencer.py

Timeline sequencer.

Takes generated per-shot video clips + audio stems and assembles them into
a single timeline-muxed master file at the movie's target resolution + fps (30 fps CFR).
"""

from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

from .config import MovieConfig
from .ffmpeg_tools import FFmpegTools
from .models import Shot, Storyboard


class Sequencer:
    """
    Assembles shots into a timeline master.

    Output:
      - master_video.mp4   (silent video at target res/fps CFR)
      - master_audio.wav   (mixed full-length 48kHz stereo audio, EBU R128 normalized)
      - master_preview.mp4 (video + audio muxed without video recompression)
    """

    def __init__(self, config: MovieConfig):
        self.config = config
        self.ffmpeg = FFmpegTools(
            ffmpeg_bin=config.ffmpeg_bin,
            ffprobe_bin=config.ffprobe_bin,
        )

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
        """
        shots = storyboard.all_shots()
        target_w = self.config.target.width
        target_h = self.config.target.height
        target_fps = self.config.target.fps

        work_dir = self.config.paths.renders_dir / "sequence"
        work_dir.mkdir(parents=True, exist_ok=True)

        normalized_videos: list[str] = []
        all_audio_inputs: list[tuple[str, float, float]] = []
        subtitle_cues: list[tuple[float, float, str]] = []

        cursor_seconds = 0.0
        transition_sec = max(0.0, float(getattr(self.config.shots, "transition_seconds", 0.0) or 0.0))

        for idx, shot in enumerate(shots):
            vid_path = shot_video_paths.get(shot.id)
            if not vid_path:
                raise FileNotFoundError(f"No video path for shot {shot.id}")

            # 1. Single-pass normalize resolution + CFR fps (skip if already exact)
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
                    and self.config.shots.interpolation_backend == "ffmpeg_minterpolate"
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

            # 2. Trim/extend to storyboard duration
            actual_dur = self.ffmpeg.duration(norm_path)
            target_dur = shot.duration_seconds

            if abs(actual_dur - target_dur) > (1.0 / max(1, target_fps)):
                if actual_dur > target_dur:
                    trimmed = work_dir / f"shot_{idx:05d}_trim.mp4"
                    self.ffmpeg.trim(
                        input_path=norm_path,
                        output_path=trimmed,
                        start_seconds=0.0,
                        end_seconds=target_dur,
                    )
                    norm_path = trimmed
                else:
                    norm_path = self._pad_to_duration(norm_path, target_dur, work_dir, idx, target_fps)

            normalized_videos.append(str(norm_path))

            # 3. Collect dialogue cues with accurate timeline offset (accounting for xfade overlap)
            shot_cues = shot_audio_paths.get(shot.id, [])
            for cue_idx, cue in enumerate(shot.dialogue_cues):
                audio_file = None
                for cand in shot_cues:
                    if f"cue_{cue.start_seconds}" in cand:
                        audio_file = cand
                        break
                if audio_file is None and cue_idx < len(shot_cues):
                    audio_file = shot_cues[cue_idx]
                elif audio_file is None and shot_cues:
                    audio_file = shot_cues[0]

                if audio_file:
                    timeline_start = (
                        cue.start_seconds
                        if cue.start_seconds >= cursor_seconds and cursor_seconds > 0
                        else cursor_seconds + max(0.0, cue.start_seconds)
                    )
                    all_audio_inputs.append((audio_file, cue.volume_db, timeline_start))
                    cue_text = (cue.file_path or "").strip()
                    if cue_text and not Path(cue_text).exists():
                        if ":" in cue_text and len(cue_text.split(":", 1)[0]) <= 24:
                            cue_text = cue_text.split(":", 1)[1].strip()
                        cue_dur = cue.duration_seconds or max(0.8, target_dur - 0.2)
                        subtitle_cues.append((timeline_start, timeline_start + cue_dur, cue_text))

            overlap = min(transition_sec, target_dur * 0.45) if idx < len(shots) - 1 and transition_sec > 0 else 0.0
            cursor_seconds += target_dur - overlap

        if music_bed_path and Path(music_bed_path).exists():
            all_audio_inputs.append((str(music_bed_path), self.config.audio.duck_music_db, 0.0))
        if ambience_bed_path and Path(ambience_bed_path).exists():
            all_audio_inputs.append((str(ambience_bed_path), self.config.audio.duck_ambience_db, 0.0))

        # 4. Concatenate all normalized video (lossless hard cut or xfade dissolve)
        master_video = work_dir / "master_video.mp4"
        if transition_sec > 0 and len(normalized_videos) > 1:
            total_dur = self.ffmpeg.concat_with_xfade(
                normalized_videos,
                master_video,
                transition_seconds=transition_sec,
                target_fps=target_fps,
                crf=self.config.container.crf,
                preset=self.config.container.preset,
                pix_fmt=self.config.container.pix_fmt,
            )
        else:
            self.ffmpeg.concat_videos(normalized_videos, master_video)
            total_dur = self._total_duration(shots)

        # 5. Mix all audio into one 48kHz stereo normalized WAV
        master_audio = work_dir / "master_audio.wav"
        if all_audio_inputs:
            self.ffmpeg.mix_audio(
                all_audio_inputs,
                master_audio,
                duration_seconds=total_dur,
                sample_rate=self.config.audio.sample_rate,
                normalize_loudness=True,
            )
        else:
            self._write_silent_wav(master_audio, total_dur, sample_rate=self.config.audio.sample_rate)

        # 6. Mux preview (stream-copy video so we don't recompress!)
        preview = self.config.paths.renders_dir / "master_preview.mp4"
        self.ffmpeg.mux_video_audio(
            master_video,
            master_audio,
            preview,
            container_spec={
                "video_codec": self.config.container.video_codec,
                "crf": self.config.container.crf,
                "preset": self.config.container.preset,
                "pix_fmt": self.config.container.pix_fmt,
                "audio_codec": self.config.container.audio_codec,
                "audio_bitrate": self.config.container.audio_bitrate,
            },
            copy_video=True,
        )

        srt_path: Path | None = None
        if subtitle_cues:
            srt_path = work_dir / "subtitles.srt"
            self.ffmpeg.write_srt(subtitle_cues, srt_path)
            if getattr(self.config, "burn_subtitles", False):
                subbed = self.config.paths.renders_dir / "master_preview_subbed.mp4"
                self.ffmpeg.burn_subtitles(
                    preview,
                    srt_path,
                    subbed,
                    crf=self.config.container.crf,
                    preset=self.config.container.preset,
                    pix_fmt=self.config.container.pix_fmt,
                )
                subbed.replace(preview)

        return {
            "master_video": str(master_video),
            "master_audio": str(master_audio),
            "master_preview": str(preview),
            **({"subtitles_srt": str(srt_path)} if srt_path else {}),
        }

    # ── helpers ──────────────────────────────────────────────────────────

    @staticmethod
    def _total_duration(shots: list[Shot]) -> float:
        return sum(s.duration_seconds for s in shots)

    def _pad_to_duration(
        self,
        input_path: Path,
        target_seconds: float,
        work_dir: Path,
        idx: int,
        target_fps: int,
    ) -> Path:
        """
        Pad a short clip to `target_seconds` by holding the final frame cleanly
        (tpad=stop_mode=clone) at constant frame rate.
        """
        actual = self.ffmpeg.duration(input_path)
        if actual <= 0 or actual >= target_seconds:
            return input_path
        pad_dur = max(0.0, target_seconds - actual)
        final = work_dir / f"shot_{idx:05d}_padded.mp4"
        cmd = [
            self.ffmpeg.ffmpeg, "-y",
            "-i", str(input_path),
            "-vf", f"tpad=stop_mode=clone:stop_duration={pad_dur:.4f},fps={target_fps}",
            "-fps_mode", "cfr",
            "-video_track_timescale", str(int(target_fps) * 1000),
            "-t", f"{target_seconds:.4f}",
            "-c:v", self.config.container.video_codec,
            "-crf", str(self.config.container.crf),
            "-preset", self.config.container.preset,
            "-pix_fmt", self.config.container.pix_fmt,
            "-an",
            str(final),
        ]
        subprocess.run(cmd, check=True, capture_output=True)
        return final

    @staticmethod
    def _write_silent_wav(path: Path, duration_seconds: float, sample_rate: int = 48000) -> None:
        import wave
        path.parent.mkdir(parents=True, exist_ok=True)
        frames = int(sample_rate * duration_seconds)
        with wave.open(str(path), "wb") as w:
            w.setnchannels(2)
            w.setsampwidth(2)
            w.setframerate(sample_rate)
            w.writeframes(b"\x00\x00\x00\x00" * frames)


__all__ = ["Sequencer"]
