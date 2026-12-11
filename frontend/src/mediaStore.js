import { create } from 'zustand'

/**
 * mediaStore.js — multi-track media timeline state for video, music, voice-over.
 *
 * Tracks:
 *   video   — generated video clips (AnimateDiff/Wan text-to-video, SVD image-to-video, MP4 mux)
 *   music   — background scoring (MusicGen / Stable Audio Open)
 *   voice   — narration / cloned voice-over (Piper / MeloTTS / Fish Speech)
 *
 * Each clip = { id, track, start, duration, src (blob: or data:), mime,
 *               name, progress, generatedAt }
 */

export const useMediaStore = create((set, get) => ({
  clips: [],
  activeClipId: null,
  playhead: 0,
  duration: 60, // seconds, timeline length
  isPlaying: false,
  volume: 1.0,
  muteVideo: false,
  muteMusic: false,
  muteVoice: false,

  addClip: (clip) => set((state) => {
    const id = clip.id || `clip-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    return {
      clips: [...state.clips, { ...clip, id, generatedAt: Date.now() }],
      activeClipId: id,
      duration: Math.max(state.duration, clip.start + clip.duration + 2),
    }
  }),

  updateClip: (id, patch) => set((state) => ({
    clips: state.clips.map((c) => (c.id === id ? { ...c, ...patch } : c)),
  })),

  removeClip: (id) => set((state) => ({
    clips: state.clips.filter((c) => c.id !== id),
    activeClipId: state.activeClipId === id ? null : state.activeClipId,
  })),

  setPlayhead: (t) => set({ playhead: Math.max(0, Math.min(t, get().duration)) }),

  setPlaying: (playing) => set({ isPlaying: playing }),

  setDuration: (seconds) => set({ duration: Math.max(10, seconds) }),

  setVolume: (v) => set({ volume: Math.max(0, Math.min(1, v)) }),

  toggleMute: (track) => set((state) => {
    const key = `mute${track.charAt(0).toUpperCase()}${track.slice(1)}`
    return { [key]: !state[key] }
  }),

  setMute: (track, muted) => set((state) => {
    const key = `mute${track.charAt(0).toUpperCase()}${track.slice(1)}`
    return { [key]: muted }
  }),

  clearAll: () => set({ clips: [], activeClipId: null, playhead: 0 }),

  // Helpers
  clipsByTrack: () => get().clips.reduce((acc, c) => {
    acc[c.track] = [...(acc[c.track] || []), c]
    return acc
  }, {}),

  totalDuration: () => {
    const { clips } = get()
    if (!clips.length) return 0
    return Math.max(...clips.map((c) => c.start + c.duration))
  },
}))

/**
 * Base64 → blob URL helper (keeps generated media in memory, not on disk).
 */
export function base64ToBlobUrl(base64, mime) {
  const bytes = atob(base64)
  const buf = new Uint8Array(bytes.length)
  for (let i = 0; i < bytes.length; i++) buf[i] = bytes.charCodeAt(i)
  const blob = new Blob([buf], { type: mime })
  return URL.createObjectURL(blob)
}

/**
 * Revoke all clip blob URLs to avoid memory leaks.
 */
export function revokeClipUrls(clips) {
  clips.forEach((c) => {
    try { if (c.src?.startsWith('blob:')) URL.revokeObjectURL(c.src) } catch {}
  })
}
