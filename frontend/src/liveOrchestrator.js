/**
 * liveOrchestrator.js — End-to-end live audio/video orchestration.
 *
 * Drives a live generation session end-to-end with REAL-TIME streaming:
 *   1. Connects to WebSocket /ws/live for bidirectional audio streaming
 *   2. Captures microphone input via MediaRecorder (PCM audio chunks)
 *   3. Streams audio to backend; backend responds with TTS audio chunks
 *   4. Plays assistant audio back in real time via Web Audio API
 *   5. Supports interrupt / barge-in (client can stop assistant mid-sentence)
 *   6. Falls back to the async ComfyUI + MP4 mux flow if WebSocket unavailable
 *
 * Nothing is sent off-device except audio to the local backend and prompts
 * to the local ComfyUI daemon.
 */

import { useLiveSessionStore } from './liveSessionStore'
import { encodeMp3FromText } from './audioEncoder'
import { muxFramesToMp4, saveMp4ViaIpc } from './videoMuxer'
import { comfyGenerateFrames } from './comfyClient'

const WS_BASE = (() => {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  const host = window.location.host
  return `${proto}//${host}/ws/live`
})()

const REST_BASE = window.location.origin

const PCM_SAMPLE_RATE = 16000
const PCM_CHANNELS = 1
const PCM_BIT_DEPTH = 16
const MEDIA_RECORDER_TIMESLICE = 100 // ms

// ── Web Audio context (resumed on first user gesture) ──
let audioCtx = null
function ensureAudioCtx() {
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)({
      sampleRate: PCM_SAMPLE_RATE,
    })
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume()
  }
  return audioCtx
}

// ── Audio playback queue for streaming PCM chunks ──
class AudioPlaybackQueue {
  constructor() {
    this.ctx = null
    this.queue = [] // ArrayBuffer chunks waiting to play
    this.isPlaying = false
    this.isInterrupted = false
    this.sourceNode = null
    this.bufferSource = null
    this.onEnd = null
  }

  async start() {
    this.ctx = ensureAudioCtx()
    this.isPlaying = true
    this.isInterrupted = false
    this.playNext()
  }

  async playNext() {
    if (this.isInterrupted || !this.isPlaying) {
      this.isPlaying = false
      if (this.onEnd) this.onEnd()
      return
    }
    const chunk = this.queue.shift()
    if (!chunk) {
      this.isPlaying = false
      if (this.onEnd) this.onEnd()
      return
    }
    try {
      this.bufferSource = this.ctx.createBufferSource()
      // Decode the chunk (assume MP3/MPEG from server)
      const arrayBuf = chunk instanceof ArrayBuffer ? chunk : chunk.buffer
      const audioBuf = await this.ctx.decodeAudioData(arrayBuf)
      this.bufferSource.buffer = audioBuf
      this.bufferSource.connect(this.ctx.destination)
      this.bufferSource.onended = () => {
        this.playNext()
      }
      this.bufferSource.start(0)
    } catch (err) {
      console.error('Audio chunk decode/play error:', err)
      this.playNext()
    }
  }

  enqueue(arrayBuffer) {
    this.queue.push(arrayBuffer)
    if (!this.isPlaying && !this.isInterrupted) {
      this.start()
    }
  }

  interrupt() {
    this.isInterrupted = true
    this.isPlaying = false
    this.queue = []
    if (this.bufferSource) {
      try { this.bufferSource.stop(0) } catch {}
      this.bufferSource.disconnect()
      this.bufferSource = null
    }
  }

  stop() {
    this.isPlaying = false
    this.isInterrupted = false
    this.queue = []
    if (this.bufferSource) {
      try { this.bufferSource.stop(0) } catch {}
      this.bufferSource.disconnect()
      this.bufferSource = null
    }
  }
}

const playback = new AudioPlaybackQueue()

// ── Live session state ──
let ws = null
let mediaRecorder = null
let micStream = null
let sessionId = null
let sessionStartTime = null
let pendingAudioChunks = []

/**
 * Connect to the live WebSocket and return the WebSocket instance.
 * @param {string} userId - optional user identifier
 * @returns {WebSocket}
 */
export function connectLive(userId = 'anonymous') {
  return new Promise((resolve, reject) => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      resolve(ws)
      return
    }

    const url = `${WS_BASE}?sessionId=${sessionId || 'live_' + Date.now()}&userId=${encodeURIComponent(userId)}`
    const socket = new WebSocket(url)

    socket.onopen = () => {
      ws = socket
      sessionId = url.split('sessionId=')[1].split('&')[0]
      sessionStartTime = Date.now()
      const store = useLiveSessionStore.getState()
      store.setSessionId(sessionId)
      store.setWsUrl(url)
      store.setStreaming(true)
      store.setStatus('streaming')
      resolve(socket)
    }

    socket.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data)
        handleSocketMessage(msg)
      } catch (err) {
        console.error('Failed to parse WS message:', err)
      }
    }

    socket.onerror = (err) => {
      console.error('Live WS error:', err)
      reject(err)
    }

    socket.onclose = () => {
      ws = null
      const store = useLiveSessionStore.getState()
      store.setStreaming(false)
      store.setSpeaking(false)
      store.setCanInterrupt(false)
    }
  })
}

/**
 * Handle incoming WebSocket messages from the backend.
 */
function handleSocketMessage(msg) {
  const store = useLiveSessionStore.getState()

  switch (msg.type) {
    case 'session_ready': {
      store.setSessionId(msg.sessionId)
      sessionId = msg.sessionId
      console.log('[Live] Session ready:', msg.sessionId)
      break
    }

    case 'audio_chunk': {
      // Assistant is speaking — play back the audio chunk
      store.setSpeaking(true)
      store.setCanInterrupt(true)

      // Record latency: time from session start to first audio chunk
      if (sessionStartTime && !store.latencyMs) {
        store.setLatencyMs(Date.now() - sessionStartTime)
      }

      const chunkBuf = base64ToArrayBuffer(msg.data)
      playback.enqueue(chunkBuf)

      if (msg.isFinal) {
        // Mark that this turn is done; speaking flag cleared on queue end
        playback.onEnd = () => {
          store.setSpeaking(false)
          store.setCanInterrupt(false)
        }
      }
      break
    }

    case 'audio_end': {
      store.setSpeaking(false)
      store.setCanInterrupt(false)
      playback.stop()
      break
    }

    case 'interrupted': {
      // Server acknowledged our interrupt
      playback.interrupt()
      store.setSpeaking(false)
      store.setCanInterrupt(false)
      break
    }

    case 'audio_received': {
      // Backend acknowledged our microphone audio
      console.log('[Live] Audio received by backend:', msg.bytes, 'bytes')
      break
    }

    case 'error': {
      console.error('[Live] Server error:', msg.error)
      store.setError(msg.error)
      store.setSpeaking(false)
      store.setCanInterrupt(false)
      break
    }

    case 'ack': {
      console.log('[Live] Ack:', msg.action)
      break
    }

    case 'pong': {
      // Heartbeat response — could measure RTT here
      break
    }

    default:
      console.log('[Live] Unknown message type:', msg.type)
  }
}

/**
 * Convert base64 string to ArrayBuffer.
 */
function base64ToArrayBuffer(base64) {
  const binary = atob(base64)
  const len = binary.length
  const bytes = new Uint8Array(len)
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes.buffer
}

/**
 * Start microphone capture and streaming.
 * Requests permission, creates MediaRecorder, sends PCM chunks over WS.
 */
export async function startMicStreaming() {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    await connectLive()
  }

  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        sampleRate: PCM_SAMPLE_RATE,
        channelCount: PCM_CHANNELS,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    })

    // MediaRecorder produces opaque chunks; we send them as-is (the backend buffers them)
    mediaRecorder = new MediaRecorder(micStream, {
      mimeType: 'audio/webm;codecs=opus',
    })

    mediaRecorder.ondataavailable = (event) => {
      if (event.data.size > 0 && ws && ws.readyState === WebSocket.OPEN) {
        // Convert Blob to base64 for JSON transport
        const reader = new FileReader()
        reader.onloadend = () => {
          const b64 = reader.result.split(',')[1]
          ws.send(JSON.stringify({
            type: 'audio_chunk',
            data: b64,
            sampleRate: PCM_SAMPLE_RATE,
            timestamp: Date.now(),
          }))
        }
        reader.readAsDataURL(event.data)
      }
    }

    mediaRecorder.onstop = () => {
      // Stop all tracks
      if (micStream) {
        micStream.getTracks().forEach((t) => t.stop())
        micStream = null
      }
      // Signal end of utterance to backend
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'audio_stop' }))
      }
    }

    mediaRecorder.start(MEDIA_RECORDER_TIMESLICE)

    const store = useLiveSessionStore.getState()
    store.setStreaming(true)

    return true
  } catch (err) {
    console.error('Mic access error:', err)
    throw err
  }
}

/**
 * Stop microphone streaming and signal end of utterance.
 */
export function stopMicStreaming() {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    mediaRecorder.stop()
  }
  if (micStream) {
    micStream.getTracks().forEach((t) => t.stop())
    micStream = null
  }
}

/**
 * Interrupt / barge-in: stop assistant playback immediately and notify server.
 */
export function interruptAssistant() {
  playback.interrupt()
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'interrupt' }))
  }
  const store = useLiveSessionStore.getState()
  store.setSpeaking(false)
  store.setCanInterrupt(false)
}

/**
 * Send text for the assistant to speak (server-side TTS, streamed back).
 */
export async function speakText(text, provider = 'piper_local') {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    await connectLive()
  }

  ws.send(JSON.stringify({
    type: 'speak',
    text,
    provider,
  }))
}

/**
 * Close the live WebSocket session.
 */
export function disconnectLive() {
  stopMicStreaming()
  playback.stop()
  if (ws) {
    ws.close()
    ws = null
  }
  const store = useLiveSessionStore.getState()
  store.setStreaming(false)
  store.setSpeaking(false)
  store.setCanInterrupt(false)
}

/**
 * Get the WebSocket connection status.
 */
export function getLiveStatus() {
  return {
    connected: ws ? ws.readyState === WebSocket.OPEN : false,
    sessionId,
    isStreaming: useLiveSessionStore.getState().isStreaming,
    isSpeaking: useLiveSessionStore.getState().isSpeaking,
    canInterrupt: useLiveSessionStore.getState().canInterrupt,
    latencyMs: useLiveSessionStore.getState().latencyMs,
  }
}

/* ═══════════════════════════════════════════════════════════════════════╗
   LEGACY ASYNC FLOW — kept for non-streaming video generation fallback   ║
   ╚═══════════════════════════════════════════════════════════════════╝ */

/**
 * Start a full live video+audio generation session (legacy async fallback).
 *
 * @param {string} prompt - User's generation prompt
 * @param {object} [opts]
 * @param {number} [opts.frameCount] - how many frames to generate (default 8)
 * @param {string} [opts.audioType] - 'tts' | 'music' | 'none' (default 'tts')
 * @returns {Promise<string>} sessionId
 */
export async function startLiveSession(prompt, opts = {}) {
  const store = useLiveSessionStore.getState()
  const id = store.startSession(prompt)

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

    return id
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
  disconnectLive()
  useLiveSessionStore.getState().reset()
}

/**
 * Set sessionId on store (helper used by connectLive).
 */
export function setSessionId(id) {
  useLiveSessionStore.getState().setSessionId(id)
}