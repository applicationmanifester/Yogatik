/**
 * `video_render` — compose an actual video file in the browser.
 *
 * Defaults to Yogatik's native Canvas2D/WebCodecs pipeline. Scene artwork uses
 * the built-in local diffusion engine when available.
 * motion_provider=fal explicitly opts into paid Fal video.
 * Encoding falls back to MediaRecorder (WebM).
 */

import { normalizeSpec, frameAt, splitLongVideoScenes, clipFrameAt, motionSegmentAt, LIMITS, SCENE_TYPES, THEMES, ASPECT_FORMATS, ANIMATION_STYLES, TRANSITION_TYPES } from '../video/timeline'
// NOTE: everything heavy (draw, encode, audio, speech/Kokoro-90MB, image
// fetching, db) is dynamically imported INSIDE execute() so none of it rides
// the initial bundle — first paint pays nothing for a video never rendered.
// VOICES labels are needed for the schema; speech.js's engine itself stays lazy.
import { VOICES, DEFAULT_VOICE } from '../video/speech'
import { acquireDiffusionBackend } from '../video/diffusionWarmPool'
import { loadImage, decodeAudioBlob, base64AudioBlob, dispatchDistributedClip, isValidDistributedWorker, shapeCharacterVoicePcm, VOICE_PROFILES } from '../video/videoAssets'
import { isTextToVideoModel } from '../video/videoSetupHelpers'
import { planVideoMoeSchedule } from '../video/moeResourceScheduler'



function resamplePcm(pcm, fromRate, toRate) {
  if (!pcm?.length || !(fromRate > 0) || !(toRate > 0) || fromRate === toRate) return pcm
  const length = Math.max(1, Math.round(pcm.length * toRate / fromRate))
  const out = new Float32Array(length)
  for (let i = 0; i < length; i++) {
    const at = i * fromRate / toRate
    const left = Math.floor(at)
    const right = Math.min(pcm.length - 1, left + 1)
    const blend = at - left
    out[i] = pcm[Math.min(pcm.length - 1, left)] * (1 - blend) + pcm[right] * blend
  }
  return out
}

/** Place one audio stem into the current render part without allocating a
 * full-project buffer. This keeps looped music practical for long-form parts. */
function placeAudioStem({ pcm, startSec, partStartSec = 0, durationSec, sampleRate, gain = 1, loop = false, fadeIn = 0, fadeOut = 0, finalPart = true }) {
  if (!pcm?.length || !(sampleRate > 0) || !(durationSec > 0)) return null
  const globalStart = Math.max(0, Number(startSec) || 0)
  const sourceOffset = Math.max(0, Math.round((partStartSec - globalStart) * sampleRate))
  const localStart = Math.max(0, Math.round((globalStart - partStartSec) * sampleRate))
  const partSamples = Math.ceil(durationSec * sampleRate)
  if (localStart >= partSamples || (sourceOffset >= pcm.length && !loop)) return null
  const remaining = partSamples - localStart
  const sourceSamples = loop ? remaining : Math.min(remaining, pcm.length - sourceOffset)
  if (sourceSamples <= 0) return null
  const output = new Float32Array(sourceSamples)
  const fadeInSamples = Math.max(0, Number(fadeIn) || 0) * sampleRate
  const fadeOutSamples = Math.max(0, Number(fadeOut) || 0) * sampleRate
  for (let i = 0; i < sourceSamples; i++) {
    const sourcePosition = sourceOffset + i
    const sampleIndex = loop ? sourcePosition % pcm.length : sourcePosition
    let level = gain
    if (fadeInSamples > 0) level *= Math.min(1, sourcePosition / fadeInSamples)
    if (fadeOutSamples > 0) {
      const sourceRemaining = loop ? Infinity : pcm.length - sourcePosition
      const projectRemaining = finalPart ? partSamples - localStart - i : Infinity
      level *= Math.min(1, sourceRemaining / fadeOutSamples, projectRemaining / fadeOutSamples)
    }
    output[i] = pcm[sampleIndex] * level
  }
  return { pcm: output, startSec: localStart / sampleRate }
}

/** Combine multiple cast reference portraits into one Hunyuan I2V anchor. */
async function composeCharacterReferences(characters) {
  const referenced = [...new Map((characters || [])
    .filter(character => character?.reference_image_url)
    .map(character => [character.id, character])).values()]
  if (!referenced.length) return null
  if (referenced.length === 1 || typeof document === 'undefined') return referenced[0].reference_image_url

  const loaded = await Promise.all(referenced.map(async character => ({
    character,
    image: await loadImage(character.reference_image_url),
  })))
  const columns = Math.min(2, loaded.length)
  const rows = Math.ceil(loaded.length / columns)
  const width = 1280
  const height = 720
  const cardWidth = width / columns
  const cardHeight = height / rows
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return referenced[0].reference_image_url

  ctx.fillStyle = '#202632'
  ctx.fillRect(0, 0, width, height)
  for (const [index, entry] of loaded.entries()) {
    const x = (index % columns) * cardWidth
    const y = Math.floor(index / columns) * cardHeight
    const labelHeight = Math.min(56, cardHeight * 0.12)
    const scale = Math.min(cardWidth / entry.image.width, (cardHeight - labelHeight) / entry.image.height)
    const drawWidth = entry.image.width * scale
    const drawHeight = entry.image.height * scale
    ctx.drawImage(entry.image, x + (cardWidth - drawWidth) / 2, y + (cardHeight - labelHeight - drawHeight) / 2, drawWidth, drawHeight)
    ctx.fillStyle = '#111827'
    ctx.fillRect(x, y + cardHeight - labelHeight, cardWidth, labelHeight)
    ctx.fillStyle = '#ffffff'
    ctx.font = '600 28px sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(entry.character.name || entry.character.id || `Character ${index + 1}`, x + cardWidth / 2, y + cardHeight - labelHeight / 2, cardWidth - 24)
  }
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
  return blob ? URL.createObjectURL(blob) : referenced[0].reference_image_url
}

function motionPerformanceDirection(scene, characters, startProgress, endProgress, includeEnd = false) {
  return (scene.actors || []).map(actor => {
    const character = (characters || []).find(item => item.id === actor.character_id)
    const name = character?.name || actor.label || actor.character_id || actor.id || 'Actor'
    const keyframes = [...(actor.keyframes || [])]
      .filter(frame => frame.action || frame.pose || frame.expression || frame.facing || frame.arc_stage)
      .sort((a, b) => (Number(a.t) || 0) - (Number(b.t) || 0))
    const active = keyframes.reduce((result, frame) => (Number(frame.t) || 0) <= startProgress ? frame : result, null)
    const arcStage = active?.arc_stage || actor.arc_stage
    const arc = character?.arc
    const arcDirection = typeof arc === 'string' ? arc : (arcStage && arc && typeof arc === 'object' ? arc[arcStage] : '')
    const current = [
      (active?.action || actor.action || active?.pose || actor.pose || character?.pose) && `action: ${active?.action || actor.action || active?.pose || actor.pose || character?.pose}`,
      (active?.expression || actor.expression || character?.expression) && `emotion: ${active?.expression || actor.expression || character?.expression}`,
      (active?.facing || actor.facing || character?.facing) && `facing ${active?.facing || actor.facing || character?.facing}`,
      arcStage && `character arc stage: ${arcStage}${arcDirection ? ` (${arcDirection})` : ''}`,
    ].filter(Boolean).join(', ')
    const beats = keyframes.filter(frame => {
      const progress = Math.max(0, Math.min(1, Number(frame.t) || 0))
      return progress >= startProgress && (progress < endProgress || (includeEnd && progress <= endProgress))
    }).map(frame => {
      const direction = [
        frame.action && `action: ${frame.action}`,
        frame.pose && `pose: ${frame.pose}`,
        frame.expression && `emotion: ${frame.expression}`,
        frame.facing && `facing ${frame.facing}`,
        frame.arc_stage && `character arc stage: ${frame.arc_stage}`,
      ].filter(Boolean).join(', ')
      const progress = Math.round(((Number(frame.t) - startProgress) / Math.max(1e-6, endProgress - startProgress)) * 100)
      return `${progress}% through this clip: ${direction}`
    })
    return [current && `${name} — ${current}`, beats.length && `${name} performance beats: ${beats.join('; ')}`]
      .filter(Boolean).join('. ')
  }).filter(Boolean)
}

function characterDesignPrompt(character) {
  const name = character.name || character.id || 'Character'
  const look = [
    character.visual_description,
    character.design_lock && `fixed design: ${character.design_lock}`,
    character.silhouette && `silhouette: ${character.silhouette}`,
    character.palette && `palette: ${character.palette}`,
    character.costume && `costume: ${character.costume}`,
    character.skinColor && `skin ${character.skinColor}`,
    character.eyeColor && `${character.eyeColor} eyes`,
    character.hairStyle && `${character.hairStyle} hair`,
    character.hairColor && `${character.hairColor} hair color`,
    character.clothingColor && `main clothing color ${character.clothingColor}`,
    character.pantsColor && `trousers ${character.pantsColor}`,
    character.shoeColor && `shoes ${character.shoeColor}`,
    character.accessory && `signature accessory ${character.accessory}`,
  ].filter(Boolean).join('; ')
  const story = [
    character.role && `role: ${character.role}`,
    character.motivation && `motivation: ${character.motivation}`,
    character.flaw && `flaw: ${character.flaw}`,
  ].filter(Boolean).join('; ')
  return `${name}${look ? ` — ${look}` : ''}${story ? ` (${story})` : ''}`
}

function storyBiblePrompt(storyBible = {}) {
  if (!storyBible || typeof storyBible !== 'object') return ''
  const motifs = Array.isArray(storyBible.visual_motifs) ? storyBible.visual_motifs.join(', ') : storyBible.visual_motifs
  return [
    storyBible.premise && `Story premise: ${storyBible.premise}.`,
    storyBible.theme && `Underlying theme: ${storyBible.theme}.`,
    storyBible.tone && `Emotional tone: ${storyBible.tone}.`,
    storyBible.world_rules && `World rules: ${storyBible.world_rules}.`,
    motifs && `Recurring visual motifs: ${motifs}.`,
  ].filter(Boolean).join(' ')
}

function animationStylePrompt(style) {
  if (style === 'anime') {
    return 'Anime feature-film art direction: expressive, carefully modelled faces, consistent facial proportions and costume details, confident ink contours, controlled cel shading, atmospheric perspective, richly painted environments, cinematic composition, motivated camera movement and expressive silhouettes. Keep recurring characters on-model. No text, logos, collage panels or abrupt pose changes.'
  }
  if (style === 'cinematic') {
    return 'Premium live-action feature-film still: natural human anatomy and believable expressions, tactile materials, nuanced production design, rich environmental detail, motivated practical lighting, atmospheric depth, a clear foreground/midground/background, intentional lens choice, cinematic color grade and a composed frame with visual focus. Depict the prompted subjects and action in the scene. Avoid flat vector art, clip-art, toy-like 3D, empty generic backdrops, text, logos and watermarks.'
  }
  return ''
}

function animationVisualQualityNote(scenes, selectedStyle) {
  const sceneList = Array.isArray(scenes) ? scenes : []
  const plateStyles = sceneList.map(scene => scene?._generatedPlateStyle || scene?.style)
  const usesCinematicStyle = [selectedStyle, ...plateStyles]
    .some(style => String(style || '').toLowerCase() === 'cinematic')
  const usesAnimeStyle = [selectedStyle, ...plateStyles]
    .some(style => String(style || '').toLowerCase() === 'anime')
  const illustrationStyle = usesAnimeStyle ? 'stylized anime-inspired imagery' : usesCinematicStyle ? 'cinematic generated imagery' : 'stylized illustrated animation'
  const usesDecodedMotion = scene => Number(scene?._motionSegmentsDecoded || scene?._motionTracks?.length || 0) > 0
  const decodedMotionScenes = sceneList.filter(usesDecodedMotion)
  const stillScenes = sceneList.filter(scene => scene?._generatedIllustrationPlate)
  const environmentScenes = sceneList.filter(scene => scene?._generatedEnvironmentPlate)
  const suppliedStillScenes = sceneList.filter(scene => (scene?.image_url || scene?.url) && !scene?._sceneImageLoadFailed && !scene?._generatedIllustrationPlate && !scene?._generatedEnvironmentPlate && !usesDecodedMotion(scene))
  const canvasOnlyScenes = sceneList.filter(scene =>
    scene?._canvasFallbackOnly && !scene?._generatedIllustrationPlate && !scene?._generatedEnvironmentPlate
      && (!(scene?.image_url || scene?.url) || scene?._sceneImageLoadFailed) && !usesDecodedMotion(scene),
  )
  const imageFallbackScenes = sceneList.filter(scene => scene?._sceneImageLoadFailed && scene.type !== 'animation')
  const failedMotionCount = sceneList.filter(scene =>
    (scene?._motionSegments?.length || scene?.motion_clip_url || scene?.motion_clip_media_id)
      && !usesDecodedMotion(scene),
  ).length
  const descriptions = []
  if (decodedMotionScenes.length) {
    const segments = decodedMotionScenes.flatMap(scene => scene?._motionSegments || [])
    const providers = [...new Set(segments.map(segment => segment.provider).filter(Boolean))]
    const falModels = [...new Set(segments.filter(segment => segment.provider === 'fal').map(segment => segment.model).filter(Boolean))]
    const backend = providers.includes('fal')
      ? `Paid Fal cloud video generation${falModels.length ? ` (${falModels.join(', ')})` : ''}`
      : providers.includes('yogatik-local-diffusers')
        ? 'Yogatik built-in local motion generation'
        : 'optional local motion generation'
    descriptions.push(`${decodedMotionScenes.length} scene${decodedMotionScenes.length === 1 ? '' : 's'} use decoded motion footage from ${backend}`)
  }
  if (stillScenes.length) {
    descriptions.push(`${stillScenes.length} scene${stillScenes.length === 1 ? '' : 's'} use generated still keyframes with camera movement (${illustrationStyle}, not independently animated footage)`)
  }
  if (environmentScenes.length) {
    const hasCanvasActors = environmentScenes.some(scene => scene.actors?.length)
    descriptions.push(`${environmentScenes.length} scene${environmentScenes.length === 1 ? '' : 's'} use generated environment plates${hasCanvasActors ? ' with illustrated Canvas characters' : ' only, without character animation'}`)
  }
  if (suppliedStillScenes.length) {
    descriptions.push(`${suppliedStillScenes.length} scene${suppliedStillScenes.length === 1 ? '' : 's'} use supplied still images with Canvas camera motion`)
  }
  if (canvasOnlyScenes.length) {
    const illustratedPeople = canvasOnlyScenes.some(scene => scene?.actors?.some(actor => actor?.shape === 'character' || actor?.character_id))
    descriptions.push(`${canvasOnlyScenes.length} scene${canvasOnlyScenes.length === 1 ? '' : 's'} use Yogatik's procedural Canvas environment${illustratedPeople ? ' and illustrated character actors' : ''}`)
  }
  if (imageFallbackScenes.length) {
    descriptions.push(`${imageFallbackScenes.length} image scene${imageFallbackScenes.length === 1 ? '' : 's'} use the built-in placeholder because the supplied image could not be decoded`)
  }
  if (!descriptions.length && sceneList.length && sceneList.every(scene => ['title', 'outro', 'text', 'quote', 'metric', 'bars', 'steps'].includes(scene?.type))) {
    return 'This render is composed from text, quote, metric, or chart scenes. It does not contain cinematic character or environment footage; choose Animation scenes for a story or cinematic video.'
  }
  if (!descriptions.length && sceneList.length) {
    descriptions.push(`Canvas-rendered ${illustrationStyle}`)
  }
  const failedDetail = failedMotionCount
    ? ` ${failedMotionCount} requested motion clip${failedMotionCount === 1 ? '' : 's'} could not be decoded; those scenes use their still or Canvas fallback.`
    : ''
  const motionDetail = decodedMotionScenes.length
    ? ' Long generated scenes may chain short clips; short supplied clips hold their final frame unless looping is enabled.'
    : ''
  const canvasDetail = environmentScenes.length || canvasOnlyScenes.length
    ? ' Canvas actor movement is stylized animation, not live-action footage.'
    : ''
  return `Visual breakdown: ${descriptions.join('; ')}.${failedDetail}${motionDetail}${canvasDetail} Character consistency and action fidelity depend on the selected model and references.`
}

// SD 1.5 image checkpoints can OOM on laptop GPUs when asked for HD frames.
// Generate a modest plate and let the video compositor scale it to output.
function localPlateSize(width, height, runtime) {
  const requestedWidth = Math.max(64, Number(width) || 1280)
  const requestedHeight = Math.max(64, Number(height) || 720)
  const vramBytes = Number(runtime?.vramTotal || runtime?.vram_total || runtime?.primary_vram_total)
  const maxSide = Number.isFinite(vramBytes) && vramBytes > 0 && vramBytes < 6 * 1024 ** 3 ? 768 : 1280
  const scale = Math.min(1, maxSide / Math.max(requestedWidth, requestedHeight))
  return {
    width: Math.max(64, Math.floor((requestedWidth * scale) / 8) * 8),
    height: Math.max(64, Math.floor((requestedHeight * scale) / 8) * 8),
  }
}

const ROUND_OBJECT_PROMPT = /\b(?:ball|balls|sphere|spheres|planet|planets|moon|moons|orb|orbs|bubble|bubbles|marble|marbles)\b/i
const SCENE_CUES = /\b(?:cinematic|scene|setting|street|shop|cafe|café|coffee|rain|neon|city|tokyo|forest|mountain|ocean|underwater|desert|spaceship|galaxy|interior|exterior|sunset|night|morning|person|people|man|woman|child|girl|boy|character|protagonist|walking|running|dancing|village|house|home|park|beach|river|garden|wind)\b/i
const HUMAN_SUBJECT_CUES = /\b(?:person|people|man|woman|child|girl|boy|character|protagonist|hero|traveler|traveller|worker|scientist|astronaut|detective|friend|family|couple|king|queen|doctor|teacher|student|barista|passenger)\b/i

function inferSceneEnvironment(prompt, existing) {
  const text = String(prompt || '').toLowerCase()
  if (/\b(?:galaxy|outer space|spaceship|astronaut|orbit|cosmic|planetary)\b/.test(text)) return 'space'
  if (/\b(?:cafe|café|coffee shop|restaurant|diner|barista)\b/.test(text)) return 'cafe'
  if (/\b(?:underwater|ocean|coral reef|sea floor)\b/.test(text)) return 'underwater'
  if (/\b(?:forest|woodland|jungle|trees)\b/.test(text)) return 'forest'
  if (/\b(?:mountain|alpine|cliff|peak)\b/.test(text)) return 'mountains'
  if (/\b(?:sunset|sunrise|golden hour)\b/.test(text)) return 'sunset'
  if (/\b(?:tokyo|cyberpunk|city|street|neon|rainy evening|downtown)\b/.test(text)) return 'city'
  if (existing === 'space' && /\b(?:shop|cafe|café|street|city|tokyo|forest|ocean|mountain)\b/.test(text)) return 'city'
  return existing || 'stage'
}

/** Best-effort JSON parser that repairs common LLM formatting quirks. */
function tryParseRelaxedJson(raw) {
  const text = String(raw || '').trim().replace(/^```(?:json)?\s*|\s*```$/gi, '').trim()
  if (!text) return { ok: false, value: null, text }
  try {
    return { ok: true, value: JSON.parse(text), text }
  } catch { /* try repairs */ }

  let repaired = text
    // Replace trailing commas before } or ]
    .replace(/,\s*([}\]])/g, '$1')
    // Replace unquoted Python/JS literals when used as values
    .replace(/(:\s*)True\b/g, '$1true')
    .replace(/(:\s*)False\b/g, '$1false')
    .replace(/(:\s*)None\b/g, '$1null')

  // Escape raw newlines/carriage returns inside double-quoted strings
  let inString = false
  let escaped = ''
  for (let i = 0; i < repaired.length; i++) {
    const ch = repaired[i]
    if (ch === '"' && repaired[i - 1] !== '\\') {
      inString = !inString
      escaped += ch
    } else if (inString && ch === '\n') {
      escaped += '\\n'
    } else if (inString && ch === '\r') {
      escaped += '\\r'
    } else if (inString && ch === '\t') {
      escaped += '\\t'
    } else {
      escaped += ch
    }
  }
  repaired = escaped

  // Balance unclosed braces/brackets if truncated
  const stack = []
  let inStr2 = false
  for (let i = 0; i < repaired.length; i++) {
    const ch = repaired[i]
    if (ch === '"' && repaired[i - 1] !== '\\') inStr2 = !inStr2
    if (inStr2) continue
    if (ch === '{' || ch === '[') stack.push(ch === '{' ? '}' : ']')
    else if (ch === '}' || ch === ']') stack.pop()
  }
  if (inStr2) repaired += '"'
  if (stack.length) repaired += stack.reverse().join('')

  try {
    return { ok: true, value: JSON.parse(repaired), text }
  } catch { /* try single-quote to double-quote fallback */ }

  try {
    const singleToDouble = repaired
      .replace(/([{,]\s*)'([^']+?)'(\s*:)/g, '$1"$2"$3')
      .replace(/:\s*'([^']*?)'(\s*[,}\]])/g, ': "$1"$2')
    return { ok: true, value: JSON.parse(singleToDouble), text }
  } catch {
    return { ok: false, value: null, text }
  }
}

/** Repair the common case where a model sends each scene as a JSON string. */
function normalizeVideoScene(source, index) {
  if (typeof source === 'string') {
    const { ok, value: parsed, text } = tryParseRelaxedJson(source)
    if (!text) throw new Error(`Scene ${index + 1} is empty. Pass a scene object with a type and content.`)
    if (ok) {
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
      if (Array.isArray(parsed) && parsed.length === 1 && parsed[0] && typeof parsed[0] === 'object' && !Array.isArray(parsed[0])) {
        return parsed[0]
      }
      if (Array.isArray(parsed)) {
        throw new Error(`Scene ${index + 1} must be an object, but the model returned an array.`)
      }
    }
    if (text.startsWith('{') || text.startsWith('[')) {
      // Recover key string fields from malformed JSON instead of failing the whole render.
      const recovered = {}
      const strField = (k) => {
        const m = text.match(new RegExp(`["']${k}["']\\s*:\\s*["']([\\s\\S]*?)["'](?=\\s*[,}\\]])`, 'i'))
        return m ? m[1].trim() : ''
      }
      const numField = (k) => {
        const m = text.match(new RegExp(`["']${k}["']\\s*:\\s*(\\d+(?:\\.\\d+)?)`, 'i'))
        return m ? Number(m[1]) : undefined
      }
      for (const k of ['type', 'heading', 'title', 'body', 'text', 'narration', 'motion_prompt', 'prompt', 'style', 'shot_recipe', 'camera', 'lighting']) {
        const v = strField(k)
        if (v) recovered[k] = v
      }
      const dur = numField('duration')
      if (Number.isFinite(dur) && dur > 0) recovered.duration = dur
      if (Object.keys(recovered).length > 0) {
        if (!recovered.type) recovered.type = recovered.motion_prompt || recovered.prompt ? 'animation' : 'text'
        return recovered
      }
      return { type: 'animation', motion_prompt: text.replace(/^[{[\s]+|[}\]\s]+$/g, '').trim() || `Scene ${index + 1}` }
    }
    // A plain-text scene description is useful as visual direction. Treat it
    // as an animation prompt rather than spreading its characters into keys.
    return { type: 'animation', motion_prompt: text }
  }
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new Error(`Scene ${index + 1} must be an object with a type and content.`)
  }
  return source
}

const SHOT_RECIPE_GUIDES = {
  'spotlight-sweep': {
    prompt: 'A soft, controlled key light sweeps from left to right across the subject; hold the framing steady and preserve readable text.',
    lighting: 'soft warm spotlight sweeping left to right with restrained falloff',
  },
  'exploded-view': {
    prompt: 'Separate the product into a few clear component layers that move outward from the assembled center, pause for inspection, then settle; preserve part identity and avoid adding invented labels.',
    camera: 'centered product close-up, slow pull back as components separate, steady inspection framing',
  },
  'card-stack': {
    prompt: 'Bring clean UI or content cards in one at a time with a short depth-like lift and settle; keep each card aligned and its text readable.',
    camera: 'front-facing composition, staggered card-stack entrance, gentle settle',
  },
  'flying-words': {
    prompt: 'Reveal the key words in a deliberate sequence, each arriving from a small offset and settling cleanly; preserve exact spelling and keep the words legible.',
    camera: 'graphic close-up with purposeful word-by-word motion',
  },
}

function normalizeShotRecipe(value) {
  return String(value || '').trim().toLowerCase().replace(/[\s_]+/g, '-')
}

/** Recover a scene's visual intent when a model put the prompt in narration. */
function prepareVideoScenePrompts(input = {}) {
  let sourceScenes = input.scenes
  if (typeof sourceScenes === 'string') {
    const parsedScenes = tryParseRelaxedJson(sourceScenes)
    if (parsedScenes.ok && Array.isArray(parsedScenes.value)) {
      sourceScenes = parsedScenes.value
    } else if (parsedScenes.ok && parsedScenes.value && typeof parsedScenes.value === 'object') {
      sourceScenes = [parsedScenes.value]
    } else {
      throw new Error('The scenes argument must be an array of scene objects or a JSON-encoded array.')
    }
  }
  if (!Array.isArray(sourceScenes)) {
    throw new Error('The scenes argument must be an array of scene objects or a JSON-encoded array.')
  }
  const creativeDirections = {
    'neon-tubes': { canvasStyle: 'neon', prompt: 'Use luminous neon tubing, deep black negative space, saturated cyan and magenta highlights, and deliberate graphic compositions.' },
    'ink-press': { canvasStyle: 'sketch', prompt: 'Use bold ink contours, tactile paper grain, limited spot colors, high-contrast printmaking, and purposeful editorial framing.' },
    watercolor: { canvasStyle: 'retro', prompt: 'Use translucent watercolor washes, pigment blooms, visible paper texture, soft edges, and restrained warm colors.' },
    'paper-cut': { canvasStyle: 'flat', prompt: 'Use layered cut-paper shapes, visible paper fibers, soft cast shadows, and clear dimensional parallax.' },
    'product-launch': { canvasStyle: 'neon', prompt: 'Use premium product-film lighting, clean negative space, controlled reflections, precise macro details, and confident camera movement.' },
    'pixel-art': { canvasStyle: 'retro', prompt: 'Use crisp low-resolution pixel art, a restrained palette, stepped motion, and nearest-neighbor edges; avoid blur and anti-aliasing.' },
  }
  const selectedDirection = creativeDirections[input.creative_style]
  const scenes = sourceScenes.map((source, index) => {
    const scene = { ...normalizeVideoScene(source, index) }
    for (const key of Object.keys(scene)) {
      if (key.startsWith('_')) delete scene[key]
    }
    const declaredType = String(scene.type || '').trim().toLowerCase()
    const hasVisualDirection = Boolean(
      scene.motion_prompt || scene.visual_prompt || scene.description || scene.prompt ||
      scene.environment || scene.camera || scene.lighting ||
      (Array.isArray(scene.actors) && scene.actors.length) || SCENE_CUES.test(scene.narration || ''),
    )
    const sceneType = declaredType || (
      hasVisualDirection ? 'animation' :
        scene.image_url || scene.url ? 'image' :
          scene.steps ? 'steps' :
            scene.data ? 'bars' :
              scene.quote ? 'quote' :
                scene.metric ? 'metric' : 'text'
    )
    scene.type = sceneType
    const recipeName = normalizeShotRecipe(scene.shot_recipe || input.shot_recipe)
    const recipe = SHOT_RECIPE_GUIDES[recipeName]
    if (recipeName) {
      scene.shot_recipe = recipeName
      if (recipe) scene.shot_effect = recipeName
      if (recipeName === 'flying-words' && ['title', 'outro', 'text'].includes(sceneType)) {
        scene.reveal ||= 'word-flight'
      }
      if (recipeName === 'spotlight-sweep') {
        scene.lighting ||= recipe?.lighting
        if (sceneType === 'image') scene.motion ||= 'right'
      }
      if (recipeName === 'card-stack') scene.transition ||= 'slide-up'
      if (recipe?.camera) scene.camera = [scene.camera, recipe.camera].filter(Boolean).join('; ')
    }
    if (scene.type !== 'animation') return scene
    const narration = String(scene.narration || '').trim()
    const sourceBrief = String(scene.motion_prompt || scene.visual_prompt || scene.description || scene.prompt || input.prompt || narration)
    if (!scene.actors?.length && input.characters?.length) {
      scene.actors = input.characters
        .filter(character => typeof character?.id === 'string' && character.id.trim())
        .map(character => ({ character_id: character.id, shape: character.shape || 'character' }))
    }
    if (!scene.actors?.length && HUMAN_SUBJECT_CUES.test(sourceBrief)) {
      const brief = sourceBrief.toLowerCase()
      const pose = /\b(?:dance|dancing)\b/.test(brief) ? 'dance'
        : /\b(?:run|running|sprint|sprinting)\b/.test(brief) ? 'run'
          : /\b(?:walk|walking|stroll|strolling|explore|exploring|travel|travelling|traveling)\b/.test(brief) ? 'walk'
            : /\b(?:jump|jumping|leap|leaping)\b/.test(brief) ? 'jump'
              : /\b(?:wave|waving|greet|greeting)\b/.test(brief) ? 'wave'
                : /\b(?:sit|sitting|seated)\b/.test(brief) ? 'sit' : 'stand'
      const expression = /\b(?:happy|joy|joyful|celebrate|celebrating|smile|smiling)\b/.test(brief) ? 'smile'
        : /\b(?:sad|grief|grieving|cry|crying)\b/.test(brief) ? 'sad'
          : /\b(?:fear|afraid|worried|anxious)\b/.test(brief) ? 'worried' : 'neutral'
      scene.actors = [{
        id: 'yogatik-canvas-protagonist',
        name: 'Illustrated protagonist',
        shape: 'character',
        x: 0.52,
        y: 0.73,
        size: 0.3,
        color: '#3d6682',
        clothingColor: '#3d6682',
        pose,
        expression,
        facing: /\b(?:left|west|back)\b/.test(brief) ? 'left' : 'right',
      }]
    }
    const actorDirections = (scene.actors || []).map(actor => {
      const character = (input.characters || []).find(item => item.id === actor?.character_id)
      const identity = character ? `${character.name || 'Character'}: ${character.visual_description || character.design_lock || 'preserve the established character design'}` : actor?.name || 'a visible character'
      const action = actor?.action || actor?.pose || actor?.expression
      return `${identity}${action ? `, ${action}` : ''}`
    }).filter(Boolean)
    const explicitPrompt = scene.motion_prompt || scene.visual_prompt || scene.description || scene.prompt || input.prompt
    const prompt = String(explicitPrompt || [
      scene.environment && `Show a richly detailed ${scene.environment} environment`,
      actorDirections.length && `featuring ${actorDirections.join('; ')}`,
      scene.camera && `Camera direction: ${scene.camera}`,
      scene.lighting && `Lighting: ${scene.lighting}`,
      narration && `Visualize this voice-over without displaying its words as text: ${narration}`,
      (narration || actorDirections.length || scene.environment) && 'Use a clear foreground, midground and background, motivated light, purposeful framing, and one readable action.',
    ].filter(Boolean).join('. ') || (narration
      ? `Create a cinematic, text-free scene that visualizes this voice-over: ${narration}. Show a protagonist performing a specific action in a richly detailed setting, with clear foreground, midground and background, motivated light and purposeful camera framing.`
      : '')).trim()
    if (!prompt) return scene

    scene.motion_prompt ||= prompt
    if (selectedDirection) {
      scene.style ||= selectedDirection.canvasStyle
      if (scene.motion_prompt) scene.motion_prompt = `${scene.motion_prompt}. Visual treatment: ${selectedDirection.prompt}`
    }
    if (recipeName && scene.motion_prompt) {
      const direction = recipe?.prompt || `Use the ${recipeName.replace(/-/g, ' ')} shot recipe.`
      scene.motion_prompt = `${scene.motion_prompt}. Shot recipe (${recipeName}): ${direction}`
    }
    const inferred = inferSceneEnvironment(prompt, scene.environment)
    if (!scene.environment || (scene.environment === 'space' && inferred !== 'space')) scene.environment = inferred
    if (/\b(?:cyberpunk|neon|neon-lit)\b/i.test(prompt)) scene.style ||= 'neon'
    if (/\b(?:rain|rainy|downpour|drizzle)\b/i.test(prompt)) {
      scene.particles ||= { type: 'rain', count: 110, color: '#b9dcff' }
    }
    // Generic circle/ball defaults are useful for physics demos but are a
    // misleading result for a place/story prompt. Let the setting carry the
    // composition unless the prompt explicitly asks for round objects.
    if (!ROUND_OBJECT_PROMPT.test(prompt) && Array.isArray(scene.actors)) {
      scene.actors = scene.actors.filter(actor => !/^(?:circle|ball|planet)$/i.test(String(actor?.shape || '')))
    }
    return scene
  })
  return { ...input, scenes }
}

function combinedPartQualityNote(parts, fallbackScenes, fallbackStyle) {
  const notes = [...new Set((parts || []).map(part => part?.visual_quality_note).filter(Boolean))]
  return notes.length ? notes.join(' ') : animationVisualQualityNote(fallbackScenes, fallbackStyle)
}

function combinedPartWarnings(parts) {
  return [...new Set((parts || []).flatMap(part => [part?.warning, ...(Array.isArray(part?.warnings) ? part.warnings : [])]).filter(Boolean))]
}

function estimatedSceneDuration(scene, narrationEnabled = true) {
  const requested = Math.max(LIMITS.minSceneSec, Number(scene?.duration) || 6)
  if (!narrationEnabled) return requested
  const estimateSpeech = (text, speed) => {
    const words = String(text || '').replace(/[*_`#>|]/g, ' ').trim().split(/\s+/).filter(Boolean).length
    return words ? words / (2.1 * Math.max(0.6, Math.min(1.5, Number(speed) || 1))) : 0
  }
  let speechSeconds = estimateSpeech(scene?.narration, scene?.speed)
  for (const [index, line] of (Array.isArray(scene?.dialogue) ? scene.dialogue : []).entries()) {
    speechSeconds += estimateSpeech(line?.text, line?.speed ?? scene?.speed)
    if (index < scene.dialogue.length - 1) {
      const pause = line?.pause_after == null ? 0.24 : Number(line.pause_after)
      speechSeconds += Math.max(0, Math.min(2, Number.isFinite(pause) ? pause : 0.24))
    }
  }
  return Math.max(requested, speechSeconds ? speechSeconds + 0.8 : 0)
}

/** Open generated footage for deterministic frame sampling during timeline export. */
async function loadMotionClip(url, mediaId) {
  let blob
  let storedMime = ''
  let storedFilename = ''
  if (mediaId) {
    const { getMedia } = await import('../db')
    const stored = await getMedia(mediaId)
    blob = stored?.blob || null
    storedMime = stored?.mime || ''
    storedFilename = stored?.filename || ''
  }
  if (!blob && url) {
    let response
    try { response = await fetch(url) } catch { response = null }
    if (!response?.ok) {
      const [{ proxyFetch }] = await Promise.all([import('./http')])
      response = await proxyFetch(url)
    }
    if (!response.ok) throw new Error(`Could not read motion clip (${response.status}).`)
    blob = await response.blob()
  }
  if (!blob) throw new Error(`Saved motion clip ${mediaId} is unavailable in local media storage.`)
  let type = [blob.type, storedMime].find(mime => mime && mime !== 'application/octet-stream') || ''
  const mediaName = url || storedFilename
  if (!type) {
    if (/\.mp4(?:$|[?#])/i.test(mediaName)) type = 'video/mp4'
    else if (/\.webm(?:$|[?#])/i.test(mediaName)) type = 'video/webm'
    else if (/\.gif(?:$|[?#])/i.test(mediaName)) type = 'image/gif'
    else if (/\.webp(?:$|[?#])/i.test(mediaName)) type = 'image/webp'
  }
  if (type.startsWith('video/')) {
    const video = document.createElement('video')
    const objectUrl = URL.createObjectURL(blob)
    video.preload = 'auto'
    video.muted = true
    video.playsInline = true
    video.src = objectUrl
    try {
      await new Promise((resolve, reject) => {
        video.onloadeddata = resolve
        video.onerror = () => reject(new Error('The browser could not decode this video clip.'))
        video.load()
      })
      if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error('The video clip has no usable duration.')
      return { kind: 'video', video, objectUrl, duration: video.duration }
    } catch (error) {
      video.removeAttribute('src')
      video.load()
      URL.revokeObjectURL(objectUrl)
      throw error
    }
  }
  if (!['image/webp', 'image/gif'].includes(type)) throw new Error(`Expected animated WebP/GIF, MP4, or WebM footage; received ${type || 'unknown media type'}.`)
  if (typeof ImageDecoder === 'undefined') {
    throw new Error('Animated image decoding is unavailable in this browser. Use MP4/WebM footage or a Chromium-based Yogatik build.')
  }
  const decoder = new ImageDecoder({ data: await blob.arrayBuffer(), type })
  try {
    await decoder.tracks.ready
    const frameCount = decoder.tracks.selectedTrack?.frameCount || 0
    if (!frameCount) throw new Error('The WebP clip contains no decodable frames.')
    return { kind: 'webp', decoder, frameCount }
  } catch (error) {
    decoder.close()
    throw error
  }
}

async function decodeMotionFrame(scene, timeSec) {
  const tracks = scene?._motionTracks || []
  if (!tracks.length) return
  let selection
  if (scene.motion_clip_pingpong) {
    const duration = tracks.reduce((sum, track) => {
      const fps = Math.max(1, Number(track?.fps) || 24)
      const framesDuration = Number(track?.frameCount) > 0 ? Number(track.frameCount) / fps : 0
      return sum + Math.max(1 / fps, Number(track?.duration) || framesDuration)
    }, 0)
    const phase = duration > 0 ? Math.max(0, Number(timeSec) || 0) % (duration * 2) : 0
    const reflected = phase <= duration ? phase : duration * 2 - phase
    selection = motionSegmentAt(reflected, tracks)
  } else {
    selection = motionSegmentAt(timeSec, tracks, !!scene.motion_clip_loop)
  }
  if (!selection) return
  if (scene._motionActiveTrack !== selection.index) {
    scene._motionFrame?.close?.()
    scene._motionFrame = null
    scene._motionDecodedIndex = null
    scene._motionActiveTrack = selection.index
  }
  const track = tracks[selection.index]
  if (track.video) {
    const video = track.video
    const fps = track.fps
    const frame = clipFrameAt(selection.local_time, fps, Math.ceil(video.duration * fps), false)
    const { time, index } = frame
    if (scene._motionDecodedIndex === index && video.readyState >= 2) {
      scene._motionFrame = video
      return
    }
    if (Math.abs(video.currentTime - time) > 1e-4) {
      await new Promise((resolve, reject) => {
        video.onseeked = resolve
        video.onerror = () => reject(new Error('Could not seek to a frame in the video clip.'))
        video.currentTime = time
      })
    }
    scene._motionFrame = video
    scene._motionDecodedIndex = index
    return
  }
  if (!track.decoder) return
  const { index } = clipFrameAt(selection.local_time, track.fps, track.frameCount, false)
  if (scene._motionDecodedIndex === index && scene._motionFrame) return
  scene._motionFrame?.close?.()
  scene._motionFrame = null
  const decoded = await track.decoder.decode({ frameIndex: index, completeFramesOnly: true })
  scene._motionFrame = decoded.image
  scene._motionDecodedIndex = index
}

/** Turn a generated clip's final decoded frame into a reference for the next shot. */
async function extractMotionReference(videoUrl, sourceFps = 24) {
  if (!videoUrl || typeof document === 'undefined') return null
  const video = document.createElement('video')
  let temporaryUrl = null
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  video.crossOrigin = 'anonymous'
  const loadSource = (source) => new Promise((resolve, reject) => {
    video.onloadeddata = resolve
    video.onerror = () => reject(new Error('The generated clip could not be decoded for continuity.'))
    video.src = source
    video.load()
  })
  try {
    try {
      await loadSource(videoUrl)
    } catch (directError) {
      // Some CDNs allow downloading through Yogatik's media proxy but do not
      // grant canvas CORS access. Decode the proxied blob for the next-shot
      // reference, while leaving the original URL in the rendered segment.
      if (!/^https?:/i.test(videoUrl)) throw directError
      const { proxyFetch } = await import('./http')
      const response = await proxyFetch(videoUrl)
      if (!response.ok) throw directError
      temporaryUrl = URL.createObjectURL(await response.blob())
      video.removeAttribute('src')
      video.load()
      await loadSource(temporaryUrl)
    }
    if (!Number.isFinite(video.duration) || video.duration <= 0) return null
    const frameStep = 1 / Math.max(1, Number(sourceFps) || 24)
    const end = Math.max(0, video.duration - frameStep)
    if (Math.abs(video.currentTime - end) > 1e-4) {
      await new Promise((resolve, reject) => {
        video.onseeked = resolve
        video.onerror = () => reject(new Error('The generated clip could not seek to its final frame.'))
        video.currentTime = end
      })
    }
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth || 1280
    canvas.height = video.videoHeight || 720
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
    return blob ? URL.createObjectURL(blob) : null
  } catch (error) {
    console.warn('[video_render] Could not make a continuity frame:', error?.message || error)
    return null
  } finally {
    video.pause()
    video.removeAttribute('src')
    video.load()
    if (temporaryUrl) URL.revokeObjectURL(temporaryUrl)
  }
}

async function ensureMotionClip(scene, warnings) {
  if (!scene || scene._motionLoading || scene._motionLoaded || scene._motionLoadFailed) {
    if (scene?._motionLoading) await scene._motionLoading
    return
  }
  const sources = scene._motionSegments?.length
    ? scene._motionSegments
    : scene.motion_clip_url || scene.motion_clip_media_id
      ? [{ video_url: scene.motion_clip_url, media_id: scene.motion_clip_media_id, fps: scene.motion_clip_fps }]
      : []
  if (!sources.length) return
  scene._motionLoading = (async () => {
    const tracks = []
    for (const source of sources) {
      try {
        const motion = await loadMotionClip(source.video_url, source.media_id)
        const fps = Math.max(1, Number(source.fps || scene.motion_clip_fps) || (motion.kind === 'video' ? 30 : 6))
        const duration = motion.duration || (motion.frameCount ? motion.frameCount / fps : 0)
        tracks.push({ ...motion, fps, duration, duration_sec: duration, frames: motion.frameCount })
      } catch (error) {
        warnings.push(`Scene ${scene.startFrame}: a motion segment was unavailable (${error?.message || 'decode failed'}).`)
        console.warn('[video_render] Could not load a motion segment:', error?.message || error)
      } finally {
        if (source.video_url?.startsWith('blob:')) URL.revokeObjectURL(source.video_url)
      }
    }
    if (!tracks.length) throw new Error('No motion segments could be decoded.')
    scene._motionTracks = tracks
    scene._motionSegmentsDecoded = tracks.length
    scene._motionLoaded = true
  })().catch((error) => {
    scene._motionTracks = []
    scene._motionSegmentsDecoded = 0
    scene._motionLoadFailed = true
    scene._canvasFallbackOnly = true
    warnings.push(`Scene ${scene.startFrame}: motion footage unavailable (${error?.message || 'decode failed'}).`)
    console.warn('[video_render] Could not load motion footage:', error?.message || error)
  })
  await scene._motionLoading
  scene._motionLoading = null
}

async function animationFingerprint(args) {
  // Runtime-generated motion tracks are cached only in this render's memory;
  // they must not change the stable storyboard key used to resume saved parts.
  const payload = JSON.stringify(args, (key, value) => key.startsWith('_') ? undefined : value)
  try {
    if (globalThis.crypto?.subtle) {
      const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload))
      return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('')
    }
  } catch { /* use deterministic local fallback below */ }
  // Electron's older contexts may not expose SubtleCrypto. Two independent
  // FNV-style accumulators still make accidental resume collisions unlikely.
  let a = 0x811c9dc5
  let b = 0x9e3779b9
  for (let i = 0; i < payload.length; i++) {
    const code = payload.charCodeAt(i)
    a = Math.imul(a ^ code, 0x01000193) >>> 0
    b = Math.imul(b ^ code, 0x85ebca6b) >>> 0
  }
  return `${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`
}

/**
 * Build a Canvas2D draw function for a sprite from its declarative draw type.
 * Painted in body-local space (translate already applied by Sprite.paint).
 */
function makeSpriteDrawFn(type, label, color, fontSize) {
  return (ctx, sprite) => {
    const b = sprite.body
    const r = (b?.radius ?? 20) * sprite.scale
    ctx.fillStyle = color || '#ff6b35'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    switch (type) {
      case 'circle':
        ctx.beginPath()
        ctx.arc(0, 0, r, 0, Math.PI * 2)
        ctx.fill()
        break
      case 'rect': {
        const w = (b?.width ?? 40) * sprite.scale
        const h = (b?.height ?? 40) * sprite.scale
        ctx.fillRect(-w / 2, -h / 2, w, h)
        break
      }
      case 'text':
        ctx.font = `${fontSize || 24}px sans-serif`
        ctx.fillText(label || sprite.id, 0, 0)
        break
      case 'particle':
        ctx.beginPath()
        ctx.arc(0, 0, 4 * sprite.scale, 0, Math.PI * 2)
        ctx.fill()
        break
      default:
        ctx.beginPath()
        ctx.arc(0, 0, r, 0, Math.PI * 2)
        ctx.fill()
    }
  }
}

export const videoRenderTool = {
  schema: {
    description:
      'Render a real video file (MP4) in the browser from a scene list — 2D animations (actors, keyframes, orbits, physics, particles), ' +
      'titles, bullet slides, images with Ken Burns motion, split layouts, numbered steps, and animated bar charts, with cross-dissolves and spoken narration. ' +
      'Select a provider and model per render: auto-detect local Wan/Hunyuan models, use Yogatik Local Diffusion still composition, or explicitly select paid Fal Kling 3, Seedance 2.5, or Wan 2.7. Chat models can set the same provider/model fields from the user request. Cloud usage requires a Fal key and is never selected automatically. IMPORTANT: When the user asks for a story, cinematic video, people/places/actions, animation, cartoon, motion scene, or physics simulation ' +
      '(e.g. bouncing balls, rockets, planets, walking characters), use scene type "animation" with environment, actors, and particles — do NOT just make PPT bullet slides. ' +
      'For cinematic/story videos, every scene should describe visible subjects, an observable action, a specific environment, camera framing, and lighting; put spoken copy in narration/dialogue, not as the only visual content. Use title/text/quote/steps/bars scenes only when the user explicitly requests slides, a lyric/quote montage, or an infographic. For character-led stories, build a compact story_bible, a recurring cast with locked designs and character arcs, then scene-by-scene dramatic beats, emotional turns, and continuity notes. Give characters dialogue lines with character_id so each character keeps their own on-device voice; narration can accompany dialogue. Use shot-appropriate per-scene transitions instead of repeating one effect. On low-VRAM GPUs, auto uses hybrid production: generate a polished scene image for each standard shot and animate it with smooth camera motion, reserving temporal video for scenes marked motion_priority="hero". When AnimateDiff speed is explicitly requested, use render_speed_profile="animatediff-fast" for one short local clip per scene with looping; use quality/full-motion for unique chained motion. Report procedural or repeated-motion compromises clearly. ' +
      'Rust Blender MCP is a separate desktop connector for editable 3D scenes, Blender-native animation and engine renders. Use it for product turntables, architectural fly-throughs, exploded views, game cinematics, and multi-camera renders; use video_studio_open to open its local video output for editing in Video Studio. This tool handles Yogatik Canvas scenes, narration, and timeline composition.',
    parameters: {
      type: 'object',
      properties: {
        story_bible: {
          type: 'object',
          description: 'Story continuity anchor used in every generated shot or scene plate. Keep it concise and concrete.',
          properties: {
            premise: { type: 'string' },
            theme: { type: 'string' },
            tone: { type: 'string' },
            world_rules: { type: 'string' },
            visual_motifs: { type: 'array', items: { type: 'string' } },
          },
        },
        characters: {
          type: 'array',
          description: 'Cast bible: define each recurring character once with an immutable visual design, story role, motivation, arc, and voice. Reuse the stable id in every scene actor and dialogue line.',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              name: { type: 'string', description: 'Display name used in shot directions.' },
              role: { type: 'string' },
              motivation: { type: 'string' },
              flaw: { type: 'string' },
              visual_description: { type: 'string', description: 'Detailed stable character appearance: age range, face, body type, hair, costume, silhouette, materials and signature details in the chosen visual style.' },
              design_lock: { type: 'string', description: 'Unchanging visual identity constraints repeated in every generated shot.' },
              silhouette: { type: 'string' },
              palette: { type: 'string' },
              costume: { type: 'string' },
              arc: {
                type: 'object',
                description: 'Character growth beats. Actors select the applicable arc_stage in each scene.',
                properties: {
                  setup: { type: 'string' },
                  pressure: { type: 'string' },
                  turning_point: { type: 'string' },
                  resolution: { type: 'string' },
                },
              },
              reference_image_url: { type: 'string', description: 'Optional character reference image. Hunyuan Video 1.5 can use it to anchor the first shot for this character.' },
              voice: { type: 'string', enum: Object.keys(VOICES), description: 'Stable Kokoro voice assigned to this character; give the cast distinct voices unless the story intentionally shares one.' },
              voice_profile: { type: 'string', enum: Object.keys(VOICE_PROFILES), description: 'Optional character voice shaping profile.' },
              voice_speed: { type: 'number', description: 'Character-specific delivery rate, 0.6–1.5.' },
              shape: { type: 'string', enum: ['character', 'stickFigure'], description: 'Use character for a detailed illustrated person.' },
              skinColor: { type: 'string' }, eyeColor: { type: 'string' }, blushColor: { type: 'string' }, hairColor: { type: 'string' }, hairStyle: { type: 'string', enum: ['short', 'long', 'curly'] },
              clothingColor: { type: 'string' }, pantsColor: { type: 'string' }, shoeColor: { type: 'string' }, accentColor: { type: 'string' },
              accessory: { type: 'string', enum: ['glasses', 'hat'] }, size: { type: 'number' },
              pose: { type: 'string', enum: ['stand', 'walk', 'run', 'wave', 'jump', 'crouch', 'sit', 'point', 'reach', 'think', 'cheer', 'fall', 'dance'], description: 'Default pose unless a scene actor overrides it.' },
              facing: { type: 'string', enum: ['left', 'right'] },
              expression: { type: 'string', enum: ['neutral', 'smile', 'talk', 'sad', 'worried', 'angry', 'surprised'], description: 'Default expression unless a scene actor overrides it.' },
            },
            required: ['id'],
          },
        },
        motion_provider: { type: 'string', enum: ['auto', 'builtin', 'fal'], description: 'Per-render animation backend. Defaults to auto, which prefers an available local temporal model (Yogatik Local Diffusion / AnimateDiff) and falls back to still/Canvas motion if builtin is unavailable; builtin forces Yogatik Local Diffusion only; fal selects paid cloud video only when explicitly requested and requires a saved Fal API key. If local temporal generation is unavailable, Yogatik reports that and uses its documented still/Canvas fallback. Honor an explicit user-selected provider.' },
        motion_model: { type: 'string', enum: ['kling-3-pro', 'kling-3-std', 'kling-3-standard', 'seedance-2.5', 'wan-2.7'], description: 'Cloud video model for this render. Used only with motion_provider="fal"; supports Kling 3 Pro/Standard, Seedance 2.5, and Wan 2.7. Fal usage may be billed; do not select it unless the user chooses a cloud model.' },
        local_motion_model: { type: 'string', description: 'Optional installed local temporal model. Choose an AnimateDiff/Wan text-to-video model or an SVD image-to-video model. Leave blank for automatic detection.' },
        render_speed_profile: { type: 'string', enum: ['auto', 'realtime', 'animatediff-fast', 'quality'], description: 'realtime skips diffusion and uses Canvas motion graphics. animatediff-fast uses one low-VRAM AnimateDiff clip per scene and loops it to cover the scene duration, reducing model calls with some repeated motion. quality generates chained temporal video for every motion scene and returns an error rather than substituting still images or Canvas if generation fails. It takes longer and requires a working video model. No local profile guarantees a hard deadline.' },
        video_memory_mode: { type: 'string', enum: ['auto', 'balanced', 'low-vram', 'quality'], description: 'Local temporal-video memory profile. auto adapts built-in AnimateDiff sizing to detected hardware; quality keeps requested/default settings.' },
        video_motion_mode: { type: 'string', enum: ['auto', 'hybrid', 'full-motion'], description: 'auto selects full-motion whenever a local temporal video model (AnimateDiff, SVD, Wan, LTX, FramePack, SkyReels) is available, and hybrid only when no temporal model is installed. full-motion attempts temporal generation for every animation scene.' },
        distributed_workers: { type: 'array', items: { type: 'string' }, description: 'Optional HTTP(S) worker base URLs. Each worker must accept POST /api/video/generate with {prompt, frames, fps, steps} and return {success:true, video_url} or {success:true, bytes}. Valid workers can render without a local diffusion backend.' },
        scenes: {
          type: 'array',
          description:
          'Ordered scenes. Each: {type, duration (seconds)} plus its own fields. Long stories can use hundreds or thousands of short scenes. Yogatik renders them sequentially as recoverable parts and can assemble those parts into one MP4 on desktop. Generated footage is split into short model windows; reference-conditioned models continue from the prior final frame, while text-to-video-only models can drift between shots. If a model stops early, Yogatik reports the uncovered duration rather than claiming full motion. ' +
            'animation: define a top-level characters[] cast bible with stable IDs, appearance, and optional reference_image_url, then reference the cast with actors[].character_id in every scene so appearance carries across shot boundaries and output parts. Override pose, expression, position and keyframes per scene. Add motion_prompt for generated temporal footage. Auto checks installed local temporal models first; if none are available it creates a detailed full-scene image and adds camera movement, rather than drawing simple Canvas characters over a generic background. Choose Canvas actors with flat/cartoon/neon/blueprint/retro/sketch styles or plate_mode="background_only". Choose builtin to skip local model discovery, or fal for explicitly paid cloud video generation. Long scenes chain short clips and reuse final-frame references; fallback stills are reported as still imagery rather than character animation. ' +
            'title/outro: text, subtitle. text: heading, bullets[]. ' +
            'image: image_url, caption, motion (in|out|left|right|up|none). ' +
            'split: image_url, heading, bullets[], align (left|right). ' +
            'steps: heading, steps[]. ' +
            'bars: heading, data[{label, value}]. quote: quote, author. metric: metric, label. ' +
            'Any scene may also set voice and speed to override the narrator per scene.',
          items: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: SCENE_TYPES, description: 'Use animation for cinematic/story scenes with people, places or visible actions. Keep title/outro cards brief (<= 2s) or omit them so the video stays dynamic. Use text, quote, bars or steps only when the user explicitly requests slides or infographics.' },
              duration: { type: 'number', description: 'Seconds on screen (0.5-180); grows to fit narration. For dynamic AI video, prefer many short 3-5s animation scenes instead of looping a single clip for 10-15s.' },
              narration: {
                type: 'string',
                description: 'Spoken narration for this scene. Long text is automatically chunked at sentence boundaries. Plain prose, no markdown.',
              },
              dialogue: {
                type: 'array',
                description: 'Ordered character dialogue. The character_id selects the character’s stable voice; narration, if present, plays first. Dialogue is subtitled and lip-synced to the matching Canvas actor.',
                items: {
                  type: 'object',
                  properties: {
                    character_id: { type: 'string', description: 'Must match a character in the top-level characters array.' },
                    text: { type: 'string', description: 'One concise spoken line. Avoid embedding the speaker name in the text.' },
                    voice: { type: 'string', enum: Object.keys(VOICES), description: 'Optional line-level voice override; otherwise use the character’s voice.' },
                    voice_profile: { type: 'string', enum: Object.keys(VOICE_PROFILES), description: 'Optional line-level voice shaping override.' },
                    speed: { type: 'number', description: 'Optional line-level speed override, 0.6–1.5.' },
                    pause_after: { type: 'number', description: 'Silence after this line in seconds (default 0.24).' },
                  },
                  required: ['character_id', 'text'],
                },
              },
              visual_prompt: { type: 'string', description: 'What should visibly happen in this scene. Prefer this for visual direction; it also enables compatible motion-video generation.' },
              story_beat: { type: 'string', description: 'The specific change or decision this scene contributes to the story arc.' },
              emotional_turn: { type: 'string', description: 'How the character’s emotional state changes from the start to end of this shot.' },
              continuity_notes: { type: 'string', description: 'Visual/action state carried in from the previous shot and handed to the next shot.' },
              transition: { type: 'string', enum: TRANSITION_TYPES, description: 'Optional transition into this scene; overrides the project-wide transition for this seam.' },
              transition_duration: { type: 'number', description: 'Optional transition duration in seconds (0–1); otherwise use the project-wide fade.' },
              voice: { type: 'string', enum: Object.keys(VOICES), description: 'Optional per-scene voice override for multi-speaker videos' },
              voice_profile: { type: 'string', enum: Object.keys(VOICE_PROFILES), description: 'Optional per-scene voice shaping profile.' },
              speed: { type: 'number', description: 'Optional per-scene speaking speed (0.6-1.5)' },
              reveal: { type: 'string', enum: ['fade', 'typewriter', 'word', 'word-flight'], description: 'Text reveal animation: fade, typewriter, word-by-word, or word-flight (words rise and settle one at a time).' },
              shake: { type: 'object', description: 'Camera shake, e.g. {amp:0.012, freq:28, decay:7, at:0}. Punch a physics impact or hard cut.', properties: { amp: { type: 'number' }, freq: { type: 'number' }, decay: { type: 'number' }, at: { type: 'number' } } },
              text: { type: 'string' },
              subtitle: { type: 'string' },
              heading: { type: 'string' },
              bullets: { type: 'array', items: { type: 'string' } },
              steps: { type: 'array', items: { type: 'string' } },
              image_url: { type: 'string' },
              motion_clip_url: { type: 'string', description: 'Optional animated footage plate in WebP/GIF, MP4, or WebM. Use local_video_generate output; video files use browser decoding and animated images use ImageDecoder.' },
              motion_prompt: { type: 'string', description: 'Detailed visual direction for the scene: subjects, action, setting, camera, lighting, and continuity. Yogatik tries the selected temporal model, then its local image engine; if neither is ready, its built-in Canvas renderer animates the environment and actors.' },
              motion_priority: { type: 'string', enum: ['standard', 'hero'], description: 'In auto/hybrid mode, standard scenes use a generated scene image with camera motion; hero scenes request a short independently animated temporal clip. Use hero sparingly on low-VRAM GPUs.' },
              motion_clip_media_id: { type: 'string', description: 'Use the media_id returned by a local video tool when reusing a saved clip after its temporary video_url has expired.' },
              motion_clip_fps: { type: 'number', description: 'Source playback rate for the motion clip; use the returned fps when available.' },
              motion_clip_loop: { type: 'boolean', description: 'Repeat the short motion clip to fill the scene. Default false; after the clip ends, hold its last frame.' },
              motion_clip_overlay: { type: 'boolean', description: 'Draw the Canvas actors and particles over a footage plate. Auto-generated full-scene shots default this off to avoid duplicating their characters.' },
              camera: { type: 'string', description: 'Shot framing and camera move, e.g. wide establishing shot, slow dolly in, handheld close-up.' },
              shot_recipe: { type: 'string', description: 'Optional scene-level shot card, overriding the project-wide recipe. spotlight-sweep adds a moving light, exploded-view spreads multiple vector actors, card-stack styles text rows as cards, and flying-words animates title/text.' },
              lighting: { type: 'string', description: 'Lighting direction for generated footage, e.g. warm sunrise rim light or cool moonlit rain.' },
              caption: { type: 'string' },
              motion: { type: 'string', enum: ['in', 'out', 'left', 'right', 'up', 'none'] },
              align: { type: 'string', enum: ['left', 'right'], description: 'Image side for split scenes (default left)' },
              quote: { type: 'string' },
              author: { type: 'string' },
              metric: { type: 'string' },
              label: { type: 'string' },
              environment: { type: 'string', enum: ['space', 'sky', 'ground', 'grid', 'stage', 'underwater', 'city', 'cafe', 'mountains', 'sunset', 'forest', 'chalkboard'], description: 'Layered illustrated setting; inferred from a descriptive visual_prompt when omitted.' },
              style: { type: 'string', enum: ANIMATION_STYLES, description: 'Visual rendering style (anime, flat, neon, cartoon, blueprint, retro, sketch)' },
              gravity: { type: 'number', description: 'Gravity in px/s^2 for physics actors (default 980)' },
              particles: {
                type: 'object',
                properties: {
                  type: { type: 'string', enum: ['stars', 'spark', 'snow', 'rain', 'confetti', 'bubbles'] },
                  count: { type: 'number' },
                  color: { type: 'string' },
                },
              },
              actors: {
                type: 'array',
                description: 'Animated actors for animation scenes (use normalized 0-1 coordinates for x/y)',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    character_id: { type: 'string', description: 'Reference a top-level characters[].id. Keeps this character design consistent between shots.' },
                    action: { type: 'string', description: 'Specific physical action for this shot, e.g. runs through the doorway and turns back.' },
                    shape: { type: 'string', enum: ['circle', 'rect', 'roundedRect', 'triangle', 'star', 'ring', 'arrow', 'line', 'planet', 'rocket', 'stickFigure', 'character', 'car', 'bird', 'cloud', 'wave', 'text'], description: 'Use character for a detailed illustrated person with animated limbs and facial details. Use stickFigure for a minimal silhouette.' },
                    x: { type: 'number' },
                    y: { type: 'number' },
                    size: { type: 'number' },
                    color: { type: 'string' },
                    skinColor: { type: 'string', description: 'Character skin tone.' },
                    hairColor: { type: 'string', description: 'Character hair color.' },
                    clothingColor: { type: 'string', description: 'Character jacket or shirt color.' },
                    pantsColor: { type: 'string' },
                    shoeColor: { type: 'string' },
                    accentColor: { type: 'string', description: 'Contrasting trim, collar and clothing detail color.' },
                    hairStyle: { type: 'string', enum: ['short', 'long', 'curly'] },
                    pose: { type: 'string', enum: ['stand', 'walk', 'run', 'wave', 'jump', 'crouch', 'sit', 'point', 'reach', 'think', 'cheer', 'fall', 'dance'], description: 'Character body action. jump, crouch, sit, point, reach, think, cheer, fall and dance are available alongside stand, walk, run and wave.' },
                    facing: { type: 'string', enum: ['left', 'right'] },
                    expression: { type: 'string', enum: ['neutral', 'smile', 'talk', 'sad', 'worried', 'angry', 'surprised'], description: 'Character emotion; a keyframe can change it during the scene.' },
                    arc_stage: { type: 'string', enum: ['setup', 'pressure', 'turning_point', 'resolution'], description: 'Which defined character arc beat this performance expresses.' },
                    accessory: { type: 'string', enum: ['glasses', 'hat'] },
                    label: { type: 'string' },
                    text: { type: 'string' },
                    rings: { type: 'boolean' },
                    trail: { type: 'boolean' },
                    lipsync: { type: 'boolean', description: 'Drive this actor’s mouth from narration or character dialogue; matching dialogue actors are lip-synced automatically.' },
                    physics: { type: 'boolean' },
                    vx: { type: 'number' },
                    vy: { type: 'number' },
                    bounciness: { type: 'number' },
                    spin: { type: 'number' },
                    keyframes: {
                      type: 'array',
                      description: 'Timed performance beats at normalized t (0-1). Set action, pose, expression, or facing to animate emotion and movement in both Canvas and generated footage.',
                      items: {
                        type: 'object',
                        properties: {
                          t: { type: 'number', description: 'Shot progress from 0 to 1.' },
                          x: { type: 'number' }, y: { type: 'number' }, scale: { type: 'number' },
                          rotation: { type: 'number' }, opacity: { type: 'number' },
                          action: { type: 'string', description: 'Physical action during this beat.' },
                          pose: { type: 'string', enum: ['stand', 'walk', 'run', 'wave', 'jump', 'crouch', 'sit', 'point', 'reach', 'think', 'cheer', 'fall', 'dance'] },
                          expression: { type: 'string', enum: ['neutral', 'smile', 'talk', 'sad', 'worried', 'angry', 'surprised'] },
                          facing: { type: 'string', enum: ['left', 'right'] },
                          arc_stage: { type: 'string', enum: ['setup', 'pressure', 'turning_point', 'resolution'] },
                          accessory: { type: 'string', enum: ['glasses', 'hat'] },
                        },
                      },
                    },
                    orbit: { type: 'object' },
                    bob: { type: 'object' },
                    pulse: { type: 'object' },
                  },
                },
              },
              data: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { label: { type: 'string' }, value: { type: 'number' } },
                  required: ['label', 'value'],
                },
              },
              /** Physics bodies that persist across frames in this scene. */
              bodies: {
                type: 'array',
                description: 'Rigid bodies with mass/velocity that collide and bounce.',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    type: { type: 'string', enum: ['circle', 'rect'] },
                    x: { type: 'number' },
                    y: { type: 'number' },
                    radius: { type: 'number' },
                    width: { type: 'number' },
                    height: { type: 'number' },
                    mass: { type: 'number' },
                    gravityScale: { type: 'number' },
                    vx: { type: 'number' },
                    vy: { type: 'number' },
                    bounciness: { type: 'number' },
                    friction: { type: 'number' },
                    static: { type: 'boolean' },
                    color: { type: 'string' },
                  },
                  required: ['id', 'x', 'y'],
                },
              },
              /** Sprites bound to bodies; drawn each frame from body state. */
              sprites: {
                type: 'array',
                description: 'Renderable entities bound to a physics body.',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    body: { type: 'string' },
                    draw: { type: 'string', enum: ['circle', 'rect', 'text', 'particle'] },
                    label: { type: 'string' },
                    color: { type: 'string' },
                    fontSize: { type: 'number' },
                    alpha: { type: 'number' },
                    scale: { type: 'number' },
                    ttl: { type: 'number', description: 'Seconds before auto-removal' },
                  },
                  required: ['id', 'body', 'draw'],
                },
              },
              /** Action -> reaction -> response event rules for this scene. */
              events: {
                type: 'array',
                description: 'Rules like {on:"collision", if:{bodyA:"ball",bodyB:"floor"}, then:[{type:"applyForce",target:"ball",fy:-400}]}',
                items: {
                  type: 'object',
                  properties: {
                    on: { type: 'string', enum: ['collision', 'wall', 'impulse', 'frame'] },
                    if: { type: 'object' },
                    then: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          type: { type: 'string', enum: ['applyForce', 'setVelocity', 'spawn', 'remove', 'sleep', 'wake'] },
                          target: { type: 'string' },
                          fx: { type: 'number' },
                          fy: { type: 'number' },
                          vx: { type: 'number' },
                          vy: { type: 'number' },
                          spriteId: { type: 'string' },
                          bodyId: { type: 'string' },
                          atFrame: { type: 'number' },
                        },
                        required: ['type'],
                      },
                    },
                  },
                  required: ['on', 'then'],
                },
              },
            },
            required: ['type'],
          },
        },
        aspect_ratio: {
          type: 'string',
          enum: Object.keys(ASPECT_FORMATS),
          description: "Output format preset: '16:9' (landscape, default), '9:16'/'shorts' (vertical Reels/TikTok/Shorts), '1:1'/'square', '4:3', or '21:9'/'cinema'.",
        },
        width: { type: 'number', description: 'Optional explicit width (overrides aspect_ratio)' },
        height: { type: 'number', description: 'Optional explicit height (overrides aspect_ratio)' },
        fps: { type: 'number', description: 'Default 30' },
        quality: {
          type: 'string',
          description: "Encoding quality: 'draft' (small), 'standard' (default), 'high' (sharp text/detail, 1080p) or 'max'. Use 'high' when the video contains text or fine detail.",
        },
        theme: {
          type: 'string',
          enum: Object.keys(THEMES),
          description: `Visual color theme preset (${Object.keys(THEMES).join(', ')}). Default dark.`,
        },
        creative_style: {
          type: 'string',
          enum: ['none', 'neon-tubes', 'ink-press', 'watercolor', 'paper-cut', 'product-launch', 'pixel-art'],
          description: 'Optional code-driven film treatment inspired by Lemo-Opuscar. Applied to generated motion prompts and compatible Canvas scenes; pixel-art effects can be authored with the pixelfx tool.',
        },
        shot_recipe: {
          type: 'string',
          description: 'Optional project-wide shot recipe; a scene-level shot_recipe overrides it. Native effects: spotlight-sweep adds a moving light, exploded-view spreads multiple vector actors, card-stack styles text rows as cards, and flying-words animates title/text. Recipes also guide compatible generated animation footage; other shot-card names are passed as prompt guidance.',
        },
        style: {
          type: 'string',
          enum: ANIMATION_STYLES,
          description: `Default visual rendering style for animation scenes (${ANIMATION_STYLES.join(', ')}). Choose cinematic for polished film-like people, places, products and motivational footage; anime for expressive cel-shaded characters; flat/cartoon for explicit Canvas character animation.`,
        },
        transition: { type: 'string', enum: TRANSITION_TYPES, description: 'Scene transition: fade (cross-dissolve, default), cut, slide-left, slide-up, wipe, zoom, circle-wipe, glitch' },
        vignette: { type: 'boolean', description: 'Subtle cinematic edge darkening. Default true.' },
        grain: { type: 'boolean', description: 'Add film grain for a textured, filmic look. Default false.' },
        grade: { type: 'object', description: 'Colour grade wash, e.g. {tint:"#ff6b35", alpha:0.12}.', properties: { tint: { type: 'string' }, alpha: { type: 'number' } } },
        voice: {
          type: 'string', enum: Object.keys(VOICES),
          description: `Narrator voice. ${Object.entries(VOICES).map(([k, v]) => `${k}: ${v}`).join('; ')}`,
        },
        voice_profile: { type: 'string', enum: Object.keys(VOICE_PROFILES), description: 'Optional PCM voice shaping profile: natural, child, elder, deep_hero, creature, or animal.' },
        speed: { type: 'number', description: 'Speaking speed 0.6-1.5, default 1' },
        narrate: { type: 'boolean', description: 'Set false to render silent even if scenes have narration' },
        music_prompt: { type: 'string', description: 'Optional prompt for a locally generated original soundtrack (for example, cinematic orchestral adventure with warm strings, 95 BPM). Uses the configured local MusicGen/Stable Audio service when available and is ducked under narration.' },
        audio_media_id: { type: 'string', description: 'Optional saved audio media_id, such as an audio_asset returned from local generation. The audio is mixed into this video.' },
        audio_tracks: {
          type: 'array',
          description: 'Optional editor-owned audio tracks with embedded audio data URLs, timeline offsets, gain, and role. Used by Animation Studio exports.',
          items: { type: 'object', properties: {
            data_url: { type: 'string' }, start_seconds: { type: 'number' }, gain: { type: 'number' }, role: { type: 'string', enum: ['music', 'dialogue', 'effects', 'ambience'] }, name: { type: 'string' },
          }, required: ['data_url'] },
        },
        soundtrack: {
          type: 'string', enum: ['none', 'ambient', 'march', 'upbeat'],
          description: "Optional fallback procedural score ('ambient', 'march', or 'upbeat'), automatically ducked under narration. Used when no generated music prompt is provided. Default 'none'.",
        },
        sfx: { type: 'boolean', description: 'Add subtle transition chimes on scene cuts. Default false.' },
      },
      required: ['scenes'],
    },
  },

  async execute(args, { signal, onProgress, continuityImages: sharedContinuityImages } = {}) {
    args = prepareVideoScenePrompts(args)
    const renderSpeedProfile = ['auto', 'realtime', 'animatediff-fast', 'quality'].includes(args.render_speed_profile)
      ? args.render_speed_profile
      : 'auto'
    const requireTemporalMotion = renderSpeedProfile === 'quality' || args.video_motion_mode === 'full-motion'
    if (renderSpeedProfile === 'quality') args.video_motion_mode = 'full-motion'
    // The AnimateDiff fast path deliberately prefers native local generation.
    // Keep its final timeline at a moderate rate; explicit user FPS is honored.
    if (renderSpeedProfile === 'animatediff-fast') {
      args.motion_provider = 'builtin'
      args.video_motion_mode = 'full-motion'
      args.video_memory_mode = 'low-vram'
    }
    if (['realtime', 'animatediff-fast'].includes(renderSpeedProfile) && args.fps == null) args.fps = 24
    const characterIds = new Set((args.characters || []).map(character => character.id))
    for (const [sceneIndex, scene] of (args.scenes || []).entries()) {
      if (scene.dialogue != null && !Array.isArray(scene.dialogue)) {
        return { success: false, error: `Scene ${sceneIndex + 1}: dialogue must be an array of {character_id, text} lines.` }
      }
      for (const line of scene.dialogue || []) {
        if (!characterIds.has(line?.character_id)) {
          return { success: false, error: `Scene ${sceneIndex + 1} dialogue references unknown character_id "${line?.character_id || ''}". Define it in characters[].` }
        }
      }
      const dialogueSpeakers = new Set((scene.dialogue || []).map(line => line.character_id))
      if (Array.isArray(scene.actors) && dialogueSpeakers.size) {
        scene.actors = scene.actors.map(actor => dialogueSpeakers.has(actor?.character_id) ? { ...actor, lipsync: true } : actor)
      }
    }
    const speakingCharacterIds = [...new Set((args.scenes || []).flatMap(scene => (scene.dialogue || []).map(line => line.character_id)))]
    const voiceChoices = Object.keys(VOICES)
    for (const [index, characterId] of speakingCharacterIds.entries()) {
      const character = (args.characters || []).find(item => item.id === characterId)
      if (character && !character.voice) character.voice = voiceChoices[index % voiceChoices.length] || DEFAULT_VOICE
    }
    // ─── Narration first: the voice decides how long each scene must be ───
    // Rendering to a fixed duration and hoping the line fits is how you get a
    // sentence cut in half at the cut.
    // Heavy engines load HERE, on first render — never in the initial bundle.
    const [{ paintFrame }, { encodeVideo }, {
      mixPcm, applyEdgeFades, normalizeSpeechPcm, planNarration, captionCues,
      synthesizeBed, synthesizeTransitionSfx, duckPcm, applyReverb,
    }, { synthesizeScene, cleanForSpeech, SAMPLE_RATE }, { saveMedia, getMedia },
    { World, Body }, { Sprite, WorldSpriteGroup }, { buildLipSyncFromCues }] = await Promise.all([
      import('../video/draw'),
      import('../video/encode'),
      import('../video/audio'),
      import('../video/speech'),
      import('../db'),
      import('../video/physics'),
      import('../video/sprites'),
      import('../video/lipSync'),
    ])
    const wantsSpeech = args.narrate !== false &&
      (args.scenes || []).some(s => cleanForSpeech(s?.narration) || (Array.isArray(s?.dialogue) && s.dialogue.some(line => cleanForSpeech(line?.text))))
    // Preserve the scene index even when one character voice fails. A failed
    // voice must not shift later dialogue onto the wrong scene or erase all
    // narration that already rendered successfully.
    let clips = new Array((args.scenes || []).length).fill(null)
    let voiceError = null
    const warnings = []
    const t = { narration_ms: 0, images_ms: 0, encode_ms: 0 }
    const mark = performance.now()

    // Generate temporal scene plates from prompts when local video models are
    // available. This keeps long-form production inside one resumable render
    // request; completed output segments continue to be checkpointed on disk.
    const generatedShots = (args.scenes || []).filter(scene => {
      if (scene?.type !== 'animation' || scene.motion_clip_url || scene.motion_clip_media_id) return false
      if (!scene.motion_prompt) {
        const fallbackPrompt = scene.prompt || scene.visual_prompt || scene.description || scene.narration
        if (typeof fallbackPrompt === 'string' && fallbackPrompt.trim()) {
          scene.motion_prompt = fallbackPrompt.trim()
        }
      }
      return !!scene.motion_prompt
    })
    let resolvedVideoMotionMode = ['auto', 'hybrid', 'full-motion'].includes(args.video_motion_mode) ? args.video_motion_mode : 'auto'
    if (generatedShots.length && renderSpeedProfile === 'realtime') {
      // A strict turnaround target cannot afford diffusion model loading or
      // per-scene image generation. Keep the structured scene, actors,
      // keyframes, supplied images and timeline effects, but let Canvas draw it.
      for (const scene of generatedShots) scene._canvasFallbackOnly = true
      resolvedVideoMotionMode = 'realtime-canvas'
      warnings.push('Real-time profile skipped AnimateDiff and per-scene diffusion. Scenes use Yogatik Canvas animation and any supplied images; this targets fast rendering but is not generated cinematic footage.')
      onProgress?.('Real-time Canvas profile · skipping diffusion generation')
    } else if (generatedShots.length) {
      // Auto is the no-extra-configuration default: use an installed temporal
      // model when available, then fall back to a detailed full-scene still.
      const rawLocalMotionModel = String(args.local_motion_model || '').trim()
      const localMotionModel = rawLocalMotionModel
      const motionProvider = args.motion_provider || 'auto'
      const requestedSvdModel = /svd|stable.video/i.test(localMotionModel) ? localMotionModel : ''
      const localTextVideoModel = requestedSvdModel ? undefined : localMotionModel || undefined
      const useLocalModels = ['auto', 'builtin'].includes(motionProvider)
      const useLocalArt = motionProvider !== 'fal'
      const localGen = useLocalArt ? await import('./localGen') : {}
      const localTextVideoGenTool = localGen.localTextVideoGenTool
      const localImageGenTool = localGen.localImageGenTool
      const localVideoGenTool = localGen.localVideoGenTool
      const localDiffusionApi = useLocalArt ? await import('../localDiffusion').catch(() => null) : null
      const cancelLocalDiffusion = localDiffusionApi?.cancelLocalDiffusion || (() => Promise.resolve())
      // Warm pool: probe once per session, reuse across renders instead of
      // re-probing every render. Prevents repeated status-check delays and
      // VRAM thrashing on 4 GB cards.
      const { backend, wasWarmed } = await acquireDiffusionBackend()
      if (wasWarmed) onProgress?.(`Local diffusion backend ${backend.kind || 'none'} warmed${backend.model ? ` (${backend.model})` : ''}`)
      const hasBuiltInDiffusion = backend.kind === 'builtin' && backend.ready
      const hasDistributedWorkers = Array.isArray(args.distributed_workers) && args.distributed_workers.some(isValidDistributedWorker)
      if (motionProvider !== 'fal' && !hasBuiltInDiffusion && !hasDistributedWorkers && !args.allow_procedural_fallback) {
        return {
          success: false,
          error: 'No local diffusion or valid distributed worker is ready. Start Local Diffusion in Settings → Providers & Keys, configure a worker URL, or set motion_provider="fal".',
        }
      }
      const diffStatus = backend.kind === 'builtin' ? backend.status : null
      const hasLocalImageModel = !!(useLocalArt && hasBuiltInDiffusion)
      const builtinVideoDetails = Array.isArray(diffStatus?.videoModelDetails)
        ? diffStatus.videoModelDetails.filter(model => model?.source === 'local_hf' && typeof model.name === 'string').map(model => model.name)
        : []
      const builtinVideoInventory = builtinVideoDetails.length
        ? builtinVideoDetails
        : (Array.isArray(diffStatus?.videoModels) ? diffStatus.videoModels.filter(name => typeof name === 'string') : [])
      const builtinSvdModel = builtinVideoInventory.find(name => /svd|stable.video/i.test(name))
      const hasDetectedTextVideoModel = builtinVideoInventory.some(isTextToVideoModel)
      const onlySvdTemporalModels = !localMotionModel && !!builtinSvdModel && !hasDetectedTextVideoModel
      const requestedMotionMode = ['auto', 'hybrid', 'full-motion'].includes(args.video_motion_mode) ? args.video_motion_mode : 'auto'
      const localVramBytes = Number(diffStatus?.vramTotal || diffStatus?.vram_total || 0)
      const hasTemporalModel = hasDetectedTextVideoModel || !!builtinSvdModel || !!localMotionModel
      const videoMotionMode = requestedMotionMode === 'auto'
        ? (motionProvider !== 'fal' && !hasTemporalModel && localVramBytes > 0 && localVramBytes <= 6 * 1024 ** 3 ? 'hybrid' : 'full-motion')
        : requestedMotionMode
      resolvedVideoMotionMode = videoMotionMode
      const selectedBuiltinVideoModel = localMotionModel || builtinVideoInventory.find(name => /animatediff|motion.adapter/i.test(name)) || backend.model || ''
      const usesBuiltinAnimateDiff = backend.kind === 'builtin'
        && (/animatediff|motion.adapter/i.test(selectedBuiltinVideoModel) || !selectedBuiltinVideoModel)
      if (renderSpeedProfile === 'animatediff-fast' && (!hasBuiltInDiffusion || !usesBuiltinAnimateDiff)) {
        return { success: false, error: 'AnimateDiff Fast needs the built-in AnimateDiff v1.5 model and a compatible SD 1.5 base checkpoint ready in Yogatik Local Diffusion.' }
      }
      if (videoMotionMode === 'hybrid') {
        warnings.push('Hybrid motion mode: standard scenes use generated scene art with camera movement; only scenes marked motion_priority="hero" use costly temporal video generation.')
      }
      const hasHunyuan15I2V = false
      let falApiKey = ''
      let falModelInfo = null
      let studioMediaGenTool = null
      if (motionProvider === 'fal') {
        const { getStoredStudioApiKey, getStudioModel } = await import('../mediaStudioCatalog')
        const requestedModel = args.motion_model === 'kling-3-standard' ? 'kling-3-std' : args.motion_model || 'kling-3-pro'
        falModelInfo = getStudioModel(requestedModel)
        falApiKey = getStoredStudioApiKey()
        if (!['kling-3-pro', 'kling-3-std', 'seedance-2.5', 'wan-2.7'].includes(requestedModel) || falModelInfo?.kind !== 'video') {
          warnings.push(`Unsupported Fal video model "${args.motion_model}"; using Kling 3 Pro for this render.`)
          falModelInfo = getStudioModel('kling-3-pro')
        }
        if (!falApiKey || !falApiKey.includes(':')) warnings.push('Fal was selected, but no valid Fal API key is saved in Creative Media Studio; cloud video generation is unavailable for these scenes.')
        if (falModelInfo?.id !== 'kling-3-pro' && falModelInfo?.id !== 'kling-3-std') {
          studioMediaGenTool = (await import('./mediaStudio')).studioMediaGenTool
        }
      }
      const continuityImages = sharedContinuityImages || new Map()
      const moeSchedule = planVideoMoeSchedule(generatedShots, {
        vramMb: localVramBytes > 0 ? Math.round(localVramBytes / (1024 * 1024)) : 4096,
      })
      let fatalMotionError = ''
      for (const [index, scene] of generatedShots.entries()) {
        if (signal?.aborted) break
        onProgress?.(`Generating motion shot ${index + 1} of ${generatedShots.length}`)
        const sceneStyle = scene.style || args.style || 'cinematic'
        const explicitCanvasStyle = ['flat', 'cartoon', 'blueprint', 'retro', 'sketch'].includes(String(sceneStyle).toLowerCase())
        const wantsBackgroundOnly = (scene.plate_mode || args.plate_mode) === 'background_only' || (scene.actors?.length > 0 && explicitCanvasStyle)
        const matchingCharacters = (args.characters || []).filter(character => (scene.actors || []).some(actor => actor.character_id === character.id))
        const castRefs = matchingCharacters.map(characterDesignPrompt)
        const storyPrompt = [
          storyBiblePrompt(args.story_bible),
          scene.story_beat && `Dramatic beat: ${scene.story_beat}.`,
          scene.emotional_turn && `Emotional turn in this shot: ${scene.emotional_turn}.`,
          scene.continuity_notes && `Continuity: ${scene.continuity_notes}.`,
        ].filter(Boolean).join(' ')
        const prompt = [
          scene.motion_prompt,
          animationStylePrompt(sceneStyle),
          storyPrompt,
          castRefs.length ? `Character design lock: ${castRefs.join('; ')}. Keep each recurring character's face, age, silhouette, hair, costume, palette and signature accessories unchanged; vary only the actions and expressions specified for this shot.` : '',
          scene.environment ? `Environment: ${scene.environment}.` : '',
          scene.camera ? `Camera: ${scene.camera}.` : '',
          scene.lighting ? `Lighting: ${scene.lighting}.` : '',
          `Visual style: ${sceneStyle}.`,
        ]
          .filter(Boolean).join(' ')
        const castOrder = [...new Set((scene.actors || []).map(actor => actor.character_id).filter(Boolean))]
        const castIds = [...castOrder].sort()
        const castKey = castIds.join('|')
        // Track references per character as well as per ensemble. A recurring
        // lead should keep their visual anchor when a later scene adds or drops
        // a supporting character.
        const continuityKeys = [...castOrder.map(id => `character:${id}`), ...(castKey ? [`cast:${castKey}`] : [])]
        const clipFps = usesBuiltinAnimateDiff ? 8 : 24
        const sceneDuration = Math.max(0.5, Number(scene.duration) || 3)
        const loopFastAnimateDiff = renderSpeedProfile === 'animatediff-fast' && usesBuiltinAnimateDiff
        const cloudMaxSeconds = Math.max(5, ...(falModelInfo?.durations || []).map(value => Number.parseFloat(value) || 0))
        const maxClipSeconds = motionProvider === 'fal' ? cloudMaxSeconds : usesBuiltinAnimateDiff ? 2 : 129 / clipFps
        const allowTemporalForScene = motionProvider === 'fal' || videoMotionMode === 'full-motion' || scene.motion_priority === 'hero'
        const motionSegments = []
        let coveredSeconds = 0
        let segmentIndex = 0
        let generationError = ''
        let environmentPlateUrl = null
        let chainedReference = null
        const abortBuiltin = () => {
          cancelLocalDiffusion().catch(() => {})
        }
        signal?.addEventListener('abort', abortBuiltin, { once: true })
        try {
          while (!signal?.aborted && coveredSeconds < sceneDuration - 1e-3 && (!loopFastAnimateDiff || segmentIndex === 0)) {
            const clipSeconds = Math.min(maxClipSeconds, sceneDuration - coveredSeconds)
            // Hunyuan's temporal latent works in 4n+1 frames. Use its full
            // supported window, and chain another generated shot when the
            // scene is longer so the action does not freeze after five seconds.
            const requestedFrames = Math.ceil(clipSeconds * clipFps)
            const clipFrames = usesBuiltinAnimateDiff
              ? Math.min(16, Math.max(8, requestedFrames))
              : Math.min(129, Math.max(9, Math.round((requestedFrames - 1) / 4) * 4 + 1))
            const previousReference = chainedReference || continuityKeys.map(key => continuityImages.get(key)).find(Boolean) || null
            const startProgress = coveredSeconds / sceneDuration
            const endProgress = Math.min(1, (coveredSeconds + clipSeconds) / sceneDuration)
            const performance = motionPerformanceDirection(scene, args.characters, startProgress, endProgress, endProgress >= 1 - 1e-3)
            const segmentPrompt = [
              prompt,
              performance.length ? `Character performance: ${performance.join('; ')}.` : '',
              segmentIndex ? `This is motion continuation ${segmentIndex + 1} of the same scene. Continue naturally from the supplied final-frame reference; preserve character identity, action, environment, camera and lighting without resetting the movement.` : '',
            ].filter(Boolean).join(' ')
            onProgress?.(`Generating motion shot ${index + 1} of ${generatedShots.length} · continuation ${segmentIndex + 1}`)
            let generated = {
              success: false,
              error: allowTemporalForScene ? 'no temporal video provider was selected' : 'hybrid mode reserved temporal generation for hero scenes',
            }
            try {
              // Paid Fal generation is used only when explicitly selected.
              if (motionProvider === 'fal' && (!falApiKey || !falApiKey.includes(':'))) {
                generated = { success: false, error: 'Fal was selected but no valid Fal API key is saved.' }
              } else if (motionProvider === 'fal' && falApiKey && !signal?.aborted && ['kling-3-pro', 'kling-3-std'].includes(falModelInfo?.id)) {
                try {
                  const { generateFalVideoClip } = await import('./falVideo')
                  let composedReference = null
                  try {
                    let falReference = previousReference || scene.image_url || null
                    if (!falReference && matchingCharacters.some(character => character.reference_image_url)) {
                      composedReference = await composeCharacterReferences(matchingCharacters)
                      falReference = composedReference
                    }
                    generated = await generateFalVideoClip({
                      apiKey: falApiKey,
                      prompt: segmentPrompt,
                      durationSec: clipSeconds,
                      referenceImageUrl: falReference,
                      model: falModelInfo.id === 'kling-3-std' ? 'kling-3-standard' : 'kling-3-pro',
                      aspectRatio: (args.width || 16) >= (args.height || 9) ? '16:9' : '9:16',
                      signal,
                      onProgress: progress => onProgress?.(progress?.message || `Fal generation ${progress?.progress || 0}%`),
                    })
                  } finally {
                    if (composedReference?.startsWith('blob:')) URL.revokeObjectURL(composedReference)
                  }
                } catch (error) {
                  if (signal?.aborted || motionProvider === 'fal') throw error
                  warnings.push(`Scene ${scene.startFrame ?? index + 1}: Fal motion generation failed (${error?.message || 'provider error'}); falling back to Yogatik’s built-in scene-art animation.`)
                  generated = { success: false, error: error?.message || String(error) }
                }
              }
              if (!generated?.success && motionProvider === 'fal' && falApiKey?.includes(':') && studioMediaGenTool && !signal?.aborted) {
                const supportedDurations = (falModelInfo?.durations || ['5s'])
                  .map(value => ({ label: String(value), seconds: Number.parseFloat(value) }))
                  .filter(value => Number.isFinite(value.seconds))
                  .sort((a, b) => a.seconds - b.seconds)
                const selectedDuration = supportedDurations.find(value => value.seconds >= clipSeconds) || supportedDurations.at(-1) || { label: '5s', seconds: 5 }
                const frameRatio = (args.width || 16) / Math.max(1, args.height || 9)
                const aspectRatio = (falModelInfo?.aspectRatios || []).reduce((best, candidate) => {
                  if (!best) return candidate
                  const ratioOf = value => {
                    const [width, height] = value.split(':').map(Number)
                    return width / height
                  }
                  return Math.abs(Math.log(ratioOf(candidate) / frameRatio)) < Math.abs(Math.log(ratioOf(best) / frameRatio)) ? candidate : best
                }, '') || '16:9'
                const referenceImage = (falModelInfo?.supportsStartFrame && (previousReference || scene.image_url)) || undefined
                const result = await studioMediaGenTool.execute({
                  prompt: segmentPrompt,
                  model: falModelInfo.id,
                  kind: 'video',
                  aspect_ratio: aspectRatio,
                  duration: selectedDuration.label,
                  resolution: '1080p',
                  motion: 6,
                  start_frame_url: referenceImage,
                }, {
                  signal,
                  onProgress: progress => onProgress?.(`Generating ${falModelInfo.name} · ${progress?.message || `${progress?.progress || 0}%`}`),
                })
                generated = result?.success
                  ? {
                    ...result,
                    provider: 'fal',
                    model_family: result.model_name || falModelInfo.name,
                    video_url: result.media_url,
                    duration_sec: selectedDuration.seconds,
                    fps: 24,
                    frames: Math.round(selectedDuration.seconds * 24),
                    reference_conditioned: !!referenceImage,
                  }
                  : { success: false, error: result?.error || 'Fal did not return a video.' }
              }
              // Start the first shot from cast references or a generated still;
              // later clips use the prior clip's final frame as their anchor.
              const explicitLocalModel = localMotionModel
              const chosenModelSupportsI2V = !explicitLocalModel || /hunyuan.*(?:1[._]?5|15).*i2v/i.test(explicitLocalModel)
              if (!generated?.success && allowTemporalForScene && useLocalModels && hasHunyuan15I2V && chosenModelSupportsI2V && !signal?.aborted) {
                let referenceImage = previousReference || scene.image_url || null
                let still = null
                let composedReference = null
                if (!referenceImage && matchingCharacters.some(character => character.reference_image_url)) {
                  composedReference = await composeCharacterReferences(matchingCharacters)
                  referenceImage = composedReference
                }
                if (!referenceImage) {
                  const referenceSize = localPlateSize(args.width, args.height, diffStatus)
                  still = await localImageGenTool.execute({ prompt: segmentPrompt, provider: motionProvider, ...referenceSize })
                  referenceImage = still.success ? still.display_url : null
                }
                try {
                  if (referenceImage && !signal?.aborted) {
                    generated = await localTextVideoGenTool.execute({
                      prompt: segmentPrompt,
                      provider: motionProvider,
                      reference_image_url: referenceImage,
                      frames: clipFrames,
                      fps: clipFps,
                      memory_mode: args.video_memory_mode || 'auto',
                      diffusion_model: localTextVideoModel,
                      retain: false,
                    }, { builtinStatus: diffStatus })
                  }
                } finally {
                  if (still?.display_url?.startsWith('blob:')) URL.revokeObjectURL(still.display_url)
                  if (composedReference?.startsWith('blob:')) URL.revokeObjectURL(composedReference)
                }
              }
              if (!generated?.success && Array.isArray(args.distributed_workers) && args.distributed_workers.length > 0 && !signal?.aborted) {
                generated = await dispatchDistributedClip(args.distributed_workers, index, {
                  prompt: segmentPrompt,
                  frames: clipFrames,
                  fps: clipFps,
                  steps: args.steps || (loopFastAnimateDiff ? 4 : 6),
                })
              }
              if (!generated?.success && allowTemporalForScene && !signal?.aborted && useLocalModels && !requestedSvdModel && !onlySvdTemporalModels) {
                const isDistilledModel = /lightning|lcm|turbo|ltx|causvid/i.test(selectedBuiltinVideoModel || '')
                const fastSize = (args.width && args.height && args.width > args.height) ? { width: 896, height: 512 } : { width: 768, height: 768 }
                generated = await localTextVideoGenTool.execute({
                  prompt: segmentPrompt,
                  provider: motionProvider,
                  frames: clipFrames,
                  fps: clipFps,
                  memory_mode: args.video_memory_mode || 'auto',
                  diffusion_model: localTextVideoModel,
                  steps: args.steps || (isDistilledModel ? 6 : 16),
                  use_lcm: isDistilledModel,
                  teacache: true,
                  rife_interpolate: true,
                  attention: 'sage_attention',
                  precision: 'fp16',
                  framepack: true,
                  sparse_videogen: true,
                  diffusion_forcing: true,
                  self_forcing_kv_cache: true,
                  pyramid_flow: true,
                  world_model_interactive: !!args.world_model_interactive,
                  latent_edit: !!args.latent_edit,
                  tensorrt: true,
                  directml_fallback: true,
                  webgpu_upscale: typeof navigator !== 'undefined' && !!navigator.gpu,
                  rust_pipeline: !!globalThis.window?.__YOGATIK_RUST__,
                  moe_plan: moeSchedule[index] || null,
                  dormant_unload: (!localVramBytes || localVramBytes <= 6 * 1024 ** 3)
                    && endProgress >= 1 - 1e-3
                    && !!moeSchedule[index]?.dormantAfterStage,
                  ...(loopFastAnimateDiff ? fastSize : {}),
                  retain: false,
                }, { builtinStatus: diffStatus })
              }

              // Stable Video Diffusion is image-to-video, so feed it a real
              // reference frame from the scene/continuity or generate one
              // locally before invoking the temporal pipeline.
              const svdProvider = builtinSvdModel || requestedSvdModel ? 'builtin' : null
              const svdModel = requestedSvdModel || builtinSvdModel
              if (!generated.success && allowTemporalForScene && !signal?.aborted && useLocalModels && svdProvider) {
                let referenceImage = previousReference || scene.image_url || null
                let still = null
                let composedReference = null
                try {
                  if (!referenceImage && matchingCharacters.some(character => character.reference_image_url)) {
                    composedReference = await composeCharacterReferences(matchingCharacters)
                    referenceImage = composedReference
                  }
                  if (!referenceImage && hasLocalImageModel && localImageGenTool) {
                    const referenceSize = localPlateSize(args.width || 848, args.height || 480, diffStatus)
                    still = await localImageGenTool.execute({ prompt: segmentPrompt, provider: motionProvider, ...referenceSize })
                    referenceImage = still.success ? still.display_url : null
                  }
                  if (referenceImage && !signal?.aborted) {
                    generated = await localVideoGenTool.execute({
                      image_url: referenceImage,
                      provider: svdProvider,
                      checkpoint: svdModel || undefined,
                      frames: Math.min(25, Math.max(2, Math.ceil(clipSeconds * 6))),
                      fps: 6,
                      steps: args.steps || 8,
                      dormant_unload: (!localVramBytes || localVramBytes <= 6 * 1024 ** 3)
                        && endProgress >= 1 - 1e-3
                        && !!moeSchedule[index]?.dormantAfterStage,
                      framepack: true,
                      sparse_videogen: true,
                    })
                  } else {
                    generated = { success: false, error: 'Stable Video Diffusion needs a source image. Add a shot reference image or install a local image model for the generated starting frame.' }
                  }
                } catch (error) {
                  generated = { success: false, error: error?.message || String(error) }
                } finally {
                  if (still?.display_url?.startsWith('blob:')) URL.revokeObjectURL(still.display_url)
                  if (composedReference?.startsWith('blob:')) URL.revokeObjectURL(composedReference)
                }
              }

              // If only image generation is available, generate a full keyframe
              // illustration plate (with Ken Burns motion) or a background-only
              // plate behind animated Canvas actors when requested.
              if (!generated.success && !signal?.aborted && motionProvider !== 'fal' && !scene.image_url && renderSpeedProfile !== 'animatediff-fast' && !requireTemporalMotion) {
                const plateSize = localPlateSize(args.width, args.height, diffStatus)
                const platePrompt = wantsBackgroundOnly
                  ? [
                    'Create a detailed cinematic environment background plate only. No people, characters, animals, text, signs, or logos.',
                    animationStylePrompt(sceneStyle),
                    scene.environment ? `Setting: ${scene.environment}.` : '',
                    scene.motion_prompt ? `Use this story context only to guide the location mood and environmental details; do not depict its characters or actions: ${scene.motion_prompt}.` : '',
                    scene.camera ? `Composition: ${scene.camera}.` : 'Wide establishing composition with clear foreground, middle distance, and background.',
                    scene.lighting ? `Lighting: ${scene.lighting}.` : '',
                    sceneStyle ? `Art direction: ${sceneStyle}.` : 'Natural cinematic color, coherent perspective, believable materials and fine environmental detail.',
                  ].filter(Boolean).join(' ')
                  : [
                    'Create one complete, polished cinematic scene still. Depict the prompted subjects and action in the environment; make the people and key story objects clear and prominent, with a composed foreground, midground and background. This is a film frame, not a storyboard panel or an empty background plate.',
                    prompt,
                    'Use natural anatomy, believable faces, rich specific production design, directional light, atmospheric depth, intentional lensing and a cohesive color grade. No captions, text, logos, watermarks, split panels or duplicated people.',
                  ].filter(Boolean).join(' ')
                if (hasLocalImageModel && localImageGenTool) {
                  const keyframeStill = await localImageGenTool.execute({
                    prompt: platePrompt,
                    provider: motionProvider,
                    ...plateSize,
                    ...(sceneStyle === 'anime' ? { anime_preset: args.anime_preset || 'anime_modern' } : {}),
                  })
                  if (keyframeStill.success && keyframeStill.display_url && !signal?.aborted) {
                    environmentPlateUrl = keyframeStill.display_url
                    if (!wantsBackgroundOnly) {
                      scene._generatedIllustrationPlate = true
                      scene._generatedPlateStyle = sceneStyle
                      scene.motion_clip_overlay = false
                      scene.motion = scene.motion || ['in', 'out', 'left', 'right'][index % 4]
                    }
                  } else if (keyframeStill.display_url?.startsWith('blob:')) {
                    URL.revokeObjectURL(keyframeStill.display_url)
                    generationError = keyframeStill.error || 'Local image generation returned no usable scene image.'
                  } else {
                    generationError = keyframeStill.error || 'Local image generation returned no usable scene image.'
                  }
                } else {
                  scene._canvasFallbackOnly = true
                  generationError = motionProvider === 'fal'
                    ? 'The selected cloud video provider did not return a clip; local image generation was not selected.'
                    : 'Yogatik Local Diffusion is not installed or has no image model ready.'
                }
              }
            } catch (error) {
              generated = { success: false, error: error?.message || String(error) }
            }

            if (generated?.success && !generated.video_url && !generated.media_id) {
              generated = { success: false, error: 'The video provider reported success but returned no playable clip.' }
            }
            if (!generated?.success) {
              generationError ||= environmentPlateUrl
                ? 'no compatible temporal video model was available'
                : generated?.error || 'no compatible video model is available'
              if (renderSpeedProfile === 'animatediff-fast') {
                return { success: false, error: `AnimateDiff fast generation failed for scene ${index + 1}: ${generationError}` }
              }
              break
            }
            if (generated.reference_conditioned && generated.video_url) {
              const nextReference = await extractMotionReference(generated.video_url, generated.fps || clipFps)
              if (nextReference) {
                const previousReferences = new Set(continuityKeys.map(key => continuityImages.get(key)).filter(Boolean))
                if (castKey) {
                  for (const key of continuityKeys) continuityImages.set(key, nextReference)
                }
                chainedReference = nextReference
                for (const reference of previousReferences) {
                  if (reference.startsWith('blob:') && reference !== chainedReference && ![...continuityImages.values()].includes(reference)) {
                    URL.revokeObjectURL(reference)
                  }
                }
              }
            }
          const actualDuration = Number(generated.duration_sec) || (Number(generated.frames) > 0 && Number(generated.fps) > 0 ? Number((generated.frames / generated.fps).toFixed(2)) : clipSeconds)
            const videoUrl = generated.media_id ? null : generated.video_url
            motionSegments.push({ video_url: videoUrl, media_id: generated.media_id ? String(generated.media_id) : null, fps: Number(generated.fps) || clipFps, duration_sec: actualDuration, frames: generated.frames, provider: generated.provider || 'yogatik-local-diffusers', model: generated.model_family || generated.model || null, seed: Number.isFinite(generated.seed) ? generated.seed : null, memory_mode: generated.memory_mode || null })
            if (generated.media_id && generated.video_url?.startsWith('blob:')) URL.revokeObjectURL(generated.video_url)
            coveredSeconds += Math.max(1 / clipFps, actualDuration)
            segmentIndex++
          }
        } catch (error) {
          generationError = error?.message || String(error)
        } finally {
          signal?.removeEventListener('abort', abortBuiltin)
          if (!castKey && chainedReference?.startsWith('blob:')) URL.revokeObjectURL(chainedReference)
        }

        if (motionSegments.length) {
          if (environmentPlateUrl?.startsWith('blob:')) URL.revokeObjectURL(environmentPlateUrl)
          scene._motionSegments = motionSegments
          scene.motion_clip_fps = motionSegments[0].fps
          // These generated clips already depict the prompted cast. Overlaying
          // the Canvas actors would duplicate characters in every segment.
          scene.motion_clip_overlay = false
          if (loopFastAnimateDiff) {
            scene.motion_clip_loop = true
            scene.motion_clip_pingpong = true
            warnings.push(`Scene ${scene.startFrame ?? index + 1}: one ${Number((motionSegments[0].duration_sec || 2).toFixed(2))}s AnimateDiff clip is played forward and backward to fill ${Number(sceneDuration.toFixed(1))}s for faster completion.`)
          } else if (coveredSeconds < sceneDuration - 1 / clipFps) {
            if (requireTemporalMotion) {
              fatalMotionError = `Full-motion render stopped after ${Number(coveredSeconds.toFixed(2))}s of ${Number(sceneDuration.toFixed(2))}s in scene ${scene.startFrame ?? index + 1}${generationError ? `: ${generationError}` : '.'}`
            } else {
              warnings.push(`Scene ${scene.startFrame ?? index + 1}: generated ${Number(coveredSeconds.toFixed(2))}s of ${Number(sceneDuration.toFixed(2))}s of requested motion${generationError ? ` before generation stopped (${generationError})` : ''}; the final generated frame holds for the remaining scene time.`)
            }
          }
        } else {
          if (requireTemporalMotion) {
            if (environmentPlateUrl?.startsWith('blob:')) URL.revokeObjectURL(environmentPlateUrl)
            fatalMotionError = `Full-motion render could not generate temporal footage for scene ${scene.startFrame ?? index + 1}: ${generationError || 'no compatible video model is ready'}. No still-image or Canvas substitute was rendered.`
          } else if (environmentPlateUrl && !scene.image_url) {
            scene._generatedEnvironmentPlateUrl = environmentPlateUrl
            if (wantsBackgroundOnly) {
              scene._generatedEnvironmentPlate = true
              const actorDetail = scene.actors?.length ? 'with animated Canvas characters' : 'without Canvas actors'
              warnings.push(`Scene ${scene.startFrame ?? index + 1}: temporal generation unavailable (${generationError || 'no compatible video model'}); using a generated detailed environment plate ${actorDetail} because background-only mode was requested.`)
            } else {
              scene._generatedIllustrationPlate = true
              scene._generatedPlateStyle = sceneStyle
              scene.motion_clip_overlay = false
              scene.motion = scene.motion || ['in', 'out', 'left', 'right'][index % 4]
              warnings.push(`Scene ${scene.startFrame ?? index + 1}: no temporal video model was available (${generationError || 'no compatible video model'}); using a full-scene ${sceneStyle} image with smooth camera movement. The subjects are pictured but are not independently animated.`)
            }
          } else if (scene.image_url || scene.url) {
            warnings.push(`Scene ${scene.startFrame ?? index + 1}: no temporal video model was available (${generationError || 'no compatible video model'}); using the supplied still image with Canvas motion.`)
          } else {
            scene._canvasFallbackOnly = true
            warnings.push(`Scene ${scene.startFrame ?? index + 1}: motion or local scene-image generation unavailable (${generationError || 'no compatible local video or image model'}); using Yogatik's procedural Canvas environment${scene.actors?.length ? ' and illustrated character actors' : ''}.`)
          }
        }
        if (fatalMotionError) break
      }
      if (!sharedContinuityImages) {
        for (const reference of continuityImages.values()) {
          if (reference?.startsWith('blob:')) URL.revokeObjectURL(reference)
        }
      }
      if (fatalMotionError) return { success: false, error: fatalMotionError }
    }

    // Run TTS narration generation in parallel with motion generation
    let narrationWarnings = []

    async function generateNarration() {
      if (!wantsSpeech) return { clips, voiceError: null, warnings: [] }
      const localClips = new Array((args.scenes || []).length).fill(null)
      let localVoiceError = null
      const localWarnings = []
      try {
        for (const [sceneIndex, scene] of args.scenes.entries()) {
          const speechParts = []
          const cues = []
          const speakerCues = {}
          let cursorSec = 0
          let sampleRate = SAMPLE_RATE
          const lines = []
          if (cleanForSpeech(scene?.narration)) {
            lines.push({ text: scene.narration, voice: scene.voice || args.voice, speed: scene.speed ?? args.speed, voiceProfile: scene.voice_profile || args.voice_profile || 'natural' })
          }
          for (const line of scene?.dialogue || []) {
            if (!cleanForSpeech(line?.text)) continue
            const character = (args.characters || []).find(item => item.id === line.character_id)
            if (!character) throw new Error(`Scene ${sceneIndex + 1} dialogue references unknown character_id "${line.character_id}". Define it in characters[].`)
            lines.push({
              text: line.text,
              speakerId: character.id,
              speakerName: character.name || character.id,
              voice: line.voice || character.voice || scene.voice || args.voice,
              speed: line.speed ?? character.voice_speed ?? scene.speed ?? args.speed,
              voiceProfile: line.voice_profile || character.voice_profile || scene.voice_profile || args.voice_profile || 'natural',
              pauseAfter: line.pause_after,
            })
          }
          if (!lines.length) continue

          for (const [lineIndex, line] of lines.entries()) {
            let result
            try {
              result = await synthesizeScene(line.text, { voice: line.voice, speed: line.speed })
            } catch (error) {
              const speaker = line.speakerName ? ` for ${line.speakerName}` : ''
              const message = `Scene ${sceneIndex + 1}: voice generation${speaker} failed (${error?.message || error}); other narration will be preserved.`
              localVoiceError ||= error?.message || String(error)
              localWarnings.push(message)
              continue
            }
            if (!result?.pcm?.length) continue
            const sourcePcm = resamplePcm(result.pcm, result.sampleRate || SAMPLE_RATE, sampleRate)
            const profile = VOICE_PROFILES[line.voiceProfile] ? line.voiceProfile : 'natural'
            const pcm = shapeCharacterVoicePcm(sourcePcm, { profile, sampleRate })
            const cueScale = sourcePcm.length ? pcm.length / sourcePcm.length : 1
            speechParts.push(pcm)
            for (const cue of result.cues || captionCues(line.text, result.seconds)) {
              const cueText = line.speakerName ? `${line.speakerName}: ${cue.text}` : cue.text
              const cueStart = (Number(cue.start) || 0) * cueScale
              const cueEnd = (Number(cue.end) || 0) * cueScale
              const absoluteCue = { text: cueText, start: cursorSec + cueStart, end: cursorSec + cueEnd, ...(line.speakerId ? { speaker_id: line.speakerId } : {}) }
              cues.push(absoluteCue)
              if (line.speakerId) (speakerCues[line.speakerId] ||= []).push({ ...cue, start: cursorSec + cueStart, end: cursorSec + cueEnd })
            }
            cursorSec += pcm.length / sampleRate
            if (lineIndex < lines.length - 1) {
              const pause = line.pauseAfter == null ? 0.24 : Math.max(0, Math.min(2, Number(line.pauseAfter) || 0))
              if (pause) {
                const silence = new Float32Array(Math.round(pause * sampleRate))
                speechParts.push(silence)
                cursorSec += silence.length / sampleRate
              }
            }
          }
          if (!speechParts.some(part => part.length)) continue
          const totalSamples = speechParts.reduce((total, part) => total + part.length, 0)
          const combined = new Float32Array(totalSamples)
          let offset = 0
          for (const part of speechParts) { combined.set(part, offset); offset += part.length }
          const normalized = applyEdgeFades(normalizeSpeechPcm(combined), sampleRate)
          localClips[sceneIndex] = { pcm: normalized, sampleRate, seconds: normalized.length / sampleRate, cues, speakerCues }
        }
      } catch (e) {
        localVoiceError = e?.message || String(e)
        localWarnings.push(`Narration stopped early (${localVoiceError}); successfully generated speech was retained.`)
      }
      return { clips: localClips, voiceError: localVoiceError, warnings: localWarnings }
    }

    // Start both in parallel: motion generation already started above, now await both
    const [narrationResult] = await Promise.all([
      generateNarration(),
      // Motion generation already completed in the generatedShots block above
      Promise.resolve()
    ])

    clips = narrationResult.clips
    voiceError = narrationResult.voiceError
    narrationWarnings = narrationResult.warnings
    warnings.push(...narrationWarnings)

    t.narration_ms = Math.round(performance.now() - mark)

    const plan = clips.some(clip => clip?.pcm?.length)
      ? planNarration(args.scenes.map((s, i) => ({
        seconds: Number(s.duration) || 0,
        speechSec: clips[i]?.seconds || 0,
      })))
      : null

    let spec
    try {
      spec = normalizeSpec(plan
        ? { ...args, scenes: args.scenes.map((s, i) => ({ ...s, duration: plan.durations[i] })) }
        : args)
    } catch (e) {
      return { success: false, error: e.message }
    }

    // Subtitles are cued against the scene's final length, so they track the
    // voice even after the scene was stretched to fit it.
    let audio = null
    const mixClips = []
    const speechRanges = []
    const generatedMusic = []
    if (plan) {
      const LEAD = 0.35   // matches planNarration's lead-in
      spec.scenes.forEach((scene, i) => {
        const clip = clips[i]
        if (!clip?.pcm.length) return
        const startSec = scene.startFrame / spec.fps + LEAD
        const targetRate = SAMPLE_RATE
        const sourceRate = clip.sampleRate || targetRate
        const pcm = sourceRate === targetRate ? clip.pcm : (() => {
          const length = Math.round(clip.pcm.length * targetRate / sourceRate)
          const out = new Float32Array(length)
          for (let j = 0; j < length; j++) out[j] = clip.pcm[Math.min(clip.pcm.length - 1, Math.round(j * sourceRate / targetRate))]
          return out
        })()
        mixClips.push({ pcm, startSec })
        speechRanges.push({ startSec, endSec: startSec + pcm.length / targetRate })
        // Cues are scene-relative, and the voice starts after the lead-in.
        const rawCues = clip.cues?.length ? clip.cues : captionCues(args.scenes[i].narration, clip.seconds)
        scene._cues = rawCues.map(c => ({ ...c, start: c.start + LEAD, end: c.end + LEAD }))
      })
      // Lip-sync tracks for any scene whose actor(s) opt in with `lipsync:true`.
      spec.scenes.forEach((scene, i) => {
        const clip = clips[i]
        if (clip?.cues?.length) {
          const cues = clip.cues.map(c => ({ ...c, start: c.start + 0.35, end: c.end + 0.35 }))
          if (Object.keys(clip.speakerCues || {}).length) {
            scene._lipsyncBySpeaker = Object.fromEntries(Object.entries(clip.speakerCues).map(([speakerId, speakerLines]) => [
              speakerId,
              buildLipSyncFromCues(speakerLines.map(c => ({ ...c, start: c.start + 0.35, end: c.end + 0.35 })), clip.seconds + 0.35),
            ]))
          } else {
            scene._lipsync = buildLipSyncFromCues(cues, clip.seconds + 0.35)
          }
        }
      })
    }
    // Combine saved generated tracks,
    // and the local MusicGen/Stable Audio bridge with the same video mix.
    if (args.audio_media_id) {
      try {
        const saved = await getMedia(args.audio_media_id)
        if (!saved?.blob) throw new Error('Saved audio asset was not found.')
        generatedMusic.push(await decodeAudioBlob(saved.blob))
      } catch (error) {
        warnings.push(`Saved audio could not be loaded (${error?.message || error}).`)
      }
    }
    if (args.music_prompt) {
      try {
        onProgress?.('Generating soundtrack')
        const mediaBridge = globalThis.window?.__YOGATIK_MEDIA__
        if (!mediaBridge?.musicGenerate) throw new Error('The local MusicGen/Stable Audio service is only available in the desktop app.')
        const result = await mediaBridge.musicGenerate({
          prompt: String(args.music_prompt).slice(0, 2000),
          durationSeconds: Math.min(120, Math.ceil(spec.durationSec)),
        })
        if (!result?.success || !result.bytes) throw new Error(result?.error || 'Music generation returned no audio.')
        generatedMusic.push(await decodeAudioBlob(base64AudioBlob(result.bytes, result.mime || 'audio/wav')))
      } catch (error) {
        warnings.push(`Generated soundtrack unavailable (${error?.message || error}).`)
      }
    }
    for (const track of generatedMusic) {
      const pcm = resamplePcm(track.pcm, track.sampleRate, SAMPLE_RATE)
      const stem = placeAudioStem({
        pcm, startSec: 0, partStartSec: Number(args._partStartSeconds) || 0,
        durationSec: spec.durationSec, sampleRate: SAMPLE_RATE, loop: true,
        fadeIn: 0.35, fadeOut: 1.25, finalPart: !args._totalParts || args._partNumber === args._totalParts,
      })
      if (stem) mixClips.push({ ...stem, pcm: duckPcm(stem.pcm, speechRanges, SAMPLE_RATE) })
    }
    for (const track of args.audio_tracks || []) {
      try {
        if (typeof track?.data_url !== 'string' || !/^data:audio\//i.test(track.data_url)) throw new Error('Only embedded audio data URLs are accepted for editor tracks.')
        const response = await fetch(track.data_url)
        if (!response.ok) throw new Error(`Audio track could not be read (${response.status}).`)
        const decoded = await decodeAudioBlob(await response.blob())
        const pcm = resamplePcm(decoded.pcm, decoded.sampleRate, SAMPLE_RATE)
        const rawGain = Number(track.gain)
        const gain = Number.isFinite(rawGain) ? Math.max(0, Math.min(2, rawGain)) : 1
        const role = ['music', 'ambience', 'dialogue', 'effects'].includes(track.role) ? track.role : 'music'
        const stem = placeAudioStem({
          pcm, startSec: track.start_seconds, partStartSec: Number(args._partStartSeconds) || 0,
          durationSec: spec.durationSec, sampleRate: SAMPLE_RATE, gain,
          loop: !!track.loop && (role === 'music' || role === 'ambience'),
          fadeIn: track.fade_in, fadeOut: track.fade_out,
          finalPart: !args._totalParts || args._partNumber === args._totalParts,
        })
        if (!stem) continue
        if (role === 'music' || role === 'ambience') stem.pcm = duckPcm(stem.pcm, speechRanges, SAMPLE_RATE)
        mixClips.push(stem)
      } catch (error) {
        warnings.push(`Audio track ${String(track?.name || '').slice(0, 80) || 'unnamed'} could not be mixed (${error?.message || error}).`)
      }
    }
    const soundtrack = args.soundtrack && args.soundtrack !== 'none' ? args.soundtrack : null
    if (args.music_prompt && soundtrack && generatedMusic.length === 0) {
      warnings.push(`Generated music was unavailable; a procedural ${soundtrack} soundtrack was mixed instead.`)
    }
    if (soundtrack && generatedMusic.length === 0) {
      const rawBed = synthesizeBed(spec.durationSec, SAMPLE_RATE, { style: soundtrack })
      const wetBed = applyReverb(rawBed, SAMPLE_RATE, { mix: 0.22 })
      const ducked = duckPcm(wetBed, speechRanges, SAMPLE_RATE)
      mixClips.push({ pcm: ducked, startSec: 0 })
    }
    if (args.sfx && spec.scenes.length > 1) {
      const sfxType = spec.transition === 'slide-left' || spec.transition === 'slide-up'
        ? 'whoosh'
        : spec.transition === 'zoom' ? 'riser'
          : spec.transition === 'cut' ? 'impact' : 'chime'
      const chime = synthesizeTransitionSfx(SAMPLE_RATE, { type: sfxType })
      for (let i = 1; i < spec.scenes.length; i++) {
        mixClips.push({ pcm: chime, startSec: spec.scenes[i].startFrame / spec.fps })
      }
    }
    if (mixClips.length) {
      audio = {
        pcm: mixPcm(mixClips, SAMPLE_RATE, spec.durationSec),
        sampleRate: SAMPLE_RATE,
      }
    }

    const canvas = document.createElement('canvas')
    canvas.width = spec.width
    canvas.height = spec.height
    const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true })
    if (!ctx) return { success: false, error: 'Canvas 2D is unavailable in this browser.' }

    // Decode stills up front; animated footage plates are decoded on demand
    // inside the frame loop so long clips do not need every frame in memory.
    const imagesAt = performance.now()
    await Promise.all(spec.scenes.map(async (s) => {
      const generatedPlateUrl = s._generatedEnvironmentPlateUrl
      const url = generatedPlateUrl || s.image_url || s.url
      if ((s.type === 'image' || s.type === 'split' || s.type === 'animation') && url) {
        try {
          s._image = await loadImage(url)
        } catch (imgErr) {
          console.warn('[video_render] Could not load image for scene:', url, imgErr?.message || imgErr)
          s._image = null
          s._sceneImageLoadFailed = true
          s._generatedIllustrationPlate = false
          s._generatedEnvironmentPlate = false
          if (s.type === 'animation') s._canvasFallbackOnly = true
          const fallback = s.type === 'animation' ? 'the Canvas environment and actors were used' : 'the built-in image placeholder was used'
          warnings.push(`Scene ${s.startFrame}: scene image could not be loaded (${imgErr?.message || 'decode failed'}); ${fallback}.`)
        } finally {
          if (generatedPlateUrl?.startsWith('blob:')) URL.revokeObjectURL(generatedPlateUrl)
          delete s._generatedEnvironmentPlateUrl
        }
      }
    }))

    t.images_ms = Math.round(performance.now() - imagesAt)

    // ── Physics / sprite groups: one WorldSpriteGroup per scene that declares bodies or sprites ──
    const sceneGroups = new Map()
    spec.scenes.forEach((scene, i) => {
      const bodies = scene.bodies || scene.objects || []
      const sprites = scene.sprites || []
      if (!bodies.length && !sprites.length) return
      const world = new World({ boundsW: spec.width, boundsH: spec.height, gravityX: scene.gravityX ?? 0, gravityY: scene.gravityY ?? 980 })
      const group = new WorldSpriteGroup(world)
      world.subSteps = scene.subSteps ?? 8
      // Register event rules (action -> reaction -> response)
      ;(scene.events || []).forEach(rule => group.on(rule))
      // Spawn callback for 'spawn' actions
      group.onSpawn = (action, ev) => {
        if (!action.spriteId && !action.bodyId) return null
        const body = action.bodyId ? world.get(action.bodyId) : null
        const spriteBody = body ?? new Body(action.spriteId ?? `spawn-${i}-${group.frame}`, {
          x: action.x ?? (ev?.bodyA ? world.get(ev.bodyA)?.pos.x : spec.width / 2),
          y: action.y ?? (ev?.bodyA ? world.get(ev.bodyA)?.pos.y : spec.height / 2),
          vx: action.vx ?? 0,
          vy: action.vy ?? 0,
          radius: action.radius ?? 12,
          color: action.color ?? '#ff6b35',
          static: action.static ?? false,
        })
        if (!world.get(spriteBody.id)) world.add(spriteBody)
        return new Sprite(action.spriteId ?? spriteBody.id, spriteBody, makeSpriteDrawFn(action.draw ?? 'circle', action.label ?? spriteBody.id, action.color ?? '#ff6b35', action.fontSize), {
          alpha: action.alpha ?? 1,
          scale: action.scale ?? 1,
          ttl: action.ttl ?? Infinity,
        })
      }
      // Add bodies from scene spec
      bodies.forEach(bdef => {
        const body = new Body(bdef.id, {
          type: bdef.type, x: bdef.x, y: bdef.y, vx: bdef.vx, vy: bdef.vy,
          mass: bdef.mass, gravityScale: bdef.gravityScale, friction: bdef.friction,
          bounciness: bdef.bounciness, static: bdef.static, collidable: bdef.collidable,
          radius: bdef.radius, width: bdef.width, height: bdef.height, color: bdef.color,
        })
        world.add(body)
      })
      // Add sprites bound to bodies
      sprites.forEach(sdef => {
        const body = world.get(sdef.body) || new Body(sdef.body, { x: spec.width / 2, y: spec.height / 2 })
        if (!world.get(sdef.body)) world.add(body)
        group.add(new Sprite(sdef.id, body, makeSpriteDrawFn(sdef.draw, sdef.label, sdef.color, sdef.fontSize), {
          alpha: sdef.alpha, scale: sdef.scale, zIndex: sdef.zIndex ?? 0, ttl: sdef.ttl,
        }))
      })
      sceneGroups.set(i, group)
    })

    // Use the event-driven physics/sprite layer only if the scene doesn't
    // already have animated actors; both renderers can coexist in one scene.

    const started = performance.now()
    let result
    let activeMotionScenes = new Set()
    let lastProgressPercent = -10
    try {
      // Determine initial scene for adaptive bitrate (first scene with content)
      const initialScene = spec.scenes.find(s => s.type !== 'title' && s.type !== 'outro') || spec.scenes[0]
      result = await encodeVideo({
        canvas,
        totalFrames: spec.totalFrames,
        fps: spec.fps,
        quality: args.quality,
        audio,
        signal,
        scene: initialScene,
        onProgress: ({ frame, total }) => {
          const percent = total ? Math.floor((frame / total) * 10) * 10 : 100
          if (percent > lastProgressPercent) {
            lastProgressPercent = percent
            onProgress?.(`Video render ${percent}%`)
          }
        },
        drawFrame: async (i) => {
          const sceneIdx = spec.scenes.findIndex(s => i >= s.startFrame && i < s.endFrame)
          const group = sceneIdx >= 0 ? sceneGroups.get(sceneIdx) : null
          const frameTime = frameAt(spec, i)
          if (group) {
            const scene = spec.scenes[sceneIdx]
            const localTime = frameTime.t * scene.seconds
            // Seek directly from the initial conditions so export is independent
            // of frame callback order and stays aligned at every supported FPS.
            const targetSteps = Math.floor(localTime * 60)
            if ((group._renderedSteps || 0) > targetSteps) {
              group.world.bodies = []
              group.sprites = []
              ;(scene.bodies || scene.objects || []).forEach((bdef) => {
                group.world.add(new Body(bdef.id, {
                  type: bdef.type, x: bdef.x, y: bdef.y, vx: bdef.vx, vy: bdef.vy,
                  mass: bdef.mass, gravityScale: bdef.gravityScale, friction: bdef.friction,
                  bounciness: bdef.bounciness, static: bdef.static, collidable: bdef.collidable,
                  radius: bdef.radius, width: bdef.width, height: bdef.height, color: bdef.color,
                }))
              })
              ;(scene.sprites || []).forEach((sdef) => {
                const body = group.world.get(sdef.body) || new Body(sdef.body, { x: spec.width / 2, y: spec.height / 2 })
                if (!group.world.get(sdef.body)) group.world.add(body)
                group.add(new Sprite(sdef.id, body, makeSpriteDrawFn(sdef.draw, sdef.label, sdef.color, sdef.fontSize), {
                  alpha: sdef.alpha, scale: sdef.scale, zIndex: sdef.zIndex ?? 0, ttl: sdef.ttl,
                }))
              })
              group.frame = 0
            }
            const steps = Math.max(0, targetSteps - (group._renderedSteps || 0))
            for (let step = 0; step < steps; step++) group.step(1 / 60)
            group._renderedSteps = targetSteps
            // Apply per-frame impulse forces from event rules marked 'frame'
            ;(spec.scenes[sceneIdx].events || []).filter(e => e.on === 'frame' && e.atFrame == null).forEach(rule => {
              group.runActions(rule.then, { type: 'frame', frame: group.frame })
            })
          }
          // Narration starts 0.35s (LEAD) into the scene, so the mouth follows.
          const scene = spec.scenes[sceneIdx]
          const sceneTime = frameTime.t * scene.seconds
          const mouth = scene?._lipsyncBySpeaker
            ? { bySpeaker: Object.fromEntries(Object.entries(scene._lipsyncBySpeaker).map(([speakerId, track]) => [speakerId, track.mouthStateAt(sceneTime)])) }
            : scene?._lipsync ? scene._lipsync.mouthStateAt(sceneTime) : null
          if (scene?.motion_clip_url || scene?.motion_clip_media_id || scene?._motionSegments?.length) {
            await ensureMotionClip(scene, warnings)
            await decodeMotionFrame(scene, frameTime.t * scene.seconds)
          }
          if (frameTime.prev?.scene?.motion_clip_url || frameTime.prev?.scene?.motion_clip_media_id || frameTime.prev?.scene?._motionSegments?.length) {
            const prev = frameTime.prev.scene
            await ensureMotionClip(prev, warnings)
            const sourceFps = Number(prev.motion_clip_fps) || (prev._motionVideo ? 30 : 6)
            await decodeMotionFrame(prev, Math.max(0, prev.seconds - 1 / sourceFps))
          }
          try {
            await paintFrame(ctx, spec, frameTime, mouth, group)
          } finally {
            const keep = new Set([scene, frameTime.prev?.scene].filter(Boolean))
            for (const previous of activeMotionScenes) {
              if (!keep.has(previous)) {
                previous._motionFrame?.close?.()
                previous._motionFrame = null
                previous._motionDecodedIndex = null
                previous._motionActiveTrack = null
              }
            }
            activeMotionScenes = keep
          }
        },
      })
    } catch (e) {
      return {
        success: false,
        error: e?.name === 'AbortError' ? 'Stopped' : `Video encoding failed: ${e?.message || e}`,
      }
    } finally {
      for (const scene of spec.scenes) {
        scene._motionFrame?.close?.()
        scene._motionFrame = null
        for (const track of scene._motionTracks || []) {
          track.decoder?.close?.()
          if (track.video) {
            track.video.pause()
            track.video.removeAttribute('src')
            track.video.load()
          }
          if (track.objectUrl) URL.revokeObjectURL(track.objectUrl)
        }
        scene._motionTracks = null
        scene._motionActiveTrack = null
      }
    }

    t.encode_ms = Math.round(performance.now() - started)

    const filename = `yogatik-${Date.now()}.${result.mime.includes('mp4') ? 'mp4' : 'webm'}`
    // Store the bytes: a blob: URL is dead after a reload, and the video the
    // user just waited for should still be there tomorrow.
    let mediaId = null
    try {
      mediaId = await saveMedia({
        blob: result.blob,
        mime: result.mime,
        filename,
        meta: args._retainMedia ? {
          retained: true,
          kind: 'long-form-animation-part',
          projectFingerprint: args._projectFingerprint,
          partNumber: args._partNumber,
          totalParts: args._totalParts,
          start_sec: args._partStartSeconds,
          duration_sec: Number(spec.durationSec.toFixed(2)),
          mime: result.mime,
          encoder: result.encoder,
          resolution: `${spec.width}x${spec.height}`,
          fps: spec.fps,
          bytes: result.blob.size,
          narrated: clips.some(clip => clip?.pcm?.length > 0),
          audio_generated: generatedMusic.length > 0,
          has_audio: !!audio,
          render_ms: t.encode_ms,
          warning: voiceError ? `Some narration could not be generated (${voiceError}); successfully rendered speech and music were preserved.` : null,
          warnings: [...warnings],
          visual_quality_note: animationVisualQualityNote(spec.scenes, spec.style),
        } : {},
      })
    } catch (e) {
      console.warn('Could not store the rendered video:', e)
    }

    return {
      success: true,
      tool: 'video_render',
      media_id: mediaId,
      // Playable now; the card re-creates it from media_id after a reload.
      video_url: URL.createObjectURL(result.blob),
      filename,
      mime: result.mime,
      encoder: result.encoder,
      duration_sec: Number(spec.durationSec.toFixed(2)),
      frames: spec.totalFrames,
      resolution: `${spec.width}x${spec.height}`,
      fps: spec.fps,
      bytes: result.blob.size,
      video_memory_mode: args.video_memory_mode || 'auto',
      video_motion_mode: resolvedVideoMotionMode,
      render_ms: t.encode_ms,
      timings: t,
      scenes: spec.scenes.map(s => ({ type: s.type, seconds: Number(s.seconds.toFixed(2)) })),
      shot_manifest: spec.scenes.map((scene, index) => ({
        index: index + 1,
        story_beat: scene.story_beat || scene.description || '',
        visual_prompt: scene.motion_prompt || scene.visual_prompt || '',
        camera: scene.camera || '',
        shot_recipe: scene.shot_recipe || null,
        characters: (scene.actors || []).map(actor => actor.character_id).filter(Boolean),
        takes: (scene._motionSegments || []).map(({ provider, model, seed, fps, frames, duration_sec, media_id, memory_mode }) => ({ provider, model, seed, fps, frames, duration_sec, media_id, memory_mode })),
      })),
      narrated: clips.some(clip => clip?.pcm?.length > 0),
      audio_generated: generatedMusic.length > 0,
      has_audio: !!result.audio,
      audio_codec: result.audio || null,
      voice: clips.some(clip => clip?.pcm?.length > 0) ? (VOICES[args.voice] ? args.voice : DEFAULT_VOICE) : null,
      ...(voiceError ? { warning: `Some narration could not be generated (${voiceError}); successfully rendered speech and music were preserved.` } : {}),
      ...(warnings.length ? { warnings } : {}),
      visual_quality_note: animationVisualQualityNote(spec.scenes, spec.style),
      // The app renders a player and a download button from media_id; the model
      // has no URL to quote and must not invent one.
      display: 'The video is already shown to the user with a player and a download button. Do not print a link.',
      note: `Video composed on this device (${result.encoder}); scene art uses Yogatik Local Diffusion when available, then Yogatik Canvas fallback. Max ${LIMITS.maxTotalSec}s per video part.` +
        (clips.some(clip => clip?.pcm?.length > 0)
          ? ' Narration includes burnt-in subtitles; scene lengths were stretched to fit each line.'
          : ' No narration was requested or available.') +
        ` Motion provider: ${args.motion_provider || 'auto'}${args.motion_provider === 'fal' ? ` (${args.motion_model || 'kling-3-pro'})` : args.local_motion_model ? ` (${args.local_motion_model})` : ''}; motion mode: ${resolvedVideoMotionMode}.` +
        (generatedMusic.length ? ' Generated audio is mixed into the soundtrack.' : soundtrack ? ' Procedural music is mixed into the soundtrack.' : ''),
    }
  },
}

const renderSingleVideo = videoRenderTool.execute.bind(videoRenderTool)

/** Render long stories as ordered, independently playable files. */
videoRenderTool.execute = async (args, { signal, onProgress } = {}) => {
  const scenes = Array.isArray(args?.scenes) ? args.scenes : []
  const tooLongScene = scenes.findIndex(scene => Number(scene?.duration) > LIMITS.maxSceneSec)
  if (tooLongScene >= 0) {
    const seconds = Number(scenes[tooLongScene].duration)
    return { success: false, error: `Scene ${tooLongScene + 1} is ${Number(seconds.toFixed(2))}s; the maximum is ${LIMITS.maxSceneSec}s. Split its action and narration across multiple scenes.` }
  }
  const narrationEnabled = args?.narrate !== false
  const overlongNarration = scenes.findIndex(scene => estimatedSceneDuration(scene, narrationEnabled) > LIMITS.maxSceneSec)
  if (overlongNarration >= 0) {
    const seconds = estimatedSceneDuration(scenes[overlongNarration], narrationEnabled)
    return { success: false, error: `Scene ${overlongNarration + 1} narration is estimated at ${Number(seconds.toFixed(1))}s, beyond the ${LIMITS.maxSceneSec}s scene limit. Split its narration and action across multiple scenes.` }
  }
  const batches = splitLongVideoScenes(scenes, {
    durationOf: scene => estimatedSceneDuration(scene, narrationEnabled),
  })
  if (batches.length <= 1) return renderSingleVideo(args, { signal, onProgress })

  const { getRetainedAnimationPart } = await import('../db')
  const fingerprint = await animationFingerprint(args)

  const parts = []
  // Retain visual references for recurring cast across part boundaries.
  // Each inner render updates this map; URLs are released after this job.
  const continuityImages = new Map()
  let completedSeconds = 0
  let resumedParts = 0
  const incompleteResult = (message) => parts.length
    ? {
        success: true,
        tool: 'video_render',
        long_form: true,
        partial: true,
        error: message,
        duration_sec: Number(completedSeconds.toFixed(2)),
        part_count: parts.length,
        total_parts: batches.length,
        resumed_parts: resumedParts,
        parts,
        warnings: combinedPartWarnings(parts),
        visual_quality_note: combinedPartQualityNote(parts, scenes, args.style),
      }
    : { success: false, error: message }

  try {
  for (const [index, partScenes] of batches.entries()) {
    if (signal?.aborted) {
      return incompleteResult(`Rendering stopped before part ${index + 1} of ${batches.length}.`)
    }
    let result
    const saved = await getRetainedAnimationPart(fingerprint, index + 1).catch(() => null)
    if (saved?.blob && saved.meta?.kind === 'long-form-animation-part') {
      resumedParts++
      const lastScene = partScenes.at(-1)
      const lastCastIds = [...new Set((lastScene?.actors || []).map(actor => actor.character_id).filter(Boolean))].sort()
      const lastCastKey = lastCastIds.join('|')
      // A resumed segment skipped its shot-generation pass. Seed continuity
      // from the saved segment's final rendered frame when its final scene has
      // a stable cast, then keep conditioning that cast in the next part.
      if (lastCastKey) {
        const savedUrl = URL.createObjectURL(saved.blob)
        try {
          const reference = await extractMotionReference(savedUrl)
          if (reference) {
            for (const id of lastCastIds) continuityImages.set(`character:${id}`, reference)
            continuityImages.set(`cast:${lastCastKey}`, reference)
          }
        } finally { URL.revokeObjectURL(savedUrl) }
      }
      const meta = saved.meta
      onProgress?.(`Reusing completed animation part ${index + 1} of ${batches.length}`)
      result = {
        success: true,
        media_id: saved.id,
        video_url: null,
        mime: meta.mime || saved.mime,
        encoder: meta.encoder,
        duration_sec: meta.duration_sec,
        resolution: meta.resolution,
        fps: meta.fps,
        bytes: meta.bytes || saved.blob.size,
        narrated: !!meta.narrated,
        audio_generated: !!meta.audio_generated,
        render_ms: meta.render_ms,
        video_motion_mode: meta.video_motion_mode,
        warning: meta.warning || null,
        warnings: Array.isArray(meta.warnings) ? meta.warnings : [],
        visual_quality_note: meta.visual_quality_note,
      }
    } else {
      onProgress?.(`Rendering animation part ${index + 1} of ${batches.length}`)
      result = await renderSingleVideo({
        ...args,
        scenes: partScenes,
        _retainMedia: true,
        _projectFingerprint: fingerprint,
        _partNumber: index + 1,
        _totalParts: batches.length,
        _partStartSeconds: completedSeconds,
      }, {
        signal,
        onProgress: (status) => onProgress?.(`Part ${index + 1}/${batches.length} · ${status}`),
        continuityImages,
      })
    }
    if (!result?.success) {
      return incompleteResult(`Rendering stopped at part ${index + 1} of ${batches.length}. ${result?.error || 'The renderer failed.'}`)
    }
    completedSeconds += result.duration_sec
    // Each part is already persisted in IndexedDB. Release the temporary blob
    // URL so a long film does not keep every encoded part pinned in memory.
    if (result.media_id && result.video_url?.startsWith('blob:')) {
      URL.revokeObjectURL(result.video_url)
    }
    parts.push({
      success: true,
      tool: 'video_render',
      media_id: result.media_id,
      video_url: result.media_id ? null : result.video_url,
      mime: result.mime,
      encoder: result.encoder,
      duration_sec: result.duration_sec,
      resolution: result.resolution,
      fps: result.fps,
      bytes: result.bytes,
      render_ms: result.render_ms,
      video_memory_mode: result.video_memory_mode,
      video_motion_mode: result.video_motion_mode,
      narrated: result.narrated,
      audio_generated: result.audio_generated,
      warning: result.warning,
      warnings: result.warnings,
      visual_quality_note: result.visual_quality_note,
      part_number: index + 1,
      total_parts: batches.length,
      start_sec: Number((completedSeconds - result.duration_sec).toFixed(2)),
      filename: `yogatik-part-${String(index + 1).padStart(3, '0')}.${result.mime.includes('mp4') ? 'mp4' : 'webm'}`,
    })
    // If a large part cannot be retained, stop while its live Blob is still
    // available for playback/download. Continuing would accumulate every
    // later part in renderer memory and could lose the whole long-form result.
    if (!result.media_id) {
      return incompleteResult(
        `Local storage could not retain part ${index + 1}. Download this temporary part before closing the chat, then free storage and resume the remaining parts.`,
      )
    }
  }

  return {
    success: true,
    tool: 'video_render',
    long_form: true,
    duration_sec: Number(completedSeconds.toFixed(2)),
    part_count: parts.length,
    resumed_parts: resumedParts,
    parts,
    display: 'The long-form animation is ready as recoverable video parts. On desktop, use the assembly action to create one MP4 with smoothed picture and audio joins.',
    note: `Rendered ${parts.length} recoverable parts totaling ${Number((completedSeconds / 60).toFixed(1))} minutes. Desktop can assemble them into one MP4 with smoothed picture and audio joins.`,
    warnings: combinedPartWarnings(parts),
    visual_quality_note: combinedPartQualityNote(parts, scenes, args.style),
  }
  } finally {
    for (const reference of continuityImages.values()) {
      if (reference?.startsWith('blob:')) URL.revokeObjectURL(reference)
    }
  }
}
