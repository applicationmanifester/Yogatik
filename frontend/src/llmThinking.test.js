import { afterEach, describe, expect, it, vi } from 'vitest'
import { streamChat } from './llm'

function sseStream(events) {
  const encoder = new TextEncoder()
  const payload = events.map(e => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('')
  return new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(payload))
      controller.close()
    },
  })
}

describe('streamChat thinkingEffort guardrails', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('does not send Anthropic thinking for non-thinking Claude models when thinkingEffort is medium', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/event-stream' }),
      body: sseStream([
        { type: 'content_block_delta', delta: { type: 'text_delta', text: 'hi' } },
        { type: 'message_stop' },
      ]),
    }))
    vi.stubGlobal('fetch', fetchMock)

    await streamChat({
      provider: 'anthropic',
      apiKey: 'sk-ant-test',
      model: 'claude-3-5-haiku-latest',
      messages: [{ role: 'user', content: 'hello' }],
      thinkingEffort: 'medium',
      onDone: vi.fn(),
      onError: vi.fn(),
    })

    const sentBody = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(sentBody.thinking).toBeUndefined()
  })

  it('enables Anthropic thinking for Claude 4 models', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/event-stream' }),
      body: sseStream([
        { type: 'content_block_delta', delta: { type: 'text_delta', text: 'hi' } },
        { type: 'message_stop' },
      ]),
    }))
    vi.stubGlobal('fetch', fetchMock)

    await streamChat({
      provider: 'anthropic',
      apiKey: 'sk-ant-test',
      model: 'claude-sonnet-4-20250514',
      messages: [{ role: 'user', content: 'hello' }],
      thinkingEffort: 'high',
      onDone: vi.fn(),
      onError: vi.fn(),
    })

    const sentBody = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(sentBody.thinking).toEqual({ type: 'enabled', budget_tokens: 8192 })
  })

  it('sends reasoning_effort for o3-mini but omits it for gpt-4o', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/event-stream' }),
      body: sseStream([
        { choices: [{ delta: { content: 'ok' } }] },
        '[DONE]',
      ]),
    }))
    vi.stubGlobal('fetch', fetchMock)

    await streamChat({
      provider: 'openai',
      apiKey: 'sk-test',
      model: 'gpt-4o',
      messages: [{ role: 'user', content: 'hello' }],
      thinkingEffort: 'medium',
      onDone: vi.fn(),
      onError: vi.fn(),
    })
    const gpt4oBody = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(gpt4oBody.reasoning_effort).toBeUndefined()

    await streamChat({
      provider: 'openai',
      apiKey: 'sk-test',
      model: 'o3-mini',
      messages: [{ role: 'user', content: 'hello' }],
      thinkingEffort: 'high',
      onDone: vi.fn(),
      onError: vi.fn(),
    })
    const o3Body = JSON.parse(fetchMock.mock.calls[1][1].body)
    expect(o3Body.reasoning_effort).toBe('high')
  })
})
