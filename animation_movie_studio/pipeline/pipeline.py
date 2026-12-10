"""
animation-movie-studio / pipeline / pipeline.py

Top-level orchestrator — production-grade.

Stages:
  1. Validate config + storyboard (fail fast on missing/invalid shots)
  2. Load/create characters
  3. Generate per-shot video clips (native + retry + device fallback)
  4. Generate per-shot dialogue/music/ambience (parallel with video)
  5. Sequence clips + audio into master preview (AV sync validated)
  6. Export final MP4/MOV deliverable(s)

Resilience:
  - Checkpoint after every shot (resume from any point)
  - Failed shots do NOT abort the whole pipeline
  - Audio + video stages can run in parallel
  - Pre-validation of all shot paths before expensive sequencing
  - All public methods raise PipelineError subclasses — never silent fails
"""

from __future__ import annotations

import argparse
import json
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .config import MovieConfig, RenderTarget, ShotDefaults, DEFAULT_FEATURE_TARGETS
from .models import Storyboard, Shot, Scene, Act, AudioCue
from .character_registry import ensure_starter_cast
from .script_parser import ScriptParser
from .shot_generator import ShotGenerator
from .audio_pipeline import AudioPipeline, DaemonError
from .ffmpeg_tools import FFmpegTools
from .sequencer import Sequencer
from .movie_exporter import MovieExporter
from .player_integration import PlayerIntegration
from .render_queue import RenderQueue

__all__ = [
    "MoviePipeline",
    "PipelineError",
    "StoryboardValidationError",
    "build_default_storyboard",
    "main",
]


# ---------------------------------------------------------------------------
# Exceptions
# ---------------------------------------------------------------------------

class PipelineError(Exception):
    """Base exception for all pipeline failures."""


class StoryboardValidationError(PipelineError):
    """Raised when the storyboard fails pre-flight validation."""


# ---------------------------------------------------------------------------
# Default storyboard builder (pilot mode)
# ---------------------------------------------------------------------------

def build_default_storyboard(movie_name: str, characters: dict) -> Storyboard:
    """Build a short demonstration storyboard so the pipeline can run immediately."""
    sb = Storyboard(movie_name=movie_name)

    act1 = Act(id="act1", sequence_index=0, title="The Call")
    sb.acts.append(act1)

    scene1 = Scene(
        id="scene1", act_id="act1", sequence_index=0,
        title="Village at Dawn", location="mountain village", time_of_day="dawn",
    )
    act1.add_scene(scene1)

    s1 = Shot(
        id="shot_001", scene_id="scene1", act_id="act1", sequence_index=0,
        description="A young hero stands on a cliff overlooking the village at sunrise, wind in hair",
        camera="static", characters_present=["kai"], location="mountain village",
        time_of_day="dawn", mood="hopeful", duration_seconds=6.0,
    )
    s1.dialogue_cues.append(AudioCue(
        kind="dialogue",
        file_path="Kai: The village is awake. Today I leave to find the truth.",
        start_seconds=0.0, duration_seconds=5.0,
    ))
    scene1.add_shot(s1)

    s2 = Shot(
        id="shot_002", scene_id="scene1", act_id="act1", sequence_index=1,
        description="Close-up of Kai's determined face as he tightens his jacket",
        camera="zoom", characters_present=["kai"], location="mountain village",
        time_of_day="dawn", mood="resolute", duration_seconds=5.0,
    )
    s2.dialogue_cues.append(AudioCue(
        kind="dialogue",
        file_path="Kai: Nothing will stop me now.",
        start_seconds=6.0, duration_seconds=4.0,
    ))
    scene1.add_shot(s2)

    scene2 = Scene(
        id="scene2", act_id="act1", sequence_index=1,
        title="The Mentor Appears", location="ancient tree", time_of_day="morning",
    )
    act1.add_scene(scene2)

    s3 = Shot(
        id="shot_003", scene_id="scene2", act_id="act1", sequence_index=0,
        description="Lyra steps from behind an ancient tree, staff glowing violet",
        camera="pan", characters_present=["kai", "lyra"], location="ancient tree",
        time_of_day="morning", mood="mysterious", duration_seconds=7.0,
    )
    s3.dialogue_cues.append(AudioCue(
        kind="dialogue",
        file_path="Lyra: You seek answers, Kai? They lie beyond the valley.",
        start_seconds=11.0, duration_seconds=5.0,
    ))
    scene2.add_shot(s3)

    sb.characters = characters
    return sb


# ---------------------------------------------------------------------------
# MoviePipeline
# ---------------------------------------------------------------------------

class MoviePipeline:
    """
    Coordinates all stages of animated feature production.

    Attributes:
      config: MovieConfig instance.
      shots_completed: list of shot IDs successfully rendered.
      shots_failed: list of shot IDs that failed after max retries.
    """

    def __init__(self, config: MovieConfig):
        self.config = config
        self.shots_completed: list[str] = []
        self.shots_failed: list[str] = []

    # ── checkpoint / resume ──────────────────────────────────────────────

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
            "failed_shots": self.shots_failed,
        }
        path = self._checkpoint_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(cp, indent=2), encoding="utf-8")
        tmp.replace(path)  # atomic rename

    def _load_checkpoint(self) -> tuple[dict[str, str], list[str]]:
        """Return (shot_video_paths, completed_ids) from an existing checkpoint."""
        path = self._checkpoint_path()
        if not self.config.enable_checkpoint or not path.exists():
            return {}, []
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            self.shots_failed = list(data.get("failed_shots", []))
            return data.get("shot_video_paths", {}), data.get("completed_shots", [])
        except (json.JSONDecodeError, OSError):
            print(f"[Pipeline] Checkpoint corrupt, ignoring: {path}")
            return {}, []

    # ── pre-flight validation ────────────────────────────────────────────

    def _validate_storyboard(self, storyboard: Storyboard) -> None:
        """Fail fast if the storyboard has missing/invalid shots."""
        shots = storyboard.all_shots()
        if not shots:
            raise StoryboardValidationError("Storyboard contains no shots")

        errors: list[str] = []
        for shot in shots:
            if not shot.id or not shot.id.strip():
                errors.append(f"Shot with missing id in {shot.scene_id}")
                continue
            if not shot.description or not shot.description.strip():
                errors.append(f"Shot {shot.id} has empty description")
            if shot.duration_seconds is None or shot.duration_seconds <= 0:
                errors.append(f"Shot {shot.id} has invalid duration: {shot.duration_seconds}")
            if not shot.characters_present:
                errors.append(f"Shot {shot.id} has no characters present")

        if errors:
            raise StoryboardValidationError(
                "Storyboard validation failed:\n  - " + "\n  - ".join(errors)
            )

    # ── run ──────────────────────────────────────────────────────────────

    def run(
        self,
        storyboard_path: str | Path | None = None,
        characters_path: str | Path | None = None,
        script_path: str | Path | None = None,
        export_60fps: bool = False,
        parallel_audio: bool = True,
    ) -> dict[str, str]:
        """
        Execute the full pipeline end-to-end.

        Returns dict of deliverable file paths.
        """
        paths = self.config.paths
        print(f"[Pipeline] Starting movie '{self.config.name}'")
        print(
            f"[Pipeline] Target: {self.config.target.width}x{self.config.target.height} "
            f"@{self.config.target.fps}fps, "
            f"{self.config.target.target_duration_seconds}s total"
        )

        # ── 0. Pre-validate config paths ──
        for p in (paths.root, paths.shots_dir, paths.audio_dir, paths.renders_dir):
            try:
                p.mkdir(parents=True, exist_ok=True)
            except OSError as exc:
                raise PipelineError(f"Cannot create directory {p}: {exc}") from exc

        # ── 1. Characters ──
        characters = ensure_starter_cast(paths.characters_dir)
        print(f"[Pipeline] Characters loaded: {list(characters.keys())}")

        # ── 2. Storyboard ──
        if storyboard_path and Path(storyboard_path).exists():
            storyboard = Storyboard.load(storyboard_path)
            storyboard.characters.update(characters)
            print(f"[Pipeline] Loaded storyboard: {storyboard_path}")
        elif script_path and Path(script_path).exists():
            storyboard = self._storyboard_from_script(script_path, characters)
            storyboard.save(paths.storyboard_path)
            print(f"[Pipeline] Built storyboard from script: {script_path}")
        else:
            print("[Pipeline] No storyboard provided — building default pilot storyboard")
            storyboard = build_default_storyboard(self.config.name, characters)
            storyboard.save(paths.storyboard_path)

        # Validate before spending GPU cycles
        self._validate_storyboard(storyboard)

        shots = storyboard.all_shots()
        print(f"[Pipeline] Total shots: {len(shots)} | storyboard duration: "
              f"{storyboard.total_duration():.1f}s")

        # ── 3. Render queue ──
        queue_path = paths.renders_dir / "jobs.json"
        queue = RenderQueue(queue_path)
        for shot in shots:
            queue.add(shot)

        # ── 4. Generate shots ──
        generator = ShotGenerator(self.config)
        ckpt_paths, ckpt_done = self._load_checkpoint()
        shot_video_paths: dict[str, str] = dict(ckpt_paths)
        shot_audio_paths: dict[str, list[str]] = {}

        shots_to_render = [s for s in shots if s.id not in ckpt_done]
        if ckpt_done:
            print(
                f"[Pipeline] Resuming: {len(ckpt_done)} shot(s) already completed, "
                f"{len(shots_to_render)} remaining."
            )

        pending = queue.list("pending") + queue.list("failed")
        print(f"[Pipeline] Rendering {len(shots_to_render)} shot(s)...")

        def _render_one(shot: Shot) -> tuple[str, str | None, str | None]:
            job = queue.claim()
            try:
                result = generator.generate(shot, characters)
                vid = result.get("output")
                if job is not None:
                    queue.complete(job, vid or "")
                return shot.id, vid, result.get("error")
            except Exception as exc:
                job_to_fail = job
                if job is None:
                    from .render_queue import RenderJobLite  # local import
                    job_to_fail = RenderJobLite(shot_id=shot.id)
                if queue is not None:
                    queue.fail(job_to_fail, str(exc))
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
                        self.shots_completed.append(sid)
                        self._save_checkpoint(shot_video_paths, completed_ids)
                        print(f"[Pipeline] Done shot {sid}: {vid}")
                    else:
                        self.shots_failed.append(sid)
                        print(f"[Pipeline] FAILED shot {sid}: {err}")
                        self._save_checkpoint(shot_video_paths, completed_ids)
        else:
            for shot in shots_to_render:
                sid, vid, err = _render_one(shot)
                if vid:
                    shot_video_paths[sid] = vid
                    completed_ids.append(sid)
                    self.shots_completed.append(sid)
                    print(f"[Pipeline] Done shot {sid}: {vid}")
                else:
                    self.shots_failed.append(sid)
                    print(f"[Pipeline] FAILED shot {sid}: {err}")
                self._save_checkpoint(shot_video_paths, completed_ids)

        # Fail fast if NO shots succeeded at all (nothing to sequence)
        if not shot_video_paths:
            raise PipelineError(
                f"All {len(shots)} shots failed to render. "
                f"Check generator logs and device configuration."
            )

        # ── 5. Audio (parallel with remaining sequencing prep) ──
        audio = AudioPipeline(self.config)
        print("[Pipeline] Generating audio assets...")

        total_dur = storyboard.total_duration()
        try:
            music_bed = audio.generate_music_bed(
                duration_seconds=total_dur,
                mood=self.config.genre or "adventure",
                style="cinematic orchestral",
            )
        except DaemonError as exc:
            if not self.config.shots.allow_procedural_fallback:
                raise
            silent_bed = paths.audio_dir / "music_bed_silent.wav"
            audio.ffmpeg.generate_silent_audio(silent_bed, total_dur)
            music_bed = str(silent_bed)
            print(f"[Pipeline] Music service unavailable; using silence for preview: {exc}")

        if parallel_audio:
            # Dialogue + ambience generation can happen in parallel threads
            # since they're independent per-shot HTTP daemon calls.
            audio_results: dict[str, list[str]] = {}

            def _gen_audio(shot: Shot) -> tuple[str, list[str]]:
                try:
                    cues = audio.generate_dialogue(shot, characters)
                except DaemonError as exc:
                    if not self.config.shots.allow_procedural_fallback:
                        raise
                    print(f"[Pipeline] Dialogue service unavailable for {shot.id}; continuing without speech: {exc}")
                    cues = []
                return shot.id, cues

            max_audio_workers = min(len(shots), 4)
            with ThreadPoolExecutor(max_workers=max_audio_workers) as pool:
                futures = {pool.submit(_gen_audio, s): s for s in shots}
                for fut in as_completed(futures):
                    sid, cues = fut.result()
                    shot_audio_paths[sid] = cues
                    audio_results[sid] = cues
        else:
            for shot in shots:
                try:
                    cues = audio.generate_dialogue(shot, characters)
                except DaemonError as exc:
                    if not self.config.shots.allow_procedural_fallback:
                        raise
                    print(f"[Pipeline] Dialogue service unavailable for {shot.id}; continuing without speech: {exc}")
                    cues = []
                shot_audio_paths[shot.id] = cues

        # Ambience per scene (one bed per unique location/time)
        seen_ambience = set()
        for shot in shots:
            key = (shot.location, shot.time_of_day)
            if key in seen_ambience:
                continue
            seen_ambience.add(key)
            try:
                audio.generate_ambience(
                    location=shot.location,
                    time_of_day=shot.time_of_day,
                    duration_seconds=float(shot.duration_seconds or 3.0),
                )
            except Exception as exc:
                print(f"[Pipeline] Ambience failed for {key}: {exc} (non-fatal)")

        print("[Pipeline] Audio assets generated.")

        # ── 6. Sequence ──
        sequencer = Sequencer(self.config)
        masters = sequencer.assemble(
            storyboard,
            shot_video_paths,
            shot_audio_paths,
            music_bed_path=music_bed,
        )
        if self.config.burn_subtitles:
            sequence_dir = paths.renders_dir / "sequence"
            subtitle_path = sequence_dir / "subtitles.srt"
            self._write_subtitles(storyboard, subtitle_path)
            subtitled_preview = sequence_dir / "master_preview_subtitled.mp4"
            ffmpeg = FFmpegTools(ffmpeg_bin=self.config.ffmpeg_bin, ffprobe_bin=self.config.ffprobe_bin)
            ffmpeg.burn_subtitles(masters["master_preview"], subtitle_path, subtitled_preview)
            masters["master_preview"] = str(subtitled_preview)
        print(f"[Pipeline] Master preview: {masters['master_preview']}")

        # ── 7. Export ──
        exporter = MovieExporter(self.config)
        deliverables = exporter.export(
            preview_path=masters["master_preview"],
            movie_name=self.config.name,
            also_60fps=export_60fps,
        )
        print("[Pipeline] Export complete:")
        for label, path in deliverables.items():
            print(f"  - {label}: {path}")

        # ── 8. Notify inbuilt player ──
        # Resolve IPC bridge & notification log relative to pipeline package
        # (MovieConfig may not yet declare these fields; fall back gracefully.)
        pipeline_dir = Path(__file__).resolve().parent
        default_bridge = pipeline_dir.parent / "bridge" / "ipc_bridge.js"
        default_notification_log = pipeline_dir.parent / "bridge" / "player_notifications.jsonl"

        player = PlayerIntegration(
            ipc_bridge_path=getattr(self.config, "bridge_path", None)
            or str(default_bridge),
            notification_log=getattr(self.config, "notification_log_path", None)
            or str(default_notification_log),
            auto_play=True,
        )
        primary = deliverables.get("mp4") or deliverables.get("mov") or \
                  deliverables.get("mkv") or deliverables.get("webm")
        if primary:
            try:
                notification = player.notify_movie_ready(
                    movie_name=self.config.name,
                    primary_path=primary,
                    duration_seconds=self.config.target.target_duration_seconds,
                    width=self.config.target.width,
                    height=self.config.target.height,
                    fps=self.config.target.fps,
                    variants={k: v for k, v in deliverables.items() if k != "mp4"},
                )
                print(
                    f"[Pipeline] Player notified: {notification.movie_name} -> "
                    f"{notification.primary_path}"
                )
            except PlayerIntegrationError as exc:
                print(f"[Pipeline] Player notification failed (non-fatal): {exc}")
        else:
            print("[Pipeline] No deliverable found — skipping player notification.")

        # Summary
        print(f"[Pipeline] Summary: {len(self.shots_completed)} succeeded, "
              f"{len(self.shots_failed)} failed")
        if self.shots_failed:
            print(f"[Pipeline] Failed shots: {', '.join(self.shots_failed)}")

        return deliverables

    @staticmethod
    def _write_subtitles(storyboard: Storyboard, output_path: Path) -> Path:
        """Write storyboard dialogue cues as an SRT timeline."""
        def stamp(seconds: float) -> str:
            millis = max(0, round(seconds * 1000))
            hours, millis = divmod(millis, 3_600_000)
            minutes, millis = divmod(millis, 60_000)
            secs, millis = divmod(millis, 1_000)
            return f"{hours:02d}:{minutes:02d}:{secs:02d},{millis:03d}"

        entries: list[str] = []
        cursor = 0.0
        for shot in storyboard.all_shots():
            shot_duration = max(0.0, float(shot.duration_seconds or 0.0))
            for cue in shot.dialogue_cues:
                text = AudioPipeline._cue_text(cue).replace("\r", " ").replace("\n", " ").strip()
                if not text:
                    continue
                start = cursor + max(0.0, float(cue.start_seconds or 0.0))
                duration = float(cue.duration_seconds or 0.0)
                if duration <= 0:
                    duration = min(4.0, max(1.0, len(text) / 14.0))
                end = min(cursor + shot_duration, start + duration)
                if end <= start:
                    continue
                entries.append(f"{len(entries) + 1}\n{stamp(start)} --> {stamp(end)}\n{text}\n")
            cursor += shot_duration

        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text("\n".join(entries), encoding="utf-8-sig")
        return output_path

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
                        duration_seconds=float(sh.duration_seconds),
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
                    duration_seconds=float(sh.duration_seconds),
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
