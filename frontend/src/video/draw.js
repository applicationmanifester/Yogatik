/**
 * Scene painters — everything is drawn with Canvas2D, once per frame, from the
 * timeline's (scene, t) pair. No DOM, no animation loop: the encoder decides
 * when frames happen, so a 60s video can render in a few seconds.
 */

import { ease, stagger, wrapText, kenBurns, coverFit, shakeOffset, letterbox } from './timeline'
import { cueAt } from './audio'
import { drawAnimation } from './animate'

const px = (n) => `${Math.round(n)}px`
const clamp01 = (v) => Math.min(1, Math.max(0, v))

/** Deterministic per-frame grain value in [0,1) from a frame index + channel. */
function grain01(frame, ch) {
  const x = Math.sin(frame * 12.9898 + ch * 78.233) * 43758.5453
  return x - Math.floor(x)
}

/**
 * How much of `text` is visible at progress `t` for a given reveal mode.
 * 'typewriter' prints characters left to right; anything else shows it whole.
 */
export function revealText(text, t, mode, speed = 1.4) {
  const s = String(text ?? '')
  if (mode === 'typewriter') {
    const n = Math.floor(s.length * clamp01(t * speed))
    return s.slice(0, n)
  }
  return s
}

function fitFont(ctx, text, { max, min, weight, family, maxWidth, maxLines = 3 }) {
  for (let size = max; size >= min; size -= 2) {
    ctx.font = `${weight} ${px(size)} ${family}`
    const lines = wrapText(text, maxWidth, (s) => ctx.measureText(s).width)
    if (lines.length <= maxLines) return { size, lines }
  }
  ctx.font = `${weight} ${px(min)} ${family}`
  return { size: min, lines: wrapText(text, maxWidth, (s) => ctx.measureText(s).width).slice(0, maxLines) }
}

function drawFlyingWords(ctx, lines, t, { x, y, lineHeight, align = 'left' }) {
  const wordLines = lines.map(line => String(line).split(/\s+/).filter(Boolean))
  const totalWords = wordLines.reduce((sum, words) => sum + words.length, 0)
  if (!totalWords) return
  let wordIndex = 0
  const spaceWidth = ctx.measureText(' ').width
  ctx.textAlign = 'left'
  for (const [lineIndex, words] of wordLines.entries()) {
    const widths = words.map(word => ctx.measureText(word).width)
    const lineWidth = widths.reduce((sum, width) => sum + width, 0) + spaceWidth * Math.max(0, words.length - 1)
    let wordX = align === 'center' ? x - lineWidth / 2 : x
    const baseline = y + lineIndex * lineHeight
    words.forEach((word, index) => {
      const progress = ease.out(stagger(t, wordIndex++, totalWords, { span: 0.66, hold: 0.22 }))
      if (progress > 0) {
        ctx.save()
        ctx.globalAlpha *= progress
        ctx.translate(wordX, baseline + (1 - progress) * lineHeight * 0.72)
        const scale = 0.74 + progress * 0.26
        ctx.scale(scale, scale)
        ctx.fillText(word, 0, 0)
        ctx.restore()
      }
      wordX += widths[index] + spaceWidth
    })
  }
}

function background(ctx, W, H, theme, t) {
  const g = ctx.createLinearGradient(0, 0, W, H)
  g.addColorStop(0, theme.bg)
  g.addColorStop(1, theme.bgAlt)
  ctx.fillStyle = g
  ctx.fillRect(0, 0, W, H)

  // A slow accent glow keeps flat colour from looking like a broken player.
  const cx = W * (0.25 + 0.5 * ease.inOut(t))
  const glow = ctx.createRadialGradient(cx, H * 0.15, 0, cx, H * 0.15, Math.max(W, H) * 0.7)
  glow.addColorStop(0, `${theme.accent}22`)
  glow.addColorStop(1, '#00000000')
  ctx.fillStyle = glow
  ctx.fillRect(0, 0, W, H)

  // Secondary drifting orb for subtle depth
  const bx = W * (0.78 - 0.25 * ease.inOut(t))
  const by = H * (0.75 + 0.08 * Math.sin(t * Math.PI))
  const orb = ctx.createRadialGradient(bx, by, 0, bx, by, Math.max(W, H) * 0.45)
  orb.addColorStop(0, `${theme.accent2}1a`)
  orb.addColorStop(1, '#00000000')
  ctx.fillStyle = orb
  ctx.fillRect(0, 0, W, H)

  // Faint geometric corner ring
  ctx.strokeStyle = `${theme.dim}0d`
  ctx.lineWidth = Math.max(1, Math.min(W, H) * 0.002)
  ctx.beginPath()
  ctx.arc(W * 0.92, H * 0.12, Math.min(W, H) * (0.18 + 0.02 * Math.sin(t * Math.PI)), 0, Math.PI * 2)
  ctx.stroke()
}

function drawTitle(ctx, scene, t, { W, H, theme }) {
  const S = Math.min(W, H)
  const pad = W * 0.1
  const rise = (1 - ease.out(Math.min(1, t * 3))) * H * 0.04

  const { size, lines } = fitFont(ctx, scene.text || '', {
    max: S * 0.13, min: S * 0.055, weight: '700', family: theme.font, maxWidth: W - pad * 2, maxLines: 3,
  })
  const lh = size * 1.18
  const subSize = size * 0.36
  const blockH = lines.length * lh + (scene.subtitle ? subSize * 2 : 0)
  let y = (H - blockH) / 2 + size * 0.8 + rise

  ctx.textAlign = 'center'
  // Gradient fill + soft accent glow so the title reads as designed, not painted.
  const grad = ctx.createLinearGradient(0, y - size, 0, y + lines.length * lh)
  grad.addColorStop(0, theme.fg)
  grad.addColorStop(1, theme.accent)
  ctx.fillStyle = grad
  ctx.shadowColor = `${theme.accent}66`
  ctx.shadowBlur = S * 0.02
  ctx.font = `700 ${px(size)} ${theme.font}`
  if (scene.reveal === 'word-flight') {
    drawFlyingWords(ctx, lines, t, { x: W / 2, y, lineHeight: lh, align: 'center' })
    y += lines.length * lh
  } else {
    const budget = scene.reveal === 'typewriter' ? Math.floor(String(scene.text || '').length * clamp01(t * 1.4)) : Infinity
    let used = 0
    for (const line of lines) {
      if (used >= budget) break
      const shown = scene.reveal === 'typewriter' ? line.slice(0, Math.max(0, budget - used)) : line
      ctx.fillText(shown, W / 2, y)
      used += line.length + 1
      y += lh
    }
  }
  ctx.shadowBlur = 0

  if (scene.subtitle) {
    const sub = fitFont(ctx, scene.subtitle, {
      max: subSize, min: Math.max(14, S * 0.028), weight: '400', family: theme.font, maxWidth: W - pad * 2, maxLines: 2,
    })
    ctx.fillStyle = theme.dim
    ctx.font = `400 ${px(sub.size)} ${theme.font}`
    let sy = y + sub.size * 0.6
    for (const line of sub.lines) { ctx.fillText(line, W / 2, sy); sy += sub.size * 1.25 }
  }

  // Accent rule that draws itself in.
  const w = W * 0.18 * ease.out(Math.min(1, t * 2.5))
  ctx.fillStyle = theme.accent
  ctx.fillRect((W - w) / 2, (H - blockH) / 2 - size * 0.6, w, Math.max(3, S * 0.006))
}

function drawText(ctx, scene, t, { W, H, theme }) {
  const S = Math.min(W, H)
  const pad = W * 0.09
  let y = H * 0.22

  if (scene.heading) {
    const { size, lines } = fitFont(ctx, scene.heading, {
      max: S * 0.09, min: S * 0.048, weight: '700', family: theme.font, maxWidth: W - pad * 2, maxLines: 2,
    })
    ctx.textAlign = 'left'
    ctx.fillStyle = theme.fg
    ctx.shadowColor = `${theme.accent}55`
    ctx.shadowBlur = S * 0.012
    ctx.font = `700 ${px(size)} ${theme.font}`
    if (scene.reveal === 'word-flight') {
      drawFlyingWords(ctx, lines, t, { x: pad, y, lineHeight: size * 1.2 })
      y += lines.length * size * 1.2
    } else {
      const budget = scene.reveal === 'typewriter' ? Math.floor(String(scene.heading).length * clamp01(t * 1.4)) : Infinity
      let used = 0
      for (const line of lines) {
        if (used >= budget) break
        const shown = scene.reveal === 'typewriter' ? line.slice(0, Math.max(0, budget - used)) : line
        ctx.fillText(shown, pad, y)
        used += line.length + 1
        y += size * 1.2
      }
    }
    ctx.shadowBlur = 0
    ctx.fillStyle = theme.accent
    ctx.fillRect(pad, y - size * 0.5, W * 0.12, Math.max(3, S * 0.005))
    y += size * 0.5
  }

  const items = (Array.isArray(scene.bullets) ? scene.bullets : String(scene.text || '').split('\n'))
    .map(s => String(s).trim()).filter(Boolean)
  const wordReveal = scene.reveal === 'word'
  const flyingWords = scene.reveal === 'word-flight'
  const cardStack = scene.shot_effect === 'card-stack'

  const bodySize = Math.min(S * 0.058, (H * 0.62 - (y - H * 0.22)) / Math.max(items.length, 1) * 0.55)
  ctx.font = `400 ${px(bodySize)} ${theme.font}`

  items.forEach((item, i) => {
    const p = ease.out(stagger(t, i, items.length))
    let shown = item
    if (wordReveal) {
      const words = item.split(/\s+/)
      const ip = clamp01((t - i * (0.6 / Math.max(1, items.length))) / 0.35)
      shown = words.slice(0, Math.ceil(words.length * ip)).join(' ')
    }
    const textPad = cardStack ? bodySize * 0.65 : bodySize * 1.4
    const fullLines = wrapText(item, W - pad * 2 - textPad - bodySize * 0.3, (s) => ctx.measureText(s).width)
    const lines = flyingWords
      ? fullLines
      : wrapText(shown, W - pad * 2 - textPad - bodySize * 0.3, (s) => ctx.measureText(s).width)
    const rowHeight = Math.max(bodySize * 1.28, fullLines.length * bodySize * 1.28)
    const rowY = y

    if (p > 0) {
      ctx.save()
      ctx.globalAlpha *= p
      const dx = (1 - p) * W * (cardStack ? 0.035 : 0.02)
      if (cardStack) {
        const cardY = rowY - bodySize * 0.42 + (1 - p) * bodySize * 0.35
        const cardH = rowHeight + bodySize * 0.42
        const cardX = pad + dx
        const cardW = W - pad * 2
        ctx.fillStyle = theme.bgAlt
        ctx.strokeStyle = `${theme.accent}66`
        ctx.lineWidth = Math.max(1, S * 0.002)
        ctx.beginPath()
        if (ctx.roundRect) ctx.roundRect(cardX, cardY, cardW, cardH, Math.min(bodySize * 0.32, S * 0.025))
        else ctx.rect(cardX, cardY, cardW, cardH)
        ctx.fill()
        ctx.stroke()
        ctx.fillStyle = theme.accent
        ctx.fillRect(cardX, cardY + bodySize * 0.14, Math.max(3, S * 0.006), cardH - bodySize * 0.28)
      } else {
        ctx.fillStyle = theme.accent
        ctx.beginPath()
        ctx.arc(pad + bodySize * 0.35 + dx, y - bodySize * 0.3, bodySize * 0.16, 0, Math.PI * 2)
        ctx.fill()
      }

      ctx.fillStyle = theme.fg
      const textX = pad + textPad + dx
      if (flyingWords) {
        drawFlyingWords(ctx, lines, t, { x: textX, y: rowY, lineHeight: bodySize * 1.28 })
      } else {
        lines.forEach((line, lineIndex) => ctx.fillText(line, textX, rowY + lineIndex * bodySize * 1.28))
      }
      ctx.restore()
    }
    y = rowY + rowHeight + bodySize * 0.45
  })
}

function drawImage(ctx, scene, t, { W, H, theme }) {
  const img = scene._image
  if (img) {
    const box = coverFit(img.width, img.height, W, H, kenBurns(t, scene.motion))
    ctx.drawImage(img, box.x, box.y, box.w, box.h)
  } else {
    background(ctx, W, H, theme, t)
    const S = Math.min(W, H)
    ctx.strokeStyle = `${theme.dim}26`
    ctx.lineWidth = Math.max(2, S * 0.004)
    ctx.strokeRect(W * 0.15, H * 0.2, W * 0.7, H * 0.55)
  }

  if (scene.caption) {
    const S = Math.min(W, H)
    const size = S * 0.048
    const band = size * 3
    const g = ctx.createLinearGradient(0, H - band, 0, H)
    g.addColorStop(0, '#00000000')
    g.addColorStop(1, '#000000d9')
    ctx.fillStyle = g
    ctx.fillRect(0, H - band, W, band)

    ctx.font = `500 ${px(size)} ${theme.font}`
    ctx.textAlign = 'center'
    ctx.fillStyle = theme.fg
    const lines = wrapText(scene.caption, W * 0.84, (s) => ctx.measureText(s).width).slice(0, 2)
    let y = H - band * 0.42
    for (const line of lines) { ctx.fillText(line, W / 2, y); y += size * 1.25 }
  }
}

function drawBars(ctx, scene, t, { W, H, theme }) {
  const S = Math.min(W, H)
  const data = scene.data.slice(0, 12).map(d => ({
    label: String(d.label ?? ''),
    value: Number(d.value) || 0,
  }))
  const max = Math.max(...data.map(d => Math.abs(d.value)), 1)
  const pad = W * 0.09
  const top = H * (scene.heading ? 0.3 : 0.2)
  const bottom = H * 0.82
  const plotH = bottom - top
  const slot = (W - pad * 2) / data.length
  const barW = slot * 0.56

  if (scene.heading) {
    ctx.textAlign = 'left'
    ctx.fillStyle = theme.fg
    const size = S * 0.075
    ctx.font = `700 ${px(size)} ${theme.font}`
    ctx.fillText(scene.heading, pad, H * 0.18)
  }

  ctx.strokeStyle = `${theme.dim}44`
  ctx.lineWidth = Math.max(1, S * 0.002)
  ctx.beginPath()
  ctx.moveTo(pad, bottom)
  ctx.lineTo(W - pad, bottom)
  ctx.stroke()

  const labelSize = Math.min(S * 0.038, slot * 0.28)
  data.forEach((d, i) => {
    const p = ease.out(stagger(t, i, data.length, { span: 0.5, hold: 0.35 }))
    const h = (Math.abs(d.value) / max) * plotH * 0.92 * p
    const x = pad + slot * i + (slot - barW) / 2

    const g = ctx.createLinearGradient(0, bottom - h, 0, bottom)
    g.addColorStop(0, theme.accent)
    g.addColorStop(1, theme.accent2)
    ctx.fillStyle = g
    const r = Math.min(barW * 0.18, h)
    ctx.beginPath()
    ctx.roundRect?.(x, bottom - h, barW, h, [r, r, 0, 0])
    if (ctx.roundRect) ctx.fill()
    else ctx.fillRect(x, bottom - h, barW, h)

    ctx.textAlign = 'center'
    ctx.font = `600 ${px(labelSize)} ${theme.font}`
    ctx.fillStyle = theme.fg
    if (p > 0.15) ctx.fillText(String(d.value), x + barW / 2, bottom - h - labelSize * 0.5)
    ctx.fillStyle = theme.dim
    ctx.font = `400 ${px(labelSize)} ${theme.font}`
    ctx.fillText(d.label, x + barW / 2, bottom + labelSize * 1.5)
  })
}

function drawQuote(ctx, scene, t, { W, H, theme }) {
  const S = Math.min(W, H)
  const pad = W * 0.12
  const text = scene.quote || scene.text || ''
  const author = scene.author || scene.subtitle || ''

  const p = ease.out(Math.min(1, t * 2.2))
  ctx.globalAlpha = p

  // Elegant large quotation mark background icon
  ctx.fillStyle = `${theme.accent}1f`
  ctx.font = `italic 900 ${px(S * 0.38)} serif`
  ctx.textAlign = 'left'
  ctx.fillText('“', pad - W * 0.04, H * 0.38)

  const { size, lines } = fitFont(ctx, `"${text}"`, {
    max: S * 0.08, min: S * 0.042, weight: '500', family: theme.font, maxWidth: W - pad * 2, maxLines: 4,
  })
  const lh = size * 1.3
  let y = H * 0.4 - (lines.length * lh) / 2 + size

  ctx.textAlign = 'center'
  ctx.fillStyle = theme.fg
  ctx.font = `500 italic ${px(size)} ${theme.font}`
  for (const line of lines) { ctx.fillText(line, W / 2, y); y += lh }

  if (author) {
    y += size * 0.4
    ctx.fillStyle = theme.accent
    ctx.font = `600 ${px(size * 0.48)} ${theme.font}`
    ctx.fillText(`— ${author}`, W / 2, y)
  }
  ctx.globalAlpha = 1
}

function drawMetric(ctx, scene, t, { W, H, theme }) {
  const S = Math.min(W, H)
  const metric = scene.metric || scene.heading || scene.text || '100%'
  const label = scene.label || scene.subtitle || scene.caption || ''
  const p = ease.out(Math.min(1, t * 2.5))

  ctx.textAlign = 'center'
  const metricSize = S * 0.22
  const labelSize = S * 0.055

  // Metric value with glowing accent
  ctx.globalAlpha = p
  ctx.fillStyle = theme.accent
  ctx.font = `800 ${px(metricSize)} ${theme.font}`
  ctx.fillText(metric, W / 2, H * 0.5)

  // Label card
  if (label) {
    ctx.fillStyle = theme.fg
    ctx.font = `500 ${px(labelSize)} ${theme.font}`
    ctx.fillText(label, W / 2, H * 0.5 + labelSize * 1.6)
  }

  // Accent underline
  const barW = W * 0.16 * p
  ctx.fillStyle = theme.accent2
  ctx.fillRect((W - barW) / 2, H * 0.5 + labelSize * 2.2, barW, Math.max(3, S * 0.006))
  ctx.globalAlpha = 1
}

/**
 * Burnt-in subtitles for the narration. The MP4 carries no subtitle track, and
 * a spoken video with no on-screen text is unusable muted or deaf.
 */
function drawSubtitle(ctx, scene, t, { W, H, theme }) {
  const cue = cueAt(scene._cues, t * scene.seconds)
  if (!cue?.text) return

  const S = Math.min(W, H)
  const size = Math.max(16, S * 0.045)
  ctx.font = `500 ${px(size)} ${theme.font}`
  const lines = wrapText(cue.text, W * 0.8, (s) => ctx.measureText(s).width).slice(0, 3)
  const boxH = lines.length * size * 1.3 + size * 0.7
  const bottom = scene.type === 'animation' && (scene.actors || []).some(a => a.lipsync) ? H * 0.82 : H * 0.955
  const top = bottom - boxH

  ctx.fillStyle = '#000000bf'
  const w = Math.min(W * 0.88, Math.max(...lines.map(l => ctx.measureText(l).width)) + size * 1.4)
  const x = (W - w) / 2
  if (ctx.roundRect) {
    ctx.beginPath()
    ctx.roundRect(x, top, w, boxH, size * 0.35)
    ctx.fill()
    ctx.strokeStyle = '#ffffff22'
    ctx.lineWidth = 1
    ctx.stroke()
  } else ctx.fillRect(x, top, w, boxH)

  ctx.textAlign = 'center'
  ctx.fillStyle = theme.fg
  let y = top + size * 1.15
  for (const line of lines) { ctx.fillText(line, W / 2, y); y += size * 1.3 }
}

function drawSplit(ctx, scene, t, { W, H, theme }) {
  const S = Math.min(W, H)
  const pad = W * 0.06
  const imgRight = scene.align === 'right'
  const mediaW = W * 0.42
  const mediaH = H * 0.68
  const mediaX = imgRight ? W - pad - mediaW : pad
  const mediaY = (H - mediaH) / 2
  const textX = imgRight ? pad : pad + mediaW + W * 0.05
  const textW = W - pad * 2 - mediaW - W * 0.05

  // Image panel with rounded clip and Ken Burns motion
  const imgP = ease.out(Math.min(1, t * 2.8))
  ctx.save()
  ctx.globalAlpha = imgP
  const radius = Math.max(10, S * 0.025)
  if (ctx.roundRect) {
    ctx.beginPath()
    ctx.roundRect(mediaX, mediaY, mediaW, mediaH, radius)
    ctx.clip()
  }
  const img = scene._image
  if (img) {
    const box = coverFit(img.width, img.height, mediaW, mediaH, kenBurns(t, scene.motion || 'in'))
    ctx.drawImage(img, mediaX + box.x, mediaY + box.y, box.w, box.h)
  } else {
    const g = ctx.createLinearGradient(mediaX, mediaY, mediaX + mediaW, mediaY + mediaH)
    g.addColorStop(0, `${theme.accent}33`)
    g.addColorStop(1, `${theme.accent2}33`)
    ctx.fillStyle = g
    ctx.fillRect(mediaX, mediaY, mediaW, mediaH)
  }
  ctx.restore()

  // Text column
  let y = H * 0.24
  if (scene.heading) {
    const { size, lines } = fitFont(ctx, scene.heading, {
      max: S * 0.075, min: S * 0.042, weight: '700', family: theme.font, maxWidth: textW, maxLines: 2,
    })
    ctx.textAlign = 'left'
    ctx.fillStyle = theme.fg
    ctx.font = `700 ${px(size)} ${theme.font}`
    for (const line of lines) { ctx.fillText(line, textX, y); y += size * 1.2 }
    ctx.fillStyle = theme.accent
    ctx.fillRect(textX, y - size * 0.45, Math.min(textW * 0.35, W * 0.1), Math.max(3, S * 0.005))
    y += size * 0.5
  }

  const items = (Array.isArray(scene.bullets) ? scene.bullets : String(scene.text || '').split('\n'))
    .map(s => String(s).trim()).filter(Boolean).slice(0, 5)
  const bodySize = Math.min(S * 0.048, (H * 0.65 - (y - H * 0.24)) / Math.max(items.length, 1) * 0.58)
  ctx.font = `400 ${px(bodySize)} ${theme.font}`
  ctx.textAlign = 'left'

  items.forEach((item, i) => {
    const p = ease.out(stagger(t, i, items.length))
    if (p <= 0) return
    ctx.globalAlpha = p
    const dx = (1 - p) * W * 0.018
    const lines = wrapText(item, textW - bodySize * 1.4, (s) => ctx.measureText(s).width)

    ctx.fillStyle = theme.accent
    ctx.beginPath()
    ctx.arc(textX + bodySize * 0.35 + dx, y - bodySize * 0.3, bodySize * 0.15, 0, Math.PI * 2)
    ctx.fill()

    ctx.fillStyle = theme.fg
    for (const line of lines) {
      ctx.fillText(line, textX + bodySize * 1.2 + dx, y)
      y += bodySize * 1.28
    }
    y += bodySize * 0.4
    ctx.globalAlpha = 1
  })
}

function drawSteps(ctx, scene, t, { W, H, theme }) {
  const S = Math.min(W, H)
  const pad = W * 0.09
  let topY = H * 0.2

  if (scene.heading) {
    const { size, lines } = fitFont(ctx, scene.heading, {
      max: S * 0.08, min: S * 0.045, weight: '700', family: theme.font, maxWidth: W - pad * 2, maxLines: 2,
    })
    ctx.textAlign = 'left'
    ctx.fillStyle = theme.fg
    ctx.font = `700 ${px(size)} ${theme.font}`
    for (const line of lines) { ctx.fillText(line, pad, topY); topY += size * 1.2 }
    topY += size * 0.3
  }

  const items = (Array.isArray(scene.steps) ? scene.steps : (Array.isArray(scene.bullets) ? scene.bullets : String(scene.text || '').split('\n')))
    .map(s => String(s).trim()).filter(Boolean).slice(0, 5)
  if (!items.length) return

  const availH = H * 0.84 - topY
  const rowH = availH / items.length
  const badgeR = Math.min(S * 0.036, rowH * 0.32)
  const lineX = pad + badgeR

  // Animated vertical connector line
  if (items.length > 1) {
    const lineStart = topY + badgeR
    const lineEnd = topY + rowH * (items.length - 1) + badgeR
    const prog = ease.out(Math.min(1, t * 1.6))
    ctx.strokeStyle = `${theme.accent}55`
    ctx.lineWidth = Math.max(2, S * 0.004)
    ctx.beginPath()
    ctx.moveTo(lineX, lineStart)
    ctx.lineTo(lineX, lineStart + (lineEnd - lineStart) * prog)
    ctx.stroke()
  }

  const textSize = Math.min(S * 0.048, rowH * 0.45)
  items.forEach((step, i) => {
    const p = ease.out(stagger(t, i, items.length))
    if (p <= 0) return
    ctx.globalAlpha = p
    const cy = topY + rowH * i + badgeR
    const dx = (1 - p) * W * 0.02

    // Numbered circle badge
    ctx.fillStyle = theme.accent
    ctx.beginPath()
    ctx.arc(lineX + dx, cy, badgeR, 0, Math.PI * 2)
    ctx.fill()

    ctx.textAlign = 'center'
    ctx.fillStyle = '#ffffff'
    ctx.font = `700 ${px(badgeR * 1.05)} ${theme.font}`
    ctx.fillText(String(i + 1), lineX + dx, cy + badgeR * 0.36)

    // Step label
    ctx.textAlign = 'left'
    ctx.fillStyle = theme.fg
    ctx.font = `500 ${px(textSize)} ${theme.font}`
    const lines = wrapText(step, W - pad * 2 - badgeR * 2.8, (s) => ctx.measureText(s).width).slice(0, 2)
    let ty = cy + textSize * 0.35 - ((lines.length - 1) * textSize * 0.6)
    for (const line of lines) {
      ctx.fillText(line, lineX + badgeR * 1.8 + dx, ty)
      ty += textSize * 1.25
    }
    ctx.globalAlpha = 1
  })
}

const PAINTERS = {
  title: drawTitle,
  outro: drawTitle,
  text: drawText,
  image: drawImage,
  split: drawSplit,
  steps: drawSteps,
  animation: drawAnimation,
  bars: drawBars,
  quote: drawQuote,
  metric: drawMetric,
}

/** Detect if a scene is fully static (no time-varying content). */
function isStaticScene(scene) {
  const staticTypes = ['title', 'outro', 'text', 'quote', 'metric', 'bars', 'steps']
  if (!staticTypes.includes(scene.type)) return false
  // Check for any animation-inducing properties
  if (scene.reveal === 'typewriter' || scene.reveal === 'word-flight') return false
  if (scene.shot_effect && ['spotlight-sweep', 'card-stack', 'flying-words', 'exploded-view'].includes(scene.shot_effect)) return false
  if (scene.motion && scene.motion !== 'none') return false
  if (scene.particles) return false
  if (scene.shake) return false
  if (scene._image && scene.motion && scene.motion !== 'none') return false // Ken Burns on image
  if (scene._motionFrame) return false // Has generated motion
  if (scene.actors?.some(a => a.keyframes?.length || a.physics || a.orbit || a.bob || a.spin || a.pulse || a.trail || a.lipsync)) return false
  return true
}

/** Get or create a cached bitmap for a static scene. */
async function getStaticSceneBitmap(scene, spec, t, mouth, group) {
  const W = spec.width, H = spec.height
  // Create cache key based on scene content (not time)
  const cacheKey = `${scene.type}:${scene.reveal}:${scene.shot_effect}:${scene.motion}:${JSON.stringify(scene.text || scene.heading || scene.bullets || scene.quote || scene.data || scene.steps || scene.metric || {})}:${scene.actors?.length || 0}`
  
  if (!scene._staticBitmapCache) scene._staticBitmapCache = new Map()
  
  let cached = scene._staticBitmapCache.get(cacheKey)
  if (cached) return cached

  // Render to offscreen canvas
  const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(W, H) : document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const offCtx = canvas.getContext('2d')
  
  if (scene.type !== 'image' && scene.type !== 'animation') background(offCtx, W, H, spec.theme, t)
  ;(PAINTERS[scene.type] || drawText)(offCtx, scene, t, { W, H, theme: spec.theme, style: spec.style, mouth })
  if (scene.shot_effect === 'spotlight-sweep') {
    const S = Math.min(W, H)
    const progress = ease.inOut(clamp01(t))
    const x = -S * 0.28 + (W + S * 0.56) * progress
    const y = H * 0.38
    const radius = S * 0.48
    const glow = offCtx.createRadialGradient(x, y, S * 0.015, x, y, radius)
    glow.addColorStop(0, 'rgba(255, 244, 205, 0.2)')
    glow.addColorStop(0.28, 'rgba(255, 222, 150, 0.09)')
    glow.addColorStop(1, 'rgba(255, 210, 130, 0)')
    offCtx.save()
    offCtx.globalCompositeOperation = 'screen'
    offCtx.fillStyle = glow
    offCtx.fillRect(0, 0, W, H)
    offCtx.restore()
  }
  if (group) group.paint(offCtx, scene.startFrame / spec.fps + t * scene.seconds, spec.theme)
  if (scene._cues?.length) drawSubtitle(offCtx, scene, t, { W, H, theme: spec.theme })

  cached = canvas
  scene._staticBitmapCache.set(cacheKey, cached)
  // Limit cache size
  if (scene._staticBitmapCache.size > 3) {
    const firstKey = scene._staticBitmapCache.keys().next().value
    scene._staticBitmapCache.delete(firstKey)
  }
  return cached
}

async function paintSceneLayer(ctx, spec, scene, t, mouth, group) {
  const { width: W, height: H, theme, style } = spec
  
  // Static scene optimization: cache and reuse bitmap
  if (isStaticScene(scene)) {
    const bitmap = await getStaticSceneBitmap(scene, spec, t, mouth, group)
    ctx.drawImage(bitmap, 0, 0)
    return
  }
  
  if (scene.type !== 'image' && scene.type !== 'animation') background(ctx, W, H, theme, t)
  ;(PAINTERS[scene.type] || drawText)(ctx, scene, t, { W, H, theme, style, mouth })
  if (scene.shot_effect === 'spotlight-sweep') {
    const S = Math.min(W, H)
    const progress = ease.inOut(clamp01(t))
    const x = -S * 0.28 + (W + S * 0.56) * progress
    const y = H * 0.38
    const radius = S * 0.48
    const glow = ctx.createRadialGradient(x, y, S * 0.015, x, y, radius)
    glow.addColorStop(0, 'rgba(255, 244, 205, 0.2)')
    glow.addColorStop(0.28, 'rgba(255, 222, 150, 0.09)')
    glow.addColorStop(1, 'rgba(255, 210, 130, 0)')
    ctx.save()
    ctx.globalCompositeOperation = 'screen'
    ctx.fillStyle = glow
    ctx.fillRect(0, 0, W, H)
    ctx.restore()
  }
  if (group) group.paint(ctx, scene.startFrame / spec.fps + t * scene.seconds, theme)
  if (scene._cues?.length) drawSubtitle(ctx, scene, t, { W, H, theme })
}

/**
 * Cinematic finish: a colour grade wash, a soft vignette and optional film
 * grain. All cheap, all deterministic (grain keyed on the frame index).
 */
/**
 * Cinematic post-processing stack applied to every painted frame.
 * Order: color grade -> vignette -> chromatic aberration -> film grain -> motion blur.
 */
function applyPostFx(ctx, spec, W, H, frame) {
  const { theme } = spec
  const grade = spec.grade || {}

  // ── 1. Color grade (LUT-style channel curves + tint overlay) ──
  if (grade.tint || grade.rCurve || grade.gCurve || grade.bCurve) {
    ctx.save()
    if (grade.tint) {
      ctx.globalAlpha = Math.min(0.5, Math.max(0, grade.alpha ?? 0.12))
      ctx.fillStyle = grade.tint
      ctx.fillRect(0, 0, W, H)
    }
    if (grade.rCurve || grade.gCurve || grade.bCurve) {
      // Per-channel curve remap via getImageData/putImageData for filmic LUT look.
      const id = ctx.getImageData(0, 0, W, H)
      const d = id.data
      const rFn = grade.rCurve ? buildCurveFn(grade.rCurve) : null
      const gFn = grade.gCurve ? buildCurveFn(grade.gCurve) : null
      const bFn = grade.bCurve ? buildCurveFn(grade.bCurve) : null
      for (let i = 0; i < d.length; i += 4) {
        if (rFn) d[i]     = rFn(d[i])
        if (gFn) d[i + 1] = gFn(d[i + 1])
        if (bFn) d[i + 2] = bFn(d[i + 2])
      }
      ctx.putImageData(id, 0, 0)
    }
    ctx.restore()
  }

  // ── 2. Vignette (configurable strength/shape) ──
  if (spec.vignette) {
    const S = Math.min(W, H)
    const strength = spec.vignetteStrength ?? 0.45
    const g = ctx.createRadialGradient(
      W / 2, H / 2, S * (spec.vignetteInner ?? 0.35),
      W / 2, H / 2, Math.max(W, H) * (spec.vignetteOuter ?? 0.85)
    )
    g.addColorStop(0, 'rgba(0,0,0,0)')
    g.addColorStop(1, `rgba(0,0,0,${strength})`)
    ctx.fillStyle = g
    ctx.fillRect(0, 0, W, H)
  }

  // ── 3. Chromatic aberration (RGB channel offset at edges) ──
  if (spec.chromaAberration) {
    const strength = spec.chromaAberrationStrength ?? 8
    const source = ctx.getImageData(0, 0, W, H)
    const shifted = ctx.createImageData(W, H)
    const src = source.data
    const dst = shifted.data
    const offset = Math.max(0, Math.round(strength * 0.4))
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4
        const redX = Math.min(W - 1, x + offset)
        const redY = Math.min(H - 1, y + offset)
        const blueX = Math.max(0, x - offset)
        const blueY = Math.max(0, y - offset)
        dst[i] = src[(redY * W + redX) * 4]
        dst[i + 1] = src[i + 1]
        dst[i + 2] = src[(blueY * W + blueX) * 4 + 2]
        dst[i + 3] = src[i + 3]
      }
    }
    ctx.putImageData(shifted, 0, 0)
  }

  // ── 4. Film grain (temporal animated noise) ──
  if (spec.filmGrain || spec.grain) {
    const density = spec.filmGrainDensity ?? 900
    const mono = spec.filmGrainMono ?? false
    const grainAlpha = spec.filmGrainAlpha ?? 0.06
    ctx.save()
    ctx.globalAlpha = grainAlpha
    for (let i = 0; i < density; i++) {
      const gx = grain01(frame * 17 + i * 3 + 1) * W
      const gy = grain01(frame * 23 + i * 3 + 2) * H
      let color
      if (mono) {
        const v = Math.round(grain01(frame * 31 + i * 5) * 255)
        color = `rgb(${v},${v},${v})`
      } else {
        const r = Math.round(grain01(frame * 71 + i * 3) * 255)
        const g = Math.round(grain01(frame * 113 + i * 7) * 255)
        const b = Math.round(grain01(frame * 137 + i * 11) * 255)
        color = `rgb(${r},${g},${b})`
      }
      ctx.fillStyle = color
      const size = 1.25 + grain01(frame * 151 + i * 13) * 1.25
      ctx.fillRect(gx, gy, size, size)
    }
    ctx.restore()
  }

  // ── 5. Motion blur (frame accumulation / temporal smear) ──
  if (spec.motionBlur && spec._motionBlurCanvas) {
    const amount = spec.motionBlurStrength ?? 0.35
    ctx.save()
    ctx.globalAlpha = amount
    ctx.drawImage(spec._motionBlurCanvas, 0, 0)
    ctx.restore()
  }
}

/** Build a piecewise-linear curve function from a curve spec like "0/0 0.5/0.75 1/1". */
function buildCurveFn(specStr) {
  const rawPoints = specStr.trim().split(/\s+/).map(p => p.split('/').map(Number))
  const scale = rawPoints.some(([x, y]) => Math.abs(x) > 1 || Math.abs(y) > 1) ? 255 : 1
  const points = rawPoints.map(([x, y]) => ({ x: x / scale, y: y / scale }))
  return (v) => {
    const x = v / 255
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i]
      if (x >= a.x && x <= b.x) {
        const t = (x - a.x) / (b.x - a.x)
        return Math.max(0, Math.min(255, Math.round((a.y + t * (b.y - a.y)) * 255)))
      }
    }
    return v
  }
}

/** Motion-blur accumulator: snapshot current frame into spec._prevFrameCanvas for next frame's smear trail. */
export function captureMotionBlurFrame(ctx, spec, W, H) {
  if (!spec.motionBlur) return
  if (!spec._motionBlurCanvas || spec._motionBlurCanvas.width !== W || spec._motionBlurCanvas.height !== H) {
    const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(W, H) : document.createElement('canvas')
    canvas.width = W
    canvas.height = H
    spec._motionBlurCanvas = canvas
    spec._motionBlurCtx = canvas.getContext('2d')
  }
  spec._motionBlurCtx.drawImage(ctx.canvas, 0, 0)
}

function getTransitionCtx(spec, W, H) {
  if (spec._transitionCtx && spec._transitionCanvas?.width === W && spec._transitionCanvas?.height === H) {
    return spec._transitionCtx
  }
  let canvas = null
  if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(W, H)
  else if (typeof document !== 'undefined') {
    canvas = document.createElement('canvas')
    canvas.width = W
    canvas.height = H
  }
  if (!canvas) return null
  spec._transitionCanvas = canvas
  spec._transitionCtx = canvas.getContext('2d', { alpha: false })
  return spec._transitionCtx
}

/** Paint one frame of the whole video. */
export async function paintFrame(ctx, spec, { scene, t, alpha, prev }, mouth, group) {
  const { width: W, height: H, theme } = spec

  // ── Letterbox / pillarbox for cinema aspect ratios ──
  if (spec.letterbox) {
    const sourceAR = spec.letterboxRatio ?? W / H
    const box = letterbox(ctx, W, H, sourceAR) // fills black bars, clears content area
    ctx.save()
    ctx.translate(box.x, box.y)
    ctx.scale(box.w / W, box.h / H)
    // content area is already cleared by letterbox — draw directly into it
  } else {
    ctx.save()
    ctx.clearRect(0, 0, W, H)
    ctx.fillStyle = theme.bg
    ctx.fillRect(0, 0, W, H)
  }

  ctx.textBaseline = 'alphabetic'

  // Camera shake applies to the scene composite only, so the post-FX and the
  // progress bar stay rock steady.
  const shake = scene.shake ? shakeOffset(t, scene.shake) : { dx: 0, dy: 0 }
  ctx.save()
  if (shake.dx || shake.dy) ctx.translate(shake.dx * W, shake.dy * H)

  if (mouth && scene.type === 'animation') scene._mouthState = mouth
  if (prev && alpha < 1) {
    const tCtx = getTransitionCtx(spec, W, H)
    if (tCtx) {
      // Preserve the last-seen mouth pose when crossfading from the prior
      // narrated scene so lip-sync does not disappear for a frame.
      await paintSceneLayer(ctx, spec, prev.scene, prev.t, prev.scene._mouthState || null)
      tCtx.save()
      tCtx.clearRect(0, 0, W, H)
      tCtx.textBaseline = 'alphabetic'
      tCtx.translate(shake.dx * W, shake.dy * H)
      await paintSceneLayer(tCtx, spec, scene, t, mouth, group)
      tCtx.restore()

      const tr = scene.transition || spec.transition || 'fade'
      const p = ease.out(alpha)
      if (tr === 'slide-left') {
        ctx.drawImage(spec._transitionCanvas, W * (1 - p), 0)
      } else if (tr === 'slide-up') {
        ctx.drawImage(spec._transitionCanvas, 0, H * (1 - p))
      } else if (tr === 'wipe') {
        ctx.save()
        ctx.beginPath()
        ctx.rect(0, 0, W * p, H)
        ctx.clip()
        ctx.drawImage(spec._transitionCanvas, 0, 0)
        ctx.restore()
      } else if (tr === 'circle-wipe') {
        ctx.save()
        ctx.beginPath()
        ctx.arc(W / 2, H / 2, Math.hypot(W, H) * 0.5 * p, 0, Math.PI * 2)
        ctx.clip()
        ctx.drawImage(spec._transitionCanvas, 0, 0)
        ctx.restore()
      } else if (tr === 'glitch') {
        const slices = 6
        for (let s = 0; s < slices; s++) {
          const sy = (s / slices) * H
          const off = (grain01(Math.round(alpha * 30), s) - 0.5) * W * 0.12 * (1 - p)
          ctx.drawImage(spec._transitionCanvas, 0, sy, W, H / slices, off, sy, W, H / slices)
        }
      } else if (tr === 'zoom') {
        const s = 0.85 + 0.15 * p
        ctx.save()
        ctx.globalAlpha = alpha
        ctx.translate(W / 2, H / 2)
        ctx.scale(s, s)
        ctx.drawImage(spec._transitionCanvas, -W / 2, -H / 2)
        ctx.restore()
      } else {
        ctx.globalAlpha = alpha
        ctx.drawImage(spec._transitionCanvas, 0, 0)
        ctx.globalAlpha = 1
      }
      if (tr === 'glitch') ctx.globalAlpha = 1
    } else {
      await paintSceneLayer(ctx, spec, scene, t, mouth, group)
      ctx.globalAlpha = 1 - alpha
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, W, H)
    }
  } else {
    await paintSceneLayer(ctx, spec, scene, t, mouth, group)
    // Fade from/to black at very start/end of video.
    if (alpha < 1) {
      ctx.globalAlpha = 1 - alpha
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, W, H)
    }
  }

  ctx.restore()  // end camera shake

  applyPostFx(ctx, spec, W, H, spec.totalFrames ? (scene.startFrame + t * (scene.frames - 1)) : 0)

  // Capture frame for motion-blur smear on the next rendered frame.
  captureMotionBlurFrame(ctx, spec, W, H)

  if (spec.progressBar) {
    const done = (scene.startFrame + t * (scene.frames - 1)) / Math.max(1, spec.totalFrames - 1)
    const h = Math.max(3, H * 0.006)
    ctx.globalAlpha = 1
    ctx.fillStyle = `${theme.dim}33`
    ctx.fillRect(0, H - h, W, h)
    ctx.fillStyle = theme.accent
    ctx.fillRect(0, H - h, W * done, h)

    // Subtle scene boundary ticks
    if (spec.scenes.length > 1 && spec.totalFrames > 0) {
      ctx.fillStyle = `${theme.bg}aa`
      for (let i = 1; i < spec.scenes.length; i++) {
        const tx = (spec.scenes[i].startFrame / spec.totalFrames) * W
        ctx.fillRect(tx - 1, H - h, 2, h)
      }
    }
  }

  ctx.restore()
}

