/**
 * ipcBridge.cjs — Renderer → Main IPC bridge for Yogatik.
 *
 * Exposes a single `invoke(channel, payload)` helper that the renderer uses
 * to ask the Electron main process to perform privileged operations
 * (filesystem writes, auto-updater checks, ComfyUI daemon control, etc.).
 *
 * All channels are validated on the main side; this file only wires the
 * renderer preload to ipcRenderer.invoke.
 */

const { contextBridge, ipcRenderer } = require('electron')

// Allowed channels — anything not in this list is rejected.
const ALLOWED_CHANNELS = new Set([
  // Filesystem (Tauri-style colon notation)
  'fs:writeFile',
  'fs:readFile',
  'fs:listDir',
  // ComfyUI daemon
  'comfy:status',
  'comfy:set-root',
  'comfy:start',
  'comfy:cancel',
  'comfy:generate-image',
  'comfy:generate-image-anime',
  'comfy:generate-video',
  'comfy:generate-video-from-text',
  'comfy:mux-mp4',
  'comfy:mux-video-audio',
  'comfy:anime-presets',
  'comfy:generate-audio',
  'comfy:generate-animation',
  // Media studio
  'media:save-generated',
  'media:join-generated-videos',
  'media:export-mkv',
  // Music daemon
  'music:status',
  'music:set-root',
  'music:start',
  'music:generate',
  'music:extend',
  // TTS daemon
  'tts:status',
  'tts:set-root',
  'tts:start',
  'tts:speak',
  'tts:clone-voice',
  // Auto-updater
  'updater:check',
  'updater:download',
  // Session
  'session:save',
  'session:load',
])

function invoke(channel, payload) {
  if (!ALLOWED_CHANNELS.has(channel)) {
    throw new Error('IPC channel not allowed: ' + String(channel))
  }
  return ipcRenderer.invoke(channel, payload)
}

contextBridge.exposeInMainWorld('yogatikIpc', {
  invoke,
})

module.exports = { invoke, ALLOWED_CHANNELS }
