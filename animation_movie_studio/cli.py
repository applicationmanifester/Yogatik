#!/usr/bin/env python3
"""
animation-movie-studio / cli.py

Command-line entry point for the animation movie studio.

Examples:
  # Pilot 60-second film at 1080p30
  python cli.py --movie my_feature --seconds 60 --fps 30

  # Full 3-hour feature at 1080p60 (will take many GPU-hours; run in chunks)
  python cli.py --movie epic_feature --seconds 10800 --fps 60 --export-60fps

  # Use an existing storyboard
  python cli.py --movie my_feature --storyboard movies/my_feature/storyboard.json
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

# Allow running both as `python cli.py` and as a module
sys.path.insert(0, str(Path(__file__).resolve().parent))

from pipeline.config import MovieConfig, RenderTarget, ShotDefaults, DEFAULT_FEATURE_TARGETS
from pipeline.pipeline import MoviePipeline


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Yogatik Studio — generalist 30 fps video & animation pipeline"
    )
    parser.add_argument("--movie", required=True, help="Project name")
    parser.add_argument("--width", type=int, default=1920)
    parser.add_argument("--height", type=int, default=1080)
    parser.add_argument("--fps", type=int, default=30, choices=[30, 60])
    parser.add_argument("--seconds", type=float, default=60.0,
                        help="Target duration in seconds (when no script/storyboard is given)")
    parser.add_argument("--storyboard", default=None, help="Path to existing storyboard.json")
    parser.add_argument("--script", default=None, help="Path to any script, story, recap, or screenplay (.txt/.fountain)")
    parser.add_argument("--characters", default=None, help="Path to existing characters.json")
    parser.add_argument("--style", default="cinematic", help="Visual style (cinematic, anime, documentary, photorealistic, 3d, etc.)")
    parser.add_argument("--mode", default="auto", choices=["auto", "video", "ken_burns", "source_clip"],
                        help="Generation mode (auto adapts to installed local models and GPU)")
    parser.add_argument("--source-video", default=None, help="Optional user source MP4 to slice/reframe for B-roll/recaps")
    parser.add_argument("--transition", type=float, default=0.0, help="Optional xfade transition duration in seconds (e.g. 0.25)")
    parser.add_argument("--subtitles", action="store_true", help="Burn generated SRT subtitles into final video")
    parser.add_argument("--export-60fps", action="store_true",
                        help="Also render a 60fps deliverable")
    args = parser.parse_args()

    # Resolve target render spec
    target = next(
        (t for t in DEFAULT_FEATURE_TARGETS
         if t.width == args.width and t.height == args.height and t.fps == args.fps),
        None,
    )
    if target is None:
        target = RenderTarget(
            name=f"{args.width}p{args.fps}",
            width=args.width,
            height=args.height,
            fps=args.fps,
            target_duration_seconds=args.seconds,
        )

    shots_cfg = ShotDefaults(
        generation_mode=args.mode,
        transition_seconds=args.transition,
    )
    config = MovieConfig(
        name=args.movie,
        title=args.movie,
        visual_style=args.style,
        burn_subtitles=args.subtitles,
        source_video_path=args.source_video,
        target=target,
        shots=shots_cfg,
    )
    # Allow custom duration (e.g. 10800s for a 3-hour feature)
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
        script_path=args.script,
        export_60fps=args.export_60fps,
    )


if __name__ == "__main__":
    main()
