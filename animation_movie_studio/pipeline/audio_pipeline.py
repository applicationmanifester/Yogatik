"""
animation-movie-studio / pipeline / audio_pipeline.py

Audio production for the feature film.

Generates per-shot dialogue (TTS per character), background music beds,
ambience layers, and SFX. Outputs WAV files to audio_dir that the sequencer
mixes onto the timeline.

Integrates with your existing TTS daemon (`tts:speak`, `tts:clone-voice`)
and Music daemon (`music:generate`, `music:extend`) over HTTP.
"""

from __future__ import annotations

import json
import subprocess
import time
from pathlib import Path
from typing import Any
import urllib.parse
import urllib.request

from .config import MovieConfig
from .models import AudioCue, Shot


class AudioPipeline:
    """
    Produces all audio assets for a movie project.

    Stages:
      1. dialogue()       -> per-character TTS WAV for each shot's dialogue cues
      2. music_bed()      -> long-form background music (chained 120s segments)
      3. ambience_bed()   -> looping environment tone per location/time-of-day
      4. mixdown()        -> (called by sequencer) final per-shot audio stems

    NOTE: This layer generates the raw audio files. Precise sample-accurate
    lip-sync alignment happens in lip_sync.py / sequencer.
    """

    def __init__(self, config: MovieConfig):
        self.config = config
        self.tts_base = config.tts_url.rstrip("/")
        self.music_base = config.music_url.rstrip("/")

    # ── public API ───────────────────────────────────────────────────────

    def generate_dialogue(self, shot: Shot, characters: dict[str, object]) -> list[str]:
        """
        Generate TTS WAV files for every dialogue cue in a shot.
        Returns list of output file paths.
        """
        outputs: list[str] = []
        for cue in shot.dialogue_cues:
            # Determine which character speaks; fall back to narrator voice
            speaker_key = None
            if characters:
                # Heuristic: first character present who isn't narrator
                for ck in shot.characters_present:
                    if ck != "narrator":
                        speaker_key = ck
                        break
                if speaker_key is None and shot.characters_present:
                    speaker_key = shot.characters_present[0]

            voice_profile = None
            if speaker_key and speaker_key in characters:
                ch = characters[speaker_key]
                voice_profile = getattr(ch, "voice", None)

            text = self._cue_text(cue)
            out_path = self.config.paths.audio_dir / f"{shot.id}_cue_{cue.start_seconds}.wav"
            self._tts_speak(text, voice_profile, out_path)
            outputs.append(str(out_path))
        return outputs

    def generate_music_bed(
        self,
        duration_seconds: float,
        mood: str,
        style: str = "orchestral cinematic",
    ) -> str:
        """
        Generate continuous background music covering `duration_seconds`.
        Chains multiple 120s music-daemon generations end-to-end.
        Returns path to the combined WAV.
        """
        out_path = self.config.paths.audio_dir / f"music_bed_{mood}.wav"
        segment_seconds = 115  # slight overlap headroom under the 120s cap

        # Build segments in a temp dir then concatenate
        seg_dir = self.config.paths.audio_dir / "_music_segs"
        seg_dir.mkdir(parents=True, exist_ok=True)

        segments_needed = int(duration_seconds // segment_seconds) + 1
        segment_files: list[str] = []

        for i in range(segments_needed):
            seg_path = seg_dir / f"seg_{i:03d}.wav"
            prompt = (
                f"{style} background music, {mood}, cinematic score, "
                f"emotional underscore, no vocals"
            )
            self._music_generate(prompt, seg_path)
            segment_files.append(str(seg_path))

        self._concat_wavs(segment_files, out_path)
        return str(out_path)

    def generate_ambience(self, location: str, time_of_day: str, duration_seconds: float) -> str:
        """
        Generate a looping ambience bed for a location/time combination.
        Reuses music daemon with environmental prompts.
        """
        tag = f"{location}_{time_of_day}".replace(" ", "_")
        out_path = self.config.paths.audio_dir / f"ambience_{tag}.wav"
        prompt = (
            f"environmental ambience soundscape, {location}, {time_of_day}, "
            f"atmospheric background noise, seamless loop"
        )
        # Generate one long ambience file by chaining segments then looping in sequencer
        self._music_generate(prompt, out_path)
        return str(out_path)

    # ── TTS (delegates to your ttsDaemon.cjs over HTTP) ────────────────

    @staticmethod
    def _open(req: urllib.request.Request, timeout: int = 120):
        urlopen_fn = urllib.request.urlopen
        if getattr(urlopen_fn, "__module__", "") != "urllib.request":
            return urlopen_fn(req, timeout=timeout)
        host = urllib.parse.urlparse(req.full_url).hostname or ""
        if host in ("127.0.0.1", "localhost", "::1"):
            return urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req, timeout=timeout)
        return urlopen_fn(req, timeout=timeout)

    def _tts_speak(
        self,
        text: str,
        voice_profile: object | None,
        out_path: Path,
    ) -> None:
        """Call TTS daemon speak endpoint and save WAV."""
        payload: dict[str, Any] = {"text": text}
        if voice_profile is not None:
            payload["voice_id"] = getattr(voice_profile, "voice_id", None)
            payload["speed"] = getattr(voice_profile, "speed", 1.0)
            payload["pitch"] = getattr(voice_profile, "pitch", 1.0)
            clone_sample = getattr(voice_profile, "clone_sample_path", None)
            if clone_sample:
                payload["clone_sample"] = clone_sample

        try:
            req = urllib.request.Request(
                f"{self.tts_base}/speak",
                data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with self._open(req, timeout=120) as resp:
                data = resp.read()
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_bytes(data)
        except Exception as exc:
            # Fallback: create a silent WAV so the pipeline doesn't hard-stop
            self._write_silent_wav(
                out_path,
                duration_seconds=max(1.0, len(text) * 0.06),
                sample_rate=self.config.audio.sample_rate,
            )
            print(f"[TTS fallback] silent WAV for shot due to: {exc}")

        # Normalize audio format + edge fades so all TTS clips share 48kHz stereo & smooth boundaries
        self._normalize_wav(out_path)

    def _normalize_wav(self, path: Path) -> None:
        """Resample to 48kHz stereo, apply 12ms edge fades & peak limiter in-place via temp file."""
        if not path.exists() or path.stat().st_size == 0:
            return
        tmp = path.with_suffix(".norm.wav")
        sr = self.config.audio.sample_rate
        cmd = [
            self.config.ffmpeg_bin, "-y",
            "-i", str(path),
            "-af", f"aresample={sr},aformat=sample_fmts=s16:channel_layouts=stereo,afade=t=in:d=0.012,alimiter=limit=0.95",
            "-c:a", "pcm_s16le",
            "-ar", str(sr),
            "-ac", "2",
            str(tmp),
        ]
        try:
            subprocess.run(cmd, check=True, capture_output=True)
            tmp.replace(path)
        except Exception:
            if tmp.exists():
                tmp.unlink(missing_ok=True)

    def _music_generate(self, prompt: str, out_path: Path) -> None:
        """Call music daemon generate endpoint and save WAV."""
        payload = {"prompt": prompt, "duration_seconds": 115}
        try:
            req = urllib.request.Request(
                f"{self.music_base}/generate",
                data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with self._open(req, timeout=180) as resp:
                data = resp.read()
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_bytes(data)
            self._normalize_wav(out_path)
        except Exception as exc:
            self._write_silent_wav(out_path, duration_seconds=115, sample_rate=self.config.audio.sample_rate)
            print(f"[Music fallback] silent WAV due to: {exc}")

    # ── helpers ──────────────────────────────────────────────────────────

    @staticmethod
    def _cue_text(cue: AudioCue) -> str:
        """Extract speakable text from an AudioCue and normalize pronunciation whitespace."""
        if cue.kind == "dialogue":
            raw = (cue.file_path or "").strip()
            if raw and not Path(raw).exists():
                # Strip optional "Speaker: " prefix for cleaner TTS delivery
                if ":" in raw and len(raw.split(":", 1)[0]) <= 24:
                    raw = raw.split(":", 1)[1].strip()
                return " ".join(raw.split())
            return f"Dialogue cue at {cue.start_seconds} seconds."
        return ""

    @staticmethod
    def _write_silent_wav(path: Path, duration_seconds: float, sample_rate: int = 48000) -> None:
        """Write a silent stereo WAV of the given duration as a fallback."""
        import wave

        path.parent.mkdir(parents=True, exist_ok=True)
        frames = int(sample_rate * duration_seconds)
        with wave.open(str(path), "wb") as w:
            w.setnchannels(2)
            w.setsampwidth(2)
            w.setframerate(sample_rate)
            w.writeframes(b"\x00\x00\x00\x00" * frames)

    def _concat_wavs(self, inputs: list[str], output: Path, crossfade: bool = True) -> None:
        """Concatenate WAV segments with optional equal-power crossfades (music) or exact timing (scene mixes)."""
        if not inputs:
            self._write_silent_wav(output, 1.0, sample_rate=self.config.audio.sample_rate)
            return
        if len(inputs) == 1:
            Path(output).write_bytes(Path(inputs[0]).read_bytes())
            return

        cmd = [self.config.ffmpeg_bin, "-y"]
        for inp in inputs:
            cmd += ["-i", str(inp)]

        sr = self.config.audio.sample_rate
        filters = []
        if crossfade:
            fade_sec = max(0.05, self.config.audio.crossfade_ms / 1000.0)
            prev = "[0:a]"
            for i in range(1, len(inputs)):
                out_lbl = "[aout]" if i == len(inputs) - 1 else f"[ax{i}]"
                filters.append(f"{prev}[{i}:a]acrossfade=d={fade_sec:.3f}:c1=tri:c2=tri{out_lbl}")
                prev = out_lbl
        else:
            norm_labels = []
            for i in range(len(inputs)):
                filters.append(
                    f"[{i}:a]aresample={sr},aformat=sample_fmts=fltp:channel_layouts=stereo[an{i}]"
                )
                norm_labels.append(f"[an{i}]")
            filters.append(f"{''.join(norm_labels)}concat=n={len(inputs)}:v=0:a=1[aout]")

        cmd += [
            "-filter_complex", ";".join(filters),
            "-map", "[aout]",
            "-c:a", "pcm_s16le",
            "-ar", str(sr),
            "-ac", "2",
            str(output),
        ]
        subprocess.run(cmd, check=True, capture_output=True)


__all__ = ["AudioPipeline"]