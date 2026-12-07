"""
animation-movie-studio / pipeline / feature_pipeline.py

Feature-length animation orchestrator — builds a complete animated movie
from a screenplay end-to-end.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Optional

from .config import MovieConfig, RenderTarget
from .models import Storyboard, Shot, Scene, Act, CharacterDesign as ModelCharacterDesign, AudioCue
from .character_registry import ensure_starter_cast, build_starter_cast
from .character_consistency import CharacterRegistry, CharacterDesign as ConsistencyCharacterDesign
from .script_parser import (
    ScriptParser,
    ScriptBreakdown,
    Scene as ScriptScene,
    Shot as ScriptShot,
    StoryBeat,
    CharacterCue,
)
from .shot_generator import ShotGenerator
from .audio_pipeline import AudioPipeline
from .lip_sync import LipSyncPipeline, LipSyncJob, LipSyncBackend
from .frame_interpolator import FrameInterpolator, InterpolationJob, InterpolationBackend
from .upscaler import VideoUpscaler, UpscaleJob, UpscaleBackend
from .ambience_mixer import AmbienceMixer, SceneMix, SoundCue as AmbienceSoundCue
from .sequencer import Sequencer
from .movie_exporter import MovieExporter
from .ffmpeg_tools import FFmpegTools
from .render_queue import RenderQueue
from .distributed_render import (
    DistributedRenderQueue,
    RenderJob as DistRenderJob,
    JobStatus,
)
from .comfy_client import ComfyClient


class FeatureMoviePipeline:
    def __init__(self, config: MovieConfig, sound_library: str | Path | None = None):
        self.config = config
        self.sound_library = sound_library

        root = Path(f"./feature_{config.name}")
        self.characters_dir = root / "characters"
        self.shots_dir = root / "shots"
        self.audio_dir = root / "audio"
        self.renders_dir = root / "renders"
        self.output_dir = root / "output"
        for d in [root, self.characters_dir, self.shots_dir,
                  self.audio_dir, self.renders_dir, self.output_dir]:
            d.mkdir(parents=True, exist_ok=True)

        self.comfy = ComfyClient(base_url=config.comfy_url)
        self.shot_gen = ShotGenerator(config=config)
        self.audio = AudioPipeline(config=config)
        self.lip_sync = LipSyncPipeline()
        self.frame_interp = FrameInterpolator()
        self.upscaler = VideoUpscaler()
        self.ambience = AmbienceMixer(sound_library=sound_library)
        self.sequencer = Sequencer()
        self.exporter = MovieExporter(config)
        self.ffmpeg = FFmpegTools()
        self.render_queue = RenderQueue(state_dir=str(self.renders_dir / "queue"))
        self.dist_queue = DistributedRenderQueue(
            state_dir=str(self.renders_dir / "distributed"),
            coordinator_mode=True,
        )

        char_reg_path = self.characters_dir / "registry.json"
        self.character_registry = CharacterRegistry(char_reg_path)

        self.characters: dict[str, ModelCharacterDesign] = {}

        self.checkpoint_dir = self.renders_dir / "checkpoints"
        self.checkpoint_dir.mkdir(parents=True, exist_ok=True)

    def breakdown_script(self, script_path: str | Path) -> ScriptBreakdown:
        default_dur = self.config.target.target_duration_seconds / max(1, 1200)
        parser = ScriptParser(default_shot_duration=default_dur)
        breakdown = parser.parse_file(script_path)
        breakdown.title = Path(script_path).stem

        ckpt = self.checkpoint_dir / "breakdown.json"
        ckpt.write_text(json.dumps(parser.to_dict(breakdown), indent=2), encoding="utf-8")

        print(f"[FeaturePipeline] Script broken down: {breakdown.total_shots} shots, "
              f"{breakdown.total_duration_seconds:.0f}s total "
              f"({breakdown.total_duration_seconds/3600:.2f}h), "
              f"{len(breakdown.characters)} characters, {len(breakdown.locations)} locations")
        return breakdown

    def register_characters(self, breakdown: ScriptBreakdown,
                            character_configs: dict[str, dict] | None = None) -> None:
        character_configs = character_configs or {}

        for char_name in breakdown.characters:
            char_key = char_name.lower().replace(" ", "_")
            if char_key in self.characters:
                continue

            cfg = character_configs.get(char_name, {})
            design = ModelCharacterDesign(
                name=char_name,
                role=cfg.get("role", "character"),
                visual_prompt=cfg.get("description", f"animated character {char_name}"),
                negative_prompt=cfg.get("negative_prompt",
                                        "deformed, distorted, blurry, low quality"),
                voice=cfg.get("voice_id", "default"),
                lora=cfg.get("lora_path"),
                ip_adapter_ref=cfg.get("ip_adapter_image"),
                style_notes=cfg.get("style_tag", "3d animation"),
            )
            self.characters[char_key] = design
            print(f"[FeaturePipeline] Registered character: {char_name}")

    def generate_shot_video(self, shot: dict, output_dir: str | Path) -> dict:
        output_dir = Path(output_dir)
        output_dir.mkdir(parents=True, exist_ok=True)

        output_path = output_dir / f"{shot['id']}.mp4"

        if output_path.exists():
            print(f"[FeaturePipeline] Skip (cached): {shot['id']}")
            return {"status": "ok", "output_path": str(output_path), "shot_id": shot["id"]}

        char_keys = [c.lower().replace(" ", "_") for c in shot.get("characters", [])]

        shot_obj = Shot(
            id=shot["id"],
            scene_id=shot.get("scene_id", ""),
            shot_index=shot.get("shot_number", 0),
            act=shot.get("scene_number", 1),
            characters_present=char_keys,
            visual_prompt=f"{shot.get('action', '')}, {shot.get('mood', 'neutral')} mood, {shot.get('lighting', 'natural')} lighting",
            audio_cues=[
                {
                    "character": d.get("character", ""),
                    "text": d.get("text", ""),
                    "start_seconds": d.get("start_time", 0.0),
                    "end_seconds": d.get("end_time"),
                } for d in shot.get("dialogue", [])
            ],
            duration_seconds=shot.get("duration_seconds", 3.0),
            fps=float(self.config.target.fps),
            resolution=(self.config.target.width, self.config.target.height),
            camera_motion=shot.get("camera_details", shot.get("camera", "static")),
            video_path=str(output_path),
        )

        shot_characters = {
            ck: self.characters[ck] for ck in char_keys if ck in self.characters
        }

        try:
            final_path = self.shot_gen.generate(shot_obj, shot_characters)
            return {"status": "ok", "output_path": str(final_path), "shot_id": shot["id"]}
        except Exception as e:
            return {"status": "error", "error": str(e), "shot_id": shot["id"]}

    def interpolate_shot(self, input_path: str | Path,
                         source_fps: float,
                         output_dir: str | Path) -> dict:
        output_dir = Path(output_dir)
        output_dir.mkdir(parents=True, exist_ok=True)

        input_path = Path(input_path)
        output_path = output_dir / f"{input_path.stem}_{int(self.config.target.fps)}fps.mp4"

        if output_path.exists():
            return {"status": "ok", "output_path": str(output_path)}

        job = InterpolationJob(
            input_video=str(input_path),
            output_video=str(output_path),
            source_fps=source_fps,
            target_fps=float(self.config.target.fps),
            backend=InterpolationBackend.RIFE,
        )
        return self.frame_interp.interpolate(job)

    def upscale_shot(self, input_path: str | Path,
                     output_dir: str | Path) -> dict:
        output_dir = Path(output_dir)
        output_dir.mkdir(parents=True, exist_ok=True)

        input_path = Path(input_path)
        output_path = output_dir / f"{input_path.stem}_upscaled.mp4"

        if output_path.exists():
            return {"status": "ok", "output_path": str(output_path)}

        job = UpscaleJob(
            input_video=str(input_path),
            output_video=str(output_path),
            target_width=self.config.target.width,
            target_height=self.config.target.height,
            fps=float(self.config.target.fps),
            backend=UpscaleBackend.REAL_ESRGAN,
        )
        return self.upscaler.upscale(job)

    def generate_shot_audio(self, shot: dict,
                            output_dir: str | Path) -> dict:
        output_dir = Path(output_dir)
        output_dir.mkdir(parents=True, exist_ok=True)

        results = []

        char_keys = [c.lower().replace(" ", "_") for c in shot.get("characters", [])]
        shot_obj = Shot(
            id=shot["id"],
            scene_id=shot.get("scene_id", ""),
            shot_index=shot.get("shot_number", 0),
            act=shot.get("scene_number", 1),
            characters_present=char_keys,
            visual_prompt=shot.get("action", ""),
            audio_cues=[
                {
                    "character": d.get("character", ""),
                    "text": d.get("text", ""),
                    "start_seconds": d.get("start_time", 0.0),
                    "end_seconds": d.get("end_time"),
                } for d in shot.get("dialogue", [])
            ],
            duration_seconds=shot.get("duration_seconds", 3.0),
            fps=float(self.config.target.fps),
            resolution=(self.config.target.width, self.config.target.height),
            camera_motion=shot.get("camera_details", shot.get("camera", "static")),
            video_path=str(output_dir / f"{shot['id']}.mp4"),
        )

        shot_characters = {
            ck: self.characters[ck] for ck in char_keys if ck in self.characters
        }

        try:
            dialogue_paths = self.audio.generate_dialogue(shot_obj, shot_characters)
            for i, cue in enumerate(shot.get("dialogue", [])):
                audio_path = dialogue_paths[i] if i < len(dialogue_paths) else ""
                results.append({
                    "character": cue.get("character", ""),
                    "audio_path": audio_path,
                    "start_seconds": cue.get("start_time", 0.0),
                    "end_seconds": cue.get("end_time"),
                    "status": "ok" if audio_path else "error",
                })
        except Exception as e:
            for cue in shot.get("dialogue", []):
                results.append({
                    "character": cue.get("character", ""),
                    "status": "error",
                    "error": str(e),
                })

        ambience = shot.get("ambience")
        if ambience:
            try:
                amb_path = self.audio.generate_ambience(
                    location=shot.get("location", ""),
                    time_of_day=shot.get("time_of_day", ""),
                    duration_seconds=shot.get("duration_seconds", 3.0),
                )
                results.append({
                    "type": "ambience",
                    "audio_path": amb_path,
                    "status": "ok",
                })
            except Exception as e:
                results.append({"type": "ambience", "status": "error", "error": str(e)})

        return {"shot_id": shot["id"], "audio_results": results}

    def lip_sync_shot(self, video_path: str | Path,
                      audio_path: str | Path,
                      character_id: str,
                      output_dir: str | Path) -> dict:
        output_dir = Path(output_dir)
        output_dir.mkdir(parents=True, exist_ok=True)

        video_path = Path(video_path)
        audio_path = Path(audio_path)
        output_path = output_dir / f"{video_path.stem}_lipsync.mp4"

        if output_path.exists():
            return {"status": "ok", "output_path": str(output_path)}

        job = LipSyncJob(
            video_input=str(video_path),
            audio_input=str(audio_path),
            output_video=str(output_path),
            character_id=character_id,
            backend=LipSyncBackend.WAV2LIP,
            fps=float(self.config.target.fps),
        )
        return self.lip_sync.sync(job)

    def mix_scene_audio(self, scene_id: str,
                        scene_mix: SceneMix,
                        output_dir: str | Path) -> dict:
        output_dir = Path(output_dir)
        output_dir.mkdir(parents=True, exist_ok=True)

        scene_mix.output_mix = str(output_dir / f"{scene_id}_mix.wav")
        return self.ambience.mix_scene(scene_mix)

    def render_all_shots_distributed(self, shots: list[dict],
                                     render_output_dir: str | Path) -> dict:
        render_output_dir = Path(render_output_dir)
        render_output_dir.mkdir(parents=True, exist_ok=True)

        jobs: list[DistRenderJob] = []
        for shot in shots:
            job = DistRenderJob(
                shot_id=shot["id"],
                scene_id=shot.get("scene_id", ""),
                prompt=None,
                output_path=str(render_output_dir / f"{shot['id']}.mp4"),
                depends_on=shot.get("depends_on", []),
            )
            jobs.append(job)

        self.dist_queue.add_jobs(jobs)
        stats = self.dist_queue.get_stats()
        print(f"[FeaturePipeline] Submitted {len(jobs)} render jobs to distributed queue")
        return {"jobs_submitted": len(jobs), "stats": stats}

    def sequence_movie(self, shot_clips: list[dict],
                       scene_audio_mixes: list[str],
                       output_dir: str | Path) -> dict:
        output_dir = Path(output_dir)
        output_dir.mkdir(parents=True, exist_ok=True)

        timeline_path = output_dir / "timeline.json"
        timeline = {
            "fps": self.config.target.fps,
            "width": self.config.target.width,
            "height": self.config.target.height,
            "total_duration_seconds": self.config.target.target_duration_seconds,
            "shots": shot_clips,
            "audio_mixes": scene_audio_mixes,
        }
        timeline_path.write_text(json.dumps(timeline, indent=2), encoding="utf-8")

        concat_list_path = output_dir / "concat_list.txt"
        with open(concat_list_path, "w") as f:
            for clip in shot_clips:
                f.write(f"file '{clip['output_path']}'\n")

        master_video = output_dir / "master_video.mp4"
        cmd = [
            str(self.ffmpeg.ffmpeg_path) if hasattr(self.ffmpeg, 'ffmpeg_path') else "ffmpeg",
            "-y", "-f", "concat", "-safe", "0",
            "-i", str(concat_list_path),
            "-c", "copy",
            str(master_video),
        ]
        res = self.ffmpeg._run(cmd) if hasattr(self.ffmpeg, '_run') else None

        print(f"[FeaturePipeline] Timeline saved: {timeline_path}")
        print(f"[FeaturePipeline] Master video: {master_video}")
        return {
            "timeline": str(timeline_path),
            "master_video": str(master_video),
            "concat_list": str(concat_list_path),
            "shot_count": len(shot_clips),
        }

    def export_master(self, master_video: str | Path,
                      master_audio: str | Path | None,
                      output_path: str | Path,
                      container: str = "mp4") -> dict:
        output_path = Path(output_path)
        output_path.parent.mkdir(parents=True, exist_ok=True)

        return self.exporter.export(
            video_input=str(master_video),
            audio_input=str(master_audio) if master_audio else None,
            output_path=str(output_path),
            container=container,
            width=self.config.target.width,
            height=self.config.target.height,
            fps=float(self.config.target.fps),
        )

    def run_feature(self,
                    script_path: str | Path,
                    character_configs: dict[str, dict] | None = None,
                    render_output_dir: str | Path | None = None,
                    audio_output_dir: str | Path | None = None,
                    final_output: str | Path | None = None) -> dict:
        script_path = Path(script_path)
        render_output_dir = Path(render_output_dir or self.shots_dir)
        audio_output_dir = Path(audio_output_dir or self.audio_dir)
        final_output = Path(final_output or self.output_dir / f"{script_path.stem}_feature.mp4")

        render_output_dir.mkdir(parents=True, exist_ok=True)
        audio_output_dir.mkdir(parents=True, exist_ok=True)
        final_output.parent.mkdir(parents=True, exist_ok=True)

        print(f"\n{'='*60}")
        print(f"FEATURE MOVIE PIPELINE: {script_path.stem}")
        print(f"Target: {self.config.target.width}x{self.config.target.height} "
              f"@{self.config.target.fps}fps "
              f"({self.config.target.target_duration_seconds/3600:.1f} hours)")
        print(f"{'='*60}\n")

        breakdown = self.breakdown_script(script_path)
        self.register_characters(breakdown, character_configs)

        shot_dicts = []
        for scene in breakdown.scenes:
            for shot in scene.shots:
                shot_dicts.append({
                    "id": shot.id,
                    "scene_id": scene.id,
                    "scene_number": scene.scene_number,
                    "shot_number": shot.shot_number,
                    "heading": shot.heading,
                    "location": shot.location,
                    "time_of_day": shot.time_of_day,
                    "characters": shot.characters,
                    "action": shot.action,
                    "dialogue": [
                        {
                            "character": d.character,
                            "text": d.text,
                            "start_time": d.start_time or 0.0,
                            "end_time": d.end_time,
                        } for d in shot.dialogue
                    ],
                    "duration_seconds": shot.duration_seconds,
                    "camera": shot.camera,
                    "camera_details": shot.camera_details,
                    "mood": shot.mood,
                    "lighting": shot.lighting,
                    "ambience": shot.ambience,
                    "sfx": shot.sfx,
                    "lip_sync_character": shot.lip_sync_character,
                    "depends_on": shot.depends_on,
                })

        print(f"\n[FeaturePipeline] Processing {len(shot_dicts)} shots...\n")

        completed_shots: list[dict] = []
        scene_audio_map: dict[str, SceneMix] = {}

        for i, shot in enumerate(shot_dicts):
            print(f"[FeaturePipeline] Shot {i+1}/{len(shot_dicts)}: {shot['id']} "
                  f"({shot['location']} - {shot['time_of_day']})")

            vid_result = self.generate_shot_video(shot, render_output_dir)
            if vid_result.get("status") != "ok":
                print(f"  ERROR generating video for {shot['id']}: {vid_result.get('error')}")
                continue

            raw_video = vid_result["output_path"]

            interp_result = self.interpolate_shot(raw_video, source_fps=8.0, output_dir=render_output_dir)
            interp_video = interp_result.get("output_path", raw_video)

            up_result = self.upscale_shot(interp_video, render_output_dir)
            final_clip = up_result.get("output_path", interp_video)

            audio_result = self.generate_shot_audio(shot, audio_output_dir)

            lip_sync_video = final_clip
            for ar in audio_result.get("audio_results", []):
                if ar.get("status") == "ok" and ar.get("type") != "ambience":
                    speaking_char = ar["character"]
                    lip_job = self.lip_sync_shot(
                        final_clip,
                        ar["audio_path"],
                        speaking_char,
                        render_output_dir,
                    )
                    if lip_job.get("status") == "ok":
                        lip_sync_video = lip_job["output_path"]

            completed_shots.append({
                "id": shot["id"],
                "scene_id": shot["scene_id"],
                "output_path": lip_sync_video,
                "duration_seconds": shot["duration_seconds"],
                "characters": shot["characters"],
                "audio_results": audio_result.get("audio_results", []),
            })

            scene_id = shot["scene_id"]
            if scene_id not in scene_audio_map:
                scene_audio_map[scene_id] = SceneMix(scene_id=scene_id)

            smx = scene_audio_map[scene_id]
            for ar in audio_result.get("audio_results", []):
                if ar.get("status") == "ok":
                    if ar.get("type") == "ambience":
                        smx.ambience_bed = ar["audio_path"]
                    else:
                        smx.dialogue_tracks.append(ar["audio_path"])
                        smx.shots.append(AmbienceSoundCue(
                            id=ar["character"],
                            shot_id=shot["id"],
                            audio_file=ar["audio_path"],
                            type="dialogue",
                            volume=1.0,
                        ))

        scene_mix_paths: list[str] = []
        for scene_id, smx in scene_audio_map.items():
            mix_result = self.mix_scene_audio(scene_id, smx, audio_output_dir)
            if mix_result.get("status") == "ok":
                scene_mix_paths.append(smx.output_mix)

        seq_result = self.sequence_movie(completed_shots, scene_mix_paths, render_output_dir)

        master_audio = scene_mix_paths[0] if scene_mix_paths else None
        export_result = self.export_master(
            seq_result["master_video"],
            master_audio,
            final_output,
            container="mp4",
        )

        print(f"\n{'='*60}")
        print(f"FEATURE MOVIE COMPLETE: {final_output}")
        print(f"Shots rendered: {len(completed_shots)}/{len(shot_dicts)}")
        print(f"{'='*60}\n")

        return {
            "final_output": str(final_output),
            "breakdown_title": breakdown.title,
            "total_shots_planned": len(shot_dicts),
            "total_shots_rendered": len(completed_shots),
            "sequence": seq_result,
            "export": export_result,
            "scene_audio_mixes": scene_mix_paths,
            "stats": self.dist_queue.get_stats(),
        }


def pipeline_to_breakdown_dict(pipeline: FeatureMoviePipeline, breakdown: ScriptBreakdown) -> dict:
    chars = []
    for c in pipeline.character_registry.list():
        chars.append({
            "id": c.id,
            "name": c.name,
            "description": c.description,
            "voice_id": c.voice_id,
            "style_tag": c.style_tag,
        })

    return {
        "title": breakdown.title,
        "total_shots": breakdown.total_shots,
        "total_duration_seconds": breakdown.total_duration_seconds,
        "total_duration_hours": breakdown.total_duration_seconds / 3600.0,
        "characters": chars,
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


def build_feature_config(name: str,
                         width: int = 3840,
                         height: int = 2160,
                         fps: float = 60.0,
                         duration_hours: float = 3.0,
                         comfy_url: str = "http://127.0.0.1:8188") -> MovieConfig:
    target_duration_seconds = duration_hours * 3600.0

    target = RenderTarget(
        name=f"{width}p{fps:.0f}fps_feature",
        width=width,
        height=height,
        fps=fps,
        target_duration_seconds=target_duration_seconds,
    )

    return MovieConfig(
        name=name,
        title=name,
        target=target,
        comfy_url=comfy_url,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Yogatik Feature-Length Animation Pipeline")
    parser.add_argument("--script", required=True, help="Path to screenplay (.txt/.fountain)")
    parser.add_argument("--characters", help="Path to character configs JSON")
    parser.add_argument("--width", type=int, default=3840)
    parser.add_argument("--height", type=int, default=2160)
    parser.add_argument("--fps", type=float, default=60.0)
    parser.add_argument("--duration-hours", type=float, default=3.0)
    parser.add_argument("--comfy-url", default="http://127.0.0.1:8188")
    parser.add_argument("--sound-library", help="Path to sound effects library folder")
    parser.add_argument("--output", help="Final output MP4 path")
    parser.add_argument("--parse-only", action="store_true", help="Only parse the script and print breakdown JSON")
    args = parser.parse_args()

    char_configs: dict[str, dict] = {}
    if args.characters:
        try:
            char_configs = json.loads(Path(args.characters).read_text(encoding="utf-8"))
        except Exception as e:
            print(f"Warning: could not load character configs: {e}")

    config = build_feature_config(
        name=args.script.rsplit(".", 1)[0] if args.script else "feature",
        width=args.width,
        height=args.height,
        fps=args.fps,
        duration_hours=args.duration_hours,
        comfy_url=args.comfy_url,
    )

    pipeline = FeatureMoviePipeline(config, sound_library=args.sound_library)

    if args.parse_only:
        breakdown = pipeline.breakdown_script(args.script)
        pipeline.register_characters(breakdown, char_configs)
        print(json.dumps(pipeline_to_breakdown_dict(pipeline, breakdown), indent=2))
        return

    result = pipeline.run_feature(
        script_path=args.script,
        character_configs=char_configs,
        final_output=args.output,
    )

    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()


__all__ = [
    "FeatureMoviePipeline",
    "build_feature_config",
    "main",
]
