import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// --- Mocks ---------------------------------------------------------------

const streamMessageMock = vi.fn()
const stopGenerationMatchingMock = vi.fn()
vi.mock('./api', () => ({
  streamMessage: (...args) => streamMessageMock(...args),
  stopGenerationMatching: (...args) => stopGenerationMatchingMock(...args),
}))

const acquireProviderSlotMock = vi.fn(async () => {})
const releaseProviderSlotMock = vi.fn()
vi.mock('./rateLimiter', () => ({
  acquireProviderSlot: (...args) => acquireProviderSlotMock(...args),
  releaseProviderSlot: (...args) => releaseProviderSlotMock(...args),
}))

const withSlotMock = vi.fn(async (fn) => fn())
vi.mock('./agentPool', () => ({
  withSlot: (...args) => withSlotMock(...args),
}))

vi.mock('./resilientTransport', () => ({
  calculateBackoffWithJitter: vi.fn(() => 10),
  isTransientError: vi.fn((err) => {
    const msg = String(err?.message || err || '')
    return /503|overloaded|timeout|network|fetch failed/i.test(msg)
  }),
}))

const recordTurnUsageMock = vi.fn(() => ({ estimatedCost: 0 }))
const getModelPricingMock = vi.fn(() => [0, 0])
vi.mock('./usageAnalytics', () => ({
  recordTurnUsage: (...args) => recordTurnUsageMock(...args),
  getModelPricing: (...args) => getModelPricingMock(...args),
}))

const {
  orchestrateMultiLlm,
  clearResponseCache,
} = await import('./multiLlmOrchestrator')

function setupStreamMessage(rounds) {
  let call = 0
  streamMessageMock.mockImplementation(async (body, onToken, onSources, onDone, onError) => {
    const round = rounds[call++] || {}
    if (round.throws) { onError(round.throws); return }
    for (const t of round.tokens || []) onToken?.(t)
    if (round.finalText) onDone?.(round.finalText)
    else onDone?.(round.text || 'default response')
  })
}

beforeEach(() => {
  clearResponseCache()
  vi.clearAllMocks()
  acquireProviderSlotMock.mockResolvedValue(undefined)
  releaseProviderSlotMock.mockClear()
  withSlotMock.mockClear()
  stopGenerationMatchingMock.mockClear()
  recordTurnUsageMock.mockClear()
  getModelPricingMock.mockClear()
  withSlotMock.mockImplementation(async (fn) => fn())
  // Default: answer on first call
  streamMessageMock.mockImplementation(async (body, onToken, onSources, onDone) => {
    onDone?.('default response')
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('multiLlmOrchestrator — deduplication', () => {
  it('runs the same model once when selected twice with the same id', async () => {
    setupStreamMessage([{ text: 'answer from model A' }])
    const onDone = vi.fn()
    await orchestrateMultiLlm({
      prompt: 'hi',
      models: [
        { id: 'm1', provider: 'groq', model: 'llama-3.1-8b-instruct' },
        { id: 'm1', provider: 'groq', model: 'llama-3.1-8b-instruct' },
      ],
      onDone,
    })
    expect(streamMessageMock).toHaveBeenCalledTimes(1)
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('runs the same provider/model once when selected with different instance ids', async () => {
    setupStreamMessage([{ text: 'one response' }])
    await orchestrateMultiLlm({
      prompt: 'hi',
      models: [
        { id: 'instance-1', provider: 'Groq', model: 'llama-3.1-8b-instruct' },
        { id: 'instance-2', provider: 'groq', model: 'llama-3.1-8b-instruct' },
      ],
    })
    expect(streamMessageMock).toHaveBeenCalledTimes(1)
  })

  it('runs two different models of the same provider separately', async () => {
    setupStreamMessage([
      { text: 'answer from llama' },
      { text: 'answer from gemma' },
      { text: 'combined answer' },
    ])
    const onDone = vi.fn()
    await orchestrateMultiLlm({
      prompt: 'hi',
      models: [
        { provider: 'groq', model: 'llama-3.1-8b-instruct' },
        { provider: 'groq', model: 'gemma2-9b-it' },
      ],
      onDone,
    })
    expect(streamMessageMock.mock.calls.slice(0, 2).map(([body]) => body.model)).toEqual(['llama-3.1-8b-instruct', 'gemma2-9b-it'])
    expect(onDone.mock.calls[0][0]).toBe('combined answer')
  })
})

describe('multiLlmOrchestrator — provider usage reporting', () => {
  it('preserves and aggregates provider input/output usage for candidates and synthesis', async () => {
    streamMessageMock.mockImplementation(async (body, _onToken, _onSources, onDone) => {
      onDone?.(body.channel.endsWith(':synthesis') ? 'synthesized answer' : `answer from ${body.model}`, {
        telemetry: {
          promptTokens: 100,
          completionTokens: 20,
          totalTokens: 120,
          usageSource: 'provider',
          usageProvider: body.provider,
        },
      })
    })
    const onDone = vi.fn()
    await orchestrateMultiLlm({
      prompt: 'hi',
      models: [
        { provider: 'nvidia', model: 'candidate-a' },
        { provider: 'nvidia', model: 'candidate-b' },
      ],
      onDone,
    })

    expect(onDone.mock.calls[0][1].telemetry).toMatchObject({
      promptTokens: 300,
      completionTokens: 60,
      totalTokens: 360,
      usageSource: 'provider',
      usageProvider: 'nvidia',
    })
  })
})

describe('multiLlmOrchestrator — newlines', () => {
  it('emits real newlines (not literal backslash-n) in the single-survivor header', async () => {
    setupStreamMessage([
      { text: 'survivor answer' },
      { throws: new Error('401 unauthorized') },
    ])
    const onToken = vi.fn()
    const onDone = vi.fn()
    await orchestrateMultiLlm({
      prompt: 'hi',
      models: [
        { provider: 'groq', model: 'm1' },
        { provider: 'groq', model: 'm2' },
      ],
      onToken,
      onDone,
    })
    expect(onToken).toHaveBeenCalled()
    const headerArg = onToken.mock.calls[0][0]
    expect(headerArg).toContain('> **Multi-LLM (groq / m1)**\n\n')
    expect(headerArg).not.toContain('\\\\n')
    expect(headerArg).not.toContain('\\n')
  })
})

describe('multiLlmOrchestrator — partial gating', () => {
  it('does not interleave per-model tokens when streamPartials is false', async () => {
    setupStreamMessage([
      { tokens: ['model A answer'] },
      { tokens: ['model B answer'] },
      { tokens: ['combined answer'] },
    ])
    const onToken = vi.fn()
    await orchestrateMultiLlm({
      prompt: 'hi',
      models: [
        { provider: 'groq', model: 'm1' },
        { provider: 'groq', model: 'm2' },
      ],
      streamPartials: false,
      onToken,
    })
    expect(onToken.mock.calls).toEqual([['combined answer']])
    expect(streamMessageMock).toHaveBeenCalledTimes(3)
  })

  it('streams per-model tokens with prefix when streamPartials is true', async () => {
    setupStreamMessage([
      { tokens: ['hello'], text: 'model A answer' },
      { throws: new Error('503 overloaded') },
    ])
    const onToken = vi.fn()
    await orchestrateMultiLlm({
      prompt: 'hi',
      models: [
        { provider: 'groq', model: 'm1' },
        { provider: 'groq', model: 'm2' },
      ],
      streamPartials: true,
      onToken,
    })
    expect(onToken).toHaveBeenCalled()
  })
})

describe('multiLlmOrchestrator — retries', () => {
  it('retries on transient errors and succeeds on retry', async () => {
    setupStreamMessage([
      { throws: new Error('503 Service Unavailable') },
      { text: 'retry succeeded' },
    ])
    const onDone = vi.fn()
    await orchestrateMultiLlm({
      prompt: 'hi',
      models: [{ provider: 'groq', model: 'm1' }],
      onDone,
    })
    expect(streamMessageMock).toHaveBeenCalledTimes(2)
    expect(onDone.mock.calls[0][0]).toBe('retry succeeded')
  })

  it('does not retry on non-transient errors (single model)', async () => {
    setupStreamMessage([
      { throws: new Error('401 unauthorized') },
    ])
    const onDone = vi.fn()
    const onError = vi.fn()
    await expect(
      orchestrateMultiLlm({
        prompt: 'hi',
        models: [{ provider: 'groq', model: 'm1' }],
        onDone,
        onError,
      })
    ).rejects.toThrow()
    expect(streamMessageMock).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledTimes(1)
  })
})

describe('multiLlmOrchestrator — fallback picks fastest', () => {
  it('returns single survivor when second model fails', async () => {
    setupStreamMessage([
      { text: 'answer A' },
      { throws: new Error('Model unavailable') },
    ])
    const onDone = vi.fn()
    await orchestrateMultiLlm({
      prompt: 'hi',
      models: [
        { provider: 'groq', model: 'm1' },
        { provider: 'groq', model: 'm2' },
      ],
      onDone,
    })
    const content = onDone.mock.calls[0][0]
    expect(content).toBe('> **Multi-LLM (groq / m1)**\n\nanswer A')
  })
})

describe('multiLlmOrchestrator — timeout abort', () => {
  it('rejects with timeout error instead of hanging forever', async () => {
    streamMessageMock.mockImplementationOnce(async () => {
      return new Promise(() => {}) // never resolves
    })

    const onDone = vi.fn()
    const promise = orchestrateMultiLlm({
      prompt: 'hi',
      models: [{ provider: 'groq', model: 'm1' }],
      timeoutMs: 30,
      onDone,
    })

    await expect(promise).rejects.toThrow(/Timed out/)
  })
})

describe('multiLlmOrchestrator — rate limiting', () => {
  it('acquires provider slot with wait:true and timeoutMs', async () => {
    setupStreamMessage([{ text: 'ok' }])
    await orchestrateMultiLlm({
      prompt: 'hi',
      models: [{ provider: 'groq', model: 'm1' }],
    })
    expect(acquireProviderSlotMock).toHaveBeenCalledWith(
      'groq',
      expect.objectContaining({ wait: true, timeoutMs: 20000 })
    )
    expect(releaseProviderSlotMock).toHaveBeenCalled()
  })
})

describe('multiLlmOrchestrator — tools off by default', () => {
  it('forwards tools:false and use_tools:false to every model call', async () => {
    setupStreamMessage([{ text: 'ok' }])
    await orchestrateMultiLlm({
      prompt: 'hi',
      models: [{ provider: 'groq', model: 'm1' }],
    })
    const body = streamMessageMock.mock.calls[0][0]
    expect(body.tools).toBe(false)
    expect(body.use_tools).toBe(false)
  })

  it('does NOT force-disable spawn_agents and crew_orchestrator in sub-calls', async () => {
    setupStreamMessage([{ text: 'ok' }])
    await orchestrateMultiLlm({
      prompt: 'hi',
      models: [{ provider: 'groq', model: 'm1' }],
    })
    const body = streamMessageMock.mock.calls[0][0]
    expect(body.disabledTools).not.toContain('spawn_agents')
    expect(body.disabledTools).not.toContain('crew_orchestrator')
  })
})

describe('multiLlmOrchestrator — attachments forwarded', () => {
  it('forwards image and visualContext to model call', async () => {
    setupStreamMessage([{ text: 'ok' }])
    const image = { dataUrl: 'data:image/png;base64,abc' }
    const visualContext = { objects: ['cat'] }
    await orchestrateMultiLlm({
      prompt: 'what is in this image?',
      models: [{ provider: 'groq', model: 'm1' }],
      image,
      visualContext,
    })
    const body = streamMessageMock.mock.calls[0][0]
    expect(body.image).toBe(image)
    expect(body.visualContext).toBe(visualContext)
  })

  it('forwards workspace scope to all candidates and enables tools for the lead', async () => {
    setupStreamMessage([{ text: 'model A' }, { text: 'model B' }, { text: 'synthesized' }])
    await orchestrateMultiLlm({
      prompt: 'inspect this workspace',
      models: [
        { provider: 'groq', model: 'm1' },
        { provider: 'nvidia', model: 'm2' },
      ],
      tools: true,
      useWebSearch: true,
      projectId: 'project-1',
      conversationId: 'chat-1',
    })
    for (const [index, [body]] of streamMessageMock.mock.calls.slice(0, 2).entries()) {
      expect(body.tools).toBe(index === 0)
      expect(body.use_tools).toBe(index === 0)
      expect(body.use_web_search).toBe(true)
      expect(body.projectId).toBe('project-1')
      expect(body.conversationId).toBe('chat-1')
    }
  })
})

describe('multiLlmOrchestrator — specialist handoff', () => {
  it.each(['specialists', 'synthesize'])('starts every selected NVIDIA model together in %s mode and hands off findings', async mode => {
    const running = new Map()
    streamMessageMock.mockImplementation(async (body, _token, _sources, done, _error, _status, _stream, _tools, toolResult) => {
      if (body.channel.endsWith(':review')) {
        expect(body.tools).toBe(false)
        expect(body.message).toContain('lead finding')
        expect(body.message).toContain('primary finding')
        expect(body.message).toContain('verified excerpt')
        done('cross-check correction')
      } else if (body.channel.endsWith(':synthesis')) {
        expect(body.message).toContain('verification finding')
        if (mode === 'specialists') expect(body.message).toContain('cross-check correction')
        done('final answer')
      } else {
        await new Promise(resolve => running.set(body.model, finding => {
          if (body.tools) toolResult('web_search', { results: [{ url: 'https://example.test/article', snippet: 'verified excerpt' }] })
          done(finding)
          resolve()
        }))
      }
    })
    const onActivity = vi.fn()
    const run = orchestrateMultiLlm({
      prompt: 'Investigate and verify the headlines', mode, tools: true, useWebSearch: true,
      activeProvider: 'nvidia', activeModel: 'lead',
      models: ['lead', 'primary', 'verification', 'queued'].map(model => ({ provider: 'nvidia', model })),
      onModelActivity: onActivity,
    })
    await vi.waitFor(() => expect([...running.keys()]).toEqual(['lead', 'primary', 'verification', 'queued']))
    running.get('primary')('primary finding')
    running.get('queued')('alternative finding')
    running.get('verification')('verification finding')
    running.get('lead')('lead finding')
    await expect(run).resolves.toBe('final answer')
    expect(streamMessageMock).toHaveBeenCalledTimes(mode === 'specialists' ? 6 : 5)
  })
})
