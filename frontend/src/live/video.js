/**
 * Shared camera/screen capture for Live, vision and the `see` tool.
 *
 * Keep capture synchronous for `grab()` callers, reuse one canvas per source,
 * and only encode a frame after the perceptual hash says the scene changed.
 */
import { videoConstraints } from './devices'
import { temporalVideoBuffer } from '../vision/temporalBuffer'
import { zoomPlan, getCaptureZoom } from './capture'

const MAX_EDGE = 768
const HASH_EDGE = 16
const HASH_THRESHOLD = 16
const ADAPTIVE_FRAME_MIN_MS = 1000
const ADAPTIVE_FRAME_MID_MS = 2000
const ADAPTIVE_FRAME_MAX_MS = 5000
const ADAPTIVE_HASH_STABLE_THRESHOLD = 4
const ADAPTIVE_HASH_SLOW_THRESHOLD = 8

function makeHasher() {
  let canvas
  try {
    canvas = typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(HASH_EDGE, HASH_EDGE)
      : document.createElement('canvas')
    canvas.width = canvas.height = HASH_EDGE
  } catch {
    canvas = document.createElement('canvas')
    canvas.width = canvas.height = HASH_EDGE
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return () => null

  return (video) => {
    try {
      ctx.drawImage(video, 0, 0, HASH_EDGE, HASH_EDGE)
      const { data } = ctx.getImageData(0, 0, HASH_EDGE, HASH_EDGE)
      const gray = new Uint8Array(HASH_EDGE * HASH_EDGE)
      let sum = 0
      for (let i = 0, p = 0; i < data.length; i += 4, p++) {
        gray[p] = (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000
        sum += gray[p]
      }
      const mean = sum / gray.length
      const bits = new Uint8Array(gray.length)
      for (let i = 0; i < gray.length; i++) bits[i] = gray[i] > mean ? 1 : 0
      return bits
    } catch {
      return null
    }
  }
}

function hashDistance(a, b) {
  if (!a || !b || a.length !== b.length) return 256
  let changed = 0
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) changed++
  return changed
}

function calcDimensions(origWidth, origHeight, maxEdge = MAX_EDGE) {
  if (!origWidth || !origHeight) return { width: 320, height: 240 }
  const scale = Math.min(1, maxEdge / Math.max(origWidth, origHeight))
  let width = Math.round(origWidth * scale)
  let height = Math.round(origHeight * scale)
  if (width % 2) width--
  if (height % 2) height--
  return { width: Math.max(2, width), height: Math.max(2, height) }
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '')
    reader.onerror = () => reject(reader.error || new Error('Could not encode captured frame'))
    reader.readAsDataURL(blob)
  })
}

async function attach(stream) {
  const video = document.createElement('video')
  video.srcObject = stream
  video.muted = true
  video.playsInline = true
  await video.play()

  // OffscreenCanvas does not provide toDataURL(), which is required by legacy
  // Live consumers. A source-local DOM canvas is reusable and avoids the
  // shared-canvas race between camera and screen capture.
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Canvas capture is unavailable in this browser')
  const hash = makeHasher()

  let lastHash = null
  let lastFrame = null
  let prevFrame = null
  let stopped = false
  let frameTimer = null
  let frameCallback = null
  let adaptiveIntervalMs = ADAPTIVE_FRAME_MIN_MS
  let rvfcActive = false
  let rvfcId = null
  let captureInFlight = false

  function updateAdaptiveInterval(changedBits) {
    const next = changedBits < ADAPTIVE_HASH_STABLE_THRESHOLD
      ? ADAPTIVE_FRAME_MAX_MS
      : changedBits < ADAPTIVE_HASH_SLOW_THRESHOLD
        ? ADAPTIVE_FRAME_MID_MS
        : ADAPTIVE_FRAME_MIN_MS
    if (next === adaptiveIntervalMs) return
    adaptiveIntervalMs = next
    if (frameCallback && !rvfcActive) startFrameTimer(frameCallback)
  }

  function drawFrame(options = {}) {
    if (stopped || !video.videoWidth || !video.videoHeight) return null
    const { maxEdge = MAX_EDGE, quality = 0.7, crop = 0 } = options
    const rect = zoomPlan({ width: video.videoWidth, height: video.videoHeight }, getCaptureZoom(), crop)
    const scale = Math.min(1, maxEdge / Math.max(rect.sw, rect.sh))
    canvas.width = Math.max(2, Math.round(rect.sw * scale))
    canvas.height = Math.max(2, Math.round(rect.sh * scale))
    ctx.drawImage(video, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, canvas.width, canvas.height)
    const dataUrl = canvas.toDataURL('image/jpeg', quality)
    const base64 = dataUrl.split(',')[1] || ''
    prevFrame = lastFrame
    lastFrame = base64
    temporalVideoBuffer.pushFrame(video, { maxEdge, quality })
    return { dataUrl, base64, width: canvas.width, height: canvas.height, timestamp: Date.now() }
  }

  function grab(force = false, profile = {}) {
    if (stopped || !video.videoWidth) return null
    const currentHash = hash(video)
    const changedBits = hashDistance(lastHash, currentHash)
    if (!force && lastHash && changedBits <= HASH_THRESHOLD) {
      updateAdaptiveInterval(changedBits)
      return null
    }
    if (currentHash) lastHash = currentHash
    updateAdaptiveInterval(changedBits)
    return drawFrame(profile)?.base64 || null
  }

  async function captureFrame(options = {}) {
    const frame = drawFrame(options)
    if (!frame) return null
    return { ...frame, encodedViaWebCodecs: false }
  }

  function startFrameTimer(callback) {
    frameCallback = callback
    if (frameTimer) clearInterval(frameTimer)
    frameTimer = setInterval(() => callback(true), adaptiveIntervalMs)
  }

  function stopFrameTimer() {
    if (frameTimer) clearInterval(frameTimer)
    frameTimer = null
    frameCallback = null
  }

  function onVideoFrame(time) {
    if (!rvfcActive || stopped) return
    if (!captureInFlight && (!onVideoFrame.lastAt || time - onVideoFrame.lastAt >= adaptiveIntervalMs)) {
      onVideoFrame.lastAt = time
      captureInFlight = true
      captureFrame().then(frame => { if (frame && frameCallback) frameCallback(frame) }).catch(() => {}).finally(() => { captureInFlight = false })
    }
    rvfcId = video.requestVideoFrameCallback(onVideoFrame)
  }

  const ended = () => {
    if (stream.getVideoTracks().some(track => track.readyState === 'live')) return
    close()
  }
  stream.getVideoTracks()[0]?.addEventListener('ended', ended, { once: true })

  function close() {
    if (stopped) return
    stopped = true
    rvfcActive = false
    if (rvfcId != null && typeof video.cancelVideoFrameCallback === 'function') {
      try { video.cancelVideoFrameCallback(rvfcId) } catch {}
    }
    stopFrameTimer()
    stream.getTracks().forEach(track => { try { track.stop() } catch {} })
    video.srcObject = null
    video.removeAttribute('src')
    try { video.load() } catch {}
    canvas.width = canvas.height = 1
  }

  return {
    stream,
    video,
    get stopped() { return stopped },
    onFrame(callback) { startFrameTimer(callback) },
    offFrame() { stopFrameTimer() },
    grab,
    previousFrame() { return prevFrame },
    getTemporalKeyframes(count = 3) { return temporalVideoBuffer.getKeyframes(count) },
    getTemporalPrompt(question, count = 3) { return temporalVideoBuffer.buildMultimodalPrompt(question, count) },
    captureFrame,
    calcDimensions,
    updateAdaptiveInterval(changedBits) { updateAdaptiveInterval(changedBits); return adaptiveIntervalMs },
    get adaptiveInterval() { return adaptiveIntervalMs },
    startCapture(onFrame, options = {}) {
      if ('requestVideoFrameCallback' in video) {
        rvfcActive = true
        frameCallback = (frame) => onFrame?.(frame)
        onVideoFrame.lastAt = 0
        rvfcId = video.requestVideoFrameCallback(onVideoFrame)
        return () => {
          rvfcActive = false
          if (rvfcId != null && typeof video.cancelVideoFrameCallback === 'function') video.cancelVideoFrameCallback(rvfcId)
          rvfcId = null
        }
      }
      startFrameTimer(async () => {
        try { const frame = await captureFrame(options); if (frame) onFrame?.(frame) } catch {}
      })
      return stopFrameTimer
    },
    close,
    stop: close,
  }
}

/** Open a camera, falling back to another available device if a saved one vanished. */
export async function createCamera({ facingMode = 'user', deviceId = '', exact = false } = {}) {
  try {
    return await attach(await navigator.mediaDevices.getUserMedia(videoConstraints({ deviceId, facingMode, exact })))
  } catch (error) {
    if (!exact && (deviceId || facingMode) && ['OverconstrainedError', 'NotFoundError'].includes(error?.name)) {
      return attach(await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false }))
    }
    throw error
  }
}

/** Replace the camera track without replacing the MediaStream object. */
export async function switchCamera(source, { facingMode, deviceId, exact = true } = {}) {
  if (!source?.stream) throw new Error('No camera to switch')
  const next = await navigator.mediaDevices.getUserMedia(videoConstraints({ deviceId, facingMode, exact }))
  const track = next.getVideoTracks()[0]
  if (!track) { next.getTracks().forEach(t => t.stop()); throw new Error('The chosen camera returned no video') }
  source.stream.addTrack(track)
  for (const old of source.stream.getVideoTracks()) {
    if (old === track) continue
    source.stream.removeTrack(old)
    old.stop()
  }
  return { deviceId: track.getSettings?.().deviceId || deviceId || '', label: track.label || '' }
}

export async function createScreenCapture() {
  return attach(await navigator.mediaDevices.getDisplayMedia({
    video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { max: 5 } },
    audio: false,
  }))
}

export function formatScreenShareError(error) {
  if (error?.name === 'NotAllowedError') return 'Screen sharing permission was denied or cancelled.'
  if (error?.name === 'NotSupportedError') return 'Screen sharing is not supported in this environment.'
  return error?.message ? `Screen sharing failed: ${error.message}` : 'Screen sharing was cancelled or not supported.'
}
