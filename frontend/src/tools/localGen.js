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

import { comfyStatus, generateComfyImage, generateComfyVideo, generateComfyTextVideo, isDesktopWithComfy } from '../comfy'
import { fetchImage } from './imageGen'
import { proxyFetch } from './http'
import { saveMedia } from '../db'

const DESKTOP_ONLY = {
  success: false,
  error: 'Local generation runs only in the Yogatik desktop app, with ComfyUI installed and pointed at from Settings → Personalise → Local generation.',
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
    'comfy_status (or the Local generation panel) lists what is currently installed.'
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
      },
      required: ['prompt'],
    },
  },
  async execute({ prompt, negative, width, height, steps, cfg, seed, checkpoint, sampler, scheduler } = {}) {
    if (!isDesktopWithComfy()) return DESKTOP_ONLY
    if (typeof prompt !== 'string' || !prompt.trim()) return { success: false, error: 'prompt is required' }

    const status = await comfyStatus()
    if (!status.running) {
      return {
        success: false,
        error: status.installed
          ? 'ComfyUI is installed but not running. Start it from the Local generation panel, or start ComfyUI yourself.'
          : 'ComfyUI is not set up yet. Open Settings → Personalise → Local generation and point it at your ComfyUI folder.',
      }
    }

    let resolvedCheckpoint
    try {
      resolvedCheckpoint = await pickCheckpoint(checkpoint, status.checkpoints, 'image')
    } catch (e) {
      return { success: false, error: e.message }
    }

    const res = await generateComfyImage({
      prompt, negative, width, height, steps, cfg, seed, sampler, scheduler,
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
          ? 'ComfyUI is installed but not running. Start it from the Local generation panel, or start ComfyUI yourself.'
          : 'ComfyUI is not set up yet. Open Settings → Personalise → Local generation and point it at your ComfyUI folder.',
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

export const localTextVideoGenTool = {
  schema: {
    description:
      'Generate a short native HunyuanVideo MP4 clip with ComfyUI using temporal video latents, not a batch of still images. It supports Hunyuan Video 1.5 text-to-video and reference-conditioned image-to-video, plus the earlier Hunyuan temporal workflow. Reference-image mode requires the Hunyuan 1.5 I2V diffusion model and SigCLIP vision encoder. Check comfy_status first. Returns a short clip; identity consistency and quality depend on model files and hardware. Save its media_id and compose it with video_render.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Shot prompt describing character, action, setting, camera and lighting.' },
        diffusion_model: { type: 'string', description: 'Optional installed Hunyuan text-to-video diffusion model filename.' },
        clip_l: { type: 'string', description: 'Optional first Hunyuan text encoder filename.' },
        text_encoder: { type: 'string', description: 'Optional second Hunyuan text encoder filename.' },
        vae: { type: 'string', description: 'Optional Hunyuan video VAE filename.' },
        reference_image_url: { type: 'string', description: 'Optional starting image. When Hunyuan Video 1.5 image-to-video is installed, conditions the opening frame and improves shot composition/character continuity.' },
        width: { type: 'number', description: 'Frame width (default 848).' },
        height: { type: 'number', description: 'Frame height (default 480).' },
        frames: { type: 'number', description: 'Generated frames (default 121 for Hunyuan 1.5, 73 for the earlier Hunyuan graph).' },
        fps: { type: 'number', description: 'Output frame rate (default 24 fps).' },
        steps: { type: 'number', description: 'Sampling steps (default 20).' },
        seed: { type: 'number', description: 'Optional reproducible seed.' },
      },
      required: ['prompt'],
    },
  },
  async execute({ prompt, diffusion_model, clip_l, text_encoder, vae, reference_image_url, width, height, frames, fps, steps, seed, retain = true } = {}) {
    if (!isDesktopWithComfy()) return DESKTOP_ONLY
    if (typeof prompt !== 'string' || !prompt.trim()) return { success: false, error: 'prompt is required' }
    const status = await comfyStatus()
    if (!status.running) return { success: false, error: status.installed ? 'ComfyUI is installed but not running.' : DESKTOP_ONLY.error }
    const models = status.videoModels
    if ((!models?.hasHunyuanLatent && !models?.hasHunyuan15Latent) || !models?.hasVideoSave || !models?.hasCreateVideo) {
      return { success: false, error: 'This ComfyUI install lacks native Hunyuan video-latent or video-save nodes. Update ComfyUI core, then check comfy_status again.' }
    }
    let selected
    let referenceConditioned = false
    try {
      const diffusionModels = models.diffusionModels || []
      const hasReferencePipeline = reference_image_url && models.hasHunyuan15ImageToVideo && models.hasClipVisionEncode && models.clipVisionModels?.length
      const h15ImageModel = hasReferencePipeline && diffusionModels.some(name => /hunyuan.*(?:1[._]?5|15).*i2v/i.test(name))
      const h15TextModel = models.hasHunyuan15Latent && diffusionModels.some(name => /hunyuan.*(?:1[._]?5|15).*t2v/i.test(name))
      if (h15ImageModel) {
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
    const isHunyuan15 = /hunyuan.*(?:1[._]?5|15)/i.test(selected.diffusionModel)
    const res = await generateComfyTextVideo({
      ...selected, prompt, imageBytes, imageMime,
      width: width || (isHunyuan15 ? 1280 : 848), height: height || (isHunyuan15 ? 720 : 480),
      videoFrames: frames || (isHunyuan15 ? 121 : 73), fps, steps, seed,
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
      note: `Generated a ${duration}s HunyuanVideo MP4 clip locally${res.reference_conditioned ? ' from a reference image' : ''}. Pass its video_url or media_id to video_render.`,
    }
  },
}

/**
 * comfy_workflow — Execute an arbitrary ComfyUI workflow JSON.
 * This exposes the full power of ComfyUI (ControlNet, LoRA, HiresFix, ADetailer,
 * custom nodes, etc.) by accepting a raw workflow and optional input overrides.
 * The workflow must be a valid ComfyUI prompt JSON (as returned by /queue or saved from the UI).
 */
export const comfyWorkflowTool = {
  schema: {
    description:
      'Execute a raw ComfyUI workflow JSON for maximum control over local diffusion. ' +
      'Use this for ControlNet, LoRA stacks, HiresFix, ADetailer, inpainting, outpainting, ' +
      'img2img, custom samplers, or any workflow the user has built in ComfyUI. ' +
      'The workflow is a JSON object matching ComfyUI\'s /prompt format. ' +
      'Optional `inputs` object can override specific node inputs (e.g. prompt text, seed, image). ' +
      'Image and video outputs are saved locally; animated WebP outputs can be used as motion plates in video_render. ' +
      'Desktop app only, requires ComfyUI running.',
    parameters: {
      type: 'object',
      properties: {
        workflow: {
          type: 'object',
          description: 'Full ComfyUI workflow/prompt JSON (as exported from ComfyUI UI or /queue). Required.',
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
    if (!workflow || typeof workflow !== 'object') return { success: false, error: 'workflow (ComfyUI prompt JSON) is required' }

    const status = await comfyStatus()
    if (!status.running) {
      return {
        success: false,
        error: status.installed
          ? 'ComfyUI is installed but not running. Start it from the Local generation panel.'
          : 'ComfyUI is not set up yet. Open Settings → Personalise → Local generation.',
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
      const outputMetadata = []
      for (const output of res.outputs || []) {
        const mime = output.mime || 'application/octet-stream'
        const filename = output.filename || `comfy_${Date.now()}`
        const isVideo = output.type === 'video' || output.type === 'gif' || mime.startsWith('video/') || /\.(?:webp|gif|mp4|webm)$/i.test(filename)
        outputMetadata.push({ type: isVideo ? 'video' : 'image', mime, filename })
        if (output.data && isVideo) {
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
        outputs: outputMetadata,
        prompt_id: res.prompt_id,
        note: `Executed ComfyUI workflow (${res.outputs?.length || 0} outputs, ${videoAssets.length} video clips). Animated WebP assets can be reused as motion_clip_media_id in video_render.`,
      }
    } catch (e) {
      return { success: false, error: `ComfyUI workflow error: ${e?.message || e}` }
    }
  },
}
