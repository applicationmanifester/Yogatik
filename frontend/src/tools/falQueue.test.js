import { afterEach, describe, expect, it, vi } from 'vitest'
import { extractFalMediaUrl, runFalQueue } from './falQueue'

const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body })

describe('Fal queue client', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('polls a queued request and returns its final media payload', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ request_id: 'job-1', status_url: 'https://queue.fal.run/status/1', response_url: 'https://queue.fal.run/result/1' }))
      .mockResolvedValueOnce(json({ status: 'IN_PROGRESS' }))
      .mockResolvedValueOnce(json({ status: 'COMPLETED' }))
      .mockResolvedValueOnce(json({ images: [{ url: 'https://cdn.example/image.webp' }] }))
    vi.stubGlobal('fetch', fetchMock)
    const onProgress = vi.fn()

    const result = await runFalQueue({ endpoint: 'fal-ai/flux-pro/v1.1', payload: { prompt: 'A paper crane' }, apiKey: 'id:secret', pollIntervalMs: 0, onProgress })

    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(fetchMock.mock.calls[0][0]).toBe('https://queue.fal.run/fal-ai/flux-pro/v1.1')
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Key id:secret')
    expect(onProgress).toHaveBeenCalledWith(expect.objectContaining({ status: 'IN_PROGRESS' }))
    expect(extractFalMediaUrl(result, 'image')).toBe('https://cdn.example/image.webp')
  })

  it('does not treat a queued receipt as a finished result', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(json({ request_id: 'job-2', status_url: 'https://queue/status/2' })))
    await expect(runFalQueue({ endpoint: 'fal-ai/unknown', payload: {}, apiKey: 'id:secret' })).rejects.toThrow(/incomplete queue receipt/)
  })

  it('reports provider failures without fetching a result', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ request_id: 'job-3', status_url: 'https://queue.fal.run/status/3', response_url: 'https://queue.fal.run/result/3' }))
      .mockResolvedValueOnce(json({ status: 'FAILED', error: 'Model unavailable' }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(runFalQueue({ endpoint: 'fal-ai/test', payload: {}, apiKey: 'id:secret' })).rejects.toThrow('Model unavailable')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
