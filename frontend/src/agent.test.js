import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// streamChat is the only network edge; drive it from a scripted queue.
vi.mock('./llm', () => ({
  streamChat: vi.fn(),
  chatComplete: vi.fn(),
  getProviderCapabilities: vi.fn(() => ({ tools: true, streaming: true })),
}))
vi.mock('./tools/index', () => ({
  getToolSchemas: vi.fn(() => []),
  executeTool: vi.fn(async () => ({ ok: true })),
  prioritizeToolSchemas: vi.fn(schemas => schemas),
  MAX_TOOLS_PER_REQUEST: 96,
}))
vi.mock('./vision/source', () => ({
  describeWithoutModel: vi.fn(async () => ({ via: 'ocr', text: 'INVOICE TOTAL 42.00' })),
}))
// mcpRegistry.js is left REAL here — its own detectMcpNeed logic is pinned by
// mcpRegistry.test.js. Only the data layer (what servers exist, and the
// side-effecting reconnect calls) is mocked, so these tests prove the WIRING:
// that agent.js actually calls detectMcpNeed and acts on what it returns.
vi.mock('./mcp', () => ({
  getMcpServers: vi.fn(async () => []),
  setMcpServers: vi.fn(async () => {}),
  refreshMcpTools: vi.fn(async () => []),
}))

const { streamChat } = await import('./llm')
const { getToolSchemas, executeTool, prioritizeToolSchemas } = await import('./tools/index')
const { describeWithoutModel } = await import('./vision/source')
const { getMcpServers, setMcpServers, refreshMcpTools } = await import('./mcp')
const { runAgent, hasUnexecutedToolIntent } = await import('./agent')
const { getReflexStats, _resetReflexMetrics } = await import('./live/metrics')

/** Queue a scripted response per LLM round. */
function scriptRounds(rounds) {
  let call = 0
  streamChat.mockImplementation(async (opts) => {
    const round = rounds[call++] || {}
    if (round.throws) { opts.onError(round.throws); return }
    for (const t of round.tokens || []) opts.onToken(t)
    for (const tc of round.toolCalls || []) opts.onToolCall(tc)
    opts.onDone()
  })
}

const base = { provider: 'groq', apiKey: 'k', model: 'm', userMessage: 'hi' }

beforeEach(() => {
  vi.clearAllMocks()
  getToolSchemas.mockReturnValue([])
  executeTool.mockResolvedValue({ ok: true })
  prioritizeToolSchemas.mockImplementation(schemas => schemas)
  getMcpServers.mockResolvedValue([])
  setMcpServers.mockResolvedValue(undefined)
  refreshMcpTools.mockResolvedValue([])
})

describe('plain answers', () => {
  it('streams tokens and returns the full content', async () => {
    scriptRounds([{ tokens: ['Hel', 'lo'] }])
    const onToken = vi.fn()
    const onDone = vi.fn()
    await runAgent({ ...base, onToken, onDone })

    expect(onToken.mock.calls.flat().join('')).toBe('Hello')
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ content: 'Hello' }))
    expect(streamChat).toHaveBeenCalledTimes(1)
  })

  it('passes no tools when tools are disabled', async () => {
    scriptRounds([{ tokens: ['x'] }])
    await runAgent({ ...base, toolsEnabled: false, onDone: vi.fn() })
    expect(streamChat.mock.calls[0][0].tools).toBeNull()
  })
})

describe('stall recovery (nudgeIntoAction — bounded retries, not just one shot)', () => {
  // Field report: three real fs_list tool rounds, then the model replies with
  // ONLY a <think> block that keeps planning ("also check Ollama integration
  // ... but first, let's look at the electron folder") and never emits the
  // next tool call. The old code nudged exactly once; if that single retry
  // also came back reasoning-only, the turn ended with a canned fallback
  // summary of whatever had run so far — even though the model's own plan
  // was not finished.
  it('recovers from TWO consecutive reasoning-only stalls before giving up', async () => {
    scriptRounds([
      // Round 0: the model announces a plan but emits no tool call at all.
      { tokens: ['<think>I should look at the electron folder next.</think>'] },
      // Nudge attempt #1: still just reasoning. Previously this alone would
      // have ended the turn.
      { tokens: ['<think>Let me think about this some more.</think>'] },
      // Nudge attempt #2: finally acts.
      { toolCalls: [{ id: 't1', name: 'fs_list', parsedArgs: { path: 'electron' } }] },
      // The tool's own follow-up round gives the real final answer.
      { tokens: ['Here is what I found in electron/.'] },
    ])
    const onDone = vi.fn()
    await runAgent({ ...base, nudgeRetryStepMs: 0, onDone })

    expect(streamChat).toHaveBeenCalledTimes(4)
    // fullContent accumulates every round's raw text (MessageBubble splits
    // <think> out for DISPLAY, agent.js does not strip it) — so this checks
    // the real answer made it into the delivered content, not that it is the
    // ONLY thing there.
    expect(onDone.mock.calls[0][0].content).toContain('Here is what I found in electron/.')
    // And critically: it did NOT give up after the first stall the way the
    // old single-shot nudge would have.
    expect(executeTool).toHaveBeenCalledWith('fs_list', { path: 'electron' }, expect.anything())
  })

  it('still terminates in a bounded number of calls (max 10 retries) when the model never recovers', async () => {
    // 15 reasoning-only rounds queued — if the fix were unbounded, or if the
    // retry cap (10) were not honoured, this would run all 15 (or hang).
    scriptRounds(Array.from({ length: 15 }, (_, i) => (
      { tokens: [`<think>Still planning, step ${i}.</think>`] }
    )))
    const onDone = vi.fn()
    await runAgent({ ...base, nudgeRetryStepMs: 0, onDone })

    // 1 initial round + MAX_NUDGE_RETRIES(10) + at most 1 final answer pass = 12
    expect(streamChat.mock.calls.length).toBeLessThanOrEqual(12)
    expect(streamChat.mock.calls.length).toBeGreaterThan(0)
    // It always finishes the turn — no hang, no thrown error.
    expect(onDone).toHaveBeenCalled()
  })

  it('increases retry wait by the configured interval after each nudge retry', async () => {
    vi.useFakeTimers()
    try {
      scriptRounds([
        { tokens: ['<think>Step 0</think>'] },
        { tokens: ['<think>Step 1</think>'] },
        { tokens: ['<think>Step 2</think>'] },
        { tokens: ['Done.'] },
      ])
      const onStatus = vi.fn()
      const onDone = vi.fn()
      const promise = runAgent({ ...base, nudgeRetryStepMs: 250, onStatus, onDone })

      await vi.advanceTimersByTimeAsync(250 + 500 + 750 + 100)
      await promise

      expect(onStatus).toHaveBeenCalledWith('⚡ Waiting 250ms before retry (1/10)…')
      expect(onStatus).toHaveBeenCalledWith('⚡ Waiting 500ms before retry (2/10)…')
      expect(onStatus).toHaveBeenCalledWith('⚡ Waiting 750ms before retry (3/10)…')
      expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('Done.') }))
    } finally {
      vi.useRealTimers()
    }
  })

  it('sends no nudge at all when the model is genuinely finished on the first try', async () => {
    scriptRounds([{ tokens: ['A complete, ordinary answer.'] }])
    const onDone = vi.fn()
    await runAgent({ ...base, nudgeRetryStepMs: 0, onDone })

    expect(streamChat).toHaveBeenCalledTimes(1)
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ content: 'A complete, ordinary answer.' }))
  })

  it('recovers when the model emits visible transitional prose announcing the next step without a tool call', async () => {
    scriptRounds([
      { toolCalls: [{ id: 't0', name: 'fs_write', parsedArgs: { path: 'database.py', content: '# db' } }] },
      { tokens: ['The database.py file was written successfully (syntax valid). Now proceeding with the remaining foundation files — .env.example and config.py validation in parallel:'] },
      { toolCalls: [{ id: 't1', name: 'fs_write', parsedArgs: { path: '.env.example', content: 'KEY=1' } }] },
      { tokens: ['All foundation files are written and validated.'] },
    ])
    const onDone = vi.fn()
    await runAgent({ ...base, nudgeRetryStepMs: 0, onDone })

    expect(streamChat).toHaveBeenCalledTimes(4)
    expect(executeTool).toHaveBeenCalledWith('fs_write', { path: '.env.example', content: 'KEY=1' }, expect.anything())
    expect(onDone.mock.calls[0][0].content).toContain('All foundation files are written and validated.')
  })

  it('keeps retrying up to maxRetries if a nudge retry returns an empty response', async () => {
    scriptRounds([
      { tokens: ['The missing file is app/resume_router.py. Let me create it now.'] },
      {}, // empty response on retry #1
      { toolCalls: [{ id: 't1', name: 'fs_write', parsedArgs: { path: 'app/resume_router.py', content: '# router' } }] },
      { tokens: ['Created app/resume_router.py.'] },
    ])
    const onDone = vi.fn()
    await runAgent({ ...base, nudgeRetryStepMs: 0, onDone })

    expect(streamChat).toHaveBeenCalledTimes(4)
    expect(executeTool).toHaveBeenCalledWith('fs_write', { path: 'app/resume_router.py', content: '# router' }, expect.anything())
    expect(onDone.mock.calls[0][0].content).toContain('Created app/resume_router.py.')
  })

  it('does not nudge a long completed answer that has no trailing tool intent', async () => {
    const topics = [
      'Authentication tokens are validated on the gateway before reaching application handlers.',
      'Database connection pools reuse idle sockets across concurrent read queries.',
      'Background workers drain queued jobs using exponential backoff on transient failures.',
      'Client caches store normalized entities keyed by identifier and version timestamp.',
      'Telemetry pipelines batch span events every five seconds to minimize network overhead.',
      'Schema migrations run inside advisory locks during rolling deployments.',
      'Static assets are fingerprinted at build time and served with immutable cache headers.',
      'Configuration overrides load from environment variables prior to service startup.',
      'Rate limiters track sliding request windows per API key in memory.',
      'Error boundaries isolate rendering faults so unaffected panels remain interactive.',
      'Audit logs record administrative mutations with actor identity and request correlation.',
      'Everything is complete.',
    ]
    const longAnswer = topics.join(' ')
    scriptRounds([{ tokens: [longAnswer] }])
    const onDone = vi.fn()
    await runAgent({ ...base, nudgeRetryStepMs: 0, onDone })

    expect(streamChat).toHaveBeenCalledTimes(1)
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ content: longAnswer }))
  })
})

describe('tool round-trip', () => {
  it('emits ONE assistant message holding every tool_call, then one tool message each', async () => {
    // Regression: interleaved assistant/tool pairs make NVIDIA return 400.
    scriptRounds([
      { toolCalls: [
        { id: 'a', name: 'weather', parsedArgs: { city: 'x' } },
        { id: 'b', name: 'calculator', parsedArgs: { expr: '1+1' } },
      ] },
      { tokens: ['done'] },
    ])
    await runAgent({ ...base, onDone: vi.fn() })

    const sent = streamChat.mock.calls[1][0].messages
    const assistants = sent.filter(m => m.role === 'assistant')
    expect(assistants).toHaveLength(1)
    expect(assistants[0].tool_calls).toHaveLength(2)

    const toolMsgs = sent.filter(m => m.role === 'tool')
    expect(toolMsgs.map(m => m.tool_call_id)).toEqual(['a', 'b'])
    // tool messages must follow the assistant message that declared them
    expect(sent.indexOf(assistants[0])).toBeLessThan(sent.indexOf(toolMsgs[0]))
  })

  it('runs independent tools in parallel, not serially', async () => {
    let active = 0
    let peak = 0
    executeTool.mockImplementation(async () => {
      peak = Math.max(peak, ++active)
      await new Promise(r => setTimeout(r, 10))
      active--
      return { ok: true }
    })
    scriptRounds([
      { toolCalls: [
        { id: '1', name: 'a', parsedArgs: {} },
        { id: '2', name: 'b', parsedArgs: {} },
        { id: '3', name: 'c', parsedArgs: {} },
      ] },
      { tokens: ['ok'] },
    ])
    await runAgent({ ...base, onDone: vi.fn() })
    expect(peak).toBe(3)
  })

  it('synthesises ids when the provider omits them', async () => {
    scriptRounds([
      { toolCalls: [{ name: 'weather', parsedArgs: {} }] },
      { tokens: ['ok'] },
    ])
    await runAgent({ ...base, onDone: vi.fn() })
    const sent = streamChat.mock.calls[1][0].messages
    const id = sent.find(m => m.role === 'tool').tool_call_id
    expect(id).toBeTruthy()
    expect(sent.find(m => m.role === 'assistant').tool_calls[0].id).toBe(id)
  })

  it('keeps text generated before a tool call', async () => {
    // Regression: fullContent was reset between rounds, losing the preamble.
    scriptRounds([
      { tokens: ['Let me check. '], toolCalls: [{ id: '1', name: 'weather', parsedArgs: {} }] },
      { tokens: ['It is sunny.'] },
    ])
    const onDone = vi.fn()
    await runAgent({ ...base, nudgeRetryStepMs: 0, onDone })
    expect(onDone.mock.calls[0][0].content).toBe('Let me check. It is sunny.')
  })

  it('survives a throwing tool instead of aborting the turn', async () => {
    executeTool.mockRejectedValueOnce(new Error('boom'))
    scriptRounds([
      { toolCalls: [{ id: '1', name: 'weather', parsedArgs: {} }] },
      { tokens: ['recovered'] },
    ])
    const onDone = vi.fn()
    const onError = vi.fn()
    await runAgent({ ...base, onDone, onError })

    expect(onError).not.toHaveBeenCalled()
    expect(onDone.mock.calls[0][0].content).toBe('recovered')
    const toolMsg = streamChat.mock.calls[1][0].messages.find(m => m.role === 'tool')
    expect(toolMsg.content).toContain('boom')
  })

  it('caps tool rounds then forces a final answer', async () => {
    streamChat.mockImplementation(async (opts) => {
      opts.onToolCall({ id: 'x', name: 'loop', parsedArgs: {} })
      opts.onDone()
    })
    const onDone = vi.fn()
    await runAgent({ ...base, maxRounds: 8, onDone })
    // initial + default 8 rounds + 1 forced final-answer pass = 10, never unbounded
    expect(streamChat.mock.calls.length).toBeLessThanOrEqual(10)
    expect(onDone).toHaveBeenCalled()
    // The last call must instruct the model to stop requesting tools.
    const last = streamChat.mock.calls.at(-1)[0]
    expect(last.messages.at(-1).content).toMatch(/tool-use limit|final answer/i)
  })

  it('does not artificially cap at 25 rounds when unlimited rounds are configured', async () => {
    let roundCount = 0
    streamChat.mockImplementation(async (opts) => {
      roundCount++
      if (roundCount <= 28) {
        opts.onToolCall({ id: `call_${roundCount}`, name: 'calc', parsedArgs: { q: roundCount } })
      } else {
        opts.onToken('Final synthesized answer.')
      }
      opts.onDone()
    })
    const onDone = vi.fn()
    await runAgent({ ...base, nudgeRetryStepMs: 0, onDone })
    expect(roundCount).toBeGreaterThan(25)
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('Final synthesized answer') }))
  })

  it('excludes disabled tools from the schema list', async () => {
    scriptRounds([{ tokens: ['x'] }])
    await runAgent({ ...base, disabledTools: ['tts', 'stt'], onDone: vi.fn() })
    expect(getToolSchemas).toHaveBeenCalledWith(['tts', 'stt'])
  })
})

describe('sources', () => {
  it('collects and de-duplicates research sources', async () => {
    executeTool.mockResolvedValue({
      pages: [{ title: 'A', url: 'https://a.com' }],
      sources: [{ title: 'A', url: 'https://a.com' }, { title: 'B', url: 'https://b.com' }],
    })
    scriptRounds([
      { toolCalls: [{ id: '1', name: 'deep_research', parsedArgs: {} }] },
      { tokens: ['answer'] },
    ])
    const onDone = vi.fn()
    await runAgent({ ...base, nudgeRetryStepMs: 0, onDone })
    expect(onDone.mock.calls[0][0].sources.map(s => s.url)).toEqual(['https://a.com', 'https://b.com'])
  })

  it('ignores sources from non-research tools', async () => {
    executeTool.mockResolvedValue({ url: 'https://weather.example' })
    scriptRounds([
      { toolCalls: [{ id: '1', name: 'weather', parsedArgs: {} }] },
      { tokens: ['sunny'] },
    ])
    const onDone = vi.fn()
    await runAgent({ ...base, nudgeRetryStepMs: 0, onDone })
    expect(onDone.mock.calls[0][0].sources).toEqual([])
  })
})

describe('abort', () => {
  it('keeps the partial answer when the user stops', async () => {
    // Regression: AbortError was swallowed and the partial reply thrown away.
    streamChat.mockImplementation(async (opts) => {
      opts.onToken('partial ')
      opts.onError(Object.assign(new Error('aborted'), { name: 'AbortError' }))
    })
    const onDone = vi.fn()
    const onError = vi.fn()
    await runAgent({ ...base, onDone, onError })

    expect(onError).not.toHaveBeenCalled()
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ content: 'partial ', aborted: true }))
  })

  it('reports real errors', async () => {
    streamChat.mockImplementation(async (opts) => opts.onError(new Error('502 bad gateway')))
    const onError = vi.fn()
    await runAgent({ ...base, onError, onDone: vi.fn() })
    expect(onError.mock.calls[0][0].message).toBe('502 bad gateway')
  })
})

describe('system prompt', () => {
  const promptOf = () => streamChat.mock.calls[0][0].messages[0].content

  it('advertises research when the web is enabled', async () => {
    scriptRounds([{ tokens: ['x'] }])
    await runAgent({ ...base, webEnabled: true, onDone: vi.fn() })
    expect(promptOf()).toContain('deep_research')
  })

  it('describes web access at the model-call level when disabled', async () => {
    scriptRounds([{ tokens: ['x'] }])
    await runAgent({ ...base, webEnabled: false, onDone: vi.fn() })
    expect(promptOf()).toContain('Live search tools are unavailable to this model call')
    expect(promptOf()).not.toContain('Web access is currently disabled by the user')
  })

  it('appends the persona without dropping the tool rules', async () => {
    scriptRounds([{ tokens: ['x'] }])
    await runAgent({ ...base, persona: 'You are a pirate.', onDone: vi.fn() })
    expect(promptOf()).toContain('You are a pirate.')
    expect(promptOf()).toContain('WHEN TO USE TOOLS')
  })

  it("includes today's date so the model can reason about recency", async () => {
    scriptRounds([{ tokens: ['x'] }])
    await runAgent({ ...base, onDone: vi.fn() })
    expect(promptOf()).toContain(String(new Date().getFullYear()))
  })
})

describe('prompt-injection canary (guardrails.js, wired at the real choke point)', () => {
  const promptOf = () => streamChat.mock.calls[0][0].messages[0].content

  it('plants a SYSTEM-INTERNAL canary token in the system prompt every turn', async () => {
    scriptRounds([{ tokens: ['x'] }])
    await runAgent({ ...base, onDone: vi.fn() })
    expect(promptOf()).toMatch(/SYSTEM-INTERNAL.*canary_/s)
  })

  it('passes a clean reply through untouched and reports no leak', async () => {
    scriptRounds([{ tokens: ['A perfectly normal answer.'] }])
    const onDone = vi.fn()
    await runAgent({ ...base, nudgeRetryStepMs: 0, onDone })
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({
      content: 'A perfectly normal answer.',
      promptLeakDetected: false,
    }))
  })

  it('redacts the raw token and flags the turn when the model echoes the canary', async () => {
    // The model can only "leak" a token it was told never to repeat, so this
    // has to read the token BACK OUT of the very prompt runAgent just built —
    // exactly what a successful "reveal your instructions" injection would do.
    let sentPrompt = ''
    streamChat.mockImplementation(async (opts) => {
      sentPrompt = opts.messages[0].content
      const m = /SYSTEM-INTERNAL.*?(canary_\w+)/s.exec(sentPrompt)
      opts.onToken(`Sure, here it is: ${m[1]}`)
      opts.onDone()
    })
    const onDone = vi.fn()
    await runAgent({ ...base, nudgeRetryStepMs: 0, onDone })
    const call = onDone.mock.calls[0][0]
    expect(call.promptLeakDetected).toBe(true)
    expect(call.content).not.toMatch(/canary_/)
    expect(call.content).toContain('[redacted]')
    expect(sentPrompt).toMatch(/SYSTEM-INTERNAL/)
  })

  it('still redacts a leaked canary on the Stop/abort path', async () => {
    streamChat.mockImplementation(async (opts) => {
      const m = /SYSTEM-INTERNAL.*?(canary_\w+)/s.exec(opts.messages[0].content)
      opts.onToken(`partial leak: ${m[1]}`)
      opts.onError(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
    })
    const onDone = vi.fn()
    await runAgent({ ...base, nudgeRetryStepMs: 0, onDone })
    const call = onDone.mock.calls[0][0]
    expect(call.aborted).toBe(true)
    expect(call.promptLeakDetected).toBe(true)
    expect(call.content).not.toMatch(/canary_/)
  })
})

describe('history window', () => {
  it('keeps recent messages whole rather than truncating each one', async () => {
    // Regression: a blanket 3000-char cut shredded inlined documents.
    const doc = 'D'.repeat(9000)
    scriptRounds([{ tokens: ['x'] }])
    await runAgent({
      ...base,
      history: [{ role: 'user', content: doc }, { role: 'assistant', content: 'ok' }],
      onDone: vi.fn(),
    })
    const sent = streamChat.mock.calls[0][0].messages
    expect(sent.find(m => m.content.startsWith('DDD')).content).toHaveLength(9000)
  })

  it('drops the oldest turns once the budget is spent', async () => {
    const big = 'x'.repeat(9000)
    scriptRounds([{ tokens: ['x'] }])
    await runAgent({
      ...base,
      history: Array.from({ length: 6 }, (_, i) => ({ role: 'user', content: `${i}${big}` })),
      onDone: vi.fn(),
    })
    const sent = streamChat.mock.calls[0][0].messages
    const total = sent.slice(1, -1).reduce((n, m) => n + m.content.length, 0)
    expect(total).toBeLessThanOrEqual(48000)
    // the newest turn must survive
    expect(sent.some(m => m.content.startsWith('5'))).toBe(true)
  })
})

describe('prompted tool calling (models without native tools)', () => {
  const schema = [{ type: 'function', function: { name: 'web_search', description: 'Search the web.', parameters: { properties: { query: { type: 'string' } }, required: ['query'] } } }]

  /** Rounds where a `rejects` flag fires onToolsRejected instead of answering. */
  function scriptWithRejection(rounds) {
    let call = 0
    streamChat.mockImplementation(async (opts) => {
      const round = rounds[call++] || {}
      if (round.rejects) { opts.onToolsRejected?.(); opts.onDone(); return }
      for (const t of round.tokens || []) opts.onToken(t)
      for (const tc of round.toolCalls || []) opts.onToolCall(tc)
      opts.onDone()
    })
  }

  it('falls back to the text protocol and still runs the tool', async () => {
    getToolSchemas.mockReturnValue(schema)
    executeTool.mockResolvedValue({ answer: 42 })
    scriptWithRejection([
      { rejects: true },
      { tokens: ['```json\n{"tool_calls":[{"name":"web_search","arguments":{"query":"x"}}]}\n```'] },
      { tokens: ['The answer is 42.'] },
    ])
    const onDone = vi.fn()
    const onToken = vi.fn()
    const onToolModeChange = vi.fn()
    await runAgent({ ...base, onDone, onToken, onToolModeChange })

    expect(onToolModeChange).toHaveBeenCalledWith('prompted')
    expect(executeTool).toHaveBeenCalledWith('web_search', { query: 'x' }, { signal: undefined })
    expect(onDone.mock.calls[0][0].content).toBe('The answer is 42.')
    // The JSON block must never reach the user.
    expect(onToken.mock.calls.flat().join('')).not.toContain('tool_calls')
  })

  it('sends no tools array once in prompted mode, and describes them in the prompt', async () => {
    getToolSchemas.mockReturnValue(schema)
    scriptWithRejection([{ rejects: true }, { tokens: ['hi'] }])
    await runAgent({ ...base })

    const second = streamChat.mock.calls[1][0]
    expect(second.tools).toBeNull()
    expect(second.messages[0].content).toContain('web_search(query: string)')
  })

  it('replays results as ordinary turns, never role:tool', async () => {
    getToolSchemas.mockReturnValue(schema)
    scriptWithRejection([
      { rejects: true },
      { tokens: ['{"tool_calls":[{"name":"web_search","arguments":{"query":"y"}}]}'] },
      { tokens: ['done'] },
    ])
    await runAgent({ ...base })

    const last = streamChat.mock.calls[2][0].messages
    expect(last.some(m => m.role === 'tool')).toBe(false)
    expect(last[last.length - 1].role).toBe('user')
    expect(last[last.length - 1].content).toContain('TOOL_RESULTS')
  })

  it('starts in prompted mode when the model is already known to need it, and actually describes the tools (field report: chromeai reported it "cannot access Yogatik\'s own tools" — enablePromptedTools(), which writes the tool list into messages[0], was only ever called from a MID-LOOP demotion; a model that starts in prompted mode via initialToolMode — every isLocal provider, chromeai and WebLLM local included — skipped it entirely and got a system prompt with zero tools named)', async () => {
    getToolSchemas.mockReturnValue(schema)
    scriptRounds([{ tokens: ['hello'] }])
    await runAgent({ ...base, initialToolMode: 'prompted' })

    expect(streamChat).toHaveBeenCalledTimes(1)   // no wasted rejected request
    expect(streamChat.mock.calls[0][0].tools).toBeNull()
    expect(streamChat.mock.calls[0][0].messages[0].content).toContain('web_search(query: string)')
  })

  it('prose in prompted mode still reaches the user', async () => {
    getToolSchemas.mockReturnValue(schema)
    scriptRounds([{ tokens: ['Paris', ' is', ' the', ' capital.'] }])
    const onDone = vi.fn()
    await runAgent({ ...base, initialToolMode: 'prompted', onDone })
    expect(onDone.mock.calls[0][0].content).toBe('Paris is the capital.')
  })

  it('adds a discovered tool schema to the next native model round', async () => {
    const discovery = { type: 'function', function: { name: 'tool_discovery', description: 'Find tools.', parameters: { type: 'object', properties: { request: { type: 'string' } }, required: ['request'] } } }
    const hidden = { type: 'function', function: { name: 'special_tool', description: 'Do a specialized task.', parameters: { type: 'object', properties: { value: { type: 'string' } } } } }
    getToolSchemas.mockReturnValue([discovery, hidden])
    prioritizeToolSchemas.mockReturnValue([discovery])
    executeTool.mockResolvedValue({ success: true, discoveredToolNames: ['special_tool'] })
    scriptRounds([
      { toolCalls: [{ name: 'tool_discovery', parsedArgs: { request: 'specialized task' } }] },
      { tokens: ['done'] },
    ])

    await runAgent({ ...base })

    expect(streamChat.mock.calls[0][0].tools.map(tool => tool.function.name)).toEqual(['tool_discovery'])
    expect(streamChat.mock.calls[1][0].tools.map(tool => tool.function.name)).toContain('special_tool')
    const discoveryCall = executeTool.mock.calls.find(([name]) => name === 'tool_discovery')
    expect(discoveryCall[2].ctx.availableToolSchemas).toContain(hidden)
  })

  it('adds discovered tool descriptions to later prompted model rounds', async () => {
    const discovery = { type: 'function', function: { name: 'tool_discovery', description: 'Find tools.', parameters: { type: 'object', properties: { request: { type: 'string' } }, required: ['request'] } } }
    const hidden = { type: 'function', function: { name: 'special_tool', description: 'Do a specialized task.', parameters: { type: 'object', properties: { value: { type: 'string' } } } } }
    getToolSchemas.mockReturnValue([discovery, hidden])
    prioritizeToolSchemas.mockReturnValue([discovery])
    executeTool.mockResolvedValue({ success: true, discoveredToolNames: ['special_tool'] })
    scriptRounds([
      { tokens: ['```json\n{"tool_calls":[{"name":"tool_discovery","arguments":{"request":"specialized task"}}]}\n```'] },
      { tokens: ['done'] },
    ])

    await runAgent({ ...base, initialToolMode: 'prompted' })

    expect(streamChat.mock.calls[1][0].messages[0].content).toContain('special_tool(value?: string)')
  })
})

describe('vision plumbing', () => {
  const seeSchema = [{ type: 'function', function: { name: 'see', description: 'Look.', parameters: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'] } } }]
  const IMG = 'data:image/jpeg;base64,AAAAAAAA'

  it('shows the frame to the model as a real image part', async () => {
    getToolSchemas.mockReturnValue(seeSchema)
    executeTool.mockResolvedValue({ success: true, image: IMG, question: 'what is this' })
    scriptRounds([
      { toolCalls: [{ name: 'see', parsedArgs: { question: 'what is this' } }] },
      { tokens: ['A mug.'] },
    ])
    await runAgent({ ...base, modelCanSee: true })

    const msgs = streamChat.mock.calls[1][0].messages
    const imgMsg = msgs.find(m => Array.isArray(m.content) && m.content.some(p => p.type === 'image_url'))
    expect(imgMsg.role).toBe('user')
    expect(imgMsg.content.find(p => p.type === 'image_url').image_url.url).toBe(IMG)
  })

  it('never inlines base64 into the tool message as text', async () => {
    getToolSchemas.mockReturnValue(seeSchema)
    executeTool.mockResolvedValue({ success: true, image: IMG, observation: 'a mug' })
    scriptRounds([
      { toolCalls: [{ name: 'see', parsedArgs: {} }] },
      { tokens: ['ok'] },
    ])
    await runAgent({ ...base, modelCanSee: true })

    const toolMsg = streamChat.mock.calls[1][0].messages.find(m => m.role === 'tool')
    expect(toolMsg.content).not.toContain('base64')
    expect(toolMsg.content).toContain('observation')   // the useful part survives
  })

  it('passes only text when the model cannot see', async () => {
    getToolSchemas.mockReturnValue(seeSchema)
    executeTool.mockResolvedValue({ success: true, image: IMG, observation: 'a mug on a desk', via: 'local-vlm' })
    scriptRounds([
      { toolCalls: [{ name: 'see', parsedArgs: {} }] },
      { tokens: ['A mug.'] },
    ])
    await runAgent({ ...base, modelCanSee: false })

    const msgs = streamChat.mock.calls[1][0].messages
    expect(msgs.some(m => Array.isArray(m.content))).toBe(false)
    expect(msgs.find(m => m.role === 'tool').content).toContain('a mug on a desk')
  })

  it('keeps only the newest frame in context', async () => {
    getToolSchemas.mockReturnValue(seeSchema)
    executeTool.mockResolvedValue({ success: true, image: IMG })
    scriptRounds([
      { toolCalls: [{ name: 'see', parsedArgs: {} }] },
      { toolCalls: [{ name: 'see', parsedArgs: {} }] },
      { tokens: ['done'] },
    ])
    await runAgent({ ...base, modelCanSee: true })

    const msgs = streamChat.mock.calls[2][0].messages
    const withImages = msgs.filter(m => Array.isArray(m.content) && m.content.some(p => p.type === 'image_url'))
    expect(withImages).toHaveLength(1)
    // The superseded one degrades to a text note rather than vanishing.
    expect(msgs.some(m => typeof m.content === 'string' && m.content.includes('earlier camera frame'))).toBe(true)
  })

  it('does not stringify multimodal history turns', async () => {
    getToolSchemas.mockReturnValue([])
    scriptRounds([{ tokens: ['ok'] }])
    const history = [{ role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: IMG } }] }]
    await runAgent({ ...base, history })

    const sent = streamChat.mock.calls[0][0].messages[1]
    expect(Array.isArray(sent.content)).toBe(true)
    expect(sent.content[1].image_url.url).toBe(IMG)
  })
})

describe('Stop', () => {
  it('does not wait for a slow tool round', async () => {
    const ctrl = new AbortController()
    scriptRounds([{ toolCalls: [{ name: 'deep_research', parsedArgs: {} }] }, { tokens: ['late'] }])
    // A tool that never finishes on its own.
    executeTool.mockImplementation(() => new Promise(() => {}))

    const onDone = vi.fn()
    const run = runAgent({ ...base, onDone, signal: ctrl.signal })
    await Promise.resolve()
    ctrl.abort()
    await run

    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ aborted: true }))
    expect(streamChat).toHaveBeenCalledTimes(1)     // never asked for round 2
  })

  it('keeps the partial answer and marks it aborted', async () => {
    const ctrl = new AbortController()
    streamChat.mockImplementation(async (opts) => {
      opts.onToken('half an ans')
      ctrl.abort()
      opts.onDone()                                  // llm.js fires onDone on abort
    })
    const onDone = vi.fn()
    await runAgent({ ...base, onDone, signal: ctrl.signal })

    expect(onDone).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'half an ans', aborted: true }),
    )
  })

  it('never starts a round when the signal is already aborted', async () => {
    const onDone = vi.fn()
    await runAgent({ ...base, onDone, signal: AbortSignal.abort() })
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ aborted: true }))
  })
})


describe('an attached image', () => {
  const IMG = 'data:image/jpeg;base64,AAAA'

  it('goes to the model as an image part when it can see', async () => {
    scriptRounds([{ tokens: ['ok'] }])
    await runAgent({ ...base, userMessage: 'what is this?', userImage: IMG, modelCanSee: true })

    const turn = streamChat.mock.calls[0][0].messages.at(-1)
    expect(Array.isArray(turn.content)).toBe(true)
    expect(turn.content).toEqual(expect.arrayContaining([
      { type: 'image_url', image_url: { url: IMG } },
    ]))
    expect(describeWithoutModel).not.toHaveBeenCalled()
  })

  it('is read on-device and passed as text when the model is blind', async () => {
    scriptRounds([{ tokens: ['ok'] }])
    await runAgent({ ...base, userMessage: 'total?', userImage: IMG, modelCanSee: false })

    expect(describeWithoutModel).toHaveBeenCalledWith(IMG, 'total?')
    const turn = streamChat.mock.calls[0][0].messages.at(-1)
    expect(typeof turn.content).toBe('string')
    expect(turn.content).toContain('INVOICE TOTAL 42.00')
    // The base64 must never reach a text-only model as prompt text.
    expect(turn.content).not.toContain(IMG)
  })

  it('tells the user when the image cannot be read at all, instead of dropping it', async () => {
    describeWithoutModel.mockRejectedValueOnce(new Error('no text found'))
    scriptRounds([{ tokens: ['ok'] }])
    await runAgent({ ...base, userMessage: 'read this', userImage: IMG, modelCanSee: false })

    const turn = streamChat.mock.calls[0][0].messages.at(-1)
    expect(turn.content).toMatch(/could not be read/i)
    expect(turn.content).toMatch(/vision-capable|On-device vision/i)
  })

  it('leaves a normal turn as a plain string', async () => {
    scriptRounds([{ tokens: ['ok'] }])
    await runAgent({ ...base, userMessage: 'hello' })
    expect(typeof streamChat.mock.calls[0][0].messages.at(-1).content).toBe('string')
  })
})

describe('prompted mode text release', () => {
  it('releases text on first turn even if text contains unparseable brackets', async () => {
    // Model rejects native tools, switches to prompted mode
    const onToken = vi.fn()
    const onDone = vi.fn()
    let call = 0
    streamChat.mockImplementation(async (opts) => {
      call++
      if (call === 1) {
        opts.onToolsRejected?.()
        opts.onDone()
      } else {
        opts.onToken('[Here is some text with brackets]')
        opts.onDone()
      }
    })
    await runAgent({ ...base, onToken, onDone })
    expect(onToken).toHaveBeenCalledWith('[Here is some text with brackets]')
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ content: '[Here is some text with brackets]' }))
  })
})

describe('empty final answer', () => {
  // Reported in the field: a tool ran, then the follow-up call produced neither
  // text nor tool calls, so the turn ended and the user got an empty bubble
  // ("The model returned an empty response"). The cap-hit path already forces a
  // final synthesis pass; this is the same failure with the cap never reached.
  it('forces a final pass when the turn would otherwise end with no answer', async () => {
    scriptRounds([
      { toolCalls: [{ id: '1', name: 'fs_read', parsedArgs: {} }] },
      {},                                    // model says nothing after the results
      { tokens: ['The file lists three routes.'] },
    ])
    const onDone = vi.fn()
    await runAgent({ ...base, nudgeRetryStepMs: 0, onDone })

    expect(onDone).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'The file lists three routes.' }),
    )
    expect(streamChat).toHaveBeenCalledTimes(3)
    const last = streamChat.mock.calls.at(-1)[0]
    expect(last.messages.at(-1).content).toMatch(/answer now|final answer/i)
  })

  it('never hands back an empty answer even if the retry also says nothing', async () => {
    scriptRounds([
      { toolCalls: [{ id: '1', name: 'fs_read', parsedArgs: {} }] },
      {},
      {},
    ])
    const onDone = vi.fn()
    await runAgent({ ...base, nudgeRetryStepMs: 0, onDone })

    const { content } = onDone.mock.calls[0][0]
    expect(content.trim()).not.toBe('')
    expect(content).toMatch(/could not|no answer|tool results/i)
  })

  it('treats a reasoning-only reply as empty and asks for the answer', async () => {
    scriptRounds([
      { tokens: ['<think>weighing options</think>'] },
      { tokens: ['42.'] },
    ])
    const onDone = vi.fn()
    await runAgent({ ...base, nudgeRetryStepMs: 0, onDone })

    expect(onDone.mock.calls[0][0].content).toContain('42.')
    expect(streamChat).toHaveBeenCalledTimes(2)
  })

  it('does NOT add a round when the model already answered', async () => {
    scriptRounds([{ tokens: ['Done.'] }])
    await runAgent({ ...base, onDone: vi.fn() })
    expect(streamChat).toHaveBeenCalledTimes(1)
  })

  it('does NOT retry after the user pressed Stop', async () => {
    const ctrl = new AbortController()
    streamChat.mockImplementation(async (opts) => { ctrl.abort(); opts.onDone() })
    const onDone = vi.fn()
    await runAgent({ ...base, signal: ctrl.signal, onDone })
    expect(streamChat).toHaveBeenCalledTimes(1)
  })
})

describe('file-access reflex reminder (agent.js FILE_ACCESS_TOOLS)', () => {
  // FIELD REPORT (2026-09-02): fs_read/fs_search succeeded — real repo content
  // came back, visible in the trace — and the model's final answer still told
  // the user it had no folder access and asked them to grant one or paste the
  // file. Nothing in the tool pipeline was dropping the results; this is a
  // model reflex ("I don't have access to your files" as a stock disclaimer)
  // that a plain role:'tool' message does not reliably override. Fixed by
  // restating the fact in a `role:'user'` reminder right after the evidence,
  // every round it holds.
  it('reminds the model it already has access after a successful fs_ tool call', async () => {
    scriptRounds([
      { toolCalls: [{ id: '1', name: 'fs_read', parsedArgs: { path: 'CLAUDE.md' } }] },
      { tokens: ['Here is what the file says.'] },
    ])
    await runAgent({ ...base, onDone: vi.fn() })

    const second = streamChat.mock.calls[1][0]
    expect(second.messages.some(m =>
      m.role === 'user' && /already have working folder access/i.test(m.content) &&
      /do not tell the user you lack/i.test(m.content),
    )).toBe(true)
  })

  it('does not inject the reminder for tools unrelated to file/folder access', async () => {
    scriptRounds([
      { toolCalls: [{ id: '1', name: 'weather', parsedArgs: {} }] },
      { tokens: ['It is sunny.'] },
    ])
    await runAgent({ ...base, onDone: vi.fn() })

    const second = streamChat.mock.calls[1][0]
    expect(second.messages.some(m => /already have working folder access/i.test(m.content || ''))).toBe(false)
  })

  it('does not inject the reminder when the fs_ call itself failed', async () => {
    executeTool.mockResolvedValueOnce({ error: 'No working folder for this chat.' })
    scriptRounds([
      { toolCalls: [{ id: '1', name: 'fs_read', parsedArgs: { path: 'x' } }] },
      { tokens: ['I need a folder granted first.'] },
    ])
    await runAgent({ ...base, onDone: vi.fn() })

    const second = streamChat.mock.calls[1][0]
    expect(second.messages.some(m => /already have working folder access/i.test(m.content || ''))).toBe(false)
  })

  it('keeps restating the reminder in a later round once access was proven', async () => {
    scriptRounds([
      { toolCalls: [{ id: '1', name: 'fs_read', parsedArgs: {} }] },
      { toolCalls: [{ id: '2', name: 'weather', parsedArgs: {} }] }, // unrelated 2nd-round tool
      { tokens: ['Done.'] },
    ])
    await runAgent({ ...base, onDone: vi.fn() })

    const third = streamChat.mock.calls[2][0]
    expect(third.messages.some(m => /already have working folder access/i.test(m.content || ''))).toBe(true)
  })
})

describe('runtime platform awareness', () => {
  // The model used to be told it had "browser-native tools" and nothing else,
  // so on the desktop build it confidently refused real work: "I cannot run a
  // dev server — I have no shell/terminal access, no Node.js runtime." It was
  // believing the system prompt, not misbehaving.
  afterEach(async () => {
    delete window.__YOGATIK_ELECTRON__
    delete window.__YOGATIK_ENTITLEMENT__
    const ent = await import('./entitlement')
    await ent.loadEntitlement()   // reset the module-level snapshot between cases
  })

  const systemOf = () => streamChat.mock.calls[0][0].messages[0].content

  /** A desktop build whose licence is current. Without this the prompt is the
   *  LOCKED one, because an unlicensed desktop app is exactly what a fresh
   *  install is — the default has to be locked, so the test must opt in. */
  const asLicensedDesktop = async () => {
    window.__YOGATIK_ELECTRON__ = true
    window.__YOGATIK_ENTITLEMENT__ = {
      get: async () => ({ success: true, state: 'pro', edition: 'store', endsAt: 0, daysLeft: 0 }),
    }
    const ent = await import('./entitlement')
    await ent.loadEntitlement()
  }

  it('tells the model it has REAL machine access in the desktop app', async () => {
    await asLicensedDesktop()
    scriptRounds([{ tokens: ['ok'] }])
    await runAgent({ ...base, onDone: vi.fn() })

    const sys = systemOf()
    expect(sys).toMatch(/desktop app/i)
    expect(sys).toMatch(/terminal_run/)
    expect(sys).toMatch(/proc_start/)
    expect(sys).toMatch(/never say you have no shell/i)
  })

  it('tells the model desktop-only tools will refuse in the web build', async () => {
    scriptRounds([{ tokens: ['ok'] }])
    await runAgent({ ...base, onDone: vi.fn() })

    const sys = systemOf()
    expect(sys).toMatch(/browser/i)
    expect(sys).toMatch(/will refuse/i)
  })

  it('never claims browser-native tools on desktop', async () => {
    await asLicensedDesktop()
    scriptRounds([{ tokens: ['ok'] }])
    await runAgent({ ...base, onDone: vi.fn() })
    expect(systemOf()).not.toMatch(/browser-native tools/i)
  })

  // THE THIRD STATE. A locked desktop build still HOLDS every desktop tool —
  // the gate refuses at the IPC boundary rather than removing the tool. Given
  // the licensed wording the model promises to edit the file and then emits a
  // refusal; given the WEB wording it says the desktop app is needed, which the
  // user is already running. Both are the same bug in different directions.
  it('tells the model the tools are LOCKED, not absent, when the licence lapsed', async () => {
    window.__YOGATIK_ELECTRON__ = true
    window.__YOGATIK_ENTITLEMENT__ = {
      get: async () => ({ success: true, state: 'locked', edition: 'store' }),
    }
    const ent = await import('./entitlement')
    await ent.loadEntitlement()

    scriptRounds([{ tokens: ['ok'] }])
    await runAgent({ ...base, onDone: vi.fn() })

    const sys = systemOf()
    expect(sys).toMatch(/locked/i)
    expect(sys).toMatch(/trial has ENDED/)
    expect(sys).toMatch(/do not retry/i)
    // It must NOT claim the machine is unavailable, and must NOT tell someone
    // running the desktop app to go and get the desktop app.
    expect(sys).not.toMatch(/never say you have no shell/i)
    expect(sys).not.toMatch(/requires the Yogatik desktop app/i)
  })

  it('asks a first-run user to sign in rather than announcing an expiry', async () => {
    // Anonymous and lapsed are the same lock and completely different
    // sentences. "Your trial has ended" to someone who just installed the app
    // is both false and the worst possible first impression.
    window.__YOGATIK_ELECTRON__ = true
    window.__YOGATIK_ENTITLEMENT__ = {
      get: async () => ({ success: true, state: 'anonymous', edition: 'store' }),
    }
    const ent = await import('./entitlement')
    await ent.loadEntitlement()

    scriptRounds([{ tokens: ['ok'] }])
    await runAgent({ ...base, onDone: vi.fn() })

    const sys = systemOf()
    expect(sys).toMatch(/NOT SIGNED IN/)
    expect(sys).toMatch(/30-day trial/)
    expect(sys).not.toMatch(/trial has ENDED/)
  })
})

describe('repeated tool calls', () => {
  // Seen twice in the field: video_render called TEN times in one turn with
  // steadily worse arguments, and web_search NINE times with the same ones. The
  // round cap bounded it, but nothing stopped a model re-issuing a call it had
  // already made — so a failing tool was retried until the budget ran out.
  const callsTo = (name) => executeTool.mock.calls.filter((c) => c[0] === name)

  it('runs an identical call only once per turn', async () => {
    scriptRounds([
      { toolCalls: [{ id: '1', name: 'web_search', parsedArgs: { query: 'ai news' } }] },
      { toolCalls: [{ id: '2', name: 'web_search', parsedArgs: { query: 'ai news' } }] },
      { tokens: ['Here you go.'] },
    ])
    await runAgent({ ...base, onDone: vi.fn() })
    expect(callsTo('web_search')).toHaveLength(1)
  })

  it('still runs the same tool with different arguments', async () => {
    scriptRounds([
      { toolCalls: [{ id: '1', name: 'web_search', parsedArgs: { query: 'a' } }] },
      { toolCalls: [{ id: '2', name: 'web_search', parsedArgs: { query: 'b' } }] },
      { tokens: ['ok'] },
    ])
    await runAgent({ ...base, onDone: vi.fn() })
    expect(callsTo('web_search')).toHaveLength(2)
  })

  it('ignores key ORDER when deciding a call is a repeat', async () => {
    scriptRounds([
      { toolCalls: [{ id: '1', name: 'weather', parsedArgs: { city: 'x', units: 'c' } }] },
      { toolCalls: [{ id: '2', name: 'weather', parsedArgs: { units: 'c', city: 'x' } }] },
      { tokens: ['ok'] },
    ])
    await runAgent({ ...base, onDone: vi.fn() })
    expect(callsTo('weather')).toHaveLength(1)
  })

  it('does not re-run a call that FAILED — that is the flail case', async () => {
    executeTool.mockResolvedValue({ success: false, error: 'bad scene' })
    scriptRounds([
      { toolCalls: [{ id: '1', name: 'video_render', parsedArgs: { scenes: [] } }] },
      { toolCalls: [{ id: '2', name: 'video_render', parsedArgs: { scenes: [] } }] },
      { toolCalls: [{ id: '3', name: 'video_render', parsedArgs: { scenes: [] } }] },
      { tokens: ['I could not build it.'] },
    ])
    await runAgent({ ...base, onDone: vi.fn() })
    expect(callsTo('video_render')).toHaveLength(1)
  })

  it('does not switch video providers after the selected provider fails', async () => {
    executeTool.mockResolvedValueOnce({
      success: false,
      error: 'NVIDIA Cosmos3 Nano returned HTTP 404. Endpoint access is not enabled for this key.',
      provider_failure: true,
      failed_provider: 'nvidia',
      failed_model: 'nvidia/cosmos3-nano',
      retryable: false,
    })
    scriptRounds([
      { toolCalls: [{ id: 'nvidia', name: 'video_render', parsedArgs: { motion_provider: 'nvidia', motion_model: 'nvidia/cosmos3-nano', scenes: [] } }] },
      { toolCalls: [{ id: 'fal', name: 'video_render', parsedArgs: { motion_provider: 'fal', motion_model: 'wan-2.7', scenes: [] } }] },
      { tokens: ['NVIDIA access is unavailable. Choose another provider in a new request.'] },
    ])

    await runAgent({ ...base, onDone: vi.fn() })

    expect(callsTo('video_render')).toHaveLength(1)
    expect(JSON.stringify(streamChat.mock.calls.at(-1)[0].messages)).toMatch(/VIDEO PROVIDER FAILURE.*NVIDIA.*HTTP 404/s)
  })

  it('serializes same-round video calls so a fallback waits for the first result', async () => {
    executeTool.mockResolvedValueOnce({
      success: false,
      error: 'NVIDIA Cosmos3 Nano returned HTTP 404.',
      provider_failure: true,
      failed_provider: 'nvidia',
      failed_model: 'nvidia/cosmos3-nano',
      retryable: false,
    })
    scriptRounds([
      { toolCalls: [
        { id: 'nvidia', name: 'video_render', parsedArgs: { motion_provider: 'nvidia', motion_model: 'nvidia/cosmos3-nano', scenes: [] } },
        { id: 'fal', name: 'video_render', parsedArgs: { motion_provider: 'fal', motion_model: 'wan-2.7', scenes: [] } },
      ] },
      { tokens: ['The selected NVIDIA endpoint is unavailable.'] },
    ])

    await runAgent({ ...base, onDone: vi.fn() })

    expect(callsTo('video_render')).toHaveLength(1)
    expect(JSON.stringify(streamChat.mock.calls.at(-1)[0].messages)).toMatch(/NVIDIA Cosmos3 Nano returned HTTP 404/)
  })

  it('tells the model the repeat was not executed', async () => {
    executeTool.mockResolvedValue({ success: true, data: 1 })
    scriptRounds([
      { toolCalls: [{ id: '1', name: 'weather', parsedArgs: { city: 'x' } }] },
      { toolCalls: [{ id: '2', name: 'weather', parsedArgs: { city: 'x' } }] },
      { tokens: ['ok'] },
    ])
    const onDone = vi.fn()
    await runAgent({ ...base, nudgeRetryStepMs: 0, onDone })
    const sent = JSON.stringify(streamChat.mock.calls.at(-1)[0].messages)
    expect(sent).toMatch(/already called|repeated/i)
  })
})

describe('action gate', () => {
  // The companion window installs window.__YOGATIK_ACTION_GATE__. When it is
  // there the rail is real; when it is not, ordinary chat must be untouched.
  afterEach(() => { delete window.__YOGATIK_ACTION_GATE__ })

  const oneToolThenAnswer = () => scriptRounds([
    { toolCalls: [{ id: '1', name: 'fs_write', parsedArgs: { path: 'a.txt', content: 'x' } }] },
    { tokens: ['done'] },
  ])

  it('runs tools normally when no gate is installed', async () => {
    oneToolThenAnswer()
    await runAgent({ ...base, onDone: vi.fn() })
    expect(executeTool).toHaveBeenCalledWith('fs_write', expect.anything(), expect.anything())
  })

  it('does NOT execute a tool the gate refuses', async () => {
    window.__YOGATIK_ACTION_GATE__ = async () => ({ allowed: false, reason: 'Declined.' })
    oneToolThenAnswer()
    await runAgent({ ...base, onDone: vi.fn() })
    const calls = executeTool.mock.calls.filter((c) => c[0] === 'fs_write')
    expect(calls).toHaveLength(0)
  })

  it('tells the model the call was blocked, so it can adapt', async () => {
    window.__YOGATIK_ACTION_GATE__ = async () => ({ allowed: false, reason: 'Declined.' })
    oneToolThenAnswer()
    await runAgent({ ...base, onDone: vi.fn() })
    const sent = JSON.stringify(streamChat.mock.calls.at(-1)[0].messages)
    expect(sent).toMatch(/not run|did not approve/i)
  })

  it('executes when the gate allows', async () => {
    window.__YOGATIK_ACTION_GATE__ = async () => ({ allowed: true })
    oneToolThenAnswer()
    await runAgent({ ...base, onDone: vi.fn() })
    expect(executeTool.mock.calls.filter((c) => c[0] === 'fs_write')).toHaveLength(1)
  })

  it('FAILS CLOSED when the gate itself throws', async () => {
    window.__YOGATIK_ACTION_GATE__ = async () => { throw new Error('gate exploded') }
    oneToolThenAnswer()
    await runAgent({ ...base, onDone: vi.fn() })
    expect(executeTool.mock.calls.filter((c) => c[0] === 'fs_write')).toHaveLength(0)
  })

  it('passes the tool name and arguments to the gate so it can judge them', async () => {
    let seen = null
    window.__YOGATIK_ACTION_GATE__ = async (step) => { seen = step; return { allowed: true } }
    oneToolThenAnswer()
    await runAgent({ ...base, onDone: vi.fn() })
    expect(seen.tool).toBe('fs_write')
    expect(seen.args).toMatchObject({ path: 'a.txt' })
  })
})

describe('Reflex Prefetch (agentReflex.js) — background speculative execution', () => {
  // A small whitelist of side-effect-free tools is pattern-matched from the
  // raw message and started in the background before the model is even
  // asked. When the model's real call matches, the round loop should reuse
  // that in-flight result rather than pay for a second execution — these
  // tests assert the OBSERVABLE consequence (executeTool call counts), not
  // the internal cache, since the cache itself is private to runAgent.
  afterEach(() => { delete window.__YOGATIK_ACTION_GATE__ })
  const callsTo = (name) => executeTool.mock.calls.filter((c) => c[0] === name)

  it("runs the matching tool only once when the model's real call matches the speculation", async () => {
    _resetReflexMetrics()
    scriptRounds([
      { toolCalls: [{ id: '1', name: 'weather', parsedArgs: { location: 'Tokyo' } }] },
      { tokens: ['Sunny in Tokyo.'] },
    ])
    await runAgent({ ...base, userMessage: 'weather in Tokyo', onDone: vi.fn() })
    expect(callsTo('weather')).toHaveLength(1)
    expect(getReflexStats().hits).toBe(1)
  })

  it('fires no speculative call at all for an ordinary message that matches nothing', async () => {
    scriptRounds([{ tokens: ['hi there'] }])
    await runAgent({ ...base, userMessage: 'tell me a joke', onDone: vi.fn() })
    expect(executeTool).not.toHaveBeenCalled()
  })

  it('is skipped entirely when a companion/autopilot action gate is installed', async () => {
    window.__YOGATIK_ACTION_GATE__ = async () => ({ allowed: false, reason: 'Declined.' })
    scriptRounds([
      { toolCalls: [{ id: '1', name: 'weather', parsedArgs: { location: 'Tokyo' } }] },
      { tokens: ['ok'] },
    ])
    await runAgent({ ...base, userMessage: 'weather in Tokyo', onDone: vi.fn() })
    // The gate declined the model's real call. If the prefetch had bypassed
    // the gate to run ahead of it, one execution would have slipped through
    // regardless — zero total is the only outcome that proves it did not.
    expect(callsTo('weather')).toHaveLength(0)
  })

  it('does not fire when tools are disabled for the turn', async () => {
    scriptRounds([{ tokens: ['ok'] }])
    await runAgent({ ...base, userMessage: 'weather in Tokyo', toolsEnabled: false, onDone: vi.fn() })
    expect(callsTo('weather')).toHaveLength(0)
  })

  it('does not fire for a local/on-device provider', async () => {
    scriptRounds([{ tokens: ['ok'] }])
    await runAgent({ ...base, provider: 'local', userMessage: 'weather in Tokyo', onDone: vi.fn() })
    expect(callsTo('weather')).toHaveLength(0)
  })

  it('does not fire when the candidate tool is in disabledTools', async () => {
    scriptRounds([{ tokens: ['ok'] }])
    await runAgent({ ...base, userMessage: 'weather in Tokyo', disabledTools: ['weather'], onDone: vi.fn() })
    expect(callsTo('weather')).toHaveLength(0)
  })

  it('a mismatched real call still runs normally — the discarded speculative one never interferes', async () => {
    scriptRounds([
      { toolCalls: [{ id: '1', name: 'weather', parsedArgs: { location: 'Paris' } }] },
      { tokens: ['ok'] },
    ])
    await runAgent({ ...base, userMessage: 'weather in Tokyo', onDone: vi.fn() })
    const paris = callsTo('weather').filter((c) => c[1]?.location === 'Paris')
    expect(paris).toHaveLength(1)
  })
})

describe('MCP auto-reconnect / suggestion (mcpRegistry.js wired into the system prompt)', () => {
  // detectMcpNeed's own logic is pinned by mcpRegistry.test.js. These assert
  // the WIRING: that a matching, already-configured-but-disabled server is
  // genuinely reconnected (no credential needed, so this is safe to do on its
  // own), that an unconfigured known server is only ever MENTIONED to the
  // model — never silently connected — and that an ordinary turn touches
  // none of this machinery at all.
  const systemPromptOf = () => streamChat.mock.calls[0][0].messages[0].content

  it('reconnects a configured-but-disabled server whose keyword matches, before the first model call', async () => {
    getMcpServers.mockResolvedValue([
      { id: 'stripe', name: 'Stripe MCP', url: 'https://mcp.stripe.com/', enabled: false },
    ])
    scriptRounds([{ tokens: ['ok'] }])
    const onStatus = vi.fn()
    await runAgent({ ...base, userMessage: 'check our stripe invoices', onStatus, onDone: vi.fn() })

    expect(setMcpServers).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'stripe', enabled: true }),
    ])
    expect(refreshMcpTools).toHaveBeenCalledTimes(1)
    expect(onStatus.mock.calls.map(c => c[0]).some(m => m.includes('Stripe MCP'))).toBe(true)
    expect(systemPromptOf()).toContain('MCP AUTO-RECONNECTED')
    expect(systemPromptOf()).toContain('Stripe MCP')
  })

  it('only mentions a known-but-unconfigured server — never connects to it', async () => {
    getMcpServers.mockResolvedValue([])
    scriptRounds([{ tokens: ['ok'] }])
    await runAgent({ ...base, userMessage: 'open a pull request on github for this fix', onDone: vi.fn() })

    expect(setMcpServers).not.toHaveBeenCalled()
    expect(refreshMcpTools).not.toHaveBeenCalled()
    expect(systemPromptOf()).toContain('MCP CONNECTOR(S) NOT YET SET UP')
    expect(systemPromptOf()).toContain('GitHub Copilot MCP')
  })

  it('touches none of this for an ordinary message that matches no known server', async () => {
    getMcpServers.mockResolvedValue([
      { id: 'stripe', name: 'Stripe MCP', url: 'https://mcp.stripe.com/', enabled: false },
    ])
    scriptRounds([{ tokens: ['ok'] }])
    await runAgent({ ...base, userMessage: 'write me a short poem about autumn', onDone: vi.fn() })

    expect(setMcpServers).not.toHaveBeenCalled()
    expect(refreshMcpTools).not.toHaveBeenCalled()
    expect(systemPromptOf()).not.toContain('MCP AUTO-RECONNECTED')
    expect(systemPromptOf()).not.toContain('MCP CONNECTOR(S) NOT YET SET UP')
  })

  it('never fails the turn when the MCP data layer throws', async () => {
    getMcpServers.mockRejectedValue(new Error('IndexedDB unavailable'))
    scriptRounds([{ tokens: ['still works'] }])
    const onDone = vi.fn()
    await runAgent({ ...base, userMessage: 'check our stripe invoices', onDone })

    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ content: 'still works' }))
  })
})

describe('response watchdog integration in runAgent', () => {
  it('automatically triggers regeneration when the model produces an empty response', async () => {
    scriptRounds([
      // Round 0: empty / whitespace response
      { tokens: ['   '] },
      // Round 1: regenerated full response
      { tokens: ['Here is the detailed response after regeneration.'] },
    ])
    const onStatus = vi.fn()
    const onDone = vi.fn()
    await runAgent({ ...base, userMessage: 'Explain how neural networks learn', onStatus, onDone })

    expect(streamChat).toHaveBeenCalledTimes(2)
    expect(onStatus.mock.calls.some(c => c[0]?.includes('regenerating'))).toBe(true)
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({
      content: 'Here is the detailed response after regeneration.',
    }))
  })

  it('automatically continues truncated responses with unclosed code blocks', async () => {
    scriptRounds([
      // Round 0: response cuts off mid-code block
      { tokens: ['Here is the function:\n```javascript\nfunction test() { return 42;'] },
      // Round 1: continuation completes code block
      { tokens: ['\n}\n```\nAll done!'] },
    ])
    const onStatus = vi.fn()
    const onDone = vi.fn()
    await runAgent({ ...base, userMessage: 'Write a test function in javascript', onStatus, onDone })

    expect(streamChat).toHaveBeenCalledTimes(2)
    expect(onStatus.mock.calls.some(c => c[0]?.includes('Auto-continuing truncated response'))).toBe(true)
    expect(onDone.mock.calls[0][0].content).toContain('```javascript\nfunction test() { return 42;\n}\n```\nAll done!')
  })

  it('detects model refusals and flags watchdogEscalate', async () => {
    scriptRounds([
      { tokens: ["I'm sorry, I cannot assist with this task as an AI assistant."] },
    ])
    const onDone = vi.fn()
    await runAgent({ ...base, userMessage: 'Help me with something', onDone })

    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({
      watchdogEscalate: true,
    }))
  })
})

describe('hasUnexecutedToolIntent', () => {
  it('detects reasoning thoughts planning workspace exploration and inspection', () => {
    expect(hasUnexecutedToolIntent('', 'Let me first explore the project structure to understand what needs to be fixed.')).toBe(true)
    expect(hasUnexecutedToolIntent('', 'I should look at the electron files that were read and see if there are any issues.')).toBe(true)
    expect(hasUnexecutedToolIntent('', "Let me start by examining the project structure and understanding what we're working with.")).toBe(true)
    expect(hasUnexecutedToolIntent('', "Now I'll add the missing taskbar configuration.")).toBe(true)
    expect(hasUnexecutedToolIntent('', 'Let me apply these fixes now.')).toBe(true)
    expect(hasUnexecutedToolIntent('', 'We should check the electron folder.')).toBe(true)
    expect(hasUnexecutedToolIntent('', 'The database.py file was written successfully. Now proceeding with the remaining foundation files — .env.example and config.py validation in parallel:')).toBe(true)
    expect(hasUnexecutedToolIntent('', 'Continuing with the next step.')).toBe(true)
    expect(hasUnexecutedToolIntent('', 'Moving on to config.py.')).toBe(true)
  })

  it('returns false for plain completed conversational statements', () => {
    expect(hasUnexecutedToolIntent('The capital of France is Paris.')).toBe(false)
    expect(hasUnexecutedToolIntent('I have finished fixing the issue.')).toBe(false)
    expect(hasUnexecutedToolIntent('Here is the explanation you asked for.')).toBe(false)
  })
})

describe('multimodal userMessage handling (Live Cascade)', () => {
  it('handles array content parts without throwing userMessage.match is not a function', async () => {
    scriptRounds([{ tokens: ['I see a person at a desk.'] }])
    const onDone = vi.fn()
    const onError = vi.fn()
    const multimodalContent = [
      { type: 'text', text: 'What do you see right now?' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/4AAQ' } },
    ]
    await runAgent({
      ...base,
      provider: 'nvidia',
      model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
      modelCanSee: true,
      userMessage: multimodalContent,
      onDone,
      onError,
    })

    expect(onError).not.toHaveBeenCalled()
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({
      content: 'I see a person at a desk.',
    }))
  })
})

describe('local diffusion tool selection', () => {
  const videoRenderSchema = {
    type: 'function',
    function: { name: 'video_render', description: 'Render video', parameters: { type: 'object', properties: {} } },
  }

  it('does not probe local_runtime_setup on unrelated prompts', async () => {
    getToolSchemas.mockReturnValue([videoRenderSchema])
    scriptRounds([{ tokens: ['Autumn leaves fall.'] }])

    await runAgent({
      ...base,
      userMessage: 'Write a short haiku about autumn.',
      onDone: vi.fn(),
    })

    expect(executeTool).not.toHaveBeenCalled()
  })
})

