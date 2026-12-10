import { describe, it, expect, afterEach, vi } from 'vitest'
import { pickCodec, bitrateFor, bitrateForProfile } from './encode'
import { encodeVideo } from './encode'

/**
 * The WebCodecs encode path is otherwise untested: jsdom has no `VideoEncoder`,
 * so `webCodecsAvailable()` is always false and `encodeWithWebCodecs` never runs
 * in the suite. That is exactly how a `ReferenceError` in `pickCodec` (it
 * spread `AV1_CANDIDATES`/`VP9_CANDIDATES`, which were defined nowhere) shipped
 * silently — the error was swallowed by encodeVideo's try/catch and every render
 * fell back to the slow realtime MediaRecorder path. These tests stub
 * `VideoEncoder` so the codec-selection logic is actually exercised.
 */

const CONFIG = { width: 1280, height: 720, framerate: 30, bitrate: 2_000_000 }

describe('pickCodec', () => {
  const original = globalThis.VideoEncoder
  afterEach(() => {
    if (original === undefined) delete globalThis.VideoEncoder
    else globalThis.VideoEncoder = original
  })

  /** Stub VideoEncoder.isConfigSupported; returns the ordered list of codecs asked about. */
  function stub(supported) {
    const asked = []
    globalThis.VideoEncoder = {
      isConfigSupported: vi.fn(async ({ codec }) => {
        asked.push(codec)
        return { supported: supported.has(codec) }
      }),
    }
    return asked
  }

  it('prefers AV1 and returns the first supported codec', async () => {
    const asked = stub(new Set(['av01.0.08M.08']))
    await expect(pickCodec(CONFIG)).resolves.toBe('av01.0.08M.08')
    expect(asked[0]).toBe('av01.0.08M.08') // AV1 is tried first
  })

  it('falls through every AV1 and VP9 candidate to H.264', async () => {
    const asked = stub(new Set(['avc1.640028']))
    await expect(pickCodec(CONFIG)).resolves.toBe('avc1.640028')
    // 3 AV1 + 4 VP9 candidates are tried before the first H.264 winner.
    expect(asked).toHaveLength(8)
    expect(asked.slice(0, 3).every((c) => c.startsWith('av01'))).toBe(true)
    expect(asked.slice(3, 7).every((c) => c.startsWith('vp09'))).toBe(true)
    expect(asked[7]).toBe('avc1.640028')
  })

  it('returns null when no configuration is supported', async () => {
    stub(new Set())
    await expect(pickCodec(CONFIG)).resolves.toBeNull()
  })

  it('never throws a ReferenceError from the candidate lists (regression)', async () => {
    // If AV1_CANDIDATES / VP9_CANDIDATES were undefined, the spread inside
    // pickCodec would reject this promise with a ReferenceError instead of
    // resolving to a codec.
    stub(new Set(['avc1.42001F']))
    await expect(pickCodec({ width: 640, height: 480, framerate: 24, bitrate: 1_000_000 }))
      .resolves.toBe('avc1.42001F')
  })
})

describe('async frame painting', () => {
  const originalRecorder = globalThis.MediaRecorder
  afterEach(() => {
    if (originalRecorder === undefined) delete globalThis.MediaRecorder
    else globalThis.MediaRecorder = originalRecorder
  })

  it('waits for a decoded frame before asking MediaRecorder to capture it', async () => {
    let painted = false
    let capturedAfterPaint = false
    const track = {
      requestFrame: () => { capturedAfterPaint = painted },
      stop: () => {},
    }
    const stream = { getVideoTracks: () => [track], getTracks: () => [track] }
    class FakeMediaRecorder {
      static isTypeSupported = () => true
      state = 'inactive'
      start() { this.state = 'recording' }
      stop() {
        this.state = 'inactive'
        this.ondataavailable?.({ data: new Blob(['frame']) })
        this.onstop?.()
      }
    }
    globalThis.MediaRecorder = FakeMediaRecorder
    const canvas = { width: 2, height: 2, captureStream: () => stream }

    await encodeVideo({
      canvas,
      totalFrames: 1,
      fps: 30,
      drawFrame: async () => {
        await Promise.resolve()
        painted = true
      },
    })

    expect(capturedAfterPaint).toBe(true)
  })
})

describe('quality bitrate scaling', () => {
  const dims = { width: 1280, height: 720, fps: 30 }

  it('scales bitrate from draft up through max (draft encodes less data, faster)', () => {
    const draft = bitrateFor(dims.width, dims.height, dims.fps, null, 'draft')
    const standard = bitrateFor(dims.width, dims.height, dims.fps, null, 'standard')
    const high = bitrateFor(dims.width, dims.height, dims.fps, null, 'high')
    const max = bitrateFor(dims.width, dims.height, dims.fps, null, 'max')
    expect(draft).toBeLessThan(standard)
    expect(standard).toBeLessThan(high)
    expect(high).toBeLessThan(max)
    // draft is roughly half of standard (0.07 vs 0.13 bpp)
    expect(draft / standard).toBeCloseTo(0.07 / 0.13, 1)
  })

  it('lets an explicit streaming profile override the quality curve', () => {
    const draftWithProfile = bitrateForProfile(dims.width, dims.height, dims.fps, 'youtube_1080p', null, 'draft')
    const standardWithProfile = bitrateForProfile(dims.width, dims.height, dims.fps, 'youtube_1080p', null, 'standard')
    expect(draftWithProfile).toBe(standardWithProfile)
    expect(draftWithProfile).toBe(8000 * 1000)
  })

  it('falls back to standard when quality is unknown', () => {
    const unknown = bitrateFor(dims.width, dims.height, dims.fps, null, 'not-a-preset')
    const standard = bitrateFor(dims.width, dims.height, dims.fps, null, 'standard')
    expect(unknown).toBe(standard)
  })
})
