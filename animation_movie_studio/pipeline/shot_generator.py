"""
animation-movie-studio / pipeline / shot_generator.py

Generates one 30 fps CFR animated clip per storyboard shot, adapting cleanly
to available hardware and assets:
  1. source_clip       — slice & reframe user-supplied source video footage
  2. video_diffusion   — ComfyUI temporal video (Wan / Hunyuan / SVD) -> 30 fps
  3. keyframe_ken_burns— ComfyUI single-frame illustration + supersampled 30 fps zoompan
  4. procedural_plate  — clean 30 fps CFR fallback backdrop when no models exist

Supports any visual style (cinematic, anime, documentary, photorealistic, 3d),
deterministic seeds, character LoRA chaining, and last-frame continuity.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

from .config import MovieConfig
from .ffmpeg_tools import FFmpegTools
from .frame_interpolator import FrameInterpolator, InterpolationBackend, InterpolationJob
from .models import CharacterDesign, Shot


CAMERA_MOTION_PROMPTS: dict[str, str] = {
    "static": "locked tripod camera, stable framing, zero camera shake",
    "pan": "smooth slow horizontal camera pan, steady horizon, consistent perspective",
    "tilt": "smooth controlled vertical camera tilt, steady framing",
    "dolly": "smooth slow dolly push, stable depth parallax, steady horizon",
    "zoom": "smooth subtle optical zoom, centered subject stability",
    "handheld": "controlled subtle handheld motion, stabilized horizon",
    "crane": "smooth sweeping crane shot, continuous spatial geometry",
}

CONTINUITY_NEGATIVE_TERMS = (
    "flicker, strobing, temporal jitter, sudden cut, morphing face, "
    "changing outfit, inconsistent lighting, abrupt camera jump"
)

_FALLBACK_PALETTE = [
    "0x16213e", "0x1a1a2e", "0x0f3460", "0x1b262c", "0x222831", "0x2c3639",
]


class ShotGenerator:
    """
    Turns a Storyboard shot into a rendered 30 fps CFR video clip on disk.
    """

    def __init__(self, config: MovieConfig):
        self.config = config
        from .comfy_client import ComfyClient
        self.comfy = ComfyClient(base_url=config.comfy_url)
        self.ffmpeg = FFmpegTools(
            ffmpeg_bin=config.ffmpeg_bin,
            ffprobe_bin=config.ffprobe_bin,
        )
        self.interpolator = FrameInterpolator(ffmpeg_path=config.ffmpeg_bin)
        self._scene_last_frames: dict[str, Path] = {}
        self._caps_cache: dict[str, Any] | None = None

    # ── capability inspection ────────────────────────────────────────────

    def detect_capabilities(self, refresh: bool = False) -> dict[str, Any]:
        """Inspect ComfyUI reachability and installed image/video models."""
        if self._caps_cache is not None and not refresh:
            return self._caps_cache

        caps: dict[str, Any] = {
            "reachable": False,
            "checkpoints": [],
            "svd_checkpoints": [],
            "video_models": [],
            "has_create_video": False,
            "has_save_video": False,
        }
        if self.comfy.ping():
            caps["reachable"] = True
            try:
                info = self.comfy.object_info()
                ckpts = (
                    info.get("CheckpointLoaderSimple", {})
                    .get("input", {})
                    .get("required", {})
                    .get("ckpt_name", [[]])[0]
                )
                caps["checkpoints"] = list(ckpts) if isinstance(ckpts, list) else []
                svd = (
                    info.get("ImageOnlyCheckpointLoader", {})
                    .get("input", {})
                    .get("required", {})
                    .get("ckpt_name", [[]])[0]
                )
                if isinstance(svd, list):
                    caps["svd_checkpoints"] = [n for n in svd if "svd" in str(n).lower()]
                unets = (
                    info.get("UNETLoader", {})
                    .get("input", {})
                    .get("required", {})
                    .get("unet_name", [[]])[0]
                )
                caps["video_models"] = list(unets) if isinstance(unets, list) else []
                caps["has_create_video"] = "CreateVideo" in info
                caps["has_save_video"] = "SaveVideo" in info
            except Exception:
                pass
        self._caps_cache = caps
        return caps

    def _choose_mode(self, shot: Shot) -> str:
        requested = getattr(self.config.shots, "generation_mode", "auto")
        if self.config.source_video_path and Path(self.config.source_video_path).exists():
            if requested in ("auto", "source_clip"):
                return "source_clip"
        if requested in ("ken_burns", "video", "source_clip"):
            if requested == "video":
                return "video_diffusion"
            if requested == "ken_burns":
                caps = self.detect_capabilities()
                if caps["reachable"] and caps["checkpoints"]:
                    return "keyframe_ken_burns"
                if self.config.shots.allow_procedural_fallback:
                    return "procedural_plate"
                return "keyframe_ken_burns"
            return requested

        caps = self.detect_capabilities()
        if not caps["reachable"]:
            if self.config.shots.allow_procedural_fallback:
                return "procedural_plate"
            return "video_diffusion"

        has_temporal = bool(
            (caps["video_models"] and caps["has_create_video"] and caps["has_save_video"])
            or caps["svd_checkpoints"]
        )
        if has_temporal:
            return "video_diffusion"
        if caps["checkpoints"]:
            return "keyframe_ken_burns"
        if self.config.shots.allow_procedural_fallback:
            return "procedural_plate"
        return "video_diffusion"

    # ── public API ───────────────────────────────────────────────────────

    def generate(
        self,
        shot: Shot,
        characters: dict[str, CharacterDesign],
        reference_image: str | Path | None = None,
    ) -> str:
        """
        Generate a 30 fps CFR clip for `shot`. Returns the absolute path on disk.
        """
        mode = self._choose_mode(shot)
        seed = self._deterministic_seed(shot)
        out_path = self.config.paths.shots_dir / f"{shot.id}.mp4"
        out_path.parent.mkdir(parents=True, exist_ok=True)
        target_w = self.config.target.width
        target_h = self.config.target.height
        target_fps = int(shot.fps_override or self.config.target.fps)

        if mode == "source_clip":
            src_vid = Path(self.config.source_video_path)  # type: ignore[arg-type]
            src_dur = max(0.5, self.ffmpeg.duration(src_vid))
            start_at = (shot.sequence_index * shot.duration_seconds) % max(0.5, src_dur - min(shot.duration_seconds, src_dur * 0.5))
            self.ffmpeg.extract_and_reframe_clip(
                source_video=src_vid,
                output_path=out_path,
                start_seconds=start_at,
                duration_seconds=shot.duration_seconds,
                width=target_w,
                height=target_h,
                target_fps=target_fps,
                crf=self.config.container.crf,
                preset=self.config.container.preset,
                pix_fmt=self.config.container.pix_fmt,
            )
            meta = {
                "shot_id": shot.id,
                "scene_id": shot.scene_id,
                "mode": "source_clip",
                "seed": seed,
                "target_fps": target_fps,
                "cadence": self.ffmpeg.probe_cadence(out_path),
            }
            (self.config.paths.shots_dir / f"{shot.id}_meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
            return str(out_path)

        if mode == "procedural_plate":
            color_hex = _FALLBACK_PALETTE[seed % len(_FALLBACK_PALETTE)]
            self.ffmpeg.render_procedural_plate(
                output_path=out_path,
                duration_seconds=shot.duration_seconds,
                width=target_w,
                height=target_h,
                target_fps=target_fps,
                color_hex=color_hex,
                crf=self.config.container.crf,
                preset=self.config.container.preset,
                pix_fmt=self.config.container.pix_fmt,
            )
            meta = {
                "shot_id": shot.id,
                "scene_id": shot.scene_id,
                "mode": "procedural_plate",
                "seed": seed,
                "target_fps": target_fps,
                "cadence": self.ffmpeg.probe_cadence(out_path),
            }
            (self.config.paths.shots_dir / f"{shot.id}_meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
            return str(out_path)

        ref_path = self._resolve_reference_image(shot, characters, reference_image)
        uploaded_ref: str | None = None
        if ref_path and ref_path.exists():
            try:
                uploaded_ref = self.comfy.upload_image(ref_path)
            except Exception as exc:
                print(f"[ShotGenerator] Reference upload skipped for {shot.id}: {exc}")

        if mode == "keyframe_ken_burns":
            prompt = self._build_still_workflow(shot, characters, seed=seed, uploaded_ref=uploaded_ref)
            prompt_id = self.comfy.post(prompt)
            hist = self.comfy.wait_for_completion_ws(prompt_id, timeout=600)
            outputs = self.comfy.get_outputs(hist, prompt_id)
            artifact = (outputs["images"] or outputs["videos"] or [None])[0]
            if not artifact or not artifact.get("filename"):
                raise RuntimeError(f"No keyframe output found for shot {shot.id} (prompt {prompt_id})")

            still_path = self.config.paths.shots_dir / f"{shot.id}_keyframe.png"
            data = self.comfy.get_image(
                artifact["filename"],
                subfolder=artifact.get("subfolder", ""),
                type_=artifact.get("type", "output"),
            )
            still_path.write_bytes(data)

            motions = ["in", "out", "left", "right", "up"]
            motion = shot.camera if shot.camera in ("pan", "tilt", "dolly", "zoom", "static") else motions[shot.sequence_index % len(motions)]
            self.ffmpeg.render_ken_burns_clip(
                image_path=still_path,
                output_path=out_path,
                duration_seconds=shot.duration_seconds,
                width=target_w,
                height=target_h,
                target_fps=target_fps,
                motion=motion,
                crf=self.config.container.crf,
                preset=self.config.container.preset,
                pix_fmt=self.config.container.pix_fmt,
            )
            if self.config.shots.chain_last_frame and shot.scene_id:
                self._scene_last_frames[shot.scene_id] = still_path

            meta = {
                "shot_id": shot.id,
                "scene_id": shot.scene_id,
                "mode": "keyframe_ken_burns",
                "motion": motion,
                "seed": seed,
                "reference_image": uploaded_ref,
                "target_fps": target_fps,
                "cadence": self.ffmpeg.probe_cadence(out_path),
            }
            (self.config.paths.shots_dir / f"{shot.id}_meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
            return str(out_path)

        # Default: video_diffusion mode
        prompt = self._build_workflow(shot, characters, seed=seed, uploaded_ref=uploaded_ref)
        prompt_id = self.comfy.post(prompt)
        hist = self.comfy.wait_for_completion_ws(prompt_id, timeout=600)

        outputs = self.comfy.get_outputs(hist, prompt_id)
        artifact = (outputs["videos"] or outputs["images"] or [None])[0]
        if not artifact or not artifact.get("filename"):
            raise RuntimeError(f"No output file found for shot {shot.id} (prompt {prompt_id})")

        raw_path = self.config.paths.shots_dir / f"{shot.id}_raw.mp4"
        data = self.comfy.get_video(
            artifact["filename"],
            subfolder=artifact.get("subfolder", ""),
            type_=artifact.get("type", "output"),
        )
        raw_path.write_bytes(data)

        final_path, meta = self._post_process_to_target(raw_path, shot, seed, uploaded_ref)
        meta["mode"] = "video_diffusion"

        if self.config.shots.chain_last_frame and shot.scene_id:
            try:
                last_frame = self.config.paths.shots_dir / f"{shot.id}_last_frame.png"
                self.ffmpeg.extract_last_frame(final_path, last_frame)
                self._scene_last_frames[shot.scene_id] = last_frame
            except Exception as exc:
                print(f"[ShotGenerator] Could not extract last frame for {shot.id}: {exc}")

        meta_path = self.config.paths.shots_dir / f"{shot.id}_meta.json"
        meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")
        return str(final_path)

    # ── continuity & seed helpers ────────────────────────────────────────

    def _deterministic_seed(self, shot: Shot) -> int:
        base = int(getattr(self.config.shots, "base_seed", 42))
        digest = hashlib.sha256(f"{base}:{shot.scene_id}:{shot.id}".encode("utf-8")).hexdigest()
        return int(digest[:8], 16)

    def _resolve_reference_image(
        self,
        shot: Shot,
        characters: dict[str, CharacterDesign],
        explicit_ref: str | Path | None,
    ) -> Path | None:
        if explicit_ref:
            p = Path(explicit_ref)
            if p.exists():
                return p
        if self.config.shots.chain_last_frame and shot.scene_id in self._scene_last_frames:
            prev = self._scene_last_frames[shot.scene_id]
            if prev.exists():
                return prev
        if self.config.use_ip_adapter_reference:
            for char_key in shot.characters_present:
                ch = characters.get(char_key)
                if ch and ch.ip_adapter_ref:
                    p = Path(ch.ip_adapter_ref)
                    if p.exists():
                        return p
        return None

    def _compose_prompts(
        self,
        shot: Shot,
        characters: dict[str, CharacterDesign],
    ) -> tuple[str, str, list[tuple[str, str]]]:
        char_prompts: list[str] = []
        loras_to_load: list[tuple[str, str]] = []

        for char_key in shot.characters_present:
            ch = characters.get(char_key)
            if not ch:
                continue
            if ch.visual_prompt:
                style_note = f", {ch.style_notes}" if ch.style_notes else ""
                char_prompts.append(f"({ch.name}: {ch.visual_prompt}{style_note})")
            lora_name = shot.lora_override or ch.lora
            if lora_name and self.config.use_lora_character_lock:
                loras_to_load.append((char_key, lora_name))

        style = getattr(self.config, "visual_style", "cinematic") or "cinematic"
        camera_constraint = CAMERA_MOTION_PROMPTS.get(shot.camera, f"smooth {shot.camera} camera motion")
        base_prompt = (
            f"{shot.description}. "
            f"Style: {style}. "
            f"Camera: {camera_constraint}. "
            f"Location: {shot.location}. "
            f"Time: {shot.time_of_day}. "
            f"Mood: {shot.mood}. "
            f"{shot.prompt_addition}".strip()
        )
        if char_prompts:
            base_prompt += " Characters: " + " | ".join(char_prompts)

        negative = (
            f"low quality, blurry, deformed, extra fingers, bad anatomy, "
            f"watermark, text, logo, {CONTINUITY_NEGATIVE_TERMS} {shot.negative_addition}".strip()
        )
        for char_key in shot.characters_present:
            ch = characters.get(char_key)
            if ch and ch.negative_prompt:
                negative += f", {ch.negative_prompt}"

        return base_prompt, negative, loras_to_load

    def _pick_checkpoint(self) -> str:
        caps = self.detect_capabilities()
        ckpts = caps.get("checkpoints") or []
        if ckpts:
            style = str(getattr(self.config, "visual_style", "")).lower()
            if "anime" in style:
                match = next((c for c in ckpts if any(k in c.lower() for k in ("anime", "anything", "meina", "counterfeit", "illustrious"))), None)
                if match:
                    return match
            return str(ckpts[0])
        return "animemix.safetensors"

    # ── workflow composition ─────────────────────────────────────────────

    def _build_still_workflow(
        self,
        shot: Shot,
        characters: dict[str, CharacterDesign],
        seed: int | None = None,
        uploaded_ref: str | None = None,
    ) -> dict[str, Any]:
        """Build a valid single-frame ComfyUI graph (ideal for 4GB VRAM + Ken Burns)."""
        base_prompt, negative, loras_to_load = self._compose_prompts(shot, characters)
        gen_w = 768 if self.config.target.width > 1280 else min(768, self.config.target.width)
        gen_h = 512 if self.config.target.height > 720 else min(512, self.config.target.height)
        gen_w = max(256, (gen_w // 16) * 16)
        gen_h = max(256, (gen_h // 16) * 16)
        shot_seed = seed if seed is not None else self._deterministic_seed(shot)

        workflow: dict[str, Any] = {
            "1": {
                "class_type": "CheckpointLoaderSimple",
                "inputs": {"ckpt_name": self._pick_checkpoint()},
            }
        }
        model_ref: list[Any] = ["1", 0]
        clip_ref: list[Any] = ["1", 1]
        node_counter = 20
        for _char_key, lora_name in loras_to_load:
            nid = str(node_counter)
            workflow[nid] = {
                "class_type": "LoraLoader",
                "inputs": {
                    "lora_name": lora_name,
                    "strength_model": 0.8,
                    "strength_clip": 0.8,
                    "model": model_ref,
                    "clip": clip_ref,
                },
            }
            model_ref = [nid, 0]
            clip_ref = [nid, 1]
            node_counter += 1

        workflow["2"] = {"class_type": "CLIPTextEncode", "inputs": {"text": base_prompt, "clip": clip_ref}}
        workflow["3"] = {"class_type": "CLIPTextEncode", "inputs": {"text": negative, "clip": clip_ref}}

        if uploaded_ref:
            workflow["10"] = {"class_type": "LoadImage", "inputs": {"image": uploaded_ref}}
            workflow["4"] = {"class_type": "VAEEncode", "inputs": {"pixels": ["10", 0], "vae": ["1", 2]}}
            denoise = 0.78
        else:
            workflow["4"] = {"class_type": "EmptyLatentImage", "inputs": {"width": gen_w, "height": gen_h, "batch_size": 1}}
            denoise = 1.0

        workflow["5"] = {
            "class_type": "KSampler",
            "inputs": {
                "seed": shot_seed,
                "steps": 24,
                "cfg": 7.0,
                "sampler_name": "euler",
                "scheduler": "karras",
                "denoise": denoise,
                "model": model_ref,
                "positive": ["2", 0],
                "negative": ["3", 0],
                "latent_image": ["4", 0],
            },
        }
        workflow["6"] = {"class_type": "VAEDecode", "inputs": {"samples": ["5", 0], "vae": ["1", 2]}}
        workflow["7"] = {
            "class_type": "SaveImage",
            "inputs": {"images": ["6", 0], "filename_prefix": f"yogatik_{shot.id}"},
        }
        return workflow

    def _build_workflow(
        self,
        shot: Shot,
        characters: dict[str, CharacterDesign],
        seed: int | None = None,
        uploaded_ref: str | None = None,
    ) -> dict[str, Any]:
        """
        Build a valid ComfyUI API-format prompt graph for temporal video generation.
        """
        base_prompt, negative, loras_to_load = self._compose_prompts(shot, characters)

        gen_w = 848 if self.config.target.width > 1280 else self.config.target.width
        gen_h = 480 if self.config.target.height > 720 else self.config.target.height
        gen_w = max(256, (gen_w // 16) * 16)
        gen_h = max(256, (gen_h // 16) * 16)

        native_fps = max(1, int(self.config.shots.ai_fps_per_pass))
        frame_count = max(9, int(round(shot.duration_seconds * native_fps)))
        frame_count = min(frame_count, int(self.config.shots.ai_frames_per_pass))
        shot_seed = seed if seed is not None else self._deterministic_seed(shot)

        workflow: dict[str, Any] = {
            "1": {
                "class_type": "CheckpointLoaderSimple",
                "inputs": {
                    "ckpt_name": self._pick_checkpoint(),
                },
            },
        }

        model_ref: list[Any] = ["1", 0]
        clip_ref: list[Any] = ["1", 1]
        node_counter = 20
        for _char_key, lora_name in loras_to_load:
            nid = str(node_counter)
            workflow[nid] = {
                "class_type": "LoraLoader",
                "inputs": {
                    "lora_name": lora_name,
                    "strength_model": 0.8,
                    "strength_clip": 0.8,
                    "model": model_ref,
                    "clip": clip_ref,
                },
            }
            model_ref = [nid, 0]
            clip_ref = [nid, 1]
            node_counter += 1

        workflow["2"] = {"class_type": "CLIPTextEncode", "inputs": {"text": base_prompt, "clip": clip_ref}}
        workflow["3"] = {"class_type": "CLIPTextEncode", "inputs": {"text": negative, "clip": clip_ref}}

        if uploaded_ref:
            workflow["10"] = {"class_type": "LoadImage", "inputs": {"image": uploaded_ref}}
            workflow["4"] = {"class_type": "VAEEncode", "inputs": {"pixels": ["10", 0], "vae": ["1", 2]}}
            denoise = 0.72
        else:
            workflow["4"] = {
                "class_type": "EmptyLatentImage",
                "inputs": {
                    "width": gen_w,
                    "height": gen_h,
                    "batch_size": frame_count,
                },
            }
            denoise = 1.0

        workflow["5"] = {
            "class_type": "KSampler",
            "inputs": {
                "seed": shot_seed,
                "steps": 25,
                "cfg": 7.0,
                "sampler_name": "euler",
                "scheduler": "karras",
                "denoise": denoise,
                "model": model_ref,
                "positive": ["2", 0],
                "negative": ["3", 0],
                "latent_image": ["4", 0],
            },
        }
        workflow["6"] = {"class_type": "VAEDecode", "inputs": {"samples": ["5", 0], "vae": ["1", 2]}}
        workflow["7"] = {"class_type": "CreateVideo", "inputs": {"images": ["6", 0], "fps": native_fps}}
        workflow["8"] = {
            "class_type": "SaveVideo",
            "inputs": {
                "video": ["7", 0],
                "filename_prefix": f"yogatik_{shot.id}",
                "format": "mp4",
                "format.codec": "h264",
            },
        }

        return workflow

    # ── post-processing ──────────────────────────────────────────────────

    def _post_process_to_target(
        self,
        raw_path: Path,
        shot: Shot,
        seed: int,
        uploaded_ref: str | None,
    ) -> tuple[Path, dict[str, Any]]:
        target_w = self.config.target.width
        target_h = self.config.target.height
        target_fps = int(shot.fps_override or self.config.target.fps)

        probe = self._probe(raw_path) or {}
        src_w = int(probe.get("width") or 0)
        src_h = int(probe.get("height") or 0)
        src_fps = float(probe.get("fps") or self.config.shots.ai_fps_per_pass)

        out_path = self.config.paths.shots_dir / f"{shot.id}.mp4"
        interp_method = "native"

        needs_interp = src_fps > 0 and src_fps < (target_fps - 0.5)
        needs_scale = src_w != target_w or src_h != target_h

        if not needs_interp and not needs_scale:
            self.ffmpeg.normalize_video(
                input_path=raw_path,
                output_path=out_path,
                width=target_w,
                height=target_h,
                target_fps=target_fps,
                crf=self.config.container.crf,
                preset=self.config.container.preset,
                use_minterpolate=False,
            )
            interp_method = "cfr_copy_normalized"
        elif needs_interp and self.config.shots.interpolation_backend == "rife":
            interp_tmp = self.config.paths.shots_dir / f"{shot.id}_rife.mp4"
            res = self.interpolator.interpolate(
                InterpolationJob(
                    input_video=str(raw_path),
                    output_video=str(interp_tmp),
                    source_fps=src_fps,
                    target_fps=float(target_fps),
                    backend=InterpolationBackend.RIFE,
                )
            )
            interp_method = res.get("method", "rife")
            src_for_scale = interp_tmp if res.get("returncode") == 0 and interp_tmp.exists() else raw_path
            self.ffmpeg.normalize_video(
                input_path=src_for_scale,
                output_path=out_path,
                width=target_w,
                height=target_h,
                target_fps=target_fps,
                crf=self.config.container.crf,
                preset=self.config.container.preset,
                use_minterpolate=False,
            )
            if interp_tmp.exists():
                interp_tmp.unlink(missing_ok=True)
        else:
            use_minterp = needs_interp and self.config.shots.interpolation_backend == "ffmpeg_minterpolate"
            self.ffmpeg.normalize_video(
                input_path=raw_path,
                output_path=out_path,
                width=target_w,
                height=target_h,
                target_fps=target_fps,
                crf=self.config.container.crf,
                preset=self.config.container.preset,
                use_minterpolate=use_minterp,
            )
            interp_method = "ffmpeg_minterpolate" if use_minterp else "cfr_resample"

        final_cadence = self.ffmpeg.probe_cadence(out_path)
        meta = {
            "shot_id": shot.id,
            "scene_id": shot.scene_id,
            "seed": seed,
            "reference_image": uploaded_ref,
            "native_fps": src_fps,
            "target_fps": target_fps,
            "interpolation_method": interp_method,
            "cadence": final_cadence,
        }
        return out_path, meta

    def _probe(self, path: Path) -> dict[str, Any] | None:
        try:
            cadence = self.ffmpeg.probe_cadence(path)
            return {
                "width": cadence["width"],
                "height": cadence["height"],
                "fps": cadence["r_fps"],
            }
        except Exception:
            return None


__all__ = ["ShotGenerator", "CAMERA_MOTION_PROMPTS", "CONTINUITY_NEGATIVE_TERMS"]
