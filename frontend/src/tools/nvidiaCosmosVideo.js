import { fetchProviderRequest } from '../llm'

const COSMOS3_NANO_ENDPOINT = 'https://ai.api.nvidia.com/v1/cosmos/nvidia/cosmos3-nano'
const generatedVideoUrls = new Set()

function makeAbortError() {
  return Object.assign(new Error('NVIDIA video generation was cancelled.'), { name: 'AbortError' })
}

function nearestAspectRatio(width, height) {
  const ratio = Math.max(1, Number(width) || 16) / Math.max(1, Number(height) || 9)
  return [
    ['16_9', 16 / 9],
    ['9_16', 9 / 16],
    ['1_1', 1],
    ['4_3', 4 / 3],
    ['3_4', 3 / 4],
  ].reduce((best, candidate) => Math.abs(Math.log(candidate[1] / ratio)) < Math.abs(Math.log(best[1] / ratio)) ? candidate : best)[0]
}

function bytesToBase64(bytes) {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return btoa(binary)
}

async function resolveImageReference(referenceImageUrl, signal) {
  const source = String(referenceImageUrl || '').trim()
  if (!source) return ''
  if (/^data:image\//i.test(source) || /^https?:\/\//i.test(source)) return source
  const response = await fetch(source, { signal })
  if (!response.ok) throw new Error(`The NVIDIA reference image could not be read (${response.status}).`)
  const blob = await response.blob()
  const mime = /^image\/(jpeg|png|webp)$/i.test(blob.type) ? blob.type : 'image/jpeg'
  const data = `data:${mime};base64,${bytesToBase64(new Uint8Array(await blob.arrayBuffer()))}`
  if (data.length > 20_000_000) throw new Error('The NVIDIA reference image is too large. Choose an image under 14 MB.')
  return data
}

function readApiError(status, body) {
  const detail = body?.error?.message || body?.detail || body?.message || (typeof body === 'string' ? body : '')
  if (status === 404) {
    return 'NVIDIA Cosmos3 Nano returned HTTP 404. The NVIDIA video endpoint may not be enabled for this API key. Check Cosmos3 Nano API access in NVIDIA Build, then try again.'
  }
  if (status === 401 || status === 403) {
    return 'NVIDIA rejected the saved key for Cosmos3 Nano. Check that the NVIDIA key is active and has access to this video endpoint.'
  }
  return `NVIDIA Cosmos3 Nano request failed (${status})${detail ? `: ${String(detail).slice(0, 700)}` : '.'}`
}

/** Generate one short Cosmos3 Nano clip using the NVIDIA key saved for main chat. */
export async function generateNvidiaCosmosVideoClip({
  apiKey,
  prompt,
  durationSec = 5,
  referenceImageUrl,
  width = 1280,
  height = 720,
  signal,
  onProgress,
} = {}) {
  if (!apiKey) throw new Error('Add an NVIDIA API key in Providers & Keys to use Cosmos3 Nano video generation.')
  if (signal?.aborted) throw makeAbortError()
  const words = String(prompt || '').trim().split(/\s+/).filter(Boolean).slice(0, 280)
  if (!words.length) throw new Error('Add a video prompt before generating with NVIDIA Cosmos3 Nano.')

  onProgress?.('Preparing NVIDIA Cosmos3 Nano video request…')
  const image = await resolveImageReference(referenceImageUrl, signal)
  if (signal?.aborted) throw makeAbortError()
  const fps = 24
  const seconds = Math.max(1, Math.min(5, Number(durationSec) || 5))
  const numFrames = Math.max(25, Math.min(121, Math.round(seconds * fps) + 1))
  const tier = Math.max(Number(width) || 0, Number(height) || 0) <= 512 ? '480' : '720'
  const payload = {
    model_mode: image ? 'image2video' : 'text2video',
    prompt: words.join(' '),
    ...(image ? { input_reference: image } : {}),
    resolution: `${tier}_${nearestAspectRatio(width, height)}`,
    num_frames: numFrames,
    fps,
    num_inference_steps: 35,
    guidance_scale: 6,
    flow_shift: 10,
  }

  onProgress?.('Generating video with NVIDIA Cosmos3 Nano…')
  const response = await fetchProviderRequest(COSMOS3_NANO_ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal,
  }, { name: 'NVIDIA Cosmos3 Nano', baseUrl: 'https://ai.api.nvidia.com', needsProxy: true })
  const contentType = response.headers.get('content-type') || ''
  let result = null
  let videoBlob = null
  if (response.ok && contentType.includes('video/')) {
    videoBlob = await response.blob()
  } else {
    const responseText = await response.text()
    try { result = JSON.parse(responseText) } catch { result = responseText }
  }
  if (!response.ok) throw new Error(readApiError(response.status, result))
  if (signal?.aborted) throw makeAbortError()

  if (typeof result?.b64_video === 'string' && result.b64_video) {
    const binary = atob(result.b64_video)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    videoBlob = new Blob([bytes], { type: 'video/mp4' })
  } else if (!videoBlob) {
    throw new Error('NVIDIA Cosmos3 Nano returned no video. Confirm that video generation is enabled for this key.')
  }
  if (!videoBlob.size) throw new Error('NVIDIA Cosmos3 Nano returned an empty video.')
  const videoUrl = URL.createObjectURL(videoBlob)
  generatedVideoUrls.add(videoUrl)
  return {
    success: true,
    provider: 'nvidia',
    model: 'nvidia/cosmos3-nano',
    video_url: videoUrl,
    duration_sec: numFrames / fps,
    fps,
    frames: numFrames,
    reference_conditioned: Boolean(image),
  }
}

export function releaseNvidiaCosmosVideoUrls() {
  for (const url of generatedVideoUrls) URL.revokeObjectURL(url)
  generatedVideoUrls.clear()
}
