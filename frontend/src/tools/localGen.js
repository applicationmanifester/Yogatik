/**
 * Local image and temporal video generation through Yogatik's built-in
 * PyTorch/Diffusers runtime or an optional user-installed ComfyUI.
 *
 * These are DELIBERATELY separate tools from image_generate/video_render, not
 * a mode flag on them: image_generate is Pollinations (free, no install,
 * works everywhere) and video_render is the WebCodecs slideshow/narration
 * renderer (also free, works everywhere) — both keyless and universal. Local
 * generation trades that away for locally-controlled diffusion models the
 * user has installed themselves (SDXL, AnimateDiff, Wan, SVD, or ComfyUI video
 * models; no cloud call), which only exists in the desktop app. Folding it into
 * the existing tools would make their schemas lie about what always works.
 */

import { comfyStatus, generateComfyImage, generateComfyAnimeImage, generateComfyVideo, generateComfyTextVideo, isDesktopWithComfy } from '../comfy'
import {
  isDesktopWithLocalDiffusion,
  localDiffusionStatus,
  installLocalDiffusionRuntime,
  startLocalDiffusion,
  downloadLocalDiffusionModel,
  generateBuiltInDiffusionImage,
  generateBuiltInDiffusionVideo,
  executeNodeWorkflow,
} from '../localDiffusion'
import { fetchImage } from './imageGen'
import { proxyFetch } from './http'
import { saveMedia } from '../db'
import { invalidateDiffusionBackend } from '../video/diffusionWarmPool'

const DESKTOP_ONLY = {
  success: false,
  error: 'Local diffusion runs in the Yogatik desktop app. Install or start Yogatik Local Diffusion in Settings → Providers & Keys, or configure ComfyUI as an alternate local engine.',
}

function base64ToBlob(base64, mime) {
  const bin = atob(base64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

export const localRuntimeSetupTool = {
  schema: {
    description: 'Install or start Yogatik’s built-in local PyTorch/Diffusers runtime (.venv) and download local image/video models (e.g. Wan 2.1, AnimateDiff, Animagine XL) on Desktop.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['install_runtime', 'start_runtime', 'download_model', 'status'],
          description: 'Action to perform: install_runtime (create Python .venv with PyTorch/Diffusers), start_runtime (start local diffusion server), download_model (download HuggingFace repo/model), or status.',
        },
        model_repo: {
          type: 'string',
          description: 'HuggingFace model repo ID to download when action is "download_model" (e.g. "Wan-AI/Wan2.1-T2V-1.3B-Diffusers" or "cagliostrolab/animagine-xl-3.1").',
        },
      },
      required: ['action'],
    },
  },
  async execute({ action, model_repo } = {}) {
    if (!isDesktopWithLocalDiffusion()) return DESKTOP_ONLY
    if (action === 'status') {
      const status = await localDiffusionStatus()
      return { success: true, ...status }
    }
    if (action === 'install_runtime') {
      const res = await installLocalDiffusionRuntime()
      if (res?.ok !== false) invalidateDiffusionBackend()
      return { success: res?.ok !== false, ...(res || {}) }
    }
    if (action === 'start_runtime') {
      const res = await startLocalDiffusion()
      if (res?.ok !== false) invalidateDiffusionBackend()
      return { success: res?.ok !== false, ...(res || {}) }
    }
    if (action === 'download_model') {
      if (!model_repo) return { success: false, error: 'Provide model_repo when action is download_model.' }
      const res = await downloadLocalDiffusionModel(model_repo)
      if (res?.success !== false && res?.ok !== false) invalidateDiffusionBackend()
      return { success: res?.ok !== false, ...(res || {}) }
    }
    return { success: false, error: `Unknown action: ${action}` }
  },
}

export const comfyStatusTool = {
  schema: {
    description: 'Check whether ComfyUI is running and which checkpoints/video models are installed.',
    parameters: { type: 'object', properties: {} },
  },
  async execute() {
    const hasComfy = isDesktopWithComfy()
    if (!hasComfy) {
      return { success: true, desktop: false, installed: false, running: false, checkpoints: [], svd_checkpoints: [], text_video_models: null, note: 'ComfyUI status is available only in the Yogatik desktop app.' }
    }
    const status = await comfyStatus()
    return {
      success: true,
      desktop: true,
      installed: status.installed,
      running: status.running,
      checkpoints: status.checkpoints || [],
      svd_checkpoints: status.svdCheckpoints || [],
      text_video_models: status.videoModels || null,
      runtime: status.runtime || null,
      capabilities_error: status.capabilitiesError || null,
      runtime_error: status.runtimeError || null,
      samplers: status.samplers || [],
      schedulers: status.schedulers || [],
    }
  },
}

async function blobToBase64(blob) {
  const buf = await blob.arrayBuffer()
  let bin = ''
  const bytes = new Uint8Array(buf)
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk))
  }
  return btoa(bin)
}

async function getBuiltinStatus(provider = 'auto') {
  if (provider === 'comfy' || !isDesktopWithLocalDiffusion()) return null
  let status = await localDiffusionStatus()
  // The daemon only scans the model folders while it is running. Start it
  // before deciding that an installed model is missing from inventory.
  if (status.runtimeReady && !status.running) {
    try {
      const started = await startLocalDiffusion()
      if (started?.ok !== false) {
        invalidateDiffusionBackend()
        status = await localDiffusionStatus()
      }
    } catch { /* report the latest status and let the selected provider fail clearly */ }
  }
  return status
}

/** Resolve a checkpoint to a general-purpose quality model when one is recognizable. */
async function pickCheckpoint(explicit, list, kind) {
  if (explicit) return explicit
  if (list?.length) {
    if (kind === 'image') {
      // Prefer commonly used general-purpose checkpoints over an arbitrary first
      // entry, which may be a refiner, turbo, or niche-style model.
      const usable = list.filter(name => !/(?:refiner|inpaint|controlnet|turbo|lightning|\blcm\b|\bhyper\b|distill)/i.test(name))
      const preferred = usable.find(name => /juggernaut|realvis|dreamshaper|epicrealism|proteus/i.test(name))
        || usable.find(name => /sdxl|stable.diffusion.xl/i.test(name))
        || usable.find(name => /illustrious|animagine|pony/i.test(name))
      return preferred || list[0]
    }
    return list[0]
  }
  throw new Error(
    `No ${kind} checkpoint is installed in ComfyUI. Place one in ComfyUI's models/checkpoints folder and try again — ` +
    'comfy_status (or Settings → Providers & Keys → ComfyUI video connection) lists what is currently installed.'
  )
}

export const localImageGenTool = {
  schema: {
    description:
      'Generate an image locally on-device using Yogatik’s built-in PyTorch/Diffusers engine (or optional ComfyUI) — ' +
      'no cloud call, no API key. Desktop app only. Prefer image_generate for web builds or zero-setup cloud generation; ' +
      'use this when the user asks for local/offline/on-device generation or specifies a local checkpoint or LoRA.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Detailed image description. Preserve the requested art direction; otherwise favor crisp focus, clear subject separation, and vivid but natural color.' },
        negative: { type: 'string', description: 'What to avoid in the image.' },
        width: { type: 'number', description: 'Default 1024.' },
        height: { type: 'number', description: 'Default 1024.' },
        steps: { type: 'number', description: 'Sampling steps, 1-150 (default 30 for cleaner detail).' },
        cfg: { type: 'number', description: 'Classifier-free guidance scale, 0-30 (default 7).' },
        seed: { type: 'number', description: 'Reproducible seed (optional — a random one is used otherwise).' },
        checkpoint: { type: 'string', description: 'Checkpoint filename to use. If omitted, Yogatik prefers a recognizable general-purpose quality model; use comfy_status to inspect installed choices.' },
        sampler: { type: 'string', description: 'Sampler name (default: dpmpp_2m). See comfy_status for what this install supports.' },
        scheduler: { type: 'string', description: 'Scheduler name (default: karras).' },
        provider: { type: 'string', enum: ['auto', 'builtin', 'comfy'], description: 'Image engine. auto prefers Yogatik Local Diffusion when a local image checkpoint is installed, then ComfyUI.' },
        anime_preset: { type: 'string', enum: ['anime_90s', 'anime_modern', 'manga_panel'], description: 'Optional anime illustration preset (uses anime-tuned sampler, steps, and negative prompt).' },
      },
      required: ['prompt'],
    },
  },
  async execute({ prompt, negative, width, height, steps, cfg, seed, checkpoint, sampler, scheduler, provider = 'auto', anime_preset } = {}) {
    if (typeof prompt !== 'string' || !prompt.trim()) return { success: false, error: 'prompt is required' }

    const animeDirectives = {
      anime_90s: '90s anime style, cel shaded, retro aesthetic, film grain',
      anime_modern: 'modern anime style, detailed anime illustration, clean lineart, vibrant lighting',
      manga_panel: 'manga panel style, black and white line art, screentone, high contrast ink',
    }
    const honorsSoftLook = /\b(muted|desaturated|washed.?out|low.?contrast|soft.?focus|dreamy|hazy|foggy|misty|pastel|faded|vintage|watercolor|watercolour|impressionist)\b/i.test(prompt)
    const clarityAddition = honorsSoftLook
      ? ''
      : ', crisp focus, clear subject separation, vibrant but natural color, balanced exposure, finely detailed'
    const finalPrompt = anime_preset && animeDirectives[anime_preset]
      ? `${prompt}, ${animeDirectives[anime_preset]}`
      : `${prompt}${clarityAddition}`
    const qualityNegative = 'blurry, out of focus, washed out, low contrast, muddy colors, low detail, jpeg artifacts, text, watermark'
    const finalNegative = negative
      ? [negative, !anime_preset && !honorsSoftLook ? qualityNegative : ''].filter(Boolean).join(', ')
      : anime_preset || honorsSoftLook ? undefined : qualityNegative

    // Use the bundled engine for scene plates when it is ready. Previously
    // this tool always returned DESKTOP_ONLY without ComfyUI, even when
    // Yogatik Local Diffusion was installed and selected.
    const canProbeBuiltin = provider !== 'comfy' && isDesktopWithLocalDiffusion()
    const builtinStatus = canProbeBuiltin ? await getBuiltinStatus(provider) : null
    const builtinReady = !!(builtinStatus && (builtinStatus.runtimeReady || builtinStatus.running))
    const builtinImageModels = [...(builtinStatus?.checkpoints || []), ...(builtinStatus?.diffusersModels || [])]
    const hasBuiltinImageModel = builtinImageModels.length > 0
    const hasComfy = provider !== 'builtin' && isDesktopWithComfy()
    if (provider === 'builtin' && !builtinReady) {
      return { success: false, error: 'Yogatik Local Diffusion is not ready. Install or start it in Settings → Providers & Keys.' }
    }
    if (builtinReady && hasBuiltinImageModel && provider !== 'comfy') {
      let selectedCheckpoint = checkpoint
      if (!selectedCheckpoint) {
        const animeCheckpoint = anime_preset && builtinImageModels.find(name => /anime|anything|meina|counterfeit|pony|illustrious/i.test(name))
        try { selectedCheckpoint = animeCheckpoint || await pickCheckpoint(undefined, builtinImageModels, 'image') }
        catch (error) { return { success: false, error: error.message } }
      }
      const res = await generateBuiltInDiffusionImage({
        prompt: finalPrompt,
        negative: finalNegative,
        width: width || 768,
        height: height || 768,
        steps: steps || 24,
        cfg: cfg ?? 7,
        seed,
        checkpoint: selectedCheckpoint,
        sampler: sampler || 'dpmpp_2m',
        scheduler: scheduler || 'karras',
      })
      if (res?.success && res.bytes) {
        const mime = res.mime || 'image/png'
        const blob = base64ToBlob(res.bytes, mime)
        let mediaId = null
        try { mediaId = await saveMedia({ blob, mime, filename: res.filename || 'yogatik_local_image.png', meta: { retained: true, kind: 'generated-scene-keyframe', seed: res.seed } }) }
        catch (error) { console.warn('Could not store the generated local scene image:', error) }
        return {
          success: true,
          tool: 'local_image_generate',
          prompt,
          checkpoint: selectedCheckpoint,
          seed: res.seed,
          resolution: `${res.width}x${res.height}`,
          media_id: mediaId,
          display_url: URL.createObjectURL(blob),
          bytes: blob.size,
          provider: 'builtin',
          note: `Generated the scene image with Yogatik Local Diffusion (${selectedCheckpoint}).`,
        }
      }
      if (provider === 'builtin' || !hasComfy) return { success: false, error: res?.error || 'Yogatik Local Diffusion image generation failed.' }
    }

    if (!hasComfy) {
      if (builtinReady && !hasBuiltinImageModel) {
        return { success: false, error: 'Yogatik Local Diffusion is ready, but no image checkpoint is installed. Install a Stable Diffusion image checkpoint to generate scene art.' }
      }
      return DESKTOP_ONLY
    }

    const status = await comfyStatus()
    if (!status.running) {
      return { success: false, error: 'ComfyUI is not running. Start it from the Render tab before generating.' }
    }

    let resolvedCheckpoint
    try {
      const animePreferred = anime_preset && status.checkpoints?.find(c => /anime|anything|meina|counterfeit|pony|illustrious/i.test(c))
      resolvedCheckpoint = await pickCheckpoint(checkpoint || animePreferred, status.checkpoints, 'image')
    } catch (e) {
      return { success: false, error: e.message }
    }

    const genFn = anime_preset ? generateComfyAnimeImage : generateComfyImage
    const res = await genFn({
      prompt: finalPrompt, negative: finalNegative, width, height, steps, cfg, seed, sampler, scheduler,
      checkpoint: resolvedCheckpoint,
    })
    if (!res.success) return { success: false, error: res.error || 'Local image generation failed.' }

    const blob = base64ToBlob(res.bytes, res.mime || 'image/png')
    let mediaId = null
    try { mediaId = await saveMedia({ blob, mime: res.mime || 'image/png', filename: res.filename || 'local_image.png' }) }
    catch (e) { console.warn('Could not store the generated image:', e) }

    return {
      success: true,
      tool: 'local_image_generate',
      prompt,
      checkpoint: resolvedCheckpoint,
      seed: res.seed,
      resolution: `${res.width}x${res.height}`,
      media_id: mediaId,
      display_url: URL.createObjectURL(blob),
      bytes: blob.size,
      note: `Generated locally with ComfyUI (${resolvedCheckpoint}). No data left this machine.`,
    }
  },
}

export const localVideoGenTool = {
  schema: {
    description:
      'Animate a still image into a short video clip with Stable Video Diffusion using ComfyUI — runs entirely on the user\'s own GPU. This ANIMATES AN EXISTING IMAGE, it does not generate one from text — call image_generate or local_image_generate first and pass its image_url or display_url here. Produces an animated WEBP, not MP4 (MP4 export needs an extra ComfyUI node the base install does not include). Its video_url and fps can be passed as motion_clip_url and motion_clip_fps to an animation scene in video_render. Desktop app only, and needs an SVD checkpoint (e.g. svd_xt.safetensors) installed.',
    parameters: {
      type: 'object',
      properties: {
        image_url: { type: 'string', description: 'URL of the source image (from a prior image_generate/local_image_generate result, or any reachable image URL).' },
        checkpoint: { type: 'string', description: 'SVD checkpoint filename (default: the first one ComfyUI reports installed).' },
        width: { type: 'number', description: 'Default 1024.' },
        height: { type: 'number', description: 'Default 576.' },
        frames: { type: 'number', description: 'Frame count, 2-120 (default 25).' },
        fps: { type: 'number', description: 'Playback fps, 1-30 (default 6).' },
        motion: { type: 'number', description: 'Motion bucket id, 1-255 (default 127) — higher moves more.' },
        seed: { type: 'number', description: 'Reproducible seed (optional).' },
        provider: { type: 'string', enum: ['auto', 'builtin', 'comfy'], description: 'Video engine. auto prefers Yogatik Local Diffusion when an SVD model is installed, then ComfyUI.' },
      },
      required: ['image_url'],
    },
  },
  async execute({ image_url, checkpoint, width, height, frames, fps, motion, seed, provider = 'auto' } = {}) {
    if (typeof image_url !== 'string' || !image_url.trim()) return { success: false, error: 'image_url is required — animate an existing image, generate one first.' }

    let sourceBlob
    try {
      const resp = image_url.startsWith('blob:') || image_url.startsWith('data:')
        ? await fetch(image_url)
        : await fetchImage(image_url).catch(() => proxyFetch(image_url))
      if (!resp.ok) throw new Error(`Could not fetch source image (${resp.status})`)
      sourceBlob = await resp.blob()
    } catch (e) {
      return { success: false, error: `Could not read the source image: ${e.message}` }
    }
    const imageBytes = await blobToBase64(sourceBlob)

    const canProbeBuiltin = provider !== 'comfy' && isDesktopWithLocalDiffusion()
    const builtinStatus = canProbeBuiltin ? await getBuiltinStatus(provider) : null
    const builtinReady = !!(builtinStatus && (builtinStatus.runtimeReady || builtinStatus.running))
    const builtinVideoDetails = builtinStatus?.videoModelDetails || []
    const builtinSvdModels = (builtinVideoDetails.length
      ? builtinVideoDetails.filter(model => model.source === 'local_hf').map(model => model.name)
      : (builtinStatus?.videoModels || []))
      .filter(name => /svd|stable.video/i.test(name))
    const useBuiltinSvd = builtinReady && provider !== 'comfy' && (provider === 'builtin' || checkpoint || builtinSvdModels.length)
    if (provider === 'builtin' && !builtinReady) {
      return { success: false, error: 'Yogatik Local Diffusion is not ready. Install or start it in Settings → Providers & Keys.' }
    }
    if (useBuiltinSvd) {
      const selectedCheckpoint = checkpoint || builtinSvdModels.find(name => /xt/i.test(name)) || builtinSvdModels[0]
      if (!selectedCheckpoint) {
        return { success: false, error: 'No Stable Video Diffusion model is installed in Yogatik Local Diffusion. Install an SVD checkpoint or select ComfyUI.' }
      }
      const res = await generateBuiltInDiffusionVideo({
        mode: 'img2vid',
        image_base64: imageBytes,
        checkpoint: selectedCheckpoint,
        width: width || 576,
        height: height || 320,
        frames: frames || 25,
        fps: fps || 6,
        motion_bucket_id: motion || 127,
        seed,
      })
      if (!res?.success) return { success: false, error: res?.error || 'Yogatik Local Diffusion video generation failed.' }
      const mime = res.mime || 'video/mp4'
      const blob = base64ToBlob(res.bytes, mime)
      let mediaId = null
      try { mediaId = await saveMedia({ blob, mime, filename: res.filename || 'yogatik_local_video.mp4', meta: { retained: true, kind: 'generated-motion-clip', seed: res.seed } }) }
      catch (error) { console.warn('Could not store the generated local video:', error) }
      return {
        success: true,
        tool: 'local_video_generate',
        checkpoint: selectedCheckpoint,
        seed: res.seed,
        fps: res.fps,
        frames: res.frames,
        duration_sec: Number((res.frames / res.fps).toFixed(2)),
        media_id: mediaId,
        video_url: URL.createObjectURL(blob),
        bytes: blob.size,
        mime,
        provider: 'builtin',
        note: `Generated locally with Yogatik Local Diffusion (${selectedCheckpoint}).`,
      }
    }

    const hasComfy = provider !== 'builtin' && isDesktopWithComfy()
    if (!hasComfy) return DESKTOP_ONLY

    const status = await comfyStatus()
    if (!status.running) {
      return { success: false, error: 'ComfyUI is not running. Start it from the Render tab before generating.' }
    }

    let resolvedCheckpoint
    try {
      resolvedCheckpoint = await pickCheckpoint(checkpoint, status.svdCheckpoints, 'SVD (image-to-video)')
    } catch (e) {
      return { success: false, error: e.message }
    }

    const res = await generateComfyVideo({
      imageBytes, imageMime: sourceBlob.type || 'image/png',
      checkpoint: resolvedCheckpoint, width, height, videoFrames: frames, fps, motionBucketId: motion, seed,
    })
    if (!res.success) return { success: false, error: res.error || 'Local video generation failed.' }

    const blob = base64ToBlob(res.bytes, res.mime || 'image/webp')
    let mediaId = null
    try { mediaId = await saveMedia({ blob, mime: res.mime || 'image/webp', filename: res.filename || 'local_video.webp' }) }
    catch (e) { console.warn('Could not store the generated video:', e) }

    return {
      success: true,
      tool: 'local_video_generate',
      checkpoint: resolvedCheckpoint,
      seed: res.seed,
      fps: res.fps,
      frames: res.frames,
      media_id: mediaId,
      video_url: URL.createObjectURL(blob),
      bytes: blob.size,
      mime: res.mime || 'image/webp',
      note: `Generated locally with ComfyUI (${resolvedCheckpoint}), animated WEBP at ${res.fps}fps. No data left this machine.`,
    }
  },
}

function chooseVideoModel(available, requested, pattern, label) {
  if (requested) {
    if (!available.includes(requested)) throw new Error(`${label} "${requested}" is not reported by ComfyUI.`)
    return requested
  }
  const found = available.find(name => pattern.test(name))
  if (!found) throw new Error(`No compatible ${label} is installed in ComfyUI. Check comfy_status for available model files.`)
  return found
}

const GIB = 1024 ** 3

/**
 * Size each temporal render for the machine that will run it. ComfyUI manages
 * diffusion-weight offload itself; keeping text encoders on CPU and reducing
 * latent area/frame count lowers the peak working set without changing the
 * complete storyboard or final edit resolution.
 */
function resolveVideoMemoryPlan({ runtime, mode = 'auto', width, height, frames, fps, steps, isWan = false } = {}) {
  const vram = Number(runtime?.vramTotal)
  const freeRam = Number(runtime?.ramFree)
  const requestedMode = ['auto', 'balanced', 'low-vram', 'quality'].includes(mode) ? mode : 'auto'
  const profile = requestedMode === 'auto'
    ? (Number.isFinite(vram) && vram > 0 && vram <= 6 * GIB ? 'low-vram'
      : Number.isFinite(vram) && vram <= 10 * GIB ? 'balanced' : 'quality')
    : requestedMode

  if (profile === 'quality') {
    return {
      profile,
      width: width || (isWan ? 832 : 848),
      height: height || 480,
      frames,
      fps,
      steps,
      textEncoderDevice: 'default',
      cpuOffload: false,
      note: 'Quality profile uses the requested clip dimensions and frame count.',
    }
  }

  const limits = profile === 'low-vram'
    ? { width: 384, height: 256, frames: 17, fps: 8, steps: 12 }
    : { width: 512, height: 288, frames: 33, fps: 12, steps: 16 }
  const sourceWidth = Math.max(256, Number(width) || (isWan ? 832 : 848))
  const sourceHeight = Math.max(256, Number(height) || 480)
  const scale = Math.min(1, limits.width / sourceWidth, limits.height / sourceHeight)
  const safeWidth = Math.max(256, Math.floor(sourceWidth * scale / 16) * 16)
  const safeHeight = Math.max(256, Math.floor(sourceHeight * scale / 16) * 16)
  const requestedFrames = Math.max(isWan ? 5 : 9, Number(frames) || limits.frames)
  const frameLimit = Math.min(requestedFrames, limits.frames)
  const normalizedFrames = isWan
    ? Math.max(5, Math.round((frameLimit - 1) / 4) * 4 + 1)
    : Math.max(9, frameLimit)
  const requestedFps = Math.max(1, Number(fps) || limits.fps)
  const requestedSteps = Math.max(1, Number(steps) || limits.steps)
  const lowRam = Number.isFinite(freeRam) && freeRam > 0 && freeRam < 8 * GIB
  return {
    profile,
    width: safeWidth,
    height: safeHeight,
    frames: normalizedFrames,
    fps: Math.min(requestedFps, limits.fps),
    steps: Math.min(requestedSteps, limits.steps),
    textEncoderDevice: 'cpu',
    cpuOffload: true,
    note: lowRam
      ? `${profile} profile; text encoder on CPU. Free system RAM is under 8 GB, so ComfyUI may still run out of memory loading this model.`
      : `${profile} profile; text encoder on CPU, ${safeWidth}×${safeHeight}, ${normalizedFrames} frames, ${Math.min(requestedSteps, limits.steps)} steps.`,
  }
}

export const localTextVideoGenTool = {
  schema: {
    description:
      'Generate a native temporal video clip locally inside Yogatik from installed temporal weights (built-in PyTorch/Diffusers AnimateDiff, Wan, or SVD, or optional ComfyUI Wan/Hunyuan workflows), not a batch of still images. Use local_runtime_setup action=status to inspect Yogatik Local Diffusion models and comfy_status to inspect external ComfyUI. Save its media_id and compose it with video_render.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Shot prompt describing character, action, setting, camera and lighting.' },
        diffusion_model: { type: 'string', description: 'Optional exact installed temporal model name or Hugging Face repo. The built-in engine supports AnimateDiff and Wan for text-to-video; SVD is image-to-video. ComfyUI supports its installed Wan/Hunyuan workflows.' },
        clip_l: { type: 'string', description: 'Optional first Hunyuan text encoder filename.' },
        text_encoder: { type: 'string', description: 'Optional second Hunyuan text encoder filename.' },
        vae: { type: 'string', description: 'Optional Hunyuan video VAE filename.' },
        wan_text_encoder: { type: 'string', description: 'Optional Wan UMT5 text encoder filename.' },
        negative_prompt: { type: 'string', description: 'Optional negative prompt for video generation.' },
        reference_image_url: { type: 'string', description: 'Optional starting image. The built-in engine uses it with SVD image-to-video; compatible ComfyUI installs can use Hunyuan Video 1.5 image-to-video.' },
        width: { type: 'number', description: 'Frame width (default 848).' },
        height: { type: 'number', description: 'Frame height (default 480).' },
        frames: { type: 'number', description: 'Generated frames (default 81 for Wan 2.1, 121 for Hunyuan 1.5, or 73 for earlier Hunyuan; Wan lengths are normalized to 4n+1).' },
        fps: { type: 'number', description: 'Output frame rate (built-in AnimateDiff defaults to 8 fps; ComfyUI Wan defaults to 16 fps and Hunyuan to 24 fps).' },
        steps: { type: 'number', description: 'Sampling steps (default 20).' },
        memory_mode: { type: 'string', enum: ['auto', 'balanced', 'low-vram', 'quality'], description: 'auto adapts to detected GPU VRAM; balanced and low-vram use CPU text-encoder loading with smaller latent clips; quality keeps requested/default settings.' },
        provider: { type: 'string', enum: ['auto', 'builtin', 'comfy'], description: 'Video engine. auto prefers a compatible Yogatik Local Diffusion temporal model, then ComfyUI.' },
        weight_dtype: { type: 'string', enum: ['default', 'fp8_e4m3fn', 'fp8_e4m3fn_fast', 'fp8_e5m2'], description: 'Optional ComfyUI diffusion-model load dtype. Use only when compatible with the selected model and GPU.' },
        seed: { type: 'number', description: 'Optional reproducible seed.' },
      },
      required: ['prompt'],
    },
  },
  async execute({ prompt, diffusion_model, clip_l, text_encoder, wan_text_encoder, vae, negative_prompt, reference_image_url, width, height, frames, fps, steps, memory_mode = 'auto', provider = 'auto', weight_dtype, seed, retain = true } = {}, runtime = {}) {
    if (typeof prompt !== 'string' || !prompt.trim()) return { success: false, error: 'prompt is required' }

    const canProbeBuiltin = provider !== 'comfy' && isDesktopWithLocalDiffusion()
    const builtinStatus = canProbeBuiltin
      ? (runtime?.builtinStatus?.running ? runtime.builtinStatus : await getBuiltinStatus(provider))
      : null
    const builtinReady = !!(builtinStatus && (builtinStatus.runtimeReady || builtinStatus.running))
    const hasComfy = provider !== 'builtin' && isDesktopWithComfy()
    const builtinDetails = builtinStatus?.videoModelDetails || []
    const builtinTextModels = (builtinDetails.length
      ? builtinDetails.filter(model => model.source === 'local_hf').map(model => model.name)
      : (builtinStatus?.videoModels || []))
      .filter(name => /wan|animatediff|motion.adapter/i.test(name) && !/svd|stable.video/i.test(name))
    const requestedModel = String(diffusion_model || '')
    const requestedLooksBuiltin = /wan|animatediff|motion.adapter/i.test(requestedModel) && !/\.safetensors|\.gguf/i.test(requestedModel)
    const requestedFamilyPattern = /wan/i.test(requestedModel) ? /wan/i : /animatediff|motion.adapter/i.test(requestedModel) ? /animatediff|motion.adapter/i : null
    const installedRequestedModel = builtinTextModels.find(name =>
      name === requestedModel || name.split(/[\\/]/).at(-1) === requestedModel.split(/[\\/]/).at(-1),
    ) || (requestedFamilyPattern && builtinTextModels.find(name => requestedFamilyPattern.test(name)))
    const selectedBuiltinModel = installedRequestedModel
      || (requestedLooksBuiltin && !builtinTextModels.length ? requestedModel : '')
      || builtinTextModels.find(name => /animatediff|motion.adapter/i.test(name))
      || builtinTextModels.find(name => /wan/i.test(name))
    const useBuiltin = builtinReady && !reference_image_url && provider !== 'comfy'
      && (provider === 'builtin' || !!selectedBuiltinModel)
    if (provider === 'builtin' && !builtinReady) {
      return { success: false, error: 'Yogatik Local Diffusion is not ready. Install or start it in Settings → Providers & Keys.' }
    }
    if (useBuiltin) {
      if (!selectedBuiltinModel) {
        return { success: false, error: 'No local AnimateDiff or Wan model is installed in Yogatik Local Diffusion. Install a temporal video model first.' }
      }
      const modelIsAnimateDiff = /animatediff|motion.adapter/i.test(selectedBuiltinModel)
      const installedImageModels = [...(builtinStatus?.checkpoints || []), ...(builtinStatus?.diffusersModels || [])]
      let baseModel
      const compatibleBaseModels = installedImageModels.filter(name => !/sdxl|juggernautxl|realvisxl|dreamshaperxl/i.test(name))
      if (compatibleBaseModels.length) {
        const sd15Base = compatibleBaseModels.find(name => /dreamshaper.?8|sd.?1.?5|v1-5|stable.diffusion.1.5/i.test(name))
        try { baseModel = sd15Base || await pickCheckpoint(undefined, compatibleBaseModels, 'image') }
        catch { baseModel = undefined }
      }
      if (modelIsAnimateDiff && !baseModel) {
        return { success: false, error: 'AnimateDiff is installed, but no Stable Diffusion base checkpoint is installed. Install an SD 1.5 image checkpoint (for example DreamShaper 8) before rendering video.' }
      }

      // AnimateDiff v1.5 is a short-window model. Keep its low-VRAM window at
      // 16 frames / 8 fps so the renderer stitches real two-second clips
      // instead of stretching 16 frames across a long request (which looked
      // like stop-motion and made continuation prompts drift).
      const detectedVram = Number(builtinStatus?.vramTotal || 0)
      const lowVram = memory_mode !== 'quality' && (!detectedVram || detectedVram <= 6 * GIB)
      const builtinWidth = width || (modelIsAnimateDiff ? 512 : 832)
      const builtinHeight = height || (modelIsAnimateDiff ? 512 : 480)
      const builtinFrames = lowVram && modelIsAnimateDiff ? 16 : (frames || (modelIsAnimateDiff ? 16 : 73))
      const builtinFps = lowVram && modelIsAnimateDiff ? 8 : (fps || (modelIsAnimateDiff ? 8 : 16))
      const builtinSteps = lowVram && modelIsAnimateDiff ? Math.min(Number(steps) || 12, 12) : (steps || 20)
      const res = await generateBuiltInDiffusionVideo({
        mode: 'text2vid',
        prompt,
        negative_prompt: negative_prompt || 'blurry, low detail, low contrast, muddy colors, flicker, deformed anatomy, malformed hands, duplicate subjects, text, watermark, logo',
        video_model: selectedBuiltinModel,
        checkpoint: baseModel,
        width: builtinWidth,
        height: builtinHeight,
        frames: builtinFrames,
        fps: builtinFps,
        steps: builtinSteps,
        memory_mode,
        seed,
      })
      if (res?.success && res.bytes) {
        const mime = res.mime || 'video/mp4'
        const blob = base64ToBlob(res.bytes, mime)
        let mediaId = null
        if (retain) {
          try { mediaId = await saveMedia({ blob, mime, filename: res.filename || 'yogatik_animatediff.mp4', meta: { retained: true, kind: 'generated-animation-shot', seed: res.seed } }) }
          catch (error) { console.warn('Could not store the generated built-in motion clip:', error) }
        }
        const duration = Number((res.frames / res.fps).toFixed(2))
        return {
          success: true,
          tool: 'local_text_to_video',
          checkpoint: selectedBuiltinModel,
          seed: res.seed,
          fps: res.fps,
          frames: res.frames,
          duration_sec: duration,
          media_id: mediaId,
          video_url: URL.createObjectURL(blob),
          mime,
          filename: res.filename || 'yogatik_animatediff.mp4',
          resolution: `${res.width}x${res.height}`,
          bytes: blob.size,
          reference_conditioned: false,
          model_family: modelIsAnimateDiff ? 'AnimateDiff v1.5' : 'Wan',
          provider: 'builtin',
          memory_mode: res.memory_mode || memory_mode,
          memory_plan: res.memory_plan || null,
          note: `Generated a ${duration}s ${modelIsAnimateDiff ? 'AnimateDiff v1.5' : 'Wan'} MP4 clip locally${baseModel ? ` with ${baseModel}` : ''}.`,
        }
      }
      if (provider === 'builtin' || !hasComfy) return { success: false, error: res?.error || 'Yogatik Local Diffusion video generation failed.' }
    }

    if (!hasComfy) {
      if (builtinReady && reference_image_url && provider === 'builtin') {
        return { success: false, error: 'The built-in AnimateDiff text-to-video pipeline does not accept a reference frame. Use the built-in SVD image-to-video tool or select a compatible ComfyUI image-to-video model.' }
      }
      if (provider === 'builtin' && !selectedBuiltinModel) {
        return { success: false, error: 'No local AnimateDiff or Wan model is installed in Yogatik Local Diffusion. Install a temporal video model first.' }
      }
      if (builtinReady && !selectedBuiltinModel && !reference_image_url) {
        return { success: false, error: 'Yogatik Local Diffusion is running, but no AnimateDiff or Wan model is installed. Download an AnimateDiff motion adapter before requesting local temporal video.' }
      }
      return DESKTOP_ONLY
    }

    const status = runtime?.comfyStatus || await comfyStatus()
    if (!status.running) return { success: false, error: 'ComfyUI is not running. Start it from the Render tab before generating.' }
    const models = status.videoModels
    if ((!models?.hasHunyuanLatent && !models?.hasHunyuan15Latent) || !models?.hasVideoSave || !models?.hasCreateVideo) {
      return { success: false, error: 'ComfyUI missing video save nodes. Update ComfyUI core.' }
    }
    let selected
    let referenceConditioned = false
    try {
      const diffusionModels = models.diffusionModels || []
      const wanModels = diffusionModels.filter(name => /wan.*t2v|t2v.*wan/i.test(name))
      const requestedWan = /wan.*t2v|t2v.*wan/i.test(diffusion_model || '') || /wan.*\.gguf$/i.test(diffusion_model || '')
      if (requestedWan && !wanModels.length) {
        const ggufRequested = /\.gguf$/i.test(diffusion_model || '')
        return { success: false, error: ggufRequested
          ? 'ComfyUI does not currently expose a Wan GGUF loader/model. Install ComfyUI-GGUF, put the Wan .gguf file in the shared models/unet folder, restart ComfyUI, then refresh comfy_status.'
          : 'No Wan text-to-video diffusion model is visible to ComfyUI. Put the model in the shared models/diffusion_models folder and refresh comfy_status.' }
      }
      const hasReferencePipeline = reference_image_url && models.hasHunyuan15ImageToVideo && models.hasClipVisionEncode && models.clipVisionModels?.length
      const h15ImageModel = hasReferencePipeline && diffusionModels.some(name => /hunyuan.*(?:1[._]?5|15).*i2v/i.test(name))
      const h15TextModel = models.hasHunyuan15Latent && diffusionModels.some(name => /hunyuan.*(?:1[._]?5|15).*t2v/i.test(name))
      if (requestedWan || (!h15ImageModel && !h15TextModel && wanModels.length)) {
        selected = {
          diffusionModel: chooseVideoModel(diffusionModels, diffusion_model, /wan.*t2v|t2v.*wan/i, 'Wan text-to-video model'),
          wanTextEncoder: chooseVideoModel(models.clipModels || [], wan_text_encoder, /umt5.*(?:fp8|scaled)/i, 'Wan UMT5 text encoder'),
          vae: chooseVideoModel(models.vaes || [], vae, /wan.*vae/i, 'Wan video VAE'),
          modelFamily: 'Wan 2.1',
        }
      } else if (h15ImageModel) {
        selected = {
          diffusionModel: chooseVideoModel(diffusionModels, diffusion_model, /hunyuan.*(?:1[._]?5|15).*i2v/i, 'Hunyuan Video 1.5 image-to-video model'),
          clipL: chooseVideoModel(models.textEncoders1 || [], clip_l, /qwen.*2\.5.*vl.*7b.*fp8/i, 'Hunyuan Video 1.5 first text encoder'),
          textEncoder: chooseVideoModel(models.textEncoders2 || [], text_encoder, /byt5.*glyphxl/i, 'Hunyuan Video 1.5 second text encoder'),
          vae: chooseVideoModel(models.vaes || [], vae, /hunyuanvideo15.*vae/i, 'Hunyuan Video 1.5 VAE'),
          clipVisionModel: chooseVideoModel(models.clipVisionModels || [], undefined, /sigclip.*vision.*384/i, 'Hunyuan Video 1.5 vision encoder'),
        }
        referenceConditioned = true
      } else if (h15TextModel) {
        selected = {
          diffusionModel: chooseVideoModel(diffusionModels, diffusion_model, /hunyuan.*(?:1[._]?5|15).*t2v/i, 'Hunyuan Video 1.5 text-to-video model'),
          clipL: chooseVideoModel(models.textEncoders1 || [], clip_l, /qwen.*2\.5.*vl.*7b.*fp8/i, 'Hunyuan Video 1.5 first text encoder'),
          textEncoder: chooseVideoModel(models.textEncoders2 || [], text_encoder, /byt5.*glyphxl/i, 'Hunyuan Video 1.5 second text encoder'),
          vae: chooseVideoModel(models.vaes || [], vae, /hunyuanvideo15.*vae/i, 'Hunyuan Video 1.5 VAE'),
        }
      } else {
        selected = {
          diffusionModel: chooseVideoModel(diffusionModels, diffusion_model, /hunyuan.*t2v|t2v.*hunyuan/i, 'Hunyuan text-to-video model'),
          clipL: chooseVideoModel(models.textEncoders1 || [], clip_l, /^clip_l\.safetensors$/i, 'Hunyuan CLIP-L encoder'),
          textEncoder: chooseVideoModel(models.textEncoders2 || [], text_encoder, /llava_llama3.*fp8|llava.*llama3/i, 'Hunyuan second text encoder'),
          vae: chooseVideoModel(models.vaes || [], vae, /hunyuan.*video.*vae/i, 'Hunyuan video VAE'),
        }
      }
    } catch (error) {
      return { success: false, error: error.message }
    }
    if (reference_image_url && selected.modelFamily) {
      return { success: false, error: 'Wan 2.1 text-to-video does not use a reference image in Yogatik’s built-in workflow. Select an installed Hunyuan Video 1.5 I2V model for reference-conditioned video.' }
    }
    const isWan = !!selected.modelFamily
    const isHunyuan15 = /hunyuan.*(?:1[._]?5|15)/i.test(selected.diffusionModel)
    const memoryPlan = resolveVideoMemoryPlan({
      runtime: status.runtime,
      mode: memory_mode,
      width: width || (isWan ? 832 : isHunyuan15 ? 1280 : 848),
      height: height || (isWan ? 480 : isHunyuan15 ? 720 : 480),
      frames: frames || (isWan ? 81 : isHunyuan15 ? 121 : 73),
      fps: fps || (isWan ? 16 : 24),
      steps: steps || 20,
      isWan,
    })
    let imageBytes, imageMime
    if (referenceConditioned) {
      try {
        const response = reference_image_url.startsWith('blob:') || reference_image_url.startsWith('data:')
          ? await fetch(reference_image_url)
          : await fetchImage(reference_image_url).catch(() => proxyFetch(reference_image_url))
        if (!response.ok) throw new Error(`Could not read reference image (${response.status}).`)
        const image = await response.blob()
        imageBytes = await blobToBase64(image)
        imageMime = image.type || 'image/png'
      } catch (error) {
        return { success: false, error: `Could not prepare the Hunyuan reference image: ${error.message}` }
      }
    }
    const res = await generateComfyTextVideo({
      ...selected, prompt, imageBytes, imageMime,
      videoFrames: memoryPlan.frames || (selected.modelFamily ? 81 : isHunyuan15 ? 121 : 73),
      width: memoryPlan.width || (selected.modelFamily ? 832 : isHunyuan15 ? 1280 : 848),
      height: memoryPlan.height || (selected.modelFamily ? 480 : isHunyuan15 ? 720 : 480),
      fps: memoryPlan.fps || (selected.modelFamily ? 16 : undefined),
      steps: memoryPlan.steps || steps,
      weightDtype: weight_dtype,
      textEncoderDevice: memoryPlan.textEncoderDevice,
      seed, negativePrompt: negative_prompt,
    })
    if (!res.success) return { success: false, error: res.error || 'Local text-to-video generation failed.' }
    const mime = res.mime || 'video/mp4'
    const blob = base64ToBlob(res.bytes, mime)
    let mediaId = null
    if (retain) {
      try {
        mediaId = await saveMedia({ blob, mime, filename: res.filename || 'yogatik_text_video.mp4', meta: { retained: true, kind: 'generated-animation-shot', seed: res.seed } })
      } catch (error) { console.warn('Could not store the generated motion clip:', error) }
    }
    const duration = Number((res.frames / res.fps).toFixed(2))
    return {
      success: true,
      tool: 'local_text_to_video',
      checkpoint: selected.diffusionModel,
      seed: res.seed,
      fps: res.fps,
      frames: res.frames,
      duration_sec: duration,
      media_id: mediaId,
      video_url: URL.createObjectURL(blob),
      mime,
      filename: res.filename || 'yogatik_text_video.mp4',
      resolution: `${res.width}x${res.height}`,
      bytes: blob.size,
      reference_conditioned: !!res.reference_conditioned,
      model_family: selected.modelFamily || (isHunyuan15 ? 'Hunyuan Video 1.5' : 'Hunyuan Video'),
      memory_mode: memoryPlan.profile,
      memory_plan: { requested_mode: memory_mode, profile: memoryPlan.profile, text_encoder_device: memoryPlan.textEncoderDevice, width: res.width, height: res.height, frames: res.frames, fps: res.fps, steps: memoryPlan.steps },
      note: `Generated a ${duration}s ${selected.modelFamily || 'HunyuanVideo'} MP4 clip locally${res.reference_conditioned ? ' from a reference image' : ''} using the ${memoryPlan.profile} memory profile. ${memoryPlan.note} Pass its video_url or media_id to video_render.`,
    }
  },
}

/**
 * comfy_workflow — Execute an arbitrary ComfyUI workflow JSON.
 * This exposes the full power of ComfyUI (ControlNet, LoRA, HiresFix, ADetailer,
 * custom nodes, etc.) by accepting a raw workflow and optional input overrides.
 * The workflow must be ComfyUI API-format prompt JSON (not the normal canvas save format).
 */
export const comfyWorkflowTool = {
  schema: {
    description:
      'Execute a raw ComfyUI workflow JSON for maximum control over local diffusion. ' +
      'Use this for ControlNet, LoRA stacks, HiresFix, ADetailer, inpainting, outpainting, ' +
      'img2img, custom samplers, or any workflow the user has built in ComfyUI. ' +
      'The workflow is API-format JSON matching ComfyUI\'s /prompt format. A normal canvas workflow JSON (nodes/links) must first be exported with Save → Export API Format. ' +
      'Optional `inputs` object can override specific node inputs (e.g. prompt text, seed, image). ' +
      'Image, audio and video outputs are saved locally; audio tracks can be mixed into video_render, and animated WebP outputs can be reused in video_render as motion plates. ' +
      'Desktop app only, requires ComfyUI running.',
    parameters: {
      type: 'object',
      properties: {
        workflow: {
          type: 'object',
          description: 'Full ComfyUI API-format prompt JSON (Save → Export API Format, or API /prompt graph). The normal canvas workflow JSON with nodes/links will be rejected. Required.',
        },
        inputs: {
          type: 'object',
          description: 'Key-value overrides for specific node inputs. Keys are node IDs, values are input objects. Example: { "6": { "text": "a cat" }, "3": { "seed": 12345 } }',
        },
        client_id: { type: 'string', description: 'Optional client ID for tracking (auto-generated if omitted).' },
      },
      required: ['workflow'],
    },
  },
  async execute({ workflow, inputs, client_id } = {}) {
    if (!workflow || typeof workflow !== 'object') return { success: false, error: 'workflow (API-format JSON) is required' }
    if (Array.isArray(workflow.nodes) || Array.isArray(workflow.links)) {
      return { success: false, error: 'This is a ComfyUI canvas workflow. Export it with Save → Export API Format (or open Yogatik Node Studio).' }
    }

    // Apply optional node input overrides before execution
    let finalWorkflow = workflow
    if (inputs && typeof inputs === 'object') {
      finalWorkflow = JSON.parse(JSON.stringify(workflow))
      for (const [nodeId, nodeInputs] of Object.entries(inputs)) {
        if (finalWorkflow[nodeId]?.inputs && nodeInputs && typeof nodeInputs === 'object') {
          Object.assign(finalWorkflow[nodeId].inputs, nodeInputs)
        }
      }
    }

    // Built-in Yogatik Node Executor (runs on local PyTorch/Diffusers or falls back cleanly to online/WebCodecs)
    if (isDesktopWithLocalDiffusion()) {
      const diffStatus = await localDiffusionStatus()
      if (diffStatus.runtimeReady || diffStatus.running) {
        const execRes = await executeNodeWorkflow({ workflow: finalWorkflow, engine: 'local' })
        if (execRes.success) {
          const mediaIds = []
          const displayUrls = []
          const videoAssets = []
          for (const out of execRes.outputs || []) {
            if (out.type === 'video') videoAssets.push({ media_id: out.media_id, video_url: out.url, mime: out.mime, filename: out.filename, bytes: out.bytes })
            else {
              if (out.media_id) mediaIds.push(out.media_id)
              if (out.url) displayUrls.push(out.url)
            }
          }
          return {
            success: true,
            tool: 'comfy_workflow',
            engine: execRes.engine,
            media_ids: mediaIds,
            display_urls: displayUrls,
            video_assets: videoAssets,
            audio_assets: [],
            outputs: execRes.outputs,
            prompt_id: execRes.prompt_id,
            note: `Executed node workflow inside Yogatik built-in Diffusers engine (${execRes.outputs?.length || 0} outputs).`,
          }
        }
      }
    }

    if (!isDesktopWithComfy()) return DESKTOP_ONLY
    const status = await comfyStatus()
    if (!status.running) {
      return {
        success: false,
        error: 'Local PyTorch/Diffusers runtime is not ready (and external ComfyUI is not running). Open Settings → Providers & Keys → Yogatik Local Diffusion Engine.',
      }
    }

    // Import the low-level ComfyUI executor
    const { executeComfyWorkflow } = await import('../comfy')

    try {
      const res = await executeComfyWorkflow({ workflow, inputs, client_id })
      if (!res.success) return { success: false, error: res.error || 'Workflow execution failed.' }

      // Persist image and video outputs without returning their potentially
      // huge base64 payloads through the model context.
      const mediaIds = []
      const displayUrls = []
      const videoAssets = []
      const audioAssets = []
      const outputMetadata = []
      for (const output of res.outputs || []) {
        const filename = output.filename || `comfy_${Date.now()}`
        const ext = filename.split('.').pop()?.toLowerCase()
        const inferredMime = ({ wav: 'audio/wav', mp3: 'audio/mpeg', ogg: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac', aiff: 'audio/aiff', aif: 'audio/aiff' })[ext]
        const reportedMime = output.mime || 'application/octet-stream'
        const mime = reportedMime === 'application/octet-stream' && inferredMime ? inferredMime : reportedMime
        const isVideo = output.type === 'video' || output.type === 'gif' || mime.startsWith('video/') || /\.(?:webp|gif|mp4|webm)$/i.test(filename)
        const isAudio = !isVideo && (output.type === 'audio' || mime.startsWith('audio/') || /\.(?:wav|mp3|ogg|m4a|flac|aiff?)$/i.test(filename))
        outputMetadata.push({ type: isVideo ? 'video' : isAudio ? 'audio' : 'image', mime, filename })
        if (output.data && isAudio) {
          const blob = base64ToBlob(output.data, mime)
          let mediaId = null
          try { mediaId = await saveMedia({ blob, mime, filename }) } catch {}
          audioAssets.push({ media_id: mediaId, audio_url: URL.createObjectURL(blob), mime, filename, bytes: blob.size })
        } else if (output.data && isVideo) {
          const blob = base64ToBlob(output.data, mime)
          let mediaId = null
          try { mediaId = await saveMedia({ blob, mime, filename }) } catch {}
          videoAssets.push({
            media_id: mediaId,
            video_url: URL.createObjectURL(blob),
            mime,
            filename,
            bytes: blob.size,
            motion_clip_supported: mime === 'image/webp',
          })
        } else if (output.data && mime.startsWith('image/')) {
          const blob = base64ToBlob(output.data, mime)
          let mediaId = null
          try { mediaId = await saveMedia({ blob, mime, filename }) } catch {}
          mediaIds.push(mediaId)
          displayUrls.push(URL.createObjectURL(blob))
        }
      }

      return {
        success: true,
        tool: 'comfy_workflow',
        media_ids: mediaIds,
        display_urls: displayUrls,
        video_assets: videoAssets,
        audio_assets: audioAssets,
        outputs: outputMetadata,
        prompt_id: res.prompt_id,
        note: `Executed ComfyUI workflow (${res.outputs?.length || 0} outputs, ${videoAssets.length} video clips, ${audioAssets.length} audio tracks). Pass an audio asset's media_id as video_render.audio_media_id, or provide an audio-generating ComfyUI API workflow in video_render.audio_workflow.`,
      }
    } catch (e) {
      return { success: false, error: `ComfyUI workflow error: ${e?.message || e}` }
    }
  },
}

/**
 * Batch text-to-video generation via ComfyUI with concurrency control.
 * Generates multiple clips in parallel using a semaphore to respect ComfyUI's queue.
 */
export const localTextVideoBatchTool = {
  schema: {
    description:
      'Generate multiple text-to-video clips in parallel via ComfyUI. ' +
      'Use for storyboards, shot lists, or any multi-clip generation. ' +
      'All clips share base options (model, resolution, fps) but can override per-item. ' +
      'Returns array of results with media_ids ready for video_render.',
    parameters: {
      type: 'object',
      properties: {
        prompts: {
          type: 'array',
          description: 'Array of shot prompts (one per clip).',
          items: { type: 'string', minLength: 1 },
          minItems: 1,
          maxItems: 50,
        },
        concurrency: {
          type: 'number',
          description: 'Max parallel ComfyUI requests (default 2, max 4).',
          minimum: 1,
          maximum: 4,
          default: 2,
        },
        shared_options: {
          type: 'object',
          description: 'Base settings applied to all clips.',
          properties: {
            diffusion_model: { type: 'string' },
            wan_text_encoder: { type: 'string' },
            vae: { type: 'string' },
            negative_prompt: { type: 'string' },
            width: { type: 'number', default: 848 },
            height: { type: 'number', default: 480 },
            frames: { type: 'number', default: 81 },
            fps: { type: 'number', default: 16 },
            steps: { type: 'number', default: 20 },
            memory_mode: { type: 'string', enum: ['auto', 'balanced', 'low-vram', 'quality'], default: 'auto' },
            weight_dtype: { type: 'string', enum: ['default', 'fp8_e4m3fn', 'fp8_e4m3fn_fast', 'fp8_e5m2'] },
            seed: { type: 'number' },
          },
        },
        per_item_overrides: {
          type: 'array',
          description: 'Optional per-prompt overrides (matched by index).',
          items: {
            type: 'object',
            properties: {
              diffusion_model: { type: 'string' },
              negative_prompt: { type: 'string' },
              width: { type: 'number' },
              height: { type: 'number' },
              frames: { type: 'number' },
              fps: { type: 'number' },
              steps: { type: 'number' },
              seed: { type: 'number' },
              reference_image_url: { type: 'string' },
            },
          },
        },
        retain: { type: 'boolean', default: true },
      },
      required: ['prompts'],
    },
  },
  async execute({ prompts, concurrency = 2, shared_options = {}, per_item_overrides = [], retain = true } = {}) {
    const { ComfyUIBatchClient } = await import('../comfyBatchClient')
    const { getMedia } = await import('../db')
    const { comfyStatus } = await import('../comfy')

    const status = await comfyStatus()
    if (!status.running) {
      return { success: false, error: 'ComfyUI is not running. Start it from the Render tab.' }
    }
    const models = status.videoModels
    if (!models?.hasVideoSave || !models?.hasCreateVideo) {
      return { success: false, error: 'ComfyUI missing video save nodes. Update ComfyUI core.' }
    }

    const client = new ComfyUIBatchClient({ baseUrl: `http://127.0.0.1:${status.port || 8188}`, concurrency })

    const items = prompts.map((prompt, i) => {
      const override = per_item_overrides[i] || {}
      const mergedOptions = { ...shared_options, ...override }
      return { prompt, options: mergedOptions, meta: { index: i, originalPrompt: prompt } }
    })

    const mediaIds = []
    const errors = []

    const { results } = await client.executeBatch(items, {
      onItemProgress: (index, update) => {},
      onOverallProgress: (done, total) => {},
    })

    for (const result of results) {
      if (result.success && result.outputs?.length) {
        for (const output of result.outputs) {
          try {
            const mediaId = await saveMedia({
              filename: output.filename || `yogatik_batch_${Date.now()}_${result.meta.index}`,
              mime: output.type === 'video' ? 'video/mp4' : 'image/webp',
              meta: {
                kind: 'generated-animation-shot',
                seed: result.seed,
                prompt: result.meta.originalPrompt,
                model: result.diffusionModel,
              },
            })
            mediaIds.push(mediaId)
          } catch (e) {
            console.warn('Failed to persist batch result:', e)
          }
        }
      } else {
        errors.push({ index: result.meta.index, error: result.error })
      }
    }

    return {
      success: errors.length < results.length,
      tool: 'local_text_to_video_batch',
      total: results.length,
      succeeded: results.filter(r => r.success).length,
      failed: errors.length,
      media_ids: mediaIds,
      errors: errors.length ? errors : undefined,
      note: `Generated ${results.filter(r => r.success).length}/${results.length} clips via ComfyUI (concurrency: ${concurrency}).`,
    }
  },
}

/**
 * local_slkivideo — Sparse Image Keyframe Interpolation via ComfyUI.
 *
 * Generates a temporal video clip via Sparse Latent Keyframe Interpolation (SLKI)
 * through ComfyUI. Runs full diffusion only at sparse keyframe intervals, then
 * interpolates between them using FFmpeg minterpolate on CPU.
 * Designed for low-VRAM GPUs (e.g., GTX 1650 4 GB) that cannot run per-frame diffusion.
 */
export const localSLKIVideoTool = {
  schema: {
    description:
      'Experimental clip assembly from sparse still-image keyframes generated through ComfyUI, ' +
      'then interpolated or blended with FFmpeg. This is not temporal video diffusion and can ' +
      'cause subject drift, flicker, or morphing. For coherent motion, use video_render with an ' +
      'available temporal video model. Desktop only; requires ComfyUI and FFmpeg.',
    parameters: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'Shot prompt describing character, action, setting, camera and lighting.',
        },
        totalFrames: {
          type: 'number',
          description: 'Total frames to generate (default 81, ~5 seconds at 16 fps).',
          default: 81,
          minimum: 8,
          maximum: 243,
        },
        fps: {
          type: 'number',
          description: 'Output frame rate (default 16).',
          default: 16,
          minimum: 8,
          maximum: 30,
        },
        keyframeInterval: {
          type: 'number',
          description: 'Frames between full diffusion keyframes (default 8). Lower = better motion, higher = faster.',
          default: 8,
          minimum: 2,
          maximum: 32,
        },
        width: { type: 'number', description: 'Frame width (default 576 for low VRAM).', default: 576 },
        height: { type: 'number', description: 'Frame height (default 320 for low VRAM).', default: 320 },
        steps: { type: 'number', description: 'Diffusion steps per keyframe (default 20).', default: 20 },
        diffusion_model: { type: 'string', description: 'ComfyUI checkpoint filename.' },
        negative_prompt: { type: 'string', description: 'Optional negative prompt.' },
        seed: { type: 'number', description: 'Optional reproducible seed.' },
        wan_text_encoder: { type: 'string', description: 'Optional Wan UMT5 text encoder filename.' },
        vae: { type: 'string', description: 'Optional VAE filename.' },
        motionBucketId: { type: 'number', description: 'SVD motion bucket 1-255 (default 127).', default: 127 },
        batchSize: { type: 'number', description: 'Keyframes per batched ComfyUI workflow (default: preset — 8 for balanced). Lower if OOM; 1 = sequential.', default: 8, minimum: 1, maximum: 32 },
        sampler: { type: 'string', description: 'KSampler name for batched keyframes (default dpmpp_2m).', default: 'dpmpp_2m' },
        scheduler: { type: 'string', description: 'Scheduler for batched keyframes (default karras).', default: 'karras' },
        useKeyframeCache: { type: 'boolean', description: 'Reuse previously generated keyframes with identical params (fast re-renders).', default: true },
        retain: { type: 'boolean', default: true, description: 'Save to media store.' },
        interpolationMethod: {
          type: 'string',
          enum: ['auto', 'minterpolate', 'rife', 'crossfade'],
          description: 'Interpolation method: minterpolate (FFmpeg), rife (RIFE-ncnn-vulkan), crossfade (simple blend).',
          default: 'minterpolate',
        },
      },
      required: ['prompt'],
    },
  },
  async execute({
    prompt,
    totalFrames = 81,
    fps = 16,
    keyframeInterval = 8,
    width = 576,
    height = 320,
    steps = 20,
    diffusion_model,
    negative_prompt,
    seed,
    wan_text_encoder,
    vae,
    motionBucketId = 127,
    retain = true,
    interpolationMethod = 'auto',
    batchSize,
    sampler = 'dpmpp_2m',
    scheduler = 'karras',
    useKeyframeCache = true,
  } = {}) {
    const { generateSLKIVideo } = await import('../comfySLKI')
    return generateSLKIVideo({
      prompt,
      totalFrames,
      fps,
      keyframeInterval,
      width,
      height,
      steps,
      diffusion_model,
      negative_prompt,
      seed,
      wan_text_encoder,
      vae,
      motionBucketId,
      retain,
      interpolationMethod,
      batchSize,
      sampler,
      scheduler,
      useKeyframeCache,
    })
  },
}
