import { describe, it, expect, beforeEach } from 'vitest'
import {
  comboId,
  normalizeCombos,
  buildComboCatalog,
  comboChain,
  resetRotation,
} from './combos'
import { classifyFailure, FAILURE_KIND, FAILURE_SCOPE } from './resilientTransport'

describe('combos', () => {
  beforeEach(() => resetRotation())

  const catalog = [
    { id: 'groq/llama-3.3-70b', provider: 'groq', contextWindow: 128000, maxOutput: 8192, vision: false, reasoning: false },
    { id: 'gemini/gemini-2.5-flash', provider: 'gemini', contextWindow: 1000000, maxOutput: 32768, vision: true, reasoning: true },
  ]

  it('normalizes combo definitions and intersects capacities', () => {
    const combos = normalizeCombos([
      { name: 'Fast Chain', models: ['groq/llama-3.3-70b', 'gemini/gemini-2.5-flash'], strategy: 'round-robin', stickyLimit: 2 },
    ])
    expect(combos).toHaveLength(1)
    expect(combos[0].id).toBe(comboId('Fast Chain'))

    const virtual = buildComboCatalog(combos, catalog)
    expect(virtual).toHaveLength(1)
    expect(virtual[0].contextWindow).toBe(128000)
    expect(virtual[0].maxOutput).toBe(8192)
    expect(virtual[0].vision).toBe(true)
    expect(virtual[0].reasoning).toBe(true)
  })

  it('rotates round-robin combos after stickyLimit turns and drops cycles', () => {
    const combos = normalizeCombos([
      { name: 'RR', models: ['groq/llama-3.3-70b', 'gemini/gemini-2.5-flash'], strategy: 'round-robin', stickyLimit: 2 },
      { name: 'CycleA', models: ['combo:cycleb'] },
      { name: 'CycleB', models: ['combo:cyclea'] },
    ])
    const virtual = buildComboCatalog(combos, catalog)
    expect(virtual.map(v => v.id)).toEqual(['combo:rr'])

    expect(comboChain(virtual[0], catalog).map(m => m.id)).toEqual(['groq/llama-3.3-70b', 'gemini/gemini-2.5-flash'])
    expect(comboChain(virtual[0], catalog).map(m => m.id)).toEqual(['groq/llama-3.3-70b', 'gemini/gemini-2.5-flash'])
    expect(comboChain(virtual[0], catalog).map(m => m.id)).toEqual(['gemini/gemini-2.5-flash', 'groq/llama-3.3-70b'])
  })
})

describe('classifyFailure', () => {
  it('separates request, account, provider, and transient scopes', () => {
    expect(classifyFailure({ status: 401, message: 'invalid_api_key' })).toMatchObject({
      kind: FAILURE_KIND.AUTH,
      scope: FAILURE_SCOPE.ACCOUNT,
      retryable: false,
    })
    expect(classifyFailure({ status: 400, message: 'maximum context length exceeded' })).toMatchObject({
      kind: FAILURE_KIND.CONTEXT_WINDOW,
      scope: FAILURE_SCOPE.REQUEST,
      retryable: false,
    })
    expect(classifyFailure({ status: 429, message: 'rate limit' })).toMatchObject({
      kind: FAILURE_KIND.RATE_LIMIT,
      scope: FAILURE_SCOPE.ACCOUNT,
      retryable: true,
    })
    expect(classifyFailure({ status: 503, message: 'overloaded' })).toMatchObject({
      kind: FAILURE_KIND.OVERLOADED,
      scope: FAILURE_SCOPE.PROVIDER,
      retryable: true,
    })
  })
})
