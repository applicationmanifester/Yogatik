"""
animation-movie-studio / pipeline / config.py

Feature-length animation movie pipeline configuration.
Defines render targets, shot defaults, output containers, and hardware budgets.
All values are tunable per-movie via a YAML/JSON override or CLI flags.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import os
import shutil
from pathlib import Path
from typing import Literal

# ── Hardware encoder presets ───────────────────────────────────────────────

# Maps each GPU vendor to the ffmpeg encoder name + required flags.
# The pipeline auto-detects available hardware at runtime via
# FFmpegTools.detect_hardware_encoder() and falls back to software libx264.
HARDWARE_ENCODERS: dict[str, dict[str, str]] = {
    "nvenc": {
        "encoder": "h264_nvenc",
        "preset": "p4",          # p1=slowest/best … p7=fastest; p4 is balanced
        "tier_args": ["-rc", "vbr", "-cq", "18", "-b:v", "8M", "-maxrate", "15M", "-bufsize", "30M"],
    },
    "nvenc_hevc": {
        "encoder": "hevc_nvenc",
        "preset": "p4",
        "tier_args": ["-rc", "vbr", "-cq", "20", "-b:v", "12M", "-maxrate", "25M", "-bufsize", "50M"],
    },
    "qsv": {
        "encoder": "h264_qsv",
        "preset": "medium",
        "tier_args": ["-look_ahead", "1", "-b:v", "8M", "-maxrate", "15M", "-bufsize", "30M"],
    },
    "qsv_hevc": {
        "encoder": "hevc_qsv",
        "preset": "medium",
        "tier_args": ["-look_ahead", "1", "-b:v", "12M", "-maxrate", "25M", "-bufsize", "50M"],
    },
    "amf": {
        "encoder": "h264_amf",
        "preset": "balanced",
        "tier_args": ["-rc", "vbr", "-qp_i", "18", "-qp_p", "20", "-b:v", "8M", "-maxrate", "15M"],
    },
}

# Preferred hardware encoder order (first available wins).
DEFAULT_HARDWARE_PREFERENCE = ["nvenc_hevc", "nvenc", "qsv_hevc", "qsv", "amf"]

# ── Local LLM video model presets ──────────────────────────────────────────
# Per-model-family generation defaults. These feed into AirLLMVideoRenderer
# and generate_video.py so Wan 2.1 and AnimateDiff each use tuned settings.
MODEL_FAMILY_PRESETS: dict[str, dict] = {
    "wan": {
        "dtype": "float16",
        "steps": 40,
        "guidance": 6.0,
        "frames": 81,
        "height": 720,
        "width": 1280,
        "fps": 12,
        "motion_bucket_id": None,
        "vae_tiling": True,
        "vae_slicing": True,
        "negative_prompt": (
            "flickering, morphing, distorted, low-resolution, blurry, "
            "jittery, inconsistent anatomy, watermark, text, logo"
        ),
    },
    "animatediff": {
        "dtype": "float16",
        "steps": 30,
        "guidance": 7.5,
        "frames": 16,
        "height": 576,
        "width": 1024,
        "fps": 8,
        "motion_bucket_id": 127,
        "vae_tiling": True,
        "vae_slicing": True,
        "negative_prompt": (
            "flickering, morphing, distorted, low-resolution, blurry, "
            "jittery, inconsistent anatomy, watermark, text, logo"
        ),
    },
}


def get_model_preset(model_family: str) -> dict:
    """Return generation preset for a model family (wan | animatediff)."""
    return MODEL_FAMILY_PRESETS.get(model_family.lower(), MODEL_FAMILY_PRESETS["wan"])

# ── Adaptive bitrate / streaming delivery profiles ────────────────────────

# Platform-specific VBR ladders for direct delivery without re-encoding.
STREAMING_PROFILES: dict[str, dict[str, object]] = {
    "youtube_1080p": {
        "container": "mp4",
        "video_codec": "libx264",
        "audio_codec": "aac",
        "crf": 18,
        "preset": "slow",
        "bitrate_kbps": 8000,
        "maxrate_kbps": 12000,
        "bufsize_kbps": 16000,
        "audio_bitrate": "256k",
        "pix_fmt": "yuv420p",
        "faststart": True,
    },
    "youtube_4k": {
        "container": "mp4",
        "video_codec": "libx264",
        "audio_codec": "aac",
        "crf": 18,
        "preset": "slow",
        "bitrate_kbps": 35000,
        "maxrate_kbps": 50000,
        "bufsize_kbps": 75000,
        "audio_bitrate": "384k",
        "pix_fmt": "yuv420p",
        "faststart": True,
    },
    "instagram_reel": {
        "container": "mp4",
        "video_codec": "libx264",
        "audio_codec": "aac",
        "crf": 20,
        "preset": "fast",
        "bitrate_kbps": 5000,
        "maxrate_kbps": 8000,
        "bufsize_kbps": 10000,
        "audio_bitrate": "192k",
        "pix_fmt": "yuv420p",
        "faststart": True,
    },
    "proxies_720p": {
        "container": "mp4",
        "video_codec": "libx264",
        "audio_codec": "aac",
        "crf": 28,
        "preset": "ultrafast",
        "bitrate_kbps": 2500,
        "maxrate_kbps": 4000,
        "bufsize_kbps": 5000,
        "audio_bitrate": "128k",
        "pix_fmt": "yuv420p",
        "faststart": False,
    },
    "proxies_540p": {
        "container": "mp4",
        "video_codec": "libx264",
        "audio_codec": "aac",
        "crf": 30,
        "preset": "ultrafast",
        "bitrate_kbps": 1500,
        "maxrate_kbps": 2500,
        "bufsize_kbps": 3000,
        "audio_bitrate": "96k",
        "pix_fmt": "yuv420p",
        "faststart": False,
    },
}

# ── Resolution / aspect-ratio presets ─────────────────────────────────────
# These map to common delivery formats. WanEngineConfig.width/height and
# ShotGenerator targets can consume these directly.
RESOLUTION_PRESETS: dict[str, dict[str, int | str]] = {
    "720p_16x9":   {"width": 1280,  "height": 720,   "aspect_ratio": "16:9",  "description": "HD, standard widescreen"},
    "1080p_16x9":  {"width": 1920,  "height": 1080,  "aspect_ratio": "16:9",  "description": "Full HD, YouTube standard"},
    "4K_16x9":     {"width": 3840,  "height": 2160,  "aspect_ratio": "16:9",  "description": "UHD, premium delivery"},
    "DCI_4K":      {"width": 4096,  "height": 2160,  "aspect_ratio": "~1.90:1", "description": "Digital cinema initia­tive 4K"},
    "vertical_1080p": {"width": 1080, "height": 1920, "aspect_ratio": "9:16",  "description": "TikTok / Reels / Shorts"},
    "square_1080p":   {"width": 1080, "height": 1080, "aspect_ratio": "1:1",   "description": "Instagram square"},
    "vertical_720p":  {"width": 720,  "height": 1280, "aspect_ratio": "9:16",  "description": "HD vertical mobile"},
}


def get_resolution_preset(name: str) -> dict[str, int | str]:
    """Return a resolution preset dict by name. Falls back to 720p_16x9."""
    return RESOLUTION_PRESETS.get(name, RESOLUTION_PRESETS["720p_16x9"])


def get_streaming_profile(name: str) -> dict[str, object]:
    """Return a streaming/proxy profile dict by name. Falls back to a sane default."""
    return STREAMING_PROFILES.get(name, STREAMING_PROFILES["youtube_1080p"])


def detect_gpu_vendor() -> str | None:
    """Best-effort GPU vendor detection so we can suggest a hardware encoder.

    Returns one of: 'nvidia', 'intel', 'amd', or None.
    """
    import subprocess

    # Try nvidia-smi first (NVIDIA)
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"],
            capture_output=True, text=True, timeout=5,
        )
        if out.returncode == 0 and out.stdout.strip():
            return "nvidia"
    except Exception:
        pass

    # Try intel_gpu_top / clinfo heuristics via lsb_release + /proc/driver
    try:
        out = subprocess.run(
            ["ffmpeg", "-hide_banner", "-encoders"],
            capture_output=True, text=True, timeout=10,
        )
        encoders = out.stdout.lower()
        if "h264_qsv" in encoders or "hevc_qsv" in encoders:
            return "intel"
        if "h264_amf" in encoders or "hevc_amf" in encoders:
            return "amd"
    except Exception:
        pass

    return None


def recommend_hardware_encoder() -> str | None:
    """Recommend a hardware encoder name based on detected GPU + ffmpeg availability."""
    vendor = detect_gpu_vendor()
    if vendor == "nvidia":
        return DEFAULT_HARDWARE_PREFERENCE[1]  # nvenc (widest support)
    if vendor == "intel":
        return DEFAULT_HARDWARE_PREFERENCE[2]  # qsv_hevc
    if vendor == "amd":
        return DEFAULT_HARDWARE_PREFERENCE[4]  # amf
    return None


def resolve_ffmpeg_binary(name: Literal["ffmpeg", "ffprobe"] = "ffmpeg") -> str:
    """Resolve the Yogatik-installed ffmpeg/ffprobe binary, falling back to PATH."""
    env_key = "YOGATIK_FFMPEG_BIN" if name == "ffmpeg" else "YOGATIK_FFPROBE_BIN"
    if os.environ.get(env_key):
        return os.environ[env_key]
    exe = f"{name}.exe" if os.name == "nt" else name
    if os.name == "nt":
        local_app_data = Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local"))
    else:
        local_app_data = Path(os.environ.get("XDG_DATA_HOME") or (Path.home() / ".local" / "share"))
    yogatik_ffmpeg_dir = local_app_data / "Yogatik" / "ffmpeg"
    if yogatik_ffmpeg_dir.exists():
        for match in sorted(yogatik_ffmpeg_dir.glob(f"**/bin/{exe}")):
            if match.is_file():
                return str(match)
    on_path = shutil.which(name)
    if on_path:
        return on_path
    return str(local_app_data / "Yogatik" / "ffmpeg" / "ffmpeg-9.1-essentials_build" / "bin" / exe)


def resolve_rife_paths() -> tuple[str | None, str | None]:
    """Auto-discover rife-ncnn-vulkan binary and model directory."""
    rife_bin = os.environ.get("YOGATIK_RIFE_BIN") or shutil.which("rife-ncnn-vulkan") or shutil.which("rife")
    model_dir = os.environ.get("YOGATIK_RIFE_MODEL_DIR")
    if not model_dir:
        candidates = [
            Path(os.environ.get("LOCALAPPDATA", "")) / "Yogatik" / "models" / "rife",
        ]
        for c in candidates:
            if c.exists() and any(
                p.suffix.lower() in (".bin", ".param", ".pth", ".onnx", ".safetensors") or p.is_dir()
                for p in c.iterdir()
            ):
                model_dir = str(c)
                break
    return rife_bin, model_dir


def resolve_wav2lip_paths() -> tuple[str | None, str | None]:
    """Auto-discover Wav2Lip inference script and checkpoint."""
    script = os.environ.get("YOGATIK_WAV2LIP_SCRIPT") or shutil.which("wav2lip_inference.py")
    model = os.environ.get("YOGATIK_WAV2LIP_MODEL")
    if not model:
        candidates = [
            Path(os.environ.get("LOCALAPPDATA", "")) / "Yogatik" / "models" / "wav2lip" / "wav2lip_gan.pth",
            Path(os.environ.get("LOCALAPPDATA", "")) / "Yogatik" / "models" / "wav2lip" / "wav2lip.pth",
        ]
        for c in candidates:
            if c.is_file():
                model = str(c)
                break
    return script, model


# ── Container / codec targets ──────────────────────────────────────────────

@dataclass(frozen=True)
class ContainerSpec:
    """Final delivery container specification."""
    container: Literal["mp4", "mov"] = "mp4"
    video_codec: Literal["libx264", "libx265", "prores", "dnxhd"] = "libx264"
    audio_codec: Literal["aac", "pcm_s16le", "flac"] = "aac"
    crf: int = 18                    # visually near-lossless for H.264/H.265
    preset: Literal["ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow"] = "medium"
    audio_bitrate: str = "192k"
    pix_fmt: str = "yuv420p"        # maximum player compatibility


# ── Render targets ─────────────────────────────────────────────────────────

@dataclass(frozen=True)
class RenderTarget:
    """A single render target (resolution + fps + duration)."""
    name: str
    width: int
    height: int
    fps: int
    # seconds of final movie at this target
    target_duration_seconds: float


# Default targets. 3-hour feature = 10800 seconds.
DEFAULT_FEATURE_TARGETS = [
    RenderTarget(name="1080p30", width=1920, height=1080, fps=30, target_duration_seconds=10800.0),
    RenderTarget(name="1080p60", width=1920, height=1080, fps=60, target_duration_seconds=10800.0),
    RenderTarget(name="4K30", width=3840, height=2160, fps=30, target_duration_seconds=10800.0),
]

# ── Shot defaults ──────────────────────────────────────────────────────────

@dataclass(frozen=True)
class ShotDefaults:
    """Defaults for AI-generated shots (clips are short; stitched later)."""
    # AI video models produce seconds per clip, not minutes.
    min_clip_seconds: float = 2.0
    max_clip_seconds: float = 8.0
    # Frames per AI generation pass (SVD ~25, Hunyuan ~73-121, Wan ~81)
    ai_frames_per_pass: int = 81
    ai_fps_per_pass: int = 16
    # Upscale AI output to target resolution before stitching
    upscale_to_target: bool = True
    # Interpolation & continuity controls
    interpolation_backend: Literal["rife", "ffmpeg_minterpolate", "cfr_resample"] = "ffmpeg_minterpolate"
    generation_mode: Literal["auto", "video", "ken_burns", "source_clip"] = "auto"
    allow_procedural_fallback: bool = True
    base_seed: int = 42
    chain_last_frame: bool = True
    transition_seconds: float = 0.0


@dataclass(frozen=True)
class AudioSpec:
    """Audio mastering and continuity targets."""
    sample_rate: int = 48000
    channels: int = 2
    target_lufs: float = -16.0
    true_peak_db: float = -1.5
    lra: float = 11.0
    limiter_ceiling: float = 0.95
    crossfade_ms: int = 250
    duck_music_db: float = -8.0
    duck_ambience_db: float = -6.0


# ── Pipeline paths ─────────────────────────────────────────────────────────

@dataclass(frozen=True)
class Paths:
    """All on-disk locations for a movie project."""
    root: Path
    shots_dir: Path
    audio_dir: Path
    characters_dir: Path
    renders_dir: Path
    exports_dir: Path
    storyboard_path: Path
    manifest_path: Path

    @classmethod
    def for_movie(cls, movie_name: str, base: Path | None = None) -> "Paths":
        base = base or Path.cwd() / "animation-movie-studio"
        root = base / "movies" / movie_name
        return cls(
            root=root,
            shots_dir=root / "shots",
            audio_dir=root / "audio",
            characters_dir=root / "characters",
            renders_dir=root / "renders",
            exports_dir=root / "exports",
            storyboard_path=root / "storyboard.json",
            manifest_path=root / "manifest.json",
        )

    def ensure(self) -> None:
        for d in (self.root, self.shots_dir, self.audio_dir,
                  self.characters_dir, self.renders_dir, self.exports_dir):
            d.mkdir(parents=True, exist_ok=True)


# ── Top-level movie config ─────────────────────────────────────────────────

# ── Checkpoint / resume & proxy config ─────────────────────────────────────

@dataclass(frozen=True)
class CheckpointStage:
    """A single checkpointable pipeline stage."""
    name: str
    completed: bool = False
    output_path: str | None = None
    artifact_count: int = 0


@dataclass(frozen=True)
class ProxySpec:
    """Low-resolution proxy render specification for fast iteration."""
    enabled: bool = False
    profile: str = "proxies_720p"
    output_dir_name: str = "proxies"


@dataclass(frozen=True)
class HardwareEncoderSpec:
    """Hardware acceleration override for a render."""
    name: str | None = None          # e.g. "nvenc_hevc", None = software
    fallback_to_software: bool = True


# ── Top-level movie config ─────────────────────────────────────────────────

@dataclass
class MovieConfig:
    """
    Complete configuration for one animated feature.
    Construct once per movie; every pipeline stage reads from it.
    """
    name: str
    title: str
    genre: str = "cinematic"
    visual_style: str = "cinematic"
    burn_subtitles: bool = False
    source_video_path: str | None = None
    target: RenderTarget = DEFAULT_FEATURE_TARGETS[0]
    container: ContainerSpec = field(default_factory=ContainerSpec)
    shots: ShotDefaults = field(default_factory=ShotDefaults)
    audio: AudioSpec = field(default_factory=AudioSpec)

    # Where TTS / Music are reachable (IPC or HTTP)
    tts_url: str = "http://127.0.0.1:7762"
    music_url: str = "http://127.0.0.1:7760"
    # Native generation model IDs for the in-process local engine.
    image_model: str = "stabilityai/stable-diffusion-xl-base-1.0"
    video_model: str = "stabilityai/stable-video-diffusion-img2vid-xt"
    model_family: str = "wan"
    guidance_scale: float = 7.5
    num_inference_steps: int = 30
    num_frames: int = 25
    fps: int = 16
    motion_bucket_id: int = 127
    noise_aug_strength: float = 0.02
    vae_tiling: bool = True
    vae_slicing: bool = True

    # ffmpeg binary (required for stitching / upscale / final mux)
    ffmpeg_bin: str = field(default_factory=lambda: resolve_ffmpeg_binary("ffmpeg"))
    ffprobe_bin: str = field(default_factory=lambda: resolve_ffmpeg_binary("ffprobe"))

    # Concurrency: how many shots render in parallel (GPU-bound; keep low)
    max_concurrent_shots: int = 1

    # Character consistency
    use_lora_character_lock: bool = True
    use_ip_adapter_reference: bool = True

    # Hardware acceleration
    hardware_encoder: HardwareEncoderSpec = field(default_factory=HardwareEncoderSpec)

    # Streaming / delivery profile (e.g. "youtube_1080p", "instagram_reel")
    streaming_profile: str | None = None

    # Checkpoint / resume
    enable_checkpoint: bool = True
    checkpoint_dir_name: str = "checkpoints"

    # Proxy / low-res preview workflow
    proxy: ProxySpec = field(default_factory=ProxySpec)

    paths: Paths | None = None

    def __post_init__(self) -> None:
        if self.paths is None:
            self.paths = Paths.for_movie(self.name)
        self.paths.ensure()

        # Derive checkpoint & proxy directories under the movie root
        if self.enable_checkpoint:
            self.paths.root.joinpath(self.checkpoint_dir_name).mkdir(parents=True, exist_ok=True)
        if self.proxy.enabled:
            self.paths.root.joinpath(self.proxy.output_dir_name).mkdir(parents=True, exist_ok=True)

    @property
    def total_frames(self) -> int:
        return int(self.target.target_duration_seconds * self.target.fps)

    @property
    def estimated_shots(self) -> int:
        """Rough shot count assuming average clip length."""
        avg = (self.shots.min_clip_seconds + self.shots.max_clip_seconds) / 2
        return max(1, int(self.target.target_duration_seconds / avg))

    @property
    def checkpoint_dir(self) -> Path:
        return self.paths.root / self.checkpoint_dir_name

    @property
    def proxy_dir(self) -> Path:
        return self.paths.root / self.proxy.output_dir_name


__all__ = [
    "ContainerSpec", "RenderTarget", "ShotDefaults", "AudioSpec", "Paths", "MovieConfig",
    "CheckpointStage", "ProxySpec", "HardwareEncoderSpec",
    "DEFAULT_FEATURE_TARGETS", "STREAMING_PROFILES", "RESOLUTION_PRESETS", "HARDWARE_ENCODERS",
    "DEFAULT_HARDWARE_PREFERENCE", "MODEL_FAMILY_PRESETS", "get_model_preset",
    "resolve_ffmpeg_binary", "resolve_rife_paths", "resolve_wav2lip_paths",
    "get_streaming_profile", "get_resolution_preset", "detect_gpu_vendor", "recommend_hardware_encoder",
]
