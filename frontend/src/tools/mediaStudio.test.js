import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { studioMediaGenTool } from './mediaStudio'
import { getStoredStudioRuns, saveStoredStudioApiKey } from '../mediaStudioCatalog'

describe('studioMediaGenTool', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.clearAllMocks()
  })

  afterEach(() => vi.unstubAllGlobals())

  it('validates schema requirements', () => {
    expect(studioMediaGenTool.schema.description).toBeDefined()
    expect(studioMediaGenTool.schema.parameters.type).toBe('object')
    expect(studioMediaGenTool.schema.parameters.required).toContain('prompt')
  })

  it('rejects calls without prompt without throwing TypeError', async () => {
    const res = await studioMediaGenTool.execute({})
    expect(res.success).toBe(false)
    expect(res.error).toBe('prompt is required')
  })

  it('rejects an unsupported model instead of silently generating with another model', async () => {
    const res = await studioMediaGenTool.execute({ prompt: 'A quiet forest', model: 'imaginary-video-model' })
    expect(res.success).toBe(false)
    expect(res.error).toMatch(/Unsupported model/)
    expect(getStoredStudioRuns()).toHaveLength(0)
  })

  it('does not record a stock preview as generated video when Fal is not configured', async () => {
    const res = await studioMediaGenTool.execute({
      prompt: 'A futuristic cybernetic tiger running through neon jungle',
      model: 'kling-3-pro',
    })

    expect(res.success).toBe(false)
    expect(res.error).toMatch(/Connect a valid Fal API key/)
    expect(getStoredStudioRuns()).toHaveLength(0)
  })

  it('waits for the real Fal queue result and records the generated video URL', async () => {
    await saveStoredStudioApiKey('key-id:key-secret')
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ request_id: 'q1', status_url: 'https://queue.fal.run/status/q1', response_url: 'https://queue.fal.run/result/q1' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: 'COMPLETED' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ video: { url: 'https://cdn.example/clip.mp4' } }) }))

    const res = await studioMediaGenTool.execute({ prompt: 'A tiger runs', model: 'kling-3-pro' })
    expect(res).toMatchObject({ success: true, model: 'kling-3-pro', media_url: 'https://cdn.example/clip.mp4', is_live: true })
    expect(fetch.mock.calls[0][0]).toBe('https://queue.fal.run/fal-ai/kling-video/v3/pro/text-to-video')
    expect(getStoredStudioRuns()[0].mediaUrl).toBe('https://cdn.example/clip.mp4')
  })

  it('supports verified FLUX Pro image generation through the Fal queue', async () => {
    await saveStoredStudioApiKey('key-id:key-secret')
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ request_id: 'q2', status_url: 'https://queue.fal.run/status/q2', response_url: 'https://queue.fal.run/result/q2' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: 'COMPLETED' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ images: [{ url: 'https://cdn.example/image.jpg' }] }) }))

    const res = await studioMediaGenTool.execute({
      prompt: 'A hyperrealistic oil painting of an ancient library',
      model: 'flux-1.1-pro',
      kind: 'image',
    })

    expect(res).toMatchObject({ success: true, kind: 'image', media_url: 'https://cdn.example/image.jpg' })
    expect(fetch.mock.calls[0][0]).toBe('https://queue.fal.run/fal-ai/flux-pro/v1.1')
  })
})
