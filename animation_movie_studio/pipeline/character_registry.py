"""
animation-movie-studio / pipeline / character_registry.py

Character registry — builds and persists CharacterDesign entries.
Pre-loads a starter cast so the pipeline has characters to animate immediately.
"""

from __future__ import annotations

from pathlib import Path
from typing import Optional

from .models import CharacterDesign, VoiceProfile


def default_voice(voice_id: str, speed: float = 1.05, pitch: float = 1.0) -> VoiceProfile:
    return VoiceProfile(voice_id=voice_id, speed=speed, pitch=pitch)


def build_starter_cast() -> dict[str, CharacterDesign]:
    """
    A default cast of four characters with distinct visual + voice identities.
    These are starting points — override per-project.
    """
    cast = {
        "kai": CharacterDesign(
            name="Kai",
            role="protagonist",
            visual_prompt=(
                "young male hero, anime style, spiky teal hair, determined eyes, "
                "wearing a weathered leather jacket with silver zippers, cinematic lighting"
            ),
            negative_prompt=(
                "old man, beard, glasses, suit, bright colors, cartoon network style, "
                "low quality, blurry, deformed hands"
            ),
            voice=default_voice("kai-youthful", speed=1.05, pitch=1.0),
            lora="anime_youth_hero.safetensors",
            style_notes="90s shonen protagonist aesthetic; teal accents throughout",
        ),
        "lyra": CharacterDesign(
            name="Lyra",
            role="supporting",
            visual_prompt=(
                "young female mage, anime style, silver braided hair, glowing violet eyes, "
                "flowing indigo robe with gold embroidery, staff in hand"
            ),
            negative_prompt=(
                "male, short hair, armor, modern clothes, low quality, blurry, "
                "deformed fingers"
            ),
            voice=default_voice("lyra-mystic", speed=0.95, pitch=1.1),
            lora="anime_mage_female.safetensors",
            style_notes="fantasy mage; violet and indigo palette",
        ),
        "vex": CharacterDesign(
            name="Vex",
            role="antagonist",
            visual_prompt=(
                "tall male villain, anime style, sharp jawline, crimson eyes slicked-back "
                "charcoal hair, long black coat with red lining, menacing smirk"
            ),
            negative_prompt=(
                "young boy, smile, bright colors, pastel, hero outfit, low quality"
            ),
            voice=default_voice("vex-deep", speed=0.9, pitch=0.85),
            lora="anime_villain_male.safetensors",
            style_notes="dark villain; crimson and charcoal palette",
        ),
        "narrator": CharacterDesign(
            name="Narrator",
            role="narrator",
            visual_prompt="",
            negative_prompt="",
            voice=default_voice("narrator-calm", speed=1.0, pitch=1.0),
            style_notes="voice-only; no on-screen character",
        ),
    }
    return cast


def save_registry(characters: dict[str, CharacterDesign], path: str | Path) -> None:
    import json
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    payload = {k: v.to_dict() for k, v in characters.items()}
    p.write_text(json.dumps(payload, indent=2), encoding="utf-8")


def load_registry(path: str | Path) -> dict[str, CharacterDesign]:
    import json
    p = Path(path)
    if not p.exists():
        return {}
    data = json.loads(p.read_text(encoding="utf-8"))
    return {k: CharacterDesign.from_dict(v) for k, v in data.items()}


def ensure_starter_cast(reg_dir: Path | str) -> dict[str, CharacterDesign]:
    """Load existing registry or create starter cast if none exists."""
    reg_path = Path(reg_dir) / "characters.json" if Path(reg_dir).is_dir() else Path(reg_dir)
    existing = load_registry(reg_path)
    if existing:
        return existing
    cast_map = build_starter_cast()
    save_registry(cast_map, reg_path)
    return cast_map


__all__ = [
    "default_voice", "build_starter_cast",
    "save_registry", "load_registry", "ensure_starter_cast",
]