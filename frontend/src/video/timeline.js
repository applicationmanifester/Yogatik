/**
 * Video timeline — pure geometry and timing, no canvas, no encoder.
 *
 * Everything here is deterministic and unit-testable: the renderer asks
 * "what should frame N look like" and gets back a scene plus its progress.
 * That is what makes offline (faster-than-realtime) encoding possible.
 */

export const LIMITS = {
  minEdge: 256, maxEdge: 1920,
  minFps: 12, maxFps: 60,
  minSceneSec: 0.5, maxSceneSec: 180,
  maxTotalSec: 180,
  maxScenes: 40,
}

export const THEME = {
  bg: '#0e1116',
  bgAlt: '#161b22',
  fg: '#f2f4f8',
  dim: '#9aa4b2',
  accent: '#ff6b35',
  accent2: '#3b82f6',
  font: 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif',
}

export const THEMES = {
  dark: THEME,
  light: {
    bg: '#f8fafc',
    bgAlt: '#e2e8f0',
    fg: '#0f172a',
    dim: '#475569',
    accent: '#2563eb',
    accent2: '#7c3aed',
    font: THEME.font,
  },
  ocean: {
    bg: '#071426',
    bgAlt: '#0d2137',
    fg: '#f0f9ff',
    dim: '#7dd3fc',
    accent: '#06b6d4',
    accent2: '#3b82f6',
    font: THEME.font,
  },
  emerald: {
    bg: '#061812',
    bgAlt: '#0d281f',
    fg: '#ecfdf5',
    dim: '#6ee7b7',
    accent: '#10b981',
    accent2: '#14b8a6',
    font: THEME.font,
  },
  sunset: {
    bg: '#1a0f18',
    bgAlt: '#2d1624',
    fg: '#fff1f2',
    dim: '#fda4af',
    accent: '#f97316',
    accent2: '#ec4899',
    font: THEME.font,
  },
  midnight: {
    bg: '#09090b',
    bgAlt: '#18181b',
    fg: '#fafafa',
    dim: '#a1a1aa',
    accent: '#8b5cf6',
    accent2: '#ec4899',
    font: THEME.font,
  },
  cyberpunk: {
    bg: '#090014',
    bgAlt: '#1a0333',
    fg: '#f8fafc',
    dim: '#e879f9',
    accent: '#00f5d4',
    accent2: '#f72585',
    font: THEME.font,
  },
  pastel: {
    bg: '#fef6e4',
    bgAlt: '#f3d2c1',
    fg: '#172c66',
    dim: '#5c6b9c',
    accent: '#f582ae',
    accent2: '#8bd3dd',
    font: THEME.font,
  },
  retro: {
    bg: '#1c1917',
    bgAlt: '#292524',
    fg: '#fef3c7',
    dim: '#d6d3d1',
    accent: '#f59e0b',
    accent2: '#ef4444',
    font: THEME.font,
  },
  forest: {
    bg: '#071a0e',
    bgAlt: '#11331e',
    fg: '#f0fdf4',
    dim: '#86efac',
    accent: '#4ade80',
    accent2: '#facc15',
    font: THEME.font,
  },
  crimson: {
    bg: '#16070a',
    bgAlt: '#2b0b12',
    fg: '#fff1f2',
    dim: '#fda4af',
    accent: '#f43f5e',
    accent2: '#fb923c',
    font: THEME.font,
  },
  gold: {
    bg: '#0c0a09',
    bgAlt: '#1c1917',
    fg: '#fefce8',
    dim: '#d6d3d1',
    accent: '#eab308',
    accent2: '#f59e0b',
    font: THEME.font,
  },
}

export const ASPECT_FORMATS = {
  '16:9': { width: 1280, height: 720 },
  landscape: { width: 1280, height: 720 },
  '9:16': { width: 720, height: 1280 },
  shorts: { width: 720, height: 1280 },
  vertical: { width: 720, height: 1280 },
  '1:1': { width: 1080, height: 1080 },
  square: { width: 1080, height: 1080 },
  '4:3': { width: 1024, height: 768 },
  '21:9': { width: 1344, height: 576 },
  cinema: { width: 1344, height: 576 },
}

export const ANIMATION_STYLES = ['cinematic', 'anime', 'neon', 'blueprint', 'retro']
export const TRANSITION_TYPES = ['fade', 'cut', 'slide-left', 'slide-up', 'wipe', 'zoom', 'circle-wipe', 'glitch']

/**
 * Cinematic color-grade presets (LUTs). Each grade defines RGB channel curves
 * and a tint overlay to produce a filmic look.
 */
export const CINEMATIC_GRADES = {
  none: { tint: null, alpha: 0, rCurve: null, gCurve: null, bCurve: null },
  tealOrange: {
    tint: '#0a192f',
    alpha: 0.10,
    rCurve: '0/0 0.2/0.1 0.4/0.35 0.6/0.55 0.8/0.75 1/1',
    gCurve: '0/0 0.2/0.25 0.4/0.45 0.6/0.6 0.8/0.7 1/1',
    bCurve: '0/0 0.2/0.35 0.4/0.55 0.6/0.7 0.8/0.85 1/1',
  },
  bleachBypass: {
    tint: '#d8d8d8',
    alpha: 0.15,
    rCurve: '0/0 0.2/0.3 0.4/0.5 0.6/0.7 0.8/0.85 1/1',
    gCurve: '0/0 0.2/0.28 0.4/0.48 0.6/0.68 0.8/0.83 1/1',
    bCurve: '0/0 0.2/0.25 0.4/0.45 0.6/0.65 0.8/0.8 1/1',
  },
  goldenHour: {
    tint: '#f4a460',
    alpha: 0.12,
    rCurve: '0/0 0.2/0.35 0.4/0.55 0.6/0.7 0.8/0.85 1/1',
    gCurve: '0/0 0.2/0.28 0.4/0.48 0.6/0.63 0.8/0.75 1/1',
    bCurve: '0/0 0.2/0.22 0.4/0.38 0.6/0.5 0.8/0.62 1/1',
  },
}

/** Letterbox a frame for cinema aspect ratios (e.g. 21:9 content on 16:9). */
export function letterbox(ctx, W, H, sourceAR) {
  const targetAR = W / H
  let x = 0, y = 0, w = W, h = H

  if (sourceAR > targetAR) {
    // Source is wider than canvas — letterbox (horizontal black bars)
    h = W / sourceAR
    y = (H - h) / 2
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, W, H)
    ctx.clearRect(0, y, W, h)
  } else if (sourceAR < targetAR) {
    // Source is taller than canvas — pillarbox (vertical black bars)
    w = H * sourceAR
    x = (W - w) / 2
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, W, H)
    ctx.clearRect(x, y, w, H)
  } else {
    ctx.clearRect(0, 0, W, H)
  }
  return { x, y, w, h }
}

const DEFAULT_SECONDS = {
  title: 3,
  text: 4.5,
  image: 4,
  split: 5,
  steps: 5,
  animation: 6,
  bars: 5,
  outro: 2.5,
  quote: 4,
  metric: 3.5,
}
export const SCENE_TYPES = Object.keys(DEFAULT_SECONDS)

/** Split a long scene list into encoder-safe, ordered render batches. */
export function splitLongVideoScenes(scenes, { maxScenes = 40, maxSeconds = 120, durationOf } = {}) {
  const batches = []
  let batch = []
  let batchSeconds = 0
  for (const scene of Array.isArray(scenes) ? scenes : []) {
    const measuredSeconds = typeof durationOf === 'function' ? durationOf(scene) : scene?.duration
    const seconds = clamp(Number(measuredSeconds) || 6, LIMITS.minSceneSec, LIMITS.maxSceneSec)
    if (batch.length && (batch.length >= maxScenes || batchSeconds + seconds > maxSeconds)) {
      batches.push(batch)
      batch = []
      batchSeconds = 0
    }
    batch.push(scene)
    batchSeconds += seconds
  }
  if (batch.length) batches.push(batch)
  return batches
}

/** Map a scene timestamp to one stable source-media frame. */
export function clipFrameAt(timeSec, fps, frameCount, loop = false) {
  const rate = Math.max(1, Number(fps) || 1)
  const count = Math.max(1, Math.floor(Number(frameCount) || 1))
  const duration = count / rate
  const raw = Math.max(0, Number(timeSec) || 0)
  const time = loop ? raw % duration : Math.max(0, Math.min(duration - 1 / rate, raw))
  return { time, index: Math.min(count - 1, Math.floor(time * rate + 1e-9)) }
}

/** Select the motion clip and local time for a scene made from ordered clips. */
export function motionSegmentAt(timeSec, segments, loop = false) {
  if (!Array.isArray(segments) || !segments.length) return null
  const durations = segments.map(segment => {
    const fps = Math.max(1, Number(segment?.fps) || 24)
    const framesDuration = Number(segment?.frames) > 0 ? Number(segment.frames) / fps : 0
    return { fps, duration: Math.max(1 / fps, Number(segment?.duration_sec) || framesDuration) }
  })
  const totalDuration = durations.reduce((total, segment) => total + segment.duration, 0)
  const requested = Math.max(0, Number(timeSec) || 0)
  const target = loop ? requested % totalDuration : Math.min(requested, Math.max(0, totalDuration - 1 / durations.at(-1).fps))
  let start = 0
  for (const [index, segment] of durations.entries()) {
    if (target < start + segment.duration || index === durations.length - 1) {
      return {
        index,
        start_sec: start,
        local_time: Math.max(0, Math.min(segment.duration - 1 / segment.fps, target - start)),
        duration_sec: segment.duration,
        fps: segment.fps,
        segment: segments[index],
      }
    }
    start += segment.duration
  }
  return null
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
/** Encoders want even dimensions; odd ones fail on H.264 chroma subsampling. */
const even = (n) => Math.round(n / 2) * 2

/** Normalise, clamp and validate an author-supplied spec. Throws on garbage. */
// Fields a scene may legitimately carry. Anything else is a model guessing at
// the shape, and naming it back is far more useful than ignoring it.
const KNOWN_SCENE_FIELDS = new Set([
  'type', 'duration', 'narration', 'voice', 'speed', 'text', 'subtitle', 'heading',
  'bullets', 'steps', 'image_url', 'motion_prompt', 'motion_clip_url', 'motion_clip_media_id', 'motion_clip_fps', 'motion_clip_loop', 'camera', 'lighting', 'url', 'caption', 'motion', 'align', 'data',
  'quote', 'author', 'metric', 'label',
  'actors', 'style',
  'reveal', 'shake', 'transition', 'transition_duration', 'story_beat', 'emotional_turn', 'continuity_notes',
  'shot_recipe', 'shot_effect',
  // Cinematic post-FX / camera moves
  'vignette', 'vignetteStrength', 'vignetteInner', 'vignetteOuter',
  'filmGrain', 'filmGrainDensity', 'filmGrainAlpha', 'filmGrainMono',
  'grade',
  'chromaAberration', 'chromaAberrationStrength',
  'motionBlur', 'motionBlurStrength',
  'letterbox',
  // Camera moves
  'pan', 'tilt', 'truck', 'dolly', 'dutchAngle',
])
const CONTENT_FIELDS = [
  'text', 'subtitle', 'heading', 'bullets', 'steps', 'image_url', 'motion_prompt', 'motion_clip_url', 'motion_clip_media_id', 'url', 'caption', 'data',
  'quote', 'author', 'metric', 'label', 'actors',
]
const REMOVED_2D_SCENE_FIELDS = new Set([
  'bodies', 'objects', 'sprites', 'events', 'particles', 'gravity', 'gravityX', 'gravityY', 'subSteps',
  'plate_mode', 'motion_clip_overlay', 'motion_priority',
])
const SUPPORTED_ACTOR_FIELDS = new Set(['id', 'name', 'character_id', 'action', 'arc_stage'])

export function validateAnimationSceneFields(scenes = []) {
  for (const [i, scene] of (Array.isArray(scenes) ? scenes : []).entries()) {
    const removedFields = Object.keys(scene || {}).filter(field => REMOVED_2D_SCENE_FIELDS.has(field))
    if (removedFields.length) {
      throw new Error(`Scene ${i + 1}: Canvas 2D actor and physics fields are no longer supported (${removedFields.join(', ')}). Use motion_prompt or supply temporal video footage.`)
    }
    if (!Array.isArray(scene?.actors)) continue
    for (const [actorIndex, actor] of scene.actors.entries()) {
      const unsupported = Object.keys(actor || {}).filter(field => !SUPPORTED_ACTOR_FIELDS.has(field))
      if (unsupported.length) {
        throw new Error(`Scene ${i + 1}, actor ${actorIndex + 1}: Canvas actor geometry, poses, keyframes, and physics are no longer supported (${unsupported.join(', ')}). Keep only character_id, action, and arc_stage as motion-prompt guidance.`)
      }
    }
  }
}

export function normalizeSpec(spec = {}) {
  const scenes = Array.isArray(spec.scenes) ? spec.scenes : []
  if (!scenes.length) throw new Error('A video needs at least one scene.')
  if (scenes.length > LIMITS.maxScenes) throw new Error(`Too many scenes (max ${LIMITS.maxScenes}).`)

  const characters = Array.isArray(spec.characters) ? spec.characters : []
  const characterById = new Map(characters
    .filter(character => character && typeof character.id === 'string' && character.id.trim())
    .map(character => [character.id, character]))

  const fps = clamp(Math.round(spec.fps || 30), LIMITS.minFps, LIMITS.maxFps)
  const ratioPreset = ASPECT_FORMATS[String(spec.aspect_ratio || spec.ratio || spec.preset || '').toLowerCase()]
    || (spec.format && spec.format !== 'mp4' && spec.format !== 'webm' ? ASPECT_FORMATS[String(spec.format).toLowerCase()] : null)
  const width = even(clamp(Math.round(spec.width || ratioPreset?.width || 1280), LIMITS.minEdge, LIMITS.maxEdge))
  const height = even(clamp(Math.round(spec.height || ratioPreset?.height || 720), LIMITS.minEdge, LIMITS.maxEdge))

  let cursor = 0
  const out = []
  validateAnimationSceneFields(scenes)
  for (const [i, raw] of scenes.entries()) {
    // A scene with neither a type nor any content used to default to an empty
    // "text" scene: it rendered BLANK, reported success, and taught a guessing
    // model nothing — which is how one field-reported render turned into ten
    // rounds of increasingly desperate arguments. Fail loudly and say what a
    // scene actually looks like.
    const hasType = raw?.type != null && String(raw.type).trim() !== ''
    const hasContent = CONTENT_FIELDS.some((k) => {
      const v = raw?.[k]
      return Array.isArray(v) ? v.length > 0 : v != null && String(v).trim() !== ''
    })
    if (!hasType && !hasContent) {
      const unknown = Object.keys(raw || {}).filter((k) => !KNOWN_SCENE_FIELDS.has(k))
      const named = unknown.length
        ? ` Unknown field${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}.`
        : ''
      throw new Error(
        `Scene ${i + 1}: nothing to show.${named} Every scene needs a type ` +
        `(${SCENE_TYPES.join(', ')}) and its own content — for example ` +
        `{"type":"title","text":"Hello"} or {"type":"text","heading":"Why","bullets":["a","b"]}.`,
      )
    }

    const type = String(raw?.type || 'text').toLowerCase()
    if (!SCENE_TYPES.includes(type)) {
      throw new Error(`Scene ${i + 1}: unknown type "${type}". Use one of ${SCENE_TYPES.join(', ')}.`)
    }
    if (type === 'image' && !raw.image_url && !raw.url) {
      throw new Error(`Scene ${i + 1}: an image scene needs image_url.`)
    }
    if (type === 'bars' && !Array.isArray(raw.data)) {
      throw new Error(`Scene ${i + 1}: a bars scene needs data: [{label, value}].`)
    }
    if (raw.transition != null && !TRANSITION_TYPES.includes(raw.transition)) {
      throw new Error(`Scene ${i + 1}: unknown transition "${raw.transition}". Use one of ${TRANSITION_TYPES.join(', ')}.`)
    }

    const requestedSeconds = Number(raw.duration)
    if (Number.isFinite(requestedSeconds) && requestedSeconds > LIMITS.maxSceneSec) {
      throw new Error(`Scene ${i + 1} is ${Number(requestedSeconds.toFixed(2))}s; the maximum is ${LIMITS.maxSceneSec}s. Split its action and narration across multiple scenes.`)
    }
    const seconds = clamp(
      requestedSeconds || DEFAULT_SECONDS[type],
      LIMITS.minSceneSec, LIMITS.maxSceneSec,
    )
    const frames = Math.max(1, Math.round(seconds * fps))
    if ((cursor + frames) / fps > LIMITS.maxTotalSec) {
      throw new Error(`Video is longer than ${LIMITS.maxTotalSec}s — split it into parts.`)
    }
    const actors = Array.isArray(raw.actors) ? raw.actors.map((actor) => {
      const characterId = actor?.character_id
      if (!characterId) return actor
      const character = characterById.get(characterId)
      if (!character) {
        throw new Error(`Scene ${i + 1}: actor references unknown character_id "${characterId}". Define it once in characters[].`)
      }
      // Keep cast identity available to consumers as textual guidance; the
      // renderer no longer turns this metadata into Canvas actors.
      return { ...character, ...actor, id: actor.id || character.id, character_id: characterId }
    }) : raw.actors
    if (type === 'animation' && !raw.motion_prompt && !raw.motion_clip_url && !raw.motion_clip_media_id) {
      throw new Error(`Scene ${i + 1}: an animation scene needs motion_prompt or supplied temporal video footage.`)
    }

    out.push({
      ...raw,
      ...(actors ? { actors } : {}),
      ...(raw.transition ? { transition: raw.transition } : {}),
      ...(raw.transition_duration != null ? { transition_duration: clamp(Number(raw.transition_duration) || 0, 0, 1) } : {}),
      type,
      seconds: frames / fps,
      frames,
      startFrame: cursor,
      endFrame: cursor + frames,   // exclusive
    })
    cursor += frames
  }

  const resolvedTheme = typeof spec.theme === 'string'
    ? (THEMES[spec.theme] || THEME)
    : { ...THEME, ...(spec.theme || {}) }

  const transition = TRANSITION_TYPES.includes(spec.transition) ? spec.transition : 'fade'
  const style = ANIMATION_STYLES.includes(spec.style) ? spec.style : 'cinematic'

  return {
    width, height, fps,
    characters,
    format: spec.format === 'webm' ? 'webm' : 'mp4',
    theme: resolvedTheme,
    style,
    transition,
    fade: transition === 'cut' ? 0 : clamp(Number(spec.fade ?? 0.35), 0, 1),
    progressBar: spec.progress !== false,
    // Cinematic post-FX (all optional, all cheap, all pure).
    vignette: spec.vignette !== false,
    vignetteStrength: spec.vignetteStrength ?? 0.45,
    vignetteInner: spec.vignetteInner ?? 0.35,
    vignetteOuter: spec.vignetteOuter ?? 0.85,
    // Keep the original `grain` option working for saved video specs.
    grain: !!(spec.filmGrain ?? spec.grain),
    filmGrain: !!(spec.filmGrain ?? spec.grain),
    filmGrainDensity: spec.filmGrainDensity ?? 900,
    filmGrainAlpha: spec.filmGrainAlpha ?? 0.06,
    filmGrainMono: !!spec.filmGrainMono,
    grade: spec.grade || null,
    chromaAberration: !!spec.chromaAberration,
    chromaAberrationStrength: spec.chromaAberrationStrength ?? 8,
    motionBlur: !!spec.motionBlur,
    motionBlurStrength: spec.motionBlurStrength ?? 0.35,
    letterbox: !!spec.letterbox,
    // Camera moves supplied as scene-level direction.
    pan: spec.pan ?? 0,
    tilt: spec.tilt ?? 0,
    truck: spec.truck ?? 0,
    dolly: spec.dolly ?? 0,
    dutchAngle: spec.dutchAngle ?? 0,
    // Letterbox: if set, content aspect is letterboxed onto the canvas.
    letterboxRatio: spec.letterboxRatio != null ? Number(spec.letterboxRatio) : width / height,
    scenes: out,
    totalFrames: cursor,
    durationSec: cursor / fps,
  }
}

/**
 * Which scene is on screen at this frame, how far through it we are, and how
 * much to dim it for the cross-fade at the seam.
 * @returns {{scene:object, index:number, t:number, alpha:number, prev?:{scene:object, index:number, t:number}}}
 */
export function frameAt(spec, frame) {
  const f = clamp(frame, 0, spec.totalFrames - 1)
  let index = spec.scenes.findIndex(s => f >= s.startFrame && f < s.endFrame)
  if (index < 0) index = spec.scenes.length - 1
  const scene = spec.scenes[index]
  const local = f - scene.startFrame
  const t = scene.frames <= 1 ? 1 : local / (scene.frames - 1)

  let alpha = 1
  let prev = null
  const sceneTransition = scene.transition || spec.transition
  const sceneFade = scene.transition_duration ?? spec.fade
  const fadeFrames = sceneTransition === 'cut' ? 0 : Math.round(sceneFade * spec.fps)
  if (fadeFrames > 0) {
    // Fade in at the start of every scene, out at the end of the last one.
    if (local < fadeFrames) {
      alpha = local / fadeFrames
      if (index > 0) {
        const prevScene = spec.scenes[index - 1]
        prev = { scene: prevScene, index: index - 1, t: 1 }
      }
    }
    const tail = scene.frames - 1 - local
    if (index === spec.scenes.length - 1 && tail < fadeFrames) {
      alpha = Math.min(alpha, tail / fadeFrames)
    }
  }
  return prev ? { scene, index, t, alpha: clamp(alpha, 0, 1), prev } : { scene, index, t, alpha: clamp(alpha, 0, 1) }
}

// ─── Easing ───
// `linear/out/inOut` are the originals; the rest add anticipation (back),
// overshoot (elastic), a physical settle (bounce) and a snappy expo ramp for
// timeline transitions and text reveals.
// Constants are inlined inside each curve so they close over their own value
// (defensive against module-dedup quirks in test runners).
export const ease = {
  linear: (t) => t,
  in: (t) => t * t * t,
  out: (t) => 1 - (1 - t) ** 3,
  inOut: (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2),
  expo: (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t < 0.5 ? 2 ** (20 * t - 10) / 2 : (2 - 2 ** (-20 * t + 10)) / 2),
  back: (t) => {
    const c1 = 1.70158
    return 1 + (c1 + 1) * (t - 1) ** 3 + c1 * (t - 1) ** 2
  },
  elastic: (t) => {
    const c4 = (2 * Math.PI) / 3
    return t <= 0 ? 0 : t >= 1 ? 1 : 2 ** (-10 * t) * Math.sin((t * 10 - 0.75) * c4) + 1
  },
  bounce: (t) => {
    const n1 = 7.5625, d1 = 2.75
    if (t < 1 / d1) return n1 * t * t
    if (t < 2 / d1) return n1 * (t -= 1.5 / d1) * t + 0.75
    if (t < 2.5 / d1) return n1 * (t -= 2.25 / d1) * t + 0.9375
    return n1 * (t -= 2.625 / d1) * t + 0.984375
  },
}

/** Resolve an easing name (or function) to a function, defaulting to inOut. */
export function resolveEase(name) {
  return typeof name === 'function' ? name : (ease[name] || ease.inOut)
}

/**
 * Camera-shake offset at scene progress `t` (0..1), as a fraction of the frame
 * size. A decaying oscillation that starts at `at` (default 0), for an impact
 * or a hard cut. Returns {dx, dy} in roughly [-amp, amp].
 */
export function shakeOffset(t, { amp = 0.012, freq = 28, decay = 7, at = 0 } = {}) {
  const lt = t - at
  if (lt <= 0) return { dx: 0, dy: 0 }
  const env = Math.exp(-decay * lt)
  const a = Math.min(0.2, Math.max(0, amp)) * env
  return {
    dx: Math.sin(lt * freq * Math.PI * 2) * a,
    dy: Math.cos(lt * freq * Math.PI * 2 * 1.3) * a,
  }
}

/**
 * Progress of the k-th item when items appear one after another over `span`
 * of the scene, each taking `hold` to arrive.
 */
export function stagger(t, index, count, { span = 0.6, hold = 0.25 } = {}) {
  if (count <= 0) return 1
  const step = count > 1 ? span / count : 0
  return clamp((t - index * step) / hold, 0, 1)
}

/**
 * Greedy word wrap. `measure` is injected so this stays testable without a
 * canvas, and so it works identically for any font.
 */
export function wrapText(text, maxWidth, measure) {
  const out = []
  for (const para of String(text ?? '').split('\n')) {
    const words = para.split(/\s+/).filter(Boolean)
    if (!words.length) { out.push(''); continue }
    let line = words[0]
    for (const w of words.slice(1)) {
      if (measure(`${line} ${w}`) <= maxWidth) line += ` ${w}`
      else { out.push(line); line = w }
    }
    out.push(line)
  }
  return out
}

/** Ken Burns: a slow push and drift, so a still image does not look frozen. */
export function kenBurns(t, motion = 'in') {
  const e = ease.inOut(t)
  switch (motion) {
    case 'none': return { scale: 1, dx: 0, dy: 0 }
    case 'out': return { scale: 1.1 - 0.1 * e, dx: 0, dy: 0 }
    case 'left': return { scale: 1.08, dx: -0.04 + 0.08 * e, dy: 0 }
    case 'right': return { scale: 1.08, dx: 0.04 - 0.08 * e, dy: 0 }
    case 'up': return { scale: 1.08, dx: 0, dy: 0.04 - 0.08 * e }
    default: return { scale: 1 + 0.1 * e, dx: 0, dy: 0.02 * e }
  }
}

/** Cover-fit a source rect into a destination rect, then scale/pan it. */
export function coverFit(sw, sh, dw, dh, { scale = 1, dx = 0, dy = 0 } = {}) {
  const s = Math.max(dw / sw, dh / sh) * scale
  const w = sw * s
  const h = sh * s
  return { x: (dw - w) / 2 + dx * dw, y: (dh - h) / 2 + dy * dh, w, h }
}
