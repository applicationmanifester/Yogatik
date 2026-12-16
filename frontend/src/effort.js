/**
 * Reasoning-effort & token-budget ladder.
 *
 * Models with a declared effort menu (`efforts: ['low','medium','high',...]`)
 * receive their native effort field (`reasoning_effort` / `effortPatch`).
 * Reasoning models without an effort menu use a real `max_tokens` budget
 * ladder, doubled when `canDisableThinking === false` so thinking does not
 * starve the visible answer.
 */

export const EFFORT_LEVELS = [
  { id: 'low', name: 'Low', ceiling: 2048 },
  { id: 'medium', name: 'Medium', ceiling: 8192 },
  { id: 'high', name: 'High', ceiling: 16384 },
  { id: 'xhigh', name: 'Extra high', ceiling: undefined },
]

export const DEFAULT_EFFORT_LEVEL = 'medium'
export const ALWAYS_THINKING_FACTOR = 2
export const MIN_EFFORT_BUDGET = 512

const LEVEL_ALIASES = new Map(Object.entries({
  light: 'low', minimal: 'low', low: 'low', none: 'low', off: 'low', disabled: 'low',
  balanced: 'medium', medium: 'medium',
  deep: 'xhigh', high: 'high', xhigh: 'xhigh', 'extra-high': 'xhigh', 'extra high': 'xhigh', max: 'xhigh',
}))

export function normalizeEffortLevel(level) {
  return typeof level === 'string' ? LEVEL_ALIASES.get(level.trim().toLowerCase()) : undefined
}

/** Known model families that accept a reasoning/output-effort budget. */
export function isReasoningModelId(model = '') {
  const id = typeof model === 'string' ? model : ''
  return /(^|\/)(?:o[1-4](?:-mini|-preview)?|gpt-[56](?:[.-][a-z0-9]+)*|nemotron-.*(?:ultra|super|reason)|deepseek-r1|deepseek-reasoner|claude-3-7|claude-(?:sonnet|opus)-4)(?:$|[-/])/i.test(id) ||
    /(?:^|[\/-])(?:r1|reasoner|thinking)(?:$|[\/-])/i.test(id)
}

export function hasDeclaredEffortMenu(model) {
  return Array.isArray(model?.efforts) && model.efforts.length > 0
}

export function resolveEffortLevel(level, model) {
  if (hasDeclaredEffortMenu(model)) {
    const chosen = model.efforts.includes(level)
      ? level
      : (model.efforts.includes(model.effortDefault) ? model.effortDefault : model.efforts[0])
    return { id: chosen }
  }
  if (model?.reasoning !== true) return undefined
  const wanted = normalizeEffortLevel(level)
  return EFFORT_LEVELS.find(c => c.id === wanted) ?? EFFORT_LEVELS.find(c => c.id === DEFAULT_EFFORT_LEVEL)
}

function usableTokens(value) {
  return Number.isFinite(value) && value > 0 ? value : Number.POSITIVE_INFINITY
}

export function budgetFor(level, model, requested, fallback) {
  const capacity = Math.min(
    model?.maxOutput ?? 32768,
    usableTokens(requested),
    usableTokens(fallback),
  )
  if (hasDeclaredEffortMenu(model)) return Math.max(MIN_EFFORT_BUDGET, Math.trunc(capacity))
  const resolved = resolveEffortLevel(level, model)
  if (!resolved || resolved.ceiling === undefined) return Math.max(MIN_EFFORT_BUDGET, Math.trunc(capacity))
  const ceiling = model?.canDisableThinking === false
    ? resolved.ceiling * ALWAYS_THINKING_FACTOR
    : resolved.ceiling
  return Math.max(MIN_EFFORT_BUDGET, Math.trunc(Math.min(ceiling, capacity)))
}

export function effortPatchFor(level, model) {
  if (!hasDeclaredEffortMenu(model)) return null
  const chosen = resolveEffortLevel(level, model)?.id
  if (!chosen) return null
  return { reasoning_effort: chosen }
}

export function budgetLadder(model, requested, fallback) {
  return EFFORT_LEVELS.map(entry => ({
    id: entry.id,
    name: entry.name,
    tokens: budgetFor(entry.id, model, requested, fallback),
    isDefault: entry.id === DEFAULT_EFFORT_LEVEL,
  }))
}
