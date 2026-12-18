/**
 * Model metadata and Fal payload mappers for Yogatik's Creative Media Studio.
 * The visible catalog is filtered to endpoints with verified request schemas.
 */

export const STUDIO_CATEGORIES = ['all', 'video', 'image']

const STUDIO_CANDIDATES = [
  // ── Video Models ──────────────────────────────────────────────────────────
  {
    id: 'kling-3-turbo',
    name: 'Kling 3 Turbo',
    kind: 'video',
    badge: 'Fast',
    provider: 'Kuaishou',
    platformPath: 'kling-video/v3.0/turbo',
    description: 'Ultra-fast video generation with cinematic quality and smooth motion.',
    aspectRatios: ['16:9', '9:16', '1:1'],
    durations: ['5s', '10s'],
    resolutions: ['720p', '1080p'],
    supportsMotion: true,
    supportsStartFrame: true,
    supportsEndFrame: true,
    defaultSettings: { aspectRatio: '16:9', duration: '5s', resolution: '720p', motion: 5 },
  },
  {
    id: 'kling-3-std',
    name: 'Kling 3 Standard',
    kind: 'video',
    badge: 'Standard',
    provider: 'Kuaishou',
    platformPath: 'kling-video/v3.0/std',
    description: 'High-fidelity video with natural physics and coherent lighting.',
    aspectRatios: ['16:9', '9:16', '1:1'],
    durations: ['5s', '10s'],
    resolutions: ['720p', '1080p'],
    supportsMotion: true,
    supportsStartFrame: true,
    supportsEndFrame: true,
    defaultSettings: { aspectRatio: '16:9', duration: '5s', resolution: '1080p', motion: 5 },
  },
  {
    id: 'kling-3-pro',
    name: 'Kling 3 Pro',
    kind: 'video',
    badge: 'Pro Quality',
    provider: 'Kuaishou',
    platformPath: 'kling-video/v3.0/pro',
    description: 'Maximum fidelity and temporal stability for professional VFX and cinematic scenes.',
    aspectRatios: ['16:9', '9:16', '1:1', '21:9'],
    durations: ['5s', '10s'],
    resolutions: ['1080p', '4k'],
    supportsMotion: true,
    supportsStartFrame: true,
    supportsEndFrame: true,
    defaultSettings: { aspectRatio: '16:9', duration: '5s', resolution: '1080p', motion: 6 },
  },
  {
    id: 'kling-3-motion-std',
    name: 'Kling 3 Motion Control',
    kind: 'video',
    badge: 'Camera Control',
    provider: 'Kuaishou',
    platformPath: 'kling-video/v3/motion-control/std',
    description: 'Precision camera motion control (pan, zoom, tilt, roll) with high consistency.',
    aspectRatios: ['16:9', '9:16', '1:1'],
    durations: ['5s'],
    resolutions: ['720p', '1080p'],
    supportsMotion: true,
    supportsStartFrame: true,
    supportsEndFrame: false,
    defaultSettings: { aspectRatio: '16:9', duration: '5s', resolution: '720p', motion: 7 },
  },
  {
    id: 'seedance-2.5',
    name: 'ByteDance Seedance 2.5',
    kind: 'video',
    badge: 'State of the Art',
    provider: 'ByteDance',
    platformPath: 'bytedance/seedance-2.5',
    description: 'Leading photorealistic character consistency, fluid motion, and prompt adherence.',
    aspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    durations: ['5s', '10s'],
    resolutions: ['720p', '1080p'],
    supportsMotion: true,
    supportsStartFrame: true,
    supportsEndFrame: true,
    defaultSettings: { aspectRatio: '16:9', duration: '5s', resolution: '1080p', motion: 5 },
  },
  {
    id: 'seedance-2.5-edit',
    name: 'ByteDance Seedance 2.5 Edit',
    kind: 'video',
    badge: 'Video-to-Video',
    provider: 'ByteDance',
    platformPath: 'bytedance/seedance-2.5/video-edit',
    description: 'Modify style, lighting, or characters inside an existing video clip.',
    aspectRatios: ['16:9', '9:16', '1:1'],
    durations: ['5s', '10s'],
    resolutions: ['720p', '1080p'],
    supportsMotion: false,
    supportsStartFrame: true,
    supportsEndFrame: false,
    defaultSettings: { aspectRatio: '16:9', duration: '5s', resolution: '720p', motion: 5 },
  },
  {
    id: 'seedance-2.5-extend',
    name: 'ByteDance Seedance 2.5 Extend',
    kind: 'video',
    badge: 'Extend Clip',
    provider: 'ByteDance',
    platformPath: 'bytedance/seedance-2.5/video-extend',
    description: 'Seamlessly lengthen video clips while preserving temporal flow and scene context.',
    aspectRatios: ['16:9', '9:16'],
    durations: ['5s'],
    resolutions: ['720p', '1080p'],
    supportsMotion: false,
    supportsStartFrame: true,
    supportsEndFrame: false,
    defaultSettings: { aspectRatio: '16:9', duration: '5s', resolution: '720p', motion: 5 },
  },
  {
    id: 'seedance-2-fast',
    name: 'ByteDance Seedance 2.0 Fast',
    kind: 'video',
    badge: 'Fast',
    provider: 'ByteDance',
    platformPath: 'bytedance/seedance-2.0/fast',
    description: 'Rapid video generation ideal for rapid prototyping and storyboarding.',
    aspectRatios: ['16:9', '9:16', '1:1'],
    durations: ['5s'],
    resolutions: ['720p'],
    supportsMotion: true,
    supportsStartFrame: true,
    supportsEndFrame: false,
    defaultSettings: { aspectRatio: '16:9', duration: '5s', resolution: '720p', motion: 5 },
  },
  {
    id: 'wan-3-prime',
    name: 'Wan 3 Prime',
    kind: 'video',
    badge: 'Open Weight SOTA',
    provider: 'Wan',
    platformPath: 'wan/v3.0/prime',
    description: 'High dynamics and detailed textures powered by advanced 3D DiT diffusion.',
    aspectRatios: ['16:9', '9:16', '1:1', '21:9'],
    durations: ['5s', '8s'],
    resolutions: ['720p', '1080p'],
    supportsMotion: true,
    supportsStartFrame: true,
    supportsEndFrame: false,
    defaultSettings: { aspectRatio: '16:9', duration: '5s', resolution: '1080p', motion: 6 },
  },
  {
    id: 'wan-2.7',
    name: 'Wan 2.7',
    kind: 'video',
    badge: 'Efficient',
    provider: 'Wan',
    platformPath: 'wan/v2.7',
    description: 'Reliable video generation with fine-grained motion nuance.',
    aspectRatios: ['16:9', '9:16', '1:1'],
    durations: ['5s'],
    resolutions: ['720p'],
    supportsMotion: true,
    supportsStartFrame: true,
    supportsEndFrame: false,
    defaultSettings: { aspectRatio: '16:9', duration: '5s', resolution: '720p', motion: 5 },
  },
  {
    id: 'ltx-video',
    name: 'LTX Video',
    kind: 'video',
    badge: 'Realtime Speed',
    provider: 'Lightricks',
    platformPath: 'lightricks/ltx-video',
    description: 'Sub-second real-time video generation with spatial-temporal diffusion.',
    aspectRatios: ['16:9', '9:16', '1:1'],
    durations: ['5s'],
    resolutions: ['720p'],
    supportsMotion: false,
    supportsStartFrame: true,
    supportsEndFrame: false,
    defaultSettings: { aspectRatio: '16:9', duration: '5s', resolution: '720p', motion: 5 },
  },
  {
    id: 'minimax-video-01',
    name: 'MiniMax Video-01',
    kind: 'video',
    badge: 'Cinematic',
    provider: 'MiniMax',
    platformPath: 'minimax/video-01',
    description: 'Exceptional visual realism and natural human movement dynamics.',
    aspectRatios: ['16:9', '9:16', '1:1'],
    durations: ['6s'],
    resolutions: ['720p', '1080p'],
    supportsMotion: true,
    supportsStartFrame: true,
    supportsEndFrame: false,
    defaultSettings: { aspectRatio: '16:9', duration: '6s', resolution: '720p', motion: 5 },
  },
  {
    id: 'pixverse-v3',
    name: 'PixVerse v3',
    kind: 'video',
    badge: 'Stylized',
    provider: 'PixVerse',
    platformPath: 'pixverse/v3',
    description: 'Rich artistic styling, cinematic lighting, and 4K upscaling support.',
    aspectRatios: ['16:9', '9:16', '1:1'],
    durations: ['5s', '8s'],
    resolutions: ['720p', '1080p'],
    supportsMotion: true,
    supportsStartFrame: true,
    supportsEndFrame: false,
    defaultSettings: { aspectRatio: '16:9', duration: '5s', resolution: '720p', motion: 5 },
  },

  // ── Image Models ──────────────────────────────────────────────────────────
  {
    id: 'soul-cinema',
    name: 'Soul Cinema',
    kind: 'image',
    badge: 'Cinematic 35mm',
    provider: 'Higgsfield',
    platformPath: 'higgsfield-ai/soul/cinema',
    description: '35mm anamorphic camera rendering with organic film grain and depth of field.',
    aspectRatios: ['16:9', '21:9', '9:16', '1:1', '4:3'],
    durations: [],
    resolutions: ['1080p', '4k'],
    supportsMotion: false,
    supportsStartFrame: true,
    supportsEndFrame: false,
    defaultSettings: { aspectRatio: '16:9', resolution: '1080p', batchSize: 1 },
  },
  {
    id: 'soul-2',
    name: 'Soul 2 Standard',
    kind: 'image',
    badge: 'Photorealism',
    provider: 'Higgsfield',
    platformPath: 'higgsfield-ai/soul/v2/standard',
    description: 'State of the art portrait and editorial photography with realistic skin textures.',
    aspectRatios: ['1:1', '16:9', '9:16', '4:5', '3:2'],
    durations: [],
    resolutions: ['1080p', '4k'],
    supportsMotion: false,
    supportsStartFrame: true,
    supportsEndFrame: false,
    defaultSettings: { aspectRatio: '1:1', resolution: '1080p', batchSize: 1 },
  },
  {
    id: 'flux-1.1-pro',
    name: 'FLUX 1.1 Pro',
    kind: 'image',
    badge: 'Pro Tier',
    provider: 'Black Forest Labs',
    platformPath: 'black-forest-labs/flux-1.1-pro',
    description: 'Industry-leading prompt precision, typography in images, and fine details.',
    aspectRatios: ['1:1', '16:9', '9:16', '4:3', '3:2', '21:9'],
    durations: [],
    resolutions: ['1080p', '2k'],
    supportsMotion: false,
    supportsStartFrame: false,
    supportsEndFrame: false,
    defaultSettings: { aspectRatio: '16:9', resolution: '1080p', batchSize: 1 },
  },
  {
    id: 'flux-dev',
    name: 'FLUX.1 [dev]',
    kind: 'image',
    badge: 'Creative',
    provider: 'Black Forest Labs',
    platformPath: 'black-forest-labs/flux-dev',
    description: 'High-quality open-weight foundation model with versatile aesthetic range.',
    aspectRatios: ['1:1', '16:9', '9:16', '4:3'],
    durations: [],
    resolutions: ['1080p'],
    supportsMotion: false,
    supportsStartFrame: false,
    supportsEndFrame: false,
    defaultSettings: { aspectRatio: '1:1', resolution: '1080p', batchSize: 1 },
  },
  {
    id: 'ideogram-v2',
    name: 'Ideogram v2',
    kind: 'image',
    badge: 'Typography King',
    provider: 'Ideogram',
    platformPath: 'ideogram/v2',
    description: 'Flawless text rendering, graphic design, posters, and logo generation.',
    aspectRatios: ['1:1', '16:9', '9:16', '3:4', '4:3'],
    durations: [],
    resolutions: ['1080p'],
    supportsMotion: false,
    supportsStartFrame: false,
    supportsEndFrame: false,
    defaultSettings: { aspectRatio: '1:1', resolution: '1080p', batchSize: 1 },
  },
  {
    id: 'recraft-v3',
    name: 'Recraft v3',
    kind: 'image',
    badge: 'Vector & Raster',
    provider: 'Recraft',
    platformPath: 'recraft-ai/recraft-v3',
    description: 'Precision vector graphics, illustrations, icons, and branding art.',
    aspectRatios: ['1:1', '16:9', '9:16'],
    durations: [],
    resolutions: ['1080p', '2k'],
    supportsMotion: false,
    supportsStartFrame: false,
    supportsEndFrame: false,
    defaultSettings: { aspectRatio: '1:1', resolution: '1080p', batchSize: 1 },
  },
]

// Keep the picker limited to Fal endpoints that Yogatik has an explicit
// payload mapping for. The upstream 38-model list mixed product names with
// non-Fal route names, so most entries could never return a generated asset.
const VERIFIED_FAL_ENDPOINTS = {
  'kling-3-pro': {
    platformPath: 'fal-ai/kling-video/v3/pro/text-to-video',
    imageToVideoPath: 'fal-ai/kling-video/v3/pro/image-to-video',
    imageInputField: 'start_image_url',
    aspectRatios: ['16:9', '9:16', '1:1'],
    durations: ['5s', '10s', '15s'],
    resolutions: [],
    supportsMotion: false,
    supportsStartFrame: true,
    acceptsAspectRatio: true,
    acceptsResolution: false,
  },
  'kling-3-std': {
    platformPath: 'fal-ai/kling-video/v3/standard/text-to-video',
    imageToVideoPath: 'fal-ai/kling-video/v3/standard/image-to-video',
    imageInputField: 'start_image_url',
    aspectRatios: ['16:9', '9:16', '1:1'],
    durations: ['5s', '10s', '15s'],
    resolutions: [],
    supportsMotion: false,
    supportsStartFrame: true,
    acceptsAspectRatio: true,
    acceptsResolution: false,
  },
  'seedance-2.5': {
    platformPath: 'bytedance/seedance-2.5/us/text-to-video',
    imageToVideoPath: 'bytedance/seedance-2.5/us/image-to-video',
    imageInputField: 'image_url',
    aspectRatios: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'],
    durations: ['5s', '10s', '15s', '30s'],
    resolutions: ['480p', '720p', '1080p', '4k'],
    supportsMotion: false,
    supportsStartFrame: true,
    acceptsAspectRatio: true,
    acceptsResolution: true,
  },
  'wan-2.7': {
    platformPath: 'fal-ai/wan/v2.7/text-to-video',
    aspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    durations: ['5s', '10s', '15s'],
    resolutions: ['720p', '1080p'],
    supportsMotion: false,
    supportsStartFrame: false,
    acceptsAspectRatio: true,
    acceptsResolution: true,
  },
  'flux-1.1-pro': {
    platformPath: 'fal-ai/flux-pro/v1.1',
    aspectRatios: [],
    durations: [],
    resolutions: [],
    supportsMotion: false,
    supportsStartFrame: false,
    acceptsAspectRatio: false,
    acceptsResolution: false,
  },
}

export const STUDIO_MODELS = STUDIO_CANDIDATES
  .filter(model => Object.hasOwn(VERIFIED_FAL_ENDPOINTS, model.id))
  .map(model => ({ ...model, ...VERIFIED_FAL_ENDPOINTS[model.id] }))

export function getStudioModel(id) {
  return STUDIO_MODELS.find(m => m.id === id) || STUDIO_MODELS[0]
}

/**
 * Format prompt & parameters into the standard platform payload.
 */
export function toPlatformPayload(modelId, prompt, settings = {}, options = {}) {
  const model = getStudioModel(modelId)
  const isVideo = model.kind === 'video'
  
  const payload = {
    prompt: prompt.trim(),
  }

  if (model.acceptsAspectRatio && settings.aspectRatio && !options.startFrameUrl) {
    payload.aspect_ratio = settings.aspectRatio
  }
  if (model.acceptsResolution && settings.resolution) {
    payload.resolution = settings.resolution
  }
  if (isVideo && settings.duration) {
    payload.duration = settings.duration.replace('s', '')
  }
  if (isVideo) payload.generate_audio = false
  if (options.startFrameUrl) {
    if (!model.imageToVideoPath || !model.imageInputField) {
      throw new Error(`${model.name} does not support a reference image in Yogatik.`)
    }
    payload[model.imageInputField] = options.startFrameUrl
  }
  if (options.endFrameUrl) {
    payload.end_frame = options.endFrameUrl
  }
  if (settings.seed) {
    payload.seed = Number(settings.seed)
  }

  return {
    path: options.startFrameUrl ? model.imageToVideoPath : model.platformPath,
    body: payload,
  }
}

const STORAGE_KEY_API_KEY = 'yogatik_studio_platform_key'
const STORAGE_KEY_RUNS = 'yogatik_studio_runs_history'
const STORAGE_KEY_PENDING_JOBS = 'yogatik_studio_pending_fal_jobs'
let studioApiKeyCache = ''
let studioApiKeyLoaded = false

export async function getStoredStudioApiKey({ reload = false } = {}) {
  if (reload) studioApiKeyLoaded = false
  if (studioApiKeyLoaded) return studioApiKeyCache
  try {
    const { db, getSetting, setSetting } = await import('./db.js')
    studioApiKeyCache = await getSetting('apikey_fal_studio', '') || ''
    if (!studioApiKeyCache) {
      // Move the earlier Dexie setting into the safeStorage-backed key namespace.
      const oldSetting = await getSetting('studio_fal_api_key', '') || ''
      let oldLocalKey = ''
      try { oldLocalKey = localStorage.getItem(STORAGE_KEY_API_KEY) || '' } catch { /* storage may be unavailable */ }
      const legacyKey = oldSetting || oldLocalKey
      if (legacyKey) {
        studioApiKeyCache = legacyKey
        await setSetting('apikey_fal_studio', legacyKey)
        if (oldSetting) await db.settings.delete('studio_fal_api_key')
        try { localStorage.removeItem(STORAGE_KEY_API_KEY) } catch { /* Dexie now owns the key */ }
      }
    }
  } catch {
    try { studioApiKeyCache = localStorage.getItem(STORAGE_KEY_API_KEY) || '' } catch { studioApiKeyCache = '' }
  }
  studioApiKeyLoaded = true
  return studioApiKeyCache
}

export async function saveStoredStudioApiKey(key) {
  const normalized = String(key || '').trim()
  studioApiKeyCache = normalized
  studioApiKeyLoaded = true
  try {
    const { setSetting } = await import('./db.js')
    await setSetting('apikey_fal_studio', normalized)
    try { localStorage.removeItem(STORAGE_KEY_API_KEY) } catch { /* key is stored in Dexie */ }
  } catch {
    try {
      if (normalized) localStorage.setItem(STORAGE_KEY_API_KEY, normalized)
      else localStorage.removeItem(STORAGE_KEY_API_KEY)
    } catch { /* browser storage unavailable */ }
  }
}

export function getStoredStudioRuns() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_RUNS)
    return raw ? JSON.parse(raw) : []
  } catch {
    return []
  }
}

export function saveStoredStudioRun(run) {
  try {
    const runs = getStoredStudioRuns()
    const updated = [run, ...runs.filter(r => r.id !== run.id)].slice(0, 100)
    localStorage.setItem(STORAGE_KEY_RUNS, JSON.stringify(updated))
    return updated
  } catch {
    return []
  }
}

export function deleteStoredStudioRun(id) {
  try {
    const runs = getStoredStudioRuns()
    const updated = runs.filter(r => r.id !== id)
    localStorage.setItem(STORAGE_KEY_RUNS, JSON.stringify(updated))
    return updated
  } catch {
    return []
  }
}

export function toggleFavoriteStudioRun(id) {
  try {
    const runs = getStoredStudioRuns()
    const updated = runs.map(r => r.id === id ? { ...r, favorite: !r.favorite } : r)
    localStorage.setItem(STORAGE_KEY_RUNS, JSON.stringify(updated))
    return updated
  } catch {
    return []
  }
}

export function getStoredStudioJobs() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_PENDING_JOBS)
    const jobs = raw ? JSON.parse(raw) : []
    return Array.isArray(jobs) ? jobs : []
  } catch { return [] }
}

export function saveStoredStudioJob(job) {
  if (!job?.id) return getStoredStudioJobs()
  try {
    const jobs = getStoredStudioJobs()
    const updated = [job, ...jobs.filter(item => item.id !== job.id)].slice(0, 50)
    localStorage.setItem(STORAGE_KEY_PENDING_JOBS, JSON.stringify(updated))
    return updated
  } catch { return [] }
}

export function deleteStoredStudioJob(id) {
  try {
    const updated = getStoredStudioJobs().filter(job => job.id !== id)
    localStorage.setItem(STORAGE_KEY_PENDING_JOBS, JSON.stringify(updated))
    return updated
  } catch { return [] }
}
