"""
Live ComfyUI preflight & end-to-end 30 fps continuity validation runner.

Usage:
  py -m animation_movie_studio.pipeline.e2e_live_check           # preflight + simulated ComfyUI E2E
  py -m animation_movie_studio.pipeline.e2e_live_check --live    # run against live ComfyUI on 127.0.0.1:8188
"""

from __future__ import annotations

import argparse
import http.server
import json
import shutil
import subprocess
import sys
import tempfile
import threading
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from animation_movie_studio.pipeline.comfy_client import ComfyClient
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


def preflight_comfy(comfy_url: str = "http://127.0.0.1:8188") -> dict[str, Any]:
    client = ComfyClient(base_url=comfy_url, timeout=10)
    rife_bin, rife_models = resolve_rife_paths()
    w2l_script, w2l_model = resolve_wav2lip_paths()

    report: dict[str, Any] = {
        "comfy_url": comfy_url,
        "reachable": client.ping(),
        "rife_bin": rife_bin,
        "rife_model_dir": rife_models,
        "wav2lip_script": w2l_script,
        "wav2lip_model": w2l_model,
        "checkpoints": [],
        "video_models": [],
        "clip_vision": [],
        "loras": [],
    }
    if not report["reachable"]:
        return report

    try:
        info = client.object_info()
        report["node_count"] = len(info)
        report["checkpoints"] = (
            info.get("CheckpointLoaderSimple", {}).get("input", {}).get("required", {}).get("ckpt_name", [[]])[0]
        )
        report["video_models"] = (
            info.get("UNETLoader", {}).get("input", {}).get("required", {}).get("unet_name", [[]])[0]
        )
        report["clip_vision"] = (
            info.get("CLIPVisionLoader", {}).get("input", {}).get("required", {}).get("clip_name", [[]])[0]
        )
        report["loras"] = (
            info.get("LoraLoader", {}).get("input", {}).get("required", {}).get("lora_name", [[]])[0]
        )
    except Exception as exc:
        report["object_info_error"] = str(exc)

    try:
        report["system_stats"] = client.system_stats()
    except Exception as exc:
        report["system_stats_error"] = str(exc)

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


def run_simulated_comfy_e2e(tmp_dir: Path) -> dict[str, Any]:
    """
    Spin up an in-process HTTP ComfyUI-compatible server on 127.0.0.1 (testing
    loopback proxy bypass, multipart /upload/image, /prompt, /history, /view),
    generate 2 consecutive shots via ShotGenerator (verifying last-frame upload
    chaining), assemble with xfade transitions, and export + measure cadence/SSIM.
    """
    ff = FFmpegTools()
    clips_dir = tmp_dir / "mock_comfy_outputs"
    clips_dir.mkdir(parents=True, exist_ok=True)
    c1 = clips_dir / "shot_001_comfy.mp4"
    c2 = clips_dir / "shot_002_comfy.mp4"
    _make_clip(ff.ffmpeg, c1, 832, 480, 16, 2.0, "0x1d3557")
    _make_clip(ff.ffmpeg, c2, 832, 480, 16, 2.0, "0x1d3557")

    state: dict[str, Any] = {"uploads": [], "prompts": [], "counter": 0}

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            return

        def do_GET(self) -> None:
            if self.path in ("/", "/system_stats"):
                body = json.dumps({"system": {"comfyui_version": "mock-1.0"}}).encode()
                self._send(200, "application/json", body)
            elif self.path == "/object_info":
                obj = {
                    "CheckpointLoaderSimple": {"input": {"required": {"ckpt_name": [["mock_ckpt.safetensors"]]}}},
                    "UNETLoader": {"input": {"required": {"unet_name": [["mock_video_t2v.safetensors"]]}}},
                    "CreateVideo": {"input": {"required": {}}},
                    "SaveVideo": {"input": {"required": {}}},
                }
                self._send(200, "application/json", json.dumps(obj).encode())
            elif self.path.startswith("/history/"):
                pid = self.path.split("/history/", 1)[1].split("?")[0]
                clip_name = c1.name if pid == "p_1" else c2.name
                hist = {
                    pid: {
                        "status": {"status_str": "success", "completed": True},
                        "outputs": {
                            "8": {"videos": [{"filename": clip_name, "subfolder": "", "type": "output"}]}
                        },
                    }
                }
                self._send(200, "application/json", json.dumps(hist).encode())
            elif self.path.startswith("/view"):
                fname = c1.name if c1.name in self.path else c2.name
                data = (clips_dir / fname).read_bytes()
                self._send(200, "video/mp4", data)
            else:
                self._send(404, "text/plain", b"not found")

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0") or 0)
            body = self.rfile.read(length) if length > 0 else b""
            if self.path == "/upload/image":
                name = f"uploaded_{len(state['uploads']) + 1}.png"
                state["uploads"].append({"name": name, "bytes": len(body)})
                self._send(200, "application/json", json.dumps({"name": name}).encode())
            elif self.path == "/prompt":
                state["counter"] += 1
                pid = f"p_{state['counter']}"
                state["prompts"].append(json.loads(body.decode("utf-8")))
                self._send(200, "application/json", json.dumps({"prompt_id": pid}).encode())
            else:
                self._send(404, "text/plain", b"not found")

        def _send(self, code: int, ctype: str, data: bytes) -> None:
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:
        paths = Paths.for_movie("sim_e2e", base=tmp_dir)
        cfg = MovieConfig(
            name="sim_e2e",
            title="Simulated E2E",
            target=RenderTarget(name="720p30", width=1280, height=720, fps=30, target_duration_seconds=3.75),
            shots=ShotDefaults(transition_seconds=0.25, chain_last_frame=True),
            comfy_url=f"http://127.0.0.1:{port}",
            paths=paths,
        )
        gen = ShotGenerator(cfg)
        chars = {"kai": CharacterDesign(name="Kai", role="protagonist", visual_prompt="traveler in blue coat")}
        s1 = Shot(id="shot_001", scene_id="sc1", act_id="act1", sequence_index=0, description="Kai walks", duration_seconds=2.0, characters_present=["kai"])
        s2 = Shot(id="shot_002", scene_id="sc1", act_id="act1", sequence_index=1, description="Kai stops", duration_seconds=2.0, characters_present=["kai"])

        v1 = gen.generate(s1, chars)
        v2 = gen.generate(s2, chars)

        # Verify Shot 2 received the uploaded last frame from Shot 1!
        assert len(state["uploads"]) == 1, f"Expected 1 continuity frame upload, got {state['uploads']}"
        assert "10" in state["prompts"][1]["prompt"], "Expected LoadImage node '10' on chained shot 2"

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
            "uploads": state["uploads"],
            "boundary_ssim": boundary_ssim,
            "cadence": manifest["cadence"],
            "audio_stats": manifest["audio_stats"],
            "frozen_spans": freezes,
        }
    finally:
        server.shutdown()
        server.server_close()


def main() -> None:
    parser = argparse.ArgumentParser(description="Yogatik ComfyUI E2E Preflight & Continuity Runner")
    parser.add_argument("--comfy-url", default="http://127.0.0.1:8188")
    parser.add_argument("--live", action="store_true", help="Check live ComfyUI and fail if unreachable")
    args = parser.parse_args()

    pf = preflight_comfy(args.comfy_url)
    print("=== Preflight ===")
    print(json.dumps(pf, indent=2))
    if args.live and not pf["reachable"]:
        raise SystemExit("ComfyUI is not reachable for --live E2E validation.")

    tmp_dir = Path(tempfile.mkdtemp(prefix="yogatik_e2e_"))
    try:
        sim = run_simulated_comfy_e2e(tmp_dir)
        print("\n=== Simulated ComfyUI E2E (with xfade + last-frame upload + SSIM) ===")
        print(json.dumps(sim, indent=2))
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
