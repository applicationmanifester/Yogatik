import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateNvidiaCosmosVideoClip, releaseNvidiaCosmosVideoUrls } from './nvidiaCosmosVideo'

describe('NVIDIA Cosmos3 Nano video adapter', () => {
  afterEach(() => {
    releaseNvidiaCosmosVideoUrls()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('sends text-to-video requests with the selected project aspect ratio and returns playable video', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({ b64_video: btoa('fake mp4') }),
    }))
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:cosmos-output')

    const result = await generateNvidiaCosmosVideoClip({
      apiKey: 'nvapi-test',
      prompt: 'A red bird flies above the sea.',
      durationSec: 5,
      width: 720,
      height: 1280,
    })
    const [url, options] = fetch.mock.calls[0]
    const payload = JSON.parse(options.body)

    expect(url).toBe('/api/llm-proxy')
    expect(options.headers['X-Target-URL']).toBe('https://ai.api.nvidia.com/v1/cosmos/nvidia/cosmos3-nano')
    expect(options.headers.Authorization).toBe('Bearer nvapi-test')
    expect(payload).toMatchObject({
      model_mode: 'text2video',
      prompt: 'A red bird flies above the sea.',
      resolution: '720_9_16',
      num_frames: 121,
      fps: 24,
    })
    expect(result).toMatchObject({
      success: true,
      provider: 'nvidia',
      model: 'nvidia/cosmos3-nano',
      video_url: 'blob:cosmos-output',
      reference_conditioned: false,
    })
  })

  it('uses image-to-video mode when a storyboard reference image is attached', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({ b64_video: btoa('fake mp4') }),
    }))
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:cosmos-image-output')

    await generateNvidiaCosmosVideoClip({
      apiKey: 'nvapi-test',
      prompt: 'The subject starts moving gently.',
      durationSec: 2,
      referenceImageUrl: 'data:image/jpeg;base64,ZmFrZQ==',
      width: 1280,
      height: 720,
    })

    const payload = JSON.parse(fetch.mock.calls[0][1].body)
    expect(payload.model_mode).toBe('image2video')
    expect(payload.input_reference).toBe('data:image/jpeg;base64,ZmFrZQ==')
    expect(payload.num_frames).toBe(49)
  })

  it('explains when NVIDIA has not enabled the Cosmos3 Nano endpoint for a key', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      headers: { get: () => 'text/plain' },
      text: async () => '404 page not found',
    }))

    await expect(generateNvidiaCosmosVideoClip({ apiKey: 'nvapi-test', prompt: 'A calm landscape.' }))
      .rejects.toThrow(/endpoint may not be enabled/i)
  })
})
