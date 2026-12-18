import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateFalVideoClip, toFalImageInput } from './falVideo'

const json = (value, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => value })

describe('Fal video queue client', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('submits a reference-conditioned Kling request, polls, and returns the completed clip', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ request_id: 'request-1', status_url: 'https://queue.fal.run/status/1', response_url: 'https://queue.fal.run/result/1', cancel_url: 'https://queue.fal.run/cancel/1' }))
      .mockResolvedValueOnce(json({ status: 'IN_PROGRESS' }))
      .mockResolvedValueOnce(json({ status: 'COMPLETED' }))
      .mockResolvedValueOnce(json({ video: { url: 'https://cdn.example/clip.mp4' }, duration: 5 }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await generateFalVideoClip({
      apiKey: 'test-key', prompt: 'A fox runs through a forest', durationSec: 5,
      referenceImageUrl: 'https://images.example/fox.png', model: 'kling-3-pro',
    })

    expect(result).toMatchObject({ success: true, provider: 'fal', model: 'kling-3-pro', video_url: 'https://cdn.example/clip.mp4', duration_sec: 5, reference_conditioned: true })
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(fetchMock.mock.calls[0][0]).toContain('/fal-ai/kling-video/v3/pro/image-to-video')
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Key test-key')
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ prompt: 'A fox runs through a forest', duration: '5', start_image_url: 'https://images.example/fox.png', generate_audio: false })
  })

  it('converts local object references to a data URL for Fal', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, blob: async () => ({ type: 'image/png', arrayBuffer: async () => new TextEncoder().encode('ref').buffer }) })))
    expect(await toFalImageInput('blob:cast-reference')).toMatch(/^data:image\/png;base64,/)
  })

  it('rejects a failed queued job and does not request a result', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ request_id: 'request-2', status_url: 'https://queue.fal.run/status/2', response_url: 'https://queue.fal.run/result/2' }))
      .mockResolvedValueOnce(json({ status: 'FAILED', error: 'Model unavailable' }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(generateFalVideoClip({ apiKey: 'test-key', prompt: 'A character waves' })).rejects.toThrow('Model unavailable')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
