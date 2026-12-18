/** Local image generation through Yogatik's built-in PyTorch/Diffusers runtime. */


import { base64MediaBlob as base64ToBlob, bytesToBase64 } from '../video/videoAssets'
import {
  isDesktopWithLocalDiffusion,
  localDiffusionStatus,
  installLocalDiffusionRuntime,
  startLocalDiffusion,
  downloadLocalDiffusionModel,
  generateBuiltInDiffusionImage,
} from '../localDiffusion'
import { fetchImage } from './imageGen'
import { proxyFetch } from './http'
import { saveMedia } from '../db'

const DESKTOP_ONLY = {
  success: false,
  error: 'Local diffusion runs in the Yogatik desktop app. Install or start Yogatik Local Diffusion in Settings → Providers & Keys.',
}

export const localRuntimeSetupTool = {
  schema: {
    description: 'Inspect local image diffusion runtime status or install, start, and download local image models on Desktop.',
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
          description: 'HuggingFace image model repo ID to download when action is "download_model" (for example, "cagliostrolab/animagine-xl-3.1").',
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
      return { success: res?.ok !== false, ...(res || {}) }
    }
    if (action === 'start_runtime') {
      const res = await startLocalDiffusion()
      return { success: res?.ok !== false, ...(res || {}) }
    }
    if (action === 'download_model') {
      if (!model_repo) return { success: false, error: 'Provide model_repo when action is download_model.' }
      if (/wan|animatediff|stable[._ -]?video|\bsvd\b|\bltx\b|hunyuan|motion[._ -]?adapter/i.test(model_repo)) {
        return { success: false, error: 'Local video model downloads are no longer supported. Yogatik Local Diffusion is for image models.' }
      }
      const res = await downloadLocalDiffusionModel(model_repo)
      return { success: res?.ok !== false, ...(res || {}) }
    }
    return { success: false, error: `Unknown action: ${action}` }
  },
}

async function blobToBase64(blob) {
  return bytesToBase64(new Uint8Array(await blob.arrayBuffer()))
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
