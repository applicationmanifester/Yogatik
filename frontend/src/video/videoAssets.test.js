import { describe, it, expect, vi } from 'vitest'
import { dispatchDistributedClip, isValidDistributedWorker, normalizePcmLufs, runParallelTasks, shapeCharacterVoicePcm } from './videoAssets'

describe('videoAssets distributed & performance helpers', () => {
  it('accepts only absolute HTTP and HTTPS worker URLs', () => {
    expect(isValidDistributedWorker('http://gpu-a:8188')).toBe(true)
    expect(isValidDistributedWorker('https://gpu.example/video')).toBe(true)
    expect(isValidDistributedWorker('http:///missing-host')).toBe(false)
    expect(isValidDistributedWorker('file:///tmp/worker')).toBe(false)
  })

  it('scatters scenes round-robin across distributed workers and falls back on failure', async () => {
    const fetchMock = vi.fn(async (url) => {
      if (url.startsWith('http://gpu-b:8188')) {
        return { ok: false, status: 503 }
      }
      return {
        ok: true,
        json: async () => ({ success: true, video_url: 'blob:clip.mp4' }),
      }
    })

    const workers = ['http://gpu-a:8188', 'http://gpu-b:8188']
    // sceneIndex 0 -> starts at gpu-a
    const res0 = await dispatchDistributedClip(workers, 0, { prompt: 'shot 1' }, fetchMock)
    expect(res0.success).toBe(true)
    expect(res0.worker).toBe('http://gpu-a:8188')

    // sceneIndex 1 -> starts at gpu-b (503), falls back to gpu-a
    const res1 = await dispatchDistributedClip(workers, 1, { prompt: 'shot 2' }, fetchMock)
    expect(res1.success).toBe(true)
    expect(res1.worker).toBe('http://gpu-a:8188')
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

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
})
