"""Shot generator — ComfyUI-free native generation backend.

Replaces the previous ComfyUI HTTP client (`ComfyClient`) with a pure Python
in-process generator (`NativeGenerator`) backed by ``diffusers`` and
``torch``/``torch-directml``.  No external ComfyUI server, WebSocket, or HTTP
polling is required.  FFmpeg is still used for frame muxing and post-processing
scaling/cropping.
"""

from __future__ import annotations

import hashlib
import json
import subprocess
from pathlib import Path
from typing import Any

from .config import MovieConfig
from .ffmpeg_tools import FFmpegTools
from .models import CharacterDesign, Shot
from .native_generator import NativeGenerator, GenerationConfig

__all__ = ["ShotGenerator"]


class ShotGenerator:
    """Generates shot images/video without any ComfyUI dependency.

    Responsibilities:
      * Mode selection (still vs video vs procedural vs source clip)
      * Prompt composition from shot + character designs
      * LoRA / ControlNet binding via ``NativeGenerator``
      * Native image / video generation via ``diffusers`` pipelines
      * FFmpeg post-processing (scale, crop, FPS normalisation) to target specs
    """

    def __init__(self, config: MovieConfig):
        self.config = config
        self.ffmpeg = FFmpegTools()

        # ── Native generator (replaces ComfyClient) ──────────────────
        target = config.target
        shots = config.shots
        self.native = NativeGenerator(
            GenerationConfig(
                device="cuda",
                image_model="sdxl",
                video_model="svd",
                width=target.width if target else 512,
                height=target.height if target else 512,
                num_inference_steps=20,
                guidance_scale=7.5,
                seed=getattr(shots, "base_seed", -1) if shots else -1,
                num_frames=getattr(shots, "ai_frames_per_pass", 25) if shots else 25,
                fps=getattr(shots, "ai_fps_per_pass", 6) if shots else 6,
                output_dir=str(config.paths.shots_dir) if config.paths else "outputs/shots",
            )
        )

        # Capability cache (populated lazily by detect_capabilities)
        self._caps: dict[str, Any] | None = None

    # ── capability / model discovery ──────────────────────────────

    def detect_capabilities(self) -> dict[str, Any]:
        """Scan local model files instead of querying a ComfyUI API."""
        if self._caps is not None:
            return self._caps

        torch, diffusers = self.native._lazy_imports()

        caps: dict[str, Any] = {
            "image_models": [],
            "video_models": [],
            "loras": [],
            "controlnets": [],
            "device": self.native._device_str,
            "fps_capable": True,
            "torch_available": torch is not None,
            "diffusers_available": diffusers is not None,
        }

        # Scan checkpoints dir for .safetensors / .ckpt
        ckpt_dirs = [
            Path("models/checkpoints"),
            Path("checkpoints"),
            Path("models"),
            Path("Stable-diffusion"),
        ]
        seen: set[str] = set()
        for d in ckpt_dirs:
            if not d.exists():
                continue
            for pattern in ("*.safetensors", "*.ckpt"):
                for f in d.rglob(pattern):
                    if f.name not in seen:
                        caps["image_models"].append(f.name)
                        seen.add(f.name)

        if not caps["image_models"]:
            caps["image_models"] = [
                "stable-diffusion-v1-5",
                "stabilityai/sd-xl-base-1.0",
                "black-forest-labs/FLUX.1-dev",
            ]
        if not caps["video_models"]:
            caps["video_models"] = [
                "stabilityai/stable-video-diffusion-img-vid-xt",
                "stabilityai/stable-video-diffusion-img-vid",
            ]

        # Scan LoRA dir
        lora_dirs = [Path("models/loras"), Path("loras"), Path("models/Lora")]
        for d in lora_dirs:
            if not d.exists():
                continue
            for f in d.rglob("*.safetensors"):
                caps["loras"].append(
                    {"name": f.stem, "path": str(f), "scale": 0.8}
                )

        # Scan ControlNet dir
        cn_dirs = [Path("models/controlnet"), Path("controlnet")]
        for d in cn_dirs:
            if not d.exists():
                continue
            for f in d.rglob("*"):
                if f.is_file():
                    caps["controlnets"].append(str(f))

        self._caps = caps
        return caps

    # ── mode selection ────────────────────────────────────────────

    def _choose_mode(self, shot: Shot) -> str:
        """Decide which generation path to use for a shot."""
        shots_defaults = self.config.shots
        explicit_mode = getattr(shots_defaults, "generation_mode", None) or "auto"
        if explicit_mode != "auto":
            return explicit_mode

        caps = self.detect_capabilities()
        has_video = bool(caps["video_models"])

        dur = float(shot.duration_seconds or 3.0)
        if dur <= 2.0 and not has_video:
            return "still"

        if has_video:
            return "video_diffusion"

        return "still"

    # ── prompt composition ────────────────────────────────────────

    def _compose_prompts(
        self,
        shot: Shot,
        characters: dict[str, CharacterDesign],
    ) -> tuple[str, str, list[tuple[str, str, float]]]:
        """Build positive / negative prompts and collect LoRA bindings."""
        parts: list[str] = []
        if shot.description:
            parts.append(shot.description.strip())
        if shot.prompt_addition:
            parts.append(shot.prompt_addition.strip())

        loras: list[tuple[str, str, float]] = []

        for char_key in shot.characters_present or []:
            char = characters.get(char_key)
            if not char:
                continue
            desc_parts = [char.visual_prompt]
            if char.style_notes:
                desc_parts.append(char.style_notes)
            parts.append(f"({', '.join(p for p in desc_parts if p)})")
            if char.lora:
                lora_path = self._resolve_lora(char.lora)
                if lora_path:
                    loras.append((char.name, str(lora_path), 0.8))

        base_prompt = ", ".join(p for p in parts if p)
        negative = shot.negative_addition or (
            "blurry, low quality, distorted, deformed, extra limbs, worst quality"
        )
        return base_prompt, negative, loras

    def _resolve_lora(self, lora_name: str) -> Path | None:
        """Find a LoRA file by name in known directories."""
        dirs = [Path("models/loras"), Path("loras"), Path("models/Lora")]
        for d in dirs:
            if not d.exists():
                continue
            for pattern in (f"{lora_name}.safetensors", f"{lora_name}*.safetensors"):
                matches = list(d.rglob(pattern))
                if matches:
                    return matches[0]
        return None

    def _deterministic_seed(self, shot: Shot) -> int:
        """Derive a stable seed from shot id for reproducibility."""
        digest = hashlib.sha256(shot.id.encode("utf-8")).hexdigest()
        return int(digest[:8], 16) % (2**31)

    # ── reference image resolution ────────────────────────────────

    def _resolve_reference_image(
        self, shot: Shot, characters: dict[str, CharacterDesign]
    ) -> str | Path | None:
        """Return an existing reference image path from character ip_adapter_ref."""
        for char_key in shot.characters_present or []:
            char = characters.get(char_key)
            if char and char.ip_adapter_ref:
                p = Path(char.ip_adapter_ref)
                if p.exists():
                    return p
        return None

    # ── FFmpeg probe / post-process ───────────────────────────────

    def _probe(self, path: Path) -> dict[str, Any] | None:
        """Probe a media file with ffprobe for dimensions / FPS."""
        try:
            result = subprocess.run(
                [
                    "ffprobe",
                    "-v",
                    "error",
                    "-select_streams",
                    "v:0",
                    "-show_entries",
                    "stream=width,height,r_frame_rate",
                    "-of",
                    "json",
                    str(path),
                ],
                capture_output=True,
                text=True,
                check=True,
            )
            data = json.loads(result.stdout)
            stream = data.get("streams", [{}])[0]
            fps_str = stream.get("r_frame_rate", "0/1")
            num, den = fps_str.split("/")
            fps = float(num) / float(den) if float(den) != 0 else 0.0
            return {
                "width": int(stream.get("width", 0)),
                "height": int(stream.get("height", 0)),
                "fps": fps,
            }
        except Exception:
            return None

    # ══════════════════════════════════════════════════════════════
    # Main entry point
    # ══════════════════════════════════════════════════════════════

    def generate(
        self,
        shot: Shot,
        characters: dict[str, CharacterDesign],
    ) -> dict[str, Any]:
        """Generate one shot completely natively (no ComfyUI).

        Returns a result dict with keys:
          * ``ok`` — bool
          * ``output`` — final MP4 path (or PNG for still)
          * ``mode`` — chosen generation mode
          * ``error`` — string if ``ok`` is False
          * ``native_result`` — the raw ``GenerationResult`` from NativeGenerator
        """
        try:
            mode = self._choose_mode(shot)
            seed = self._deterministic_seed(shot)
            base_prompt, negative, loras = self._compose_prompts(shot, characters)

            target = self.config.target
            shots_defaults = self.config.shots

            target_w = target.width if target else 512
            target_h = target.height if target else 512
            target_fps = int(shot.fps_override or (target.fps if target else 24))

            out_path = self.config.paths.shots_dir / f"{shot.id}.mp4"

            # ╭─ STILL MODE ─━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━─
            if mode == "still":
                return self._generate_still(
                    shot,
                    characters,
                    seed,
                    base_prompt,
                    negative,
                    loras,
                    target_w,
                    target_h,
                    target_fps,
                    out_path,
                    shots_defaults,
                )

            # ╭─ VIDEO DIFFUSION MODE ─━━━━━━━━━━━━━━━━━━━━━━━━━━─
            elif mode == "video_diffusion":
                return self._generate_video_diffusion(
                    shot,
                    characters,
                    seed,
                    base_prompt,
                    negative,
                    loras,
                    target_w,
                    target_h,
                    target_fps,
                    out_path,
                    shots_defaults,
                )

            # ╭─ PROCEDURAL PLATE ─━━━━━━━━━━━━━━━━━━━━━━━━━━━─
            elif mode == "procedural_plate":
                return self._generate_procedural_plate(shot, out_path)

            # ╭─ SOURCE CLIP ─━━━━━━━━━━━━━━━━━━━━━━─
            elif mode == "source_clip":
                return self._use_source_clip(shot, out_path)

            # Unknown mode → fallback to still
            return self._generate_still(
                shot,
                characters,
                seed,
                base_prompt,
                negative,
                loras,
                target_w,
                target_h,
                target_fps,
                out_path,
                shots_defaults,
            )

        except Exception as exc:  # noqa: BLE001
            return {
                "ok": False,
                "mode": getattr(shot, "mode", "unknown"),
                "error": str(exc),
                "native_result": None,
            }

    # ╔─ STILL MODE ───────────────────────────────────────────────

    def _generate_still(
        self,
        shot: Shot,
        characters: dict[str, CharacterDesign],
        seed: int,
        base_prompt: str,
        negative: str,
        loras: list[tuple[str, str, float]],
        target_w: int,
        target_h: int,
        target_fps: int,
        out_path: Path,
        shots_defaults: Any,
    ) -> dict[str, Any]:
        """Generate a still image and convert to target MP4 via Ken Burns post-process."""
        try:
            reference_image = self._resolve_reference_image(shot, characters)

            gen_w = min(512, target_w)
            gen_h = min(512, target_h)
            gen_w = max(256, (gen_w // 16) * 16)
            gen_h = max(256, (gen_h // 16) * 16)

            steps = int(getattr(shots_defaults, "ai_frames_per_pass", 20) or 20)
            cfg_val = 7.5

            if reference_image:
                result = self.native.generate_image_to_image(
                    prompt=base_prompt,
                    image_path=str(reference_image),
                    negative_prompt=negative,
                    width=gen_w,
                    height=gen_h,
                    steps=steps,
                    guidance_scale=cfg_val,
                    seed=seed,
                    strength=0.78,
                )
            elif loras:
                result = self.native.generate_image_with_loras(
                    prompt=base_prompt,
                    loras=loras,
                    width=gen_w,
                    height=gen_h,
                    steps=steps,
                    guidance_scale=cfg_val,
                    seed=seed,
                    negative_prompt=negative,
                )
            else:
                result = self.native.generate_image(
                    prompt=base_prompt,
                    negative_prompt=negative,
                    width=gen_w,
                    height=gen_h,
                    steps=steps,
                    guidance_scale=cfg_val,
                    seed=seed,
                )

            if not result.success or not result.outputs:
                return {
                    "ok": False,
                    "mode": "still",
                    "error": result.error or "Unknown generation failure",
                    "native_result": result,
                }

            raw_path = Path(result.outputs[0])
            self._post_process_to_target(raw_path, out_path, target_w, target_h, target_fps)

            return {
                "ok": True,
                "mode": "still",
                "output": str(out_path),
                "native_result": result,
            }
        except Exception as exc:  # noqa: BLE001
            return {
                "ok": False,
                "mode": "still",
                "error": str(exc),
                "native_result": None,
            }

    # ╔─ VIDEO DIFFUSION MODE ─────────────────────────────────────

    def _generate_video_diffusion(
        self,
        shot: Shot,
        characters: dict[str, CharacterDesign],
        seed: int,
        base_prompt: str,
        negative: str,
        loras: list[tuple[str, str, float]],
        target_w: int,
        target_h: int,
        target_fps: int,
        out_path: Path,
        shots_defaults: Any,
    ) -> dict[str, Any]:
        """Generate a video via native video diffusion pipeline."""
        try:
            reference_image = self._resolve_reference_image(shot, characters)

            native_fps = max(1, int(getattr(shots_defaults, "ai_fps_per_pass", 6) or 6))
            dur = float(shot.duration_seconds or 3.0)
            frame_count = max(9, int(round(dur * native_fps)))
            frame_count = min(
                frame_count,
                int(getattr(shots_defaults, "ai_frames_per_pass", 25) or 25),
            )

            width = int(getattr(shots_defaults, "ai_width", 576) or 576)
            height = int(getattr(shots_defaults, "ai_height", 320) or 320)

            if reference_image:
                result = self.native.generate_video(
                    prompt=base_prompt,
                    first_frame_path=str(reference_image),
                    negative_prompt=negative,
                    num_frames=frame_count,
                    fps=native_fps,
                    seed=seed,
                )
            else:
                result = self.native.generate_video(
                    prompt=base_prompt,
                    first_frame_path=None,
                    negative_prompt=negative,
                    num_frames=frame_count,
                    fps=native_fps,
                    seed=seed,
                )

            if not result.success or not result.outputs:
                return {
                    "ok": False,
                    "mode": "video_diffusion",
                    "error": result.error or "Unknown video generation failure",
                    "native_result": result,
                }

            raw_path = Path(result.outputs[0])
            self._post_process_to_target(raw_path, out_path, target_w, target_h, target_fps)

            return {
                "ok": True,
                "mode": "video_diffusion",
                "output": str(out_path),
                "native_result": result,
            }
        except Exception as exc:  # noqa: BLE001
            return {
                "ok": False,
                "mode": "video_diffusion",
                "error": str(exc),
                "native_result": None,
            }

    # ╔─ Procedural plate (FFmpeg-based, no AI) ───────────────

    def _generate_procedural_plate(
        self, shot: Shot, out_path: Path
    ) -> dict[str, Any]:
        """Generate a colour bar / test plate using FFmpeg only."""
        try:
            target_w = self.config.target.width if self.config.target else 1280
            target_h = self.config.target.height if self.config.target else 720
            target_fps = int(shot.fps_override or (self.config.target.fps if self.config.target else 24))
            duration = max(1.0, float(shot.duration_seconds))

            cmd = [
                "ffmpeg", "-y",
                "-f", "lavfi",
                "-i", f"testsrc=duration={duration}:size={target_w}x{target_h}:rate={target_fps}",
                "-c:v", "libx264",
                "-pix_fmt", "yuv420p",
                "-crf", "18",
                str(out_path),
            ]
            subprocess.run(cmd, check=True, capture_output=True)
            return {
                "ok": True,
                "mode": "procedural_plate",
                "output": str(out_path),
                "native_result": None,
            }
        except Exception as exc:  # noqa: BLE001
            return {
                "ok": False,
                "mode": "procedural_plate",
                "error": str(exc),
                "native_result": None,
            }

    def _use_source_clip(
        self, shot: Shot, out_path: Path
    ) -> dict[str, Any]:
        """Copy/re-encode an existing source clip to target specs."""
        src = Path(shot.video_path or "")
        if not src or not src.exists():
            return {
                "ok": False,
                "mode": "source_clip",
                "error": f"Source clip not found: {src}",
                "native_result": None,
            }
        try:
            target_w = self.config.target.width if self.config.target else 1280
            target_h = self.config.target.height if self.config.target else 720
            target_fps = int(shot.fps_override or (self.config.target.fps if self.config.target else 24))

            cmd = [
                "ffmpeg", "-y",
                "-i", str(src),
                "-vf", f"scale={target_w}:{target_h}:force_original_aspect_ratio=decrease,pad={target_w}:{target_h}:(ow-iw)/2:(oh-ih)/2,fps={target_fps}",
                "-c:v", "libx264",
                "-pix_fmt", "yuv420p",
                "-crf", "18",
                "-an",
                str(out_path),
            ]
            subprocess.run(cmd, check=True, capture_output=True)
            return {
                "ok": True,
                "mode": "source_clip",
                "output": str(out_path),
                "native_result": None,
            }
        except Exception as exc:  # noqa: BLE001
            return {
                "ok": False,
                "mode": "source_clip",
                "error": str(exc),
                "native_result": None,
            }

    # ╔─ Post-processing to target resolution / FPS (FFmpeg) ───

    def _post_process_to_target(
        self,
        raw_path: Path,
        out_path: Path,
        target_w: int,
        target_h: int,
        target_fps: int,
    ) -> None:
        """Scale/crop/normalise an AI-generated frame or clip to target specs."""
        probe = self._probe(raw_path) or {}
        src_w = int(probe.get("width") or 0)
        src_h = int(probe.get("height") or 0)
        src_fps = float(probe.get("fps") or (self.config.shots.ai_fps_per_pass if self.config.shots else 6))

        needs_interp = src_fps > 0 and src_fps < (target_fps - 0.5)
        needs_scale = src_w != target_w or src_h != target_h

        if not needs_interp and not needs_scale:
            # Just normalise container / codec to MP4 h264
            self.ffmpeg.normalize_video(
                input_path=raw_path,
                output_path=out_path,
                width=target_w,
                height=target_h,
                fps=target_fps,
            )
            return

        # Build filter chain: scale → pad → fps → format
        vf_filters: list[str] = []
        if needs_scale:
            vf_filters.append(
                f"scale={target_w}:{target_h}:force_original_aspect_ratio=decrease"
            )
            vf_filters.append(f"pad={target_w}:{target_h}:(ow-iw)/2:(oh-ih)/2")
        vf_filters.append(f"fps={target_fps}")
        vf_filters.append("format=yuv420p")

        vf_str = ",".join(vf_filters)

        cmd = [
            "ffmpeg", "-y",
            "-i", str(raw_path),
            "-vf", vf_str,
            "-c:v", "libx264",
            "-crf", "18",
            "-an",
            str(out_path),
        ]
        subprocess.run(cmd, check=True, capture_output=True)
        return True
