import { describe, it, expect } from 'vitest'
import { normalizePcmLufs, runParallelTasks, shapeCharacterVoicePcm } from './videoAssets'

describe('videoAssets audio helpers', () => {
  it('normalizes PCM loudness without clipping', () => {
    const pcm = new Float32Array([0.05, -0.05, 0.02, -0.02])
    const norm = normalizePcmLufs(pcm, 0.18, 0.92)
    const maxVal = Math.max(...Array.from(norm, Math.abs))
    expect(maxVal).toBeGreaterThan(0.15)
    expect(maxVal).toBeLessThanOrEqual(0.92)
  })

  it('cleans non-finite PCM samples before normalization', () => {
    const norm = normalizePcmLufs(new Float32Array([Number.NaN, 0.1, -0.1, Number.POSITIVE_INFINITY]))
    expect(Array.from(norm).every(Number.isFinite)).toBe(true)
    expect(norm[0]).toBe(0)
    expect(norm[3]).toBe(0)
  })

  it('runs parallel tasks with bounded concurrency', async () => {
    const order = []
    const res = await runParallelTasks([
      async () => { order.push(1); return 'a' },
      async () => { order.push(2); return 'b' },
      async () => { order.push(3); return 'c' },
    ], 2)
    expect(res).toEqual(['a', 'b', 'c'])
    expect(order).toHaveLength(3)
  })

  it('rejects a zero worker limit instead of silently returning missing results', async () => {
    await expect(runParallelTasks([async () => 'done'], 0)).rejects.toThrow(/positive integer/i)
    await expect(runParallelTasks([], 0)).resolves.toEqual([])
  })

  it('shapes character and animal voice profiles without clipping', () => {
    const pcm = new Float32Array(2400)
    for (let i = 0; i < pcm.length; i++) pcm[i] = 0.2 * Math.sin((2 * Math.PI * 220 * i) / 24000)

    const natural = shapeCharacterVoicePcm(pcm, { profile: 'natural' })
    const creature = shapeCharacterVoicePcm(pcm, { profile: 'creature' })
    const animal = shapeCharacterVoicePcm(pcm, { profile: 'animal' })

    expect(natural.length).toBe(pcm.length)
    expect(creature.length).toBeGreaterThan(pcm.length) // lower pitch = longer
    expect(animal.length).toBeLessThan(pcm.length) // higher pitch = shorter
    expect(Math.max(...Array.from(creature, Math.abs))).toBeLessThanOrEqual(0.92)
  })
  it('preserves narration duration when shaping character voices', () => {
    const pcm = new Float32Array(2400)
    for (let i = 0; i < pcm.length; i++) pcm[i] = 0.2 * Math.sin((2 * Math.PI * 220 * i) / 24000)
    const shaped = shapeCharacterVoicePcm(pcm, { profile: 'child', preserveDuration: true })
    expect(shaped.length).toBe(pcm.length)
    expect(Array.from(shaped).every(Number.isFinite)).toBe(true)
  })
})
