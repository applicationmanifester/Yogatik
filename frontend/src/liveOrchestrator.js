/**
 * liveOrchestrator.js — End-to-end ComfyUI video + audio orchestration.
 *
 * Drives a live generation session end-to-end:
 *   1. Sends a prompt to ComfyUI to generate image frames
 *   2. Collects the generated frame URIs
 *   3. Encodes an audio track (TTS or music) using lamejs
 *   4. Muxes frames + audio into an MP4 using mp4-muxer
 *   5. Saves the MP4 to disk via the Electron fs_* IPC bridge
 *   6. Reports progress through useLiveSessionStore
 *
 * Nothing is sent off-device except the prompt to the local ComfyUI daemon.
 */

import { useLiveSessionStore } from './liveSessionStore'
import { encodeMp3FromText } from './audioEncoder'
import { muxFramesToMp4, saveMp4ViaIpc } from './videoMuxer'
import { comfyGenerateFrames } from './comfyClient'

/**
 * Start a full live video+audio generation session.
 *
 * @param {string} prompt - User's generation prompt
 * @param {object} [opts]
 * @param {number} [opts.frameCount] - how many frames to generate (default 8)
 * @param {string} [opts.audioType] - 'tts' | 'music' | 'none' (default 'tts')
 * @returns {Promise<string>} sessionId
 */
export async function startLiveSession(prompt, opts = {}) {
  const store = useLiveSessionStore.getState()
  const sessionId = store.startSession(prompt)

  const frameCount = opts.frameCount || 8
  const audioType = opts.audioType || 'tts'

  try {
    // Step 1: Generate frames via ComfyUI
    store.setProgress(0.1)
    const frames = await comfyGenerateFrames(prompt, frameCount)
    store.addFrames(frames)
    store.setProgress(0.5)

    // Step 2: Generate audio track
    let audioUri = null
    if (audioType !== 'none') {
      audioUri = await encodeMp3FromText(prompt)
      store.setAudioTrack(audioUri)
    }
    store.setProgress(0.7)

    // Step 3: Mux frames + audio into MP4
    const { buffer } = await muxFramesToMp4(frames, audioUri)
    store.setProgress(0.9)

    // Step 4: Save MP4 to disk via IPC
    const filename = 'live_output_' + Date.now() + '.mp4'
    const filePath = await saveMp4ViaIpc(buffer, filename)
    store.setVideoOutput(filePath)

    return sessionId
  } catch (err) {
    store.setError(err)
    throw err
  }
}

/**
 * Get the current live session state.
 */
export function getLiveSession() {
  return useLiveSessionStore.getState()
}

/**
 * Reset the live session.
 */
export function resetLiveSession() {
  useLiveSessionStore.getState().reset()
}
