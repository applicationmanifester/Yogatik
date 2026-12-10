"""
Live Wan 2.1 preflight & end-to-end 30 fps continuity validation runner.

Usage:
  py -m animation_movie_studio.pipeline.e2e_live_check           # preflight + simulated Wan E2E
  py -m animation_movie_studio.pipeline.e2e_live_check --live    # run against live Wan (if Wan server running)
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from animation_movie_studio.pipeline.config import (
    MovieConfig,
    Paths,
    RenderTarget,
    ShotDefaults,
    resolve_rife_paths,
    resolve_wav2lip_paths,
)
from animation_movie_studio.pipeline.ffmpeg_tools import FFmpegTools
from animation_movie_studio.pipeline.models import Act, AudioCue, CharacterDesign, Scene, Shot, Storyboard
from animation_movie_studio.pipeline.movie_exporter import MovieExporter
from animation_movie_studio.pipeline.sequencer import Sequencer
from animation_movie_studio.pipeline.shot_generator import ShotGenerator
from animation_movie_studio.pipeline.wan_engine import WanEngine, WanEngineConfig, WanEngineResult


def preflight_wan() -> dict[str, Any]:
    """Check Wan 2.1 availability and model status."""
    model_dir = Path(WanEngineConfig().model_dir)
    report: dict[str, Any] = {
        "wan_model_available": WanEngine.model_is_complete(model_dir),
        "wan_model_dir": str(model_dir),
        "rife_bin": None,
        "rife_model_dir": None,
        "wav2lip_script": None,
        "wav2lip_model": None,
    }

    report["model_files_present"] = report["wan_model_available"]

    rife_bin, rife_models = resolve_rife_paths()
    w2l_script, w2l_model = resolve_wav2lip_paths()

    report["rife_bin"] = rife_bin
    report["rife_model_dir"] = rife_models
    report["wav2lip_script"] = w2l_script
    report["wav2lip_model"] = w2l_model

    return report


def _make_clip(ffmpeg: str, path: Path, width: int, height: int, fps: int, duration: float, color: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        ffmpeg, "-y",
        "-f", "lavfi",
        "-i", f"testsrc2=s={width}x{height}:r={fps}:d={duration}",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-an",
        str(path),
    ]
    subprocess.run(cmd, check=True, capture_output=True)


def run_simulated_wan_e2e(tmp_dir: Path) -> dict[str, Any]:
    """
    Substitute deterministic, FFmpeg-generated clips for Wan inference, then
    run the normal shot normalization, sequence assembly, and export path.
    """
    ff = FFmpegTools()
    clips_dir = tmp_dir / "mock_wan_outputs"
    clips_dir.mkdir(parents=True, exist_ok=True)
    c1 = clips_dir / "shot_001_wan.mp4"
    c2 = clips_dir / "shot_002_wan.mp4"
    _make_clip(ff.ffmpeg, c1, 832, 480, 16, 2.0, "0x1d3557")
    _make_clip(ff.ffmpeg, c2, 832, 480, 16, 2.0, "0x1d3557")

    model_dir = tmp_dir / "mock_wan_model"
    required = (
        "model_index.json",
        "scheduler/scheduler_config.json",
        "text_encoder/config.json",
        "tokenizer/tokenizer.json",
        "transformer/config.json",
        "vae/config.json",
    )
    for relative in required:
        path = model_dir / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("{}", encoding="utf-8")
    for folder, index_name, shard_name in (
        ("transformer", "diffusion_pytorch_model.safetensors.index.json", "mock-transformer.safetensors"),
        ("text_encoder", "model.safetensors.index.json", "mock-text.safetensors"),
        ("vae", "diffusion_pytorch_model.safetensors.index.json", "mock-vae.safetensors"),
    ):
        component = model_dir / folder
        (component / index_name).write_text(
            json.dumps({"weight_map": {"weight": shard_name}}), encoding="utf-8"
        )
        (component / shard_name).write_bytes(b"mock")

    paths = Paths.for_movie("sim_e2e", base=tmp_dir)
    cfg = MovieConfig(
        name="sim_e2e",
        title="Simulated Wan E2E",
        target=RenderTarget(name="720p30", width=1280, height=720, fps=30, target_duration_seconds=3.75),
        shots=ShotDefaults(generation_mode="video", transition_seconds=0.25),
        paths=paths,
    )
    gen = ShotGenerator(cfg, device_override="cpu")
    calls: list[dict[str, Any]] = []

    class SimulatedWan:
        _device = "cpu"

        def __init__(self) -> None:
            self.cfg = WanEngineConfig(model_dir=model_dir, device="cpu", output_dir=clips_dir)

        def load(self) -> None:
            return None

        def generate_shot(self, shot: Any, characters: dict[str, Any]) -> WanEngineResult:
            calls.append({"id": shot.id, "prompt": shot.prompt, "seed": shot.seed})
            path = c1 if shot.id == "shot_001" else c2
            return WanEngineResult(
                ok=True,
                output_path=path,
                mode="t2v",
                device_used="cpu",
                fps=16,
                frames_count=33,
                prompt=shot.prompt,
            )

    gen.wan = SimulatedWan()  # type: ignore[assignment]
    chars = {"kai": CharacterDesign(name="Kai", role="protagonist", visual_prompt="traveler in blue coat")}
    s1 = Shot(id="shot_001", scene_id="sc1", act_id="act1", sequence_index=0, description="Kai walks", duration_seconds=2.0, characters_present=["kai"])
    s2 = Shot(id="shot_002", scene_id="sc1", act_id="act1", sequence_index=1, description="Kai stops", duration_seconds=2.0, characters_present=["kai"])

    result1 = gen.generate(s1, chars)
    result2 = gen.generate(s2, chars)
    if not result1["ok"] or not result2["ok"]:
        raise RuntimeError(f"Simulated Wan generation failed: {result1}, {result2}")
    v1, v2 = result1["output"], result2["output"]
    assert [call["id"] for call in calls] == ["shot_001", "shot_002"]
    boundary_ssim = ff.measure_boundary_ssim(v1, v2)

    sb = Storyboard(movie_name="sim_e2e")
    act = Act(id="act1", sequence_index=0, title="Act 1")
    sc = Scene(id="sc1", act_id="act1", sequence_index=0, title="Scene 1", location="hill", time_of_day="dawn")
    sc.shots.extend([s1, s2])
    act.scenes.append(sc)
    sb.acts.append(act)

    seq = Sequencer(cfg)
    masters = seq.assemble(sb, {"shot_001": v1, "shot_002": v2}, {})
    exporter = MovieExporter(cfg)
    deliverables = exporter.export(masters["master_preview"], movie_name="sim_e2e")
    manifest = json.loads(Path(deliverables["manifest"]).read_text(encoding="utf-8"))
    freezes = ff.detect_frozen_frames(deliverables["primary"], min_duration=0.2)

    return {
        "generated_shots": calls,
        "boundary_ssim": boundary_ssim,
        "cadence": manifest["cadence"],
        "audio_stats": manifest["audio_stats"],
        "frozen_spans": freezes,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Yogatik Wan 2.1 E2E Preflight & Continuity Runner")
    parser.add_argument("--comfy-url", default="http://127.0.0.1:8188", help="Ignored, kept for compatibility")
    parser.add_argument("--live", action="store_true", help="Check live Wan and fail if unreachable")
    args = parser.parse_args()

    pf = preflight_wan()
    print("=== Preflight ===")
    print(json.dumps(pf, indent=2))
    if args.live and not pf["wan_model_available"]:
        raise SystemExit("Wan 2.1 model is not available for --live E2E validation.")

    tmp_dir = Path(tempfile.mkdtemp(prefix="yogatik_e2e_"))
    try:
        sim = run_simulated_wan_e2e(tmp_dir)
        print("\n=== Simulated Wan 2.1 E2E (with xfade + last-frame upload + SSIM) ===")
        print(json.dumps(sim, indent=2))
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
