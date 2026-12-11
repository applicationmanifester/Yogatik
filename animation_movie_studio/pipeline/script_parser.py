"""
animation-movie-studio / pipeline / script_parser.py

Parses a screenplay / script into a shot list suitable for feature-length
animation production. Supports Fountain markup and plain-text scene headers.

Outputs:
  - scenes: list[Scene]  (INT./EXT. location, time of day)
  - shots:  list[Shot]   (individual camera setups with characters, action, dialogue)
  - beats:  list[StoryBeat] (emotional/narrative beats per act)

A 3-hour feature at ~2-3 seconds per shot yields roughly 1,000-1,800 shots.
This module breaks the script down so each shot can be rendered independently
with consistent characters, locations, and audio cues.
"""

from __future__ import annotations

import re
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal


SceneHeading = Literal["INT.", "EXT.", "INT./EXT."]


@dataclass
class CharacterCue:
    """A line of dialogue or action tied to a specific character."""
    character: str
    text: str
    type: Literal["dialogue", "parenthetical", "action"] = "dialogue"
    start_time: float | None = None  # seconds within the shot
    end_time: float | None = None
    voice_direction: str = ""  # parenthetical delivery note (tense, whisper, etc.)


@dataclass
class Shot:
    """A single camera setup / shot within a scene."""
    id: str = field(default_factory=lambda: str(uuid.uuid4())[:8])
    scene_id: str = ""
    shot_number: int = 0
    heading: str = ""          # e.g. "INT. SPACESHIP BRIDGE - DAY"
    location: str = ""         # e.g. "SPACESHIP BRIDGE"
    time_of_day: str = ""      # e.g. "DAY", "NIGHT"
    characters: list[str] = field(default_factory=list)
    action: str = ""           # visual description for the local renderer
    dialogue: list[CharacterCue] = field(default_factory=list)
    duration_seconds: float = 3.0
    camera: str = "static"     # static, pan, zoom, dolly, tracking, handheld
    camera_details: str = ""   # e.g. "slow push-in", "360 orbit"
    mood: str = "neutral"
    lighting: str = "natural"
    ambience: str = ""         # e.g. "engine hum", "crickets", "city traffic"
    sfx: list[str] = field(default_factory=list)  # e.g. ["door creak", "laser blast"]
    lip_sync_character: str | None = None  # which character's mouth is driven by audio
    depends_on: list[str] = field(default_factory=list)  # shot IDs that must finish first


@dataclass
class Scene:
    """A scene contains one or more shots in the same location/time."""
    id: str = field(default_factory=lambda: str(uuid.uuid4())[:8])
    scene_number: int = 0
    heading: str = ""
    location: str = ""
    time_of_day: str = ""
    shots: list[Shot] = field(default_factory=list)
    total_duration_seconds: float = 0.0


@dataclass
class StoryBeat:
    """Narrative beat used to pace music and ambience across the movie."""
    id: str = field(default_factory=lambda: str(uuid.uuid4())[:8])
    act: int = 1
    name: str = ""            # e.g. "Inciting Incident", "Midpoint", "Climax"
    start_time: float = 0.0   # seconds from movie start
    end_time: float = 0.0
    mood: str = "neutral"
    tempo_bpm: int | None = None


@dataclass
class ScriptBreakdown:
    """Complete breakdown of a screenplay into production-ready shots."""
    title: str = ""
    total_shots: int = 0
    total_duration_seconds: float = 0.0
    scenes: list[Scene] = field(default_factory=list)
    shots: list[Shot] = field(default_factory=list)
    beats: list[StoryBeat] = field(default_factory=list)
    characters: list[str] = field(default_factory=list)
    locations: list[str] = field(default_factory=list)


SCENE_HEADER_RE = re.compile(
    r"^(INT\.|EXT\.|INT/EXT\.|INT\./EXT\.)\s+(.+?)\s*[-–—]\s*(DAY|NIGHT|DAWN|DUSK|MORNING|EVENING|CONTINUOUS|LATER|SAME|MOMENTS LATER)\s*$",
    re.IGNORECASE,
)

CHARACTER_CUE_RE = re.compile(r"^([A-Z][A-Z\s\.]{2,})$")  # ALL CAPS character name
PARENTHETICAL_RE = re.compile(r"^\((.+)\)$")
DIALOGUE_RE = re.compile(r"^(.+)$")

# ── Screenplay directives that must NOT be registered as characters ──────────
SCREENPLAY_DIRECTIVES = {
    "FADE OUT", "FADE IN", "FADE TO BLACK", "FADE TO WHITE",
    "CUT TO", "DISSOLVE TO", "WIPE TO", "SMASH CUT",
    "MONTAGE", "SERIES OF SHOTS", "SUPERIMPOSE", "TITLE CARD",
    "CONTINUOUS", "LATER", "SAME", "MOMENTS LATER", "NIGHT", "DAY",
    "DAWN", "DUSK", "MORNING", "EVENING"
}

# Character title prefixes to strip for name normalization
CHARACTER_TITLE_STRIP = [
    "CAPTAIN ", "SCIENTIST ", "COMMANDER ", "DR. ", "DOCTOR ",
    "LT. ", "LIEUTENANT ", "MAJOR ", "COLONEL ", "GENERAL ",
    "ADMIRAL ", "PRIVATE ", "SERGEANT ", "CORPORAL "
]


def _normalize_character_name(name: str) -> str:
    """Strip rank/title prefixes so CAPTAIN JENKOSS and JENKOSS merge."""
    upper = name.upper().strip()
    for title in CHARACTER_TITLE_STRIP:
        if upper.startswith(title):
            return name[len(title):].strip()
    return name



class ScriptParser:
    """
    Parse a screenplay text file into Scenes, Shots, and StoryBeats.

    Expected input format (Fountain-like):
        INT. SPACESHIP BRIDGE - DAY

        CAPTAIN JENKOSS
        (tense)
        Report the status.

        NAVIGATOR
        All systems nominal, Captain.

        The viewscreen flickers to life.
    """

    def __init__(self, default_shot_duration: float = 3.0):
        self.default_shot_duration = default_shot_duration

    def parse_file(self, path: str | Path) -> ScriptBreakdown:
        text = Path(path).read_text(encoding="utf-8")
        return self.parse_text(text)

    def parse_text(self, text: str) -> ScriptBreakdown:
        lines = text.splitlines()
        # If the input has no Fountain INT./EXT. headers, fall back to generalist
        # prose/narrative parsing so stories, documentaries, explainers, and
        # recaps parse cleanly into timed scenes and shots.
        if not any(SCENE_HEADER_RE.match(ln.strip()) for ln in lines if ln.strip()):
            return self.parse_narrative(text)

        breakdown = ScriptBreakdown()
        current_scene: Scene | None = None
        current_shot: Shot | None = None
        shot_counter = 0
        scene_counter = 0

        i = 0
        while i < len(lines):
            raw = lines[i]
            stripped = raw.strip()

            # Skip blank lines unless we're inside dialogue/action block
            if not stripped:
                i += 1
                continue

            # ── Scene header ──
            m = SCENE_HEADER_RE.match(stripped)
            if m:
                scene_counter += 1
                heading_type = m.group(1).upper().replace("/", "/")
                location = m.group(2).strip()
                time_of_day = m.group(3).upper()

                current_scene = Scene(
                    scene_number=scene_counter,
                    heading=f"{heading_type} {location} - {time_of_day}",
                    location=location,
                    time_of_day=time_of_day,
                )
                breakdown.scenes.append(current_scene)
                breakdown.locations.append(location)

                current_shot = None  # new scene => new first shot below
                i += 1
                continue

            # ── Character name (ALL CAPS on its own line) ──
            cm = CHARACTER_CUE_RE.match(stripped)
            if cm and current_scene is not None:
                char_name = cm.group(1).strip()
                directive_check = char_name.rstrip('.:;').strip()
                if directive_check in SCREENPLAY_DIRECTIVES:
                    i += 1
                    continue  # skip screenplay directives
                breakdown.characters.append(_normalize_character_name(char_name))

                # Look ahead for parenthetical + dialogue
                i += 1
                parenthetical = ""
                dialogue_lines = []

                while i < len(lines):
                    nxt = lines[i].strip()
                    if not nxt:
                        i += 1
                        continue
                    pm = PARENTHETICAL_RE.match(nxt)
                    if pm:
                        parenthetical = pm.group(1).strip()
                        i += 1
                        continue
                    # Stop if we hit another character name or scene header
                    if CHARACTER_CUE_RE.match(nxt) or SCENE_HEADER_RE.match(nxt):
                        break
                    dialogue_lines.append(nxt)
                    i += 1

                # Strip leading parenthetical from TTS text; keep it as voice direction
                clean_dialogue = " ".join(dialogue_lines).strip()
                cue = CharacterCue(
                    character=_normalize_character_name(char_name),
                    text=clean_dialogue,
                    voice_direction=parenthetical,
                    type="dialogue",
                )

                # Create a new shot for this dialogue beat if none active,
                # or append to current shot if same characters/scene.
                if current_shot is None or char_name not in current_shot.characters:
                    shot_counter += 1
                    current_shot = Shot(
                        scene_id=current_scene.id,
                        shot_number=shot_counter,
                        heading=current_scene.heading,
                        location=current_scene.location,
                        time_of_day=current_scene.time_of_day,
                        characters=[char_name],
                        action="",
                        dialogue=[cue],
                        duration_seconds=self._estimate_duration(clean_dialogue),
                        lip_sync_character=char_name,
                    )
                    current_scene.shots.append(current_shot)
                    breakdown.shots.append(current_shot)
                else:
                    current_shot.dialogue.append(cue)
                    current_shot.characters.append(char_name)
                    current_shot.duration_seconds += self._estimate_duration(clean_dialogue)

                continue

            # ── Action / description line ──
            if current_scene is not None:
                if current_shot is None:
                    shot_counter += 1
                    current_shot = Shot(
                        scene_id=current_scene.id,
                        shot_number=shot_counter,
                        heading=current_scene.heading,
                        location=current_scene.location,
                        time_of_day=current_scene.time_of_day,
                        characters=[],
                        action="",
                        dialogue=[],
                        duration_seconds=self.default_shot_duration,
                    )
                    current_scene.shots.append(current_shot)
                    breakdown.shots.append(current_shot)

                # Append action text
                if current_shot.action:
                    current_shot.action += " " + stripped
                else:
                    current_shot.action = stripped

                # Detect camera movement keywords in action text
                lowered = stripped.lower()
                for cam in ["pan", "zoom", "dolly", "tracking", "handheld", "orbit", "tilt"]:
                    if cam in lowered:
                        current_shot.camera = cam

                i += 1
                continue

            i += 1

        # ── Finalize ──
        breakdown.title = Path(getattr(self, "_last_path", "untitled")).stem if hasattr(self, "_last_path") else "untitled"
        breakdown.total_shots = len(breakdown.shots)
        breakdown.total_duration_seconds = sum(s.duration_seconds for s in breakdown.shots)
        for s in breakdown.scenes:
            s.total_duration_seconds = sum(sh.duration_seconds for sh in s.shots)

        # Auto-generate story beats based on shot distribution (3-act structure)
        breakdown.beats = self._generate_beats(breakdown)

        return breakdown

    def parse_narrative(
        self,
        text: str,
        default_location: str = "story scene",
        default_time: str = "DAY",
        narrator_name: str = "NARRATOR",
    ) -> ScriptBreakdown:
        """
        Parse plain prose, essays, documentaries, explainers, or story recaps
        into timed Scenes and Shots with NARRATOR cues.
        """
        breakdown = ScriptBreakdown()
        paragraphs = [p.strip() for p in re.split(r"\n\s*\n+", text.strip()) if p.strip()]
        if not paragraphs:
            return breakdown

        shot_counter = 0
        cameras = ["in", "pan", "dolly", "out", "static"]
        breakdown.characters.append(narrator_name)
        breakdown.locations.append(default_location)

        for scene_idx, para in enumerate(paragraphs, start=1):
            scene = Scene(
                scene_number=scene_idx,
                heading=f"EXT. {default_location.upper()} {scene_idx} - {default_time}",
                location=default_location,
                time_of_day=default_time,
            )
            sentences = [
                s.strip()
                for s in re.split(r"(?<=[.!?])\s+", " ".join(para.splitlines()))
                if s.strip()
            ]
            if not sentences:
                continue

            for sent in sentences:
                shot_counter += 1
                dur = self._estimate_duration(sent)
                cam = cameras[(shot_counter - 1) % len(cameras)]
                lowered = sent.lower()
                for explicit_cam in ("pan", "zoom", "dolly", "tracking", "handheld", "tilt", "static"):
                    if explicit_cam in lowered:
                        cam = explicit_cam
                        break
                cue = CharacterCue(
                    character=narrator_name,
                    text=sent,
                    type="dialogue",
                    start_time=0.1,
                )
                shot = Shot(
                    scene_id=scene.id,
                    shot_number=shot_counter,
                    heading=scene.heading,
                    location=scene.location,
                    time_of_day=scene.time_of_day,
                    characters=[narrator_name],
                    action=sent,
                    dialogue=[cue],
                    duration_seconds=dur,
                    camera=cam,
                )
                scene.shots.append(shot)
                breakdown.shots.append(shot)

            scene.total_duration_seconds = sum(sh.duration_seconds for sh in scene.shots)
            breakdown.scenes.append(scene)

        breakdown.title = Path(getattr(self, "_last_path", "untitled")).stem if hasattr(self, "_last_path") else "untitled"
        breakdown.total_shots = len(breakdown.shots)
        breakdown.total_duration_seconds = sum(s.duration_seconds for s in breakdown.shots)
        breakdown.beats = self._generate_beats(breakdown)
        return breakdown

    def _estimate_duration(self, text: str) -> float:
        """Estimate shot duration from dialogue word count (~150 wpm speaking pace)."""
        words = len(text.split())
        spoken_seconds = words / 150.0 * 60.0
        return max(2.0, min(spoken_seconds + 1.0, 10.0))  # clamp between 2-10s per shot

    def _generate_beats(self, breakdown: ScriptBreakdown) -> list[StoryBeat]:
        """Distribute 3-act story beats across total runtime."""
        total = breakdown.total_duration_seconds or 9000.0
        beats = [
            StoryBeat(act=1, name="Opening Image", start_time=0.0, end_time=total * 0.02, mood="establishing", tempo_bpm=70),
            StoryBeat(act=1, name="Inciting Incident", start_time=total * 0.10, end_time=total * 0.12, mood="tense", tempo_bpm=90),
            StoryBeat(act=1, name="Plot Point One", start_time=total * 0.25, end_time=total * 0.27, mood="dramatic", tempo_bpm=100),
            StoryBeat(act=2, name="Midpoint", start_time=total * 0.50, end_time=total * 0.52, mood="intense", tempo_bpm=110),
            StoryBeat(act=2, name="Plot Point Two", start_time=total * 0.75, end_time=total * 0.77, mood="dark", tempo_bpm=95),
            StoryBeat(act=3, name="Climax", start_time=total * 0.85, end_time=total * 0.95, mood="epic", tempo_bpm=130),
            StoryBeat(act=3, name="Resolution", start_time=total * 0.95, end_time=total * 1.0, mood="peaceful", tempo_bpm=60),
        ]
        return beats

    def to_dict(self, breakdown: ScriptBreakdown) -> dict:
        return {
            "title": breakdown.title,
            "total_shots": breakdown.total_shots,
            "total_duration_seconds": breakdown.total_duration_seconds,
            "characters": sorted(set(breakdown.characters)),
            "locations": sorted(set(breakdown.locations)),
            "scenes": [
                {
                    "id": s.id,
                    "scene_number": s.scene_number,
                    "heading": s.heading,
                    "location": s.location,
                    "time_of_day": s.time_of_day,
                    "total_duration_seconds": s.total_duration_seconds,
                    "shots": [
                        {
                            "id": sh.id,
                            "shot_number": sh.shot_number,
                            "heading": sh.heading,
                            "location": sh.location,
                            "time_of_day": sh.time_of_day,
                            "characters": sh.characters,
                            "action": sh.action,
                            "dialogue": [
                                {
                                    "character": d.character,
                                    "text": d.text,
                                    "type": d.type,
                                    "start_time": d.start_time,
                                    "end_time": d.end_time,
                                } for d in sh.dialogue
                            ],
                            "duration_seconds": sh.duration_seconds,
                            "camera": sh.camera,
                            "camera_details": sh.camera_details,
                            "mood": sh.mood,
                            "lighting": sh.lighting,
                            "ambience": sh.ambience,
                            "sfx": sh.sfx,
                            "lip_sync_character": sh.lip_sync_character,
                            "depends_on": sh.depends_on,
                        } for sh in s.shots
                    ],
                } for s in breakdown.scenes
            ],
            "beats": [
                {
                    "id": b.id,
                    "act": b.act,
                    "name": b.name,
                    "start_time": b.start_time,
                    "end_time": b.end_time,
                    "mood": b.mood,
                    "tempo_bpm": b.tempo_bpm,
                } for b in breakdown.beats
            ],
        }


__all__ = ["ScriptParser", "ScriptBreakdown", "Scene", "Shot", "StoryBeat", "CharacterCue"]
