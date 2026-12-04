/**
 * Yogatik-owned local audio transport for Live.
 *
 * Captures 16 kHz mono PCM16 in AudioWorklet-sized frames, performs lightweight
 * voice activity detection on each frame, and hands complete utterances to the
 * on-device Whisper pipeline. No speech audio leaves the browser. The LLM
 * response still uses the selected provider's ordinary text streaming API.
 */
import { createMicCapture } from './audio'
import { transcribePcm16 } from '../whisper'
import { filterHallucination } from './localSTT'

const FRAME_MS = 32
const MIN_UTTERANCE_MS = 250
const END_SILENCE_MS = 320
const MAX_UTTERANCE_MS = 15000
const BASE_FLOOR = 0.012
const PRE_ROLL_FRAMES = 4

function frameRms(frame) {
  if (!frame?.length) return 0
  let sum = 0
  for (let i = 0; i < frame.length; i++) {
    const sample = frame[i] / 32768
    sum += sample * sample
  }
  return Math.sqrt(sum / frame.length)
}

/** Capture continuous PCM frames and emit locally transcribed utterances. */
export async function createRealtimeAudioTransport({
  lang,
  onFinal,
  onStatus,
  onError,
  onSpeechStart,
  isSpeaking,
  isMuted,
  deviceId,
  exactDevice = false,
} = {}) {
  onStatus?.('Starting Yogatik audio capture…')

  let closed = false
  let capture
  let noiseFloor = BASE_FLOOR
  let silenceFrames = 0
  let peakRms = 0
  let speechFrames = 0
  let speechStartAt = 0
  let voicedDuringPlayback = false
  let bargeFrames = 0
  let bargeReported = false
  let pending = []
  let preRoll = []
  const quietLevels = []

  const resetSegment = () => {
    pending = []
    silenceFrames = 0
    peakRms = 0
    speechFrames = 0
    speechStartAt = 0
    voicedDuringPlayback = false
    bargeFrames = 0
    bargeReported = false
  }

  const transcribeSegment = (frames, meta) => {
    if (closed || frames.length === 0) return
    const length = frames.reduce((total, frame) => total + frame.length, 0)
    const pcm = new Int16Array(length)
    let offset = 0
    for (const frame of frames) {
      pcm.set(frame, offset)
      offset += frame.length
    }
    void transcribePcm16(pcm, { lang }).then((text) => {
      if (closed) return
      const clean = filterHallucination(text)
      if (clean) onFinal?.(clean, meta)
    }).catch((err) => {
      if (!closed) onError?.(err instanceof Error ? err : new Error(String(err)))
    })
  }

  const onFrame = (frame) => {
    if (closed || isMuted?.()) {
      resetSegment()
      preRoll = []
      return
    }
    const now = Date.now()
    const level = frameRms(frame)
    const assistantSpeaking = Boolean(isSpeaking?.())
    const threshold = Math.max(BASE_FLOOR, noiseFloor * 1.55)
    const voiced = level >= threshold

    if (!assistantSpeaking && !voiced) {
      quietLevels.push(level)
      if (quietLevels.length > 64) quietLevels.shift()
      if (quietLevels.length >= 8) {
        const sorted = [...quietLevels].sort((a, b) => a - b)
        noiseFloor = Math.max(BASE_FLOOR, sorted[Math.floor(sorted.length * 0.75)] * 1.25)
      }
    }

    // Keep a short lead-in so the first consonant isn't clipped by VAD.
    if (!pending.length) {
      preRoll.push(frame)
      if (preRoll.length > PRE_ROLL_FRAMES) preRoll.shift()
    }

    if (assistantSpeaking && voiced) {
      voicedDuringPlayback = true
      bargeFrames++
      // Interrupt promptly, before waiting for the utterance and ASR result.
      if (bargeFrames >= 2 && !bargeReported) {
        bargeReported = true
        onSpeechStart?.()
      }
    } else if (!assistantSpeaking) {
      bargeFrames = 0
    }

    if (voiced) {
      if (!speechStartAt) {
        speechStartAt = now
        pending = preRoll.slice()
        speechFrames = 0
      }
      pending.push(frame)
      speechFrames++
      silenceFrames = 0
      peakRms = Math.max(peakRms, level)
    } else if (speechStartAt) {
      pending.push(frame)
      silenceFrames++
    }

    const elapsed = speechStartAt ? now - speechStartAt : 0
    if (speechStartAt && (silenceFrames * FRAME_MS >= END_SILENCE_MS || elapsed >= MAX_UTTERANCE_MS)) {
      const usable = speechFrames * FRAME_MS >= MIN_UTTERANCE_MS && peakRms >= BASE_FLOOR
      const frames = pending
      const meta = { endedAt: now, duringSpeech: voicedDuringPlayback }
      resetSegment()
      preRoll = []
      if (usable) transcribeSegment(frames, meta)
    }
  }

  try {
    capture = await createMicCapture(onFrame, {
      deviceId: deviceId || '',
      exactDevice,
      noiseSuppression: true,
      rawPcm16: true,
    })
  } catch (err) {
    if (deviceId && exactDevice) throw err
    // Browsers without AudioWorklet use the compatibility recorder in cascade.
    throw err
  }

  onStatus?.('Listening on-device (Yogatik audio transport)')
  return {
    setMuted(value) { capture?.setMuted(value) },
    stop() {
      if (closed) return
      closed = true
      resetSegment()
      preRoll = []
      void capture?.close()
      capture = null
    },
  }
}
