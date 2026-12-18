/**
 * Creative Media Studio Tool (`studio_media_generate`)
 *
 * Allows agents and users to generate high-fidelity cinematic video and
 * imagery using the Fal model endpoints explicitly mapped by Yogatik.
 */

import {
  STUDIO_MODELS,
  getStudioModel,
  toPlatformPayload,
  getStoredStudioApiKey,
  saveStoredStudioRun,
} from '../mediaStudioCatalog.js'
import { runFalQueue, toFalImageInput, extractFalMediaUrl } from './falQueue'

export const studioMediaGenTool = {
  schema: {
    description: 'Generate real media using verified Fal endpoints: Kling 3 Standard/Pro, Seedance 2.5, Wan 2.7, or FLUX 1.1 Pro. Requires a Fal API key saved in Creative Media Studio. Cloud usage is billed by Fal.',
    parameters: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'Visual description of the video or image to generate with motion, lighting, and camera details.',
        },
        model: {
          type: 'string',
          enum: ['kling-3-pro', 'kling-3-std', 'seedance-2.5', 'wan-2.7', 'flux-1.1-pro'],
          description: 'Supported model IDs: "kling-3-pro", "kling-3-std", "seedance-2.5", "wan-2.7", or "flux-1.1-pro".',
        },
        kind: {
          type: 'string',
          enum: ['video', 'image'],
          description: 'Media output type ("video" or "image"). Default inferred from model or "video".',
        },
        aspect_ratio: {
          type: 'string',
          enum: ['16:9', '9:16', '1:1', '21:9', '4:3'],
          description: 'Aspect ratio for models that support it (e.g. "16:9", "9:16", "1:1").',
        },
        duration: {
          type: 'string',
          enum: ['5s', '10s', '15s', '30s'],
          description: 'Video duration in seconds (default "5s"). Only applicable to video models.',
        },
        resolution: {
          type: 'string',
          enum: ['720p', '1080p', '4k', '2k'],
          description: 'Resolution target (default "720p" or "1080p").',
        },
        motion: {
          type: 'number',
          description: 'Camera and subject motion intensity scale (1-10, default 5).',
        },
        start_frame_url: {
          type: 'string',
          description: 'Optional public URL or data URL for the starting image when using a supported image-to-video model.',
        },
      },
      required: ['prompt'],
    },
  },

  async execute(args = {}, { signal, onProgress, jobMetadata = {} } = {}) {
    const {
      prompt,
      model: requestedModelId,
      kind = 'video',
      aspect_ratio = '16:9',
      duration = '5s',
      resolution = '720p',
      motion = 5,
    } = args || {}

    if (typeof prompt !== 'string' || !prompt.trim()) {
      return { success: false, error: 'prompt is required' }
    }

    if (signal?.aborted) {
      return { success: false, error: 'Stopped' }
    }

    // Resolve model
    let targetModel = STUDIO_MODELS.find(m => m.id === requestedModelId)
    if (requestedModelId && !targetModel) {
      return { success: false, error: `Unsupported model "${requestedModelId}". Choose one of the verified Creative Media Studio models.` }
    }
    if (!targetModel) {
      if (kind === 'image') {
        targetModel = STUDIO_MODELS.find(m => m.id === 'flux-1.1-pro') || STUDIO_MODELS.find(m => m.kind === 'image')
      } else {
        targetModel = STUDIO_MODELS.find(m => m.id === 'kling-3-pro') || STUDIO_MODELS.find(m => m.kind === 'video')
      }
    }

    const settings = {
      aspectRatio: aspect_ratio,
      duration: targetModel.kind === 'video' ? duration : undefined,
      resolution: resolution,
      motion: targetModel.kind === 'video' ? Math.min(10, Math.max(1, Number(motion) || 5)) : undefined,
    }

    const apiKey = await getStoredStudioApiKey()
    if (!apiKey || !apiKey.includes(':')) {
      return { success: false, error: 'Connect a valid Fal API key in Creative Media Studio before generating. No demo clip will be recorded as a generation.' }
    }

    if (args.start_frame_url && !targetModel.supportsStartFrame) {
      return { success: false, error: `${targetModel.name} does not accept a start-frame image.` }
    }

    try {
      onProgress?.({ progress: 5, message: 'Preparing Fal request' })
      const startFrameUrl = await toFalImageInput(args.start_frame_url)
      const payloadBundle = toPlatformPayload(targetModel.id, prompt, settings, { startFrameUrl })
      const result = await runFalQueue({
        endpoint: payloadBundle.path,
        payload: payloadBundle.body,
        apiKey,
        signal,
        onProgress,
        jobMetadata: {
          kind: targetModel.kind,
          modelId: targetModel.id,
          modelName: targetModel.name,
          prompt: prompt.trim().slice(0, 500),
          ...jobMetadata,
        },
      })
      const resultUrl = extractFalMediaUrl(result, targetModel.kind)
      if (!resultUrl) throw new Error('Fal finished the request without returning an image or video URL.')

      const runRecord = {
        id: `run_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        modelId: targetModel.id,
        modelName: targetModel.name,
        kind: targetModel.kind,
        prompt: prompt.trim(),
        settings,
        mediaUrl: resultUrl,
        url: resultUrl,
        timestamp: Date.now(),
        live: true,
        favorite: false,
      }

      saveStoredStudioRun(runRecord)
      onProgress?.({ progress: 100, message: 'Video ready' })

      return {
        success: true,
        tool: 'studio_media_generate',
        id: runRecord.id,
        model: targetModel.id,
        model_name: targetModel.name,
        kind: targetModel.kind,
        media_url: resultUrl,
        prompt: runRecord.prompt,
        settings,
        is_live: true,
        message: `${targetModel.kind === 'video' ? '🎬 Video' : '🖼️ Image'} generated with ${targetModel.name}: "${prompt.slice(0, 80)}"`,
      }
    } catch (error) {
      return { success: false, error: error?.message || String(error), provider: 'fal', model: targetModel.id }
    }
  },
}
