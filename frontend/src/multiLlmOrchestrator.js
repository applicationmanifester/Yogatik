/**
 * multiLlmOrchestrator.js — Multi-LLM orchestration harness.
 */

import { streamMessage } from './api'
import { IMPECCABLE_UI_AUDIT_PROMPT } from './impeccableContext'
import { getSuperpowersSystemPrompt } from './superpowersWorkflow'
import { getBuildYourOwnXPrompt } from './buildYourOwnX'
import { acquireProviderSlot, releaseProviderSlot } from './rateLimiter'
import { recordTurnUsage } from './usageAnalytics'
import { withSlot } from './agentPool'
import { calculateBackoffWithJitter, isTransientError } from './resilientTransport'
import { routePrompt } from './llmRouter'
import { getModelPricing } from './usageAnalytics'

export const ORCHESTRATION_MODES = [
  { id: 'synthesize', label: 'Parallel + Synthesize', desc: 'Query all selected LLMs concurrently and merge the best insights.' },
  { id: 'best_of_n', label: 'Best-of-N Judge', desc: 'Race all selected LLMs and select/refine the strongest answer.' },
  { id: 'debate', label: 'Panel Debate', desc: 'Compare viewpoints across models and highlight consensus vs. trade-offs.' },
  { id: 'superpowers', label: 'Superpowers (Spec → TDD → Review)', desc: 'Enforce Spec, Plan, TDD, and Code Review checkpoints across models.' },
  { id: 'impeccable_audit', label: 'Impeccable UI Critique', desc: 'Audit & polish UI/frontend output against anti-AI-slop design standards.' },
  { id: 'build_your_own_x', label: 'Build-Your-Own-X Track', desc: 'Step-by-step systems engineering with checkpoint tests & visualizers.' },
]

const DEFAULT_TIMEOUT_MS = 45000
const MAX_RETRIES = 2

/** Deduplicate models by provider+model key; one response per unique model. */
function deduplicateModels(models) {
  const seen = new Set()
  return models.filter((m) => {
    if (!m) return false
    const key = `${String(m.provider || '').trim().toLowerCase()}:${String(m.model || '').trim().toLowerCase()}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** Rough token estimate when provider does not return counts (4 chars ≈ 1 token). */
function estimateTokens(text = '') {
  return Math.max(1, Math.ceil(String(text).length / 4))
}

// runAgent appends tool exchanges and may enrich the latest user message with
// research results. Parallel model calls must not share that mutable history.
function cloneMessages(messages) {
  if (!Array.isArray(messages)) return messages
  return messages.map((message) => ({
    ...message,
    ...(Array.isArray(message?.content) ? { content: message.content.map(part => ({ ...part })) } : {}),
  }))
}

// ─── Response cache: identical prompt + model → reuse previous text, skip the LLM call ───
const RESPONSE_CACHE_TTL_MS = 24 * 60 * 60 * 1000 // 24h
const responseCache = new Map() // key: '${provider}:${model}:${hash}' → { text, ts }

function cacheKey(provider, model, prompt) {
  const h = hashString(`${provider}|${model}|${prompt}`)
  return `${provider}:${model}:${h}`
}

function hashString(s) {
  let h = 0
  for (let i = 0; i < String(s).length; i++) {
    h = ((h << 5) - h + String(s).charCodeAt(i)) | 0
  }
  return Math.abs(h).toString(36)
}

function cacheGet(provider, model, prompt) {
  const entry = responseCache.get(cacheKey(provider, model, prompt))
  if (!entry) return null
  if (Date.now() - entry.ts > RESPONSE_CACHE_TTL_MS) {
    responseCache.delete(cacheKey(provider, model, prompt))
    return null
  }
  return entry.text
}

function cacheSet(provider, model, prompt, text) {
  responseCache.set(cacheKey(provider, model, prompt), { text, ts: Date.now() })
}

/** Clear the response cache (useful for tests / logout). */
export function clearResponseCache() {
  responseCache.clear()
}

// Cost guardrail: warn before firing if estimated per-turn cost exceeds this.
const DEFAULT_COST_GUARDRAIL_USD = 0.05

function estimateTurnCostUsd(models, systemPrompt, prompt) {
  let totalPromptChars = String(systemPrompt || '').length + String(prompt || '').length
  let estCost = 0
  for (const m of models) {
    const [inRate, outRate] = getModelPricing(m.model || '', m.provider || '')
    const promptTokens = Math.max(1, Math.ceil(totalPromptChars / 4))
    // rough completion guess ~ same length as prompt for cost estimation
    const completionTokens = promptTokens
    estCost += (promptTokens / 1_000_000) * inRate + (completionTokens / 1_000_000) * outRate
  }
  return Number(estCost.toFixed(6))
}

/**
 * Run a single model call with rate limiting, retries, timeout, telemetry.
 */
async function runSingleModel({
  provider,
  model,
  prompt,
  messages,
  systemPrompt,
  temperature,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  onToken,
  onStatus,
  channel,
  signal,
  // Tool calling is opt-in per orchestrated turn. Enabling it turns "one
  // completion per model" into "a full agent loop per model" (N × rounds of
  // paid calls), so it defaults OFF.
  tools = false,
  useTools = false,
  useWebSearch = false,
  conversationId = null,
  image = null,
  visualContext = null,
  projectId = null,
  disabledTools = [],
}) {
  const start = Date.now()
  const controller = signal && typeof signal.abort === 'function' ? signal : null
  const abortSignal = controller?.signal || signal
  const telemetry = {
    provider,
    model,
    ok: false,
    text: '',
    error: null,
    latencyMs: 0,
    promptTokens: 0,
    completionTokens: 0,
    costUsd: 0,
    attempts: 0,
  }

  let lastErr = null
  let result = null

  // Cache hit — skip the LLM call entirely for identical prompt+model.
  const cached = cacheGet(provider, model, prompt)
  if (cached) {
    telemetry.ok = true
    telemetry.text = cached
    telemetry.latencyMs = Date.now() - start
    telemetry.promptTokens = estimateTokens(prompt || '')
    telemetry.completionTokens = estimateTokens(cached)
    telemetry.costUsd = 0 // cache hit: no new API cost
    telemetry.attempts = 1
    telemetry.cacheHit = true
    onToken?.(cached)
    return { ...telemetry }
  }

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    telemetry.attempts = attempt + 1
    let slotAcquired = false

    try {
      await acquireProviderSlot(provider, { wait: true, timeoutMs })
      slotAcquired = true

      result = await new Promise((resolve) => {
        let text = ''
        let settled = false
        const timer = setTimeout(() => {
          // Abort the underlying stream so the provider call stops (and we
          // stop billing for it) instead of just resolving with an error
          // while the request keeps running in the background.
          if (controller) controller.abort()
          finish(false, `Timed out after ${Math.round(timeoutMs / 1000)}s`)
        }, timeoutMs)

        const finish = (ok, errMsg = null) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          if (slotAcquired) {
            releaseProviderSlot(provider, ok)
          }

          const latencyMs = Date.now() - start
          telemetry.ok = ok
          telemetry.text = text.trim()
          telemetry.error = errMsg
          telemetry.latencyMs = latencyMs
          telemetry.promptTokens = estimateTokens(prompt || '')
          telemetry.completionTokens = estimateTokens(text.trim())

          const usageRecord = recordTurnUsage({
            provider,
            model,
            promptTokens: telemetry.promptTokens,
            completionTokens: telemetry.completionTokens,
            latencyMs,
          })
          telemetry.costUsd = usageRecord.estimatedCost

          // Cache successful completions so identical prompt+model skips the LLM call next time.
          if (ok && telemetry.text) {
            cacheSet(provider, model, prompt, telemetry.text)
          }

          resolve({ ...telemetry })
        }

        // Tools available inside orchestrated calls. spawn_agents / crew_orchestrator
        // are NOT disabled — the shared agentPool budget protects providers from
        // rate-limit storms while still allowing full recursive delegation.
        const orchestrationDisabled = [
          ...disabledTools,
        ]
        streamMessage(
          {
            message: prompt,
            messages,
            tools,
            use_tools: useTools,
            use_web_search: useWebSearch,
            system_prompt: systemPrompt,
            temperature,
            provider,
            model: model || undefined,
            channel,
            signal: abortSignal,
            image,
            visualContext,
            projectId,
            conversationId,
            disabledTools: orchestrationDisabled,
          },
          (token) => {
            if (token) text += token
            onToken?.(token)
          },
          () => {},
          (finalText) => {
            if (!text.trim() && typeof finalText === 'string' && finalText.trim()) {
              text = finalText
            }
            finish(true)
          },
          (err) => finish(false, err?.message || String(err || 'Unknown error')),
        ).catch((err) => finish(false, err?.message || String(err || 'Stream failed')))
      })

      // A successful result with real text ends the retry loop.
      if (result.ok && result.text) break

      lastErr = result.error
      // slot already released by finish() with success = result.ok
      const transient = isTransientError({ message: lastErr })
      if (!transient || attempt === MAX_RETRIES) break

      const backoff = calculateBackoffWithJitter(attempt, { baseDelay: 1000, maxDelay: 15000 })
      onStatus?.(`${provider}/${model} transient error — retrying in ${Math.ceil(backoff / 1000)}s (${attempt + 1}/${MAX_RETRIES + 1})…`)
      await new Promise((r) => setTimeout(r, backoff))

    } catch (err) {
      lastErr = err?.message || String(err || 'Unknown error')
      if (slotAcquired) {
        releaseProviderSlot(provider, false)
      }

      const transient = isTransientError({ message: lastErr })
      if (!transient || attempt === MAX_RETRIES) break

      const backoff = calculateBackoffWithJitter(attempt, { baseDelay: 1000, maxDelay: 15000 })
      onStatus?.(`${provider}/${model} transient error — retrying in ${Math.ceil(backoff / 1000)}s (${attempt + 1}/${MAX_RETRIES + 1})…`)
      await new Promise((r) => setTimeout(r, backoff))
    }
  }

  if (!result) {
    const latencyMs = Date.now() - start
    telemetry.ok = false
    telemetry.error = lastErr || 'All retries exhausted'
    telemetry.latencyMs = latencyMs
    telemetry.promptTokens = estimateTokens(prompt || '')
    telemetry.completionTokens = estimateTokens('')

    const usageRecord = recordTurnUsage({
      provider,
      model,
      promptTokens: telemetry.promptTokens,
      completionTokens: telemetry.completionTokens,
      latencyMs,
    })
    telemetry.costUsd = usageRecord.estimatedCost
    result = { ...telemetry }
  }

  return { ...result }
}

function buildSynthesisPrompt(mode, userPrompt, results) {
  const successful = results.filter((r) => r.ok && r.text)
  const failed = results.filter((r) => !r.ok || !r.text)

  const responsesBlock = successful
    .map((r, i) => `### Model ${i + 1}: ${r.provider} / ${r.model}\n${r.text}`)
    .join('\n\n---\n\n')

  const failedNote = failed.length > 0
    ? `\n\n(Note: ${failed.map((f) => `${f.provider}/${f.model}: ${f.error || 'empty response'}`).join('; ')})`
    : ''

  if (mode === 'best_of_n') {
    return `You are an expert AI judge. The user asked:\n"${userPrompt}"\n\nHere are ${successful.length} candidate responses from different LLMs:\n\n${responsesBlock}${failedNote}\n\nEvaluate them for accuracy, completeness, and clarity. Present the best possible final answer.`
  }

  if (mode === 'debate') {
    return `You are moderating a multi-LLM panel discussion. The user asked:\n"${userPrompt}"\n\nHere are the perspectives from ${successful.length} different LLMs:\n\n${responsesBlock}${failedNote}\n\nSynthesize a structured response that:\n1. Summarizes the **Consensus** across the models.\n2. Highlights **Key Differences / Trade-offs** where models diverged.\n3. Gives a clear **Final Recommendation**.`
  }

  if (mode === 'superpowers') {
    return `${getSuperpowersSystemPrompt('spec_plan_tdd_review')}\n\nThe user asked:\n"${userPrompt}"\n\nHere are ${successful.length} model proposals:\n\n${responsesBlock}${failedNote}\n\nSynthesize these into a single disciplined response following the four Superpowers stages (Spec → Plan → TDD → Review).`
  }

  if (mode === 'impeccable_audit') {
    return `${IMPECCABLE_UI_AUDIT_PROMPT}\n\nThe user asked:\n"${userPrompt}"\n\nHere are ${successful.length} UI/design proposals:\n\n${responsesBlock}${failedNote}\n\nCritique each against the Impeccable checklist, eliminate any AI slop, and output the polished production-grade result.`
  }

  if (mode === 'build_your_own_x') {
    return `${getBuildYourOwnXPrompt()}\n\nThe user asked:\n"${userPrompt}"\n\nHere are ${successful.length} model implementations:\n\n${responsesBlock}${failedNote}\n\nSynthesize the cleanest idiomatic implementation with a runnable checkpoint test, an under-the-hood visualizer, and a brief reference comparison.`
  }

  // Default: 'synthesize'
  return `You are an expert orchestrator synthesizing outputs from ${successful.length} different LLMs. The user asked:\n"${userPrompt}"\n\nHere are the individual model responses:\n\n${responsesBlock}${failedNote}\n\nCombine the strongest insights, code, and reasoning from all models into one cohesive accurate well-structured final answer.`
}

/**
 * Orchestrate multiple LLMs for a single chat turn.
 *
 * @param {object} opts
 * @param {string} opts.prompt - User prompt
 * @param {Array} opts.messages - Conversation history
 * @param {Array} opts.models - Array of { provider, model }
 * @param {string} opts.mode - Orchestration mode (default 'synthesize')
 * @param {string} opts.systemPrompt
 * @param {number} opts.temperature
 * @param {string} opts.activeProvider - Fallback synthesis provider
 * @param {string} opts.activeModel - Fallback synthesis model
 * @param {function} opts.onToken - Called for every streamed token
 * @param {function} opts.onStatus - Status updates
 * @param {function} opts.onDone - Called with final content + telemetry object
 * @param {function} opts.onError - Called on total failure
 * @param {boolean} opts.streamPartials - If true, stream each model's tokens as they arrive
 * @param {number} opts.timeoutMs - Per-model timeout in ms
 * @param {string} opts.chatId - Chat id used to build unique abort channels
 * @param {string} opts.runId - Unique run id for this orchestration turn
 * @param {boolean} opts.tools - Enable tool calling (opts into full agent loop per model)
 * @param {boolean} opts.useWebSearch - Enable web search in sub-calls
 * @param {any} opts.image - Attached image dataUrl, forwarded to every model and the judge
 * @param {any} opts.visualContext - Visual context package, forwarded to every model and the judge
 * @param {string} opts.projectId - Project id for scoped tool access
 * @param {Array} opts.disabledTools - Additional tools to disable in sub-calls
 * 
 * TOOL ACCESS: When `tools:true`, each model gets a FULL agent loop including:
 *   - All file/terminal/browser/computer tools (desktop)
 *   - web_search, deep_research, code_execute, js_execute, etc.
 *   - spawn_agents (parallel specialist sub-agents)
 *   - crew_orchestrator (multi-agent workflows: hierarchical, map_reduce, best_of_n, etc.)
 *   - The shared agentPool budget protects providers from rate-limit storms.
 */
export async function orchestrateMultiLlm({
  prompt,
  messages,
  models,
  mode = 'synthesize',
  systemPrompt,
  temperature,
  activeProvider,
  activeModel,
  onToken,
  onStatus,
  onDone,
  onError,
  streamPartials = false,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  chatId,
  runId,
  tools = false,
  useWebSearch = false,
  conversationId = null,
  image = null,
  visualContext = null,
  projectId = null,
  disabledTools = [],
  // When true, ignore `models` and auto-select models per provider based on task classification.
  autoRoute = false,
  // Max estimated USD cost for this turn; if exceeded, onError is called and nothing runs.
  costGuardrailUsd = DEFAULT_COST_GUARDRAIL_USD,
  // Minimum confidence (0-1) for the synthesized answer. Below this, still return but flag it.
  confidenceThreshold = 0,
} = {}) {
  // Auto-route: classify the prompt and pick models when no explicit models were given.
  let resolvedModels = models
  let taskType = null
  let routeScore = 0
  if (autoRoute || (!models || models.length === 0)) {
    const route = routePrompt(prompt)
    taskType = route.taskType
    routeScore = route.score
    resolvedModels = route.models
    onStatus?.(`Auto-routed task type: ${taskType} (confidence ${(routeScore * 100).toFixed(0)}%)`)
  }

  const uniqueModels = deduplicateModels(resolvedModels)
  if (!Array.isArray(uniqueModels) || uniqueModels.length === 0) {
    const err = new Error('Select at least one LLM to orchestrate.')
    onError?.(err)
    throw err
  }

  // Cost guardrail: bail out before spending if estimated turn cost exceeds the limit.
  const estCost = estimateTurnCostUsd(uniqueModels, systemPrompt || '', prompt)
  if (estCost > costGuardrailUsd) {
    const err = new Error(`Estimated turn cost $${estCost.toFixed(4)} exceeds guardrail $${costGuardrailUsd.toFixed(4)}`)
    onError?.(err)
    throw err
  }

  const labelList = uniqueModels.map((m) => `${m.model || m.provider}`).join(', ')
  onStatus?.(`Orchestrating ${uniqueModels.length} LLMs in parallel (${labelList})…` + (taskType ? ` [auto-routed: ${taskType}]` : ''))

  // If only one unique model, run it directly without synthesis.
  if (uniqueModels.length === 1) {
    const only = uniqueModels[0]
    onStatus?.(`Running single model ${only.provider}/${only.model}…`)
    const abortCtrl = new AbortController()
    const res = await runSingleModel({
      provider: only.provider,
      model: only.model,
      prompt,
      messages: cloneMessages(messages),
      systemPrompt,
      temperature,
      timeoutMs,
      onToken,
      onStatus,
      channel: `orchestrate:${chatId || 'default'}:${runId || Date.now()}:m0`,
      signal: abortCtrl,
      tools,
      useTools: tools,
      useWebSearch,
      image,
      visualContext,
      projectId,
      conversationId,
      disabledTools,
    })
    if (!res.ok || !res.text) {
      const err = new Error(`Model ${only.provider}/${only.model} failed: ${res.error || 'no output'}`)
      onError?.(err)
      throw err
    }
    onDone?.(res.text, {
      orchestrated: true,
      mode: 'direct',
      models: [res],
      telemetry: [res],
    })
    return res.text
  }

  const orchestrationRunId = runId || Date.now()
  let completedCount = 0
  const abortControllers = new Map()
  const results = await Promise.all(
    uniqueModels.map((m, index) => {
      const ctrl = new AbortController()
      abortControllers.set(index, ctrl)
      const channel = `orchestrate:${chatId || 'default'}:${orchestrationRunId}:m${index}`
      return withSlot(async () => {
        return runSingleModel({
          provider: m.provider,
          model: m.model,
          prompt,
          messages: cloneMessages(messages),
          systemPrompt,
          temperature,
          timeoutMs,
          // Only surface per-model partials when the caller asked for them.
          // Otherwise every model's tokens would interleave into the same
          // onToken callback before the synthesis arrives.
          onToken: streamPartials
            ? (token) => {
                if (token) onToken?.(`[${m.provider}/${m.model}] ${token}`)
              }
            : undefined,
          onStatus,
          channel,
          signal: ctrl,
          // Tool-enabled agent loops can mutate the same workspace. Let only
          // one model execute tools during a parallel comparison to avoid
          // duplicate writes/actions from every selected model.
          tools: tools && index === 0,
          useTools: tools && index === 0,
          useWebSearch,
          image,
          visualContext,
          projectId,
          conversationId,
          disabledTools,
        })
      }, `orchestrate-${m.provider}:${m.model}`)
    }),
  )
  // Clean up controllers now that all calls have settled (success or failure).
  abortControllers.forEach((ctrl) => ctrl.abort())
  abortControllers.clear()

  completedCount = results.length
  onStatus?.(`Orchestration complete: ${completedCount}/${uniqueModels.length} models finished`)

  const successful = results.filter((r) => r.ok && r.text)
  const failed = results.filter((r) => !r.ok || !r.text)

  if (successful.length === 0) {
    const errSummary = failed.map((r) => `${r.provider}/${r.model}: ${r.error || 'no output'}`).join('; ')
    const err = new Error(`All selected LLMs failed: ${errSummary}`)
    onError?.(err)
    throw err
  }

  // If only one model succeeded, stream it directly.
  if (successful.length === 1) {
    const only = successful[0]
    const header = `> **Multi-LLM (${only.provider} / ${only.model}):\n\n`
    if (!streamPartials) {
      onToken?.(header + only.text)
    }
    onDone?.(header + only.text, {
      orchestrated: true,
      mode: 'direct-fallback',
      models: results,
      telemetry: results,
    })
    return header + only.text
  }

  const synthProvider = activeProvider || successful[0].provider
  const synthModel = activeModel || successful[0].model
  onStatus?.(`Synthesizing ${successful.length}/${uniqueModels.length} LLM responses with ${synthModel || synthProvider}…`)

  const synthPrompt = buildSynthesisPrompt(mode, prompt, results)
  let finalContent = ''

  await streamMessage(
    {
      message: synthPrompt,
      messages: [{ role: 'user', content: synthPrompt }],
      tools: false,
      use_tools: false,
      use_web_search: false,
      system_prompt: 'You are a master AI orchestrator. Synthesize multiple LLM outputs clearly and accurately.',
      temperature,
      provider: synthProvider,
      model: synthModel || undefined,
      channel: `orchestrate:${chatId || 'default'}:${orchestrationRunId}:synthesis`,
      conversationId,
      projectId,
    },
    (token) => {
      finalContent += token
      onToken?.(token)
    },
    () => {},
      () => {
      const confidence = computeConfidence(successful, finalContent, mode)
      onDone?.(finalContent, {
        orchestrated: true,
        mode,
        taskType,
        routeScore,
        models: results,
        telemetry: results,
        confidence,
        lowConfidence: confidenceThreshold > 0 && confidence < confidenceThreshold,
      })
    },
    (err) => {
      onError?.(err)
      // Fallback: return the best successful response if synthesis fails.
      // Pick the FASTEST successful response (lowest latency), not the slowest.
      // Sort a copy so we don't mutate the telemetry array in place.
      const best = [...successful].sort((a, b) => a.latencyMs - b.latencyMs)[0]
      onDone?.(`> Synthesis failed (${err?.message || err}). Returning best available response.\n\n${best.text}`, {
        orchestrated: true,
        mode: 'synthesis-fallback',
        models: results,
        telemetry: results,
        taskType,
        routeScore,
        confidence: best ? 0.4 : 0,
        lowConfidence: true,
      })
    },
  )
}

/**
 * Heuristic confidence score [0..1] for the orchestrated result.
 * Factors: agreement across models, output length vs prompt, cache hits, latency spread.
 */
function computeConfidence(successful, finalContent, mode) {
  if (!successful.length) return 0

  let score = 0.5 // base

  // More successful models → higher confidence (up to a point)
  const modelFactor = Math.min(successful.length / 3, 1) * 0.2
  score += modelFactor

  // Synthesis modes that judge across models imply higher confidence when multiple agree
  if (mode === 'best_of_n' || mode === 'debate') score += 0.1

  // Substantial output relative to a single model's output suggests completeness
  const avgLen = successful.reduce((sum, r) => sum + r.text.length, 0) / successful.length
  const outLen = String(finalContent || '').length
  if (outLen > avgLen * 0.8) score += 0.1

  // Cache hits reduce uncertainty (deterministic reuse)
  const cacheHits = successful.filter((r) => r.cacheHit).length
  if (cacheHits) score += 0.05 * cacheHits

  return Number(Math.min(1, Math.max(0, score)).toFixed(2))
}
