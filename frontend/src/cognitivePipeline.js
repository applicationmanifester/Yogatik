/**
 * cognitivePipeline.js — Adaptive Test-Time Compute, Multi-Lens Perspective Engine,
 * Adversarial Critique, and Procedural Learning for Yogatik's agent loop.
 *
 * Bridges the gap between single-pass LLM generation and verified reasoning:
 * 1. Complexity assessment: allocates planning & verification budget by task difficulty.
 * 2. Multi-lens epistemic framing: selects contrasting cognitive lenses (First-Principles,
 *    Inversion, Systems, Analogical, Falsification) and shifts perspective when stuck.
 * 3. Adversarial critique: independent pre-finalization check for unverified claims,
 *    contradictions with tool outputs, and missed user constraints.
 * 4. Procedural & perspective learning: auto-distills multi-step workflows and which
 *    lenses resolved hard problems into memory4 and selfRefine reflections.
 */

import { detectTaskType } from './smartRouter'

export const COGNITIVE_LENSES = {
  first_principles: {
    id: 'first_principles',
    label: 'First-Principles',
    prompt: 'Strip away assumptions and conventions. Reason only from verified facts, invariants, and minimal logical/physical requirements.',
  },
  inversion: {
    id: 'inversion',
    label: 'Inversion (Red-Team)',
    prompt: 'Invert the problem: ask what would make this solution fail catastrophically, what hidden assumption could be false, and eliminate those failure modes first.',
  },
  systems: {
    id: 'systems',
    label: 'Systems & Second-Order',
    prompt: 'Model feedback loops, state transitions, bottlenecks, concurrency, and second-order consequences over time rather than just the immediate step.',
  },
  analogical: {
    id: 'analogical',
    label: 'Cross-Domain Analogy',
    prompt: 'Re-encode the problem using structural analogies from another discipline (e.g., control theory, distributed consensus, state machines, biology) to escape local optima.',
  },
  falsification: {
    id: 'falsification',
    label: 'Empirical Falsification',
    prompt: 'Identify the single fastest test, measurement, or observation that would disprove your current hypothesis, and run it before committing.',
  },
}

const TASK_DEFAULT_LENSES = {
  code: ['first_principles', 'inversion', 'falsification'],
  reasoning: ['first_principles', 'systems', 'inversion'],
  research: ['falsification', 'systems', 'analogical'],
  vision: ['first_principles', 'falsification'],
  general: ['first_principles', 'inversion', 'systems'],
}

const PERSONA_LENS_BIAS = {
  coder: ['first_principles', 'inversion', 'falsification'],
  researcher: ['falsification', 'systems', 'analogical'],
  analyst: ['systems', 'inversion', 'falsification'],
  writer: ['analogical', 'first_principles', 'inversion'],
  yogatik: ['first_principles', 'systems', 'inversion'],
}

export function normalizePersonaKind(persona = '') {
  const p = String(persona || '').toLowerCase()
  if (!p) return 'default'
  if (p.includes('yogatik')) return 'yogatik'
  if (/\b(coder|programmer|developer|engineer)\b/i.test(p)) return 'coder'
  if (/\b(researcher|research assistant|cite sources)\b/i.test(p)) return 'researcher'
  if (/\b(analyst|metrics|tradeoffs)\b/i.test(p)) return 'analyst'
  if (/\b(writer|creative writer)\b/i.test(p)) return 'writer'
  if (/\b(concise|minimal fluff)\b/i.test(p)) return 'concise'
  return 'default'
}

/**
 * Select 2-3 contrasting cognitive lenses for a turn.
 */
export function selectCognitiveLenses(
  userText = '',
  { taskType = 'general', level = 'standard', preferredLenses = null, persona = '' } = {},
) {
  if (level !== 'deep') return []

  const text = String(userText || '').toLowerCase()
  const personaKind = normalizePersonaKind(persona)
  const baseOrder = Array.isArray(preferredLenses) && preferredLenses.length > 0
    ? preferredLenses.filter((id) => COGNITIVE_LENSES[id])
    : (PERSONA_LENS_BIAS[personaKind] || TASK_DEFAULT_LENSES[taskType] || TASK_DEFAULT_LENSES.general)

  const selected = [...baseOrder]

  // Dynamically inject analogical lens for creative/novel design or cross-domain prompts
  if (/\b(novel|invent|creative|paradigm|analogy|rethink|unconventional|from scratch)\b/i.test(text)) {
    if (!selected.includes('analogical')) selected.splice(1, 0, 'analogical')
  }

  // Dynamically prioritize systems lens for scale/distributed/concurrency prompts
  if (/\b(scale|distributed|concurrent|race|throughput|latency|bottleneck|feedback)\b/i.test(text)) {
    if (!selected.includes('systems')) selected.unshift('systems')
  }

  const unique = [...new Set(selected)].slice(0, 3)
  return unique.map((id) => COGNITIVE_LENSES[id])
}

/**
 * Force a mid-thought perspective shift when the agent hits stagnation or repeated errors.
 * Picks an unvisited contrasting lens so the agent re-represents the problem instead of retrying in the same frame.
 */
export function shiftPerspective({
  visitedLensIds = [],
  taskType = 'general',
  failureReason = '',
} = {}) {
  const visited = new Set(visitedLensIds)
  const priority = [
    ...(TASK_DEFAULT_LENSES[taskType] || TASK_DEFAULT_LENSES.general),
    'analogical',
    'inversion',
    'falsification',
    'systems',
    'first_principles',
  ]

  let nextId = priority.find((id) => !visited.has(id))
  if (!nextId) {
    // All lenses visited: cycle to the one visited earliest
    nextId = visitedLensIds[0] || 'inversion'
  }

  const nextLens = COGNITIVE_LENSES[nextId] || COGNITIVE_LENSES.inversion
  const reasonNote = failureReason ? ` (${String(failureReason).slice(0, 120)})` : ''

  const directive = [
    `PERSPECTIVE SHIFT TRIGGERED${reasonNote} — NEW LENS: ${nextLens.label.toUpperCase()}:`,
    `- STOP repeating the previous framing. Re-represent the problem from scratch through the ${nextLens.label} lens:`,
    `- ${nextLens.prompt}`,
    '- State clearly what assumption from the previous attempt you are discarding before taking the next action.',
  ].join('\n')

  return { nextLens, directive }
}

const DEEP_COMPLEXITY_SIGNALS = [
  /\b(architect|architecture|trade.?off|compare|contrast|benchmark|design|refactor|debug|root.?cause)\b/i,
  /\b(prove|proof|verify|algorithm|optimize|security|audit|vulnerability|migration)\b/i,
  /\b(step.?by.?step|multi.?step|comprehensive|deep.?dive|in.?depth|systematic)\b/i,
  /\b(why does|how should|what happens if|edge.?cases?|failure.?modes?)\b/i,
]

const FAST_TRIVIAL_SIGNALS = [
  /^(hi|hello|hey|yo|sup|thanks|thank you|ok|okay|yes|no|cool|nice|got it|bye)[!.?]*$/i,
]

/**
 * Assess cognitive complexity for a turn.
 * Returns { level: 'fast' | 'standard' | 'deep', taskType, shouldPlan, shouldCritique, reason }.
 */
export function assessCognitiveComplexity(
  userText = '',
  {
    taskType = null,
    toolCount = 0,
    isLocalProvider = false,
    adaptiveEnabled = true,
    critiqueEnabled = true,
    planMode = false,
    persona = '',
  } = {},
) {
  const text = String(userText || '').trim()
  const detectedType = taskType || detectTaskType(text)
  const personaKind = normalizePersonaKind(persona)

  if (!adaptiveEnabled) {
    return {
      level: 'standard',
      taskType: detectedType,
      shouldPlan: Boolean(planMode),
      shouldCritique: false,
      reason: 'adaptive_disabled',
    }
  }

  if (!text || text.length < 18 || FAST_TRIVIAL_SIGNALS.some((re) => re.test(text)) || detectedType === 'speed') {
    return {
      level: 'fast',
      taskType: detectedType,
      shouldPlan: false,
      shouldCritique: false,
      reason: 'trivial_or_speed',
    }
  }

  const deepSignalHits = DEEP_COMPLEXITY_SIGNALS.filter((re) => re.test(text)).length
  const isLongMultiPart = text.length > 220 || (text.match(/\n/g)?.length || 0) >= 3 || (text.match(/\?/g)?.length || 0) >= 2
  const isComplexTask = detectedType === 'reasoning' || detectedType === 'code' || detectedType === 'research'

  // Concise persona avoids verbose multi-lens expansion unless planMode or >=2 explicit deep signals
  if (personaKind === 'concise' && !planMode && deepSignalHits < 2) {
    return {
      level: 'standard',
      taskType: detectedType,
      shouldPlan: false,
      shouldCritique: false,
      reason: 'concise_persona',
    }
  }

  if (planMode || deepSignalHits >= 2 || (isComplexTask && (deepSignalHits >= 1 || isLongMultiPart))) {
    return {
      level: 'deep',
      taskType: detectedType,
      shouldPlan: true,
      shouldCritique: Boolean(critiqueEnabled && !isLocalProvider),
      reason: planMode ? 'plan_mode' : `complex_${detectedType}`,
    }
  }

  // Standard turns: critique only if tools were available and user asked a substantial question
  return {
    level: 'standard',
    taskType: detectedType,
    shouldPlan: false,
    shouldCritique: false,
    reason: toolCount > 0 ? 'standard_with_tools' : 'standard',
  }
}

/**
 * Build a concise system directive for deep-reasoning turns with multi-lens framing.
 * Returns '' for fast/standard turns so trivial queries pay zero prompt overhead.
 */
export function buildDeepReasoningDirective({ level, taskType, hasTools = false, lenses = [] } = {}) {
  if (level !== 'deep') return ''

  const toolRule = hasTools
    ? '- VERIFY WITH TOOLS FIRST: Do not guess file contents, APIs, math, or command outputs when a tool can check them. Run tests/checks after edits.'
    : '- EXPLICIT ASSUMPTIONS: Separate verified facts from assumptions and state any uncertainty clearly.'

  const activeLenses = lenses.length > 0 ? lenses : selectCognitiveLenses('', { taskType, level })
  const lensLines = activeLenses.map((l) => `  • ${l.label}: ${l.prompt}`)

  return [
    `\n\nCOGNITIVE MODE — MULTI-LENS DEEP REASONING (${taskType || 'general'}):`,
    '- DECOMPOSE & SHIFT PERSPECTIVE: Evaluate the problem through these contrasting lenses before committing:',
    ...lensLines,
    toolRule,
    '- SYNTHESIZE ACROSS FRAMES: Only keep conclusions that survive both First-Principles/Systems construction and Inversion/Falsification.',
  ].join('\n')
}

/**
 * Summarize tool results into a compact string for the critic prompt.
 */
export function summarizeToolsForCritique(toolResults = {}, maxChars = 2400) {
  const entries = Object.entries(toolResults || {})
  if (!entries.length) return 'No tools were executed.'
  const lines = []
  let used = 0
  for (const [id, r] of entries) {
    const name = r?.name || id
    const status = r?.error ? `ERROR: ${String(r.error).slice(0, 180)}` : 'OK'
    const out = r?.result != null ? String(typeof r.result === 'string' ? r.result : JSON.stringify(r.result)).slice(0, 240) : ''
    const line = `- ${name} [${status}]${out ? `: ${out}` : ''}`
    if (used + line.length > maxChars) break
    lines.push(line)
    used += line.length
  }
  return lines.join('\n')
}

/**
 * Parse the JSON verdict returned by the adversarial critic.
 */
export function parseCritiqueVerdict(raw = '') {
  const text = String(raw || '').trim()
  if (!text) return { passed: true, issues: [], revisedAnswer: null }

  const jsonMatch = text.match(/\{[\s\S]*\}/)
  if (!jsonMatch) return { passed: true, issues: [], revisedAnswer: null }

  try {
    const parsed = JSON.parse(jsonMatch[0])
    const passed = parsed.passed !== false
    const issues = Array.isArray(parsed.issues) ? parsed.issues.map(String).filter(Boolean) : []
    const revisedAnswer = typeof parsed.revisedAnswer === 'string' && parsed.revisedAnswer.trim()
      ? parsed.revisedAnswer.trim()
      : null
    return { passed, issues, revisedAnswer }
  } catch {
    return { passed: true, issues: [], revisedAnswer: null }
  }
}

/**
 * Run an independent pre-finalization adversarial critique pass.
 * Never throws; on error/abort it gracefully keeps the original draft.
 */
export async function runAdversarialCritique({
  draft,
  userText,
  toolResults = {},
  chatComplete,
  provider,
  model,
  apiKey,
  signal,
  timeoutMs = 20000,
}) {
  if (!draft || draft.length < 80 || typeof chatComplete !== 'function' || !provider || !model) {
    return { passed: true, issues: [], revisedAnswer: null, skipped: true }
  }

  const toolSummary = summarizeToolsForCritique(toolResults)
  const criticPrompt = `You are an independent, rigorous technical critic reviewing a draft AI response before it is shown to the user.

USER REQUEST:
${String(userText || '').slice(0, 2000)}

TOOL EXECUTION SUMMARY:
${toolSummary}

DRAFT RESPONSE:
${String(draft).slice(0, 6000)}

Check strictly for:
1. Unverified claims or contradictions against the tool execution summary.
2. Missed requirements, constraints, or edge cases from the user request.
3. Logical gaps, broken code/syntax, or incomplete steps.

Respond ONLY with valid JSON:
{
  "passed": true | false,
  "issues": ["short description of each concrete issue, or empty if passed"],
  "revisedAnswer": "If passed is false and you can fix the issues cleanly, provide the complete corrected response; otherwise null"
}`

  try {
    const resp = await chatComplete({
      provider,
      model,
      apiKey,
      messages: [
        { role: 'system', content: 'You are a strict, concise verification critic. Output only valid JSON.' },
        { role: 'user', content: criticPrompt },
      ],
      temperature: 0.1,
      maxTokens: 2048,
      timeoutMs,
      retries: 0,
      signal,
    })
    const content = resp?.choices?.[0]?.message?.content || ''
    return { ...parseCritiqueVerdict(content), skipped: false }
  } catch {
    return { passed: true, issues: [], revisedAnswer: null, skipped: true }
  }
}

/**
 * Post-turn procedural learning hook.
 * Distills multi-step workflows, error recoveries, and critique findings into
 * selfRefine reflections and memory4 procedural memories. Fire-and-forget safe.
 */
export async function recordTurnLearning({
  userText = '',
  taskType = 'general',
  level = 'standard',
  rounds = 0,
  toolResults = {},
  error = null,
  stagnationDetected = false,
  critiqueResult = null,
  lensesUsed = [],
  perspectiveShifts = 0,
} = {}) {
  const entries = Object.values(toolResults || {})
  const toolNames = [...new Set(entries.map((r) => r?.name).filter(Boolean))]
  const hadToolErrors = entries.some((r) => Boolean(r?.error))
  const lensIds = lensesUsed.map((l) => (typeof l === 'string' ? l : l?.id)).filter(Boolean)
  const isSignificant =
    level === 'deep' ||
    rounds >= 2 ||
    toolNames.length >= 2 ||
    Boolean(error) ||
    hadToolErrors ||
    stagnationDetected ||
    perspectiveShifts > 0 ||
    (critiqueResult && !critiqueResult.passed)

  if (!isSignificant) return { recorded: false }

  try {
    const { recordReflection } = await import('./selfRefine')
    await recordReflection({
      taskType,
      level,
      rounds,
      tools: toolNames,
      lenses: lensIds,
      perspectiveShifts,
      success: !error && !stagnationDetected,
      error: error ? String(error).slice(0, 200) : null,
      stagnationDetected: Boolean(stagnationDetected),
      critiqueIssues: critiqueResult?.issues?.length || 0,
      promptPreview: String(userText || '').slice(0, 140),
    })
  } catch { /* best-effort */ }

  // Distill a procedural memory when a complex multi-tool workflow succeeded,
  // a perspective shift resolved a hard problem, or critique caught a concrete lesson.
  try {
    const shouldDistill =
      (!error && !stagnationDetected && (toolNames.length >= 2 || perspectiveShifts > 0)) ||
      (critiqueResult && !critiqueResult.passed && critiqueResult.issues?.length > 0)

    if (shouldDistill) {
      const { remember } = await import('./memory4')
      let summary
      if (critiqueResult && !critiqueResult.passed) {
        summary = `Procedural lesson (${taskType}): watch for ${critiqueResult.issues[0].slice(0, 120)}`
      } else if (perspectiveShifts > 0 && lensIds.length > 0) {
        summary = `Perspective heuristic (${taskType}): shifting to [${lensIds[lensIds.length - 1]}] resolved "${String(userText).slice(0, 80)}"`
      } else {
        summary = `Procedural workflow (${taskType}): effective tool sequence [${toolNames.slice(0, 5).join(' -> ')}] for "${String(userText).slice(0, 80)}"`
      }
      await remember({
        store: 'procedural',
        text: summary,
        importance: (critiqueResult && !critiqueResult.passed) || perspectiveShifts > 0 ? 0.78 : 0.6,
        tags: [taskType, level, ...lensIds.slice(0, 2), ...toolNames.slice(0, 3)],
      })
    }
  } catch { /* best-effort */ }

  return { recorded: true }
}
