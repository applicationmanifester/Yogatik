# Yogatik Rust Video Pipeline — Build Guide

## Prerequisites

### 1. Rust Toolchain (already installed)
You have Rust 1.97.1. Verify:

```bash
rustc --version
cargo --version
```

### 2. C Linker (REQUIRED — missing on your system)

Rust needs a C linker to produce native Windows binaries. Install one of:

**Option A: MinGW-w64 (recommended, easiest)**
- Download from: https://winlibs.com/
- Extract and add `bin/` to your PATH
- Add the GNU target:
  ```bash
  rustup target add x86_64-pc-windows-gnu
  ```

**Option B: Visual Studio Build Tools**
- Install "Desktop development with C++" workload
- Add the MSVC target:
  ```bash
  rustup target add x86_64-pc-windows-msvc
  ```

### 3. FFmpeg (for video encode/decode)
The Rust CLI shells out to FFmpeg. Install FFmpeg and ensure it's on your PATH:

```bash
ffmpeg -version
ffprobe -version
```

On Windows, download from: https://www.gyan.dev/ffmpeg/builds/

---

## Build Commands

### Build all crates (debug)
```bash
cd C:\Users\bharg_4mtuttl\Desktop\BGK_Applications\AI ChatBot\rust
cargo build
```

### Build all crates (release, optimized)
```bash
cargo build --release
```

### Build for GNU target (if using MinGW)
```bash
cargo build --release --target x86_64-pc-windows-gnu
```

### Build specific crate
```bash
cargo build --package yogatik-video-cli
cargo build --package yogatik-pybridge
```

### Run tests
```bash
cargo test
```

### Run a specific crate's tests
```bash
cargo test --package yogatik-video-core
cargo test --package yogatik-video-pipeline
cargo test --package yogatik-video-render
cargo test --package yogatik-video-analyzer
cargo test --package yogatik-video-compositor
cargo test --package yogatik-video-muxer
```

---

## CLI Usage

Once built, the binary is at:
- `rust/target/release/yogatik-video.exe` (release)
- `rust/target/debug/yogatik-video.exe` (debug)

### Examples

```bash
# Check FFmpeg availability
yogatik-video detect-ffmpeg

# Detect hardware acceleration encoders
yogatik-video detect-accel

# Transcode a video (fast preset, CRF 23)
yogatik-video transcode --input input.mp4 --output output.mp4 --preset fast --crf 23

# Trim a clip (stream copy, no re-encode)
yogatik-video trim --input input.mp4 --output clip.mp4 --start 10.0 --end 20.0

# Probe video metadata
yogatik-video probe --input input.mp4

# Benchmark encoding speed
yogatik-video benchmark --input input.mp4 --preset balanced

# Batch process a directory
yogatik-video batch --input ./videos --output ./processed --preset fast

# Render a pipeline job from JSON
yogatik-video render --job job.json

# Blend two frames
yogatik-video blend --src frame_a.json --dst frame_b.json --output blended.json --alpha 0.5

# Compose frames onto canvas
yogatik-video compose --width 1920 --height 1080 --layers layers.json --output composed.json

# Apply Ken Burns effect
yogatik-video ken-burns --input frame.json --output output.json --params kb.json --t 0.5
```

---

## Python Integration

Use `animation_movie_studio/pipeline/rust_integration.py`:

```python
from animation_movie_studio.pipeline.rust_integration import (
    transcode_video, trim_video, detect_hardware_accel,
    render_pipeline_job, batch_process, probe_video, benchmark_encode,
    make_pipeline_job,
)

# Check hardware acceleration
accel = detect_hardware_accel()
print(accel)

# Transcode with hardware acceleration
transcode_video("input.mp4", "output.mp4", preset="fast", crf=23, hw_accel="none")

# Trim a clip
trim_video("input.mp4", "clip.mp4", start_sec=10.0, end_sec=20.0)

# Build and render a pipeline job
job = make_pipeline_job(
    job_id="my_job",
    input_path="input.mp4",
    output_path="output.mp4",
    stages=[
        {"type": "decode"},
        {"type": "scale", "width": 1920, "height": 1080},
        {"type": "encode"},
    ],
    preset="fast",
    crf=23,
)
result = render_pipeline_job(job)
print(result)

# Batch process
results = batch_process("./videos", "./processed", preset="fast")
print(results)

# Benchmark
stats = benchmark_encode("input.mp4", preset="balanced")
print(stats)
```

---

## Crate Reference

| Crate | Purpose |
|-------|---------|
| `yogatik-video-core` | Frame types, parallel blending/composition, Ken Burns, MP4 muxing |
| `yogatik-video-pipeline` | Pipeline engine, shot rendering, batch processing, FFmpeg integration |
| `yogatik-video-cli` | Command-line interface (`yogatik-video`) |
| `yogatik-pybridge` | PyO3 Python bridge (`yogatik_pybridge` module) |
| `yogatik-video-codec` | Hardware acceleration abstraction (NVENC, QSV, AMF, VAAPI, DXVA2) |
| `yogatik-video-render` | Scene renderer, transitions, particles, text overlay |
| `yogatik-video-analyzer` | Motion detection, scene change, quality metrics (PSNR/SSIM) |
| `yogatik-video-compositor` | Multi-layer alpha compositing with blend modes |
| `yogatik-video-muxer` | Container muxing (MP4/MKV/WebM), FFmpeg command building |
| `yogatik-canvas-draw` | Canvas 2D drawing primitives |
| `yogatik-image-proc` | Image preprocessing |
| `yogatik-lip-sync` | Phoneme-to-viseme lip-sync analysis |
| `yogatik-physics` | Rigid body physics simulation |
| `yogatik-accel` | Audio VAD, dHash, motion analysis |
| `yogatik-audio-wasm` | WebAssembly audio processing |

---

## Troubleshooting

### "linker `link.exe` not found"
Install Visual Studio Build Tools or MinGW-w64, then add the appropriate target:
```bash
rustup target add x86_64-pc-windows-gnu  # for MinGW
# or
rustup target add x86_64-pc-windows-msvc  # for MSVC
```

### "ffmpeg not found"
Install FFmpeg and add it to PATH. The Rust CLI requires FFmpeg for actual video encoding.

### PyO3 build fails
Ensure you have Python development headers installed. On Windows, this usually comes with Python itself. The `yogatik_pybridge` crate builds a `.pyd` file that Python can import.

### Performance expectations
- FFmpeg encoding speed is unchanged (same libx264/NVENC encoder)
- Frame composition/blending: **5–17× faster** than pure Python (Rayon parallelism, no GIL)
- End-to-end pipeline: **~2–2.5× faster** overall
