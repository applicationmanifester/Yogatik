import { describe, expect, it } from 'vitest'
import {
  assertVideoSetupStepSucceeded,
  getVideoSetupProgressRatio,
  isVideoModelInstalled,
  isTextToVideoModel,
  isVideoSetupComplete,
  estimateVideoStackSizeMB,
} from './videoSetupHelpers.js'

describe('video setup result handling', () => {
  it('accepts Electron and Python success response shapes', () => {
    expect(() => assertVideoSetupStepSucceeded({ ok: true }, 'failed')).not.toThrow()
    expect(() => assertVideoSetupStepSucceeded({ success: true }, 'failed')).not.toThrow()
  })

  it('surfaces errors from either backend response shape', () => {
    expect(() => assertVideoSetupStepSucceeded({ ok: false, error: 'runtime error' }, 'failed'))
      .toThrow('runtime error')
    expect(() => assertVideoSetupStepSucceeded({ success: false, error: 'download error' }, 'failed'))
      .toThrow('download error')
  })

  it('uses a readable fallback when a step has no success flag or error', () => {
    expect(() => assertVideoSetupStepSucceeded(undefined, 'Model download failed'))
      .toThrow('Model download failed')
    expect(() => assertVideoSetupStepSucceeded({}, 'Runtime install failed'))
      .toThrow('Runtime install failed')
  })
})

describe('video setup model detection and download estimates', () => {
  const animateDiff = {
    id: 'animatediff-sd15',
    repo: 'guoyww/animatediff-motion-adapter-v1-5-3',
    downloadSizeMB: 1700,
    baseRepo: 'Lykon/dreamshaper-8',
    baseDownloadSizeMB: 2750,
  }

  it('detects models by their repo or installed model filename', () => {
    expect(isVideoModelInstalled([{ name: 'guoyww--animatediff-motion-adapter-v1-5-3' }], animateDiff)).toBe(true)
    expect(isVideoModelInstalled(['animatediff-motion-adapter-v1-5-3'], animateDiff)).toBe(true)
    expect(isVideoModelInstalled(['some-other-model.safetensors'], animateDiff)).toBe(false)
  })

  it('recognizes all current temporal text-to-video model families', () => {
    for (const model of [
      'ByteDance/AnimateDiff-Lightning',
      'Wan-AI/Wan2.2-T2V-A14B-Diffusers',
      'Lightricks/LTX-Video',
      'lllyasviel/FramePackI2V_HY',
      'Skywork/SkyReels-V2-DF-1.3B-540P',
      'rain1011/pyramid-flow-sd3',
      'Skywork/Matrix-Game',
      'TencentARC/MotionCtrl',
    ]) expect(isTextToVideoModel(model)).toBe(true)
    expect(isTextToVideoModel('stabilityai/stable-video-diffusion-img2vid')).toBe(false)
    expect(isTextToVideoModel('some-image-checkpoint.safetensors')).toBe(false)
  })

  it('requires an AnimateDiff base checkpoint as well as its motion adapter', () => {
    expect(isVideoSetupComplete({
      videoModels: ['guoyww--animatediff-motion-adapter-v1-5-3'],
      diffusersModels: [],
    }, { ...animateDiff, baseRepo: 'Lykon/dreamshaper-8' })).toBe(false)
    expect(isVideoSetupComplete({
      videoModels: ['guoyww--animatediff-motion-adapter-v1-5-3'],
      diffusersModels: ['Lykon--dreamshaper-8'],
    }, { ...animateDiff, baseRepo: 'Lykon/dreamshaper-8' })).toBe(true)
  })

  it('includes runtime, selected model, and narrator in the download estimate', () => {
    expect(estimateVideoStackSizeMB(animateDiff)).toBe(6540)
    expect(estimateVideoStackSizeMB(null)).toBe(6540)
    expect(estimateVideoStackSizeMB({ downloadSizeMB: 9500 })).toBe(11590)
    expect(estimateVideoStackSizeMB({ downloadSizeMB: 1700, baseDownloadSizeMB: 2750 })).toBe(6540)
  })
})

describe('video setup download progress', () => {
  it('reads percent from the local diffusion progress payload', () => {
    expect(getVideoSetupProgressRatio({ percent: 25 })).toBe(0.25)
    expect(getVideoSetupProgressRatio({ progress: 60 })).toBe(0.6)
  })

  it('clamps progress and ignores missing or invalid values', () => {
    expect(getVideoSetupProgressRatio({ percent: -10 })).toBe(0)
    expect(getVideoSetupProgressRatio({ percent: 120 })).toBe(1)
    expect(getVideoSetupProgressRatio({})).toBeNull()
    expect(getVideoSetupProgressRatio({ percent: 'unknown' })).toBeNull()
  })
})
