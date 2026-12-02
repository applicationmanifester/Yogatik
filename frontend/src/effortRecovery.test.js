import { describe, it, expect } from 'vitest'
import {
  budgetFor,
  effortPatchFor,
  budgetLadder,
  ALWAYS_THINKING_FACTOR,
  MIN_EFFORT_BUDGET,
} from './effort'
import {
  canRecoverReasoningOnly,
  buildRecoveryMessages,
  buildLengthContinuationMessages,
  RECOVERY_DEFAULTS,
} from './recovery'

describe('effort', () => {
  it('doubles budget rungs when canDisableThinking is false', () => {
    const model = { reasoning: true, canDisableThinking: false, maxOutput: 32768 }
    expect(budgetFor('light', model)).toBe(2048 * ALWAYS_THINKING_FACTOR)
    expect(budgetFor('balanced', model)).toBe(8192 * ALWAYS_THINKING_FACTOR)
    expect(budgetFor('deep', model)).toBe(32768)
  })

  it('emits reasoning_effort patch for models with declared effort menu', () => {
    const model = { efforts: ['low', 'medium', 'high'], effortDefault: 'medium', maxOutput: 16384 }
    expect(effortPatchFor('high', model)).toEqual({ reasoning_effort: 'high' })
    expect(effortPatchFor('unknown', model)).toEqual({ reasoning_effort: 'medium' })
    expect(budgetFor('low', model)).toBe(16384)
  })

  it('enforces MIN_EFFORT_BUDGET floor and builds ladder', () => {
    const model = { reasoning: true, maxOutput: 256 }
    expect(budgetFor('light', model)).toBe(MIN_EFFORT_BUDGET)
    expect(budgetLadder({ reasoning: true, maxOutput: 16384 })).toHaveLength(3)
  })
})

describe('recovery', () => {
  it('recovers only on reasoning-only outcomes with no text and no tool calls', () => {
    expect(canRecoverReasoningOnly({ sawReasoning: true, sawText: false, sawToolCall: false, reasoningText: 'step 1' })).toBe(true)
    expect(canRecoverReasoningOnly({ sawReasoning: true, sawText: true, sawToolCall: false, reasoningText: 'step 1' })).toBe(false)
    expect(canRecoverReasoningOnly({ sawReasoning: true, sawText: false, sawToolCall: true, reasoningText: 'step 1' })).toBe(false)
    expect(canRecoverReasoningOnly({ sawReasoning: true, sawText: false, sawToolCall: false, reasoningText: '   ' })).toBe(false)
    expect(canRecoverReasoningOnly({ sawReasoning: true, sawText: false, sawToolCall: false, reasoningText: 'x' }, RECOVERY_DEFAULTS, 9_999_999)).toBe(false)
  })

  it('builds bounded checkpoint recovery and length continuation messages', () => {
    const msgs = [{ role: 'user', content: 'Solve X' }]
    const rec = buildRecoveryMessages(msgs, 'A'.repeat(200), 50)
    expect(rec).toHaveLength(2)
    expect(rec[1].content).toContain('Interrupted analysis checkpoint:')
    expect(rec[1].content).toContain('A'.repeat(50))
    expect(rec[1].content).not.toContain('A'.repeat(51))

    const cont = buildLengthContinuationMessages(msgs, 'Partial answer')
    expect(cont).toHaveLength(3)
    expect(cont[1]).toEqual({ role: 'assistant', content: 'Partial answer' })
  })
})
