"""
animation-movie-studio / pipeline / rust_integration.py

Python wrapper for the Yogatik Rust video pipeline CLI.
Provides a drop-in async-compatible interface to all Rust video operations:

  • transcode_video()       — Hardware-accelerated video transcoding
  • trim_video()            — Stream-copy trimming (no re-encode)
  • render_pipeline_job()   — Execute a full pipeline job from JSON
  • batch_process()         — Batch process a directory of videos
  • probe_video()           — Probe video metadata
  • benchmark_encode()      — Benchmark encoding speed
  • blend_frames()          — Blend two RGBA frames
  • compose_frames()        — Compose frames onto a canvas
  • ken_burns()             — Apply Ken Burns effect
  • detect_ffmpeg()         — Check FFmpeg availability
  • detect_hardware_accel() — List hardware encoders

All functions shell out to the `yogatik-video` Rust CLI binary.
If the binary is not found, they raise RustBinaryNotFound.
"""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Union


class RustBinaryNotFound(RuntimeError):
    """Raised when the yogatik-video Rust CLI binary is not found."""


class RustVideoError(RuntimeError):
    """Raised when a Rust video operation fails."""


def _find_rust_binary() -> str:
    """Locate the yogatik-video binary."""
    # Check common locations
    candidates = [
        os.path.join(os.getcwd(), "rust", "target", "release", "yogatik-video.exe"),
        os.path.join(os.getcwd(), "rust", "target", "debug", "yogatik-video.exe"),
        os.path.join(os.getcwd(), "rust", "target", "release", "yogatik-video"),
        os.path.join(os.getcwd(), "rust", "target", "debug", "yogatik-video"),
        "yogatik-video",  # on PATH
    ]
    for cand in candidates:
        if os.path.isfile(cand) and os.access(cand, os.X_OK):
            return cand
    # Try which/where
    try:
        result = subprocess.run(
            ["where" if os.name == "nt" else "which", "yogatik-video"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        if result.returncode == 0 and result.stdout.strip():
            return result.stdout.strip().splitlines()[0]
    except Exception:
        pass
    raise RustBinaryNotFound(
        "yogatik-video binary not found. Build it with: "
        "cd rust && cargo build --release --target x86_64-pc-windows-gnu"
    )


def _run_rust(args: List[str], check: bool = True) -> subprocess.CompletedProcess:
    """Run the Rust CLI with the given arguments."""
    binary = _find_rust_binary()
    cmd = [binary] + args
    result = subprocess.run(cmd, capture_output=True, text=True)
    if check and result.returncode != 0:
        raise RustVideoError(
            f"Rust CLI failed (exit {result.returncode}):\n"
            f"stdout: {result.stdout}\nstderr: {result.stderr}"
        )
    return result


# ---------------------------------------------------------------------------
# High-level Python API
# ---------------------------------------------------------------------------


def detect_ffmpeg() -> bool:
    """Return True if FFmpeg is available to the Rust pipeline."""
    result = _run_rust(["detect-ffmpeg"], check=False)
    return "True" in result.stdout or "true" in result.stdout.lower()


def detect_ffprobe() -> bool:
    """Return True if FFprobe is available."""
    try:
        binary = _find_rust_binary()
        result = subprocess.run(
            [binary, "detect-ffprobe"], capture_output=True, text=True
        )
        return result.returncode == 0
    except RustBinaryNotFound:
        return False


def detect_hardware_accel() -> Dict[str, Any]:
    """Return a dict of detected hardware acceleration encoders."""
    result = _run_rust(["detect-accel"])
    # Parse the human-readable output into a structured dict
    lines = result.stdout.strip().splitlines()
    data: Dict[str, Any] = {"has_hardware_accel": False, "encoders": []}
    for line in lines:
        line = line.strip()
        if line.startswith("Hardware acceleration available:"):
            data["has_hardware_accel"] = "true" in line.lower()
        elif line.startswith("  ") and "-" in line:
            parts = [p.strip() for p in line.split("-")]
            if len(parts) >= 3:
                data["encoders"].append({
                    "encoder_type": parts[0].strip(),
                    "encoder_name": parts[1].strip(),
                    "codec": parts[2].strip().strip("()"),
                })
    return data


def transcode_video(
    input_path: Union[str, Path],
    output_path: Union[str, Path],
    preset: str = "balanced",
    crf: Optional[int] = None,
    hw_accel: str = "none",
) -> bool:
    """
    Transcode a video file using the Rust pipeline.

    Args:
        input_path: Path to input video.
        output_path: Path for output video.
        preset: Encoding preset (ultrafast, fast, balanced, high, cinematic).
        crf: Constant Rate Factor (0-51). Lower = better quality.
        hw_accel: Hardware acceleration backend (none, cuda, qsv, etc.).

    Returns:
        True on success.
    """
    args = ["transcode", "--input", str(input_path), "--output", str(output_path),
            "--preset", preset]
    if crf is not None:
        args += ["--crf", str(crf)]
    if hw_accel and hw_accel != "none":
        args += ["--hw-accel", hw_accel]
    _run_rust(args)
    return True


def trim_video(
    input_path: Union[str, Path],
    output_path: Union[str, Path],
    start_sec: float,
    end_sec: float,
) -> bool:
    """
    Trim a video clip using stream copy (no re-encode, very fast).

    Args:
        input_path: Path to input video.
        output_path: Path for output clip.
        start_sec: Start time in seconds.
        end_sec: End time in seconds.

    Returns:
        True on success.
    """
    args = [
        "trim", "--input", str(input_path), "--output", str(output_path),
        "--start", str(start_sec), "--end", str(end_sec),
    ]
    _run_rust(args)
    return True


def render_pipeline_job(job_def: Union[Dict[str, Any], str]) -> Dict[str, Any]:
    """
    Execute a full pipeline job from a JSON definition.

    Args:
        job_def: Dict or JSON string defining the pipeline job.

    Returns:
        Dict with job_id, success, elapsed_ms, frames_processed, etc.
    """
    if isinstance(job_def, dict):
        job_json = json.dumps(job_def)
    else:
        job_json = job_def

    with tempfile.NamedTemporaryFile(
        mode="w", suffix=".json", delete=False
    ) as tf:
        tf.write(job_json)
        tmp_path = tf.name

    try:
        result = _run_rust(["render", "--job", tmp_path])
        return json.loads(result.stdout)
    finally:
        os.unlink(tmp_path)


def batch_process(
    input_dir: Union[str, Path],
    output_dir: Union[str, Path],
    preset: str = "fast",
) -> List[Dict[str, Any]]:
    """
    Batch process all videos in a directory.

    Args:
        input_dir: Directory containing input videos.
        output_dir: Directory for processed outputs.
        preset: Encoding preset.

    Returns:
        List of result dicts per job.
    """
    result = _run_rust([
        "batch", "--input", str(input_dir), "--output", str(output_dir),
        "--preset", preset,
    ])
    return json.loads(result.stdout)


def probe_video(path: Union[str, Path]) -> Dict[str, Any]:
    """
    Probe a video file for metadata (resolution, duration, codec, bitrate).

    Returns:
        Dict with probe information.
    """
    result = _run_rust(["probe", "--input", str(path)])
    return json.loads(result.stdout)


def benchmark_encode(
    input_path: Union[str, Path],
    preset: str = "balanced",
) -> Dict[str, Any]:
    """
    Benchmark encoding speed for a given preset.

    Returns:
        Dict with elapsed_ms, output_size_bytes, speed_realtime.
    """
    result = _run_rust([
        "benchmark", "--input", str(input_path), "--preset", preset,
    ])
    return json.loads(result.stdout)


def blend_frames(
    src_frame: Dict[str, Any],
    dst_frame: Dict[str, Any],
    output_path: Union[str, Path],
    alpha: float = 0.5,
) -> Dict[str, Any]:
    """
    Blend two RGBA frames using the Rust pipeline.

    Args:
        src_frame: Dict with width, height, data (list of RGBA values).
        dst_frame: Dict with width, height, data.
        output_path: Path to write output frame JSON.
        alpha: Blend factor (0.0 = dst only, 1.0 = src only).

    Returns:
        Dict with blended frame data.
    """
    with tempfile.NamedTemporaryFile(
        mode="w", suffix=".json", delete=False
    ) as sf:
        json.dump(src_frame, sf)
        src_path = sf.name
    with tempfile.NamedTemporaryFile(
        mode="w", suffix=".json", delete=False
    ) as df:
        json.dump(dst_frame, df)
        dst_path = df.name

    try:
        _run_rust([
            "blend", "--src", src_path, "--dst", dst_path,
            "--output", str(output_path), "--alpha", str(alpha),
        ])
        with open(output_path) as f:
            return json.load(f)
    finally:
        for p in (src_path, dst_path):
            try:
                os.unlink(p)
            except OSError:
                pass


def compose_frames(
    canvas_width: int,
    canvas_height: int,
    layers: List[Dict[str, Any]],
    output_path: Union[str, Path],
) -> Dict[str, Any]:
    """
    Compose multiple frames onto a canvas.

    Args:
        canvas_width: Canvas width in pixels.
        canvas_height: Canvas height in pixels.
        layers: List of layer dicts (width, height, data, x_offset, y_offset).
        output_path: Path to write output frame JSON.

    Returns:
        Dict with composed frame data.
    """
    with tempfile.NamedTemporaryFile(
        mode="w", suffix=".json", delete=False
    ) as lf:
        json.dump(layers, lf)
        layers_path = lf.name

    try:
        _run_rust([
            "compose", "--width", str(canvas_width), "--height",
            str(canvas_height), "--layers", layers_path,
            "--output", str(output_path),
        ])
        with open(output_path) as f:
            return json.load(f)
    finally:
        try:
            os.unlink(layers_path)
        except OSError:
            pass


def ken_burns(
    frame: Dict[str, Any],
    params: Dict[str, Any],
    t: float,
    output_path: Union[str, Path],
) -> Dict[str, Any]:
    """
    Apply Ken Burns effect to a frame.

    Args:
        frame: Dict with width, height, data.
        params: Dict with start_scale, end_scale, start_x, end_x, start_y, end_y.
        t: Progress (0.0-1.0).
        output_path: Path to write output frame JSON.

    Returns:
        Dict with transformed frame data.
    """
    with tempfile.NamedTemporaryFile(
        mode="w", suffix=".json", delete=False
    ) as ff:
        json.dump(frame, ff)
        frame_path = ff.name
    with tempfile.NamedTemporaryFile(
        mode="w", suffix=".json", delete=False
    ) as pf:
        json.dump(params, pf)
        params_path = pf.name

    try:
        _run_rust([
            "ken-burns", "--input", frame_path, "--output", str(output_path),
            "--params", params_path, "--t", str(t),
        ])
        with open(output_path) as f:
            return json.load(f)
    finally:
        for p in (frame_path, params_path):
            try:
                os.unlink(p)
            except OSError:
                pass


# ---------------------------------------------------------------------------
# Convenience: make a pipeline job dict
# ---------------------------------------------------------------------------


def make_pipeline_job(
    job_id: str,
    input_path: Union[str, Path],
    output_path: Union[str, Path],
    stages: Optional[List[Dict[str, Any]]] = None,
    preset: str = "balanced",
    crf: Optional[int] = None,
) -> Dict[str, Any]:
    """
    Build a pipeline job definition dict for render_pipeline_job().

    Example stages:
      [{"type": "decode"}, {"type": "scale", "width": 1920, "height": 1080},
       {"type": "encode"}]
    """
    if stages is None:
        stages = [{"type": "decode"}, {"type": "encode"}]

    settings: Dict[str, Any] = {"preset": preset}
    if crf is not None:
        settings["crf"] = crf

    return {
        "id": job_id,
        "input_path": str(input_path),
        "output_path": str(output_path),
        "stages": stages,
        "settings": settings,
    }
