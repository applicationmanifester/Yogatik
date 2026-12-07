"""
animation-movie-studio / pipeline / pipeline.py

Top-level orchestrator.

Runs the full feature-length animation pipeline end-to-end:

  1. Load / create storyboard + character registry
  2. Generate per-shot video clips (ComfyUI)
  3. Generate per-shot dialogue + music + ambience (TTS / Music daemons)
  4. Sequence clips + audio into master preview (ffmpeg)
  5. Export final MP4/MOV deliverable(s)

Usage:
    python -m animation_movie_studio.pipeline.pipeline --movie my_feature
"""

from __future__ import annotations

import argparse
import json
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path

from .config import MovieConfig, RenderTarget, ShotDefaults, DEFAULT_FEATURE_TARGETS
from .models import Storyboard, Shot, Scene, Act, AudioCue
from .character_registry import ensure_starter_cast
from .script_parser import ScriptParser
from .shot_generator import ShotGenerator
from .audio_pipeline import AudioPipeline
from .sequencer import Sequencer
from .movie_exporter import MovieExporter
from .render_queue import RenderQueue


def build_default_storyboard(movie_name: str,
                             characters: dict) -> Storyboard:
    """
    Build a short demonstration storyboard so the pipeline can run immediately.
    For a real feature, replace this with your full script breakdown.
    """
    sb = Storyboard(movie_name=movie_name)

    act1 = Act(id="act1", sequence_index=0, title="The Call")
    sb.acts.append(act1)

    scene1 = Scene(id="scene1", act_id="act1", sequence_index=0,
                   title="Village at Dawn", location="mountain village",
                   time_of_day="dawn")
    act1.add_scene(scene1)

    s1 = Shot(
        id="shot_001", scene_id="scene1", act_id="act1",
        sequence_index=0,
        description="A young hero stands on a cliff overlooking the village at sunrise, wind in hair",
        camera="static",
        characters_present=["kai"],
        location="mountain village",
        time_of_day="dawn",
        mood="hopeful",
        duration_seconds=6.0,
    )
    s1.dialogue_cues.append(AudioCue(
        kind="dialogue",
        file_path="Kai: The village is awake. Today I leave to find the truth.",
        start_seconds=0.0,
        duration_seconds=5.0,
    ))
    scene1.add_shot(s1)

    s2 = Shot(
        id="shot_002", scene_id="scene1", act_id="act1",
        sequence_index=1,
        description="Close-up of Kai's determined face as he tightens his jacket",
        camera="zoom",
        characters_present=["kai"],
        location="mountain village",
        time_of_day="dawn",
        mood="resolute",
        duration_seconds=5.0,
    )
    s2.dialogue_cues.append(AudioCue(
        kind="dialogue",
        file_path="Kai: Nothing will stop me now.",
        start_seconds=6.0,
        duration_seconds=4.0,
    ))
    scene1.add_shot(s2)

    scene2 = Scene(id="scene2", act_id="act1", sequence_index=1,
                   title="The Mentor Appears", location="ancient tree",
                   time_of_day="morning")
    act1.add_scene(scene2)

    s3 = Shot(
        id="shot_003", scene_id="scene2", act_id="act1",
        sequence_index=0,
        description="Lyra steps from behind an ancient tree, staff glowing violet",
        camera="pan",
        characters_present=["kai", "lyra"],
        location="ancient tree",
        time_of_day="morning",
        mood="mysterious",
        duration_seconds=7.0,
    )
    s3.dialogue_cues.append(AudioCue(
        kind="dialogue",
        file_path="Lyra: You seek answers, Kai? They lie beyond the valley.",
        start_seconds=11.0,
        duration_seconds=5.0,
    ))
    scene2.add_shot(s3)

    sb.characters = characters
    return sb


class MoviePipeline:
    """
    Coordinates all stages of animated feature production.
    """

    def __init__(self, config: MovieConfig):
        self.config = config

    # ── checkpoint / resume helpers ──────────────────────────────────────

    def _checkpoint_path(self) -> Path:
        return self.config.paths.root / self.config.checkpoint_dir_name / "pipeline_checkpoint.json"

    def _save_checkpoint(self, shot_results: dict[str, str], completed_ids: list[str]) -> None:
        if not self.config.enable_checkpoint:
            return
        cp = {
            "movie": self.config.name,
            "updated_at": datetime.now(timezone.utc).isoformat(),
            "completed_shots": completed_ids,
            "shot_video_paths": shot_results,
        }
        path = self._checkpoint_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(cp, indent=2), encoding="utf-8")

    def _load_checkpoint(self) -> tuple[dict[str, str], list[str]]:
        """Return (shot_video_paths, completed_ids) from an existing checkpoint, or empty."""
        path = self._checkpoint_path()
        if not self.config.enable_checkpoint or not path.exists():
            return {}, []
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            return data.get("shot_video_paths", {}), data.get("completed_shots", [])
        except (json.JSONDecodeError, OSError):
            print(f"[Pipeline] Checkpoint corrupt, ignoring: {path}")
            return {}, []

    def run(self, storyboard_path: str | Path | None = None,
            characters_path: str | Path | None = None,
            script_path: str | Path | None = None,
            export_60fps: bool = False) -> dict[str, str]:
        """
        Execute the full pipeline end-to-end.

        Returns dict of deliverable file paths.
        """
        paths = self.config.paths
        print(f"[Pipeline] Starting movie '{self.config.name}'")
        print(f"[Pipeline] Target: {self.config.target.width}x{self.config.target.height} "
              f"@{self.config.target.fps}fps, "
              f"{self.config.target.target_duration_seconds}s total")

        # ── 1. Characters ───────────────────────────────────────────────
        characters = ensure_starter_cast(paths.characters_dir)
        print(f"[Pipeline] Characters loaded: {list(characters.keys())}")

        # ── 2. Storyboard ───────────────────────────────────────────────
        if storyboard_path and Path(storyboard_path).exists():
            storyboard = Storyboard.load(storyboard_path)
            storyboard.characters.update(characters)
        elif script_path and Path(script_path).exists():
            storyboard = self._storyboard_from_script(script_path, characters)
            storyboard.save(paths.storyboard_path)
        else:
            print("[Pipeline] No storyboard provided — building default pilot storyboard")
            storyboard = build_default_storyboard(self.config.name, characters)
            storyboard.save(paths.storyboard_path)

        shots = storyboard.all_shots()
        print(f"[Pipeline] Total shots: {len(shots)} | storyboard duration: "
              f"{storyboard.total_duration():.1f}s")

        # ── 3. Render queue ─────────────────────────────────────────────
        queue_path = paths.renders_dir / "jobs.json"
        queue = RenderQueue(queue_path)
        for shot in shots:
            queue.add(shot)

        # ── 4. Generate shots ───────────────────────────────────────────
        generator = ShotGenerator(self.config)

        # Load checkpoint for resume support (skip already-completed shots)
        ckpt_paths, ckpt_done = self._load_checkpoint()
        shot_video_paths: dict[str, str] = dict(ckpt_paths)
        shot_audio_paths: dict[str, list[str]] = {}

        shots_to_render = [s for s in shots if s.id not in ckpt_done]
        if ckpt_done:
            print(f"[Pipeline] Resuming: {len(ckpt_done)} shot(s) already completed, "
                  f"{len(shots_to_render)} remaining.")

        pending = queue.list("pending") + queue.list("failed")
        print(f"[Pipeline] Rendering {len(shots_to_render)} shot(s)...")

        def _render_one(shot):
            job = queue.claim()
            try:
                vid = generator.generate(shot, characters)
                if job is not None:
                    queue.complete(job, vid)
                return shot.id, vid, None
            except Exception as exc:
                job_to_fail = job or RenderJobLite(shot_id=shot.id)
                retried = queue.fail(job_to_fail, str(exc))
                return shot.id, None, str(exc)

        completed_ids = list(ckpt_done)
        max_workers = max(1, int(self.config.max_concurrent_shots or 1))

        if max_workers > 1 and len(shots_to_render) > 1:
            with ThreadPoolExecutor(max_workers=max_workers) as pool:
                futures = {pool.submit(_render_one, s): s for s in shots_to_render}
                for fut in as_completed(futures):
                    sid, vid, err = fut.result()
                    if vid:
                        shot_video_paths[sid] = vid
                        completed_ids.append(sid)
                        self._save_checkpoint(shot_video_paths, completed_ids)
                        print(f"[Pipeline] Done shot {sid}: {vid}")
                    else:
                        print(f"[Pipeline] FAILED shot {sid}: {err}")
        else:
            for shot in shots_to_render:
                sid, vid, err = _render_one(shot)
                if vid:
                    shot_video_paths[sid] = vid
                    completed_ids.append(sid)
                    self._save_checkpoint(shot_video_paths, completed_ids)
                    print(f"[Pipeline] Done shot {sid}: {vid}")
                else:
                    print(f"[Pipeline] FAILED shot {sid}: {err}")

        # ── 5. Audio ────────────────────────────────────────────────────
        audio = AudioPipeline(self.config)
        print("[Pipeline] Generating audio assets...")

        total_dur = storyboard.total_duration()
        music_bed = audio.generate_music_bed(
            duration_seconds=total_dur,
            mood=self.config.genre or "adventure",
            style="cinematic orchestral",
        )

        for shot in shots:
            cues = audio.generate_dialogue(shot, characters)
            shot_audio_paths[shot.id] = cues

        # Ambience per scene (one bed per unique location/time)
        seen_ambience = set()
        for shot in shots:
            key = (shot.location, shot.time_of_day)
            if key in seen_ambience:
                continue
            seen_ambience.add(key)
            audio.generate_ambience(
                location=shot.location,
                time_of_day=shot.time_of_day,
                duration_seconds=shot.duration_seconds,
            )

        print("[Pipeline] Audio assets generated.")

        # ── 6. Sequence ─────────────────────────────────────────────────
        sequencer = Sequencer(self.config)
        masters = sequencer.assemble(
            storyboard,
            shot_video_paths,
            shot_audio_paths,
            music_bed_path=music_bed,
        )
        print(f"[Pipeline] Master preview: {masters['master_preview']}")

        # ── 7. Export ───────────────────────────────────────────────────
        exporter = MovieExporter(self.config)
        deliverables = exporter.export(
            preview_path=masters["master_preview"],
            movie_name=self.config.name,
            also_60fps=export_60fps,
        )
        print("[Pipeline] Export complete:")
        for label, path in deliverables.items():
            print(f"  - {label}: {path}")

        return deliverables

    def _storyboard_from_script(self, script_path: str | Path, characters: dict) -> Storyboard:
        """Convert any text script, Fountain screenplay, or prose recap into a Storyboard."""
        breakdown = ScriptParser().parse_file(script_path)
        sb = Storyboard(movie_name=self.config.name, characters=dict(characters))
        act = Act(id="act1", sequence_index=0, title=breakdown.title or self.config.title)
        sb.acts.append(act)

        valid_tods = ("dawn", "morning", "noon", "afternoon", "dusk", "night")
        valid_cams = ("static", "pan", "tilt", "dolly", "zoom", "handheld", "crane")

        for sc_idx, sc in enumerate(breakdown.scenes):
            tod = sc.time_of_day.lower() if sc.time_of_day.lower() in valid_tods else "morning"
            scene = Scene(
                id=f"scene_{sc_idx + 1}",
                act_id=act.id,
                sequence_index=sc_idx,
                title=sc.heading or f"Scene {sc_idx + 1}",
                location=sc.location or "story scene",
                time_of_day=tod,
            )
            act.add_scene(scene)
            for sh_idx, sh in enumerate(sc.shots):
                cam = sh.camera if sh.camera in valid_cams else "static"
                cues = [
                    AudioCue(
                        kind="dialogue",
                        file_path=f"{c.character}: {c.text}".strip(": "),
                        start_seconds=float(c.start_time or 0.1),
                        duration_seconds=sh.duration_seconds,
                    )
                    for c in sh.dialogue
                ]
                shot = Shot(
                    id=f"shot_{sc_idx + 1:02d}_{sh_idx + 1:03d}",
                    scene_id=scene.id,
                    act_id=act.id,
                    sequence_index=sh_idx,
                    description=sh.action or f"Scene {sc_idx + 1} shot {sh_idx + 1}",
                    camera=cam,
                    characters_present=[c.lower().replace(" ", "_") for c in sh.characters],
                    location=scene.location,
                    time_of_day=tod,
                    mood=sh.mood or "neutral",
                    duration_seconds=sh.duration_seconds,
                    dialogue_cues=cues,
                )
                scene.add_shot(shot)
        return sb


class RenderJobLite:
    """Lightweight stand-in used when queue.claim() returns None."""
    def __init__(self, shot_id: str):
        self.shot_id = shot_id


def main() -> None:
    parser = argparse.ArgumentParser(description="Animation Movie Studio pipeline")
    parser.add_argument("--movie", required=True, help="Movie project name")
    parser.add_argument("--width", type=int, default=1920)
    parser.add_argument("--height", type=int, default=1080)
    parser.add_argument("--fps", type=int, default=30, choices=[30, 60])
    parser.add_argument("--seconds", type=float, default=60.0,
                        help="Total movie duration (default pilot: 60s)")
    parser.add_argument("--storyboard", default=None, help="Path to existing storyboard.json")
    parser.add_argument("--characters", default=None, help="Path to existing characters.json")
    parser.add_argument("--export-60fps", action="store_true")
    args = parser.parse_args()

    target = None
    for t in DEFAULT_FEATURE_TARGETS:
        if t.width == args.width and t.height == args.height and t.fps == args.fps:
            target = t
            break
    if target is None:
        target = RenderTarget(
            name=f"{args.width}p{args.fps}",
            width=args.width, height=args.height, fps=args.fps,
            target_duration_seconds=args.seconds,
        )

    config = MovieConfig(
        name=args.movie,
        title=args.movie,
        target=target,
    )
    # Override duration for pilot runs
    config.target = RenderTarget(
        name=config.target.name,
        width=config.target.width,
        height=config.target.height,
        fps=config.target.fps,
        target_duration_seconds=args.seconds,
    )

    pipeline = MoviePipeline(config)
    pipeline.run(
        storyboard_path=args.storyboard,
        characters_path=args.characters,
        export_60fps=args.export_60fps,
    )


if __name__ == "__main__":
    main()


__all__ = ["MoviePipeline", "build_default_storyboard", "main"]