"""
animation-movie-studio / pipeline / ambience_mixer.py

Per-scene ambience, foley, and sound-effect layering for feature animation.

A real animated film needs more than just music + dialogue:
  - Location ambience (city traffic, forest wind, spaceship hum, ocean waves)
  - Foley (footsteps, cloth rustle, door creaks, object impacts)
  - SFX timed to action (laser blasts, magic spells, explosions)
  - Dynamic mixing that ducks ambience under dialogue

This module:
  1. Maps shot-level ambience/sfx cues to audio files
  2. Layers ambience beds under dialogue + music
  3. Ducks ambience during dialogue using sidechain compression
  4. Outputs a mixed audio stem per scene, ready for final movie export
"""

from __future__ import annotations

import subprocess
from dataclasses import dataclass, field
from pathlib import Path

from .config import resolve_ffmpeg_binary


@dataclass
class SoundCue:
    """A single sound effect or ambience cue tied to a shot."""
    id: str = ""
    shot_id: str = ""
    audio_file: str = ""       # path to .wav/.mp3
    type: str = "ambience"     # ambience, foley, sfx
    volume: float = 0.5        # 0.0 - 1.0
    start_offset: float = 0.0  # seconds into the shot
    duration: float | None = None  # if None, uses full file
    loop: bool = False         # loop ambience for shot duration


@dataclass
class SceneMix:
    """Complete audio mix for one scene."""
    scene_id: str
    shots: list[SoundCue] = field(default_factory=list)
    ambience_bed: str | None = None  # looping background for the whole scene
    dialogue_tracks: list[str] = field(default_factory=list)  # per-shot TTS wavs
    music_track: str | None = None   # score for this scene
    output_mix: str = ""             # final mixed wav for this scene


class AmbienceMixer:
    """
    Mixes dialogue, music, ambience, foley, and SFX into per-scene audio stems.

    Uses ffmpeg filter_complex to layer multiple audio inputs with volume
    control and automatic ducking (sidechain) under dialogue.
    """

    def __init__(self, ffmpeg_path: str | None = None, sound_library: str | Path | None = None):
        self.ffmpeg_path = ffmpeg_path or resolve_ffmpeg_binary("ffmpeg")
        self.sound_library = Path(sound_library) if sound_library else None

    def resolve_sound(self, cue_name: str) -> str | None:
        """Look up a sound cue name in the sound library."""
        if not self.sound_library:
            return None
        # Try exact filename first
        for ext in [".wav", ".mp3", ".flac", ".ogg"]:
            p = self.sound_library / f"{cue_name}{ext}"
            if p.exists():
                return str(p)
        # Try subdirectories by type
        for sub in ["ambience", "foley", "sfx", "music"]:
            for ext in [".wav", ".mp3", ".flac", ".ogg"]:
                p = self.sound_library / sub / f"{cue_name}{ext}"
                if p.exists():
                    return str(p)
        return None

    def mix_scene(self, scene_mix: SceneMix) -> dict:
        """
        Mix a complete scene's audio.

        Layers:
          1. Ambience bed (looping, low volume)
          2. Per-shot ambience/foley/sfx cues (timed to shots)
          3. Dialogue tracks (full volume, ducks ambience)
          4. Music score (medium volume, ducks under dialogue)

        Output: single mixed WAV file for the scene.
        """
        output_path = Path(scene_mix.output_mix)
        output_path.parent.mkdir(parents=True, exist_ok=True)

        inputs: list[str] = []          # -i arguments
        input_labels: list[str] = []    # [a0], [a1], ... labels
        filter_parts: list[str] = []

        idx = 0

        # ── 1. Ambience bed ──
        ambience_input_idx = None
        if scene_mix.ambience_bed:
            resolved = self.resolve_sound(scene_mix.ambience_bed) or scene_mix.ambience_bed
            inputs.extend(["-i", resolved])
            input_labels.append(f"[{idx}:a]")
            ambience_input_idx = idx
            idx += 1

        # ── 2. Per-shot cues ──
        cue_input_indices: list[int] = []
        for cue in scene_mix.shots:
            resolved = self.resolve_sound(cue.audio_file) or cue.audio_file
            inputs.extend(["-i", resolved])
            cue_input_indices.append(idx)
            input_labels.append(f"[{idx}:a]")
            idx += 1

        # ── 3. Dialogue tracks ──
        dialogue_input_indices: list[int] = []
        for track in scene_mix.dialogue_tracks:
            resolved = track if Path(track).exists() else (self.resolve_sound(track) or track)
            inputs.extend(["-i", resolved])
            dialogue_input_indices.append(idx)
            input_labels.append(f"[{idx}:a]")
            idx += 1

        # ── 4. Music ──
        music_input_idx = None
        if scene_mix.music_track:
            resolved = self.resolve_sound(scene_mix.music_track) or scene_mix.music_track
            inputs.extend(["-i", resolved])
            music_input_idx = idx
            input_labels.append(f"[{idx}:a]")
            idx += 1

        # Build filter_complex
        # Start with silence as base if no inputs
        if not inputs:
            return {"status": "error", "error": "No audio inputs for scene mix"}

        mix_layers: list[str] = []

        # Ambience bed: loop + volume (only if provided!)
        if ambience_input_idx is not None:
            filter_parts.append(
                f"[{ambience_input_idx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,"
                f"aloop=loop=-1:size=65536,volume=0.3[a_amb]"
            )
            mix_layers.append("[a_amb]")

        # Cues: add each with volume and delay
        for i, cue_idx in enumerate(cue_input_indices):
            cue = scene_mix.shots[i]
            vol = cue.volume
            delay_ms = max(0, int(cue.start_offset * 1000))
            base = f"[{cue_idx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo"
            if cue.loop:
                filter_parts.append(
                    f"{base},aloop=loop=-1:size=65536,volume={vol},adelay={delay_ms}|{delay_ms}[a_cue_{i}]"
                )
            else:
                filter_parts.append(
                    f"{base},volume={vol},adelay={delay_ms}|{delay_ms}[a_cue_{i}]"
                )
            mix_layers.append(f"[a_cue_{i}]")

        # Mix ambience + cues into background bed
        bed_label: str | None = None
        if len(mix_layers) == 1:
            bed_label = mix_layers[0]
        elif len(mix_layers) > 1:
            filter_parts.append(
                f"{''.join(mix_layers)}amix=inputs={len(mix_layers)}:duration=longest:normalize=0[a_bed]"
            )
            bed_label = "[a_bed]"

        # Music: medium volume, optionally ducked under dialogue
        if music_input_idx is not None:
            filter_parts.append(
                f"[{music_input_idx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=0.25[a_music]"
            )
            if bed_label:
                filter_parts.append(
                    f"{bed_label}[a_music]amix=inputs=2:duration=longest:normalize=0[a_bg]"
                )
                bed_label = "[a_bg]"
            else:
                bed_label = "[a_music]"

        # Dialogue: combine dialogue tracks, duck background bed with sidechaincompress
        if dialogue_input_indices:
            for d_i, d_idx in enumerate(dialogue_input_indices):
                filter_parts.append(
                    f"[{d_idx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a_dlg_{d_i}]"
                )
            if len(dialogue_input_indices) == 1:
                dlg_label = "[a_dlg_0]"
            else:
                dlg_in = "".join(f"[a_dlg_{d_i}]" for d_i in range(len(dialogue_input_indices)))
                filter_parts.append(
                    f"{dlg_in}amix=inputs={len(dialogue_input_indices)}:duration=longest:normalize=0[a_dlg]"
                )
                dlg_label = "[a_dlg]"

            if bed_label:
                filter_parts.append(f"{dlg_label}asplit=2[a_dlg_mix][a_dlg_sc]")
                filter_parts.append(
                    f"{bed_label}[a_dlg_sc]sidechaincompress=threshold=0.02:ratio=4:attack=25:release=250[a_bed_ducked]"
                )
                filter_parts.append(
                    "[a_bed_ducked][a_dlg_mix]amix=inputs=2:duration=longest:normalize=0[a_pre]"
                )
                current_mix = "[a_pre]"
            else:
                current_mix = dlg_label
        else:
            current_mix = bed_label  # type: ignore[assignment]

        # EBU R128 loudness normalization + true-peak limiter
        filter_parts.append(
            f"{current_mix}loudnorm=I=-16:TP=-1.5:LRA=11,alimiter=limit=0.95[a_final]"
        )
        current_mix = "[a_final]"

        # Final output mapping
        filter_complex = "; ".join(filter_parts)

        cmd = [
            self.ffmpeg_path, "-y",
        ]
        cmd.extend(inputs)
        cmd.extend([
            "-filter_complex", filter_complex,
            "-map", current_mix,
            "-c:a", "pcm_s16le",
            "-ar", "48000",
            "-ac", "2",
            str(output_path),
        ])

        return self._run(cmd)

    def mix_full_movie(self, scene_mixes: list[SceneMix]) -> dict:
        """Mix all scenes sequentially; returns list of results."""
        results = []
        for sm in scene_mixes:
            results.append(self.mix_scene(sm))
        return results

    def _run(self, cmd: list[str]) -> dict:
        try:
            proc = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                timeout=3600,
            )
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
    "SoundCue",
    "SceneMix",
    "AmbienceMixer",
]
