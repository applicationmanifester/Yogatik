import { describe, it, expect } from 'vitest'
import {
  estimateTokens,
  detectProviderSwitch,
  buildPortableHandoff,
  listPromptStashes,
  stashPrompt,
  popPromptStash,
  removePromptStash,
  normalizeContextChip,
  formatContextChipsBlock,
} from './portableHandoff'

describe('portableHandoff', () => {
  it('detects mid-thread provider switch only when prior messages exist', () => {
    expect(detectProviderSwitch({ messages: [], provider: 'openai' }, 'anthropic').switched).toBe(false)
    const sw = detectProviderSwitch({ messages: [{ role: 'user', content: 'hi' }], provider: 'openai', model: 'gpt-4o' }, 'anthropic', 'claude-3-7-sonnet')
    expect(sw.switched).toBe(true)
    expect(sw.fromProvider).toBe('openai')
    expect(sw.toProvider).toBe('anthropic')
  })

  it('budgets history to token cap while retaining first request and latest turns', () => {
    const msgs = Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: i === 0 ? 'INITIAL_GOAL: Fix auth race condition' : `Turn ${i} body ` + 'x'.repeat(900),
    }))
    const res = buildPortableHandoff(msgs, { maxTokens: 1024, fromProvider: 'openai', toProvider: 'anthropic' })
    expect(res.handoffBlock).toContain('INITIAL_GOAL')
    expect(res.handoffBlock).toContain('Turn 11 body')
    expect(res.omittedCount).toBeGreaterThan(0)
    expect(res.handoffBlock).toContain('omitted to fit 1024 token handoff budget')
    expect(estimateTokens(res.handoffBlock)).toBeLessThanOrEqual(1150)
  })

  it('strips inline base64 images from handoff summary', () => {
    const res = buildPortableHandoff([
      { role: 'user', content: `See data:image/png;base64,${'A'.repeat(200)} please check` },
    ])
    expect(res.handoffBlock).toContain('[inline image omitted]')
    expect(res.handoffBlock).not.toContain('A'.repeat(100))
  })

  it('normalizes and formats diff comments, browser elements, and window SnapShots into composer chips', () => {
    const chips = [
      normalizeContextChip({ type: 'review-comment', filePath: 'src/App.jsx', startLine: 42, endLine: 45, comment: 'Handle null conv' }),
      normalizeContextChip({ type: 'browser-element', selector: 'button.submit', url: 'http://localhost:3000', snippet: '<button>Submit</button>' }),
      normalizeContextChip({ type: 'window-snapshot', appName: 'Code', windowTitle: 'main.cjs', snippet: 'Electron 43' }),
    ]
    const formatted = formatContextChipsBlock(chips)
    expect(formatted).toContain('Review Comment #1: src/App.jsx:L42-45')
    expect(formatted).toContain('Handle null conv')
    expect(formatted).toContain('Picked Browser Element #2 @ http://localhost:3000')
    expect(formatted).toContain('Desktop Window SnapShot #3: Code')
  })

  it('stashes and pops prompts cleanly', () => {
    const key = 'test_chat_stash'
    for (const item of listPromptStashes(key)) removePromptStash(key, item.id)
    stashPrompt(key, 'Draft refactor plan step 1')
    expect(listPromptStashes(key)).toHaveLength(1)
    const popped = popPromptStash(key)
    expect(popped.item?.text).toBe('Draft refactor plan step 1')
    expect(listPromptStashes(key)).toHaveLength(0)
  })
})
