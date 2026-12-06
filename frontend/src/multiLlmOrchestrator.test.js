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

  it('disables delegation when model tools are turned off', async () => {
    setupStreamMessage([{ text: 'ok' }])
    await orchestrateMultiLlm({
      prompt: 'hi',
      models: [{ provider: 'groq', model: 'm1' }],
    })
    const body = streamMessageMock.mock.calls[0][0]
    expect(body.disabledTools).toContain('spawn_agents')
    expect(body.disabledTools).toContain('crew_orchestrator')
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

  it('preserves workspace scope and enables configured tools for every candidate', async () => {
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
      expect(body.tools).toBe(true)
      expect(body.use_tools).toBe(true)
      expect(body.use_web_search).toBe(true)
      expect(body.disabledTools).not.toContain('spawn_agents')
      expect(body.disabledTools).toContain('crew_orchestrator')
      expect(body.agentDelegationBudget).toMatchObject({ remaining: 4, max: 4, totalMax: 8 })
      expect(body.projectId).toBe('project-1')
      expect(body.conversationId).toBe('chat-1')
    }
  })
})

describe('multiLlmOrchestrator — specialist handoff', () => {
  it.each(['specialists', 'synthesize'])('runs the tool lead before tool-enabled reviewers in %s mode and shares its evidence', async mode => {
    let leadFinished = false
    const delegationBudgets = []
    streamMessageMock.mockImplementation(async (body, _token, _sources, done, _error, _status, _stream, _tools, toolResult) => {
      if (body.channel.endsWith(':synthesis')) {
        expect(body.message).toContain('verification finding')
        expect(body.messages).toEqual([{ role: 'user', content: 'Earlier context' }])
        done('final answer')
        return
      }
      if (body.model === 'lead') {
        expect(body.tools).toBe(true)
        expect(leadFinished).toBe(false)
        delegationBudgets.push(body.agentDelegationBudget)
        expect(body.agentDelegationBudget).toMatchObject({ remaining: 2, max: 2, totalMax: 8 })
        toolResult('web_search', { results: [{ url: 'https://example.test/article', snippet: 'verified excerpt' }] })
        done('lead finding')
        leadFinished = true
        return
      }
      expect(leadFinished).toBe(true)
      expect(body.tools).toBe(true)
      expect(body.use_web_search).toBe(true)
      expect(body.disabledTools).not.toContain('spawn_agents')
      expect(body.disabledTools).toContain('crew_orchestrator')
      delegationBudgets.push(body.agentDelegationBudget)
      expect(body.agentDelegationBudget).toMatchObject({ remaining: 2, max: 2, totalMax: 8 })
      expect(body.system_prompt).toContain('lead finding')
      expect(body.system_prompt).toContain('verified excerpt')
      done(`${body.model} finding`)
    })
    const onActivity = vi.fn()
    await expect(orchestrateMultiLlm({
      prompt: 'Investigate and verify the headlines', mode, tools: true, useWebSearch: true,
      activeProvider: 'nvidia', activeModel: 'lead',
      messages: [{ role: 'user', content: 'Earlier context' }],
      models: ['lead', 'primary', 'verification', 'queued'].map(model => ({ provider: 'nvidia', model })),
      onModelActivity: onActivity,
    })).resolves.toBe('final answer')
    expect(streamMessageMock).toHaveBeenCalledTimes(5)
    expect(new Set(delegationBudgets).size).toBe(4)
    expect(delegationBudgets.reduce((sum, budget) => sum + budget.max, 0)).toBe(8)
    expect(onActivity.mock.calls.some(([activity]) => activity.role === 'Tool and evidence lead')).toBe(true)
  })

  it('shares tool-lead failures with tool-enabled reviewers so they do not invent evidence', async () => {
    setupStreamMessage([{ throws: new Error('403 Forbidden') }, { text: 'No live evidence was available.' }])
    await orchestrateMultiLlm({
      prompt: 'Research this claim and report the evidence',
      mode: 'specialists', tools: true, useWebSearch: true,
      models: [{ provider: 'groq', model: 'lead' }, { provider: 'nvidia', model: 'reviewer' }],
    })
    expect(streamMessageMock).toHaveBeenCalledTimes(2)
    const reviewer = streamMessageMock.mock.calls[1][0]
    expect(reviewer.tools).toBe(true)
    expect(reviewer.disabledTools).not.toContain('spawn_agents')
    expect(reviewer.system_prompt).toContain('toolLeadStatus')
    expect(reviewer.system_prompt).toContain('failed or returned no answer')
    expect(reviewer.system_prompt).toContain('403 Forbidden')
  })
})

describe('multiLlmOrchestrator — adaptive team planning', () => {
  it('routes a simple question directly to the active selected model', async () => {
    setupStreamMessage([{ text: 'four' }])
    const onDone = vi.fn()
    await orchestrateMultiLlm({
      prompt: 'What is 2 + 2?', mode: 'specialists',
      adaptiveSimplePrompts: true,
      activeProvider: 'groq', activeModel: 'm2',
      models: [{ provider: 'groq', model: 'm1' }, { provider: 'groq', model: 'm2' }], onDone,
    })
    expect(streamMessageMock).toHaveBeenCalledTimes(1)
    expect(streamMessageMock.mock.calls[0][0].model).toBe('m2')
    expect(onDone.mock.calls[0][1]).toMatchObject({ mode: 'adaptive-direct', reason: 'simple-task' })
  })

  it('runs every selected model on a simple prompt unless the fast path is enabled', async () => {
    setupStreamMessage([{ text: 'answer A' }, { text: 'answer B' }, { text: 'combined answer' }])
    await orchestrateMultiLlm({
      prompt: 'What is 2 + 2?', mode: 'specialists',
      models: [{ provider: 'groq', model: 'm1' }, { provider: 'nvidia', model: 'm2' }],
    })
    expect(streamMessageMock).toHaveBeenCalledTimes(3)
    expect(streamMessageMock.mock.calls.slice(0, 2).map(([body]) => body.model)).toEqual(['m1', 'm2'])
  })

  it('limits same-provider fan-out to the configured safe default', async () => {
    let active = 0
    let peak = 0
    streamMessageMock.mockImplementation(async (body, _token, _sources, onDone) => {
      active++
      peak = Math.max(peak, active)
      await new Promise(resolve => setTimeout(resolve, 5))
      onDone?.(body.channel.endsWith(':synthesis') ? 'combined' : `answer from ${body.model}`)
      active--
    })
    await orchestrateMultiLlm({
      prompt: 'Compare the four approaches and identify the trade-offs', mode: 'synthesize',
      models: ['m1', 'm2', 'm3', 'm4'].map(model => ({ provider: 'nvidia', model })),
    })
    expect(peak).toBe(2)
  })

  it('keeps explicit compare mode multi-model, caps oversized teams, and prefers provider diversity', async () => {
    setupStreamMessage([
      { text: 'candidate from provider A' }, { text: 'candidate from provider B' },
      { text: 'candidate from provider C' }, { text: 'candidate from provider D' },
      { text: 'synthesized result' },
    ])
    const models = [
      { provider: 'groq', model: 'm1' }, { provider: 'groq', model: 'm2' },
      { provider: 'nvidia', model: 'm3' }, { provider: 'openrouter', model: 'm4' },
      { provider: 'anthropic', model: 'm5' },
    ]
    const onDone = vi.fn()
    const onStatus = vi.fn()
    await orchestrateMultiLlm({ prompt: 'Compare these implementation approaches and identify risks', mode: 'synthesize', models, onDone, onStatus })
    expect(streamMessageMock).toHaveBeenCalledTimes(5)
    expect(streamMessageMock.mock.calls.slice(0, 4).map(([body]) => body.provider)).toEqual(['groq', 'nvidia', 'openrouter', 'anthropic'])
    expect(onStatus.mock.calls.some(([status]) => status.includes('4 of 5 selected'))).toBe(true)
    expect(onDone.mock.calls[0][1]).toMatchObject({ selectedModelCount: 5, usedModelCount: 4, omittedModels: [{ provider: 'groq', model: 'm2' }] })
  })

  it('allows the per-chat cap to include a larger intentionally selected team', async () => {
    setupStreamMessage([
      ...Array.from({ length: 11 }, (_, index) => ({ text: `candidate ${index}` })),
      { text: 'combined result' },
    ])
    const onDone = vi.fn()
    const models = Array.from({ length: 11 }, (_, index) => ({ provider: `provider-${index}`, model: `model-${index}` }))
    await orchestrateMultiLlm({
      prompt: 'Compare these eleven candidate strategies and their risks',
      mode: 'synthesize', models, maxCandidates: 11, onDone,
    })
    expect(streamMessageMock).toHaveBeenCalledTimes(12)
    expect(onDone.mock.calls[0][1]).toMatchObject({ selectedModelCount: 11, usedModelCount: 11, omittedModels: [] })
  })

  it('keeps conversation and persona context in the final synthesis call', async () => {
    setupStreamMessage([{ text: 'candidate A' }, { text: 'candidate B' }, { text: 'final answer' }])
    const history = [{ role: 'user', content: 'Earlier request details' }, { role: 'assistant', content: 'Earlier response' }]
    await orchestrateMultiLlm({
      prompt: 'Compare the options for the same project', mode: 'synthesize',
      messages: history, systemPrompt: 'Answer as a concise product engineer.',
      models: [{ provider: 'groq', model: 'm1' }, { provider: 'nvidia', model: 'm2' }],
    })
    const synthesis = streamMessageMock.mock.calls.at(-1)[0]
    expect(synthesis.messages).toEqual(history)
    expect(synthesis.system_prompt).toContain('concise product engineer')
    expect(synthesis.system_prompt).toContain('do not call tools')
  })
})
