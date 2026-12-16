#!/usr/bin/env python3
"""
Yogatik Built-in Local Diffusion Server (PyTorch + Diffusers).

Runs as a managed loopback HTTP worker inside Yogatik Desktop, replacing any
dependency on a separate generation server for:
  - Text-to-Image, Image-to-Image, Inpainting, Anime & LoRA generation
  - Text-to-Video (AnimateDiff / Wan / HunyuanVideo) & Image-to-Video (SVD)
  - Built-in visual node-graph execution
  - HuggingFace Hub & direct checkpoint downloading + local folder scanning
"""

import base64
import gc
import io
import json
import os
import random
import re
import sys
import tempfile
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

MODELS_DIR = os.environ.get("YOGATIK_MODELS_DIR") or os.path.join(os.path.expanduser("~"), ".yogatik", "models")
EXTRA_DIRS = [p for p in (os.environ.get("YOGATIK_EXTRA_MODELS_DIRS") or "").split(os.pathsep) if p and os.path.isdir(p)]
PORT = int(os.environ.get("YOGATIK_DIFFUSION_PORT") or "7865")
VIDEO_MODEL_PATH_MARKERS = (
    "svd", "stable-video", "wan", "animatediff", "motion-adapter", "motion_adapter",
    "hunyuan", "cogvideo", "ltx", "i2v", "t2v",
)

os.makedirs(MODELS_DIR, exist_ok=True)
for sub in ("checkpoints", "diffusers", "loras", "video"):
    os.makedirs(os.path.join(MODELS_DIR, sub), exist_ok=True)

_STATE_LOCK = threading.Lock()
_INFER_LOCK = threading.Lock()
_INTERRUPT_EVENT = threading.Event()
_PIPE_CACHE = {}

_PROGRESS = {
    "busy": False,
    "phase": "idle",
    "active_node": None,
    "step": 0,
    "total_steps": 0,
    "percent": 0,
    "message": "",
    "download": None,
}


def _set_progress(**kw):
    with _STATE_LOCK:
        _PROGRESS.update(kw)


def _safe_import(name):
    try:
        return __import__(name)
    except Exception:
        return None


def _hw_info():
    torch = _safe_import("torch")
    diffusers = _safe_import("diffusers")
    transformers = _safe_import("transformers")
    hf_hub = _safe_import("huggingface_hub")
    pil = _safe_import("PIL")
    info = {
        "ok": True,
        "service": "yogatik-local-diffusion",
        "python": sys.version.split()[0],
        "torch": getattr(torch, "__version__", None),
        "diffusers": getattr(diffusers, "__version__", None),
        "transformers": getattr(transformers, "__version__", None),
        "huggingface_hub": getattr(hf_hub, "__version__", None),
        "pillow": pil is not None,
        "cuda": False,
        "mps": False,
        "device": "cpu",
        "best_device": "cpu",
        "best_gpu_index": 0,
        "gpu_count": 0,
        "gpus": [],
        "gpu": None,
        "vram_total": 0,
        "vram_free": 0,
        "primary_vram_total": 0,
        "primary_vram_free": 0,
        "models_dir": MODELS_DIR,
        "extra_dirs": EXTRA_DIRS,
        "ready": bool(torch and diffusers and transformers and pil),
    }
    if torch is not None:
        try:
            if torch.cuda.is_available():
                count = max(1, int(torch.cuda.device_count()))
                gpus = []
                for idx in range(count):
                    try:
                        free_b, total_b = torch.cuda.mem_get_info(idx)
                    except Exception:
                        free_b, total_b = 0, 0
                    gpus.append({
                        "index": idx,
                        "name": torch.cuda.get_device_name(idx),
                        "vram_total": int(total_b),
                        "vram_free": int(free_b),
                    })
                best = max(gpus, key=lambda g: (g["vram_free"], g["vram_total"], -g["index"]))
                unique_names = list(dict.fromkeys(g["name"] for g in gpus))
                gpu_label = best["name"] if count == 1 else (
                    f"{count}x {unique_names[0]}" if len(unique_names) == 1 else " + ".join(g["name"] for g in gpus)
                )
                info["cuda"] = True
                info["device"] = "cuda"
                info["best_gpu_index"] = best["index"]
                info["best_device"] = f"cuda:{best['index']}"
                info["gpu_count"] = count
                info["gpus"] = gpus
                info["gpu"] = gpu_label
                info["vram_total"] = int(sum(g["vram_total"] for g in gpus))
                info["vram_free"] = int(sum(g["vram_free"] for g in gpus))
                info["primary_vram_total"] = int(best["vram_total"])
                info["primary_vram_free"] = int(best["vram_free"])
            elif hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
                info["mps"] = True
                info["device"] = "mps"
                info["gpu"] = "Apple Silicon GPU (MPS)"
        except Exception:
            pass
    return info


def _scan_models():
    checkpoints = []
    diffusers_repos = []
    loras = []
    video_models = []

    search_roots = [MODELS_DIR] + EXTRA_DIRS
    seen_ckpt = set()
    seen_diff = set()
    seen_lora = set()
    seen_vid = set()

    for root in search_roots:
        for dirpath, dirnames, filenames in os.walk(root):
            rel_dir = os.path.relpath(dirpath, root).lower()
            # Detect local HuggingFace diffusers repo directory
            if "model_index.json" in filenames:
                repo_id = os.path.basename(dirpath).replace("--", "/")
                # Prefer cached marker file if present
                marker = os.path.join(dirpath, ".yogatik_repo")
                if os.path.isfile(marker):
                    try:
                        with open(marker, "r", encoding="utf-8") as fh:
                            repo_id = fh.read().strip() or repo_id
                    except Exception:
                        pass
                if dirpath not in seen_diff:
                    seen_diff.add(dirpath)
                    is_vid = any(k in repo_id.lower() for k in ("svd", "wan", "animatediff", "hunyuan", "cogvideo", "ltx", "video"))
                    target_list = video_models if is_vid else diffusers_repos
                    target_set = seen_vid if is_vid else seen_diff
                    target_list.append({"name": repo_id, "path": dirpath, "source": "local_hf"})
                    target_set.add(dirpath)
                # Don't descend inside completed diffuser directory
                dirnames[:] = []
                continue

            # MotionAdapter repositories do not always contain model_index.json.
            # Yogatik's downloader writes this marker beside config.json and the
            # adapter weights; recognize it so cached AnimateDiff adapters enter
            # video_models instead of being misreported as generic checkpoints.
            elif ".yogatik_repo" in filenames:
                marker = os.path.join(dirpath, ".yogatik_repo")
                repo_id = os.path.basename(dirpath).replace("--", "/")
                try:
                    with open(marker, "r", encoding="utf-8") as fh:
                        repo_id = fh.read().strip() or repo_id
                except Exception:
                    pass
                if any(k in repo_id.lower() for k in VIDEO_MODEL_PATH_MARKERS):
                    if dirpath not in seen_vid:
                        seen_vid.add(dirpath)
                        video_models.append({"name": repo_id, "path": dirpath, "source": "local_hf"})
                elif dirpath not in seen_diff:
                    seen_diff.add(dirpath)
                    diffusers_repos.append({"name": repo_id, "path": dirpath, "source": "local_hf"})
                # The marker identifies a complete local repo root; do not also
                # return its weight files as individual model candidates.
                dirnames[:] = []
                continue

            for fn in filenames:
                lower = fn.lower()
                if not lower.endswith((".safetensors", ".ckpt", ".pt", ".gguf")):
                    continue
                full = os.path.join(dirpath, fn)
                if "lora" in rel_dir:
                    if full not in seen_lora:
                        seen_lora.add(full)
                        loras.append({"name": fn, "path": full})
                elif (
                    any(k in lower for k in VIDEO_MODEL_PATH_MARKERS)
                    or any(k in rel_dir for k in VIDEO_MODEL_PATH_MARKERS)
                    or "video" in rel_dir
                    or "diffusion_models" in rel_dir
                    or "unet" in rel_dir
                ):
                    if full not in seen_vid:
                        seen_vid.add(full)
                        video_models.append({"name": fn, "path": full, "source": "local_file"})
                else:
                    if full not in seen_ckpt:
                        seen_ckpt.add(full)
                        checkpoints.append({"name": fn, "path": full})

    return {
        "checkpoints": checkpoints,
        "diffusers": diffusers_repos,
        "loras": loras,
        "video_models": video_models,
        "models_dir": MODELS_DIR,
    }


def _resolve_model_ref(model_ref, kind="image"):
    """Resolve a checkpoint filename, path, or HF repo ID into a local path or repo ID."""
    if not model_ref:
        inv = _scan_models()
        if kind == "img2vid":
            svd_models = [item for item in inv["video_models"] if re.search(r"svd|stable.video", item["name"], re.I) and item.get("source") == "local_hf"]
            preferred = next((item for item in svd_models if re.search(r"xt|stable.video.diffusion.img2vid.xt", item["name"], re.I)), None)
            return (preferred or (svd_models[0] if svd_models else None) or {}).get("path") or "stabilityai/stable-video-diffusion-img2vid-xt"
        if kind in ("video", "text2vid"):
            video_repos = [item for item in inv["video_models"] if item.get("source") == "local_hf" and not re.search(r"svd|stable.video", item["name"], re.I)]
            preferred = next((item for item in video_repos if re.search(r"ltx|yogatik.*ltx2", item["name"], re.I)), None)
            preferred = preferred or next((item for item in video_repos if re.search(r"wan.*t2v|t2v.*wan", item["name"], re.I)), None)
            preferred = preferred or next((item for item in video_repos if re.search(r"lightning|animatediff|motion.adapter", item["name"], re.I)), None)
            return (preferred or (video_repos[0] if video_repos else None) or {}).get("path") or "guoyww/animatediff-motion-adapter-v1-5-3"
        if inv["checkpoints"]:
            return inv["checkpoints"][0]["path"]
        if inv["diffusers"]:
            return inv["diffusers"][0]["path"]
        return "Lykon/dreamshaper-8"

    if os.path.exists(model_ref):
        if kind in ("video", "img2vid", "text2vid") and os.path.isfile(model_ref):
            raise ValueError(
                "Yogatik Local Diffusion needs a Hugging Face Diffusers video model folder or repo. "
                "This single-file video checkpoint is not supported by Yogatik Local Diffusion. Install its Hugging Face Diffusers repository instead."
            )
        return model_ref

    inv = _scan_models()
    for bucket_name in ("checkpoints", "diffusers", "video_models", "loras"):
        bucket = inv[bucket_name]
        for item in bucket:
            if item["name"] == model_ref or os.path.basename(item["path"]) == model_ref:
                if kind in ("video", "img2vid", "text2vid") and bucket_name == "video_models" and item.get("source") != "local_hf":
                    raise ValueError(
                        "Yogatik Local Diffusion needs a Hugging Face Diffusers video model folder or repo. "
                        "This single-file video checkpoint is not supported by Yogatik Local Diffusion. Install its Hugging Face Diffusers repository instead."
                    )
                return item["path"]
    return model_ref


def _configure_scheduler(pipe, sampler_name="dpmpp_2m", scheduler="karras"):
    diffusers = __import__("diffusers")
    use_karras = str(scheduler or "karras").lower() == "karras"
    s = str(sampler_name or "dpmpp_2m").lower()
    cfg = getattr(pipe.scheduler, "config", None)
    if cfg is None:
        return
    try:
        if s in ("dpmpp_2m", "dpm++_2m"):
            pipe.scheduler = diffusers.DPMSolverMultistepScheduler.from_config(cfg, use_karras_sigmas=use_karras)
        elif s == "euler":
            pipe.scheduler = diffusers.EulerDiscreteScheduler.from_config(cfg, use_karras_sigmas=use_karras)
        elif s == "euler_ancestral":
            pipe.scheduler = diffusers.EulerAncestralDiscreteScheduler.from_config(cfg)
        elif s == "ddim":
            pipe.scheduler = diffusers.DDIMScheduler.from_config(cfg)
        elif s == "uni_pc":
            pipe.scheduler = diffusers.UniPCMultistepScheduler.from_config(cfg)
        elif s == "lcm":
            pipe.scheduler = diffusers.LCMScheduler.from_config(cfg)
    except Exception:
        pass


def _load_with_multi_gpu(cls, model_ref, hw, **kwargs):
    """Use device_map='balanced' across multiple CUDA GPUs when supported."""
    model_path = str(model_ref)
    model_leaf = os.path.basename(model_path.rstrip("/\\")).lower()
    dreamshaper_base = model_path.lower().rstrip("/\\") == "lykon/dreamshaper-8" or model_leaf == "lykon--dreamshaper-8"
    fp16_unet = os.path.join(model_path, "unet", "diffusion_pytorch_model.fp16.safetensors")
    if "variant" not in kwargs and (dreamshaper_base or os.path.isfile(fp16_unet)):
        kwargs["variant"] = "fp16"
    if hw.get("device") == "cuda" and hw.get("gpu_count", 0) > 1:
        try:
            pipe = cls.from_pretrained(model_ref, device_map="balanced", **kwargs)
            pipe._yogatik_multi_gpu = True
            return pipe
        except Exception:
            pass
    return cls.from_pretrained(model_ref, **kwargs)


def _optimize_pipe_memory(pipe, hw, prefer_speed=False):
    torch = __import__("torch")
    device = hw["device"]
    best_idx = int(hw.get("best_gpu_index", 0) or 0)
    best_dev = hw.get("best_device") or f"cuda:{best_idx}"
    primary_bytes = hw.get("primary_vram_total") or hw.get("vram_total") or 0
    vram_gb = primary_bytes / (1024 ** 3) if primary_bytes else 0
    free_bytes = int(hw.get("primary_vram_free") or hw.get("vram_free") or 0)
    has_sdpa = hasattr(torch.nn.functional, "scaled_dot_product_attention")
    # SDPA already uses memory-efficient attention; slicing it adds overhead.
    slice_attention = not has_sdpa

    if slice_attention:
        try:
            if hasattr(pipe, "enable_attention_slicing"):
                pipe.enable_attention_slicing()
        except Exception:
            pass
    try:
        if hasattr(pipe, "enable_vae_slicing"):
            pipe.enable_vae_slicing()
    except Exception:
        pass
    try:
        if hasattr(pipe, "enable_vae_tiling"):
            pipe.enable_vae_tiling()
    except Exception:
        pass

    if getattr(pipe, "_yogatik_multi_gpu", False) or getattr(pipe, "hf_device_map", None):
        return

    if device == "cuda":
        # Model-level offload moves whole components and is faster than moving
        # individual layers. Use it for the smaller AnimateDiff profile when
        # enough VRAM is free; otherwise retain sequential offload as the safe fallback.
        if prefer_speed and free_bytes >= int(2.5 * (1024 ** 3)) and hasattr(pipe, "enable_model_cpu_offload"):
            try:
                pipe.enable_model_cpu_offload(gpu_id=best_idx)
                return
            except TypeError:
                try:
                    pipe.enable_model_cpu_offload()
                    return
                except Exception:
                    pass
            except Exception:
                pass
        if vram_gb > 0 and vram_gb <= 4 and hasattr(pipe, "enable_sequential_cpu_offload"):
            try:
                pipe.enable_sequential_cpu_offload(gpu_id=best_idx)
                return
            except TypeError:
                try:
                    pipe.enable_sequential_cpu_offload()
                    return
                except Exception:
                    pass
            except Exception:
                pass
        if vram_gb > 0 and vram_gb < 6.5 and hasattr(pipe, "enable_model_cpu_offload"):
            try:
                pipe.enable_model_cpu_offload(gpu_id=best_idx)
                return
            except TypeError:
                try:
                    pipe.enable_model_cpu_offload()
                    return
                except Exception:
                    pass
            except Exception:
                pass
        try:
            pipe.to(best_dev)
        except Exception:
            if hasattr(pipe, "enable_model_cpu_offload"):
                try:
                    pipe.enable_model_cpu_offload(gpu_id=best_idx)
                except TypeError:
                    pipe.enable_model_cpu_offload()
    elif device == "mps":
        pipe.to("mps")
    else:
        pipe.to("cpu", dtype=torch.float32)


def _clear_cache(keep_key=None):
    torch = _safe_import("torch")
    for k in list(_PIPE_CACHE.keys()):
        if k != keep_key:
            del _PIPE_CACHE[k]
    gc.collect()
    if torch is not None and torch.cuda.is_available():
        try:
            for idx in range(max(1, int(torch.cuda.device_count()))):
                with torch.cuda.device(idx):
                    torch.cuda.empty_cache()
        except Exception:
            pass


def _load_image_pipeline(model_ref, mode="txt2img", hw=None, dtype=None):
    import torch
    from diffusers import (
        AutoPipelineForImage2Image,
        AutoPipelineForInpainting,
        AutoPipelineForText2Image,
        StableDiffusionImg2ImgPipeline,
        StableDiffusionInpaintPipeline,
        StableDiffusionPipeline,
        StableDiffusionXLImg2ImgPipeline,
        StableDiffusionXLPipeline,
    )

    hw = hw or _hw_info()
    dtype = dtype or (torch.float16 if hw["device"] == "cuda" else torch.float32)
    cache_key = f"{mode}:{model_ref}:{dtype}"
    if cache_key in _PIPE_CACHE:
        return _PIPE_CACHE[cache_key]

    _clear_cache()
    _set_progress(phase="loading_model", message=f"Loading model {os.path.basename(model_ref)}…")

    is_single_file = os.path.isfile(model_ref) and model_ref.lower().endswith((".safetensors", ".ckpt"))
    is_xl = "xl" in model_ref.lower() or (is_single_file and os.path.getsize(model_ref) > 4 * 1024 ** 3)

    if is_single_file:
        if mode == "img2img":
            cls = StableDiffusionXLImg2ImgPipeline if is_xl else StableDiffusionImg2ImgPipeline
        elif mode == "inpaint":
            cls = StableDiffusionInpaintPipeline
        else:
            cls = StableDiffusionXLPipeline if is_xl else StableDiffusionPipeline
        pipe = cls.from_single_file(model_ref, torch_dtype=dtype, use_safetensors=True)
    else:
        cache_dir = os.path.join(MODELS_DIR, "diffusers")
        if mode == "img2img":
            cls = AutoPipelineForImage2Image
        elif mode == "inpaint":
            cls = AutoPipelineForInpainting
        else:
            cls = AutoPipelineForText2Image
        loader_options = {"variant": None} if dtype == torch.float32 else {}
        pipe = _load_with_multi_gpu(cls, model_ref, hw, torch_dtype=dtype, cache_dir=cache_dir, **loader_options)

    _optimize_pipe_memory(pipe, hw)
    _PIPE_CACHE[cache_key] = pipe
    return pipe


def _decode_b64_image(b64):
    from PIL import Image
    if "," in b64 and b64.startswith("data:"):
        b64 = b64.split(",", 1)[1]
    raw = base64.b64decode(b64)
    return Image.open(io.BytesIO(raw)).convert("RGB")


def _encode_pil_png_b64(img):
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _step_callback(total_steps, validate_latents=False, stage="Diffusion"):
    def _cb(_pipe, step_index, _timestep, callback_kwargs):
        if _INTERRUPT_EVENT.is_set():
            _pipe._interrupt = True
        if validate_latents:
            latents = callback_kwargs.get("latents")
            torch = __import__("torch")
            if torch.is_tensor(latents) and not bool(torch.isfinite(latents).all().item()):
                raise RuntimeError(
                    f"{stage} produced non-finite values during sampling at step {step_index + 1}/{total_steps}. "
                    "This model and local precision combination is unstable. Try a compatible SD 1.5 base model or another local runtime."
                )
        pct = int(min(99, round(((step_index + 1) / max(1, total_steps)) * 100)))
        _set_progress(step=step_index + 1, total_steps=total_steps, percent=pct)
        return callback_kwargs
    return _cb


def generate_image(payload):
    import torch
    _INTERRUPT_EVENT.clear()
    hw = _hw_info()
    if not hw["ready"]:
        return {"success": False, "error": "PyTorch / Diffusers runtime is not installed yet. Click Install Local Runtime in Settings."}

    prompt = str(payload.get("prompt") or "").strip()
    if not prompt:
        return {"success": False, "error": "prompt is required"}
    negative = str(payload.get("negative") or payload.get("negative_prompt") or "")
    width = max(128, min(2048, int(payload.get("width") or 768)))
    height = max(128, min(2048, int(payload.get("height") or 768)))
    width = (width // 8) * 8
    height = (height // 8) * 8
    steps = max(1, min(100, int(payload.get("steps") or 24)))
    cfg = float(payload.get("cfg") if payload.get("cfg") is not None else 7.0)
    seed = int(payload["seed"]) if payload.get("seed") is not None else random.randint(0, 2 ** 31 - 1)
    sampler = str(payload.get("sampler") or payload.get("sampler_name") or "dpmpp_2m")
    scheduler = str(payload.get("scheduler") or "karras")
    strength = float(payload.get("strength") if payload.get("strength") is not None else 0.75)

    init_b64 = payload.get("init_image_base64")
    mask_b64 = payload.get("mask_base64")
    mode = "inpaint" if (init_b64 and mask_b64) else ("img2img" if init_b64 else "txt2img")

    model_ref = _resolve_model_ref(payload.get("checkpoint") or payload.get("model"), "image")
    lora_name = payload.get("lora") or payload.get("lora_name")
    lora_scale = float(payload.get("lora_scale") or 0.8)

    with _INFER_LOCK:
        t0 = time.time()
        _set_progress(busy=True, phase="loading", step=0, total_steps=steps, percent=0, message="Preparing image pipeline…")
        try:
            pipe = _load_image_pipeline(model_ref, mode=mode, hw=hw)
            _configure_scheduler(pipe, sampler, scheduler)

            # Clear any previously loaded LoRA adapter weights so LoRAs never
            # bleed into subsequent runs on the cached pipeline.
            if hasattr(pipe, "unload_lora_weights"):
                try:
                    pipe.unload_lora_weights()
                except Exception:
                    pass

            if lora_name:
                lora_path = _resolve_model_ref(lora_name, "lora")
                try:
                    pipe.load_lora_weights(lora_path)
                    if hasattr(pipe, "set_adapters"):
                        try:
                            pipe.set_adapters(["default"], adapter_weights=[lora_scale])
                        except Exception:
                            pass
                except Exception as le:
                    print(f"[local-diffusion] LoRA warning: {le}", flush=True)

            gen_dev = (
                (hw.get("best_device") or "cuda")
                if hw["device"] == "cuda" and not getattr(pipe, "_offload_hook", None) and not getattr(pipe, "_yogatik_multi_gpu", False)
                else "cpu"
            )
            generator = torch.Generator(device=gen_dev).manual_seed(seed)

            _set_progress(phase="sampling", message=f"Generating {width}x{height} ({steps} steps)…")
            call_kw = {
                "prompt": prompt,
                "num_inference_steps": steps,
                "guidance_scale": cfg,
                "generator": generator,
            }
            if negative and "turbo" not in str(model_ref).lower():
                call_kw["negative_prompt"] = negative
            if mode == "txt2img":
                call_kw["width"] = width
                call_kw["height"] = height
            else:
                init_img = _decode_b64_image(init_b64).resize((width, height))
                call_kw["image"] = init_img
                call_kw["strength"] = max(0.05, min(1.0, strength))
                if mode == "inpaint":
                    call_kw["mask_image"] = _decode_b64_image(mask_b64).resize((width, height))

            try:
                call_kw["callback_on_step_end"] = _step_callback(steps, validate_latents=True, stage="Image generation")
            except Exception:
                pass

            try:
                out = pipe(**call_kw)
                img = out.images[0]
                rgb = __import__("numpy").asarray(img.convert("RGB"))
                if rgb.size == 0 or (int(rgb.max()) <= 8 and float(rgb.mean()) <= 1.0):
                    raise RuntimeError("Image generation returned a blank or black image.")
            except RuntimeError as first_error:
                # Some SD 1.5 checkpoints produce invalid fp16 latents on
                # consumer GPUs. Retry once in full precision and reject blank
                # output so an unusable render can never be reported as success.
                is_fp16_cuda = hw["device"] == "cuda" and next(pipe.unet.parameters()).dtype == torch.float16
                recoverable = "non-finite values during sampling" in str(first_error) or "blank or black image" in str(first_error)
                if not (is_fp16_cuda and recoverable):
                    raise
                if _INTERRUPT_EVENT.is_set():
                    return {"success": False, "error": "Generation cancelled by user."}
                pipe = _load_image_pipeline(model_ref, mode=mode, hw=hw, dtype=torch.float32)
                _configure_scheduler(pipe, sampler, scheduler)
                if lora_name:
                    lora_path = _resolve_model_ref(lora_name, "lora")
                    pipe.load_lora_weights(lora_path)
                    if hasattr(pipe, "set_adapters"):
                        try:
                            pipe.set_adapters(["default"], adapter_weights=[lora_scale])
                        except Exception:
                            pass
                call_kw["generator"] = torch.Generator(device="cpu").manual_seed(seed)
                call_kw["callback_on_step_end"] = _step_callback(steps, validate_latents=True, stage="Image generation")
                _set_progress(phase="sampling", step=0, total_steps=steps, percent=0, message="Retrying image generation in full precision…")
                out = pipe(**call_kw)
                img = out.images[0]
                rgb = __import__("numpy").asarray(img.convert("RGB"))
                if rgb.size == 0 or (int(rgb.max()) <= 8 and float(rgb.mean()) <= 1.0):
                    raise RuntimeError("Full-precision image generation returned a blank or black image; no image was saved.")
            if _INTERRUPT_EVENT.is_set():
                return {"success": False, "error": "Generation cancelled by user."}

            up_w = payload.get("upscale_width")
            up_h = payload.get("upscale_height")
            if up_w and up_h:
                from PIL import Image
                img = img.resize((int(up_w), int(up_h)), Image.Resampling.LANCZOS)

            b64 = _encode_pil_png_b64(img)
            elapsed_ms = int((time.time() - t0) * 1000)
            return {
                "success": True,
                "bytes": b64,
                "mime": "image/png",
                "filename": f"yogatik_{seed}.png",
                "seed": seed,
                "width": img.width,
                "height": img.height,
                "model": os.path.basename(model_ref),
                "device": hw["device"],
                "precision": str(next(pipe.unet.parameters()).dtype).replace("torch.", ""),
                "elapsed_ms": elapsed_ms,
            }
        finally:
            if payload.get("dormant_unload"):
                _clear_cache()
            _set_progress(busy=False, phase="idle", percent=100, message="")


def _frames_to_mp4_b64(frames, fps=16):
    """Export PIL frames list to H.264 MP4 base64 (or animated WEBP fallback)."""
    import numpy as np
    imageio = _safe_import("imageio")
    if imageio is not None:
        with tempfile.NamedTemporaryFile(suffix=".mp4", delete=False) as tf:
            tmp_path = tf.name
        try:
            arrs = [np.asarray(f.convert("RGB")) for f in frames]
            try:
                writer = imageio.get_writer(tmp_path, fps=fps, codec="libx264", quality=8, macro_block_size=1)
                for a in arrs:
                    writer.append_data(a)
                writer.close()
                with open(tmp_path, "rb") as fh:
                    return base64.b64encode(fh.read()).decode("ascii"), "video/mp4", ".mp4"
            except Exception:
                pass
        finally:
            try:
                os.remove(tmp_path)
            except Exception:
                pass

    # Fallback: animated WebP via Pillow (zero external codecs needed)
    buf = io.BytesIO()
    duration_ms = max(20, int(round(1000.0 / max(1, fps))))
    frames[0].save(
        buf,
        format="WEBP",
        save_all=True,
        append_images=frames[1:],
        duration=duration_ms,
        loop=0,
        quality=90,
    )
    return base64.b64encode(buf.getvalue()).decode("ascii"), "image/webp", ".webp"


def _resolve_animatediff_memory_plan(hw, width, height, num_frames, fps, steps, mode="auto"):
    """Reduce AnimateDiff's working set without changing the requested playback cadence."""
    mode = str(mode or "auto").lower()
    if mode not in ("auto", "balanced", "low-vram", "quality"):
        mode = "auto"

    gib = 1024 ** 3
    total_vram = int(hw.get("primary_vram_total") or hw.get("vram_total") or 0)
    free_vram = int(hw.get("primary_vram_free") or hw.get("vram_free") or 0)
    if mode == "auto":
        if not total_vram or total_vram <= 6 * gib or (free_vram and free_vram < int(2.5 * gib)):
            profile = "low-vram"
        elif total_vram <= 10 * gib:
            profile = "balanced"
        else:
            profile = "quality"
    else:
        profile = mode

    requested = {
        "width": int(width), "height": int(height), "frames": int(num_frames),
        "fps": int(fps), "steps": int(steps),
    }
    if profile == "quality":
        return {"profile": profile, **requested, "requested": requested, "note": "Requested settings kept."}

    is_4gb_or_less = total_vram and total_vram <= 4 * gib
    max_side, frame_limit, step_limit = (512, 16, 12) if profile == "low-vram" and is_4gb_or_less else ((640, 16, 16) if profile == "low-vram" else (768, 24, 18))
    scale = min(1.0, max_side / max(requested["width"], requested["height"]))
    safe_width = max(256, int((requested["width"] * scale) // 16) * 16)
    safe_height = max(256, int((requested["height"] * scale) // 16) * 16)
    safe_frames = min(requested["frames"], frame_limit)
    # Never spread a short AnimateDiff window over the caller's whole scene.
    # That made 16 frames span 5–40 seconds at 1–3 fps and looked like a
    # slideshow. Callers should stitch short clips to cover longer scenes.
    safe_fps = requested["fps"]
    safe_steps = min(requested["steps"], step_limit)
    return {
        "profile": profile,
        "width": safe_width,
        "height": safe_height,
        "frames": safe_frames,
        "fps": safe_fps,
        "steps": safe_steps,
        "requested": requested,
        "note": (
            f"{profile} profile: {safe_width}x{safe_height}, {safe_frames} frames, "
            f"{safe_steps} steps at {safe_fps} fps; clip duration is {safe_frames / max(1, safe_fps):.2f}s."
        ),
    }


def generate_video(payload):
    import torch
    import numpy as np
    from diffusers import (
        AnimateDiffPipeline,
        DDIMScheduler,
        MotionAdapter,
        StableVideoDiffusionPipeline,
    )

    _INTERRUPT_EVENT.clear()
    hw = _hw_info()
    if not hw["ready"]:
        return {"success": False, "error": "PyTorch / Diffusers runtime is not installed yet."}

    mode = str(payload.get("mode") or ("img2vid" if payload.get("image_base64") else "text2vid"))
    memory_plan = None
    prompt = str(payload.get("prompt") or "").strip()
    negative = str(payload.get("negative") or payload.get("negative_prompt") or "blurry, deformed, flickering, low quality, watermark")
    seed = int(payload["seed"]) if payload.get("seed") is not None else random.randint(0, 2 ** 31 - 1)
    width = max(256, min(1280, (int(payload.get("width") or 512) // 16) * 16))
    height = max(256, min(1280, (int(payload.get("height") or 512) // 16) * 16))
    num_frames = max(6, min(129, int(payload.get("frames") or payload.get("videoFrames") or 16)))
    fps = max(1, min(30, int(payload.get("fps") or 8)))
    steps = max(4, min(60, int(payload.get("steps") or 20)))
    cfg = float(payload.get("cfg") if payload.get("cfg") is not None else 7.5)
    motion_bucket = int(payload.get("motion_bucket_id") or payload.get("motionBucketId") or 127)

    dtype = torch.float16 if hw["device"] == "cuda" else torch.float32
    cache_dir = os.path.join(MODELS_DIR, "diffusers")

    with _INFER_LOCK:
        t0 = time.time()
        _set_progress(busy=True, phase="loading_video", step=0, total_steps=steps, percent=0, message=f"Loading {mode} model…", error=None)
        try:
            if mode == "img2vid":
                if not payload.get("image_base64"):
                    return {"success": False, "error": "image_base64 is required for img2vid"}
                init_img = _decode_b64_image(payload["image_base64"]).resize((width, height))
                svd_ref = _resolve_model_ref(payload.get("checkpoint") or payload.get("model"), "img2vid")
                # The published SVD checkpoints support short, fixed temporal
                # windows. Enforce that boundary here as well as in the UI/API
                # caller so oversized requests cannot crash inference.
                max_svd_frames = 25 if re.search(r"(?:^|[._-])xt(?:[._-]|$)|img2vid-xt", str(svd_ref), re.I) else 14
                num_frames = min(num_frames, max_svd_frames)
                cache_key = f"video:svd:{svd_ref}:{dtype}"
                pipe = _PIPE_CACHE.get(cache_key)
                if pipe is None:
                    _clear_cache(keep_key=cache_key)
                    pipe = _load_with_multi_gpu(StableVideoDiffusionPipeline, svd_ref, hw, torch_dtype=dtype, cache_dir=cache_dir)
                    _optimize_pipe_memory(pipe, hw)
                    _PIPE_CACHE[cache_key] = pipe
                generator = torch.Generator(device="cpu").manual_seed(seed)
                _set_progress(phase="sampling_video", message=f"Animating {num_frames} frames ({width}x{height})…")
                out = pipe(
                    init_img,
                    width=width,
                    height=height,
                    num_frames=num_frames,
                    num_inference_steps=steps,
                    motion_bucket_id=motion_bucket,
                    decode_chunk_size=4,
                    generator=generator,
                    callback_on_step_end=_step_callback(steps),
                )
                frames = out.frames[0]
            else:
                if not prompt:
                    return {"success": False, "error": "prompt is required for text2vid"}
                vid_ref = _resolve_model_ref(payload.get("model") or payload.get("video_model"), "text2vid")
                if "ltx" in str(vid_ref).lower():
                    import diffusers
                    ltx_cls = getattr(diffusers, "LTX2Pipeline", None) or getattr(diffusers, "LTXPipeline", None)
                    if ltx_cls is None:
                        raise RuntimeError("The installed Diffusers runtime does not provide LTXPipeline or LTX2Pipeline. Update the managed Diffusers runtime and try again.")
                    cache_key = f"video:ltx:{vid_ref}:{dtype}"
                    pipe = _PIPE_CACHE.get(cache_key)
                    if pipe is None:
                        _clear_cache(keep_key=cache_key)
                        pipe = _load_with_multi_gpu(ltx_cls, vid_ref, hw, torch_dtype=dtype, cache_dir=cache_dir)
                        _optimize_pipe_memory(pipe, hw, prefer_speed=True)
                        _PIPE_CACHE[cache_key] = pipe
                    generator = torch.Generator(device="cpu").manual_seed(seed)
                    ltx_frames = max(9, ((num_frames - 1) // 8) * 8 + 1)
                    _set_progress(phase="sampling_video", message=f"LTX MoE generating {ltx_frames} frames ({width}x{height})…")
                    out = pipe(
                        prompt=prompt,
                        negative_prompt=negative,
                        width=width,
                        height=height,
                        num_frames=ltx_frames,
                        frame_rate=float(fps),
                        num_inference_steps=steps,
                        guidance_scale=min(cfg, 4.0),
                        generator=generator,
                        callback_on_step_end=_step_callback(steps, stage="LTX-MoE"),
                    )
                    frames = out.frames[0]
                elif "wan" in str(vid_ref).lower():
                    from diffusers import WanPipeline
                    cache_key = f"video:wan:{vid_ref}:{dtype}"
                    pipe = _PIPE_CACHE.get(cache_key)
                    if pipe is None:
                        _clear_cache(keep_key=cache_key)
                        pipe = _load_with_multi_gpu(WanPipeline, vid_ref, hw, torch_dtype=dtype, cache_dir=cache_dir)
                        _optimize_pipe_memory(pipe, hw)
                        _PIPE_CACHE[cache_key] = pipe
                    generator = torch.Generator(device="cpu").manual_seed(seed)
                    out = pipe(
                        prompt=prompt,
                        negative_prompt=negative,
                        width=width,
                        height=height,
                        num_frames=num_frames,
                        num_inference_steps=steps,
                        guidance_scale=cfg,
                        generator=generator,
                        callback_on_step_end=_step_callback(steps),
                    )
                    frames = out.frames[0]
                else:
                    memory_plan = _resolve_animatediff_memory_plan(
                        hw, width, height, num_frames, fps, steps, payload.get("memory_mode", "auto")
                    )
                    width = memory_plan["width"]
                    height = memory_plan["height"]
                    num_frames = memory_plan["frames"]
                    fps = memory_plan["fps"]
                    steps = memory_plan["steps"]
                    base_ref = _resolve_model_ref(payload.get("base_model") or payload.get("checkpoint") or "Lykon/dreamshaper-8", "image")
                    gib = 1024 ** 3
                    total_vram = int(hw.get("primary_vram_total") or hw.get("vram_total") or 0)
                    force_stable_fp32 = hw["device"] == "cuda" and total_vram and total_vram <= 4 * gib
                    video_dtype = torch.float32 if force_stable_fp32 else dtype
                    if force_stable_fp32:
                        memory_plan["precision"] = "float32"
                        memory_plan["scheduler"] = "DDIM linear"
                        memory_plan["guidance_scale"] = min(cfg, 5.5)
                        memory_plan["note"] += " Using full precision because fp16 AnimateDiff produced unstable latents on GPUs with 4 GB VRAM or less."
                    cache_key = f"video:animatediff:{vid_ref}:{base_ref}:{video_dtype}:{memory_plan['profile']}"
                    pipe = _PIPE_CACHE.get(cache_key)
                    if pipe is None:
                        _clear_cache(keep_key=cache_key)
                        adapter_variant = "fp16" if (
                            "animatediff-motion-adapter-v1-5-3" in str(vid_ref).lower()
                            or (os.path.isdir(vid_ref) and os.path.isfile(os.path.join(vid_ref, "diffusion_pytorch_model.fp16.safetensors")))
                        ) else None
                        base_variant = "fp16" if (
                            str(base_ref).lower().rstrip("/") == "lykon/dreamshaper-8"
                            or (os.path.isdir(base_ref) and os.path.isfile(os.path.join(base_ref, "unet", "diffusion_pytorch_model.fp16.safetensors")))
                        ) else None
                        adapter_options = {"variant": adapter_variant} if adapter_variant else {}
                        base_options = {"variant": base_variant} if base_variant else {}
                        if force_stable_fp32:
                            adapter_options = {"variant": None}
                            base_options = {"variant": None}
                        adapter = MotionAdapter.from_pretrained(
                            vid_ref,
                            torch_dtype=video_dtype,
                            cache_dir=cache_dir,
                            **adapter_options,
                        )
                        if os.path.isfile(base_ref):
                            pipe = AnimateDiffPipeline.from_single_file(base_ref, motion_adapter=adapter, torch_dtype=video_dtype)
                        else:
                            pipe = AnimateDiffPipeline.from_pretrained(
                                base_ref,
                                motion_adapter=adapter,
                                torch_dtype=video_dtype,
                                cache_dir=cache_dir,
                                **base_options,
                            )
                        try:
                            if memory_plan["profile"] == "low-vram":
                                # AnimateDiff is sensitive to the base model's
                                # scheduler defaults. Use the documented linear
                                # DDIM schedule on small GPUs so a known-unstable
                                # DPM++ first pass does not waste minutes before
                                # the stability retry can run.
                                pipe.scheduler = DDIMScheduler.from_config(
                                    pipe.scheduler.config,
                                    beta_schedule="linear",
                                    clip_sample=False,
                                    timestep_spacing="linspace",
                                    steps_offset=1,
                                )
                                memory_plan["scheduler"] = "DDIM stable low-VRAM"
                                memory_plan["note"] += " Using the stable linear DDIM schedule for low-VRAM AnimateDiff."
                            else:
                                from diffusers import DPMSolverMultistepScheduler
                                pipe.scheduler = DPMSolverMultistepScheduler.from_config(
                                    pipe.scheduler.config,
                                    algorithm_type="dpmsolver++",
                                    solver_order=2,
                                    solver_type="midpoint",
                                )
                                memory_plan["scheduler"] = "DPM++ 2M"
                                memory_plan["note"] += " Using the 2nd-order DPM++ sampler for quality at fewer steps."
                        except Exception:
                            pipe.scheduler = DDIMScheduler.from_config(
                                pipe.scheduler.config,
                                beta_schedule="linear",
                                clip_sample=False,
                                timestep_spacing="linspace",
                                steps_offset=1,
                            )
                            memory_plan["scheduler"] = "DDIM fallback"
                        # Full-precision AnimateDiff nearly fills a 4 GB card.
                        # Sequential offload is slower but avoids the multi-minute
                        # first-step stall observed with model-level offload.
                        _optimize_pipe_memory(pipe, hw, prefer_speed=not force_stable_fp32)
                        _PIPE_CACHE[cache_key] = pipe
                    else:
                        memory_plan["scheduler"] = "DPM++ 2M" if pipe.scheduler.__class__.__name__.startswith("DPMSolver") else "DDIM fallback"
                    if force_stable_fp32:
                        # Keep the same well-behaved sampler settings on cache hits.
                        pipe.scheduler = DDIMScheduler.from_config(
                            pipe.scheduler.config,
                            beta_schedule="linear",
                            clip_sample=False,
                            timestep_spacing="linspace",
                            steps_offset=1,
                        )
                        memory_plan["scheduler"] = "DDIM linear"
                    generator = torch.Generator(device="cpu").manual_seed(seed)
                    _set_progress(phase="sampling_video", message=f"Generating {num_frames} video frames…")
                    call_args = {
                        "prompt": prompt,
                        "negative_prompt": negative,
                        "width": width,
                        "height": height,
                        "num_frames": num_frames,
                        "num_inference_steps": steps,
                        "guidance_scale": min(cfg, 5.5) if force_stable_fp32 else cfg,
                        "generator": generator,
                        "callback_on_step_end": _step_callback(steps, validate_latents=True, stage="AnimateDiff"),
                    }
                    try:
                        out = pipe(**call_args)
                    except RuntimeError as first_error:
                        # DPM++ can produce NaNs with some fp16 SD 1.5 checkpoints
                        # on low-VRAM GPUs. A failed first attempt is cheap to
                        # identify, so retry once with DDIM, a fresh seed stream,
                        # and gentler classifier-free guidance rather than
                        # returning a broken clip or silently swapping in stills.
                        if "AnimateDiff produced non-finite values during sampling" not in str(first_error):
                            raise
                        if _INTERRUPT_EVENT.is_set():
                            return {"success": False, "error": "Video generation cancelled by user."}

                        pipe.scheduler = DDIMScheduler.from_config(
                            pipe.scheduler.config,
                            beta_schedule="linear",
                            clip_sample=False,
                            timestep_spacing="linspace",
                            steps_offset=1,
                        )
                        safe_cfg = min(cfg, 5.5)
                        memory_plan["scheduler"] = "DDIM stability retry"
                        memory_plan["guidance_scale"] = safe_cfg
                        memory_plan["note"] += " DPM++ produced non-finite latents; retried with DDIM and reduced guidance."
                        _set_progress(
                            phase="sampling_video",
                            step=0,
                            total_steps=steps,
                            percent=0,
                            message="Retrying with the stable DDIM video sampler…",
                        )
                        call_args["guidance_scale"] = safe_cfg
                        call_args["generator"] = torch.Generator(device="cpu").manual_seed(seed)
                        call_args["callback_on_step_end"] = _step_callback(steps, validate_latents=True, stage="AnimateDiff")
                        try:
                            out = pipe(**call_args)
                        except RuntimeError as retry_error:
                            if "AnimateDiff produced non-finite values during sampling" not in str(retry_error):
                                raise
                            raise RuntimeError(
                                "AnimateDiff produced non-finite latents with both DPM++ and the DDIM stability retry. "
                                "Try a different SD 1.5 base checkpoint or reduce the requested guidance scale."
                            ) from retry_error
                    frames = out.frames[0]

            if _INTERRUPT_EVENT.is_set():
                return {"success": False, "error": "Video generation cancelled by user."}

            if not frames:
                raise RuntimeError("The video model returned no frames.")
            if all(not np.asarray(frame.convert("RGB")).any() for frame in frames):
                raise RuntimeError(
                    "The video model returned completely black frames. "
                    "The render was rejected instead of saving an unusable clip. "
                    "On a low-VRAM GPU, retry with video_motion_mode=auto or hybrid, "
                    "or choose a smaller compatible temporal model; low-VRAM settings do not guarantee Wan 2.2 compatibility."
                )

            b64, mime, ext = _frames_to_mp4_b64(frames, fps=fps)
            elapsed_ms = int((time.time() - t0) * 1000)
            return {
                "success": True,
                "bytes": b64,
                "mime": mime,
                "filename": f"yogatik_video_{seed}{ext}",
                "seed": seed,
                "width": width,
                "height": height,
                "fps": fps,
                "frames": len(frames),
                "elapsed_ms": elapsed_ms,
                "memory_mode": memory_plan["profile"] if memory_plan else None,
                "memory_plan": memory_plan,
                "moe_plan": payload.get("moe_plan") if isinstance(payload.get("moe_plan"), dict) else None,
            }
        finally:
            if payload.get("dormant_unload"):
                _clear_cache()
            _set_progress(busy=False, phase="idle", percent=100, message="")


def execute_workflow(workflow):
    """Execute a Yogatik node graph natively inside Diffusers."""
    if not isinstance(workflow, dict) or not workflow:
        return {"success": False, "error": "Workflow JSON must be a non-empty node dictionary."}

    # Topological sort over node references [nodeId, slotIndex]
    resolved = {}
    visiting = set()
    outputs = []

    def eval_node(nid):
        nid = str(nid)
        if nid in resolved:
            return resolved[nid]
        if nid in visiting:
            raise ValueError(f"Cycle detected at node {nid}")
        visiting.add(nid)
        node = workflow.get(nid)
        if not node:
            raise ValueError(f"Missing node {nid}")

        ctype = node.get("class_type")
        raw_inputs = node.get("inputs") or {}
        _set_progress(active_node=nid, message=f"Running node {nid} ({ctype})…")

        def val(k, default=None):
            v = raw_inputs.get(k, default)
            if isinstance(v, list) and len(v) >= 2 and str(v[0]) in workflow:
                res = eval_node(str(v[0]))
                slot = int(v[1]) if len(v) > 1 else 0
                if isinstance(res, tuple):
                    return res[slot] if slot < len(res) else res[0]
                return res
            return v

        result = None
        if ctype in ("CheckpointLoaderSimple", "ImageOnlyCheckpointLoader", "UNETLoader"):
            ckpt = val("ckpt_name") or val("unet_name")
            result = ({"model": ckpt}, {"clip": ckpt}, {"vae": ckpt})
        elif ctype == "LoraLoader":
            m = dict(val("model") or {})
            m["lora"] = val("lora_name")
            m["lora_scale"] = val("strength_model", 0.8)
            result = (m, val("clip"))
        elif ctype == "CLIPTextEncode":
            result = str(val("text", ""))
        elif ctype == "EmptyLatentImage":
            result = {
                "kind": "empty",
                "width": int(val("width", 768)),
                "height": int(val("height", 768)),
                "batch_size": int(val("batch_size", 1)),
            }
        elif ctype == "LoadImage":
            result = {"image_b64": str(val("image", ""))}
        elif ctype == "InpaintMask":
            src_img = val("image") or {}
            mask_b64 = str(val("mask", ""))
            result = (src_img, mask_b64)
        elif ctype == "VAEEncode":
            pixels = val("pixels") or {}
            mask_b64 = val("mask")
            result = {"kind": "image", "image_b64": pixels.get("image_b64") or pixels.get("bytes", ""), "mask_b64": str(mask_b64 or "")}
        elif ctype in ("KSampler", "KSamplerAdvanced"):
            model_info = val("model") or {}
            pos = val("positive", "")
            neg = val("negative", "")
            lat = val("latent_image") or {}
            req = {
                "checkpoint": model_info.get("model"),
                "lora": model_info.get("lora"),
                "lora_scale": model_info.get("lora_scale", 0.8),
                "prompt": pos,
                "negative": neg,
                "width": lat.get("width", 768),
                "height": lat.get("height", 768),
                "steps": val("steps", 24),
                "cfg": val("cfg", 7.0),
                "seed": val("seed"),
                "sampler": val("sampler_name", "dpmpp_2m"),
                "scheduler": val("scheduler", "karras"),
                "strength": val("denoise", 0.75),
            }
            if lat.get("image_b64"):
                req["init_image_base64"] = lat["image_b64"]
            if lat.get("mask_b64"):
                req["mask_base64"] = lat["mask_b64"]
            img_res = generate_image(req)
            if not img_res.get("success"):
                raise RuntimeError(img_res.get("error") or "KSampler generation failed")
            result = {"kind": "decoded_image", "prompt": pos, "negative": neg, "cfg": req["cfg"], **img_res}
        elif ctype == "VAEDecode":
            samples = val("samples")
            result = samples
        elif ctype == "ImageScale":
            src = val("image") or {}
            if src.get("bytes"):
                from PIL import Image
                tw = (max(128, min(4096, int(val("width", 1280)))) // 8) * 8
                th = (max(128, min(4096, int(val("height", 720)))) // 8) * 8
                im = _decode_b64_image(src["bytes"]).resize((tw, th), Image.Resampling.LANCZOS)
                src = {**src, "bytes": _encode_pil_png_b64(im), "width": tw, "height": th}
                # Optional 2nd-pass HiRes img2img refinement when requested
                hires_denoise = float(val("hires_denoise", 0) or 0)
                if hires_denoise > 0 and src.get("prompt"):
                    refined = generate_image({
                        "prompt": src["prompt"],
                        "negative": src.get("negative", ""),
                        "checkpoint": src.get("model"),
                        "init_image_base64": src["bytes"],
                        "width": tw,
                        "height": th,
                        "steps": max(8, int(val("hires_steps", 14))),
                        "cfg": float(src.get("cfg", 7.0)),
                        "strength": min(0.65, max(0.1, hires_denoise)),
                        "seed": src.get("seed"),
                    })
                    if refined.get("success"):
                        src = {"kind": "decoded_image", **refined}
            result = src
        elif ctype == "SVD_img2vid_Conditioning":
            src = val("init_image") or {}
            img_b64 = src.get("bytes") or src.get("image_b64")
            vid_res = generate_video({
                "mode": "img2vid",
                "image_base64": img_b64,
                "width": val("width", 576),
                "height": val("height", 320),
                "frames": val("video_frames", 16),
                "fps": val("fps", 8),
                "motion_bucket_id": val("motion_bucket_id", 127),
                "seed": val("seed"),
            })
            if not vid_res.get("success"):
                raise RuntimeError(vid_res.get("error") or "SVD video generation failed")
            result = {"kind": "video", **vid_res}
        elif ctype == "WanVideoGenerator":
            pos = val("positive", "")
            neg = val("negative", "")
            vid_res = generate_video({
                "mode": "text2vid",
                "video_model": val("video_model"),
                "prompt": pos,
                "negative": neg,
                "width": val("width", 512),
                "height": val("height", 512),
                "frames": val("video_frames", 16),
                "fps": val("fps", 8),
                "steps": val("steps", 20),
                "cfg": val("cfg", 7.5),
                "seed": val("seed"),
            })
            if not vid_res.get("success"):
                raise RuntimeError(vid_res.get("error") or "Video generation failed")
            result = {"kind": "video", **vid_res}
        elif ctype == "SaveImage":
            img = val("images") or {}
            if img.get("bytes"):
                outputs.append({
                    "nodeId": nid,
                    "type": "image",
                    "data": img["bytes"],
                    "mime": img.get("mime", "image/png"),
                    "filename": img.get("filename", f"yogatik_{nid}.png"),
                    "width": img.get("width"),
                    "height": img.get("height"),
                    "seed": img.get("seed"),
                })
            result = img
        elif ctype in ("SaveVideo", "SaveAnimatedWEBP"):
            vid = val("video") or val("images") or {}
            if vid.get("bytes"):
                outputs.append({
                    "nodeId": nid,
                    "type": "video",
                    "data": vid["bytes"],
                    "mime": vid.get("mime", "video/mp4"),
                    "filename": vid.get("filename", f"yogatik_{nid}.mp4"),
                    "width": vid.get("width"),
                    "height": vid.get("height"),
                    "fps": vid.get("fps"),
                    "frames": vid.get("frames"),
                    "seed": vid.get("seed"),
                })
            result = vid
        else:
            # Evaluate upstream refs even for passthrough unknown nodes
            for k in raw_inputs:
                val(k)
            result = {}

        visiting.remove(nid)
        resolved[nid] = result
        return result

    try:
        # Start from sink output nodes (SaveImage / SaveVideo), or all leaf nodes
        sinks = [nid for nid, n in workflow.items() if n.get("class_type") in ("SaveImage", "SaveVideo", "SaveAnimatedWEBP")]
        if not sinks:
            sinks = list(workflow.keys())
        for sid in sinks:
            eval_node(sid)
        _set_progress(active_node=None, busy=False, phase="idle", percent=100, message="")
        return {"success": True, "outputs": outputs, "prompt_id": f"yogatik_{int(time.time())}"}
    except Exception as exc:
        _set_progress(active_node=None, busy=False, phase="idle", percent=0, message=str(exc))
        return {"success": False, "error": str(exc), "trace": traceback.format_exc()[-1200:]}


def _snapshot_download_with_http_fallback(snapshot_download, repo, kwargs):
    """Retry a Hugging Face Xet CAS transfer over standard HTTPS when its stream is corrupt."""
    try:
        return snapshot_download(**kwargs)
    except Exception as exc:
        if "cas client error" not in str(exc).lower():
            raise

        # Xet's Rust client can fail while decoding a large transfer response.
        # Disable it for this process and retry the same snapshot so the Hub's
        # regular resumable HTTP downloader can continue from its cached files.
        os.environ["HF_HUB_DISABLE_XET"] = "1"
        for module_name in ("huggingface_hub.constants", "huggingface_hub.file_download"):
            try:
                module = __import__(module_name, fromlist=["HF_HUB_DISABLE_XET"])
                module.HF_HUB_DISABLE_XET = True
            except Exception:
                pass
        _set_progress(
            busy=True,
            phase="downloading",
            percent=0,
            message=f"Hugging Face's optimized transfer failed for {repo}; retrying over HTTPS…",
            download={"repo": repo, "status": "retrying", "transport": "https"},
        )
        try:
            return snapshot_download(**kwargs)
        except Exception as retry_exc:
            raise RuntimeError(
                f"Hugging Face download failed using both optimized transfer and HTTPS retry: {retry_exc}"
            ) from retry_exc


def download_model(payload):
    repo = str(payload.get("repo") or "").strip()
    if not repo:
        return {"success": False, "error": "repo or URL is required"}
    try:
        from huggingface_hub import snapshot_download
        from tqdm.auto import tqdm as Tqdm
    except Exception as exc:
        return {"success": False, "error": f"Model download dependencies are unavailable: {exc}"}

    safe_name = repo.replace("/", "--")
    dest_dir = os.path.join(MODELS_DIR, "diffusers", safe_name)
    os.makedirs(dest_dir, exist_ok=True)
    repo_key = repo.lower().strip("/")
    allow_patterns = None
    if repo_key == "guoyww/animatediff-motion-adapter-v1-5-3":
        # The two adapter weight files are duplicate full/fp16 variants. Keep
        # only the fp16 file used by the built-in low-VRAM video pipeline.
        allow_patterns = ["config.json", "diffusion_pytorch_model.fp16.safetensors"]
    elif repo_key == "lykon/dreamshaper-8":
        # AnimateDiff needs only the fp16 text encoder, UNet, VAE and tokenizer;
        # the safety checker and full precision duplicates add several GB.
        allow_patterns = [
            "model_index.json",
            "feature_extractor/preprocessor_config.json",
            "scheduler/scheduler_config.json",
            "safety_checker/config.json",
            "safety_checker/model.fp16.safetensors",
            "text_encoder/config.json",
            "text_encoder/model.fp16.safetensors",
            "tokenizer/*",
            "unet/config.json",
            "unet/diffusion_pytorch_model.fp16.safetensors",
            "vae/config.json",
            "vae/diffusion_pytorch_model.fp16.safetensors",
        ]

    _set_progress(busy=True, phase="downloading", percent=0, message=f"Connecting to Hugging Face for {repo}…", download={"repo": repo, "status": "downloading"})

    class DownloadProgress(Tqdm):
        def update(self, n=1):
            changed = super().update(n)
            total = getattr(self, "total", None)
            current = int(getattr(self, "n", 0) or 0)
            label = str(getattr(self, "desc", None) or "model file")
            detail = {"repo": repo, "status": "downloading", "file": os.path.basename(label), "downloadedBytes": current}
            if total and total > 0:
                file_percent = min(99, int(current * 100 / total))
                detail.update(totalBytes=int(total), filePercent=file_percent)
                message = f"Downloading {repo} · {os.path.basename(label)} ({file_percent}%)"
                _set_progress(busy=True, phase="downloading", percent=file_percent, message=message, download=detail)
            else:
                _set_progress(busy=True, phase="downloading", message=f"Downloading {repo} · {os.path.basename(label)}…", download=detail)
            return changed

    try:
        download_kwargs = dict(
            repo_id=repo,
            local_dir=dest_dir,
            cache_dir=os.path.join(MODELS_DIR, "diffusers"),
            allow_patterns=allow_patterns,
            ignore_patterns=["*.bin", "*.msgpack", "*.h5", "*.ot"],
            tqdm_class=DownloadProgress,
        )
        _snapshot_download_with_http_fallback(snapshot_download, repo, download_kwargs)
        with open(os.path.join(dest_dir, ".yogatik_repo"), "w", encoding="utf-8") as fh:
            fh.write(repo)
        _set_progress(busy=False, phase="idle", percent=100, message="", download={"repo": repo, "status": "completed"})
        return {"success": True, "repo": repo, "path": dest_dir}
    except Exception as exc:
        _set_progress(busy=False, phase="idle", percent=0, message=str(exc), download={"repo": repo, "status": "error", "error": str(exc)})
        return {"success": False, "error": str(exc)}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def _send_json(self, code, data):
        body = json.dumps(data).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self):
        length = int(self.headers.get("Content-Length") or "0")
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/ready":
            # Startup probes must stay lightweight: importing torch and
            # diffusers for /health can take several seconds on first launch.
            self._send_json(200, {
                "ok": True,
                "service": "yogatik-local-diffusion",
                "listening": True,
            })
        elif path == "/health":
            self._send_json(200, _hw_info())
        elif path == "/models":
            self._send_json(200, _scan_models())
        elif path == "/progress":
            with _STATE_LOCK:
                self._send_json(200, dict(_PROGRESS))
        else:
            self._send_json(404, {"error": "Not found"})

    def do_POST(self):
        path = urlparse(self.path).path
        try:
            body = self._read_json()
        except Exception as exc:
            self._send_json(400, {"success": False, "error": f"Invalid JSON: {exc}"})
            return

        try:
            if path == "/generate/image":
                result = generate_image(body)
            elif path == "/generate/video":
                result = generate_video(body)
            elif path == "/workflow/execute":
                result = execute_workflow(body.get("workflow") if "workflow" in body else body)
            elif path == "/download-model":
                result = download_model(body)
            elif path == "/interrupt":
                _INTERRUPT_EVENT.set()
                result = {"ok": True}
            else:
                self._send_json(404, {"error": "Not found"})
                return
        except Exception as exc:
            # Never let a model import/download/inference exception tear down
            # the HTTP response. The desktop client otherwise sees an opaque
            # ECONNRESET/socket hang-up instead of the actionable Python error.
            detail = f"{type(exc).__name__}: {exc}"
            traceback.print_exc()
            _set_progress(busy=False, phase="error", percent=0, message=detail, error=detail)
            result = {"success": False, "error": detail}

        try:
            self._send_json(200, result)
        except (BrokenPipeError, ConnectionResetError):
            # The caller may have closed its socket after a timeout/cancel.
            pass


def main():
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"[local-diffusion] listening on 127.0.0.1:{PORT}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
