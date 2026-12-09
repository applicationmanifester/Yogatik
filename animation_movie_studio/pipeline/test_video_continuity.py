"""
Repeatable multi-shot & multi-clip validation suite for the Yogatik-ComfyUI
video-generation pipeline.

Tests:
  1. Workflow graph integrity (CLIP wiring, LoRA chaining, deterministic seeds,
     camera-motion constraints, reference-image conditioning).
  2. Native fps (16/24 fps) -> 30 fps CFR interpolation & single-pass scaling.
  3. Multi-shot sequence assembly (mixed 16/24/30 fps, trim & tpad freeze-pad,
     timed dialogue cues, music crossfades, EBU R128 loudnorm, peak limiting).
  4. AmbienceMixer scene mixing with sidechain ducking and no clipping.
  5. MovieExporter manifest cadence & audio verification.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from animation_movie_studio.pipeline.ambience_mixer import AmbienceMixer, SceneMix, SoundCue
from animation_movie_studio.pipeline.audio_pipeline import AudioPipeline
from animation_movie_studio.pipeline.config import MovieConfig, Paths, RenderTarget, ShotDefaults, resolve_rife_paths, resolve_wav2lip_paths
from animation_movie_studio.pipeline.e2e_live_check import run_simulated_comfy_e2e
from animation_movie_studio.pipeline.feature_pipeline import FeatureMoviePipeline
from animation_movie_studio.pipeline.ffmpeg_tools import FFmpegTools
from animation_movie_studio.pipeline.lip_sync import LipSyncBackend, LipSyncJob, LipSyncPipeline
from animation_movie_studio.pipeline.models import Act, AudioCue, CharacterDesign, Scene, Shot, Storyboard, VoiceProfile
from animation_movie_studio.pipeline.movie_exporter import MovieExporter
from animation_movie_studio.pipeline.pipeline import MoviePipeline
from animation_movie_studio.pipeline.script_parser import ScriptParser
from animation_movie_studio.pipeline.sequencer import Sequencer
from animation_movie_studio.pipeline.shot_generator import ShotGenerator
from animation_movie_studio.pipeline.upscaler import UpscaleBackend, UpscaleJob, VideoUpscaler


def _make_synthetic_clip(ffmpeg: str, path: Path, width: int, height: int, fps: int, duration: float, color: str, freq: int | None = None) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        ffmpeg, "-y",
        "-f", "lavfi",
        "-i", f"color=c={color}:s={width}x{height}:r={fps}:d={duration}",
    ]
    if freq is not None:
        cmd += ["-f", "lavfi", "-i", f"sine=frequency={freq}:sample_rate=48000:duration={duration}"]
        cmd += ["-c:a", "aac", "-b:a", "128k"]
    else:
        cmd += ["-an"]
    cmd += [
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
        str(path),
    ]
    subprocess.run(cmd, check=True, capture_output=True)


def _make_tone_wav(ffmpeg: str, path: Path, duration: float, freq: int, volume: float = 0.25) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        ffmpeg, "-y",
        "-f", "lavfi",
        "-i", f"sine=frequency={freq}:sample_rate=48000:duration={duration}",
        "-af", f"volume={volume},afade=t=in:d=0.02,afade=t=out:st={max(0.0, duration - 0.02):.3f}:d=0.02",
        "-c:a", "pcm_s16le", "-ac", "2", "-ar", "48000",
        str(path),
    ]
    subprocess.run(cmd, check=True, capture_output=True)


def test_workflow_graph_and_determinism(tmp_path: Path) -> None:
    tmp_dir = tmp_path
    paths = Paths.for_movie("wf_test", base=tmp_dir)
    cfg = MovieConfig(name="wf_test", title="WF Test", paths=paths)
    gen = ShotGenerator(cfg)
    chars = {
        "kai": CharacterDesign(
            name="Kai",
            role="protagonist",
            visual_prompt="young traveler, blue scarf, cel shaded",
            negative_prompt="hat, glasses",
            lora="kai_v1.safetensors",
            style_notes="90s anime",
        )
    }
    shot = Shot(
        id="shot_001", scene_id="scene1", act_id="act1", sequence_index=0,
        description="Kai looks over the ridge", camera="pan",
        characters_present=["kai"], location="ridge", time_of_day="dawn", mood="hopeful",
        duration_seconds=3.0,
    )
    wf1 = gen._build_workflow(shot, chars, uploaded_ref="prev_last.png")
    wf2 = gen._build_workflow(shot, chars, uploaded_ref="prev_last.png")

    # Deterministic seed
    assert wf1["5"]["inputs"]["seed"] == wf2["5"]["inputs"]["seed"]
    # CLIPTextEncode properly wired through LoraLoader
    assert wf1["20"]["class_type"] == "LoraLoader"
    assert wf1["2"]["inputs"]["clip"] == ["20", 1]
    assert wf1["3"]["inputs"]["clip"] == ["20", 1]
    assert wf1["5"]["inputs"]["model"] == ["20", 0]
    # Reference conditioning wired
    assert wf1["10"]["class_type"] == "LoadImage"
    assert wf1["10"]["inputs"]["image"] == "prev_last.png"
    assert wf1["5"]["inputs"]["denoise"] < 1.0
    # Camera constraint & anti-flicker negative
    assert "smooth slow horizontal camera pan" in wf1["2"]["inputs"]["text"]
    assert "flicker" in wf1["3"]["inputs"]["text"]
    print("PASS test_workflow_graph_and_determinism")


def test_multi_shot_30fps_and_audio_continuity(tmp_path: Path) -> dict:
    tmp_dir = tmp_path
    paths = Paths.for_movie("continuity_test", base=tmp_dir)
    cfg = MovieConfig(
        name="continuity_test",
        title="Continuity Test",
        target=RenderTarget(name="720p30", width=1280, height=720, fps=30, target_duration_seconds=6.0),
        paths=paths,
    )
    ff = FFmpegTools(ffmpeg_bin=cfg.ffmpeg_bin, ffprobe_bin=cfg.ffprobe_bin)
    gen = ShotGenerator(cfg)

    # Simulate 3 ComfyUI shots at heterogeneous native frame rates & resolutions:
    # Shot 1: Wan-like 16 fps @ 832x480, 2.0s (shorter than 2.5s target -> tests tpad)
    # Shot 2: Hunyuan-like 24 fps @ 848x480, 2.5s (longer than 2.0s target -> tests trim)
    # Shot 3: Native 30 fps @ 1280x720, 1.5s (exact match -> tests no-reencode path)
    raw1 = paths.shots_dir / "shot_001_raw.mp4"
    raw2 = paths.shots_dir / "shot_002_raw.mp4"
    raw3 = paths.shots_dir / "shot_003_raw.mp4"
    _make_synthetic_clip(cfg.ffmpeg_bin, raw1, 832, 480, 16, 2.0, "0x2b59c3")
    _make_synthetic_clip(cfg.ffmpeg_bin, raw2, 848, 480, 24, 2.5, "0xd36582")
    _make_synthetic_clip(cfg.ffmpeg_bin, raw3, 1280, 720, 30, 1.5, "0x2a9d8f")

    s1 = Shot(id="shot_001", scene_id="scene1", act_id="act1", sequence_index=0, description="Shot 1", duration_seconds=2.5)
    s2 = Shot(id="shot_002", scene_id="scene1", act_id="act1", sequence_index=1, description="Shot 2", duration_seconds=2.0)
    s3 = Shot(id="shot_003", scene_id="scene1", act_id="act1", sequence_index=2, description="Shot 3", duration_seconds=1.5)

    s1.dialogue_cues.append(AudioCue(kind="dialogue", file_path="Kai: First line.", start_seconds=0.2))
    s2.dialogue_cues.append(AudioCue(kind="dialogue", file_path="Lyra: Second line.", start_seconds=0.3))
    s3.dialogue_cues.append(AudioCue(kind="dialogue", file_path="Kai: Third line.", start_seconds=0.1))

    # Post-process each raw shot to 30fps CFR + 1280x720
    p1, m1 = gen._post_process_to_target(raw1, s1, seed=101, uploaded_ref=None)
    p2, m2 = gen._post_process_to_target(raw2, s2, seed=102, uploaded_ref="shot_001_last.png")
    p3, m3 = gen._post_process_to_target(raw3, s3, seed=103, uploaded_ref="shot_002_last.png")

    for label, meta in [("shot_001", m1), ("shot_002", m2), ("shot_003", m3)]:
        cad = meta["cadence"]
        assert abs(cad["r_fps"] - 30.0) < 0.05, f"{label} r_fps={cad['r_fps']}"
        assert cad["is_cfr"], f"{label} not CFR: {cad}"
        assert cad["width"] == 1280 and cad["height"] == 720

    # Dialogue WAVs + crossfaded music bed
    dlg1 = paths.audio_dir / "shot_001_cue_0.2.wav"
    dlg2 = paths.audio_dir / "shot_002_cue_0.3.wav"
    dlg3 = paths.audio_dir / "shot_003_cue_0.1.wav"
    _make_tone_wav(cfg.ffmpeg_bin, dlg1, 1.2, 440, volume=0.35)
    _make_tone_wav(cfg.ffmpeg_bin, dlg2, 1.1, 523, volume=0.35)
    _make_tone_wav(cfg.ffmpeg_bin, dlg3, 0.9, 587, volume=0.35)

    mseg1 = paths.audio_dir / "mseg1.wav"
    mseg2 = paths.audio_dir / "mseg2.wav"
    _make_tone_wav(cfg.ffmpeg_bin, mseg1, 3.2, 220, volume=0.15)
    _make_tone_wav(cfg.ffmpeg_bin, mseg2, 3.2, 261, volume=0.15)
    music_bed = paths.audio_dir / "music_bed.wav"
    ap = AudioPipeline(cfg)
    ap._concat_wavs([str(mseg1), str(mseg2)], music_bed)
    assert music_bed.exists()
    assert ap._cue_text(s1.dialogue_cues[0]) == "First line."

    # AmbienceMixer test (no ambience_bed, dialogue + music sidechain ducking)
    mixer = AmbienceMixer(ffmpeg_path=cfg.ffmpeg_bin)
    scene_mix_out = paths.audio_dir / "scene_mix.wav"
    mix_res = mixer.mix_scene(SceneMix(
        scene_id="scene1",
        dialogue_tracks=[str(dlg1), str(dlg2)],
        music_track=str(music_bed),
        output_mix=str(scene_mix_out),
    ))
    assert mix_res["status"] == "ok", f"AmbienceMixer failed: {mix_res}"

    # Sequence assembly
    sb = Storyboard(movie_name="continuity_test")
    act = Act(id="act1", sequence_index=0, title="Act 1")
    scene = Scene(id="scene1", act_id="act1", sequence_index=0, title="Scene 1", location="valley", time_of_day="dawn")
    for s in (s1, s2, s3):
        scene.shots.append(s)
    act.scenes.append(scene)
    sb.acts.append(act)

    seq = Sequencer(cfg)
    masters = seq.assemble(
        sb,
        {"shot_001": str(p1), "shot_002": str(p2), "shot_003": str(p3)},
        {"shot_001": [str(dlg1)], "shot_002": [str(dlg2)], "shot_003": [str(dlg3)]},
        music_bed_path=music_bed,
    )

    exporter = MovieExporter(cfg)
    deliverables = exporter.export(masters["master_preview"], movie_name="continuity_test")
    primary = Path(deliverables["primary"])
    manifest = json.loads(Path(deliverables["manifest"]).read_text(encoding="utf-8"))

    cad = manifest["cadence"]
    aud = manifest["audio_stats"]
    assert abs(cad["r_fps"] - 30.0) < 0.05, f"Primary r_fps={cad['r_fps']}"
    assert abs(cad["avg_fps"] - 30.0) < 0.1, f"Primary avg_fps={cad['avg_fps']}"
    assert cad["is_cfr"], f"Primary not CFR: {cad}"
    assert abs(cad["duration"] - 6.0) < 0.15, f"Primary duration={cad['duration']}"
    assert not aud["clipped"], f"Audio clipped: {aud}"
    assert aud["mean_volume_db"] is not None and -24.0 <= aud["mean_volume_db"] <= -10.0, f"Unexpected loudness: {aud}"

    print("PASS test_multi_shot_30fps_and_audio_continuity")
    return manifest


def test_feature_pipeline_sequence_and_export(tmp_path: Path) -> None:
    tmp_dir = tmp_path
    paths = Paths.for_movie("fp_test", base=tmp_dir)
    cfg = MovieConfig(
        name="fp_test",
        title="FP Test",
        target=RenderTarget(name="720p30", width=1280, height=720, fps=30, target_duration_seconds=4.0),
        paths=paths,
    )
    fp = FeatureMoviePipeline(cfg)
    shot_dict = {
        "id": "sc1_sh1",
        "scene_id": "scene_1",
        "scene_number": 1,
        "shot_number": 1,
        "location": "forest",
        "time_of_day": "dawn",
        "characters": ["Kai"],
        "action": "Kai walks forward",
        "dialogue": [{"character": "Kai", "text": "Ready.", "start_time": 0.2}],
        "duration_seconds": 2.0,
        "camera": "dolly",
        "mood": "calm",
        "lighting": "soft",
    }
    model_shot = fp._shot_dict_to_model(shot_dict)
    assert model_shot.id == "sc1_sh1"
    assert model_shot.camera == "dolly"
    assert len(model_shot.dialogue_cues) == 1

    c1 = tmp_dir / "fp_c1.mp4"
    c2 = tmp_dir / "fp_c2.mp4"
    a1 = tmp_dir / "fp_a1.wav"
    a2 = tmp_dir / "fp_a2.wav"
    _make_synthetic_clip(cfg.ffmpeg_bin, c1, 1280, 720, 30, 2.0, "0x112233")
    _make_synthetic_clip(cfg.ffmpeg_bin, c2, 1280, 720, 30, 2.0, "0x445566")
    _make_tone_wav(cfg.ffmpeg_bin, a1, 2.0, 440, volume=0.25)
    _make_tone_wav(cfg.ffmpeg_bin, a2, 2.0, 523, volume=0.25)

    # Test LipSyncPipeline._ffmpeg_basic & VideoUpscaler._ffmpeg_scale on FFmpeg 9.1
    ls = LipSyncPipeline(ffmpeg_path=cfg.ffmpeg_bin)
    ls_out = tmp_dir / "fp_c1_ls.mp4"
    ls_res = ls.sync(LipSyncJob(video_input=str(c1), audio_input=str(a1), output_video=str(ls_out), character_id="kai", backend=LipSyncBackend.FFMPEG_BASIC, fps=30.0))
    assert ls_res["status"] == "ok" and ls_out.exists()

    up = VideoUpscaler(ffmpeg_path=cfg.ffmpeg_bin)
    up_out = tmp_dir / "fp_c2_up.mp4"
    up_res = up.upscale(UpscaleJob(input_video=str(c2), output_video=str(up_out), target_width=1280, target_height=720, backend=UpscaleBackend.FFMPEG_LANCZOS, fps=30.0))
    assert up_res["status"] == "ok" and up_out.exists()

    seq_res = fp.sequence_movie(
        [{"output_path": str(c1)}, {"output_path": str(c2)}],
        [str(a1), str(a2)],
        tmp_dir / "fp_seq",
    )
    assert Path(seq_res["master_video"]).exists()
    assert Path(seq_res["master_audio"]).exists()
    exp_res = fp.export_master(seq_res["master_video"], seq_res["master_audio"], tmp_dir / "fp_out" / "fp_final.mp4")
    cad = fp.ffmpeg.probe_cadence(exp_res["primary"])
    assert abs(cad["r_fps"] - 30.0) < 0.05 and cad["is_cfr"]
    assert abs(cad["duration"] - 4.0) < 0.25
    print("PASS test_feature_pipeline_sequence_and_export")


def test_e2e_xfade_and_continuity_metrics(tmp_path: Path) -> dict:
    tmp_dir = tmp_path
    # Verify auto-discovery helpers return (bin/script, model) tuples cleanly
    rife_bin, rife_model = resolve_rife_paths()
    w2l_script, w2l_model = resolve_wav2lip_paths()
    assert rife_bin is None or isinstance(rife_bin, str)
    assert rife_model is None or isinstance(rife_model, str)
    assert w2l_script is None or isinstance(w2l_script, str)
    assert w2l_model is None or isinstance(w2l_model, str)

    sim = run_simulated_comfy_e2e(tmp_dir)
    cad = sim["cadence"]
    assert abs(cad["r_fps"] - 30.0) < 0.05
    assert abs(cad["avg_fps"] - 30.0) < 0.1
    assert cad["is_cfr"]
    assert cad["frame_delta"] == 0
    assert sim["boundary_ssim"] is not None and sim["boundary_ssim"] > 0.7
    assert sim["frozen_spans"] == [], f"Unexpected frozen frames: {sim['frozen_spans']}"
    print("PASS test_e2e_xfade_and_continuity_metrics")
    return sim


def test_generalist_modes_script_ken_burns_subtitles(tmp_path: Path) -> None:
    tmp_dir = tmp_path
    # 1. Generalist prose/narrative parser (no INT./EXT. headers)
    prose = (
        "In a quiet coastal town, a young engineer builds a solar glider. "
        "She tests the wings against the morning wind.\n\n"
        "By sunset, the glider rises cleanly above the cliffs."
    )
    breakdown = ScriptParser().parse_text(prose)
    assert len(breakdown.scenes) == 2
    assert len(breakdown.shots) == 3
    assert all(sh.dialogue and sh.dialogue[0].character == "NARRATOR" for sh in breakdown.shots)

    # 2. Ken Burns still-to-30fps-video + source_clip slicing + burnt-in SRT subtitles
    ff = FFmpegTools()
    still = tmp_dir / "sample_still.png"
    subprocess.run([
        ff.ffmpeg, "-y", "-f", "lavfi", "-i", "testsrc2=s=640x360:d=0.1",
        "-frames:v", "1", str(still),
    ], check=True, capture_output=True)

    kb_clip = tmp_dir / "kb_30fps.mp4"
    ff.render_ken_burns_clip(still, kb_clip, duration_seconds=1.5, width=1280, height=720, target_fps=30, motion="in")
    kb_cad = ff.probe_cadence(kb_clip)
    assert abs(kb_cad["r_fps"] - 30.0) < 0.05 and kb_cad["is_cfr"]
    assert kb_cad["width"] == 1280 and kb_cad["height"] == 720

    # Source-clip slicing mode via ShotGenerator
    src_video = tmp_dir / "src_broll.mp4"
    _make_synthetic_clip(ff.ffmpeg, src_video, 854, 480, 24, 4.0, "0x334455")
    paths_sc = Paths.for_movie("src_clip_test", base=tmp_dir)
    cfg_sc = MovieConfig(
        name="src_clip_test",
        title="Source Clip Test",
        source_video_path=str(src_video),
        target=RenderTarget(name="720p30", width=1280, height=720, fps=30, target_duration_seconds=2.0),
        shots=ShotDefaults(generation_mode="source_clip"),
        paths=paths_sc,
    )
    gen_sc = ShotGenerator(cfg_sc)
    sliced = gen_sc.generate(
        Shot(id="sc_1", scene_id="s1", act_id="a1", sequence_index=0, description="Slice 1", duration_seconds=1.5),
        {},
    )
    sc_cad = ff.probe_cadence(sliced)
    assert abs(sc_cad["r_fps"] - 30.0) < 0.05 and sc_cad["is_cfr"]

    # 3. Full MoviePipeline.run from prose script with procedural fallback + burn_subtitles=True
    script_file = tmp_dir / "story.txt"
    script_file.write_text(prose, encoding="utf-8")
    paths_mp = Paths.for_movie("generalist_run", base=tmp_dir)
    cfg_mp = MovieConfig(
        name="generalist_run",
        title="Generalist Run",
        visual_style="documentary",
        burn_subtitles=True,
        comfy_url="http://127.0.0.1:19999",  # unreachable -> triggers procedural_plate fallback
        tts_url="http://127.0.0.1:19998",
        music_url="http://127.0.0.1:19997",
        target=RenderTarget(name="720p30", width=1280, height=720, fps=30, target_duration_seconds=6.0),
        shots=ShotDefaults(allow_procedural_fallback=True, transition_seconds=0.0),
        paths=paths_mp,
    )
    mp = MoviePipeline(cfg_mp)
    deliverables = mp.run(script_path=script_file)
    final_cad = ff.probe_cadence(deliverables["primary"])
    assert abs(final_cad["r_fps"] - 30.0) < 0.05 and final_cad["is_cfr"]
    assert (paths_mp.renders_dir / "sequence" / "subtitles.srt").exists()
    print("PASS test_generalist_modes_script_ken_burns_subtitles")


def main() -> None:
    tmp_dir = Path(tempfile.mkdtemp(prefix="yogatik_continuity_"))
    try:
        test_workflow_graph_and_determinism(tmp_dir)
        manifest = test_multi_shot_30fps_and_audio_continuity(tmp_dir)
        test_feature_pipeline_sequence_and_export(tmp_dir)
        sim = test_e2e_xfade_and_continuity_metrics(tmp_dir)
        test_generalist_modes_script_ken_burns_subtitles(tmp_dir)
        print("\n=== Validation Metrics ===")
        print(json.dumps({
            "hard_cut_cadence": manifest["cadence"],
            "hard_cut_audio": manifest["audio_stats"],
            "xfade_e2e_cadence": sim["cadence"],
            "boundary_ssim": sim["boundary_ssim"],
            "frozen_spans": sim["frozen_spans"],
        }, indent=2))
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
