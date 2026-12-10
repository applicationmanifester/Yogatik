import { bitrateForQuality, qualityPreset } from './edit'
import { getStreamingProfile } from './renderPresets'

// ┄────────────────────────────────────────────────────────────────
// Bitrate helpers that honour streaming / proxy profiles
// ┄────────────────────────────────────────────────────────────────

/** Resolve an output bitrate (bps) from a streaming profile key, falling back
 *  to the quality-preset bpp curve (or legacy curve) when no profile is given.
 *
 *  A lower quality preset (draft) uses fewer bits-per-pixel, so the encoder
 *  churns through less data and finishes faster — at the cost of file size.
 *  profileKey still wins when explicitly set (e.g. a YouTube upload profile). */
export function bitrateForProfile(width, height, fps, profileKey, scene = null, quality = null) {
  if (profileKey) {
    const profile = getStreamingProfile(profileKey)
    if (profile) return Math.round(profile.videoBitrateKbps * 1000)
  }
  return bitrateFor(width, height, fps, scene, quality)
}

/** Build the WebCodecs base config, optionally overriding codec via encoder hint.
 *  When a hardware-oriented hint is passed (e.g. NVENC/QuickSync), we still
 *  negotiate via WebCodecs but prefer H.264 (widest hardware support). */
export function buildEncoderBase({ width, height, fps, profileKey, encoderHint, scene, quality }) {
  const bitrate = bitrateForProfile(width, height, fps, profileKey, scene, quality)

  // Hardware encoders (NVENC/QSV/AMF) generally need H.264/HEVC; prefer H.264.
  const preferredCodecs =
    encoderHint && encoderHint !== 'software'
      ? [...H264_CANDIDATES, ...VP9_CANDIDATES, ...AV1_CANDIDATES]
      : [...AV1_CANDIDATES, ...VP9_CANDIDATES, ...H264_CANDIDATES]

  return { width, height, framerate: fps, bitrate, preferredCodecs }
}
/**
 * Frame encoder.
 *
 * Primary path: WebCodecs `VideoEncoder` + mp4-muxer. This encodes *offline* —
 * frame timestamps are computed, not sampled from the wall clock — so a 60s
 * video renders in a few seconds and never drops a frame.
 *
 * Fallback: MediaRecorder on a captured canvas stream. It records in real time
 * (a 60s video takes 60s) and produces WebM, so it is only used where WebCodecs
 * is missing.
 *
 * The muxer is a real dependency (was esm.run-only, which broke rendering offline). It keeps a
 * dependency out of the bundle for the users who never render a video.
 */

const MUXER_CDN = 'https://esm.run/mp4-muxer@5.2.2'

/**
 * Load the MP4 muxer.
 *
 * It used to come ONLY from esm.run at render time, which made video rendering
 * silently depend on a live CDN fetch — offline, or from the packaged app's
 * file:// origin, the import failed, the WebCodecs path threw, and rendering
 * fell back to realtime MediaRecorder or failed outright. mp4-muxer is now a
 * real dependency (MIT, ~50KB) and is lazily imported so it still code-splits
 * out of the main bundle. The CDN stays as a fallback for the rare case where
 * the local copy is unavailable.
 */
async function loadMuxer() {
  try {
    return await import('mp4-muxer')
  } catch (localErr) {
    try {
      return await import(/* @vite-ignore */ MUXER_CDN)
    } catch {
      throw new Error(
        'Could not load the MP4 muxer. The bundled copy failed (' +
        (localErr?.message || 'unknown') + ') and the CDN fallback is unreachable — ' +
        'check your connection, or the video will fall back to a lower-quality path.')
    }
  }
}

// Ordered by quality/compression; the first one the hardware admits to
// supporting wins. AV1 is ~30% smaller than H.264 at the same quality, VP9 is
// the middle ground, H.264 has the widest hardware support.
//
// These three lists MUST all be defined: `pickCodec` spreads all of them, and a
// missing one throws a ReferenceError that the WebCodecs try/catch swallows —
// silently dropping every render to the slow realtime MediaRecorder path.
const AV1_CANDIDATES = [
  'av01.0.08M.08',  // level 5.0, 8-bit — covers up to 4K
  'av01.0.06M.08',  // level 4.0, 8-bit — 1080p
  'av01.0.05M.08',  // level 3.1, 8-bit — 720p
]
const VP9_CANDIDATES = [
  'vp09.00.50.08',  // level 5.0, 8-bit — up to 4K
  'vp09.00.41.08',  // level 4.1, 8-bit — 1080p60
  'vp09.00.31.08',  // level 3.1, 8-bit — 1080p30
  'vp09.00.10.08',  // level 1.0, 8-bit — base fallback
]
const H264_CANDIDATES = ['avc1.640028', 'avc1.4D0028', 'avc1.42E01F', 'avc1.42001F']

// AAC first: Opus-in-MP4 is legal but several players still refuse it.
const AUDIO_CANDIDATES = [
  { codec: 'mp4a.40.2', muxer: 'aac', bitrate: 96000 },
  { codec: 'opus', muxer: 'opus', bitrate: 64000 },
]

/**
 * Yield to the event loop WITHOUT setTimeout.
 *
 * Background tabs clamp timers to ~1/second. The encoder loop yields once per
 * frame while the queue drains, so a 150-frame render that would take five
 * seconds in the foreground took over four minutes if the user switched tabs
 * while it worked. MessageChannel is a macrotask that Chrome does not throttle.
 */
const yieldToLoop = () => new Promise((resolve) => {
  const ch = new MessageChannel()
  ch.port1.onmessage = () => { ch.port1.close(); resolve() }
  ch.port2.postMessage(0)
})

export function webCodecsAvailable() {
  return typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined'
}

/** Bits-per-pixel tuned so slide text and Ken-Burns images stay crisp. Raised
 *  from 0.09 → 0.13 (and cap 12M → 16M): the old rate softened fine text. */
export { bitrateForQuality }

/** Detect if content is static (slides, text, charts) to use lower bitrate. */
export function isStaticContent(scene) {
  const staticTypes = ['title', 'outro', 'text', 'quote', 'metric', 'bars', 'steps']
  if (!staticTypes.includes(scene?.type)) return false
  if (scene?.reveal === 'typewriter' || scene?.reveal === 'word-flight') return false
  if (scene?.shot_effect && ['spotlight-sweep', 'card-stack', 'flying-words', 'exploded-view'].includes(scene.shot_effect)) return false
  if (scene?.motion && scene.motion !== 'none') return false
  if (scene?.particles) return false
  if (scene?.shake) return false
  if (scene?._motionFrame) return false
  if (scene?.actors?.some(a => a.keyframes?.length || a.physics || a.orbit || a.bob || a.spin || a.pulse || a.trail || a.lipsync)) return false
  return true
}

/** Adaptive bitrate: lower for static content, higher for cinematic.
 *  `quality` (draft|standard|high|max) scales the bits-per-pixel curve so a
 *  draft render encodes less data and finishes faster. */
export function bitrateFor(width, height, fps, scene = null, quality = null) {
  const isStatic = isStaticContent(scene)
  const q = qualityPreset(quality)
  const bpp = isStatic ? 0.05 : q.bpp  // 5% static vs preset curve (draft 0.07 … max 0.32)
  const cap = q.maxBitrate
  const floor = isStatic ? 1e6 : 2e6
  return Math.round(Math.min(cap, Math.max(floor, width * height * fps * bpp)))
}

async function pickAudioCodec(sampleRate) {
  if (typeof AudioEncoder === 'undefined') return null
  for (const cand of AUDIO_CANDIDATES) {
    try {
      const { supported } = await AudioEncoder.isConfigSupported({
        codec: cand.codec, sampleRate, numberOfChannels: 1, bitrate: cand.bitrate,
      })
      if (supported) return cand
    } catch { /* try the next one */ }
  }
  return null
}

/**
 * Encode mono PCM to chunks, held in memory (~2MB for the 180s cap).
 *
 * Buffering rather than muxing directly is deliberate: the muxer must be told
 * up front whether the file has an audio track, and a declared-but-empty track
 * produces a broken MP4. If narration cannot be encoded, the caller retries
 * with MediaRecorder or receives an explicit error instead of a silent MP4.
 */
async function encodeAudioChunks({ pcm, sampleRate, codec }) {
  const CHUNK = 1024
  const out = []
  let error = null
  const encoder = new AudioEncoder({
    output: (chunk, meta) => out.push({ chunk, meta }),
    error: (e) => { error = e },
  })
  encoder.configure({
    codec: codec.codec, sampleRate, numberOfChannels: 1, bitrate: codec.bitrate,
  })

  try {
    for (let i = 0; i < pcm.length; i += CHUNK) {
      if (error) throw error
      const slice = pcm.subarray(i, Math.min(i + CHUNK, pcm.length))
      const data = new AudioData({
        format: 'f32-planar',
        sampleRate,
        numberOfFrames: slice.length,
        numberOfChannels: 1,
        timestamp: Math.round((i / sampleRate) * 1e6),
        data: slice.slice(),           // AudioData needs its own buffer
      })
      encoder.encode(data)
      data.close()
      while (encoder.encodeQueueSize > 16) await yieldToLoop()
    }
    await encoder.flush()
    if (error) throw error
    return out
  } finally {
    try { encoder.state !== 'closed' && encoder.close() } catch { /* already closed */ }
  }
}

function muxerCodecName(codec) {
  if (/^av01/i.test(codec)) return 'av1'
  if (/^vp09/i.test(codec)) return 'vp9'
  if (/^avc/i.test(codec)) return 'avc'
  return 'avc'
}

export async function pickCodec(config, preferredCodecs) {
  const order = preferredCodecs?.length
    ? preferredCodecs
    : [...AV1_CANDIDATES, ...VP9_CANDIDATES, ...H264_CANDIDATES]
  for (const codec of order) {
    try {
      const { supported } = await VideoEncoder.isConfigSupported({ ...config, codec })
      if (supported) return codec
    } catch { /* try the next one */ }
  }
  return null
}

/**
 * @param {object} o
 * @param {HTMLCanvasElement} o.canvas   already sized to the output
 * @param {(frame:number)=>void} o.drawFrame  paints frame N onto the canvas
 * @param {number} o.totalFrames
 * @param {number} o.fps
 * @param {(p:{frame:number,total:number})=>void} [o.onProgress]
 * @param {AbortSignal} [o.signal]
 * @param {object} [o.scene]  current scene for adaptive bitrate
 * @returns {Promise<{blob:Blob, mime:string, encoder:'webcodecs'|'mediarecorder'}>}
 */
export async function encodeVideo({ canvas, drawFrame, totalFrames, fps, audio, onProgress, signal, quality, profileKey, encoderHint, scene }) {
  if (webCodecsAvailable()) {
    try {
      return await encodeWithWebCodecs({ canvas, drawFrame, totalFrames, fps, audio, onProgress, signal, quality, profileKey, encoderHint, scene })
    } catch (err) {
      if (signal?.aborted) throw err
      // Hardware encoder refusals are common and recoverable — fall through.
      console.warn('WebCodecs encode failed, falling back to MediaRecorder:', err)
    }
  }
  return encodeWithMediaRecorder({ canvas, drawFrame, totalFrames, fps, audio, onProgress, signal, scene, quality })
}

async function encodeWithWebCodecs({ canvas, drawFrame, totalFrames, fps, audio, onProgress, signal, quality, profileKey, encoderHint, scene }) {
  const { Muxer, ArrayBufferTarget } = await loadMuxer()
  const width = canvas.width
  const height = canvas.height

  // Streaming / proxy profile (or legacy bpp curve) sets bitrate & codec preference.
  const base = buildEncoderBase({ width, height, fps, profileKey, encoderHint, scene, quality })
  const codec = await pickCodec(base, base.preferredCodecs)
  if (!codec) throw new Error('No supported video encoder configuration (tried AV1, VP9, H.264)')

  // Encode narration before creating the muxer so a failed track cannot leave
  // an empty audio entry in the MP4. Fail this path when no usable audio codec
  // is available so encodeVideo can try MediaRecorder instead of silently
  // dropping character dialogue.
  let audioCodec = audio?.pcm?.length ? await pickAudioCodec(audio.sampleRate) : null
  let audioChunks = null
  if (audio?.pcm?.length && !audioCodec) {
    throw new Error('This device cannot encode the narration audio with WebCodecs; trying the MediaRecorder audio path.')
  }
  if (audioCodec) {
    try {
      audioChunks = await encodeAudioChunks({ pcm: audio.pcm, sampleRate: audio.sampleRate, codec: audioCodec })
    } catch (e) {
      throw new Error(`WebCodecs could not encode narration audio: ${e?.message || e}`)
    }
  }

  const target = new ArrayBufferTarget()
  const muxer = new Muxer({
    target,
    video: { codec: muxerCodecName(codec), width, height, frameRate: fps },
    ...(audioCodec
      ? { audio: { codec: audioCodec.muxer, numberOfChannels: 1, sampleRate: audio.sampleRate } }
      : {}),
    fastStart: 'in-memory',   // the file must be seekable from a blob: URL
  })
  const videoChunks = []
  let encodeError = null
  const encoder = new VideoEncoder({
    output: (chunk, meta) => videoChunks.push({ chunk, meta }),
    error: (e) => { encodeError = e },
  })
  encoder.configure({ ...base, codec, latencyMode: 'quality' })

  const frameDur = 1e6 / fps          // microseconds
  const gop = Math.max(1, Math.round(fps * 2))

  try {
    for (let i = 0; i < totalFrames; i++) {
      if (signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' })
      if (encodeError) throw encodeError

      await drawFrame(i)
      const frame = new VideoFrame(canvas, { timestamp: Math.round(i * frameDur), duration: Math.round(frameDur) })
      encoder.encode(frame, { keyFrame: i % gop === 0 })
      frame.close()

      // Backpressure: queueing 1800 frames at once exhausts GPU memory.
      while (encoder.encodeQueueSize > 8) await yieldToLoop()
      if (i % fps === 0) onProgress?.({ frame: i, total: totalFrames })
    }

    await encoder.flush()
    if (encodeError) throw encodeError
    // B-frame codecs may report encoded chunks out of timestamp order. The
    // MP4 muxer requires both tracks to arrive in media-time order.
    const packets = [
      ...(audioChunks || []).map((item) => ({ ...item, kind: 'audio' })),
      ...videoChunks.map((item) => ({ ...item, kind: 'video' })),
    ].sort((a, b) => a.chunk.timestamp - b.chunk.timestamp || (a.kind === 'audio' ? -1 : 1))
    for (const { chunk, meta, kind } of packets) {
      if (kind === 'audio') muxer.addAudioChunk(chunk, meta)
      else muxer.addVideoChunk(chunk, meta)
    }
    muxer.finalize()
    onProgress?.({ frame: totalFrames, total: totalFrames })
    return {
      blob: new Blob([target.buffer], { type: 'video/mp4' }),
      mime: 'video/mp4',
      encoder: 'webcodecs',
      audio: audioCodec ? audioCodec.muxer : null,
    }
  } finally {
    try { encoder.state !== 'closed' && encoder.close() } catch { /* already closed */ }
  }
}

function pickRecorderMime() {
  const types = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
  return types.find(t => MediaRecorder.isTypeSupported?.(t)) || 'video/webm'
}

/**
 * Play the narration into the recorder's stream. Real time is unavoidable here
 * anyway, so the PCM is scheduled on an AudioContext and captured live.
 */
function attachNarration(stream, audio) {
  if (!audio?.pcm?.length) return null
  const AC = window.AudioContext || window.webkitAudioContext
  if (!AC) return null
  const ctx = new AC()
  const buffer = ctx.createBuffer(1, audio.pcm.length, audio.sampleRate)
  buffer.copyToChannel(audio.pcm, 0)
  const src = ctx.createBufferSource()
  src.buffer = buffer
  const dest = ctx.createMediaStreamDestination()
  src.connect(dest)
  for (const t of dest.stream.getAudioTracks()) stream.addTrack(t)
  return { ctx, start: () => src.start() }
}

async function encodeWithMediaRecorder({ canvas, drawFrame, totalFrames, fps, audio, onProgress, signal, scene, quality }) {
  if (typeof MediaRecorder === 'undefined' || !canvas.captureStream) {
    throw new Error('This browser cannot record video (no WebCodecs and no MediaRecorder).')
  }
  const stream = canvas.captureStream(0)
  const track = stream.getVideoTracks()[0]
  const narration = attachNarration(stream, audio)
  if (audio?.pcm?.length && !narration) {
    for (const streamTrack of stream.getTracks()) streamTrack.stop()
    throw new Error('Narration is ready, but this browser could not attach it to the video recording. Enable audio capture and try again.')
  }
  const mime = pickRecorderMime()
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: bitrateFor(canvas.width, canvas.height, fps, scene, quality) })

  const chunks = []
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data) }
  const finished = new Promise((resolve, reject) => {
    rec.onstop = resolve
    rec.onerror = (event) => reject(event.error || new Error('MediaRecorder failed while encoding.'))
  })
  rec.start()
  narration?.start()

  try {
    // Real time is mandatory here: MediaRecorder timestamps come from the
    // clock, so rendering faster than fps would compress the whole video.
    const interval = 1000 / fps
    const started = performance.now()
    for (let i = 0; i < totalFrames; i++) {
      if (signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' })
      await drawFrame(i)
      track.requestFrame?.()
      const due = started + (i + 1) * interval
      const wait = due - performance.now()
      if (wait > 0) await new Promise(r => setTimeout(r, wait))
      if (i % fps === 0) onProgress?.({ frame: i, total: totalFrames })
    }
  } finally {
    try { rec.state !== 'inactive' && rec.stop() } catch { /* nothing recorded */ }
    track.stop()
    for (const track of stream.getTracks()) track.stop()
    narration?.ctx.close().catch(() => {})
  }

  await finished
  if (!chunks.length) throw new Error('MediaRecorder produced an empty video.')
  onProgress?.({ frame: totalFrames, total: totalFrames })
  return {
    blob: new Blob(chunks, { type: mime }), mime, encoder: 'mediarecorder',
    audio: narration ? 'opus' : null,
  }
}
