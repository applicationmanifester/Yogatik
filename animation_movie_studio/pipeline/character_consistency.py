"""
animation-movie-studio / pipeline / character_consistency.py

Character consistency engine for feature-length animated films.

Ensures that a character looks the same across thousands of shots by:
  - Registering per-character LoRA weights + IP-Adapter reference images
  - Generating ComfyUI workflow nodes that inject character conditioning
  - Managing character turnarounds (front/side/back/3-quarter views)
  - Tracking voice clone IDs per character for consistent TTS

Designed to work with ComfyUI custom nodes:
  - ComfyUI-LoRA (for character style locking)
  - IP-Adapter (for face/character reference)
  - ControlNet (for pose/skeleton rigging in choreography)
"""

from __future__ import annotations

import json
import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal


@dataclass
class CharacterDesign:
    """Complete visual + audio design for a reusable animated character."""
    id: str
    name: str
    description: str  # text prompt describing appearance (used in ComfyUI)

    # Visual conditioning (ComfyUI)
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

    def to_comfyui_nodes(self) -> list[dict]:
        """
        Generate ComfyUI workflow node snippets that condition on this character.

        Returns a list of node dicts that can be merged into a shot's prompt graph.
        """
        nodes: list[dict] = []
        node_id = 1000 + hash(self.id) % 9000  # stable-ish offset to avoid collisions

        # ── LoRA loader ──
        if self.lora_path:
            nodes.append({
                "id": node_id,
                "type": "LoRA Loader",
                "inputs": {
                    "lora_name": self.lora_path,
                    "strength_model": self.lora_weight,
                    "strength_clip": self.lora_weight,
                },
            })
            lora_node_id = node_id
            node_id += 1
        else:
            lora_node_id = None

        # ── IP-Adapter (face/character reference) ──
        if self.ip_adapter_image:
            nodes.append({
                "id": node_id,
                "type": "IPAdapter Apply",
                "inputs": {
                    "image": self.ip_adapter_image,
                    "weight": self.ip_adapter_weight,
                    "model": "ip-adapter-plus_sd15.safetensors",  # configurable
                },
            })
            ipa_node_id = node_id
            node_id += 1
        else:
            ipa_node_id = None

        # ── ControlNet (pose rigging) ──
        if self.controlnet_model:
            nodes.append({
                "id": node_id,
                "type": "ControlNet Apply",
                "inputs": {
                    "control_net_name": self.controlnet_model,
                    "weight": self.controlnet_weight,
                },
            })
            cn_node_id = node_id
            node_id += 1
        else:
            cn_node_id = None

        return nodes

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

    def apply_to_shot_prompt(
        self,
        prompt: dict,
        character_ids: list[str],
        shot_action: str,
    ) -> dict:
        """
        Inject character conditioning into a ComfyUI prompt dictionary.

        Appends LoRA/IP-Adapter/ControlNet nodes and prepends character
        descriptions to the positive prompt.
        """
        prompt = dict(prompt)  # shallow copy

        # Build positive prompt with all character descriptions
        prefixes = []
        for cid in character_ids:
            ch = self.get(cid)
            if ch:
                prefixes.append(ch.to_prompt_prefix())

        # Find KSampler / CLIPTextEncode nodes and prepend prefixes
        positive_prefix = ", ".join(prefixes)
        if positive_prefix:
            for node in prompt.values():
                if isinstance(node, dict) and node.get("class_type") == "CLIPTextEncode":
                    inputs = node.setdefault("inputs", {})
                    if "text" in inputs:
                        inputs["text"] = positive_prefix + ", " + inputs["text"]

        # Append conditioning nodes
        max_node_id = max(
            (int(nid) for nid in prompt.keys() if str(nid).isdigit()),
            default=0,
        )
        next_id = max_node_id + 1

        for cid in character_ids:
            ch = self.get(cid)
            if not ch:
                continue
            for node in ch.to_comfyui_nodes():
                node["id"] = next_id
                prompt[str(next_id)] = node
                next_id += 1

        return prompt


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
