/**
 * audioEncoder.js — Audio encoding helpers for Yogatik live sessions.
 *
 * Provides two paths:
 *   1. encodeMp3FromText(text) — calls the backend /v1/voice/synthesize REST endpoint
 *      to generate real TTS audio (Piper local, ElevenLabs, or OpenAI) and returns
 *      an MP3 data URI.
 *   2. encodeToneMp3FromText(text) — legacy lamejs tone-based placeholder (kept for
 *      offline/demo use when no backend is available).
 *
 * lamejs remains a dependency for the legacy tone path.
 */

import lamejs from 'lamejs'

const SAMPLE_RATE = 44100
const CHANNELS = 1
const KBPS = 128
const REST_BASE = window.location.origin

/**
 * Encode an MP3 from a text prompt using the backend's real TTS pipeline.
 *
 * @param {string} text - Text to synthesize
 * @param {object} [opts]
 * @param {string} [opts.provider] - 'piper_local' | 'elevenlabs' | 'openai'
 * @param {string} [opts.voice] - voice ID for cloud providers
 * @param {string} [opts.outputFormat] - 'mp3' | 'opus' | 'wav'
 * @returns {Promise<string>} data URI of the MP3 (audio/mpeg)
 */
export async function encodeMp3FromText(text, opts = {}) {
  const provider = opts.provider || 'piper_local'

  try {
    const res = await fetch(`${REST_BASE}/v1/voice/synthesize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        provider,
        outputFormat: 'mp3',
        voice: opts.voice,
        model: opts.model,
        speed: opts.speed || 1.0,
      }),
    })

    if (!res.ok) {
      throw new Error(`TTS backend error: ${res.status} ${await res.text()}`)
    }

    const data = await res.json()
    if (!data.success || !data.filePath) {
      throw new Error(data.error || 'TTS synthesis returned no file')
    }

    // Fetch the generated audio file and convert to data URI
    const audioRes = await fetch(`${REST_BASE}${data.url}`)
    if (!audioRes.ok) {
      throw new Error(`Failed to fetch audio file: ${audioRes.status}`)
    }

    const blob = await audioRes.blob()
    const url = URL.createObjectURL(blob)
    return url
  } catch (err) {
    console.warn('Real TTS failed, falling back to tone placeholder:', err.message)
    return encodeToneMp3FromText(text)
  }
}

/**
 * Legacy tone-based MP3 encoding using lamejs (placeholder TTS).
 * Generates an audible tone whose length scales with the prompt length.
 * Kept for offline/demo use when no backend is available.
 *
 * @param {string} text - Prompt text (length determines audio duration)
 * @returns {Promise<string>} data URI of the MP3 (audio/mpeg)
 */
export async function encodeToneMp3FromText(text) {
  return new Promise((resolve, reject) => {
    try {
      const samplesPerFrame = 1152
      const kbps = KBPS
      const enc = new lamejs.Mp3Encoder(CHANNELS, SAMPLE_RATE, kbps)

      // Duration scales with text length: ~50ms per char, min 1s, max 30s
      const durationMs = Math.min(30000, Math.max(1000, text.length * 50))
      const totalSamples = Math.floor((durationMs / 1000) * SAMPLE_RATE)
      const frameCount = Math.ceil(totalSamples / samplesPerFrame)

      const mp3Chunks = []

      for (let i = 0; i < frameCount; i++) {
        const startSample = i * samplesPerFrame
        const remaining = totalSamples - startSample
        const frameSize = Math.min(samplesPerFrame, remaining)

        const left = new Int16Array(samplesPerFrame)
        const right = new Int16Array(samplesPerFrame)

        // Generate a simple sine wave tone whose frequency varies with position
        for (let j = 0; j < frameSize; j++) {
          const t = (startSample + j) / SAMPLE_RATE
          const freq = 220 + (text.length % 100) * 4 // vary pitch by text length
          const sample = Math.sin(2 * Math.PI * freq * t) * 0.3
          left[j] = Math.floor(sample * 32767)
          right[j] = left[j]
        }

        // Pad remaining samples with silence
        for (let j = frameSize; j < samplesPerFrame; j++) {
          left[j] = 0
          right[j] = 0
        }

        const mp3buf = enc.encodeBuffer(left, right)
        if (mp3buf.length > 0) {
          mp3Chunks.push(mp3buf)
        }
      }

      const finalBuf = enc.flush()
      if (finalBuf.length > 0) {
        mp3Chunks.push(finalBuf)
      }

      // Concatenate all MP3 frames
      const totalLength = mp3Chunks.reduce((sum, c) => sum + c.length, 0)
      const result = new Uint8Array(totalLength)
      let offset = 0
      for (const chunk of mp3Chunks) {
        result.set(chunk, offset)
        offset += chunk.length
      }

      const blob = new Blob([result], { type: 'audio/mpeg' })
      const url = URL.createObjectURL(blob)
      resolve(url)
    } catch (err) {
      reject(err)
    }
  })
}