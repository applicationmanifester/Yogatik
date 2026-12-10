import { describe, expect, it } from 'vitest'
import {
  assertVideoSetupStepSucceeded,
  getVideoSetupProgressRatio,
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
