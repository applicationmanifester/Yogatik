import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  paintFrame: vi.fn(),
  encodeVideo: vi.fn(),
  saveMedia: vi.fn(),
  getRetainedAnimationPart: vi.fn(),
  comfyStatus: vi.fn(),
  cancelComfy: vi.fn(),
  localDiffusionStatus: vi.fn(),
  acquireDiffusionBackend: vi.fn(async () => ({
    backend: { kind: null, ready: false, model: null, status: null },
    wasWarmed: true,
  })),
  localImageGenerate: vi.fn(),
  imageGenerate: vi.fn(),
  localTextVideoGenerate: vi.fn(),
  localVideoGenerate: vi.fn(),
}))

vi.mock('../video/draw', () => ({ paintFrame: mocks.paintFrame }))
vi.mock('../video/encode', () => ({ encodeVideo: mocks.encodeVideo }))
vi.mock('../video/audio', () => ({
  mixPcm: vi.fn(), applyEdgeFades: vi.fn(), normalizeSpeechPcm: vi.fn(),
  planNarration: vi.fn(), captionCues: vi.fn(), synthesizeBed: vi.fn(),
  synthesizeTransitionSfx: vi.fn(), duckPcm: vi.fn(), applyReverb: vi.fn(),
}))
vi.mock('../video/speech', () => ({
  VOICES: { af_heart: 'Warm female' }, DEFAULT_VOICE: 'af_heart',
  synthesizeScene: vi.fn(), cleanForSpeech: value => String(value || ''), SAMPLE_RATE: 24000,
}))
vi.mock('../db', () => ({ saveMedia: mocks.saveMedia, getMedia: vi.fn(), getRetainedAnimationPart: mocks.getRetainedAnimationPart }))
vi.mock('../video/physics', () => ({ World: class {}, Body: class {} }))
vi.mock('../video/sprites', () => ({ Sprite: class {}, WorldSpriteGroup: class {} }))
vi.mock('../video/lipSync', () => ({ buildLipSyncFromCues: vi.fn() }))
vi.mock('../comfy', () => ({ comfyStatus: mocks.comfyStatus, cancelComfy: mocks.cancelComfy, isDesktopWithComfy: vi.fn(() => false) }))
vi.mock('../localDiffusion', () => ({
  localDiffusionStatus: mocks.localDiffusionStatus,
  cancelLocalDiffusion: vi.fn(),
  isDesktopWithLocalDiffusion: vi.fn(() => false),
}))
vi.mock('./http', () => ({ proxyFetch: vi.fn() }))
vi.mock('./imageGen', () => ({
  fetchImage: vi.fn(),
  imageGenTool: { execute: mocks.imageGenerate },
}))
vi.mock('./localGen', () => ({
  localImageGenTool: { execute: mocks.localImageGenerate },
  localTextVideoGenTool: { execute: mocks.localTextVideoGenerate },
  localVideoGenTool: { execute: mocks.localVideoGenerate },
}))
vi.mock('../video/diffusionWarmPool', () => ({
  acquireDiffusionBackend: mocks.acquireDiffusionBackend,
}))

import { videoRenderTool } from './videoRender'

const observedMotionTrackIndexes = []

function makeFakeDocument() {
  return {
    createElement(tag) {
      if (tag === 'video') {
        let currentTime = 0
        return {
          duration: 3, videoWidth: 1280, videoHeight: 720,
          muted: false, playsInline: false, preload: '', src: '',
          onloadeddata: null, onseeked: null, onerror: null,
          load() { queueMicrotask(() => this.onloadeddata?.()) },
          pause() {}, removeAttribute() {},
          get currentTime() { return currentTime },
          set currentTime(value) { currentTime = value; queueMicrotask(() => this.onseeked?.()) },
        }
      }
      return {
        width: 0, height: 0,
        getContext: () => ({ drawImage: vi.fn(), fillRect: vi.fn(), fillText: vi.fn() }),
        toBlob(callback) { callback(new Blob(['reference-frame'], { type: 'image/png' })) },
      }
    },
  }
}

describe('long-form character reference continuity', () => {
  let objectUrlCounter

  beforeEach(() => {
    vi.clearAllMocks()
    observedMotionTrackIndexes.length = 0
    mocks.localDiffusionStatus.mockResolvedValue({ runtimeReady: false, running: false, videoModels: [] })
    mocks.acquireDiffusionBackend.mockResolvedValue({
      backend: {
        kind: 'comfy',
        ready: true,
        model: 'hunyuanvideo1.5_720p_i2v_fp16.safetensors',
        status: {
          running: true,
          videoModels: {
            hasHunyuan15ImageToVideo: true,
            hasClipVisionEncode: true,
            clipVisionModels: ['sigclip_vision_patch14_384.safetensors'],
            diffusionModels: ['hunyuanvideo1.5_720p_i2v_fp16.safetensors'],
          },
          checkpoints: [],
          svdCheckpoints: [],
        },
      },
      wasWarmed: true,
    })
    mocks.paintFrame.mockImplementation((_ctx, _spec, frameTime) => {
      if (Number.isInteger(frameTime?.scene?._motionActiveTrack)) {
        observedMotionTrackIndexes.push(frameTime.scene._motionActiveTrack)
      }
    })
    objectUrlCounter = 0
    vi.stubGlobal('document', makeFakeDocument())
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      blob: async () => new Blob(['motion-clip'], { type: 'video/mp4' }),
    })))
    vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => blob.type === 'image/png'
      ? `blob:continuity-${++objectUrlCounter}`
      : 'blob:rendered-part')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    mocks.comfyStatus.mockResolvedValue({
      running: true,
      videoModels: {
        hasHunyuan15ImageToVideo: true,
        hasClipVisionEncode: true,
        clipVisionModels: ['sigclip_vision_patch14_384.safetensors'],
        diffusionModels: ['hunyuanvideo1.5_720p_i2v_fp16.safetensors'],
      },
      checkpoints: [], svdCheckpoints: [],
    })
    mocks.localImageGenerate.mockResolvedValue({ success: true, display_url: 'blob:initial-character-reference' })
    mocks.localTextVideoGenerate.mockImplementation(async ({ retain, frames = 121, fps = 24 } = {}) => {
      const id = mocks.localTextVideoGenerate.mock.calls.length
      return {
        success: true, reference_conditioned: true, media_id: retain === false ? null : `shot-${id}`,
        video_url: `blob:generated-shot-${id}`, fps, frames, duration_sec: frames / fps,
      }
    })
    mocks.saveMedia.mockResolvedValue('rendered-part')
    mocks.getRetainedAnimationPart.mockResolvedValue(null)
    mocks.encodeVideo.mockImplementation(async ({ totalFrames, fps, drawFrame }) => {
      for (const frame of [...new Set([0, Math.min(totalFrames - 1, Math.ceil(3 * fps)), totalFrames - 1])]) {
        if (frame >= 0) await drawFrame(frame)
      }
      return {
        success: true,
        blob: new Blob(['rendered-part'], { type: 'video/mp4' }),
        mime: 'video/mp4', encoder: 'test', duration_sec: totalFrames / fps,
        bytes: 13, audio: null,
      }
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('carries the same cast reference into the next rendered part', async () => {
    class FakeImage {
      width = 640
      height = 640
      set src(_value) { queueMicrotask(() => this.onload?.()) }
    }
    vi.stubGlobal('Image', FakeImage)
    const scenes = Array.from({ length: 5 }, (_, index) => ({
      type: 'animation', duration: 30,
      motion_prompt: `Shot ${index + 1}: the hero continues the journey`,
      ...(index === 0 ? { camera: 'slow dolly in to a close-up', lighting: 'warm sunrise rim light', style: 'cartoon' } : {}),
      actors: index === 0 || index === 4
        ? [
            {
              character_id: 'hero',
              action: 'runs toward the gate and glances over one shoulder',
              pose: 'run',
              expression: 'worried',
              keyframes: [{ t: 0.8, action: 'slows to a stop', expression: 'surprised' }],
            },
            { character_id: 'companion' },
          ]
        : [{
            character_id: 'hero',
            action: 'runs toward the gate and glances over one shoulder',
            pose: 'run',
            expression: 'worried',
            keyframes: [{ t: 0.8, action: 'slows to a stop', expression: 'surprised' }],
          }],
    }))
    const result = await videoRenderTool.execute({
      motion_provider: 'comfy',
      characters: [
        { id: 'hero', visual_description: 'short curly hair, green jacket', reference_image_url: 'https://images.example/hero.png' },
        { id: 'companion', visual_description: 'red scarf, round glasses', reference_image_url: 'https://images.example/companion.png' },
      ],
      scenes,
      width: 256, height: 256, fps: 12, narrate: false,
    })

    expect(result.success).toBe(true)
    expect(result.part_count).toBe(2)
    expect(mocks.localTextVideoGenerate).toHaveBeenCalledTimes(30)
    expect(observedMotionTrackIndexes).toContain(0)
    expect(observedMotionTrackIndexes).toContain(1)
    expect(mocks.localTextVideoGenerate.mock.calls[0][0].reference_image_url).toBe('blob:continuity-1')
    const generatedShotPrompt = mocks.localTextVideoGenerate.mock.calls[0][0].prompt
    expect(generatedShotPrompt).toContain('action: runs toward the gate and glances over one shoulder')
    expect(generatedShotPrompt).toContain('emotion: worried')
    expect(generatedShotPrompt).toContain('Camera: slow dolly in to a close-up.')
    expect(generatedShotPrompt).toContain('Lighting: warm sunrise rim light.')
    expect(generatedShotPrompt).toContain('Visual style: cartoon.')
    const beatPrompt = mocks.localTextVideoGenerate.mock.calls[4][0].prompt
    expect(beatPrompt).toContain('47% through this clip: action: slows to a stop, emotion: surprised')
    expect(mocks.localTextVideoGenerate.mock.calls[5][0].prompt).toContain('action: slows to a stop, emotion: surprised')
    const referenceUsedByLastShotOfFirstPart = mocks.localTextVideoGenerate.mock.calls[23][0].reference_image_url
    const firstShotOfSecondPart = mocks.localTextVideoGenerate.mock.calls[24][0].reference_image_url
    expect(referenceUsedByLastShotOfFirstPart).toBe('blob:continuity-24')
    expect(firstShotOfSecondPart).toBe('blob:continuity-25')
  })

  it('reconstructs cast continuity when an earlier part is resumed from storage', async () => {
    mocks.getRetainedAnimationPart.mockImplementation(async (_fingerprint, partNumber) => partNumber === 1
      ? {
          id: 'saved-part-1',
          blob: new Blob(['saved-part'], { type: 'video/mp4' }),
          mime: 'video/mp4',
          meta: { kind: 'long-form-animation-part', mime: 'video/mp4', duration_sec: 120 },
        }
      : null)
    const scenes = Array.from({ length: 5 }, (_, index) => ({
      type: 'animation', duration: 30,
      motion_prompt: `Shot ${index + 1}: the hero continues the journey`,
      actors: index === 0
        ? [{ character_id: 'hero' }, { character_id: 'companion' }]
        : [{ character_id: 'hero' }],
    }))

    const result = await videoRenderTool.execute({
      motion_provider: 'comfy',
      characters: [
        { id: 'hero', visual_description: 'short curly hair, green jacket' },
        { id: 'companion', visual_description: 'red scarf, round glasses' },
      ],
      scenes,
      width: 256, height: 256, fps: 12, narrate: false,
    })

    expect(result.success).toBe(true)
    expect(result.resumed_parts).toBe(1)
    expect(mocks.localTextVideoGenerate).toHaveBeenCalledTimes(6)
    expect(mocks.localTextVideoGenerate.mock.calls[0][0].reference_image_url).toBe('blob:continuity-1')
    expect(mocks.localImageGenerate).not.toHaveBeenCalled()
  })

  it('refreshes a recurring lead from each resumed segment when the ensemble changes', async () => {
    mocks.getRetainedAnimationPart.mockImplementation(async (_fingerprint, partNumber) => partNumber <= 2
      ? {
          id: `saved-part-${partNumber}`,
          blob: new Blob([`saved-part-${partNumber}`], { type: 'video/mp4' }),
          mime: 'video/mp4',
          meta: { kind: 'long-form-animation-part', mime: 'video/mp4', duration_sec: 120 },
        }
      : null)
    const scenes = Array.from({ length: 9 }, (_, index) => ({
      type: 'animation', duration: 30,
      motion_prompt: `Shot ${index + 1}: the hero continues the journey`,
      actors: index === 7
        ? [{ character_id: 'hero' }, { character_id: 'companion' }]
        : [{ character_id: 'hero' }],
    }))

    const result = await videoRenderTool.execute({
      motion_provider: 'comfy',
      characters: [
        { id: 'hero', visual_description: 'short curly hair, green jacket' },
        { id: 'companion', visual_description: 'red scarf, round glasses' },
      ],
      scenes,
      width: 256, height: 256, fps: 12, narrate: false,
    })

    expect(result.success).toBe(true)
    expect(result.resumed_parts).toBe(2)
    expect(mocks.localTextVideoGenerate).toHaveBeenCalledTimes(6)
    expect(mocks.localTextVideoGenerate.mock.calls[0][0].reference_image_url).toBe('blob:continuity-2')
  })

  it('uses a generated location plate under Canvas actors when temporal models are absent', async () => {
    class FakeImage {
      width = 1280
      height = 720
      set src(_value) { queueMicrotask(() => this.onload?.()) }
    }
    vi.stubGlobal('Image', FakeImage)
    mocks.acquireDiffusionBackend.mockResolvedValue({
      backend: {
        kind: 'comfy',
        ready: true,
        model: 'illustration-model.safetensors',
        status: {
          running: true,
          videoModels: {},
          checkpoints: ['illustration-model.safetensors'],
          svdCheckpoints: [],
        },
      },
      wasWarmed: true,
    })
    mocks.comfyStatus.mockResolvedValue({
      running: true,
      videoModels: {},
      checkpoints: ['illustration-model.safetensors'],
      svdCheckpoints: [],
    })
    mocks.localTextVideoGenerate.mockResolvedValue({ success: false, error: 'No compatible video model.' })
    mocks.localImageGenerate.mockResolvedValue({ success: true, display_url: 'blob:generated-environment' })

    const result = await videoRenderTool.execute({
      motion_provider: 'comfy',
      plate_mode: 'background_only',
      scenes: [{
        type: 'animation', duration: 3, environment: 'city',
        motion_prompt: 'A traveler enters a rain-soaked market at dusk',
        actors: [{ id: 'traveler', shape: 'character', x: 0.5, y: 0.76, pose: 'walk' }],
      }],
      width: 256, height: 256, fps: 12, narrate: false,
    })

    expect(result.success).toBe(true)
    expect(result.warnings[0]).toMatch(/generated detailed environment plate with animated Canvas characters/i)
    expect(result.visual_quality_note).toMatch(/generated environment plates with illustrated(?:, animated)? Canvas characters/i)
    const platePrompt = mocks.localImageGenerate.mock.calls[0][0].prompt
    expect(platePrompt).toContain('background plate only')
    expect(platePrompt).toContain('do not depict its characters or actions')
    expect(mocks.localVideoGenerate).not.toHaveBeenCalled()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:generated-environment')
  })

  it('renders a full cinematic Yogatik scene still without checking for ComfyUI', async () => {
    class FakeImage {
      width = 1280
      height = 720
      set src(_value) { queueMicrotask(() => this.onload?.()) }
    }
    vi.stubGlobal('Image', FakeImage)
    mocks.acquireDiffusionBackend.mockResolvedValue({
      backend: {
        kind: 'builtin',
        ready: true,
        model: 'animate-diff-v1.5',
        status: {
          runtimeReady: true,
          running: true,
          videoModels: [],
          videoModelDetails: [],
          checkpoints: [],
          diffusersModels: [],
        },
      },
      wasWarmed: true,
    })
    mocks.localDiffusionStatus.mockResolvedValue({ runtimeReady: true, running: true, videoModels: [] })
    mocks.localImageGenerate.mockResolvedValue({ success: true, display_url: 'https://images.example/scene.png' })
    mocks.localTextVideoGenerate.mockResolvedValue({ success: false, error: 'No compatible video model.' })

    const result = await videoRenderTool.execute({
      motion_provider: 'builtin',
      scenes: [{
        type: 'animation', duration: 3, environment: 'rainy neon street',
        motion_prompt: 'A courier crosses the street under an umbrella',
        actors: [{ id: 'courier', shape: 'character', x: 0.5, y: 0.76, pose: 'walk' }],
      }],
      width: 256, height: 256, fps: 12, narrate: false,
    })

    expect(result.success).toBe(true)
    expect(mocks.localImageGenerate).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'builtin',
      prompt: expect.stringContaining('complete, polished cinematic scene still'),
    }))
    expect(mocks.imageGenerate).not.toHaveBeenCalled()
    expect(mocks.localTextVideoGenerate).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'builtin' }),
      expect.objectContaining({
        builtinStatus: expect.objectContaining({ running: true }),
        comfyStatus: null,
      }),
    )
    expect(mocks.comfyStatus).not.toHaveBeenCalled()
    expect(result.warnings[0]).toMatch(/using a full-scene cinematic image with smooth camera movement/i)
    expect(result.visual_quality_note).toMatch(/generated still keyframes with camera movement/i)
  })

  it('keeps rendered parts playable in the current session if durable storage is full', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    mocks.saveMedia.mockRejectedValue(new DOMException('Quota exceeded', 'QuotaExceededError'))
    const scenes = Array.from({ length: 5 }, (_, index) => ({
      type: 'animation', duration: 30,
      motion_prompt: `Shot ${index + 1}: the story continues`,
    }))

    const result = await videoRenderTool.execute({
      motion_provider: 'comfy',
      scenes,
      width: 256, height: 256, fps: 12, narrate: false,
    })

    expect(result.success).toBe(true)
    expect(result.partial).toBe(true)
    expect(result.part_count).toBe(1)
    expect(result.total_parts).toBe(2)
    expect(result.parts[0].video_url).toBe('blob:rendered-part')
    expect(result.error).toMatch(/could not retain part 1/i)
    expect(mocks.encodeVideo).toHaveBeenCalledTimes(1)
  })
})
