import { describe, it, expect, vi } from 'vitest'
import {
  COGNITIVE_LENSES,
  normalizePersonaKind,
  assessCognitiveComplexity,
  selectCognitiveLenses,
  shiftPerspective,
  buildDeepReasoningDirective,
  summarizeToolsForCritique,
  parseCritiqueVerdict,
  runAdversarialCritique,
  recordTurnLearning,
} from './cognitivePipeline'
import { getCriticModel } from './smartRouter'
import { runCognitiveEval } from './evalHarness'

describe('cognitivePipeline', () => {
  describe('assessCognitiveComplexity', () => {
    it('classifies greetings and short speed queries as fast with no critique', () => {
      const res = assessCognitiveComplexity('hello!')
      expect(res.level).toBe('fast')
      expect(res.shouldPlan).toBe(false)
      expect(res.shouldCritique).toBe(false)
    })

    it('classifies multi-step architecture/debug queries as deep with critique enabled', () => {
      const res = assessCognitiveComplexity(
        'Design a distributed cache architecture, compare LRU vs LFU trade-offs, and debug potential race conditions.',
      )
      expect(res.level).toBe('deep')
      expect(res.shouldPlan).toBe(true)
      expect(res.shouldCritique).toBe(true)
    })

    it('disables adversarial critique for local providers even on deep queries', () => {
      const res = assessCognitiveComplexity(
        'Refactor and optimize this sorting algorithm step by step.',
        { isLocalProvider: true },
      )
      expect(res.level).toBe('deep')
      expect(res.shouldPlan).toBe(true)
      expect(res.shouldCritique).toBe(false)
    })

    it('respects adaptiveEnabled: false', () => {
      const res = assessCognitiveComplexity('Design an architecture and compare trade-offs', {
        adaptiveEnabled: false,
      })
      expect(res.level).toBe('standard')
      expect(res.shouldCritique).toBe(false)
    })
  })

  describe('buildDeepReasoningDirective', () => {
    it('returns empty string for fast and standard levels', () => {
      expect(buildDeepReasoningDirective({ level: 'fast' })).toBe('')
      expect(buildDeepReasoningDirective({ level: 'standard' })).toBe('')
    })

    it('returns tool-first directive with multi-lens framing on deep turns', () => {
      const lenses = selectCognitiveLenses('Refactor this distributed cache', { taskType: 'code', level: 'deep' })
      const dir = buildDeepReasoningDirective({ level: 'deep', taskType: 'code', hasTools: true, lenses })
      expect(dir).toContain('MULTI-LENS DEEP REASONING')
      expect(dir).toContain('VERIFY WITH TOOLS FIRST')
      expect(dir).toContain(lenses[0].label)
    })
  })

  describe('Multi-Lens Perspective Engine', () => {
    it('returns empty lenses for fast/standard turns and 2-3 lenses for deep turns', () => {
      expect(selectCognitiveLenses('hello', { level: 'fast' })).toEqual([])
      const lenses = selectCognitiveLenses('Design a novel distributed consensus algorithm from scratch', {
        taskType: 'reasoning',
        level: 'deep',
      })
      expect(lenses.length).toBeGreaterThanOrEqual(2)
      expect(lenses.length).toBeLessThanOrEqual(3)
      const ids = lenses.map(l => l.id)
      expect(ids).toContain('systems')
      expect(ids).toContain('analogical')
    })

    it('shifts to an unvisited contrasting lens on stagnation', () => {
      const shift = shiftPerspective({
        visitedLensIds: ['first_principles', 'inversion'],
        taskType: 'code',
        failureReason: 'Test suite still failing',
      })
      expect(shift.nextLens).toBeDefined()
      expect(COGNITIVE_LENSES[shift.nextLens.id]).toBeDefined()
      expect(['first_principles', 'inversion']).not.toContain(shift.nextLens.id)
      expect(shift.directive).toContain('PERSPECTIVE SHIFT TRIGGERED')
      expect(shift.directive).toContain('Test suite still failing')
    })

    it('adapts lens selection and complexity to active persona', () => {
      expect(normalizePersonaKind('You are a sharp data and business analyst.')).toBe('analyst')
      const concise = assessCognitiveComplexity('Compare REST vs GraphQL', {
        persona: 'Answer questions directly, accurately, and concisely with minimal fluff.',
      })
      expect(concise.level).toBe('standard')

      const analystLenses = selectCognitiveLenses('Compare market entry trade-offs', {
        level: 'deep',
        persona: 'You are a sharp data and business analyst. Structure reasoning with clear metrics, tradeoffs, and insights.',
      })
      expect(analystLenses.map(l => l.id)).toEqual(['systems', 'inversion', 'falsification'])
    })
  })

  describe('parseCritiqueVerdict & runAdversarialCritique', () => {
    it('parses valid JSON critique with issues and revisedAnswer', () => {
      const parsed = parseCritiqueVerdict(
        '```json\n{"passed": false, "issues": ["Missed null check"], "revisedAnswer": "Fixed answer"}\n```',
      )
      expect(parsed.passed).toBe(false)
      expect(parsed.issues).toEqual(['Missed null check'])
      expect(parsed.revisedAnswer).toBe('Fixed answer')
    })

    it('gracefully passes when critique output is malformed', () => {
      const parsed = parseCritiqueVerdict('not json at all')
      expect(parsed.passed).toBe(true)
      expect(parsed.issues).toEqual([])
    })

    it('invokes chatComplete and returns parsed verdict', async () => {
      const chatComplete = vi.fn().mockResolvedValue({
        choices: [
          {
            message: {
              content: JSON.stringify({
                passed: false,
                issues: ['Unverified claim'],
                revisedAnswer: 'Verified and corrected answer.',
              }),
            },
          },
        ],
      })

      const result = await runAdversarialCritique({
        draft: 'A sufficiently long draft response that needs verification against the tool output and constraints.',
        userText: 'Verify the build status',
        toolResults: { t1: { name: 'terminal_run', error: 'exit 1' } },
        chatComplete,
        provider: 'groq',
        model: 'llama-3.3-70b-versatile',
        apiKey: 'test-key',
      })

      expect(chatComplete).toHaveBeenCalledTimes(1)
      expect(result.passed).toBe(false)
      expect(result.issues).toEqual(['Unverified claim'])
      expect(result.revisedAnswer).toBe('Verified and corrected answer.')
    })

    it('gracefully skips if draft is too short or chatComplete throws', async () => {
      const shortRes = await runAdversarialCritique({ draft: 'ok', userText: 'hi', chatComplete: vi.fn() })
      expect(shortRes.passed).toBe(true)
      expect(shortRes.skipped).toBe(true)

      const errRes = await runAdversarialCritique({
        draft: 'A sufficiently long draft response that needs verification against the tool output and constraints.',
        userText: 'test',
        chatComplete: vi.fn().mockRejectedValue(new Error('network down')),
        provider: 'groq',
        model: 'llama-3.3-70b-versatile',
      })
      expect(errRes.passed).toBe(true)
      expect(errRes.skipped).toBe(true)
    })
  })

  describe('summarizeToolsForCritique', () => {
    it('formats ok and error tool entries compactly', () => {
      const summary = summarizeToolsForCritique({
        a: { name: 'fs_read', result: 'contents' },
        b: { name: 'terminal_run', error: 'command failed' },
      })
      expect(summary).toContain('fs_read [OK]')
      expect(summary).toContain('terminal_run [ERROR: command failed]')
    })
  })

  describe('recordTurnLearning', () => {
    it('skips trivial turns without tools or errors', async () => {
      const res = await recordTurnLearning({ level: 'fast', rounds: 1, toolResults: {} })
      expect(res.recorded).toBe(false)
    })
  })

  describe('smartRouter.getCriticModel', () => {
    it('prefers an independent healthy provider when API key is configured', () => {
      const critic = getCriticModel({
        primaryProvider: 'openai',
        primaryModel: 'gpt-4o',
        keysByProvider: { openai: 'k1', groq: 'k2' },
      })
      expect(critic.independent).toBe(true)
      expect(critic.provider).toBe('groq')
      expect(critic.apiKey).toBe('k2')
    })

    it('falls back to primary provider when no other key is present', () => {
      const critic = getCriticModel({
        primaryProvider: 'openai',
        primaryModel: 'gpt-4o',
        keysByProvider: { openai: 'k1' },
      })
      expect(critic.independent).toBe(false)
      expect(critic.provider).toBe('openai')
      expect(critic.model).toBe('gpt-4o')
    })
  })

  describe('evalHarness.runCognitiveEval', () => {
    it('passes all deterministic cognitive routing eval cases', () => {
      const summary = runCognitiveEval()
      expect(summary.passed).toBe(summary.total)
      expect(summary.total).toBeGreaterThanOrEqual(4)
    })
  })
})
