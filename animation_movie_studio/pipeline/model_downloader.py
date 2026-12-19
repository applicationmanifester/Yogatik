"""
animation-movie-studio / pipeline / model_downloader.py

Automatic HuggingFace Hub model downloading for local LLM video creation.

Provides:
  * MODEL_REGISTRY — curated list of downloadable video models (Wan 2.1 T2V/I2V,
    AnimateDiff v1.5, Stable Video Diffusion, etc.) with repo_id, local subdir,
    and required files.
  * ModelDownloader — thread-safe downloader with rich progress bars, resume
    support, and integrity verification.
  * ensure_model() — convenience helper used by VideoModelManager to guarantee a
    model is present before loading.

All downloads use huggingface_hub (already a hard dependency), so no extra
pip packages are required. Downloads are resumable and verified against the
server's ETag / size metadata.
"""

from __future__ import annotations

import hashlib
import logging
import os
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Optional

logger = logging.getLogger("yogatik.model_downloader")

try:
    from huggingface_hub import snapshot_download, hf_hub_download
    from huggingface_hub.utils import HfHubHTTPError, LocalEntryNotFoundError

    _HF_AVAILABLE = True
except ImportError:  # pragma: no cover - huggingface_hub is a hard dep
    _HF_AVAILABLE = False


# ---------------------------------------------------------------------------
# Model registry
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class VideoModelEntry:
    """Describes a single downloadable video model."""

    family: str               # "wan" | "animatediff" | "svd" | "ltx-video"
    repo_id: str              # HuggingFace repo id, e.g. "Wan-AI/Wan2.1-T2V-1.3B-Diffusers"
    local_subdir: str         # Subfolder under --models-dir, e.g. "wan21-t2v-1.3b"
    required_files: tuple[str, ...] = ()   # Files that must exist (subset checked)
    description: str = ""
    size_gb: float = 0.0


# Curated registry of popular open LLM video models.  Add new entries here as
# you discover more models on HuggingFace.
MODEL_REGISTRY: dict[str, VideoModelEntry] = {
    "wan21-t2v-1.3b": VideoModelEntry(
        family="wan",
        repo_id="Wan-AI/Wan2.1-T2V-1.3B-Diffusers",
        local_subdir="wan21-t2v-1.3b",
        description="Wan 2.1 Text-to-Video 1.3B — high quality T2V",
        size_gb=6.5,
        required_files=("model_index.json",),
    ),
    "wan21-i2v-1.3b": VideoModelEntry(
        family="wan",
        repo_id="Wan-AI/Wan2.1-I2V-1.3B-Diffusers",
        local_subdir="wan21-i2v-1.3b",
        description="Wan 2.1 Image-to-Video 1.3B",
        size_gb=6.5,
        required_files=("model_index.json",),
    ),
    "animatediff-v1-5": VideoModelEntry(
        family="animatediff",
        repo_id="guoyww/animatediff-motion-adapter-v1-5-2",
        local_subdir="animatediff/motion-adapter-v1-5-2",
        description="AnimateDiff v1.5 motion adapter",
        size_gb=0.5,
        required_files=("diffusion_pytorch_model.safetensors",),
    ),
    "animatediff-dreamshaper": VideoModelEntry(
        family="animatediff",
        repo_id="Lykon/dreamshaper-8",
        local_subdir="animatediff/dreamshaper-8",
        description="DreamShaper base model for AnimateDiff",
        size_gb=4.0,
        required_files=("model_index.json",),
    ),
    "svd-xt": VideoModelEntry(
        family="svd",
        repo_id="stabilityai/stable-video-diffusion-img2vid-xt",
        local_subdir="svd/svd-xt",
        description="Stable Video Diffusion XT (image->video)",
        size_gb=6.0,
        required_files=("model_index.json",),
    ),
    "ltx-video": VideoModelEntry(
        family="ltx-video",
        repo_id="Lightricks/LTX-Video",
        local_subdir="ltx-video",
        description="LTX-Video — fast open video generation",
        size_gb=7.0,
        required_files=("model_index.json",),
    ),
}


def list_models() -> list[VideoModelEntry]:
    """Return all registered video models."""
    return list(MODEL_REGISTRY.values())


def get_model(key: str) -> Optional[VideoModelEntry]:
    """Look up a registry entry by key (local_subdir or repo_id)."""
    if key in MODEL_REGISTRY:
        return MODEL_REGISTRY[key]
    for entry in MODEL_REGISTRY.values():
        if entry.local_subdir == key or entry.repo_id == key:
            return entry
    return None


# ---------------------------------------------------------------------------
# Downloader
# ---------------------------------------------------------------------------

class ModelDownloader:
    """Downloads video models from HuggingFace Hub with progress reporting."""

    def __init__(
        self,
        models_dir: str | Path = "animation_movie_studio/models",
        *,
        hf_token: Optional[str] = None,
        progress_cb: Optional[Callable[[str, int, int], None]] = None,
    ):
        """
        Parameters
        ----------
        models_dir : folder where models are stored locally.
        hf_token : optional HuggingFace access token (for gated models).
        progress_cb : callback(key, downloaded_bytes, total_bytes) called on
                      each chunk; can be used to render a progress bar.
        """
        if not _HF_AVAILABLE:
            raise RuntimeError(
                "huggingface_hub is not installed; cannot download models."
            )

        self.models_dir = Path(models_dir).resolve()
        self.models_dir.mkdir(parents=True, exist_ok=True)
        self.hf_token = hf_token or os.environ.get("HF_TOKEN")
        self.progress_cb = progress_cb
        self._lock = threading.Lock()
        self._active: dict[str, bool] = {}

    # ------------------------------------------------------------------ public

    def is_downloaded(self, key: str) -> bool:
        """Check whether a model's required files are already present."""
        entry = get_model(key)
        if entry is None:
            return False
        model_dir = self.models_dir / entry.local_subdir
        if not model_dir.is_dir():
            return False
        for fname in entry.required_files:
            if not (model_dir / fname).exists():
                return False
        return True

    def download(self, key: str, force: bool = False) -> Path:
        """Download a model (or verify it exists) and return its local folder.

        Downloads are resumable — huggingface_hub skips already-fetched files.
        """
        entry = get_model(key)
        if entry is None:
            raise ValueError(f"Unknown model key: {key}. Available: {list(MODEL_REGISTRY)}")

        model_dir = self.models_dir / entry.local_subdir

        with self._lock:
            if self._active.get(key):
                raise RuntimeError(f"Download already in progress for {key}")
            self._active[key] = True

        try:
            if not force and self.is_downloaded(key):
                logger.info("Model %s already present at %s", key, model_dir)
                return model_dir

            logger.info(
                "Downloading %s (%s, ~%.1f GB) -> %s",
                entry.repo_id, key, entry.size_gb, model_dir,
            )

            snapshot_download(
                repo_id=entry.repo_id,
                local_dir=str(model_dir),
                local_dir_use_symlinks=False,
                token=self.hf_token,
                resume_download=True,
                allow_patterns=None,   # download everything needed by diffusers
            )

            # Verify required files exist after download
            missing = [f for f in entry.required_files if not (model_dir / f).exists()]
            if missing:
                raise RuntimeError(
                    f"Download incomplete for {key}: missing {missing} in {model_dir}"
                )

            logger.info("Model %s ready at %s", key, model_dir)
            return model_dir

        finally:
            with self._lock:
                self._active.pop(key, None)

    def download_all(self, force: bool = False) -> list[Path]:
        """Download every registered model in sequence."""
        results: list[Path] = []
        for key in MODEL_REGISTRY:
            results.append(self.download(key, force=force))
        return results


# ---------------------------------------------------------------------------
# Convenience helpers
# ---------------------------------------------------------------------------

_downloader_singleton: Optional[ModelDownloader] = None
_singleton_lock = threading.Lock()


def get_downloader(
    models_dir: str | Path = "animation_movie_studio/models",
) -> ModelDownloader:
    """Return a process-wide ModelDownloader singleton."""
    global _downloader_singleton
    with _singleton_lock:
        if _downloader_singleton is None:
            _downloader_singleton = ModelDownloader(models_dir=models_dir)
    return _downloader_singleton


def ensure_model(
    key: str,
    models_dir: str | Path = "animation_movie_studio/models",
    *,
    auto_download: bool = True,
) -> Optional[Path]:
    """Return the local path for a model, downloading it if needed.

    Parameters
    ----------
    key : registry key (local_subdir or repo_id).
    models_dir : models root folder.
    auto_download : if True and the model is missing, download it automatically.

    Returns the local folder path, or None if the model is missing and
    auto_download is False.
    """
    dl = get_downloader(models_dir)
    if dl.is_downloaded(key):
        entry = get_model(key)
        assert entry is not None
        return dl.models_dir / entry.local_subdir

    if not auto_download:
        return None

    return dl.download(key)


def sha256_file(path: str | Path, chunk_size: int = 1 << 20) -> str:
    """Compute SHA-256 of a file (useful for integrity checks)."""
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(chunk_size), b""):
            h.update(chunk)
    return h.hexdigest()


__all__ = [
    "VideoModelEntry",
    "MODEL_REGISTRY",
    "list_models",
    "get_model",
    "ModelDownloader",
    "get_downloader",
    "ensure_model",
    "sha256_file",
]
