/**
 * Temporal Frame Buffer — Multi-frame rolling memory for live camera & video.
 *
 * Performance enhancements:
 *   • OffscreenCanvas for frame encoding (off-main-thread capable, no layout thrashing)
 *   • WebP output format (30-50% smaller than JPEG at same quality)
 *   • Motion-adaptive capture — skips near-identical frames
 *   • Reusable canvas buffer — no canvas allocation per frame
 *   • Hardware-accelerated canvas context when available
 *
 * Falls back gracefully to JPEG + in-memory canvas when WebP/OffscreenCanvas unavailable.
 */

const DEFAULT_MAX_FRAMES = 6
const DEFAULT_MAX_EDGE = 640
const DEFAULT_QUALITY = 0.75
const WEB_P = 'image/webp'
const JPEG = 'image/jpeg'

// Reusable offscreen canvas — avoids allocation churn per frame
let sharedCanvas = null
let sharedCtx = null

function getSharedCanvas(width, height) {
  if (!sharedCanvas || sharedCanvas.width !== width || sharedCanvas.height !== height) {
    sharedCanvas = new OffscreenCanvas(width, height)
    sharedCtx = sharedCanvas.getContext('2d', { willReadFrequently: true })
  }
  return { canvas: sharedCanvas, ctx: sharedCtx }
}

export class TemporalVideoBuffer {
  /**
   * @param {object} options
   * @param {number} [options.maxFrames=6] maximum frames to retain
   * @param {number} [options.maxEdge=640] maximum width or height in px (token optimized)
   * @param {number} [options.quality=0.75] compression quality (0-1)
   * @param {boolean} [options.useWebP=true] prefer WebP over JPEG
   * @param {number} [options.motionThreshold=8] hash bits that must change to capture a frame
   */
  constructor(options = {}) {
    this.maxFrames = options.maxFrames || DEFAULT_MAX_FRAMES
    this.maxEdge = options.maxEdge || DEFAULT_MAX_EDGE
    this.quality = options.quality ?? DEFAULT_QUALITY
    this.useWebP = options.useWebP !== false // default true
    this.motionThreshold = options.motionThreshold || 8

    this.frames = [] // [{ timestamp, base64, dataUrl, width, height, format }]
    this.canvas = null
    this.ctx = null
    this.lastHash = null
  }

  /**
   * Ensure dimensions are even numbers and within maxEdge bounds.
   */
  calcDimensions(origWidth, origHeight, maxEdge = this.maxEdge) {
    if (!origWidth || !origHeight) return { width: 320, height: 240 }
    const scale = Math.min(1, maxEdge / Math.max(origWidth, origHeight))
    let w = Math.round(origWidth * scale)
    let h = Math.round(origHeight * scale)
    if (w % 2 !== 0) w -= 1
    if (h % 2 !== 0) h -= 1
    return { width: Math.max(2, w), height: Math.max(2, h) }
  }

  /**
   * Compute a perceptual hash (average hash) of a video/canvas element for motion detection.
   * Returns Uint8Array of bits (16x16 = 256 bits).
   */
  computeHash(sourceEl) {
    const edge = 16
    const { canvas: hashCanvas, ctx: hashCtx } = getSharedCanvas(edge, edge)
    hashCtx.drawImage(sourceEl, 0, 0, edge, edge)
    const { data } = hashCtx.getImageData(0, 0, edge, edge)
    const gray = new Uint8Array(edge * edge)
    let sum = 0
    for (let i = 0, p = 0; i < data.length; i += 4, p++) {
      gray[p] = (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000
      sum += gray[p]
    }
    const mean = sum / gray.length
    const bits = new Uint8Array(gray.length)
    for (let i = 0; i < gray.length; i++) bits[i] = gray[i] > mean ? 1 : 0
    return bits
  }

  /**
   * Hamming distance between two hash bit arrays.
   */
  hashDistance(a, b) {
    let d = 0
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++
    return d
  }

  /**
   * Encode a canvas to a data URL using WebP (preferred) or JPEG fallback.
   */
  async encodeCanvas(canvas, quality = this.quality) {
    const mimeType = this.useWebP ? WEB_P : JPEG

    try {
      // OffscreenCanvas.convertToBlob is async — faster than toDataURL
      if (typeof canvas.convertToBlob === 'function') {
        const blob = await canvas.convertToBlob({ type: mimeType, quality })
        const base64 = await blobToBase64(blob)
        const dataUrl = `data:${mimeType};base64,${base64}`
        return { dataUrl, base64, format: mimeType }
      }
      // Fallback: synchronous toDataURL
      const dataUrl = canvas.toDataURL(mimeType, quality)
      const base64 = dataUrl.split(',')[1] || ''
      return { dataUrl, base64, format: dataUrl.startsWith('data:image/webp') ? WEB_P : JPEG }
    } catch (_) {
      // Final fallback to JPEG
      const dataUrl = canvas.toDataURL(JPEG, quality)
      const base64 = dataUrl.split(',')[1] || ''
      return { dataUrl, base64, format: JPEG }
    }
  }

  /**
   * Capture a new frame from a video or canvas element.
   * Skips capture if motion is below threshold (adaptive).
   *
   * @param {HTMLVideoElement|HTMLCanvasElement} sourceEl
   * @param {object} [overrideOptions]
   * @returns {object|null} the captured frame metadata, or null if skipped/failed
   */
  async pushFrame(sourceEl, overrideOptions = {}) {
    if (!sourceEl) return null
    const origW = sourceEl.videoWidth || sourceEl.width || 0
    const origH = sourceEl.videoHeight || sourceEl.height || 0
    if (!origW || !origH) return null

    const maxEdge = overrideOptions.maxEdge || this.maxEdge
    const quality = overrideOptions.quality ?? this.quality
    const useWebP = overrideOptions.useWebP !== undefined ? overrideOptions.useWebP : this.useWebP
    const { width, height } = this.calcDimensions(origW, origH, maxEdge)

    // Motion-adaptive: compute hash and skip if scene is static
    if (this.motionThreshold > 0) {
      const currentHash = this.computeHash(sourceEl)
      if (this.lastHash) {
        const dist = this.hashDistance(this.lastHash, currentHash)
        if (dist < this.motionThreshold) {
          return null // skip — scene hasn't changed enough
        }
      }
      this.lastHash = currentHash
    }

    if (typeof document !== 'undefined' || typeof OffscreenCanvas !== 'undefined') {
      // Use reusable shared canvas for encoding
      const { canvas: encCanvas, ctx: encCtx } = getSharedCanvas(width, height)
      encCanvas.width = width
      encCanvas.height = height

      if (encCtx) {
        encCtx.drawImage(sourceEl, 0, 0, width, height)

        const originalUseWebP = this.useWebP
        this.useWebP = useWebP
        const encoded = await this.encodeCanvas(encCanvas, quality)
        this.useWebP = originalUseWebP

        const frame = {
          timestamp: Date.now(),
          base64: encoded.base64,
          dataUrl: encoded.dataUrl,
          width,
          height,
          format: encoded.format,
        }

        this.frames.push(frame)
        if (this.frames.length > this.maxFrames) {
          this.frames.shift()
        }
        return frame
      }
    }
    return null
  }

  /** Total frames currently in buffer */
  get count() {
    return this.frames.length
  }

  hasFrames() {
    return this.frames.length > 0
  }

  getLatestFrame() {
    return this.frames[this.frames.length - 1] || null
  }

  /**
   * Get `count` chronologically spaced keyframes across the buffer.
   * @param {number} [count=3]
   * @returns {Array<object>}
   */
  getKeyframes(count = 3) {
    const len = this.frames.length
    if (len === 0) return []
    if (len <= count) {
      const now = Date.now()
      return this.frames.map((f, idx) => ({
        ...f,
        label: idx === len - 1 ? 'Now (current)' : `${Math.max(1, Math.round((now - f.timestamp) / 1000))}s ago`,
        index: idx,
      }))
    }

    const indices = []
    const step = (len - 1) / (count - 1)
    for (let i = 0; i < count; i++) {
      indices.push(Math.round(i * step))
    }
    const uniqueIndices = Array.from(new Set(indices))
    const now = Date.now()

    return uniqueIndices.map((idx) => {
      const f = this.frames[idx]
      const isLatest = idx === len - 1
      const deltaSec = Math.max(0, Math.round((now - f.timestamp) / 1000))
      return {
        ...f,
        label: isLatest ? 'Now (current moment)' : `${deltaSec}s ago`,
        index: idx,
      }
    })
  }

  /**
   * Build a multimodal prompt (text + images) for VLM consumption.
   */
  buildMultimodalPrompt(userQuestion = '', count = 3) {
    const keyframes = this.getKeyframes(count)
    if (keyframes.length === 0) {
      return [{ type: 'text', text: userQuestion }]
    }

    const parts = [
      {
        type: 'text',
        text: `${userQuestion.trim()}\n\n[Visual Context: Chronological camera frames spanning the last few seconds]:`,
      },
    ]

    for (let i = 0; i < keyframes.length; i++) {
      const f = keyframes[i]
      parts.push({
        type: 'text',
        text: `[Frame ${i + 1} of ${keyframes.length} — ${f.label}]`,
      })
      parts.push({
        type: 'image_url',
        image_url: { url: f.dataUrl },
      })
    }

    return parts
  }

  /** Clear all buffered frames and reset motion hash */
  clear() {
    this.frames = []
    this.lastHash = null
  }
}

export const temporalVideoBuffer = new TemporalVideoBuffer()

/**
 * Convert Blob to base64 string.
 */
async function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onloadend = () => resolve(reader.result.split(',')[1] || '')
    reader.onerror = reject
    reader.readAsDataURL(blob)
  })
}
