/**
 * Asset loading and audio decoding helpers for `video_render`.
 */

/**
 * Load an image so the canvas stays untainted. A tainted canvas cannot be
 * read back, which fails the encode with an opaque SecurityError. External
 * image URLs try a direct CORS <img> first, then Yogatik's configured proxy.
 */
export async function loadImage(url) {
  const { proxyFetch = fetch } = await import('../tools/http').catch(() => ({}))

  const direct = await new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = url
  })
  if (direct) return direct

  const resp = await proxyFetch(url)
  if (!resp.ok) throw new Error(`Could not load image (${resp.status}): ${url}`)
  const blobUrl = URL.createObjectURL(await resp.blob())
  try {
    return await new Promise((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error(`Unreadable image: ${url}`))
      img.src = blobUrl
    })
  } finally {
    // The decoded bitmap outlives the object URL.
    setTimeout(() => URL.revokeObjectURL(blobUrl), 30000)
  }
}

/** Decode a generated or saved audio asset to mono PCM for the video mixer. */
export async function decodeAudioBlob(blob) {
  const AudioContextCtor = globalThis.AudioContext || globalThis.webkitAudioContext
  if (!AudioContextCtor) throw new Error('Audio decoding is unavailable in this browser.')
  const context = new AudioContextCtor()
  try {
    const buffer = await context.decodeAudioData(await blob.arrayBuffer())
    const pcm = new Float32Array(buffer.length)
    const channels = Math.max(1, buffer.numberOfChannels)
    for (let channel = 0; channel < channels; channel++) {
      const samples = buffer.getChannelData(channel)
      for (let i = 0; i < samples.length; i++) pcm[i] += samples[i] / channels
    }
    return { pcm, sampleRate: buffer.sampleRate }
  } finally {
    await context.close().catch(() => {})
  }
}

export function base64AudioBlob(base64, mime = 'audio/wav') {
  const raw = atob(base64)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

/**
 * Create a render canvas, preferring OffscreenCanvas when DOM methods
 * (such as captureStream for MediaRecorder) are not required.
 */
export function createRenderCanvas(width, height, { requireDom = false } = {}) {
  if (!requireDom && typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height)
  }
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

/** Check whether WebGPU compute/render acceleration is available in the current runtime. */
export function isWebGpuAvailable() {
  return typeof navigator !== 'undefined' && !!navigator.gpu
}

/**
 * Normalize mono Float32Array PCM to a consistent RMS/peak loudness target
 * (approx -14 LUFS equivalent) without clipping.
 */
export function normalizePcmLufs(pcm, targetRms = 0.18, maxPeak = 0.92) {
  if (!pcm || !pcm.length) return pcm
  const requestedTarget = Number(targetRms)
  const requestedCeiling = Number(maxPeak)
  const safeTarget = Number.isFinite(requestedTarget) && requestedTarget > 0 ? requestedTarget : 0.18
  const safeCeiling = Number.isFinite(requestedCeiling) && requestedCeiling > 0
    ? Math.min(1, requestedCeiling)
    : 0.92
  let sumSq = 0
  let peak = 0
  let hasInvalidSamples = false
  for (let i = 0; i < pcm.length; i++) {
    const value = pcm[i]
    const sample = Number.isFinite(value) ? value : 0
    if (sample !== value) hasInvalidSamples = true
    sumSq += sample * sample
    peak = Math.max(peak, Math.abs(sample))
  }
  const rms = Math.sqrt(sumSq / pcm.length)
  if (rms < 1e-6 || peak < 1e-6) {
    if (!hasInvalidSamples) return pcm
    const cleaned = new Float32Array(pcm.length)
    for (let i = 0; i < pcm.length; i++) cleaned[i] = Number.isFinite(pcm[i]) ? pcm[i] : 0
    return cleaned
  }
  const gain = Math.min(safeTarget / rms, safeCeiling / peak)
  if (!hasInvalidSamples && Math.abs(gain - 1) < 0.05) return pcm
  const out = new Float32Array(pcm.length)
  for (let i = 0; i < pcm.length; i++) {
    const sample = Number.isFinite(pcm[i]) ? pcm[i] : 0
    out[i] = Math.max(-safeCeiling, Math.min(safeCeiling, sample * gain))
  }
  return out
}

export const VOICE_PROFILES = {
  natural: { pitch: 1.0, warmth: 0.15, tremoloHz: 0, tremoloDepth: 0 },
  child: { pitch: 1.18, warmth: 0.08, tremoloHz: 0, tremoloDepth: 0 },
  elder: { pitch: 0.90, warmth: 0.30, tremoloHz: 4.5, tremoloDepth: 0.06 },
  deep_hero: { pitch: 0.86, warmth: 0.25, tremoloHz: 0, tremoloDepth: 0 },
  creature: { pitch: 0.74, warmth: 0.35, tremoloHz: 18, tremoloDepth: 0.18 },
  animal: { pitch: 1.28, warmth: 0.20, tremoloHz: 22, tremoloDepth: 0.15 },
}

/**
 * Shape raw TTS PCM for natural warmth or character/animal voice profiles
 * (pitch resampling, subtle low-pass warmth to remove robotic harshness,
 * optional creature/animal modulation, and -14 LUFS normalization).
 */
export function shapeCharacterVoicePcm(pcm, { profile = 'natural', pitchRatio, sampleRate = 24000 } = {}) {
  if (!pcm || !pcm.length) return pcm
  const preset = VOICE_PROFILES[profile] || VOICE_PROFILES.natural
  const pitch = Math.max(0.5, Math.min(2.0, Number(pitchRatio) || preset.pitch))
  const safeSampleRate = Number.isFinite(Number(sampleRate)) && Number(sampleRate) > 0 ? Number(sampleRate) : 24000

  // Pitch shift via linear-interpolated resampling back to original length
  const outLen = Math.max(1, Math.round(pcm.length / pitch))
  const resampled = new Float32Array(outLen)
  for (let i = 0; i < outLen; i++) {
    const src = i * pitch
    const idx = Math.floor(src)
    const frac = src - idx
    const a = pcm[Math.min(idx, pcm.length - 1)]
    const b = pcm[Math.min(idx + 1, pcm.length - 1)]
    resampled[i] = a + (b - a) * frac
  }

  // Subtle 1-pole warmth filter + optional creature/animal modulation
  const alpha = Math.max(0.05, Math.min(0.6, preset.warmth))
  let prev = 0
  for (let i = 0; i < resampled.length; i++) {
    prev = prev + (1 - alpha) * (resampled[i] - prev)
    let sample = prev
    if (preset.tremoloHz > 0 && preset.tremoloDepth > 0) {
      const lfo = 1 - preset.tremoloDepth * (0.5 + 0.5 * Math.sin((2 * Math.PI * preset.tremoloHz * i) / safeSampleRate))
      sample *= lfo
    }
    resampled[i] = sample
  }

  return normalizePcmLufs(resampled)
}

/**
 * Scatter a scene clip generation request across distributed LAN/GPU worker URLs
 * in round-robin order, falling back to the next worker if one fails.
 */
export function isValidDistributedWorker(worker) {
  if (typeof worker !== 'string' || !worker.trim()) return false
  const value = worker.trim()
  // URL normalizes `http:///host` into `http://host`; reject the missing
  // authority explicitly so malformed worker configuration is not accepted.
  const authority = value.match(/^https?:\/\/([^/?#]+)/i)?.[1]
  if (!authority) return false
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && !!url.hostname
  } catch {
    return false
  }
}

export async function dispatchDistributedClip(workers, sceneIndex, payload, fetchFn = fetch) {
  const list = Array.isArray(workers) ? workers.filter(isValidDistributedWorker) : []
  if (!list.length) return { success: false, error: 'No valid distributed worker URLs provided.' }
  const start = Math.abs(Number(sceneIndex) || 0) % list.length
  let lastErr = 'Worker request failed'
  for (let attempt = 0; attempt < list.length; attempt++) {
    const base = list[(start + attempt) % list.length].trim().replace(/\/+$/, '')
    try {
      const resp = await fetchFn(`${base}/api/video/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!resp.ok) {
        lastErr = `Worker ${base} returned HTTP ${resp.status}`
        continue
      }
      const data = await resp.json()
      if (data?.success && (data.video_url || data.bytes)) {
        return { ...data, worker: base }
      }
      lastErr = data?.error || `Worker ${base} returned no video`
    } catch (err) {
      lastErr = err?.message || String(err)
    }
  }
  return { success: false, error: lastErr }
}

/**
 * Run async asset/TTS tasks with bounded concurrency to overlap I/O and CPU work.
 */
export async function runParallelTasks(tasks, concurrency = 2) {
  if (!Array.isArray(tasks)) throw new TypeError('tasks must be an array of functions.')
  if (!tasks.length) return []
  const limit = Math.floor(Number(concurrency))
  if (!Number.isFinite(limit) || limit < 1) throw new RangeError('concurrency must be a positive integer.')
  if (tasks.some(task => typeof task !== 'function')) throw new TypeError('tasks must be an array of functions.')
  const results = new Array(tasks.length)
  let next = 0
  async function worker() {
    while (next < tasks.length) {
      const idx = next++
      results[idx] = await tasks[idx]()
    }
  }
  const workers = Array.from({ length: Math.min(limit, tasks.length) }, worker)
  await Promise.all(workers)
  return results
}
