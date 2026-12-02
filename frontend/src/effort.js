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
  { id: 'light', name: 'Light', ceiling: 2048 },
  { id: 'balanced', name: 'Balanced', ceiling: 8192 },
  { id: 'deep', name: 'Deep', ceiling: undefined },
]

export const DEFAULT_EFFORT_LEVEL = 'balanced'
export const ALWAYS_THINKING_FACTOR = 2
export const MIN_EFFORT_BUDGET = 512

const LEVEL_ALIASES = new Map(Object.entries({
  light: 'light', minimal: 'light', low: 'light', none: 'light', off: 'light', disabled: 'light',
  balanced: 'balanced', medium: 'balanced',
  deep: 'deep', high: 'deep', xhigh: 'deep', max: 'deep',
}))

export function normalizeEffortLevel(level) {
  return typeof level === 'string' ? LEVEL_ALIASES.get(level.trim().toLowerCase()) : undefined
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
