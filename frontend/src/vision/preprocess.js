/**
 * Making an image legible to OCR before asking OCR to read it.
 *
 * Tesseract's models are trained on scanned documents: dark text, light page,
 * roughly 300dpi, upright. A screenshot is none of those things, and the app
 * was handing it the raw frame. A dark-mode video player came back as
 * "10 » | 41 PLEY" — not because OCR is bad, but because it was shown white
 * glyphs on black at UI scale, which is the inverse of everything it knows.
 *
 * So: build a few candidate renderings, hand them to OCR in order of how
 * likely they are to work, and keep the best result by confidence. Every step
 * here is a canvas operation costing single-digit milliseconds — this is the
 * cheapest large win available in the whole vision path.
 *
 * The pixel maths is pure and exported separately so it can be tested without
 * a browser.
 */

import { luminance, lumaProfile } from './imageStats'

/** Tesseract wants text roughly 20-40px tall; UI text is often 12-16px. */
export const TARGET_MIN_EDGE = 1000
export const MAX_EDGE = 2600

// ── Pure pixel operations (in place, on an RGBA array) ──────────────────────

export function toGrayscale(rgba) {
  for (let i = 0; i < rgba.length; i += 4) {
    const y = luminance(rgba[i], rgba[i + 1], rgba[i + 2]) | 0
    rgba[i] = rgba[i + 1] = rgba[i + 2] = y
  }
  return rgba
}

export function invert(rgba) {
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 255 - rgba[i]
    rgba[i + 1] = 255 - rgba[i + 1]
    rgba[i + 2] = 255 - rgba[i + 2]
  }
  return rgba
}

/**
 * Stretch the histogram so the darkest few percent become black and the
 * lightest few become white. UI screenshots are typically low-contrast greys;
 * this pulls glyph edges apart from their background.
 */
export function stretchContrast(rgba, clip = 0.02) {
  const { hist, count } = lumaProfile(rgba)
  if (!count) return rgba
  const cut = count * clip
  let lo = 0
  let hi = 255
  let acc = 0
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= cut) { lo = v; break } }
  acc = 0
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= cut) { hi = v; break } }
  if (hi <= lo) return rgba
  const scale = 255 / (hi - lo)
  for (let i = 0; i < rgba.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      rgba[i + c] = Math.max(0, Math.min(255, (rgba[i + c] - lo) * scale))
    }
  }
  return rgba
}

/**
 * Sauvola-style local thresholding over an integral image.
 *
 * A single global threshold destroys a screenshot with both a light panel and
 * a dark one — half the image becomes solid black. Local thresholding judges
 * every pixel against its own neighbourhood, which is exactly the situation a
 * UI presents.
 */
export function adaptiveThreshold(rgba, width, height, { window = 25, k = 0.2 } = {}) {
  const n = width * height
  if (!n) return rgba
  const gray = new Float64Array(n)
  for (let p = 0; p < n; p++) gray[p] = rgba[p * 4]

  // Integral images for O(1) window sums.
  const sum = new Float64Array((width + 1) * (height + 1))
  const sqsum = new Float64Array((width + 1) * (height + 1))
  const W = width + 1
  for (let y = 0; y < height; y++) {
    let rowSum = 0
    let rowSq = 0
    for (let x = 0; x < width; x++) {
      const v = gray[y * width + x]
      rowSum += v
      rowSq += v * v
      sum[(y + 1) * W + (x + 1)] = sum[y * W + (x + 1)] + rowSum
      sqsum[(y + 1) * W + (x + 1)] = sqsum[y * W + (x + 1)] + rowSq
    }
  }
  const half = Math.max(1, Math.floor(window / 2))
  const area = (x0, y0, x1, y1, table) =>
    table[y1 * W + x1] - table[y0 * W + x1] - table[y1 * W + x0] + table[y0 * W + x0]

  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - half)
    const y1 = Math.min(height, y + half + 1)
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - half)
      const x1 = Math.min(width, x + half + 1)
      const count = (x1 - x0) * (y1 - y0)
      const s = area(x0, y0, x1, y1, sum)
      const sq = area(x0, y0, x1, y1, sqsum)
      const mean = s / count
      const variance = Math.max(0, sq / count - mean * mean)
      const std = Math.sqrt(variance)
      const threshold = mean * (1 + k * (std / 128 - 1))
      const p = y * width + x
      const v = gray[p] > threshold ? 255 : 0
      rgba[p * 4] = rgba[p * 4 + 1] = rgba[p * 4 + 2] = v
    }
  }
  return rgba
}

// ── Canvas rendering ────────────────────────────────────────────────────────

function canvasFrom(rgba, width, height) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0)
  return canvas
}

/** Draw at a new size with smoothing — upscaling is what gives OCR glyphs to work with. */
function rescale(canvas, scale) {
  if (scale === 1) return canvas
  const out = document.createElement('canvas')
  out.width = Math.max(1, Math.round(canvas.width * scale))
  out.height = Math.max(1, Math.round(canvas.height * scale))
  const ctx = out.getContext('2d')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(canvas, 0, 0, out.width, out.height)
  return out
}

/**
 * Unsharp mask (3x3 Laplacian sharpen) over an RGBA buffer, in place.
 *
 * The one case the contrast/invert/threshold ladder above does NOT rescue is a
 * MACRO capture of an engraved or debossed marking — a pill imprint, a moulded
 * serial, a stamped expiry. There the glyph is not a different colour from its
 * background; it is the same colour with a shadow, so stretching the histogram
 * stretches the shadow too and thresholding erases it. Sharpening is what turns
 * that low-frequency relief into an edge Tesseract can find.
 *
 * Applied to grayscale OCR candidates and to color user images. Sharpen each
 * RGB channel independently so the filter preserves color instead of copying
 * luminance from the red channel into every channel. Alpha is left untouched.
 */
export function sharpen(rgba, width, height, amount = 1) {
  const copy = new Uint8ClampedArray(rgba)
  const centre = 4 * amount + 1
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = (y * width + x) * 4
      for (let channel = 0; channel < 3; channel++) {
        const v =
          copy[i + channel] * centre -
          amount * (
            copy[i - width * 4 + channel] + copy[i + width * 4 + channel] +
            copy[i - 4 + channel] + copy[i + 4 + channel]
          )
        rgba[i + channel] = v < 0 ? 0 : v > 255 ? 255 : v
      }
    }
  }
  return rgba
}

/**
 * Candidate renderings, best guess first.
 *
 * @param {{rgba, width, height}} img  from imageStats.loadImageData
 * @param {object} analysis            from imageStats.classifyImage
 * @returns {Array<{name, dataUrl, note}>}
 */
export function buildOcrVariants(img, analysis = {}) {
  if (typeof document === 'undefined') return []
  const { width, height } = img
  const variants = []

  // Upscale small images so glyphs reach a height Tesseract was trained on.
  const minEdge = Math.min(width, height)
  const scale = minEdge < TARGET_MIN_EDGE
    ? Math.min(3, TARGET_MIN_EDGE / minEdge, MAX_EDGE / Math.max(width, height))
    : 1

  const push = (name, rgba, note) => {
    try {
      const base = canvasFrom(rgba, width, height)
      variants.push({ name, dataUrl: rescale(base, scale).toDataURL('image/png'), note })
    } catch { /* a tainted or oversized canvas simply yields one fewer variant */ }
  }

  // 1. Grayscale + contrast. Cheap, and enough for most light UI.
  const a = new Uint8ClampedArray(img.rgba)
  stretchContrast(toGrayscale(a))
  push('gray+contrast', a, `grayscale, contrast-stretched, ${scale.toFixed(1)}x`)

  // 2. Inverted, for light-on-dark. This is THE fix for the dark-mode
  // screenshot that produced "10 » | 41 PLEY": Tesseract expects dark ink.
  if (analysis.darkMode) {
    const b = new Uint8ClampedArray(img.rgba)
    stretchContrast(invert(toGrayscale(b)))
    // Inverted goes FIRST when the image is dark — it is not a fallback there,
    // it is the correct rendering.
    variants.unshift({
      name: 'inverted',
      dataUrl: rescale(canvasFrom(b, width, height), scale).toDataURL('image/png'),
      note: `inverted (dark theme), contrast-stretched, ${scale.toFixed(1)}x`,
    })
  }

  // 3. Binarised. Best on noisy or low-contrast captures, worst on photos.
  if (analysis.kind !== 'photo') {
    const c = new Uint8ClampedArray(img.rgba)
    toGrayscale(c)
    if (analysis.darkMode) invert(c)
    stretchContrast(c)
    adaptiveThreshold(c, width, height)
    push('binarised', c, 'locally thresholded (Sauvola)')
  }

  // 4. Sharpened. A photo of a physical object — which is what `photo` means
  // here, and what the pill/barcode/serial questions always produce — is the
  // one kind the other three variants handle worst, because the marking is
  // relief rather than ink. Cheap enough (one 3x3 pass) to always offer.
  if (analysis.kind === 'photo' || analysis.kind === 'document') {
    const d = new Uint8ClampedArray(img.rgba)
    stretchContrast(toGrayscale(d))
    sharpen(d, width, height)
    push('sharpened', d, 'contrast-stretched + unsharp mask (engraved/embossed text)')
  }

  return variants
}

// ── Adaptive Image Enhancement (Auto-Exposure, Dynamic Range & Contrast) ──

/**
 * Adaptively enhance an RGBA buffer in-place to rescue underexposed/dark images,
 * dark-mode screenshots with low contrast, and washed-out captures.
 *
 * Models (such as Nemotron-VL, Claude-Vision, GPT-4o) frequently refuse dark frames
 * with "I can't read the attached image — it's too dark to make out any text or UI elements".
 * This applies a tone-curve (gamma expansion + histogram stretch + edge crisping)
 * only when exposure/contrast requires it, leaving balanced frames untouched.
 *
 * @param {Uint8ClampedArray} rgba
 * @param {number} width
 * @param {number} height
 * @param {object} [opts]
 * @returns {{enhanced: boolean, reason: string, meanBefore?: number, meanAfter?: number, gamma?: number}}
 */
export function adaptiveEnhanceRgba(rgba, width, height, opts = {}) {
  const n = width * height
  if (!n || rgba.length < n * 4) return { enhanced: false, reason: 'empty buffer' }

  const { hist, mean, dark, light } = lumaProfile(rgba)
  const isDark = mean < 112 || dark > 0.38
  const isOverblown = light > 0.75 && mean > 215

  // Calculate 1st and 99th percentiles
  const cutLow = n * 0.015
  const cutHigh = n * 0.015
  let lo = 0
  let hi = 255
  let acc = 0
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= cutLow) { lo = v; break } }
  acc = 0
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= cutHigh) { hi = v; break } }
  const dynamicRange = hi - lo
  const isLowContrast = dynamicRange < 90

  // If already well-exposed and adequate dynamic range, no modification needed
  if (!isDark && !isLowContrast && !isOverblown && !opts.force) {
    return { enhanced: false, reason: 'exposure and dynamic range already optimal', meanBefore: Math.round(mean) }
  }

  // Adaptive gamma: for dark images, gamma < 1.0 lifts deep shadows smoothly
  // without blowing out highlights.
  let gamma = 1.0
  if (isDark) {
    const ratio = Math.max(0.12, mean / 128)
    gamma = Math.min(0.85, Math.max(0.42, Math.pow(ratio, 0.55)))
  } else if (isOverblown) {
    gamma = 1.25 // Slightly pull down blown highlights
  }

  // Build a 256-entry lookup table combining tone-curve lifting + dynamic range expansion
  const span = Math.max(1, hi - lo)
  const lut = new Uint8Array(256)
  for (let v = 0; v < 256; v++) {
    let out = v
    if (isDark) {
      // Lift shadows via power-law gamma expansion
      const norm = v / 255
      const curved = Math.pow(norm, gamma)
      out = Math.round(curved * 255 * (isLowContrast ? 1.12 : 1.0))
    } else if (isLowContrast) {
      // Pure contrast stretch for flat but normal-brightness images
      const norm = Math.max(0, Math.min(1, (v - lo) / span))
      out = Math.round(norm * 255)
    }
    lut[v] = Math.max(0, Math.min(255, out))
  }

  // Apply LUT to RGB channels in place
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = lut[rgba[i]]
    rgba[i + 1] = lut[rgba[i + 1]]
    rgba[i + 2] = lut[rgba[i + 2]]
  }

  // For low-contrast or underexposed text/UI, sharpen edges to maximize legibility
  if ((isDark || isLowContrast) && width >= 4 && height >= 4) {
    sharpen(rgba, width, height, 0.45)
  }

  const meanAfter = Math.round(lumaProfile(rgba).mean)
  const reason = isDark
    ? `rescued underexposed image (mean luma lifted from ${Math.round(mean)} to ${meanAfter}, gamma=${gamma.toFixed(2)})`
    : `boosted low-contrast range (stretched ${dynamicRange}px to full 256)`

  return { enhanced: true, reason, meanBefore: Math.round(mean), meanAfter, gamma }
}

/**
 * Adaptively enhance a canvas in-place.
 * @param {HTMLCanvasElement} canvas
 * @param {object} [opts]
 * @returns {{canvas: HTMLCanvasElement, enhanced: boolean, reason: string}}
 */
export function adaptiveEnhanceCanvas(canvas, opts = {}) {
  if (!canvas || !canvas.width || !canvas.height) {
    return { canvas, enhanced: false, reason: 'invalid canvas' }
  }
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return { canvas, enhanced: false, reason: 'no 2d context' }
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height)
    const res = adaptiveEnhanceRgba(imgData.data, canvas.width, canvas.height, opts)
    if (res.enhanced) {
      ctx.putImageData(imgData, 0, 0)
    }
    return { canvas, ...res }
  } catch (err) {
    return { canvas, enhanced: false, reason: err?.message || String(err) }
  }
}
