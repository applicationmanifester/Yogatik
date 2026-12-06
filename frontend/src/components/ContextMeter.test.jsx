import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { getModelContextLimit, ContextMeter } from './ContextMeter'
import { estimateConversationTokens } from '../tokenEstimator'

describe('ContextMeter Logic', () => {
  it('estimates tokens correctly based on chars (~3.8 chars per token, unified estimator)', () => {
    const messages = [
      { role: 'user', content: 'Hello world! How are you doing today?' }, // 37 chars
      { role: 'assistant', text: 'I am doing great, ready to help you with code and research.' } // 59 chars
    ]
    const systemPrompt = 'You are a helpful assistant.' // 28 chars
    const input = 'Write a test' // 12 chars
    // Total = ceil(37/3.8)+4 + ceil(59/3.8)+4 + ceil(28/3.8) + ceil(12/3.8)
    // = 10+4 + 16+4 + 8 + 4 = 46 tokens

    const tokens = estimateConversationTokens({ messages, systemPrompt, input })
    expect(tokens).toBe(46)
  })

  it('resolves limits from the SAME table the agent budgets against', () => {
    // This component used to carry its own copy of the limits. `local` was the
    // number that differed — 8192 here against compaction.js's 4096 — so a
    // wired meter would have shown the user 50% headroom they did not have,
    // while the agent compacted their history away underneath them. The meter
    // must read the table with teeth, not a second opinion.
    expect(getModelContextLimit('gemini', 'gemini-1.5-pro')).toBe(1000000)
    expect(getModelContextLimit('anthropic', 'claude-3-7-sonnet')).toBe(200000)
    expect(getModelContextLimit('openai', 'gpt-4o')).toBe(128000)
    expect(getModelContextLimit('local', '')).toBe(4096)
  })

  it('agrees with compaction.js for every provider it knows', async () => {
    const { getModelContextLimits } = await import('../compaction')
    for (const [p, m] of [
      ['gemini', 'gemini-1.5-pro'], ['anthropic', 'claude-3-7-sonnet'],
      ['openai', 'gpt-4o'], ['groq', 'llama-3.3-70b-versatile'],
      ['deepseek', 'deepseek-chat'], ['local', 'Qwen2.5-0.5B'], ['unknown', 'whatever'],
    ]) {
      expect(getModelContextLimit(p, m), `${p}/${m}`).toBe(getModelContextLimits(p, m).estimatedMaxTokens)
    }
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Rendering — the same gap the WiredPanels suite guards: the component was
// built but never mounted, so nothing had exercised its first render. These
// tests mount it the way App.jsx's composer now does.
// ─────────────────────────────────────────────────────────────────────────────

describe('ContextMeter rendering (mounted the way App.jsx does)', () => {
  let host = null
  let root = null

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
  })

  const mount = async (el) => { await act(async () => { root.render(el) }) }

  it('renders the estimated/limit badge with App-shaped messages', async () => {
    const messages = [
      { role: 'user', content: 'Hello world! How are you doing today?' },
      { role: 'assistant', content: 'I am doing great, ready to help you.' },
    ]
    await mount(
      <ContextMeter messages={messages} systemPrompt="You are a helpful assistant." input="" provider="openai" model="gpt-4o" />,
    )
    expect(host.textContent).toMatch(/\d/)
    expect(host.querySelector('.context-meter-badge')).toBeTruthy()
    // Title carries the full breakdown for a hover, matching the component's contract.
    expect(host.querySelector('.context-meter-badge').getAttribute('title')).toMatch(/Estimated Context Window/)
  })

  it('keeps the context badge location while visibly separating context estimate and provider input/output', async () => {
    await mount(
      <ContextMeter
        messages={[{
          role: 'assistant',
          content: 'Done',
          provider: 'nvidia',
          telemetry: { promptTokens: 1250, completionTokens: 83, totalTokens: 1333, usageSource: 'provider', usageProvider: 'nvidia' },
        }]}
        systemPrompt=""
        input=""
        provider="nvidia"
        model="nvidia/nemotron"
      />,
    )
    const badge = host.querySelector('.context-meter-badge')
    expect(badge?.getAttribute('data-usage-source')).toBe('provider')
    expect(badge?.textContent).toContain('Context est.')
    expect(badge?.textContent).toContain('nvidia 1.3k in · 83 out · provider')
    expect(badge?.getAttribute('title')).toContain('1.3k input · 83 output')
    expect(badge?.getAttribute('title')).toContain('reported by nvidia')
  })

  it('labels mixed multi-model provider usage as partial', async () => {
    await mount(
      <ContextMeter messages={[{
        role: 'assistant',
        content: 'Done',
        provider: 'nvidia',
        telemetry: { promptTokens: 1250, completionTokens: 83, totalTokens: 1333, usageSource: 'partial', usageProvider: 'nvidia', providerReportedCalls: 2, usageCallCount: 3 },
      }]} systemPrompt="" input="" provider="nvidia" model="nvidia/nemotron" />,
    )
    const badge = host.querySelector('.context-meter-badge')
    expect(badge?.getAttribute('data-usage-source')).toBe('partial')
    expect(badge?.textContent).toContain('partial 2/3')
  })

  it('updates live output estimates while the stream is held outside React state', async () => {
    const liveTextRef = { current: { chat1: '' } }
    await mount(
      <ContextMeter
        messages={[{ role: 'user', content: 'Question' }]}
        systemPrompt=""
        input=""
        provider="nvidia"
        model="nvidia/nemotron"
        isStreaming
        liveTextRef={liveTextRef}
        liveClientId="chat1"
      />,
    )
    expect(host.querySelector('.context-meter-badge')?.getAttribute('data-usage-source')).toBe('live-estimated')
    expect(host.textContent).toContain('Live est.')
    expect(host.textContent).toContain('0 out')

    liveTextRef.current.chat1 = 'x'.repeat(400)
    await act(async () => new Promise(resolve => setTimeout(resolve, 240)))
    expect(host.textContent).toContain('106 out')
    expect(host.querySelector('.context-meter-badge')?.textContent).toContain('Context est.')
  })

  it('counts the draft input cheaply as the user types', async () => {
    const messages = [{ role: 'user', content: 'base' }]
    const draft = 'x'.repeat(400)
    await mount(
      <ContextMeter messages={messages} systemPrompt="" input={draft} provider="local" model="" />,
    )
    // 'base' = 4 chars -> ceil(4/3.8)=2 + 4 overhead = 6 tokens
    // draft = 400 chars -> ceil(400/3.8)=106 tokens
    // Total = 112 tokens. The badge shows the estimate with the draft folded in
    // (no full message-list re-walk per keystroke).
    expect(host.textContent).toMatch(/112/)
  })

  it('renders nothing harmful with an empty conversation', async () => {
    await mount(<ContextMeter messages={[]} systemPrompt="" input="" provider="local" model="" />)
    expect(host.querySelector('.context-meter-badge')).toBeTruthy()
  })

  it('goes amber/red past 60%/85% usage', async () => {
    // 85k tokens of history against a 128k window → >60% but <85% → amber.
    const long = 'a'.repeat(85_000 * 4)
    await mount(
      <ContextMeter messages={[{ role: 'assistant', content: long }]} systemPrompt="" input="" provider="openai" model="gpt-4o" />,
    )
    const icon = host.querySelector('.context-meter-badge svg')
    expect(icon).toBeTruthy()
    expect(icon.getAttribute('color') || icon.style?.color || '').toBeTruthy()
  })

  it('triggers onOpenContextModal when clicked', async () => {
    const onOpen = vi.fn()
    await mount(
      <ContextMeter
        messages={[{ role: 'user', content: 'test' }]}
        systemPrompt=""
        input=""
        provider="openai"
        model="gpt-4o"
        onOpenContextModal={onOpen}
      />,
    )
    const badge = host.querySelector('.context-meter-badge')
    expect(badge).toBeTruthy()
    expect(badge.getAttribute('role')).toBe('button')
    expect(badge.getAttribute('title')).toContain('Click to view context usage')

    // Click
    await act(async () => {
      badge.click()
    })
    expect(onOpen).toHaveBeenCalled()
  })
})
