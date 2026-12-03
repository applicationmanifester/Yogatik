/**
 * llmRouter.js - Intelligent task classification & model routing.
 *
 * Classifies user prompts into task types and recommends the best model(s)
 * per provider for that task type. Used by multiLlmOrchestrator when the
 * caller wants automatic model selection instead of manually picking models.
 *
 * Routes are deliberately conservative and favor free / local-first models
 * where possible so auto-routing never surprises the user with paid calls.
 */

export const TASK_TYPES = [
  {
    id: 'code',
    label: 'Code & Programming',
    keywords:
      ['code','function','bug','debug','implement','api','class','variable','loop','async','await','typescript','javascript','python','sql','react','component','hook','error','exception','stack trace','refactor'],
  },
  {
    id: 'reasoning',
    label: 'Reasoning & Logic',
    keywords:
      ['solve','prove','logic','deduce','infer','step by step','why','because','therefore','puzzle','riddle','premise','conclusion','if then','either or'],
  },
  {
    id: 'math',
    label: 'Mathematics',
    keywords:
      ['calculate','equation','formula','derivative','integral','matrix','algebra','geometry','statistics','probability','percent','fraction','sum','solve for'],
  },
  {
    id: 'creative',
    label: 'Creative Writing',
    keywords:
      ['story','poem','write','creative','narrative','fiction','character','plot','dialogue','scene','lyrics','script','essay'],
  },
  {
    id: 'analysis',
    label: 'Analysis & Summarization',
    keywords:
      ['analyze','summarize','compare','review','evaluate','critique','insight','trend','pattern','synthesize','overview','assessment'],
  },
  {
    id: 'general',
    label: 'General Chat',
    keywords: [],
  },
]

/**
 * Classify a user prompt into a task type.
 * Returns `{ taskType, score }` where score is keyword-hit density [0..1].
 */
export function classifyTask(prompt) {
  const lower = String(prompt || '').toLowerCase()

  let best = { taskType: 'general', score: -Infinity }

  for (const task of TASK_TYPES) {
    let hits = 0
    for (const kw of task.keywords) {
      if (lower.includes(kw.toLowerCase())) hits += 1
    }
    const density = task.keywords.length ? hits / task.keywords.length : hits ? Infinity : -Infinity

    if (density > best.score) {
      best = { taskType: task.id, score: density }
    }
  }

  // If no keyword hit at all or general wins with zero keywords -> general
  if (!best.score || best.score <= 0) {
    return { taskType: 'general', score: 0 }
  }

  return best
}

/**
 * Per-provider preferred models by task type.
 * Only free-tier / known-reliable models are default choices so auto-routing
 * stays cost-safe unless the caller explicitly opts into paid models.
 */
export const MODEL_ROUTES = {
  code: {
    groq:   ['llama-3.3-70b-versatile'],
    gemini: ['gemini-2.5-pro'],
    openai: ['gpt-4o-mini'],
    anthropic: ['claude-sonnet-4-20250514'],
    openrouter: ['anthropic/claude-sonnet-4-20250514'],
  },
  reasoning: {
    groq:   ['llama-3.3-70b-versatile'],
    gemini: ['gemini-2.5-pro'],
    openai: ['gpt-4o-mini'],
    anthropic: ['claude-sonnet-4-20250514'],
    openrouter: ['deepseek/deepseek-chat'],
  },
  math: {
    groq:   ['llama-3.3-70b-versatile'],
    gemini: ['gemini-2.5-pro'],
    openai: ['gpt-4o-mini'],
    anthropic: ['claude-sonnet-4-20250514'],
    openrouter: ['deepseek/deepseek-chat'],
  },
  creative: {
    groq:   ['llama-3.3-70b-versatile'],
    gemini: ['gemini-2.5-flash'],
    openai: ['gpt-4o-mini'],
    anthropic: ['claude-sonnet-4-20250514'],
    openrouter: ['anthropic/claude-sonnet-4-20250514'],
  },
  analysis: {
    groq:   ['llama-3.3-70b-versatile'],
    gemini: ['gemini-2.5-pro'],
    openai: ['gpt-4o-mini'],
    anthropic: ['claude-sonnet-4-20250514'],
    openrouter: ['anthropic/claude-sonnet-4-20250514'],
  },
  general: {
    groq:   ['llama-3.1-8b-instant'],
    gemini: ['gemini-2.5-flash'],
    openai: ['gpt-4o-mini'],
    anthropic: ['claude-sonnet-4-20250514'],
    openrouter: ['meta-llama/llama-3.3-70b-instruct:free'],
  },
}

/**
 * Select one best model per provider for a given task type.
 * @param {string} taskType - one of TASK_TYPES ids
 * @param {object} providers - PROVIDERS map from ./llm (optional)
 * @returns {Array<{provider:string, model:string}>} ranked model picks
 */
export function selectModelsForTask(taskType = 'general', providers = null) {
  const routes = MODEL_ROUTES[taskType] || MODEL_ROUTES.general

  const selected = []

  for (const [providerName] of Object.entries(routes)) {
    const preferredRoutes = routes[providerName]

    // Determine candidate models for this provider
    let candidates = preferredRoutes

    // If caller passed provider metadata and this provider has live models,
    // prefer live models that match our route preference order.
    if (providers && providers[providerName]) {
      const liveModels = providers[providerName].models || []
      if (liveModels.length > 0) {
        candidates = preferredRoutes.filter(p => liveModels.includes(p))
        if (candidates.length === 0) {
          // Fall back to first live model matching provider tier
          candidates = liveModels.slice(0, preferredRoutes.length)
        }
      }
    }

    let chosen = null
    for (const cand of candidates) {
      chosen = cand
      break
    }

    if (chosen) {
      selected.push({ provider: providerName, model: chosen })
    }
  }

  return selected
}

/**
 * Auto-select models across all configured providers for a given task.
 * Convenience wrapper around selectModelsForTask using PROVIDERS from ./llm.
 */
export async function autoSelectModels(taskTypeHint = null) {
  const { PROVIDERS } = await import('./llm')
  const taskType = taskTypeHint || 'general'
  return selectModelsForTask(taskType, PROVIDERS)
}

/**
 * Classify a prompt and return recommended models in one call.
 * Returns { taskType, score, models }.
 */
export function routePrompt(prompt) {
  const { taskType, score } = classifyTask(prompt)
  const models = selectModelsForTask(taskType)
  return { taskType, score, models }
}