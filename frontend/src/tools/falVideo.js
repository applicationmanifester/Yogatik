import { runFalQueue, toFalImageInput, extractFalMediaUrl } from './falQueue'

export { toFalImageInput }

/** Generate a Kling V3 clip through Fal's real queued API, including optional image conditioning. */
export async function generateFalVideoClip({
  apiKey,
  prompt,
  durationSec = 5,
  referenceImageUrl,
  model = 'kling-3-pro',
  aspectRatio = '16:9',
  signal,
  onProgress,
  jobMetadata = {},
}) {
  if (!apiKey) throw new Error('Add a Fal API key in Creative Media Studio to use Kling video generation.')
  if (signal?.aborted) throw new DOMException('Video generation was cancelled.', 'AbortError')

  const image = await toFalImageInput(referenceImageUrl)
  const tier = model === 'kling-3-standard' ? 'standard' : 'pro'
  const endpoint = `fal-ai/kling-video/v3/${tier}/${image ? 'image-to-video' : 'text-to-video'}`
  const payload = {
    prompt,
    duration: String(Math.max(3, Math.min(15, Math.round(durationSec)))),
    generate_audio: false,
  }
  if (!image) payload.aspect_ratio = aspectRatio
  if (image) payload.start_image_url = image

  const result = await runFalQueue({ endpoint, payload, apiKey, signal, onProgress, jobMetadata })
  const videoUrl = extractFalMediaUrl(result, 'video')
  if (!videoUrl) throw new Error('Fal completed the request without returning a video URL.')
  const seconds = Number(result.duration) || Number(payload.duration)
  return {
    success: true,
    provider: 'fal',
    model,
    video_url: videoUrl,
    duration_sec: seconds,
    fps: Number(result.fps) || 24,
    frames: Number(result.num_frames) || Math.round(seconds * (Number(result.fps) || 24)),
    reference_conditioned: !!image,
  }
}
