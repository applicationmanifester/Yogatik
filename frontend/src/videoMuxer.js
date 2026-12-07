/**
 * videoMuxer.js — Mux generated frames + audio into an MP4 using mp4-muxer.
 *
 * mp4-muxer is already a frontend dependency. This module runs in the renderer
 * and returns an ArrayBuffer; the caller (liveOrchestrator / Electron) is
 * responsible for persisting it to disk via the fs_* IPC bridge.
 *
 * Nothing is sent off-device.
 */

import { createMuxer } from 'mp4-muxer'

/**
 * Mux an array of image frame URIs + optional audio URI into an MP4.
 *
 * @param {string[]} frameUris - Array of data URIs for frames
 * @param {string|null} audioUri - Optional audio data URI
 * @param {object} [opts]
 * @param {number} [opts.fps] - Frames per second (default 8)
 * @returns {Promise<{ buffer: ArrayBuffer, width: number, height: number }>}
 */
export async function muxFramesToMp4(frameUris, audioUri, opts = {}) {
  const fps = opts.fps || 8
  const width = 512
  const height = 512

  const muxer = createMuxer({ width, height, fps })

  // Add video frames
  for (const uri of frameUris) {
    const img = await loadImageFromUri(uri)
    muxer.addFrame(img)
  }

  // Add audio if provided
  if (audioUri) {
    const audioBuffer = await loadAudioFromUri(audioUri)
    muxer.addAudio(audioBuffer)
  }

  const mp4Buffer = muxer.flush()

  return { buffer: mp4Buffer, width, height }
}

/**
 * Load an image from a data URI into an ImageBitmap.
 */
async function loadImageFromUri(uri) {
  const response = await fetch(uri)
  const blob = await response.blob()
  return createImageBitmap(blob)
}

/**
 * Load audio from a data URI into an ArrayBuffer.
 */
async function loadAudioFromUri(uri) {
  const response = await fetch(uri)
  return response.arrayBuffer()
}

/**
 * Save an ArrayBuffer to disk via the Yogatik IPC bridge.
 * This must be called from the renderer where `window.yogatikIpc` is exposed.
 *
 * @param {ArrayBuffer} buffer
 * @param {string} filename
 * @returns {Promise<string>} local file path
 */
export async function saveMp4ViaIpc(buffer, filename) {
  if (typeof window === 'undefined' || !window.yogatikIpc) {
    throw new Error('yogatikIpc not available — running outside Electron')
  }
  const bytes = Array.from(new Uint8Array(buffer))
  const filePath = await window.yogatikIpc.invoke('fs:writeFile', {
    path: filename,
    data: bytes,
    base64: false,
  })
  return filePath
}
