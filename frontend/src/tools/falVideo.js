const FAL_QUEUE = 'https://queue.fal.run'

function base64(bytes) {
  let binary = ''
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return btoa(binary)
}

/** Convert local references to data URLs accepted by Fal's queue API. */
export async function toFalImageInput(url) {
  if (!url || /^(https?:|data:)/i.test(url)) return url || null
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Could not read the video reference image (${response.status}).`)
  const blob = await response.blob()
  const bytes = new Uint8Array(await blob.arrayBuffer())
  return `data:${blob.type || 'image/png'};base64,${base64(bytes)}`
}

async function falJson(url, apiKey, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { Authorization: `Key ${apiKey}`, ...(options.headers || {}) },
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(body.detail || body.message || `Fal request failed (${response.status}).`)
  return body
}

/** Generate one Kling clip and poll Fal's queued job until its video is ready. */
export async function generateFalVideoClip({
  apiKey,
  prompt,
  durationSec = 5,
  referenceImageUrl,
  model = 'kling-3-pro',
  aspectRatio = '16:9',
  signal,
  onProgress,
}) {
  if (!apiKey) throw new Error('Add a Fal API key in Creative Media Studio to use Kling video generation.')
  if (signal?.aborted) throw new DOMException('Video generation was cancelled.', 'AbortError')

  const pro = model !== 'kling-3-standard'
  const image = await toFalImageInput(referenceImageUrl)
  const endpoint = `fal-ai/kling-video/v3/${pro ? 'pro' : 'standard'}/${image ? 'image-to-video' : 'text-to-video'}`
  const payload = { prompt, duration: String(Math.max(3, Math.min(15, Math.round(durationSec)))), aspect_ratio: aspectRatio, generate_audio: false }
  if (image) payload.start_image_url = image

  const submission = await falJson(`${FAL_QUEUE}/${endpoint}`, apiKey, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  })
  const requestId = submission.request_id
  if (!requestId || !submission.status_url || !submission.response_url) {
    const video = submission.video?.url || submission.video_url
    if (!video) throw new Error('Fal accepted the request but returned no queue identifiers or video URL.')
    return { success: true, provider: 'fal', model, video_url: video, duration_sec: Number(submission.duration) || payload.duration, fps: 24, frames: (Number(submission.duration) || Number(payload.duration)) * 24, reference_conditioned: !!image }
  }

  let cancelRequested = false
  const cancel = () => {
    if (cancelRequested || !submission.cancel_url) return
    cancelRequested = true
    fetch(submission.cancel_url, { method: 'PUT', headers: { Authorization: `Key ${apiKey}` } }).catch(() => {})
  }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    let status
    do {
      if (signal?.aborted) throw new DOMException('Video generation was cancelled.', 'AbortError')
      status = await falJson(submission.status_url, apiKey, { signal })
      if (status.status === 'COMPLETED') break
      if (status.status === 'FAILED' || status.status === 'CANCELLED') {
        throw new Error(status.error || `Fal video generation ${String(status.status).toLowerCase()}.`)
      }
      onProgress?.(`Kling video generation ${String(status.status || 'in queue').toLowerCase()}…`)
      await new Promise((resolve, reject) => {
        const onAbort = () => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', onAbort)
          reject(new DOMException('Video generation was cancelled.', 'AbortError'))
        }
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort)
          resolve()
        }, 1000)
        signal?.addEventListener('abort', onAbort, { once: true })
        if (signal?.aborted) onAbort()
      })
    } while (true)

    const result = await falJson(submission.response_url, apiKey, { signal })
    const videoUrl = result.video?.url || result.video_url
    if (!videoUrl) throw new Error('Fal completed the request without returning a video URL.')
    const seconds = Number(result.duration) || Number(payload.duration)
    return { success: true, provider: 'fal', model, video_url: videoUrl, duration_sec: seconds, fps: 24, frames: seconds * 24, reference_conditioned: !!image }
  } finally {
    signal?.removeEventListener('abort', cancel)
  }
}
