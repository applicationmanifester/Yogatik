/**
 * llm.js transport — the layer under the agent loop.
 *
 * agent.test.js drives the loop with a fake streamChat, so everything below it
 * (SSE parsing, retry/backoff, abort, the tools-rejected fallback, provider
 * body shaping) was unexercised. These are the paths where a mistake is silent:
 * a stream that never settles looks exactly like a slow model, and a swallowed
 * AbortError hangs the whole turn.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { streamChat, chatComplete, parseProviderError, getModelMaxTokens, _resetUnsupportedModelParams, trimMessagesForPayloadLimit, getProxyEndpoint, proxyAvailable } from './llm'
import { getLimiterState, resetCircuit } from './rateLimiter'

/** A Response whose body streams the given SSE frames. */
function sseResponse(frames, { status = 200, headers = {} } = {}) {
  const encoder = new TextEncoder()
  const chunks = frames.map(f => encoder.encode(f))
  let i = 0
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => ({ 'content-type': 'text/event-stream', ...headers })[k.toLowerCase()] ?? null },
    body: { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }) }) },
    text: async () => frames.join(''),
  }
}

function errorResponse(status, body = '') {
  return {
    ok: false,
    status,
    headers: { get: () => null },
    text: async () => body,
    body: null,
  }
}

const delta = (obj) => `data: ${JSON.stringify({ choices: [{ delta: obj }] })}\n\n`

let fetchMock
beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  _resetUnsupportedModelParams()
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('streaming', () => {
  it('reports a missing provider key locally instead of sending a doomed request', async () => {
    const onError = vi.fn()
    await streamChat({
      provider: 'groq', model: 'llama', messages: [{ role: 'user', content: 'hi' }], onError,
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/API key is missing/i) }))
  })

  it('emits tokens as they arrive and settles with the full answer', async () => {
    fetchMock.mockResolvedValue(sseResponse([
      delta({ content: 'Hel' }), delta({ content: 'lo' }), 'data: [DONE]\n\n',
    ]))
    const tokens = []
    const done = vi.fn()
    await streamChat({
      provider: 'groq', apiKey: 'k', model: 'llama', messages: [{ role: 'user', content: 'hi' }],
      onToken: t => tokens.push(t), onDone: done,
    })
    expect(tokens.join('')).toBe('Hello')
    expect(done).toHaveBeenCalled()
  })

  it('assembles a tool call split across deltas', async () => {
    fetchMock.mockResolvedValue(sseResponse([
      delta({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'web_search', arguments: '{"que' } }] }),
      delta({ tool_calls: [{ index: 0, function: { arguments: 'ry":"x"}' } }] }),
      'data: [DONE]\n\n',
    ]))
    const calls = []
    await streamChat({
      provider: 'groq', apiKey: 'k', model: 'llama', messages: [{ role: 'user', content: 'hi' }],
      tools: [{ type: 'function', function: { name: 'web_search', parameters: { type: 'object', properties: {} } } }],
      onToolCall: c => calls.push(c), onDone: () => {},
    })
    expect(calls.length).toBeGreaterThan(0)
    const flat = JSON.stringify(calls)
    expect(flat).toContain('web_search')
    expect(flat).toContain('"query":"x"')
  })

  it('reports a proxy that answers 200 with HTML instead of a stream', async () => {
    fetchMock.mockResolvedValue({
      ok: true, status: 200,
      headers: { get: () => 'text/html' },
      body: null, text: async () => '<!doctype html>',
    })
    const onError = vi.fn()
    await streamChat({
      provider: 'groq', apiKey: 'k', model: 'llama', messages: [{ role: 'user', content: 'hi' }],
      onError, onDone: () => {},
    })
    expect(onError).toHaveBeenCalled()
    expect(String(onError.mock.calls[0][0].message)).toMatch(/html/i)
  })
})

describe('abort', () => {
  it('an aborted stream still settles — a swallowed AbortError hangs the turn', async () => {
    const controller = new AbortController()
    fetchMock.mockImplementation(async () => {
      controller.abort()
      const e = new Error('aborted')
      e.name = 'AbortError'
      throw e
    })
    const done = vi.fn()
    const onError = vi.fn()
    await streamChat({
      provider: 'groq', apiKey: 'k', model: 'llama', messages: [{ role: 'user', content: 'hi' }],
      signal: controller.signal, onDone: done, onError,
    })
    expect(done).toHaveBeenCalled()
  })
})

describe('retry', () => {
  it('retries a 429 and honours Retry-After, reporting progress', async () => {
    vi.useFakeTimers()
    try {
      const rateLimited = {
        ok: false, status: 429,
        headers: { get: (k) => (k.toLowerCase() === 'retry-after' ? '1' : null) },
        text: async () => 'slow down', body: null,
      }
      fetchMock
        .mockResolvedValueOnce(rateLimited)
        .mockResolvedValueOnce(sseResponse([delta({ content: 'ok' }), 'data: [DONE]\n\n']))

      const status = []
      const tokens = []
      const p = streamChat({
        provider: 'groq', apiKey: 'k', model: 'llama', messages: [{ role: 'user', content: 'hi' }],
        onStatus: s => status.push(s), onToken: t => tokens.push(t), onDone: () => {},
      })
      await vi.advanceTimersByTimeAsync(2000)
      await p

      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(status.join(' ')).toMatch(/rate limited/i)
      expect(tokens.join('')).toBe('ok')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('400 handling', () => {
  it('a withdrawn model is reported as a model error, not as tools-rejected', async () => {
    // NVIDIA 400s a retired model instead of 404ing it. Misreading that as
    // "tools rejected" wastes a second call on the same dead model.
    fetchMock.mockResolvedValue(errorResponse(400, 'The model meta/llama-x does not exist'))
    const onError = vi.fn()
    const onToolsRejected = vi.fn()
    await streamChat({
      provider: 'nvidia', apiKey: 'k', model: 'meta/llama-x', messages: [{ role: 'user', content: 'hi' }],
      tools: [{ type: 'function', function: { name: 'x', parameters: { type: 'object', properties: {} } } }],
      onError, onToolsRejected, onDone: () => {},
    })
    expect(onToolsRejected).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalled()
    expect(String(onError.mock.calls[0][0].message)).toMatch(/not found or unavailable/i)
  })

  it('a model that rejects a tools array falls back AND settles', async () => {
    // onDone must fire here: the agent awaits it before retrying in prompted
    // mode, so skipping it leaves the promise pending forever.
    fetchMock.mockResolvedValue(errorResponse(400, 'tools are not supported for this model'))
    const onToolsRejected = vi.fn()
    const onDone = vi.fn()
    await streamChat({
      provider: 'groq', apiKey: 'k', model: 'llama', messages: [{ role: 'user', content: 'hi' }],
      tools: [{ type: 'function', function: { name: 'x', parameters: { type: 'object', properties: {} } } }],
      onToolsRejected, onDone,
    })
    expect(onToolsRejected).toHaveBeenCalled()
    expect(onDone).toHaveBeenCalled()
  })

  it('retries without tools when no onToolsRejected hook is supplied', async () => {
    fetchMock
      .mockResolvedValueOnce(errorResponse(400, 'tools not supported'))
      .mockResolvedValueOnce(sseResponse([delta({ content: 'plain' }), 'data: [DONE]\n\n']))
    const tokens = []
    await streamChat({
      provider: 'groq', apiKey: 'k', model: 'llama', messages: [{ role: 'user', content: 'hi' }],
      tools: [{ type: 'function', function: { name: 'x', parameters: { type: 'object', properties: {} } } }],
      onToken: t => tokens.push(t), onDone: () => {},
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).tools).toBeUndefined()
    expect(tokens.join('')).toBe('plain')
  })
})

describe('request shaping', () => {
  const bodyOf = () => JSON.parse(fetchMock.mock.calls[0][1].body)
  const headersOf = () => fetchMock.mock.calls[0][1].headers

  it('sends a Bearer key for OpenAI-shaped providers', async () => {
    fetchMock.mockResolvedValue(sseResponse(['data: [DONE]\n\n']))
    await streamChat({ provider: 'groq', apiKey: 'secret', model: 'llama', messages: [{ role: 'user', content: 'hi' }], onDone: () => {} })
    expect(headersOf().Authorization).toBe('Bearer secret')
    expect(bodyOf().stream).toBe(true)
  })

  it('hoists the system turn and uses x-api-key for Anthropic', async () => {
    fetchMock.mockResolvedValue(sseResponse(['data: [DONE]\n\n']))
    await streamChat({
      provider: 'anthropic', apiKey: 'sk-ant', model: 'claude-x',
      messages: [{ role: 'system', content: 'be brief' }, { role: 'user', content: 'hi' }],
      onDone: () => {},
    })
    // Anthropic is proxied, so the real destination rides in X-Target-URL
    // rather than in the fetch URL.
    const url = String(fetchMock.mock.calls[0][0])
    const target = headersOf()['X-Target-URL'] || headersOf()['x-target-url'] || url
    expect(target).toMatch(/\/messages$/)
    expect(headersOf()['x-api-key']).toBe('sk-ant')
    const body = bodyOf()
    expect(Array.isArray(body.system) ? body.system[0].text : body.system).toBe('be brief')
    expect(body.messages.some(m => m.role === 'system')).toBe(false)
    expect(body.max_tokens).toBeGreaterThan(0)
  })

  it('omits tool_choice for providers that 400 on it', async () => {
    fetchMock.mockResolvedValue(sseResponse(['data: [DONE]\n\n']))
    const tools = [{ type: 'function', function: { name: 'x', parameters: { type: 'object', properties: {} } } }]
    await streamChat({ provider: 'nvidia', apiKey: 'k', model: 'm', messages: [{ role: 'user', content: 'hi' }], tools, onDone: () => {} })
    expect(bodyOf().tool_choice).toBeUndefined()
  })

  it('omits temperature and penalties for models that do not support temperature', async () => {
    fetchMock.mockResolvedValue(sseResponse(['data: [DONE]\n\n']))
    await streamChat({ provider: 'openrouter', apiKey: 'k', model: 'openai/o1-mini', messages: [{ role: 'user', content: 'hi' }], onDone: () => {} })
    const b = bodyOf()
    expect(b.temperature).toBeUndefined()
    expect(b.top_p).toBeUndefined()
    expect(b.presence_penalty).toBeUndefined()
    expect(b.frequency_penalty).toBeUndefined()
  })

  it('retries without repetition penalties when a model fixes them at zero', async () => {
    fetchMock
      .mockResolvedValueOnce(errorResponse(400, 'Validation: `presence_penalty` is fixed at 0 for this model; received 0.05. Omit `presence_penalty` or set it to 0.'))
      .mockResolvedValueOnce(sseResponse([delta({ content: 'Works now.' }), 'data: [DONE]\n\n']))
    const tokens = []
    const onError = vi.fn()

    await streamChat({
      provider: 'nvidia', apiKey: 'k', model: 'moonshotai/kimi-k3.1-pro',
      messages: [{ role: 'user', content: 'hi' }],
      onToken: token => tokens.push(token), onDone: () => {}, onError,
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const initialBody = JSON.parse(fetchMock.mock.calls[0][1].body)
    const retryBody = JSON.parse(fetchMock.mock.calls[1][1].body)
    expect(initialBody.presence_penalty).toBe(0.05)
    expect(retryBody.presence_penalty).toBeUndefined()
    expect(retryBody.frequency_penalty).toBeUndefined()
    expect(tokens.join('')).toBe('Works now.')
    expect(onError).not.toHaveBeenCalled()
  })

  it('extracts Anthropic thinking_delta events into reasoning tags', async () => {
    fetchMock.mockResolvedValue(sseResponse([
      `data: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Let me analyze this.' } })}\n\n`,
      `data: ${JSON.stringify({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Here is the answer.' } })}\n\n`,
      'data: [DONE]\n\n',
    ]))
    const tokens = []
    await streamChat({
      provider: 'anthropic', apiKey: 'k', model: 'claude-3-7-sonnet-20250219',
      messages: [{ role: 'user', content: 'hi' }],
      onToken: t => tokens.push(t), onDone: () => {},
    })
    const full = tokens.join('')
    expect(full).toContain('<think>Let me analyze this.</think>')
    expect(full).toContain('Here is the answer.')
  })

  it('extracts Gemini delta.thought and Ollama delta.thinking into reasoning tags', async () => {
    fetchMock.mockResolvedValue(sseResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { thought: 'Gemini reasoning step' } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: '42' } }] })}\n\n`,
      'data: [DONE]\n\n',
    ]))
    const tokens = []
    await streamChat({
      provider: 'gemini', apiKey: 'k', model: 'gemini-2.5-flash',
      messages: [{ role: 'user', content: 'hi' }],
      onToken: t => tokens.push(t), onDone: () => {},
    })
    const full = tokens.join('')
    expect(full).toContain('<think>Gemini reasoning step</think>')
    expect(full).toContain('42')
  })

  it('configures thinking budget and temperature=1.0 for Claude 3.7 requests', async () => {
    fetchMock.mockResolvedValue(sseResponse(['data: [DONE]\n\n']))
    await streamChat({
      provider: 'anthropic', apiKey: 'k', model: 'claude-3-7-sonnet-20250219',
      messages: [{ role: 'user', content: 'hi' }],
      onDone: () => {},
    })
    const b = bodyOf()
    expect(b.thinking).toBeDefined()
    expect(b.thinking.type).toBe('enabled')
    expect(b.temperature).toBe(1.0)
  })

  it('rejects an unknown provider instead of guessing an endpoint', async () => {
    await expect(streamChat({
      provider: 'nope', apiKey: 'k', model: 'm', messages: [], onDone: () => {},
    })).rejects.toThrow(/unknown provider/i)
  })
})

describe('chatComplete', () => {
  it('returns the assistant message content', async () => {
    fetchMock.mockResolvedValue({
      ok: true, status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({ choices: [{ message: { content: 'pong' } }] }),
      text: async () => '{}',
    })
    const out = await chatComplete({ provider: 'groq', apiKey: 'k', model: 'llama', messages: [{ role: 'user', content: 'ping' }] })
    expect(JSON.stringify(out)).toContain('pong')
  })

  it('auto-retries chatComplete without temperature if rejected with 400 not supported', async () => {
    fetchMock
      .mockResolvedValueOnce(errorResponse(400, "The parameter 'temperature' is not supported by this model route. Remove the field or choose a different model."))
      .mockResolvedValueOnce({
        ok: true, status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({ choices: [{ message: { content: 'healed' } }] }),
        text: async () => '{}',
      })
    const out = await chatComplete({ provider: 'openrouter', apiKey: 'k', model: 'custom-model', messages: [{ role: 'user', content: 'ping' }] })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const secondCallBody = JSON.parse(fetchMock.mock.calls[1][1].body)
    expect(secondCallBody.temperature).toBeUndefined()
    expect(JSON.stringify(out)).toContain('healed')
  })
})

describe('streamChat error recovery', () => {
  it('auto-retries streamChat without temperature if rejected with 400 not supported', async () => {
    fetchMock
      .mockResolvedValueOnce(errorResponse(400, "The parameter 'temperature' is not supported by this model route. Remove the field or choose a different model."))
      .mockResolvedValueOnce(sseResponse([delta({ content: 'success' }), 'data: [DONE]\n\n']))
    const tokens = []
    await streamChat({
      provider: 'openrouter', apiKey: 'k', model: 'custom-route-model', messages: [{ role: 'user', content: 'hi' }],
      onToken: t => tokens.push(t), onDone: () => {},
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const retryBody = JSON.parse(fetchMock.mock.calls[1][1].body)
    expect(retryBody.temperature).toBeUndefined()
    expect(tokens.join('')).toBe('success')
  })

  it('auto-retries streamChat without presence_penalty/frequency_penalty on 400 validation errors and caches the omission for subsequent turns', async () => {
    fetchMock
      .mockResolvedValueOnce(errorResponse(400, "Validation: `presence_penalty` is fixed at 0 for this model; received 0.05. Omit `presence_penalty` or set it to 0."))
      .mockResolvedValueOnce(sseResponse([delta({ content: 'recovered' }), 'data: [DONE]\n\n']))
      .mockResolvedValueOnce(sseResponse([delta({ content: 'cached' }), 'data: [DONE]\n\n']))

    const tokens = []
    await streamChat({
      provider: 'nvidia', apiKey: 'k', model: 'moonshotai/kimi-k3.1-pro',
      messages: [{ role: 'user', content: 'hi' }],
      onToken: t => tokens.push(t), onDone: () => {},
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const retryBody = JSON.parse(fetchMock.mock.calls[1][1].body)
    expect(retryBody.presence_penalty).toBeUndefined()
    expect(retryBody.frequency_penalty).toBeUndefined()
    expect(tokens.join('')).toBe('recovered')

    // Subsequent call to the same model omits both penalties upfront (no 400 needed).
    const nextTokens = []
    await streamChat({
      provider: 'nvidia', apiKey: 'k', model: 'moonshotai/kimi-k3.1-pro',
      messages: [{ role: 'user', content: 'next' }],
      onToken: t => nextTokens.push(t), onDone: () => {},
    })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    const thirdBody = JSON.parse(fetchMock.mock.calls[2][1].body)
    expect(thirdBody.presence_penalty).toBeUndefined()
    expect(thirdBody.frequency_penalty).toBeUndefined()
    expect(nextTokens.join('')).toBe('cached')
  })

  it('auto-retries streamChat when top_p or stream_options is rejected with 400', async () => {
    fetchMock
      .mockResolvedValueOnce(errorResponse(400, "Extra inputs are not permitted: top_p, stream_options"))
      .mockResolvedValueOnce(sseResponse([delta({ content: 'ok' }), 'data: [DONE]\n\n']))

    const tokens = []
    await streamChat({
      provider: 'openai', apiKey: 'k', model: 'strict-route-model',
      messages: [{ role: 'user', content: 'hi' }],
      onToken: t => tokens.push(t), onDone: () => {},
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const retryBody = JSON.parse(fetchMock.mock.calls[1][1].body)
    expect(retryBody.top_p).toBeUndefined()
    expect(retryBody.stream_options).toBeUndefined()
    expect(tokens.join('')).toBe('ok')
  })

  it('places model and stream inside the first 65536 bytes of JSON even with huge messages', async () => {
    fetchMock.mockResolvedValueOnce(sseResponse([delta({ content: 'ok' }), 'data: [DONE]\n\n']))
    const hugeText = 'x'.repeat(100_000)
    await streamChat({
      provider: 'nvidia', apiKey: 'k', model: 'moonshotai/kimi-k3.1-pro',
      messages: [{ role: 'user', content: hugeText }],
      onToken: () => {}, onDone: () => {},
    })
    const rawBody = fetchMock.mock.calls[0][1].body
    const modelIdx = rawBody.indexOf('"model"')
    const streamIdx = rawBody.indexOf('"stream"')
    const messagesIdx = rawBody.indexOf('"messages"')
    expect(modelIdx).toBeGreaterThanOrEqual(0)
    expect(streamIdx).toBeGreaterThanOrEqual(0)
    expect(modelIdx).toBeLessThan(256)
    expect(streamIdx).toBeLessThan(256)
    expect(streamIdx).toBeLessThan(messagesIdx)
  })

  it('auto-retries with trimmed older inline media when provider rejects payload size (26214400 bytes / 413)', async () => {
    fetchMock
      .mockResolvedValueOnce(errorResponse(400, 'Please make sure your payload is below 26214400 bytes in size. If larger assets are required please refer to our Assets API.'))
      .mockResolvedValueOnce(sseResponse([delta({ content: 'trimmed ok' }), 'data: [DONE]\n\n']))

    const oldImg = 'data:image/png;base64,' + 'A'.repeat(2_000_000)
    const latestImg = 'data:image/png;base64,' + 'B'.repeat(200_000)
    const bigNote = 'z'.repeat(1_000_000)
    const tokens = []
    await streamChat({
      provider: 'nvidia', apiKey: 'k', model: 'nvidia/test-vl',
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'first' }, { type: 'image_url', image_url: { url: oldImg } }] },
        { role: 'assistant', content: bigNote },
        { role: 'user', content: [{ type: 'text', text: 'latest' }, { type: 'image_url', image_url: { url: latestImg } }] },
      ],
      onToken: t => tokens.push(t), onDone: () => {},
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(tokens.join('')).toBe('trimmed ok')

    const trimmedDirect = trimMessagesForPayloadLimit([
      { role: 'user', content: [{ type: 'text', text: 'old' }, { type: 'image_url', image_url: { url: oldImg } }] },
      { role: 'assistant', content: 'reply' },
      { role: 'user', content: [{ type: 'text', text: 'new' }, { type: 'image_url', image_url: { url: latestImg } }] },
    ], 1_000_000)
    expect(JSON.stringify(trimmedDirect)).not.toContain('AAAA')
    expect(JSON.stringify(trimmedDirect)).toContain('BBBB')
  })

  it('resolves the first-party proxy endpoint without failing when VITE_LLM_PROXY_BASE is omitted on yogatik.web.app', async () => {
    vi.resetModules()
    vi.stubGlobal('location', { hostname: 'yogatik.web.app' })
    const freshLlm = await import('./llm')
    expect(freshLlm.getProxyEndpoint()).toBe('https://yogatik-llm-proxy.yogatik.workers.dev')
    expect(freshLlm.proxyAvailable()).toBe(true)
    // Current module reference also exposes getProxyEndpoint/proxyAvailable cleanly.
    expect(typeof getProxyEndpoint).toBe('function')
    expect(typeof proxyAvailable).toBe('function')
  })
})

describe('parseProviderError', () => {
  it('pulls the message out of a provider error envelope', () => {
    expect(parseProviderError(400, JSON.stringify({ error: { message: 'bad thing' } }))).toContain('bad thing')
  })

  it('never returns an empty string for an empty body', () => {
    expect(String(parseProviderError(500, '')).length).toBeGreaterThan(0)
  })
})

describe('modern model limits, OpenAI reasoning params, and retry preservation', () => {
  it('asks NVIDIA for streamed provider usage and returns the exact prompt/completion counts', async () => {
    fetchMock.mockResolvedValueOnce(sseResponse([
      delta({ content: 'ok' }),
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 41, completion_tokens: 2, total_tokens: 43 } })}\n\n`,
      'data: [DONE]\n\n',
    ]))
    const done = vi.fn()
    await streamChat({
      provider: 'nvidia', apiKey: 'k', model: 'nvidia/test-model',
      messages: [{ role: 'user', content: 'hi' }],
      onToken: () => {}, onDone: done,
    })
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(sent.stream_options).toEqual({ include_usage: true })
    expect(done.mock.calls[0][0]).toMatchObject({
      promptTokens: 41,
      completionTokens: 2,
      totalTokens: 43,
      usageSource: 'provider',
      usageProvider: 'nvidia',
    })
  })

  it('returns adaptive maxTokens for modern models including gpt-4.1, claude-sonnet-4, deepseek-reasoner, and o3/o4', () => {
    expect(getModelMaxTokens('gpt-4.1')).toBe(32768)
    expect(getModelMaxTokens('claude-sonnet-4-20250514')).toBe(64000)
    expect(getModelMaxTokens('deepseek-reasoner')).toBe(32768)
    expect(getModelMaxTokens('o3')).toBe(65536)
    expect(getModelMaxTokens('o4-mini')).toBe(65536)
  })

  it('sends max_completion_tokens without max_tokens or temperature for OpenAI o-series reasoning models', async () => {
    fetchMock.mockResolvedValueOnce(sseResponse([delta({ content: 'ok' }), 'data: [DONE]\n\n']))
    await streamChat({
      provider: 'openai', apiKey: 'k', model: 'o4-mini',
      messages: [{ role: 'user', content: 'solve' }],
      onToken: () => {}, onDone: () => {},
    })
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(sent.max_completion_tokens).toBe(65536)
    expect(sent.max_tokens).toBeUndefined()
    expect(sent.temperature).toBeUndefined()
  })

  it('preserves maxTokens and responseFormat when auto-retrying without temperature', async () => {
    fetchMock
      .mockResolvedValueOnce(errorResponse(400, "The parameter 'temperature' is not supported by this model route."))
      .mockResolvedValueOnce(sseResponse([delta({ content: '{}' }), 'data: [DONE]\n\n']))
    await streamChat({
      provider: 'openrouter', apiKey: 'k', model: 'custom-route-model',
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 2048,
      responseFormat: { type: 'json_object' },
      onToken: () => {}, onDone: () => {},
    })
    const retryBody = JSON.parse(fetchMock.mock.calls[1][1].body)
    expect(retryBody.max_tokens).toBe(2048)
    expect(retryBody.response_format).toEqual({ type: 'json_object' })
  })

  it('does not penalize provider circuit breaker on user AbortError', async () => {
    resetCircuit('Groq')
    const controller = new AbortController()
    controller.abort()
    const onError = vi.fn()
    await streamChat({
      provider: 'groq', apiKey: 'k', model: 'llama',
      messages: [{ role: 'user', content: 'hi' }],
      signal: controller.signal,
      onError, onDone: () => {},
    })
    expect(getLimiterState('Groq').failures).toBe(0)
    expect(getLimiterState('Groq').circuitState).toBe('closed')
  })
})
