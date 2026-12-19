/**
 * `video_render` — compose an actual video file in the browser.
 *
 * Composes video files via WebCodecs from generated or supplied motion clips,
 * still-image scenes, slides, and narration. Animation scenes require temporal
 * video; motion_provider=fal or nvidia explicitly opts into cloud video. Encoding can
 * fall back to MediaRecorder (WebM).
 */

import { directFilm } from '../video/director'
import { normalizeSpec, validateAnimationSceneFields, frameAt, splitLongVideoScenes, clipFrameAt, motionSegmentAt, LIMITS, SCENE_TYPES, THEMES, ASPECT_FORMATS, ANIMATION_STYLES, TRANSITION_TYPES } from '../video/timeline'
// NOTE: everything heavy (draw, encode, audio, speech/Kokoro-90MB, image
// fetching, db) is dynamically imported INSIDE execute() so none of it rides
// the initial bundle — first paint pays nothing for a video never rendered.
// VOICES labels are needed for the schema; speech.js's engine itself stays lazy.
import { VOICES, DEFAULT_VOICE } from '../video/speech'
import { loadImage, decodeAudioBlob, base64AudioBlob, shapeCharacterVoicePcm, VOICE_PROFILES } from '../video/videoAssets'

function videoProviderFailure(provider, model, error) {
  return {
    success: false,
    error: String(error || `${provider} video generation failed.`),
    provider_failure: true,
    failed_provider: provider,
    failed_model: model || '',
    retryable: false,
    requires_user_action: true,
  }
}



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

/** Combine cast reference portraits into one cloud generation reference. */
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

function characterDesignPrompt(character) {
  const name = character.name || character.id || 'Character'
  const look = [
    character.visual_description,
    character.design_lock && `fixed design: ${character.design_lock}`,
    character.silhouette && `silhouette: ${character.silhouette}`,
    character.palette && `palette: ${character.palette}`,
    character.costume && `costume: ${character.costume}`,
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
    return 'Premium live-action feature-film cinematography: natural human anatomy and believable expressions, tactile materials, nuanced production design, rich environmental detail, motivated practical lighting, atmospheric depth, a clear foreground/midground/background, intentional lens choice, cinematic color grade and a composed moving shot with visual focus. Depict the prompted subjects and action in the scene. Avoid flat vector art, clip-art, toy-like 3D, empty generic backdrops, text, logos and watermarks.'
  }
  return ''
}

function animationVisualQualityNote(scenes) {
  const sceneList = Array.isArray(scenes) ? scenes : []
  const usesDecodedMotion = scene => Number(scene?._motionSegmentsDecoded || scene?._motionTracks?.length || 0) > 0
  const decodedMotionScenes = sceneList.filter(usesDecodedMotion)
  const descriptions = []
  if (decodedMotionScenes.length) {
    const segments = decodedMotionScenes.flatMap(scene => scene?._motionSegments || [])
    const providers = [...new Set(segments.map(segment => segment.provider).filter(Boolean))]
    const falModels = [...new Set(segments.filter(segment => segment.provider === 'fal').map(segment => segment.model).filter(Boolean))]
    const nvidiaModels = [...new Set(segments.filter(segment => segment.provider === 'nvidia').map(segment => segment.model).filter(Boolean))]
    const backend = providers.includes('nvidia')
      ? `NVIDIA Cosmos video generation${nvidiaModels.length ? ` (${nvidiaModels.join(', ')})` : ''}`
      : providers.includes('fal')
        ? `Fal cloud video generation${falModels.length ? ` (${falModels.join(', ')})` : ''}`
      : segments.length ? 'supplied temporal video footage' : 'supplied temporal video footage'
    descriptions.push(`${decodedMotionScenes.length} scene${decodedMotionScenes.length === 1 ? '' : 's'} use decoded motion footage from ${backend}`)
  }
  if (!descriptions.length && sceneList.length && sceneList.every(scene => ['title', 'outro', 'text', 'quote', 'metric', 'bars', 'steps'].includes(scene?.type))) {
    return 'This render is composed from titles, text, quotes, metrics, or charts; it does not contain generated motion footage.'
  }
  if (!descriptions.length && sceneList.length) descriptions.push('No generated motion footage was used')
  return `Visual breakdown: ${descriptions.join('; ')}. Animation scenes require decoded video footage. Character consistency and action fidelity depend on the supplied footage and references.`
}

const SCENE_CUES = /\b(?:cinematic|scene|setting|street|shop|cafe|café|coffee|rain|neon|city|tokyo|forest|mountain|ocean|underwater|desert|spaceship|galaxy|interior|exterior|sunset|night|morning|person|people|man|woman|child|girl|boy|character|protagonist|walking|running|dancing|village|house|home|park|beach|river|garden|wind)\b/i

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
    'neon-tubes': { style: 'neon', prompt: 'Use luminous neon tubing, deep black negative space, saturated cyan and magenta highlights, and deliberate graphic compositions.' },
    'ink-press': { prompt: 'Use bold ink contours, tactile paper grain, limited spot colors, high-contrast printmaking, and purposeful editorial framing.' },
    watercolor: { style: 'retro', prompt: 'Use translucent watercolor washes, pigment blooms, visible paper texture, soft edges, and restrained warm colors.' },
    'paper-cut': { prompt: 'Use layered cut-paper shapes, visible paper fibers, soft cast shadows, and clear dimensional parallax.' },
    'product-launch': { style: 'neon', prompt: 'Use premium product-film lighting, clean negative space, controlled reflections, precise macro details, and confident camera movement.' },
    'pixel-art': { style: 'retro', prompt: 'Use crisp low-resolution pixel art, a restrained palette, stepped motion, and nearest-neighbor edges; avoid blur and anti-aliasing.' },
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
      scene.camera || scene.lighting ||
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
    if (!scene.actors?.length && input.characters?.length) {
      scene.actors = input.characters
        .filter(character => typeof character?.id === 'string' && character.id.trim())
        .map(character => ({ character_id: character.id }))
    }
    const actorDirections = (scene.actors || []).map(actor => {
      const character = (input.characters || []).find(item => item.id === actor?.character_id)
      const identity = character ? `${character.name || 'Character'}: ${character.visual_description || character.design_lock || 'preserve the established character design'}` : actor?.name || 'a visible character'
      const action = actor?.action
      return `${identity}${action ? `, ${action}` : ''}`
    }).filter(Boolean)
    const explicitPrompt = scene.motion_prompt || scene.visual_prompt || scene.description || scene.prompt || input.prompt
    const prompt = String(explicitPrompt || [
      actorDirections.length && `Featuring ${actorDirections.join('; ')}`,
      scene.camera && `Camera direction: ${scene.camera}`,
      scene.lighting && `Lighting: ${scene.lighting}`,
      narration && `Visualize this voice-over without displaying its words as text: ${narration}`,
      (narration || actorDirections.length) && 'Use a clear foreground, midground and background, motivated light, purposeful framing, and one readable action.',
    ].filter(Boolean).join('. ') || (narration
      ? `Create a cinematic, text-free scene that visualizes this voice-over: ${narration}. Show a protagonist performing a specific action in a richly detailed setting, with clear foreground, midground and background, motivated light and purposeful camera framing.`
      : '')).trim()
    if (!prompt) return scene

    scene.motion_prompt ||= prompt
    if (selectedDirection) {
      if (selectedDirection.style) scene.style ||= selectedDirection.style
      if (scene.motion_prompt) scene.motion_prompt = `${scene.motion_prompt}. Visual treatment: ${selectedDirection.prompt}`
    }
    if (recipeName && scene.motion_prompt) {
      const direction = recipe?.prompt || `Use the ${recipeName.replace(/-/g, ' ')} shot recipe.`
      scene.motion_prompt = `${scene.motion_prompt}. Shot recipe (${recipeName}): ${direction}`
    }
    if (/\b(?:cyberpunk|neon|neon-lit)\b/i.test(prompt)) scene.style ||= 'neon'
    return scene
  })
  return { ...input, scenes }
}

function combinedPartQualityNote(parts, fallbackScenes) {
  const notes = [...new Set((parts || []).map(part => part?.visual_quality_note).filter(Boolean))]
  return notes.length ? notes.join(' ') : animationVisualQualityNote(fallbackScenes)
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
  if (tracks[0].timelineFrames) {
    // Use frame indices at cuts. Summing fractional seconds can otherwise
    // select the preceding window twice at a 121/24 boundary.
    let remaining = Math.round(timeSec * tracks[0].fps)
    for (const [index, track] of tracks.entries()) {
      if (remaining < track.timelineFrames || index === tracks.length - 1) {
        const frame = Math.min(remaining, track.timelineFrames - 1) + track.skipFrames
        selection = { index, local_time: (frame + 0.5) / track.fps }
        break
      }
      remaining -= track.timelineFrames
    }
  } else if (scene.motion_clip_pingpong) {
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
    const end = Math.max(0, video.duration - frameStep / 2)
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
    const failures = []
    for (const source of sources) {
      try {
        const motion = await loadMotionClip(source.video_url, source.media_id)
        const fps = Math.max(1, Number(source.fps || scene.motion_clip_fps) || (motion.kind === 'video' ? 30 : 6))
        const skipFrames = source.skipFrames || 0
        const duration = source.timelineFrames
          ? source.timelineFrames / fps
          : motion.duration || (motion.frameCount ? motion.frameCount / fps : 0)
        tracks.push({ ...motion, fps, duration, duration_sec: duration, frames: motion.frameCount,
          skipFrames, timelineFrames: source.timelineFrames })
        if (source.timelineFrames && (Math.round(motion.duration * fps) !== Number(source.frames)
            || motion.video?.videoWidth !== source.width || motion.video?.videoHeight !== source.height)) {
          throw new Error('Decoded generated clip dimensions or duration differ from the requested window.')
        }
      } catch (error) {
        failures.push(error?.message || 'decode failed')
        warnings.push(`Scene ${scene.startFrame}: a motion segment was unavailable (${error?.message || 'decode failed'}).`)
        console.warn('[video_render] Could not load a motion segment:', error?.message || error)
      } finally {
        if (source.video_url?.startsWith('blob:')) URL.revokeObjectURL(source.video_url)
      }
    }
    if (failures.length) {
      for (const track of tracks) {
        track.decoder?.close?.()
        track.video?.removeAttribute('src')
        track.video?.load()
        if (track.objectUrl) URL.revokeObjectURL(track.objectUrl)
      }
      throw new Error(failures.join('; '))
    }
    if (!tracks.length) throw new Error('No motion segments could be decoded.')
    scene._motionTracks = tracks
    scene._motionSegmentsDecoded = tracks.length
    scene._motionLoaded = true
  })().catch((error) => {
    scene._motionTracks = []
    scene._motionSegmentsDecoded = 0
    scene._motionLoadFailed = true
    scene._motionLoadError = error?.message || String(error)
    warnings.push(`Scene ${scene.startFrame}: motion footage unavailable (${error?.message || 'decode failed'}).`)
    console.warn('[video_render] Could not load motion footage:', error?.message || error)
  })
  await scene._motionLoading
  scene._motionLoading = null
}

async function animationFingerprint(args) {
  // Runtime-generated motion tracks are cached only in this render's memory;
  // they must not change the stable storyboard key used to resume saved parts.
  const payload = JSON.stringify(args, (key, value) => key.startsWith('_') || key === 'distributed_worker_token' ? undefined : value)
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

export const videoRenderTool = {
  schema: {
    description:
      'Render an MP4 from generated or supplied video footage, still-image scenes, slides, narration, captions, transitions, and charts. Animation scenes require temporal video footage; the renderer returns an error when footage cannot be generated or decoded. ' +
      'Animation scenes need supplied footage or an explicitly selected cloud video provider. Fal and NVIDIA video generation are opt-in and use their saved provider keys; the NVIDIA Cosmos3 Nano endpoint must be enabled for the user key. Honor the selected provider and model exactly. If generation fails or access is unavailable, report the error and stop: do not retry video_render, switch providers/models, or substitute stills or Canvas animation. Chat models can set the same provider/model fields from the user request. IMPORTANT: When the user asks for a story, cinematic video, people/places/actions, or motion scene, ' +
      'use scene type "animation" with descriptive motion_prompt/visual_prompt — do NOT just make PPT bullet slides. ' +
      'For cinematic/story videos, every scene should describe visible subjects, an observable action, a specific setting, camera framing, and lighting; put spoken copy in narration/dialogue, not as the only visual content. Use title/text/quote/steps/bars scenes only when the user explicitly requests slides, a lyric/quote montage, or an infographic. For character-led stories, define a compact story bible and recurring cast, then provide scene-by-scene dramatic beats and continuity notes. Give characters dialogue lines with character_id so each character keeps their own on-device voice; narration can accompany dialogue. Use shot-appropriate per-scene transitions. Every animation scene must have a motion_prompt or supplied motion clip. If the selected temporal video provider is unavailable or fails, report the error without substituting stills or Canvas-drawn motion. ' +
      'Rust Blender MCP is a separate desktop connector for editable 3D scenes, Blender-native animation and engine renders. Use it for product turntables, architectural fly-throughs, exploded views, game cinematics, and multi-camera renders; use video_studio_open to open its local video output for editing in Video Studio. This tool composes video footage, still-image scenes, slides, narration, and timelines.',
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
              reference_image_url: { type: 'string', description: 'Optional character reference image for cloud video generation.' },
              voice: { type: 'string', enum: Object.keys(VOICES), description: 'Stable Kokoro voice assigned to this character; give the cast distinct voices unless the story intentionally shares one.' },
              voice_profile: { type: 'string', enum: Object.keys(VOICE_PROFILES), description: 'Optional character voice shaping profile.' },
              voice_speed: { type: 'number', description: 'Character-specific delivery rate, 0.6–1.5.' },
            },
            required: ['id'],
          },
        },
        motion_provider: { type: 'string', enum: ['fal', 'nvidia'], description: 'Select Fal or NVIDIA explicitly for AI-generated motion. Fal uses its saved key; NVIDIA Cosmos3 Nano uses the NVIDIA key saved for main chat and may require model endpoint access.' },
        motion_model: { type: 'string', enum: ['kling-3-pro', 'kling-3-std', 'kling-3-standard', 'seedance-2.5', 'wan-2.7', 'nvidia/cosmos3-nano'], description: 'Cloud video model for this render. Fal supports Kling, Seedance, and Wan; NVIDIA supports Cosmos3 Nano text-to-video and image-to-video.' },
        director_mode: { type: 'boolean', description: 'Enable for cinematic animation with music. Plans unspecified camera angles, cuts, warm highlights and cool shadows, high quality 24 fps delivery and a cinematic score. Explicit settings override defaults. Use soundtrack none for silence.' },
        video_motion_mode: { type: 'string', enum: ['full-motion'], description: 'Every animation scene uses temporal video generation.' },
        scenes: {
          type: 'array',
          description:
          'Ordered scenes. Each: {type, duration (seconds)} plus its own fields. Long stories can use hundreds or thousands of short scenes. Yogatik renders them sequentially as recoverable parts and can assemble those parts into one MP4 on desktop. Generated footage is split into short model windows; reference-conditioned models continue from the prior final frame, while text-to-video-only models can drift between shots. If a model stops early, Yogatik reports the uncovered duration rather than claiming full motion. ' +
          'animation: provide motion_prompt for temporal video generation or motion_clip_url/motion_clip_media_id for supplied footage. Define recurring characters in characters[] and reference them with actors[].character_id to guide visual continuity in generated clips. If no temporal video provider is available, rendering fails. Long scenes chain short clips and reuse final-frame references. ' +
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
                description: 'Ordered character dialogue. The character_id selects the character’s stable voice; narration, if present, plays first. Dialogue is subtitled on the video.',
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
              shake: { type: 'object', description: 'Camera shake, e.g. {amp:0.012, freq:28, decay:7, at:0}, for an impact or hard cut.', properties: { amp: { type: 'number' }, freq: { type: 'number' }, decay: { type: 'number' }, at: { type: 'number' } } },
              text: { type: 'string' },
              subtitle: { type: 'string' },
              heading: { type: 'string' },
              bullets: { type: 'array', items: { type: 'string' } },
              steps: { type: 'array', items: { type: 'string' } },
              image_url: { type: 'string' },
              motion_clip_url: { type: 'string', description: 'Optional animated footage plate in WebP/GIF, MP4, or WebM. Use a saved or attached clip; video files use browser decoding and animated images use ImageDecoder.' },
              motion_prompt: { type: 'string', description: 'Detailed visual direction for temporal video generation: subjects, action, setting, camera, lighting, and continuity.' },
              motion_clip_media_id: { type: 'string', description: 'Use a saved clip media_id when its temporary video_url has expired.' },
              motion_clip_fps: { type: 'number', description: 'Source playback rate for the motion clip; use the returned fps when available.' },
              motion_clip_loop: { type: 'boolean', description: 'Repeat the supplied motion clip to cover the full scene duration. Without looping, the clip must cover the scene.' },
              camera: { type: 'string', description: 'Shot framing and camera move, e.g. wide establishing shot, slow dolly in, handheld close-up.' },
              environment: { type: 'string', description: 'Setting details to guide temporal video generation.' },
              shot_recipe: { type: 'string', description: 'Optional scene-level shot card, overriding the project-wide recipe. spotlight-sweep adds a moving light, card-stack styles text rows as cards, and flying-words animates title/text.' },
              lighting: { type: 'string', description: 'Lighting direction for generated footage, e.g. warm sunrise rim light or cool moonlit rain.' },
              caption: { type: 'string' },
              motion: { type: 'string', enum: ['in', 'out', 'left', 'right', 'up', 'none'] },
              align: { type: 'string', enum: ['left', 'right'], description: 'Image side for split scenes (default left)' },
              quote: { type: 'string' },
              author: { type: 'string' },
              metric: { type: 'string' },
              label: { type: 'string' },
              style: { type: 'string', enum: ANIMATION_STYLES, description: 'Visual art direction style (cinematic, anime, neon, blueprint, retro)' },
              actors: {
                type: 'array',
                description: 'Cast & performance directions for animation scenes, linked via character_id to top-level characters[].',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    character_id: { type: 'string', description: 'Reference a top-level characters[].id. Keeps this character design consistent between shots.' },
                    action: { type: 'string', description: 'Specific physical action for this shot, e.g. runs through the doorway and turns back.' },
                    arc_stage: { type: 'string', enum: ['setup', 'pressure', 'turning_point', 'resolution'], description: 'Which defined character arc beat this performance expresses.' },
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
          description: 'Optional film visual treatment applied to generated motion prompts; pixel-art effects can be authored with the pixelfx tool.',
        },
        shot_recipe: {
          type: 'string',
          description: 'Optional project-wide shot recipe; a scene-level shot_recipe overrides it. Native slide effects: spotlight-sweep adds a moving light, card-stack styles text rows as cards, and flying-words animates title/text. Recipes also guide generated animation footage prompts.',
        },
        style: {
          type: 'string',
          enum: ANIMATION_STYLES,
          description: `Default visual rendering style for animation scenes (${ANIMATION_STYLES.join(', ')}). Choose cinematic for polished film-like people, places, products and motivational footage, or anime for expressive cel-shaded animation.`,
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
          type: 'string', enum: ['none', 'cinematic', 'ambient', 'march', 'upbeat'],
          description: "Optional fallback procedural score ('cinematic', 'ambient', 'march', or 'upbeat'), automatically ducked under narration. Used when no generated music prompt is provided. Default 'none'.",
        },
        sfx: { type: 'boolean', description: 'Add subtle transition chimes on scene cuts. Default false.' },
      },
      required: ['scenes'],
    },
  },

  async execute(args, { signal, onProgress, continuityImages: sharedContinuityImages } = {}) {
    const requestStartedAt = performance.now()
    args = directFilm(prepareVideoScenePrompts(args))
    try {
      validateAnimationSceneFields(args.scenes)
    } catch (error) {
      return { success: false, error: error?.message || String(error) }
    }
    const needsGeneratedMotion = (args.scenes || []).some(scene =>
      scene?.type === 'animation' && !scene.motion_clip_url && !scene.motion_clip_media_id && !scene.motion_clip_mediaId && (scene.motion_prompt || scene.visual_prompt || scene.prompt || scene.description)
    )
    if (needsGeneratedMotion && !['fal', 'nvidia'].includes(args.motion_provider)) {
      return { success: false, error: 'Choose Fal Cloud or NVIDIA Cosmos3 Nano explicitly, or attach a supplied video clip to each animation scene.' }
    }
    args.video_motion_mode = 'full-motion'
    for (const [sceneIndex, scene] of (args.scenes || []).entries()) {
      if (scene?.type === 'animation' && !scene.motion_clip_url && !scene.motion_clip_media_id && !scene.motion_prompt) {
        return { success: false, error: `Animation scene ${sceneIndex + 1} needs motion_prompt or a supplied motion clip. Still images and Canvas animation are not used as substitutes.` }
      }
    }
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
    }, { synthesizeScene, cleanForSpeech, SAMPLE_RATE }, { saveMedia, getMedia }] = await Promise.all([
      import('../video/draw'),
      import('../video/encode'),
      import('../video/audio'),
      import('../video/speech'),
      import('../db'),
    ])
    const wantsSpeech = args.narrate !== false &&
      (args.scenes || []).some(s => cleanForSpeech(s?.narration) || (Array.isArray(s?.dialogue) && s.dialogue.some(line => cleanForSpeech(line?.text))))
    // Preserve the scene index even when one character voice fails. A failed
    // voice must not shift later dialogue onto the wrong scene or erase all
    // narration that already rendered successfully.
    let clips = new Array((args.scenes || []).length).fill(null)
    let voiceError = null
    const warnings = []
    const t = { motion_ms: 0, narration_ms: 0, images_ms: 0, encode_ms: 0 }
    let narrationJob
    let stopNarration = false
    function startNarration() {
      const startedAt = performance.now()
      return generateNarration().finally(() => { t.narration_ms = Math.round(performance.now() - startedAt) })
    }

    // Generate motion only through an explicitly selected cloud video provider.
    const generatedShots = (args.scenes || []).filter(scene => {
      if (scene?.type !== 'animation' || scene.motion_clip_url || scene.motion_clip_media_id || scene.motion_clip_mediaId) return false
      if (!scene.motion_prompt) {
        const fallbackPrompt = scene.prompt || scene.visual_prompt || scene.description || scene.narration
        if (typeof fallbackPrompt === 'string' && fallbackPrompt.trim()) scene.motion_prompt = fallbackPrompt.trim()
      }
      return !!scene.motion_prompt
    })
    let resolvedVideoMotionMode = 'supplied-clips'
    if (generatedShots.length) {
      const motionStartedAt = performance.now()
      const usesNvidia = args.motion_provider === 'nvidia'
      let falModelInfo = null
      let falApiKey = ''
      let nvidiaApiKey = ''
      let requestedModel = ''
      if (usesNvidia) {
        requestedModel = args.motion_model || 'nvidia/cosmos3-nano'
        if (requestedModel !== 'nvidia/cosmos3-nano') {
          return videoProviderFailure('nvidia', requestedModel, `Unsupported NVIDIA video model "${requestedModel}". Choose Cosmos3 Nano.`)
        }
        try {
          const { getSetting } = await import('../db')
          nvidiaApiKey = await getSetting('apikey_nvidia', '')
        } catch (error) {
          return videoProviderFailure('nvidia', requestedModel, `Could not read the saved NVIDIA key: ${error?.message || String(error)}`)
        }
        if (!String(nvidiaApiKey || '').trim()) {
          return videoProviderFailure('nvidia', requestedModel, 'Add an NVIDIA API key in Providers & Keys to use Cosmos3 Nano video generation.')
        }
      } else {
        let getStoredStudioApiKey
        let getStudioModel
        try {
          ({ getStoredStudioApiKey, getStudioModel } = await import('../mediaStudioCatalog'))
        } catch (error) {
          return videoProviderFailure('fal', args.motion_model || 'kling-3-pro', `Could not load Fal video settings: ${error?.message || String(error)}`)
        }
        requestedModel = args.motion_model === 'kling-3-standard' ? 'kling-3-std' : args.motion_model || 'kling-3-pro'
        try {
          falModelInfo = getStudioModel(requestedModel)
          falApiKey = await getStoredStudioApiKey()
        } catch (error) {
          return videoProviderFailure('fal', requestedModel, `Could not read saved Fal video settings: ${error?.message || String(error)}`)
        }
        if (!['kling-3-pro', 'kling-3-std', 'seedance-2.5', 'wan-2.7'].includes(requestedModel) || falModelInfo?.kind !== 'video') {
          return videoProviderFailure('fal', requestedModel, `Unsupported Fal video model "${args.motion_model}". Select a supported video model in Animation Studio.`)
        }
        if (!falApiKey || !falApiKey.includes(':')) {
          return videoProviderFailure('fal', requestedModel, 'Choose Fal Cloud and add a valid Fal API key in Creative Media Studio to generate motion.')
        }
      }
      const usesKling = ['kling-3-pro', 'kling-3-std'].includes(falModelInfo?.id)
      const studioMediaGenTool = usesNvidia || usesKling ? null : (await import('./mediaStudio')).studioMediaGenTool
      const continuityImages = sharedContinuityImages || new Map()
      resolvedVideoMotionMode = usesNvidia ? 'nvidia-cosmos3-nano' : 'fal-cloud'
      if (wantsSpeech) narrationJob = startNarration()

      for (const [index, scene] of generatedShots.entries()) {
        if (signal?.aborted) return { success: false, error: 'Stopped' }
        const sceneIndex = (args.scenes || []).indexOf(scene)
        onProgress?.(`Generating ${usesNvidia ? 'NVIDIA Cosmos3 Nano' : 'cloud'} motion ${index + 1} of ${generatedShots.length}`)
        const matchingCharacters = (args.characters || []).filter(character => (scene.actors || []).some(actor => actor.character_id === character.id))
        const castRefs = matchingCharacters.map(characterDesignPrompt)
        const prompt = [
          scene.motion_prompt,
          scene.lighting ? `Lighting: ${scene.lighting}.` : '',
          scene.camera ? `Camera: ${scene.camera}.` : '',
          animationStylePrompt(scene.style || args.style || 'cinematic'),
          storyBiblePrompt(args.story_bible),
          scene.story_beat && `Dramatic beat: ${scene.story_beat}.`,
          scene.emotional_turn && `Emotional turn: ${scene.emotional_turn}.`,
          scene.continuity_notes && `Continuity: ${scene.continuity_notes}.`,
          castRefs.length ? `Character design: ${castRefs.join('; ')}.` : '',
          scene.environment ? `Environment: ${scene.environment}.` : '',
        ].filter(Boolean).join(' ')
        const castIds = [...new Set((scene.actors || []).map(actor => actor.character_id).filter(Boolean))]
        const castKey = castIds.sort().join('|')
        const previousReference = castIds.map(id => continuityImages.get(`character:${id}`)).find(Boolean)
          || (castKey ? continuityImages.get(`cast:${castKey}`) : null)
          || scene.image_url
          || matchingCharacters.find(character => character.reference_image_url)?.reference_image_url
          || null
        const sceneDuration = Math.max(0.5, Number(scene.duration) || 3)
        const supportedDurations = (usesNvidia ? ['5s'] : falModelInfo?.durations || ['5s'])
          .map(value => ({ label: String(value), seconds: Number.parseFloat(value) }))
          .filter(value => Number.isFinite(value.seconds) && value.seconds > 0)
          .sort((a, b) => a.seconds - b.seconds)
        const maxDuration = usesNvidia ? 5 : Math.max(5, ...supportedDurations.map(value => value.seconds))
        const motionSegments = []
        let coveredSeconds = 0
        let chainedReference = previousReference

        while (coveredSeconds < sceneDuration - 1 / 24) {
          if (signal?.aborted) return { success: false, error: 'Stopped' }
          const clipSeconds = Math.min(maxDuration, sceneDuration - coveredSeconds)
          const selectedDuration = supportedDurations.find(value => value.seconds >= clipSeconds)
            || supportedDurations.at(-1)
            || { label: '5s', seconds: 5 }
          const frameRatio = (args.width || 16) / Math.max(1, args.height || 9)
          const aspectRatio = (falModelInfo?.aspectRatios || []).reduce((best, candidate) => {
            if (!best) return candidate
            const ratioOf = value => {
              const [width, height] = value.split(':').map(Number)
              return width / height
            }
            return Math.abs(Math.log(ratioOf(candidate) / frameRatio)) < Math.abs(Math.log(ratioOf(best) / frameRatio)) ? candidate : best
          }, '') || '16:9'
          let composedReference = null
          const supportsStartFrame = usesNvidia || !!falModelInfo?.supportsStartFrame
          let referenceImage = supportsStartFrame ? chainedReference : undefined
          if (!referenceImage && supportsStartFrame && matchingCharacters.some(character => character.reference_image_url)) {
            composedReference = await composeCharacterReferences(matchingCharacters)
            referenceImage = composedReference || undefined
          }
          let generated
          try {
            if (usesNvidia) {
              const { generateNvidiaCosmosVideoClip } = await import('./nvidiaCosmosVideo')
              generated = await generateNvidiaCosmosVideoClip({
                apiKey: nvidiaApiKey,
                prompt,
                durationSec: clipSeconds,
                referenceImageUrl: referenceImage,
                width: args.width,
                height: args.height,
                signal,
                onProgress: message => onProgress?.(message),
              })
            } else if (usesKling) {
              const { generateFalVideoClip } = await import('./falVideo')
              generated = await generateFalVideoClip({
                apiKey: falApiKey,
                prompt,
                durationSec: clipSeconds,
                referenceImageUrl: referenceImage,
                model: falModelInfo.id === 'kling-3-std' ? 'kling-3-standard' : 'kling-3-pro',
                aspectRatio: (args.width || 16) >= (args.height || 9) ? '16:9' : '9:16',
                signal,
                jobMetadata: {
                  source: 'Animation Studio',
                  kind: 'video',
                  modelId: falModelInfo.id,
                  modelName: falModelInfo.name,
                  projectId: args.project_id || '',
                  shotId: scene.shot_id || '',
                  shotTitle: scene.shot_title || '',
                  durationSeconds: clipSeconds,
                  prompt: prompt.slice(0, 500),
                },
                onProgress: progress => onProgress?.(progress?.message || `Fal generation ${progress?.progress || 0}%`),
              })
            } else {
              const result = await studioMediaGenTool.execute({
                prompt,
                model: falModelInfo.id,
                kind: 'video',
                aspect_ratio: aspectRatio,
                duration: selectedDuration.label,
                resolution: '1080p',
                motion: 6,
                start_frame_url: referenceImage,
              }, {
                signal,
                jobMetadata: {
                  source: 'Animation Studio',
                  kind: 'video',
                  modelId: falModelInfo.id,
                  modelName: falModelInfo.name,
                  projectId: args.project_id || '',
                  shotId: scene.shot_id || '',
                  shotTitle: scene.shot_title || '',
                  durationSeconds: selectedDuration.seconds,
                  prompt: prompt.slice(0, 500),
                },
                onProgress: progress => onProgress?.(`Generating ${falModelInfo.name} · ${progress?.message || `${progress?.progress || 0}%`}`),
              })
              generated = result?.success
                ? {
                  ...result,
                  provider: 'fal',
                  model: falModelInfo.id,
                  model_family: result.model_name || falModelInfo.name,
                  video_url: result.media_url,
                  duration_sec: Number(result.duration_sec) || selectedDuration.seconds,
                  fps: Number(result.fps) || 24,
                  frames: Number(result.frames) || Math.round(selectedDuration.seconds * 24),
                  reference_conditioned: !!referenceImage,
                }
                : { success: false, error: result?.error || 'Fal did not return a video.' }
            }
          } catch (error) {
            if (signal?.aborted || error?.name === 'AbortError') return { success: false, error: 'Stopped' }
            const providerName = usesNvidia ? 'nvidia' : 'fal'
            return videoProviderFailure(
              providerName,
              requestedModel,
              `Could not generate motion for scene ${sceneIndex + 1}: ${error?.message || String(error)}`,
            )
          } finally {
            if (composedReference?.startsWith('blob:')) URL.revokeObjectURL(composedReference)
          }

          if (!generated?.success || !generated.video_url) {
            const message = generated?.error || `${usesNvidia ? 'NVIDIA Cosmos3 Nano' : 'Fal'} did not return a playable clip.`
            return videoProviderFailure(usesNvidia ? 'nvidia' : 'fal', requestedModel, `Could not generate motion for scene ${sceneIndex + 1}: ${message}`)
          }
          const actualDuration = Number(generated.duration_sec) || (usesNvidia ? clipSeconds : selectedDuration.seconds) || clipSeconds
          motionSegments.push({
            video_url: generated.video_url,
            media_id: generated.media_id ? String(generated.media_id) : null,
            fps: Number(generated.fps) || 24,
            duration_sec: Math.min(actualDuration, sceneDuration - coveredSeconds),
            frames: Number(generated.frames) || Math.round(actualDuration * 24),
            provider: generated.provider || (usesNvidia ? 'nvidia' : 'fal'),
            model: generated.model || generated.model_family || (usesNvidia ? requestedModel : falModelInfo.id),
            seed: Number.isFinite(generated.seed) ? generated.seed : null,
          })
          coveredSeconds += Math.max(1 / 24, actualDuration)

          if (generated.reference_conditioned || coveredSeconds < sceneDuration - 1 / 24) {
            const nextReference = await extractMotionReference(generated.video_url, generated.fps || 24)
            if (nextReference) {
              chainedReference = nextReference
              for (const characterId of castIds) continuityImages.set(`character:${characterId}`, nextReference)
              if (castKey) continuityImages.set(`cast:${castKey}`, nextReference)
            }
          }
        }
        scene._motionSegments = motionSegments
        scene.motion_clip_fps = motionSegments[0]?.fps || 24
      }
      t.motion_ms = Math.round(performance.now() - motionStartedAt)
    }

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
            lines.push({
              text: scene.narration,
              voice: scene.voice || args.voice,
              speed: scene.speed ?? args.speed,
              voiceProfile: scene.voice_profile || args.voice_profile || null,
            })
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
              voiceProfile: line.voice_profile || character.voice_profile || scene.voice_profile || args.voice_profile || null,
              pauseAfter: line.pause_after,
            })
          }
          if (!lines.length) continue

          for (const [lineIndex, line] of lines.entries()) {
            if (signal?.aborted || stopNarration) return { clips: localClips, voiceError: localVoiceError, warnings: localWarnings }
            let result
            try {
              result = await synthesizeScene(line.text, {
                voice: line.voice,
                speed: line.speed,
                voiceProfile: line.voiceProfile,
              })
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

    const narrationResult = await (narrationJob || startNarration())

    clips = narrationResult.clips
    voiceError = narrationResult.voiceError
    warnings.push(...narrationResult.warnings)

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
      const url = s.image_url || s.url
      if ((s.type === 'image' || s.type === 'split') && url) {
        try {
          s._image = await loadImage(url)
        } catch (imgErr) {
          console.warn('[video_render] Could not load image for scene:', url, imgErr?.message || imgErr)
          s._image = null
          s._sceneImageLoadFailed = true
          warnings.push(`Scene ${s.startFrame}: scene image could not be loaded (${imgErr?.message || 'decode failed'}); a placeholder was used.`)
        }
      }
    }))
    for (const scene of spec.scenes) {
      if (scene.type !== 'animation') continue
      await ensureMotionClip(scene, warnings)
      if (scene._motionLoadFailed || !scene._motionLoaded || !scene._motionTracks?.length) {
        return { success: false, error: `Animation scene ${scene.startFrame}: temporal footage could not be decoded (${scene._motionLoadError || 'no playable clip was loaded'}).` }
      }
      const coveredSeconds = scene._motionTracks.reduce((sum, track) => sum + Math.max(0, Number(track.duration) || 0), 0)
      if (!scene.motion_clip_loop && coveredSeconds + 1 / spec.fps < scene.seconds) {
        return { success: false, error: `Animation scene ${scene.startFrame}: footage covers ${coveredSeconds.toFixed(2)}s of ${scene.seconds.toFixed(2)}s. Supply a longer clip or enable motion_clip_loop.` }
      }
      await decodeMotionFrame(scene, 0)
      if (!scene._motionFrame) {
        return { success: false, error: `Animation scene ${scene.startFrame}: no video frame could be decoded.` }
      }
    }

    t.images_ms = Math.round(performance.now() - imagesAt)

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
          const frameTime = frameAt(spec, i)
          const scene = spec.scenes[sceneIdx]
          if (scene?.motion_clip_url || scene?.motion_clip_media_id || scene?._motionSegments?.length) {
            await ensureMotionClip(scene, warnings)
            const sceneTime = frameTime.t * scene.seconds
            await decodeMotionFrame(scene, sceneTime)
          }
          if (frameTime.prev?.scene?.motion_clip_url || frameTime.prev?.scene?.motion_clip_media_id || frameTime.prev?.scene?._motionSegments?.length) {
            const prev = frameTime.prev.scene
            await ensureMotionClip(prev, warnings)
            const sourceFps = Number(prev.motion_clip_fps) || (prev._motionVideo ? 30 : 6)
            await decodeMotionFrame(prev, Math.max(0, prev.seconds - 1 / sourceFps))
          }
          try {
            await paintFrame(ctx, spec, frameTime)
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
          visual_quality_note: animationVisualQualityNote(spec.scenes),
        } : {},
      })
    } catch (e) {
      console.warn('Could not store the rendered video:', e)
    }

    t.total_ms = Math.round(performance.now() - requestStartedAt)
    const finalWarnings = warnings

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
        takes: (scene._motionSegments || []).map(({ provider, model, seed, fps, frames, duration_sec, media_id, memory_mode, timings }) => ({ provider, model, seed, fps, frames, duration_sec, media_id, memory_mode, ...(timings ? { timings } : {}) })),
      })),
      narrated: clips.some(clip => clip?.pcm?.length > 0),
      audio_generated: generatedMusic.length > 0,
      has_audio: !!result.audio,
      audio_codec: result.audio || null,
      voice: clips.some(clip => clip?.pcm?.length > 0) ? (VOICES[args.voice] ? args.voice : DEFAULT_VOICE) : null,
      ...(voiceError ? { warning: `Some narration could not be generated (${voiceError}); successfully rendered speech and music were preserved.` } : {}),
      ...(finalWarnings.length ? { warnings: finalWarnings } : {}),
      visual_quality_note: animationVisualQualityNote(spec.scenes),
      // The app renders a player and a download button from media_id; the model
      // has no URL to quote and must not invent one.
      display: 'The video is already shown to the user with a player and a download button. Do not print a link.',
      note: `Video composed on this device (${result.encoder}); animation scenes require AI-generated or supplied temporal video footage. Max ${LIMITS.maxTotalSec}s per video part.` +
        (clips.some(clip => clip?.pcm?.length > 0)
          ? ' Narration includes burnt-in subtitles; scene lengths were stretched to fit each line.'
          : ' No narration was requested or available.') +
        ` Motion provider: ${args.motion_provider || 'supplied footage'}${['fal', 'nvidia'].includes(args.motion_provider) ? ` (${args.motion_model || (args.motion_provider === 'nvidia' ? 'nvidia/cosmos3-nano' : 'kling-3-pro')})` : ''}; motion mode: ${resolvedVideoMotionMode}.` +
        (generatedMusic.length ? ' Generated audio is mixed into the soundtrack.' : soundtrack ? ' Procedural music is mixed into the soundtrack.' : ''),
    }
  },
}

const renderSingleVideo = videoRenderTool.execute.bind(videoRenderTool)

async function releaseTemporaryNvidiaVideoUrls(args) {
  if (args?.motion_provider !== 'nvidia') return
  const { releaseNvidiaCosmosVideoUrls } = await import('./nvidiaCosmosVideo')
  releaseNvidiaCosmosVideoUrls()
}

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
  if (batches.length <= 1) {
    try {
      return await renderSingleVideo(args, { signal, onProgress })
    } finally {
      await releaseTemporaryNvidiaVideoUrls(args)
    }
  }

  const { getRetainedAnimationPart } = await import('../db')
  const fingerprint = await animationFingerprint(args)

  const parts = []
  // Retain visual references for recurring cast across part boundaries.
  // Each inner render updates this map; URLs are released after this job.
  const continuityImages = new Map()
  let completedSeconds = 0
  let resumedParts = 0
  const incompleteResult = (message, providerFailure = null) => parts.length
    ? {
        success: true,
        tool: 'video_render',
        long_form: true,
        partial: true,
        error: message,
        ...(providerFailure?.provider_failure ? {
          provider_failure: true,
          failed_provider: providerFailure.failed_provider,
          failed_model: providerFailure.failed_model,
          retryable: false,
          requires_user_action: true,
        } : {}),
        duration_sec: Number(completedSeconds.toFixed(2)),
        part_count: parts.length,
        total_parts: batches.length,
        resumed_parts: resumedParts,
        parts,
        warnings: combinedPartWarnings(parts),
        visual_quality_note: combinedPartQualityNote(parts, scenes),
      }
    : {
        success: false,
        error: message,
        ...(providerFailure?.provider_failure ? {
          provider_failure: true,
          failed_provider: providerFailure.failed_provider,
          failed_model: providerFailure.failed_model,
          retryable: false,
          requires_user_action: true,
        } : {}),
      }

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
      return incompleteResult(`Rendering stopped at part ${index + 1} of ${batches.length}. ${result?.error || 'The renderer failed.'}`, result)
    }
    if (result?.provider_failure) {
      return incompleteResult(`Rendering stopped at part ${index + 1} of ${batches.length}. ${result.error || 'The selected video provider failed.'}`, result)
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
    visual_quality_note: combinedPartQualityNote(parts, scenes),
  }
  } finally {
    for (const reference of continuityImages.values()) {
      if (reference?.startsWith('blob:')) URL.revokeObjectURL(reference)
    }
    await releaseTemporaryNvidiaVideoUrls(args)
  }
}
