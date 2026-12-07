/**
 * local_image_generate / local_video_generate — on-device diffusion via a
 * user-installed ComfyUI (see electron/comfyDaemon.cjs). Desktop app only.
 *
 * These are DELIBERATELY separate tools from image_generate/video_render, not
 * a mode flag on them: image_generate is Pollinations (free, no install,
 * works everywhere) and video_render is the WebCodecs slideshow/narration
 * renderer (also free, works everywhere) — both keyless and universal. Local
 * generation trades that away for locally-controlled diffusion models the
 * user has installed themselves (SDXL/SD3/SVD checkpoints, no cloud call at
 * all), which only exists on desktop with ComfyUI running. Folding it into
 * the existing tools would make their schemas lie about what always works.
 */

import { comfyStatus, generateComfyImage, generateComfyAnimeImage, generateComfyVideo, generateComfyTextVideo, isDesktopWithComfy } from '../comfy'
import { fetchImage } from './imageGen'
import { proxyFetch } from './http'
import { saveMedia } from '../db'

const DESKTOP_ONLY = {
  success: false,
  error: 'Local generation runs in the Yogatik desktop app. Open Settings → Providers & Keys → ComfyUI video connection to check the local server.',
}

function base64ToBlob(base64, mime) {
  const bin = atob(base64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

export const comfyStatusTool = {
  schema: {
    description: 'Check whether this Yogatik desktop app can access ComfyUI, whether it is running, and which image/video checkpoints are installed. Returns only availability and checkpoint names; never starts generation.',
    parameters: { type: 'object', properties: {} },
  },
  async execute() {
    if (!isDesktopWithComfy()) {
      return { success: true, desktop: false, installed: false, running: false, checkpoints: [], svd_checkpoints: [], text_video_models: null, note: 'ComfyUI status is available only in the Yogatik desktop app.' }
    }
    const status = await comfyStatus()
    return {
      success: true,
      desktop: true,
      installed: !!status.installed,
      running: !!status.running,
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

/** Resolve a checkpoint the caller didn't name to the first one ComfyUI reports. */
async function pickCheckpoint(explicit, list, kind) {
  if (explicit) return explicit
  if (list?.length) return list[0]
  throw new Error(
    `No ${kind} checkpoint is installed in ComfyUI. Place one in ComfyUI's models/checkpoints folder and try again — ` +
    'comfy_status (or Settings → Providers & Keys → ComfyUI video connection) lists what is currently installed.'
  )
}

export const localImageGenTool = {
  schema: {
    description:
      'Generate an image with a locally-installed diffusion model via ComfyUI — runs entirely on the user\'s own GPU, ' +
      'no cloud call, no API key. Desktop app only, and only after the user has pointed Yogatik at a ComfyUI install ' +
      'with at least one checkpoint. Prefer image_generate for anything that should also work on the web build or ' +
      'without local setup; reach for this when the user specifically asks for local/offline/on-device generation ' +
      'or names a checkpoint they have installed.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Detailed image description.' },
        negative: { type: 'string', description: 'What to avoid in the image.' },
        width: { type: 'number', description: 'Default 1024.' },
        height: { type: 'number', description: 'Default 1024.' },
        steps: { type: 'number', description: 'Sampling steps, 1-150 (default 20). Higher is slower and usually sharper.' },
        cfg: { type: 'number', description: 'Classifier-free guidance scale, 0-30 (default 7).' },
        seed: { type: 'number', description: 'Reproducible seed (optional — a random one is used otherwise).' },
        checkpoint: { type: 'string', description: 'Checkpoint filename to use (default: the first one ComfyUI reports installed).' },
        sampler: { type: 'string', description: 'Sampler name (default: euler). See comfy_status for what this install supports.' },
        scheduler: { type: 'string', description: 'Scheduler name (default: normal).' },
        anime_preset: { type: 'string', enum: ['anime_90s', 'anime_modern', 'manga_panel'], description: 'Optional anime illustration preset (uses anime-tuned sampler, steps, and negative prompt).' },
      },
      required: ['prompt'],
    },
  },
  async execute({ prompt, negative, width, height, steps, cfg, seed, checkpoint, sampler, scheduler, anime_preset } = {}) {
    if (!isDesktopWithComfy()) return DESKTOP_ONLY
    if (typeof prompt !== 'string' || !prompt.trim()) return { success: false, error: 'prompt is required' }

    const status = await comfyStatus()
    if (!status.running) {
      return {
        success: false,
        error: status.installed
          ? 'ComfyUI is installed but not running. Start Comfy Desktop or the configured standalone server, then re-check Providers & Keys.'
          : 'ComfyUI is not set up yet. Open Settings → Providers & Keys → ComfyUI video connection. Start Comfy Desktop or configure a standalone ComfyUI install.',
      }
    }

    let resolvedCheckpoint
    try {
      const animePreferred = anime_preset && status.checkpoints?.find(c => /anime|anything|meina|counterfeit|pony|illustrious/i.test(c))
      resolvedCheckpoint = await pickCheckpoint(checkpoint || animePreferred, status.checkpoints, 'image')
    } catch (e) {
      return { success: false, error: e.message }
    }

    const animeDirectives = {
      anime_90s: '90s anime style, cel shaded, retro aesthetic, film grain',
      anime_modern: 'modern anime style, detailed anime illustration, clean lineart, vibrant lighting',
      manga_panel: 'manga panel style, black and white line art, screentone, high contrast ink',
    }
    const finalPrompt = anime_preset && animeDirectives[anime_preset]
      ? `${prompt}, ${animeDirectives[anime_preset]}`
      : prompt

    const genFn = anime_preset ? generateComfyAnimeImage : generateComfyImage
    const res = await genFn({
      prompt: finalPrompt, negative, width, height, steps, cfg, seed, sampler, scheduler,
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
      'Animate a still image into a short video clip with a locally-installed Stable Video Diffusion checkpoint via ' +
      'ComfyUI — runs entirely on the user\'s own GPU. This ANIMATES AN EXISTING IMAGE, it does not generate one from ' +
      'text — call image_generate or local_image_generate first and pass its image_url or display_url here. Produces ' +
      'an animated WEBP, not MP4 (MP4 export needs an extra ComfyUI node the base install does not include). Its video_url and fps can be passed as motion_clip_url and motion_clip_fps to an animation scene in video_render. Desktop ' +
      'app only, and needs an SVD checkpoint (e.g. svd_xt.safetensors) installed.',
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
      },
      required: ['image_url'],
    },
  },
  async execute({ image_url, checkpoint, width, height, frames, fps, motion, seed } = {}) {
    if (!isDesktopWithComfy()) return DESKTOP_ONLY
    if (typeof image_url !== 'string' || !image_url.trim()) return { success: false, error: 'image_url is required — animate an existing image, generate one first.' }

    const status = await comfyStatus()
    if (!status.running) {
      return {
        success: false,
        error: status.installed
          ? 'ComfyUI is installed but not running. Start Comfy Desktop or the configured standalone server, then re-check Providers & Keys.'
          : 'ComfyUI is not set up yet. Open Settings → Providers & Keys → ComfyUI video connection. Start Comfy Desktop or configure a standalone install.',
      }
    }

    let resolvedCheckpoint
    try {
      resolvedCheckpoint = await pickCheckpoint(checkpoint, status.svdCheckpoints, 'SVD (image-to-video)')
    } catch (e) {
      return { success: false, error: e.message }
    }

    let sourceBlob
    try {
      const resp = image_url.startsWith('blob:') ? await fetch(image_url) : await fetchImage(image_url).catch(() => proxyFetch(image_url))
      if (!resp.ok) throw new Error(`Could not fetch source image (${resp.status})`)
      sourceBlob = await resp.blob()
    } catch (e) {
      return { success: false, error: `Could not read the source image: ${e.message}` }
    }

    const imageBytes = await blobToBase64(sourceBlob)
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
      'Generate a native MP4 clip with ComfyUI temporal video latents, not a batch of still images. Supports Wan 2.1 text-to-video (including GGUF through ComfyUI-GGUF), Hunyuan text-to-video, plus Hunyuan Video 1.5 reference-conditioned image-to-video. Wan needs its diffusion model, UMT5 encoder, VAE, and ComfyUI core video nodes installed; Hunyuan reference mode needs SigCLIP. Check comfy_status first. Returns a short clip; speed and quality depend on model files and hardware. Save its media_id and compose it with video_render.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Shot prompt describing character, action, setting, camera and lighting.' },
        diffusion_model: { type: 'string', description: 'Optional installed Hunyuan text-to-video diffusion model filename.' },
        clip_l: { type: 'string', description: 'Optional first Hunyuan text encoder filename.' },
        text_encoder: { type: 'string', description: 'Optional second Hunyuan text encoder filename.' },
        vae: { type: 'string', description: 'Optional Hunyuan video VAE filename.' },
        wan_text_encoder: { type: 'string', description: 'Optional Wan UMT5 text encoder filename.' },
        negative_prompt: { type: 'string', description: 'Optional negative prompt for video generation.' },
        reference_image_url: { type: 'string', description: 'Optional starting image. When Hunyuan Video 1.5 image-to-video is installed, conditions the opening frame and improves shot composition/character continuity.' },
        width: { type: 'number', description: 'Frame width (default 848).' },
        height: { type: 'number', description: 'Frame height (default 480).' },
        frames: { type: 'number', description: 'Generated frames (default 81 for Wan 2.1, 121 for Hunyuan 1.5, or 73 for earlier Hunyuan; Wan lengths are normalized to 4n+1).' },
        fps: { type: 'number', description: 'Output frame rate (default 16 fps for Wan 2.1 and 24 fps for Hunyuan).' },
        steps: { type: 'number', description: 'Sampling steps (default 20).' },
        memory_mode: { type: 'string', enum: ['auto', 'balanced', 'low-vram', 'quality'], description: 'auto adapts to detected GPU VRAM; balanced and low-vram use CPU text-encoder loading with smaller latent clips; quality keeps requested/default settings.' },
        weight_dtype: { type: 'string', enum: ['default', 'fp8_e4m3fn', 'fp8_e4m3fn_fast', 'fp8_e5m2'], description: 'Optional ComfyUI diffusion-model load dtype. Use only when compatible with the selected model and GPU.' },
        seed: { type: 'number', description: 'Optional reproducible seed.' },
      },
      required: ['prompt'],
    },
  },
  async execute({ prompt, diffusion_model, clip_l, text_encoder, wan_text_encoder, vae, negative_prompt, reference_image_url, width, height, frames, fps, steps, memory_mode = 'auto', weight_dtype, seed, retain = true } = {}) {
    if (!isDesktopWithComfy()) return DESKTOP_ONLY
    if (typeof prompt !== 'string' || !prompt.trim()) return { success: false, error: 'prompt is required' }
    const status = await comfyStatus()
    if (!status.running) return { success: false, error: status.installed ? 'ComfyUI is installed but not running. Start Comfy Desktop, then re-check Providers & Keys.' : DESKTOP_ONLY.error }
    const models = status.videoModels
    if ((!models?.hasHunyuanLatent && !models?.hasHunyuan15Latent) || !models?.hasVideoSave || !models?.hasCreateVideo) {
      return { success: false, error: 'This ComfyUI install lacks the core temporal video latent or MP4 save nodes needed by the built-in Wan/Hunyuan workflows. Update ComfyUI core, then check comfy_status again.' }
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
    if (!isDesktopWithComfy()) return DESKTOP_ONLY
    if (!workflow || typeof workflow !== 'object') return { success: false, error: 'workflow (ComfyUI API-format JSON) is required' }
    if (Array.isArray(workflow.nodes) || Array.isArray(workflow.links)) {
      return { success: false, error: 'This is a ComfyUI canvas workflow. Export it with Save → Export API Format before passing it to Yogatik.' }
    }

    const status = await comfyStatus()
    if (!status.running) {
      return {
        success: false,
        error: status.installed
          ? 'ComfyUI is installed but not running. Start Comfy Desktop or the configured standalone server.'
          : 'ComfyUI is not set up yet. Open Settings → Providers & Keys → ComfyUI video connection.',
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
