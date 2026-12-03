/**
 * superpowersWorkflow.js — Inspired by obra/superpowers
 *
 * Structured agentic software engineering methodology:
 * - Spec -> Plan -> TDD -> Review checkpoints
 * - Systematic Root-Cause Debugging
 */

export const SUPERPOWERS_MODES = {
  spec_plan_tdd_review: {
    id: 'spec_plan_tdd_review',
    label: 'Spec → Plan → TDD → Review',
    prompt: `
SUPERPOWERS ENGINEERING METHODOLOGY (MANDATORY):
Follow these 4 gated stages in order—do NOT jump straight to ad-hoc code:
1. **Spec & Requirements**: Clarify edge cases, inputs/outputs, and acceptance criteria first.
2. **Implementation Plan**: Outline the exact files, functions, and data flow before editing.
3. **TDD (Red → Green → Refactor)**: Write/define failing test cases first, implement the minimal code to pass, then refactor cleanly.
4. **Code Review**: Audit the final diff for edge cases, duplication, error handling, and security before concluding.
`.trim(),
  },
  systematic_debug: {
    id: 'systematic_debug',
    label: 'Systematic Root-Cause Debugging',
    prompt: `
SUPERPOWERS SYSTEMATIC DEBUGGING (MANDATORY):
1. **Reproduce**: State the exact reproduction steps and observed vs. expected behavior.
2. **Trace Root Cause**: Inspect logs, stack traces, and data flow to identify the true root cause—never guess or apply blind patches.
3. **Minimal Fix**: Apply the smallest targeted fix addressing the root cause.
4. **Verify**: Run tests/build to confirm the fix and ensure no regressions.
`.trim(),
  },
}

export function getSuperpowersSystemPrompt(modeId) {
  const mode = SUPERPOWERS_MODES[modeId]
  return mode ? mode.prompt : ''
}
