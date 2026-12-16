/**
 * Local image and temporal video generation through Yogatik's built-in
 * PyTorch/Diffusers runtime.
 *
 * These are DELIBERATELY separate tools from image_generate/video_render, not
 * a mode flag on them: image_generate is Pollinations (free, no install,
 * works everywhere) and video_render is the WebCodecs slideshow/narration
 * renderer (also free, works everywhere) — both keyless and universal. Local
 * generation trades that away for locally-controlled diffusion models the
 * user has installed themselves (AnimateDiff, Wan, LTX-2, SVD; no cloud call),
 * which only exists in the desktop app. Folding it into the existing tools
 * would make their schemas lie about what always works.
 */

import {
  isDesktopWithLocalDiffusion,
  localDiffusionStatus,
  installLocalDiffusionRuntime,
  startLocalDiffusion,
  downloadLocalDiffusionModel,
  generateBuiltInDiffusionImage,
  generateBuiltInDiffusionVideo,
  cancelLocalDiffusion,
} from '../localDiffusion'
import { fetchImage } from './imageGen'
import { proxyFetch } from './http'
import { saveMedia } from '../db'
import { invalidateDiffusionBackend } from '../video/diffusionWarmPool'

const DESKTOP_ONLY = {
  success: false,
  error: 'Local diffusion runs in the Yogatik desktop app. Install or start Yogatik Local Diffusion in Settings → Providers & Keys.',
}

function base64ToBlob(base64, mime) {
  const bin = atob(base64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

export const localRuntimeSetupTool = {
  schema: {
    description: 'Install or start Yogatik’s built-in local PyTorch/Diffusers runtime (.venv) and download local image/video models (e.g. Wan 2.1, LTX-2, AnimateDiff, Animagine XL) on Desktop.',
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
          description: 'HuggingFace model repo ID to download when action is "download_model" (e.g. "Wan-AI/Wan2.1-T2V-1.3B-Diffusers", "Lightricks/LTX-2", or "cagliostrolab/animagine-xl-3.1").',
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
  if (!isDesktopWithLocalDiffusion()) return null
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
  throw new Error(`No ${kind} model is installed in Yogatik Local Diffusion. Install one in Settings → Providers & Keys.` )
}

export const localImageGenTool = {
  schema: {
    description:
      'Generate an image locally on-device using Yogatik’s built-in PyTorch/Diffusers engine — ' +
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
        checkpoint: { type: 'string', description: 'Checkpoint filename to use. If omitted, Yogatik prefers a recognizable general-purpose quality model.' },
        sampler: { type: 'string', description: 'Sampler name (default: dpmpp_2m).' },
        scheduler: { type: 'string', description: 'Scheduler name (default: karras).' },
        provider: { type: 'string', enum: ['auto', 'builtin'], description: 'Image engine. auto prefers Yogatik Local Diffusion when a local image checkpoint is installed.' },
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

    // Use the bundled engine for scene plates when it is ready.
    const canProbeBuiltin = isDesktopWithLocalDiffusion()
    const builtinStatus = await getBuiltinStatus(provider)
    const builtinReady = !!(builtinStatus && (builtinStatus.runtimeReady || builtinStatus.running))
    const builtinImageModels = [...(builtinStatus?.checkpoints || []), ...(builtinStatus?.diffusersModels || [])]
    const hasBuiltinImageModel = builtinImageModels.length > 0
    if (provider === 'builtin' && !builtinReady) {
      return { success: false, error: 'Yogatik Local Diffusion is not ready. Install or start it in Settings → Providers & Keys.' }
    }
    if (builtinReady && hasBuiltinImageModel) {
      let selectedCheckpoint = checkpoint
      if (!selectedCheckpoint) {
        const animeCheckpoint = anime_preset && builtinImageModels.find(name => /anime|anything|meina|counterfeit|pony|illustrious/i.test(name))
        try { selectedCheckpoint = animeCheckpoint || await pickCheckpoint(undefined, builtinImageModels, 'image') }
        catch (error) { return { success: false, error: error.message } }
      }
      const isDistilledImageModel = /lightning|lcm|turbo|schnell/i.test(selectedCheckpoint || '')
      const res = await generateBuiltInDiffusionImage({
        prompt: finalPrompt,
        negative: finalNegative,
        width: width || 768,
        height: height || 768,
        steps: steps || (isDistilledImageModel ? 6 : 18),
        cfg: cfg ?? (isDistilledImageModel ? 1.5 : 7),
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
      return { success: false, error: res?.error || 'Yogatik Local Diffusion image generation failed.' }
    }

    if (builtinReady && !hasBuiltinImageModel) {
      return { success: false, error: 'Yogatik Local Diffusion is ready, but no image checkpoint is installed. Install a Stable Diffusion image checkpoint to generate scene art.' }
    }
    return DESKTOP_ONLY
  },
}

export const localVideoGenTool = {
  schema: {
    description:
      'Animate a still image into a short video clip with Stable Video Diffusion using Yogatik\'s built-in PyTorch/Diffusers engine — runs entirely on the user\'s own GPU. This ANIMATES AN EXISTING IMAGE, it does not generate one from text — call image_generate or local_image_generate first and pass its image_url or display_url here. Produces MP4. Its video_url and fps can be passed as motion_clip_url and motion_clip_fps to an animation scene in video_render. Desktop app only, and needs an SVD checkpoint (e.g. svd_xt.safetensors) installed.',
    parameters: {
      type: 'object',
      properties: {
        image_url: { type: 'string', description: 'URL of the source image (from a prior image_generate/local_image_generate result, or any reachable image URL).' },
        checkpoint: { type: 'string', description: 'SVD checkpoint filename (default: the first one Yogatik Local Diffusion reports installed).' },
        width: { type: 'number', description: 'Frame width (default 1024; reduced automatically for low-VRAM systems).' },
        height: { type: 'number', description: 'Frame height (default 576; reduced automatically for low-VRAM systems).' },
        frames: { type: 'number', description: 'Frame count, 2-120 (default 25).' },
        fps: { type: 'number', description: 'Playback fps, 1-30 (default 6).' },

        target_fps: { type: 'number', description: 'Output frame rate (default 24).' },
        steps: { type: 'number', description: 'Diffusion steps (default 16; reduced automatically for low-VRAM systems).' },
        memory_mode: { type: 'string', enum: ['auto', 'balanced', 'low-vram', 'quality'], description: 'auto adapts resolution and frame count to GPU VRAM; quality keeps requested dimensions.' },
        use_lcm: { type: 'boolean', description: 'Use LCM acceleration (default true).' },
        rife_interpolate: { type: 'boolean', description: 'Interpolate frames with RIFE when available (default true).' },
        upscale: { type: 'number', description: 'Output upscale factor (default 2).' },
        precision: { type: 'string', description: 'Compute precision (default fp16).' },
        quantization: { type: 'string', description: 'Model quantization (default fp8).' },
        attention: { type: 'string', description: 'Attention backend (default sage_attention).' },
        compile: { type: 'boolean', description: 'Compile the model when supported (default true).' },
        teacache: { type: 'boolean', description: 'Enable TeaCache when available (default true).' },
        causvid: { type: 'boolean', description: 'Enable CausVid when available (default true).' },
        multi_gpu: { type: 'boolean', description: 'Allow multi-GPU execution when available (default true).' },
        gpu_strategy: { type: 'string', description: 'Multi-GPU strategy (default clip_parallel).' },
        hw_encode: { type: 'boolean', description: 'Use hardware video encoding when available (default true).' },
        pin_vram: { type: 'boolean', description: 'Keep model weights pinned in VRAM when supported (default true).' },
        motion: { type: 'number', description: 'Motion bucket id, 1-255 (default 127) — higher moves more.' },
        seed: { type: 'number', description: 'Reproducible seed (optional).' },
        provider: { type: 'string', enum: ['auto', 'builtin'], description: 'Video engine. auto prefers Yogatik Local Diffusion when an SVD model is installed.' },
      },
      required: ['image_url'],
    },
  },
  async execute({
    image_url, checkpoint, width, height, frames, fps, motion, seed, provider = 'auto',
    target_fps = 24, steps, use_lcm, memory_mode = 'auto', dormant_unload = false, rife_interpolate = true, upscale = 2,
    precision = 'fp16', quantization = 'fp8', attention = 'sage_attention', compile = true,
    teacache = true, causvid = true, multi_gpu = true, gpu_strategy = 'clip_parallel',
    hw_encode = true, pin_vram = true,
  } = {}) {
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

    const builtinStatus = await getBuiltinStatus(provider)
    const builtinReady = !!(builtinStatus && (builtinStatus.runtimeReady || builtinStatus.running))
    const builtinVideoDetails = Array.isArray(builtinStatus?.videoModelDetails) ? builtinStatus.videoModelDetails : []
    const builtinVideoInventory = Array.isArray(builtinStatus?.videoModels) ? builtinStatus.videoModels : []
    const builtinSvdModels = (builtinVideoDetails.length
      ? builtinVideoDetails.filter(model => model?.source === 'local_hf' && typeof model.name === 'string').map(model => model.name)
      : builtinVideoInventory.filter(name => typeof name === 'string'))
      .filter(name => /svd|stable.video/i.test(name))
    if (provider === 'builtin' && !builtinReady) {
      return { success: false, error: 'Yogatik Local Diffusion is not ready. Install or start it in Settings → Providers & Keys.' }
    }
    const selectedCheckpoint = checkpoint || builtinSvdModels.find(name => /xt/i.test(name)) || builtinSvdModels[0]
    if (!selectedCheckpoint) {
      return { success: false, error: 'No Stable Video Diffusion model is installed in Yogatik Local Diffusion. Install an SVD checkpoint.' }
    }
    const isDistilled = /lightning|lcm|turbo|ltx|causvid/i.test(selectedCheckpoint || '')
    const requestedSteps = steps || (isDistilled ? 6 : 16)
    const memoryPlan = resolveVideoMemoryPlan({
      runtime: builtinStatus,
      mode: memory_mode,
      width: width || 1024,
      height: height || 576,
      frames: frames || 25,
      fps: fps || 6,
      steps: requestedSteps,
    })
    const res = await generateBuiltInDiffusionVideo({
      mode: 'img2vid',
      image_base64: imageBytes,
      checkpoint: selectedCheckpoint,
      width: memoryPlan.width,
      height: memoryPlan.height,
      frames: memoryPlan.frames,
      fps: memoryPlan.fps,
      target_fps,
      steps: memoryPlan.steps,
      memory_mode: memoryPlan.profile,
      use_lcm: use_lcm ?? isDistilled,
      dormant_unload: Boolean(dormant_unload),
      rife_interpolate,
      upscale,
      precision,
      quantization,
      attention,
      compile,
      teacache,
      causvid,
      multi_gpu,
      gpu_strategy,
      hw_encode,
      pin_vram,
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
      memory_mode: res.memory_mode || memoryPlan.profile,
      memory_plan: res.memory_plan || memoryPlan,
      note: `Generated locally with Yogatik Local Diffusion (${selectedCheckpoint}).`,
    }
  },
}

const GIB = 1024 ** 3

/**
 * Size each temporal render for the machine that will run it. Yogatik's built-in
 * PyTorch/Diffusers manages diffusion-weight offload itself; keeping text
 * encoders on CPU and reducing latent area/frame count lowers the peak working
 * set without changing the complete storyboard or final edit resolution.
 */
function resolveVideoMemoryPlan({ runtime, mode = 'auto', width, height, frames, fps, steps, isWan = false, isLtx = false } = {}) {
  const vram = Number(runtime?.vramTotal || runtime?.vram_total || runtime?.primary_vram_total)
  const freeRam = Number(runtime?.ramFree || runtime?.ram_free)
  const requestedMode = ['auto', 'balanced', 'low-vram', 'quality'].includes(mode) ? mode : 'auto'
  const profile = requestedMode === 'auto'
    ? (Number.isFinite(vram) && vram > 0 && vram <= 6 * GIB ? 'low-vram'
      : Number.isFinite(vram) && vram > 0 && vram <= 10 * GIB ? 'balanced' : 'low-vram')
    : requestedMode
  const minFrames = isWan ? 5 : 9
  const requestedFrameCount = Math.max(minFrames, Number(frames) || 33)
  const normalizeFrames = count => isWan
    ? Math.max(5, Math.floor((count - 1) / 4) * 4 + 1)
    : isLtx
      ? Math.max(9, Math.floor((count - 1) / 8) * 8 + 1)
      : Math.max(9, count)

  if (profile === 'quality') {
    return {
      profile,
      width: width || (isWan ? 832 : 848),
      height: height || 480,
      frames: normalizeFrames(requestedFrameCount),
      fps,
      steps,
      textEncoderDevice: 'default',
      cpuOffload: false,
      note: 'Quality profile uses the requested clip dimensions and frame count.',
    }
  }

  const knownVram = Number.isFinite(vram) && vram > 0
  const lowVramTier = !knownVram || vram <= 4 * GIB
    ? 'very-low'
    : vram <= 6 * GIB ? 'low' : 'standard'
  const limits = profile === 'low-vram'
    ? lowVramTier === 'very-low'
      ? { width: 384, height: 384, frames: 9, fps: 8, steps: 8 }
      : lowVramTier === 'low'
        ? { width: 512, height: 320, frames: 13, fps: 8, steps: 12 }
        : { width: 768, height: 432, frames: 17, fps: 8, steps: 16 }
    : { width: 1280, height: 720, frames: 33, fps: 12, steps: 18 }
  const sourceWidth = Math.max(256, Number(width) || (isWan ? 832 : 848))
  const sourceHeight = Math.max(256, Number(height) || 480)
  const scale = Math.min(1, limits.width / sourceWidth, limits.height / sourceHeight)
  const safeWidth = Math.max(256, Math.floor(sourceWidth * scale / 16) * 16)
  const safeHeight = Math.max(256, Math.floor(sourceHeight * scale / 16) * 16)
  const requestedFrames = Math.max(minFrames, Number(frames) || limits.frames)
  const frameLimit = Math.min(requestedFrames, limits.frames)
  const normalizedFrames = normalizeFrames(frameLimit)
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
      ? `${profile} profile; text encoder on CPU. Free system RAM is under 8 GB, so Yogatik Local Diffusion may still run out of memory loading this model.`
      : `${profile} profile; text encoder on CPU, ${safeWidth}×${safeHeight}, ${normalizedFrames} frames, ${Math.min(requestedSteps, limits.steps)} steps.`,
  }
}

export const localTextVideoGenTool = {
  schema: {
    description:
      'Generate a native temporal video clip locally inside Yogatik from installed temporal weights (built-in PyTorch/Diffusers AnimateDiff, Wan, experimental LTX-2, or SVD), not a batch of still images. Use local_runtime_setup action=status to inspect Yogatik Local Diffusion models. Save its media_id and compose it with video_render.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Shot prompt describing character, action, setting, camera and lighting.' },
        diffusion_model: { type: 'string', description: 'Optional exact installed temporal model name or Hugging Face repo. The built-in engine supports AnimateDiff, Wan, and experimental LTX-2 for text-to-video; SVD is image-to-video.' },
        base_model: { type: 'string', description: 'Optional installed Stable Diffusion 1.5 base checkpoint for AnimateDiff. If omitted, Yogatik chooses a compatible installed model.' },
        negative_prompt: { type: 'string', description: 'Optional negative prompt for video generation.' },
        reference_image_url: { type: 'string', description: 'Optional starting image. The built-in engine uses it with SVD image-to-video.' },
        width: { type: 'number', description: 'Frame width (default 848).' },
        height: { type: 'number', description: 'Frame height (default 480).' },
        frames: { type: 'number', description: 'Generated frames (default 81 for Wan 2.1; AnimateDiff normalizes to 16).' },
        fps: { type: 'number', description: 'Output frame rate (AnimateDiff defaults to 8 fps, Wan to 16 fps, and LTX-2 to 24 fps).' },
        steps: { type: 'number', description: 'Sampling steps (default 20).' },
        memory_mode: { type: 'string', enum: ['auto', 'balanced', 'low-vram', 'quality'], description: 'auto adapts to detected GPU VRAM; on unknown or 4 GB-and-under GPUs it limits clips to at most 384 px, 9 frames and 8 steps. balanced and low-vram use CPU text-encoder loading; quality keeps requested/default settings.' },
        provider: { type: 'string', enum: ['auto', 'builtin'], description: 'Video engine. auto prefers a compatible Yogatik Local Diffusion temporal model.' },
        seed: { type: 'number', description: 'Optional reproducible seed.' },
      },
      required: ['prompt'],
    },
  },
  async execute({
    prompt, diffusion_model, base_model, negative_prompt, reference_image_url, cfg,
    width, height, frames, fps, steps, memory_mode = 'auto', provider = 'auto', seed, retain = true,
    use_lcm, moe_plan, dormant_unload = false, rife_interpolate = true, teacache = true, attention = 'sage_attention',
    precision = 'fp16', framepack = true, sparse_videogen = true, tensorrt = true,
  } = {}, runtime = {}) {
    if (typeof prompt !== 'string' || !prompt.trim()) return { success: false, error: 'prompt is required' }

    const builtinStatus = await getBuiltinStatus(provider)
    const builtinReady = !!(builtinStatus && (builtinStatus.runtimeReady || builtinStatus.running))
    const builtinDetails = Array.isArray(builtinStatus?.videoModelDetails) ? builtinStatus.videoModelDetails : []
    const builtinInventory = Array.isArray(builtinStatus?.videoModels) ? builtinStatus.videoModels : []
    const builtinTextModels = (builtinDetails.length
      ? builtinDetails.filter(model => model?.source === 'local_hf' && typeof model.name === 'string').map(model => model.name)
      : builtinInventory.filter(name => typeof name === 'string'))
      .filter(name => /ltx|wan|animatediff|motion.adapter|skyreels|pyramid|lightning/i.test(name) && !/svd|stable.video/i.test(name))
    const requestedModel = String(diffusion_model || '')
    const requestedLooksBuiltin = /ltx|wan|animatediff|motion.adapter|skyreels|pyramid|lightning/i.test(requestedModel) && !/\.safetensors|\.gguf/i.test(requestedModel)
    const requestedFamilyPattern = /ltx/i.test(requestedModel) ? /ltx/i : /wan/i.test(requestedModel) ? /wan/i : /animatediff|motion.adapter/i.test(requestedModel) ? /animatediff|motion.adapter/i : null
    const installedRequestedModel = builtinTextModels.find(name =>
      name === requestedModel || name.split(/[\\/]/).at(-1) === requestedModel.split(/[\\/]/).at(-1),
    ) || (requestedFamilyPattern && builtinTextModels.find(name => requestedFamilyPattern.test(name)))
    const selectedBuiltinModel = installedRequestedModel
      || (requestedLooksBuiltin && !builtinTextModels.length ? requestedModel : '')
      || builtinTextModels.find(name => /animatediff|motion.adapter/i.test(name))
      || builtinTextModels.find(name => /wan/i.test(name))
      || builtinTextModels.find(name => /ltx/i.test(name))
    const useBuiltin = builtinReady && !reference_image_url
      && (provider === 'builtin' || !!selectedBuiltinModel)
    if (provider === 'builtin' && !builtinReady) {
      return { success: false, error: 'Yogatik Local Diffusion is not ready. Install or start it in Settings → Providers & Keys.' }
    }
    if (useBuiltin) {
      if (!selectedBuiltinModel) {
        return { success: false, error: 'No local AnimateDiff, Wan, or LTX model is installed in Yogatik Local Diffusion. Install a temporal video model first.' }
      }
      const modelIsAnimateDiff = /animatediff|motion.adapter/i.test(selectedBuiltinModel)
      const modelIsWan = /wan/i.test(selectedBuiltinModel)
      const modelIsLtx = /ltx/i.test(selectedBuiltinModel)
      const installedImageModels = [...(builtinStatus?.checkpoints || []), ...(builtinStatus?.diffusersModels || [])]
      let baseModel
      const isSd15Base = name => /dreamshaper.?8|(?:sd|stable[-_. ]?diffusion)[-_. ]?1[._-]?5|v1[-_. ]?5/i.test(String(name))
      if (modelIsAnimateDiff) {
        const requestedBase = String(base_model || '').trim()
        baseModel = requestedBase
          ? installedImageModels.find(name => String(name).toLowerCase() === requestedBase.toLowerCase()
            || String(name).toLowerCase().includes(requestedBase.toLowerCase().split('/').pop()))
          : installedImageModels.find(isSd15Base)
        if (requestedBase && !baseModel) {
          return { success: false, error: `AnimateDiff base model "${requestedBase}" is not installed. Download it in Settings → Providers & Keys first.` }
        }
      }
      if (modelIsAnimateDiff && !baseModel) {
        return { success: false, error: 'AnimateDiff requires a compatible Stable Diffusion 1.5 base checkpoint. Install DreamShaper 8 from Settings → Providers & Keys before rendering video.' }
      }

      // AnimateDiff v1.5 is a short-window model. Keep its low-VRAM window at
      // 16 frames / 8 fps so the renderer stitches real two-second clips
      // instead of stretching 16 frames across a long request (which looked
      // like stop-motion and made continuation prompts drift).
      const requestedWidth = width || (modelIsAnimateDiff ? 512 : modelIsLtx ? 768 : modelIsWan ? 832 : 848)
      const requestedHeight = height || (modelIsAnimateDiff ? 512 : modelIsLtx ? 512 : 480)
      const requestedFrames = frames || (modelIsAnimateDiff ? 16 : 73)
      const requestedFps = fps || (modelIsAnimateDiff ? 8 : modelIsWan ? 16 : 24)
      const requestedSteps = steps || (modelIsAnimateDiff ? 16 : modelIsWan ? 25 : modelIsLtx ? 8 : 20)
      const memoryPlan = resolveVideoMemoryPlan({
        runtime: builtinStatus,
        mode: memory_mode,
        width: requestedWidth,
        height: requestedHeight,
        frames: requestedFrames,
        fps: requestedFps,
        steps: requestedSteps,
        isWan: modelIsWan,
        isLtx: modelIsLtx,
      })
      const lowVram = memoryPlan.profile === 'low-vram'
      const detectedVram = Number(builtinStatus?.vramTotal || builtinStatus?.vram_total || builtinStatus?.primary_vram_total)
      const constrainedWan = modelIsWan && lowVram
        && (!Number.isFinite(detectedVram) || detectedVram <= 6 * GIB)
      const builtinWidth = memoryPlan.width
      const builtinHeight = memoryPlan.height
      const builtinFrames = memoryPlan.frames
      const builtinFps = memoryPlan.fps
      const builtinSteps = modelIsAnimateDiff && lowVram
        ? Math.min(requestedSteps, 12)
        : memoryPlan.steps
      const res = await generateBuiltInDiffusionVideo({
        mode: 'text2vid',
        prompt,
        negative_prompt: negative_prompt || 'blurry, low detail, low contrast, muddy colors, flicker, deformed anatomy, malformed hands, duplicate subjects, text, watermark, logo',
        video_model: selectedBuiltinModel,
        checkpoint: baseModel,
        ...(constrainedWan ? { cfg: Math.max(1, Math.min(Number(cfg) || 5, 5)) } : cfg != null ? { cfg } : {}),
        width: builtinWidth,
        height: builtinHeight,
        frames: builtinFrames,
        fps: builtinFps,
        steps: builtinSteps,
        memory_mode: memoryPlan.profile,
        use_lcm: use_lcm ?? /lightning|lcm|turbo|ltx|causvid/i.test(selectedBuiltinModel || ''),
        rife_interpolate,
        teacache,
        attention,
        precision,
        framepack,
        sparse_videogen,
        tensorrt,
        moe_plan: moe_plan && typeof moe_plan === 'object' ? moe_plan : null,
        dormant_unload: Boolean(dormant_unload),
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
          model_family: modelIsAnimateDiff ? 'AnimateDiff v1.5' : modelIsLtx ? 'LTX-2' : 'Wan',
          moe_plan: res.moe_plan || moe_plan || null,
          provider: 'builtin',
          memory_mode: res.memory_mode || memory_mode,
      memory_plan: res.memory_plan || memoryPlan,
          note: `Generated a ${duration}s ${modelIsAnimateDiff ? 'AnimateDiff v1.5' : modelIsLtx ? 'experimental LTX-2' : 'Wan'} MP4 clip locally${baseModel ? ` with ${baseModel}` : ''}.`,
        }
      }
      return { success: false, error: res?.error || 'Yogatik Local Diffusion video generation failed.' }
    }

    if (builtinReady && reference_image_url && provider === 'builtin') {
      return { success: false, error: 'The built-in AnimateDiff text-to-video pipeline does not accept a reference frame. Use local_video_generate (SVD image-to-video) instead.' }
    }
    if (provider === 'builtin' && !selectedBuiltinModel) {
      return { success: false, error: 'No local AnimateDiff, Wan, or LTX model is installed in Yogatik Local Diffusion. Install a temporal video model first.' }
    }
    if (builtinReady && !selectedBuiltinModel && !reference_image_url) {
      return { success: false, error: 'Yogatik Local Diffusion is running, but no AnimateDiff, Wan, or LTX model is installed. Download a supported temporal video model before requesting local temporal video.' }
    }
    return DESKTOP_ONLY
  },
}

/**
 * Generate a storyboard's clips through the built-in temporal engine.
 * Keep the work sequential: concurrent diffusion jobs exceed 4 GB cards and
 * make the whole batch slower or fail from VRAM exhaustion.
 */
export const localTextVideoBatchTool = {
  schema: {
    description: 'Generate multiple local temporal video clips sequentially, reusing the built-in engine to keep GPU memory use predictable.',
    parameters: {
      type: 'object',
      properties: {
        prompts: { type: 'array', items: { type: 'string' }, description: 'One motion prompt per clip.' },
        concurrency: { type: 'number', description: 'Accepted for compatibility; local diffusion runs sequentially to avoid VRAM contention.', default: 1 },
        shared_options: { type: 'object', description: 'Optional shared local_text_to_video settings.' },
        retain: { type: 'boolean', default: true },
      },
      required: ['prompts'],
    },
  },
  async execute({ prompts, shared_options = {}, retain = true } = {}, runtime = {}) {
    if (!Array.isArray(prompts) || !prompts.length) return { success: false, error: 'prompts must contain at least one shot.' }
    const results = []
    const media_ids = []
    const errors = []
    for (let index = 0; index < prompts.length; index += 1) {
      const prompt = String(prompts[index] || '').trim()
      if (!prompt) {
        const error = { index, error: 'Prompt is empty.' }
        errors.push(error)
        results.push({ success: false, ...error })
        continue
      }
      runtime?.onProgress?.({ phase: 'clip', index: index + 1, total: prompts.length, message: `Generating clip ${index + 1} of ${prompts.length}…` })
      const result = await localTextVideoGenTool.execute({
        ...shared_options,
        prompt,
        memory_mode: shared_options.memory_mode || 'low-vram',
        retain,
      }, runtime)
      results.push(result)
      if (result?.success && result.media_id) media_ids.push(result.media_id)
      else errors.push({ index, error: result?.error || 'Clip generation failed.' })
    }
    const succeeded = results.filter(result => result?.success).length
    return {
      success: succeeded > 0,
      tool: 'local_text_to_video_batch',
      total: prompts.length,
      succeeded,
      failed: prompts.length - succeeded,
      media_ids,
      errors: errors.length ? errors : undefined,
      note: `Generated ${succeeded}/${prompts.length} local clips sequentially to keep GPU memory available.`,
    }
  },
}

/** Compatibility route for Animation Studio's former SLKI mode. */
export const localSLKIVideoTool = {
  schema: {
    description: 'Generate a local temporal clip using Yogatik Local Diffusion with AnimateDiff or Wan.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string' },
        totalFrames: { type: 'number', default: 81 },
        fps: { type: 'number', default: 16 },
        width: { type: 'number', default: 576 },
        height: { type: 'number', default: 320 },
        steps: { type: 'number', default: 12 },
        diffusion_model: { type: 'string' },
        negative_prompt: { type: 'string' },
        seed: { type: 'number' },
        retain: { type: 'boolean', default: true },
      },
      required: ['prompt'],
    },
  },
  async execute({ prompt, totalFrames = 81, fps = 16, width, height, steps, diffusion_model, negative_prompt, seed, retain = true } = {}, runtime = {}) {
    const model = String(diffusion_model || '').replace(/^builtin::/i, '')
    return localTextVideoGenTool.execute({
      prompt,
      diffusion_model: model || undefined,
      negative_prompt,
      frames: totalFrames,
      fps,
      width,
      height,
      steps,
      seed,
      memory_mode: 'low-vram',
      provider: 'auto',
      retain,
    }, runtime)
  },
}
