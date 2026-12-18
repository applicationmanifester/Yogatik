import { describe, it, expect } from 'vitest'
import { ease, resolveEase, shakeOffset, normalizeSpec, TRANSITION_TYPES } from './timeline'
import { revealText } from './draw'
import { applyReverb, synthesizeTransitionSfx, synthesizeBed } from './audio'

const finite = (a) => Array.from(a).every(Number.isFinite)

describe('easing library', () => {
  it('pins the endpoints of the new curves', () => {
    for (const name of ['linear', 'in', 'out', 'inOut', 'expo', 'back', 'elastic', 'bounce']) {
      expect(ease[name](0)).toBeCloseTo(0, 5)
      expect(ease[name](1)).toBeCloseTo(1, 5)
    }
  })

  it('overshoots on back/elastic but not on linear', () => {
    expect(ease.back(0.7)).toBeGreaterThan(1)
    expect(ease.elastic(0.2)).toBeGreaterThan(1)
    expect(ease.linear(0.7)).toBeLessThan(1)
  })

  it('resolveEase maps names, passes functions through, defaults to inOut', () => {
    expect(resolveEase('bounce')).toBe(ease.bounce)
    const fn = (t) => t
    expect(resolveEase(fn)).toBe(fn)
    expect(resolveEase('nope')).toBe(ease.inOut)
    expect(resolveEase(undefined)).toBe(ease.inOut)
  })
})

describe('shakeOffset', () => {
  it('is still before the trigger and decays after it', () => {
    expect(shakeOffset(0.1, { at: 0.2 })).toEqual({ dx: 0, dy: 0 })
    const early = shakeOffset(0.21, { amp: 0.05, decay: 7 })
    const late = shakeOffset(0.6, { amp: 0.05, decay: 7 })
    expect(Math.abs(early.dx)).toBeGreaterThan(Math.abs(late.dx))
  })

  it('never exceeds the requested amplitude', () => {
    for (let t = 0; t <= 1; t += 0.01) {
      const { dx, dy } = shakeOffset(t, { amp: 0.02 })
      expect(Math.abs(dx)).toBeLessThanOrEqual(0.02 + 1e-9)
      expect(Math.abs(dy)).toBeLessThanOrEqual(0.02 + 1e-9)
    }
  })
})

describe('revealText', () => {
  it('prints characters for typewriter and the whole string otherwise', () => {
    expect(revealText('Hello world', 0.5, 'typewriter', 1)).toBe('Hello world'.slice(0, 5))
    expect(revealText('Hello world', 1, 'typewriter', 1)).toBe('Hello world')
    expect(revealText('Hello world', 0.2, 'fade')).toBe('Hello world')
    expect(revealText('Hello world', 0.2, 'word')).toBe('Hello world')
  })
})

describe('audio richness', () => {
  it('keeps bed length exact and finite for every style', () => {
    for (const style of ['ambient', 'march', 'upbeat']) {
      const bed = synthesizeBed(2, 1000, { style })
      expect(bed.length).toBe(2000)
      expect(finite(bed)).toBe(true)
      expect(Array.from(bed).some((v) => Math.abs(v) > 0.01)).toBe(true)
    }
  })

  it('produces the four transition sfx variants with faded edges', () => {
    for (const type of ['chime', 'whoosh', 'riser', 'impact']) {
      const s = synthesizeTransitionSfx(1000, { type })
      expect(s.length).toBeGreaterThan(0)
      expect(s[0]).toBeCloseTo(0, 6)
      expect(s[s.length - 1]).toBeCloseTo(0, 6)
      expect(finite(s)).toBe(true)
      expect(Array.from(s).some((v) => Math.abs(v) > 0.01)).toBe(true)
    }
  })

  it('reverb preserves length and alters the signal without clipping', () => {
    const dry = synthesizeBed(1, 1000, { style: 'ambient' })
    const wet = applyReverb(dry, 1000, { mix: 0.3 })
    expect(wet.length).toBe(dry.length)
    expect(finite(wet)).toBe(true)
    expect(Array.from(wet).some((v) => Math.abs(v) > 1)).toBe(false)
    expect(wet[500]).not.toBeCloseTo(dry[500], 6)
  })
})

describe('normalizeSpec cinematic fields', () => {
  it('defaults vignette on, grain off, and accepts the new transitions', () => {
    expect(TRANSITION_TYPES).toContain('circle-wipe')
    expect(TRANSITION_TYPES).toContain('glitch')
    const s = normalizeSpec({
      transition: 'circle-wipe',
      grain: true,
      grade: { tint: '#ff6b35', alpha: 0.1 },
      scenes: [{ type: 'title', text: 'Hi', reveal: 'typewriter', shake: { amp: 0.01 } }],
    })
    expect(s.vignette).toBe(true)
    expect(s.grain).toBe(true)
    expect(s.grade).toEqual({ tint: '#ff6b35', alpha: 0.1 })
    expect(s.transition).toBe('circle-wipe')
    expect(s.scenes[0].reveal).toBe('typewriter')
    expect(s.scenes[0].shake).toEqual({ amp: 0.01 })
  })
})
