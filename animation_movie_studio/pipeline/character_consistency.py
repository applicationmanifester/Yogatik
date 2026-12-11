"""
animation-movie-studio / pipeline / character_consistency.py

Persistent character designs and prompt descriptions for local generation.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path


@dataclass
class CharacterDesign:
    """Complete visual + audio design for a reusable animated character."""
    id: str
    name: str
    description: str  # text prompt describing appearance

    # Optional local model assets; unsupported assets remain metadata only.
    lora_path: str | None = None        # path to .safetensors LoRA
    lora_weight: float = 0.8            # LoRA strength (0-1)
    ip_adapter_image: str | None = None # reference image for IP-Adapter face lock
    ip_adapter_weight: float = 0.7      # IP-Adapter strength
    controlnet_model: str | None = None # ControlNet model for pose rigging
    controlnet_weight: float = 0.6

    # Turnaround reference images (for consistency across angles)
    turnaround_images: dict[str, str] = field(default_factory=dict)
    # e.g. {"front": "refs/char_a_front.png", "side": "refs/char_a_side.png"}

    # Audio
    voice_id: str | None = None         # TTS voice clone ID
    voice_settings: dict = field(default_factory=dict)

    # Animation style
    style_tag: str = "3d animation"     # e.g. "3d animation", "2d anime", "stop motion"
    aspect_ratio: str = "16:9"

    def to_prompt_prefix(self) -> str:
        """Build the text prompt prefix that describes this character."""
        parts = [f"({self.description})"]
        parts.append(f"character: {self.name}")
        parts.append(f"style: {self.style_tag}")
        return ", ".join(parts)


class CharacterRegistry:
    """
    Persistent registry of all characters in a feature film.

    Saves to characters.json so designs persist across render sessions.
    """

    def __init__(self, registry_path: str | Path):
        self.path = Path(registry_path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._characters: dict[str, CharacterDesign] = {}
        self._load()

    def _load(self) -> None:
        if self.path.exists():
            try:
                data = json.loads(self.path.read_text(encoding="utf-8"))
                self._characters = {
                    k: CharacterDesign(**v) for k, v in data.items()
                }
            except Exception:
                self._characters = {}

    def _save(self) -> None:
        payload = {k: asdict_shallow(v) for k, v in self._characters.items()}
        self.path.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    def add(self, character: CharacterDesign) -> None:
        self._characters[character.id] = character
        self._save()

    def get(self, character_id: str) -> CharacterDesign | None:
        return self._characters.get(character_id)

    def get_by_name(self, name: str) -> CharacterDesign | None:
        for c in self._characters.values():
            if c.name.lower() == name.lower():
                return c
        return None

    def list(self) -> list[CharacterDesign]:
        return list(self._characters.values())

    def remove(self, character_id: str) -> bool:
        if character_id in self._characters:
            del self._characters[character_id]
            self._save()
            return True
        return False


def asdict_shallow(obj) -> dict:
    """Shallow dataclass -> dict (handles nested dicts but not deep dataclasses)."""
    import dataclasses

    result = {}
    for f in dataclasses.fields(obj):
        val = getattr(obj, f.name)
        if isinstance(val, dict):
            result[f.name] = dict(val)
        else:
            result[f.name] = val
    return result


__all__ = [
    "CharacterDesign",
    "CharacterRegistry",
    "asdict_shallow",
]
