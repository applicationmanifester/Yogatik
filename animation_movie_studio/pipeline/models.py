"""
animation-movie-studio / pipeline / models.py

Data models for characters, shots, scenes, acts, and audio cues.
Everything is JSON-serializable so storyboards can be saved / reloaded.
"""

from __future__ import annotations

from dataclasses import dataclass, field, asdict
from typing import Literal
import json
from pathlib import Path


# ── Audio ──────────────────────────────────────────────────────────────────

@dataclass
class VoiceProfile:
    """A character's voice — used by the TTS daemon."""
    voice_id: str
    speed: float = 1.0
    pitch: float = 1.0
    clone_sample_path: str | None = None      # optional voice-clone reference WAV


@dataclass
class AudioCue:
    """One layered audio event placed on the timeline."""
    kind: Literal["dialogue", "music", "ambience", "sfx"]
    file_path: str
    start_seconds: float
    duration_seconds: float | None = None      # None = use actual file length
    volume_db: float = 0.0                     # relative gain in dB
    loop: bool = False                         # for ambience / music beds
    fade_in_seconds: float = 0.0
    fade_out_seconds: float = 0.0


# ── Character ──────────────────────────────────────────────────────────────

@dataclass
class CharacterDesign:
    """
    Full character bible entry.
    - visual_prompt: base prompt injected into every shot featuring this character
    - negative_prompt: things to avoid for this character's look
    - lora: optional local adapter identifier for consistent appearance
    - ip_adapter_ref: optional local reference image path for character consistency
    """
    name: str
    role: Literal["protagonist", "antagonist", "supporting", "extra", "narrator"] = "supporting"
    visual_prompt: str = ""
    negative_prompt: str = ""
    voice: VoiceProfile | None = None
    lora: str | None = None
    ip_adapter_ref: str | None = None
    # Consistent costume / era / art-style notes carried into prompts
    style_notes: str = ""

    def to_dict(self) -> dict:
        d = asdict(self)
        if self.voice is not None:
            d["voice"] = asdict(self.voice)
        return d

    @classmethod
    def from_dict(cls, d: dict) -> "CharacterDesign":
        voice = d.get("voice")
        if voice is not None:
            d["voice"] = VoiceProfile(**voice)
        return cls(**d)


# ── Shot / Scene / Act ─────────────────────────────────────────────────────

@dataclass
class Shot:
    """
    One atomic shot in the storyboard.
    Each shot becomes one AI-generated clip, then is stitched into the movie.
    """
    id: str
    scene_id: str
    act_id: str | None
    sequence_index: int            # order within the scene
    description: str               # what happens (for prompting & continuity)
    camera: Literal["static", "pan", "tilt", "dolly", "zoom", "handheld", "crane"] = "static"
    characters_present: list[str] = field(default_factory=list)
    location: str = ""
    time_of_day: Literal["dawn", "morning", "noon", "afternoon", "dusk", "night"] = "day"
    mood: str = ""
    duration_seconds: float = 5.0  # target length of this shot in the final cut
    fps_override: int | None = None

    # Generation hints passed to the local shot renderer
    prompt_addition: str = ""
    negative_addition: str = ""
    lora_override: str | None = None

    # Optional cinematic directing hints (used by Wan engine prompt enrichment)
    shot_type: str = ""          # e.g. "wide establishing shot", "close-up", "over-the-shoulder"
    lighting: str = ""           # e.g. "golden hour", "moonlit", "studio", "soft window light"
    motion_style: str = ""       # e.g. "slow motion", "dynamic action", "gentle sway", "handheld"

    # Audio cues tied to this shot (dialogue lines per character present)
    dialogue_cues: list[AudioCue] = field(default_factory=list)

    # Output paths (filled after generation)
    video_path: str | None = None
    audio_path: str | None = None

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "scene_id": self.scene_id,
            "act_id": self.act_id,
            "sequence_index": self.sequence_index,
            "description": self.description,
            "camera": self.camera,
            "characters_present": self.characters_present,
            "location": self.location,
            "time_of_day": self.time_of_day,
            "mood": self.mood,
            "duration_seconds": self.duration_seconds,
            "fps_override": self.fps_override,
            "prompt_addition": self.prompt_addition,
            "negative_addition": self.negative_addition,
            "lora_override": self.lora_override,
            "shot_type": self.shot_type,
            "lighting": self.lighting,
            "motion_style": self.motion_style,
            "dialogue_cues": [asdict(c) for c in self.dialogue_cues],
            "video_path": self.video_path,
            "audio_path": self.audio_path,
        }

    @classmethod
    def from_dict(cls, d: dict) -> "Shot":
        d["dialogue_cues"] = [AudioCue(**c) for c in d.get("dialogue_cues", [])]
        return cls(**d)


@dataclass
class Scene:
    """A scene groups shots that share location + time."""
    id: str
    act_id: str | None
    sequence_index: int
    title: str
    location: str
    time_of_day: Literal["dawn", "morning", "noon", "afternoon", "dusk", "night"] = "day"
    shots: list[Shot] = field(default_factory=list)

    def add_shot(self, shot: Shot) -> None:
        shot.scene_id = self.id
        shot.act_id = self.act_id
        shot.sequence_index = len(self.shots)
        self.shots.append(shot)

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "act_id": self.act_id,
            "sequence_index": self.sequence_index,
            "title": self.title,
            "location": self.location,
            "time_of_day": self.time_of_day,
            "shots": [s.to_dict() for s in self.shots],
        }

    @classmethod
    def from_dict(cls, d: dict) -> "Scene":
        scene = cls(
            id=d["id"], act_id=d.get("act_id"), sequence_index=d.get("sequence_index", 0),
            title=d["title"], location=d["location"], time_of_day=d.get("time_of_day", "day"),
        )
        scene.shots = [Shot.from_dict(s) for s in d.get("shots", [])]
        return scene


@dataclass
class Act:
    """One act of the feature (e.g., Setup / Confrontation / Resolution)."""
    id: str
    sequence_index: int
    title: str
    scenes: list[Scene] = field(default_factory=list)

    def add_scene(self, scene: Scene) -> None:
        scene.act_id = self.id
        scene.sequence_index = len(self.scenes)
        self.scenes.append(scene)

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "sequence_index": self.sequence_index,
            "title": self.title,
            "scenes": [s.to_dict() for s in self.scenes],
        }

    @classmethod
    def from_dict(cls, d: dict) -> "Act":
        act = cls(id=d["id"], sequence_index=d.get("sequence_index", 0), title=d["title"])
        act.scenes = [Scene.from_dict(s) for s in d.get("scenes", [])]
        return act


# ── Storyboard container ───────────────────────────────────────────────────

@dataclass
class Storyboard:
    """The complete script + shot breakdown for one movie."""
    movie_name: str
    acts: list[Act] = field(default_factory=list)
    characters: dict[str, CharacterDesign] = field(default_factory=dict)

    def all_shots(self) -> list[Shot]:
        """Return every shot in narrative order."""
        out: list[Shot] = []
        for act in sorted(self.acts, key=lambda a: a.sequence_index):
            for scene in sorted(act.scenes, key=lambda s: s.sequence_index):
                out.extend(scene.shots)
        return out

    def total_duration(self) -> float:
        return sum(s.duration_seconds for s in self.all_shots())

    def save(self, path: str | Path) -> None:
        payload = {
            "movie_name": self.movie_name,
            "acts": [a.to_dict() for a in sorted(self.acts, key=lambda a: a.sequence_index)],
            "characters": {k: v.to_dict() for k, v in self.characters.items()},
        }
        p = Path(path)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    @classmethod
    def load(cls, path: str | Path) -> "Storyboard":
        p = Path(path)
        data = json.loads(p.read_text(encoding="utf-8"))
        sb = cls(movie_name=data["movie_name"])
        sb.acts = [Act.from_dict(a) for a in data.get("acts", [])]
        sb.characters = {
            k: CharacterDesign.from_dict(v) for k, v in data.get("characters", {}).items()
        }
        return sb


__all__ = [
    "VoiceProfile", "AudioCue",
    "CharacterDesign",
    "Shot", "Scene", "Act", "Storyboard",
]
