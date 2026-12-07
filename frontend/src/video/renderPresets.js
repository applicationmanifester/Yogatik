/**
 * Render presets — bridges frontend UI to backend FFmpeg pipeline improvements.
 *
 * Mirrors the streaming profiles & hardware encoder presets defined in
 * `animation_movie_studio/pipeline/config.py` so the frontend can:
 *   - pick a bitrate profile per platform (YouTube, Instagram, proxy)
 *   - request hardware-accelerated encode (NVENC/QSV/AMF/software)
 *   - generate low-res proxies for fast editing, then conform to full-res
 *   - apply auto-ducking (music lowered during voice)
 *   - persist + resume render checkpoints across crashes
 */

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Streaming / adaptive bitrate profiles (mirrors config.py STREAMING_PROFILES)
// ┄────────────────────────────────────────────────────────────────

const STREAMING_PROFILES = {
  youtube_1080p: {
    name: 'YouTube 1080p',
    width: 1920,
    height: 1080,
    fps: 30,
    videoBitrateKbps: 8000,
    audioBitrateKbps: 128,
    codec: 'libx264',
    preset: 'medium',
    crf: 18,
    description: 'Standard YouTube upload — balanced quality & speed',
  },
  youtube_4k: {
    name: 'YouTube 4K',
    width: 3840,
    height: 2160,
    fps: 30,
    videoBitrateKbps: 35000,
    audioBitrateKbps: 192,
    codec: 'libx264',
    preset: 'slow',
    crf: 17,
    description: 'Ultra HD YouTube — maximum quality, larger file',
  },
  instagram_reel: {
    name: 'Instagram Reel / TikTok',
    width: 1080,
    height: 1920,
    fps: 30,
    videoBitrateKbps: 5000,
    audioBitrateKbps: 128,
    codec: 'libx264',
    preset: 'fast',
    crf: 20,
    description: 'Vertical 9:16 mobile format',
  },
  proxies_720p: {
    name: 'Proxy 720p (Edit)',
    width: 1280,
    height: 720,
    fps: 30,
    videoBitrateKbps: 2500,
    audioBitrateKbps: 96,
    codec: 'libx264',
    preset: 'fast',
    crf: 23,
    description: 'Low-res proxy — fast editing, conform later',
  },
  proxies_540p: {
    name: 'Proxy 540p (Fast Edit)',
    width: 960,
    height: 540,
    fps: 30,
    videoBitrateKbps: 1500,
    audioBitrateKbps: 96,
    codec: 'libx264',
    preset: 'ultrafast',
    crf: 25,
    description: 'Ultra-fast proxy for slow machines',
  },
}

function getStreamingProfile(key) {
  return STREAMING_PROFILES[key]
}

function listStreamingProfiles() {
  return Object.entries(STREAMING_PROFILES).map(([key, p]) => ({ key, ...p }))
}

// ┄────────────────────────────────────────────────────────────────
// Hardware encoder presets (mirrors config.py HARDWARE_ENCODERS)
// ┄────────────────────────────────────────────────────────────────

const HARDWARE_ENCODERS = {
  software: {
    name: 'Software (libx264)',
    ffmpegEncoder: 'libx264',
    deviceType: 'none',
    requiresHardwareDevice: false,
    gpuVendor: 'none',
    description: 'CPU encoding — works everywhere, slower',
  },
  nvenc: {
    name: 'NVIDIA NVENC (H.264)',
    ffmpegEncoder: 'h264_nvenc',
    deviceType: 'cuda',
    requiresHardwareDevice: true,
    gpuVendor: 'nvidia',
    description: 'NVIDIA GPU hardware encode — fast',
  },
  nvenc_hevc: {
    name: 'NVIDIA NVENC (HEVC/H.265)',
    ffmpegEncoder: 'hevc_nvenc',
    deviceType: 'cuda',
    requiresHardwareDevice: true,
    gpuVendor: 'nvidia',
    description: 'NVIDIA GPU HEVC — smaller files, fast encode',
  },
  qsv: {
    name: 'Intel QuickSync (H.264)',
    ffmpegEncoder: 'h264_qsv',
    deviceType: 'qsv',
    requiresHardwareDevice: true,
    gpuVendor: 'intel',
    description: 'Intel iGPU hardware encode — fast',
  },
  amf: {
    name: 'AMD AMF (H.264)',
    ffmpegEncoder: 'h264_amf',
    deviceType: 'd3d11va',
    requiresHardwareDevice: true,
    gpuVendor: 'amd',
    description: 'AMD GPU hardware encode — fast',
  },
}

function getHardwareEncoder(key) {
  return HARDWARE_ENCODERS[key]
}

function listHardwareEncoders() {
  return Object.entries(HARDWARE_ENCODERS).map(([key, e]) => ({ key, ...e }))
}

// ┄────────────────────────────────────────────────────────────────
// Auto-ducking defaults (music lowered during voice)
// ┄────────────────────────────────────────────────────────────────

const DEFAULT_DUCK_SETTINGS = {
  enabled: false,
  voiceTrackId: null,
  musicTrackId: null,
  duckAmountDb: -12,
  attackMs: 50,
  releaseMs: 200,
}

// ┄────────────────────────────────────────────────────────────────
// Proxy workflow defaults
// ┄────────────────────────────────────────────────────────────────

const DEFAULT_PROXY_SETTINGS = {
  enabled: false,
  profile: 'proxies_720p',
  conformToFullResOnExport: true,
}

// ┄────────────────────────────────────────────────────────────────
// Checkpoint / resume state (persisted to localStorage)
// ┄────────────────────────────────────────────────────────────────

const CHECKPOINT_STORAGE_KEY = 'yogatik_video_checkpoint'

function loadCheckpoint(movieId) {
  try {
    const raw = localStorage.getItem(CHECKPOINT_STORAGE_KEY)
    if (!raw) return null
    const data = JSON.parse(raw)
    if (data.movieId !== movieId) return null
    return data
  } catch {
    return null
  }
}

function saveCheckpoint(state) {
  try {
    state.lastUpdatedAt = Date.now()
    localStorage.setItem(CHECKPOINT_STORAGE_KEY, JSON.stringify(state))
  } catch {
    // localStorage may be disabled — silently degrade
  }
}

function clearCheckpoint() {
  try {
    localStorage.removeItem(CHECKPOINT_STORAGE_KEY)
  } catch {
    /* ignore */
  }
}

function isShotDone(state, shotId) {
  return state && state.completedShots.includes(shotId)
}

function markShotDone(state, shotId) {
  if (!state) throw new Error('No checkpoint state to update')
  if (state.completedShots.includes(shotId)) return state
  return {
    ...state,
    completedShots: [...state.completedShots, shotId],
    failedShots: state.failedShots.filter((id) => id !== shotId),
  }
}

function markShotFailed(state, shotId) {
  if (!state) throw new Error('No checkpoint state to update')
  return {
    ...state,
    failedShots: [...state.failedShots, shotId],
  }
}

// ┄────────────────────────────────────────────────────────────────

function resolveRenderSettings({
  streamingProfileKey = null,
  encoderKey = 'software',
  proxySettings = null,
  duckSettings = null,
  maxConcurrentShots = 1,
  enableCheckpoint = true,
} = {}) {
  const encoder = getHardwareEncoder(encoderKey)
  let width = 1920
  let height = 1080
  let fps = 30
  let videoBitrateKbps = undefined
  let audioBitrateKbps = undefined
  let preset = undefined
  let crf = undefined

  if (streamingProfileKey && streamingProfileKey in STREAMING_PROFILES) {
    const profile = STREAMING_PROFILES[streamingProfileKey]
    width = profile.width
    height = profile.height
    fps = profile.fps
    videoBitrateKbps = profile.videoBitrateKbps
    audioBitrateKbps = profile.audioBitrateKbps
    preset = profile.preset
    crf = profile.crf

    if (encoderKey !== 'software') {
      preset = undefined
      crf = undefined
      videoBitrateKbps = profile.videoBitrateKbps
      audioBitrateKbps = profile.audioBitrateKbps
    }
  }

  return {
    width,
    height,
    fps,
    encoderKey,
    ffmpegEncoder:
      streamingProfileKey && streamingProfileKey.startsWith('proxies_')
        ? HARDWARE_ENCODERS.software.ffmpegEncoder
        : encoder.ffmpegEncoder,
    deviceType:
      streamingProfileKey && streamingProfileKey.startsWith('proxies_')
        ? undefined
        : encoder.requiresHardwareDevice
          ? encoder.deviceType
          : undefined,
    preset,
    crf,
    videoBitrateKbps,
    audioBitrateKbps,
    streamingProfileKey,
    proxySettings:
      proxySettings && proxySettings.enabled ? proxySettings : DEFAULT_PROXY_SETTINGS,
    duckSettings:
      duckSettings && duckSettings.enabled ? duckSettings : DEFAULT_DUCK_SETTINGS,
    maxConcurrentShots,
    enableCheckpoint,
  }
}

export {
  STREAMING_PROFILES,
  HARDWARE_ENCODERS,
  DEFAULT_DUCK_SETTINGS,
  DEFAULT_PROXY_SETTINGS,
  getStreamingProfile,
  listStreamingProfiles,
  getHardwareEncoder,
  listHardwareEncoders,
  loadCheckpoint,
  saveCheckpoint,
  clearCheckpoint,
  isShotDone,
  markShotDone,
  markShotFailed,
  CHECKPOINT_STORAGE_KEY,
  resolveRenderSettings,
}
