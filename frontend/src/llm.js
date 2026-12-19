/**
 * Browser-native LLM client — calls Gemini/Groq/OpenRouter/OpenAI directly,
 * proxies non-CORS providers (NVIDIA etc.) through /api/llm-proxy.
 * API keys stay in local storage; providers that block browser CORS receive
 * requests through the first-party relay, which forwards credentials without persisting them.
 */

import { createReasoningTagger } from './reasoning.js'
import { isTransientError } from './resilientTransport.js'
import { budgetFor, effortPatchFor, isReasoningModelId, resolveEffortLevel } from './effort.js'
import { extractUsageFromResponse, extractUsageFromStreamChunk } from './tokenTracker.js'

export const PROVIDERS = {
  nvidia: {
    name: 'NVIDIA',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    models: [],
    default: '',
    preferred: [
      'meta/llama-3.3-70b-instruct',
      'meta/llama-3.1-8b-instruct',
      'nvidia/llama-3.1-nemotron-70b-instruct',
      'nvidia/nemotron-3-nano-30b-a3b',
      'nvidia/llama-3.3-nemotron-super-49b-v1.5',
    ],
    keyUrl: 'https://build.nvidia.com',
    publicModels: true,
    needsProxy: true,
    pricing: { input: 0, output: 0, currency: 'USD', free: true },
  },
  local: {
    name: 'On-device (no key)',
    baseUrl: '',
    models: [],
    default: '',
    keyUrl: '',
    isLocal: true,
    noKey: true,
    pricing: { input: 0, output: 0, currency: 'USD', free: true },
  },
  ollama: {
    name: 'Ollama (local)',
    baseUrl: (typeof import.meta !== 'undefined' && import.meta.env?.VITE_OLLAMA_HOST
      ? import.meta.env.VITE_OLLAMA_HOST.replace(/\/+$/, '')
      : 'http://127.0.0.1:11434') + '/v1',
    models: [],
    default: '',
    publicModels: true,
    noKey: true,
    isOllama: true,
    isLocal: true,
    offlineReady: true,
    keyUrl: 'https://ollama.com/download',
    pricing: { input: 0, output: 0, currency: 'USD', free: true },
  },
  gemini: {
    name: 'Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    models: [],
    default: '',
    preferred: ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-2.5-pro'],
    keyUrl: 'https://aistudio.google.com/apikey',
    pricing: {
      'gemini-2.5-pro': { input: 1.25, output: 5.00 },
      'gemini-2.5-flash': { input: 0.075, output: 0.30 },
      'gemini-2.0-flash': { input: 0.075, output: 0.30 },
      'gemini-1.5-pro': { input: 1.25, output: 5.00 },
      'gemini-1.5-flash': { input: 0.075, output: 0.30 },
      default: { input: 0.075, output: 0.30 },
    },
  },
  groq: {
    name: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    models: [],
    default: '',
    preferred: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'gemma2-9b-it'],
    keyUrl: 'https://console.groq.com',
    pricing: { input: 0, output: 0, currency: 'USD', free: true },
  },
  openrouter: {
    name: 'OpenRouter (100+ models)',
    baseUrl: 'https://openrouter.ai/api/v1',
    models: [],
    default: '',
    // Unlike every other provider here, OpenRouter had no curated list at
    // all — with `default` empty, testProvider's no-model fallback picks the
    // ALPHABETICALLY-FIRST of OpenRouter's 100+ live models (many paid-only,
    // deprecated, or moderation/embedding models), so a fresh key's very
    // first ping could land on a dead one. Free-tier-first, known-reliable.
    preferred: [
      'meta-llama/llama-3.3-70b-instruct:free',
      'google/gemma-3-27b-it:free',
      'deepseek/deepseek-chat:free',
      'openai/gpt-4o-mini',
      'anthropic/claude-3-5-haiku',
    ],
    keyUrl: 'https://openrouter.ai/keys',
    pricing: { input: 0, output: 0, currency: 'USD', note: 'Per-model pricing via OpenRouter' },
  },
  openai: {
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    models: [],
    default: '',
    preferred: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'o4-mini'],
    keyUrl: 'https://platform.openai.com/api-keys',
    pricing: {
      'gpt-4.1': { input: 2.00, output: 8.00 },
      'gpt-4.1-mini': { input: 0.40, output: 1.60 },
      'gpt-4o': { input: 2.50, output: 10.00 },
      'gpt-4o-mini': { input: 0.15, output: 0.60 },
      'o4-mini': { input: 1.10, output: 4.40 },
      'o3': { input: 2.00, output: 8.00 },
      'o1-preview': { input: 15.00, output: 60.00 },
      'o1-mini': { input: 3.00, output: 12.00 },
      'gpt-4-turbo': { input: 10.00, output: 30.00 },
      'gpt-3.5-turbo': { input: 0.50, output: 1.50 },
      default: { input: 0.15, output: 0.60 },
    },
  },
  anthropic: {
    name: 'Anthropic (Claude)',
    baseUrl: 'https://api.anthropic.com/v1',
    models: [],
    default: '',
    preferred: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-20250219', 'claude-3-5-sonnet-20241022', 'claude-3-5-haiku-20241022'],
    keyUrl: 'https://console.anthropic.com/settings/api-keys',
    isAnthropic: true,
    needsProxy: true,
    pricing: {
      'claude-opus-4-20250514': { input: 15.00, output: 75.00 },
      'claude-sonnet-4-20250514': { input: 3.00, output: 15.00 },
      'claude-3-7-sonnet-20250219': { input: 3.00, output: 15.00 },
      'claude-3-5-sonnet-20241022': { input: 3.00, output: 15.00 },
      'claude-3-5-haiku-20241022': { input: 0.25, output: 1.25 },
      'claude-3-opus-20240229': { input: 15.00, output: 75.00 },
      default: { input: 3.00, output: 15.00 },
    },
  },
  xai: {
    name: 'xAI Grok',
    baseUrl: 'https://api.x.ai/v1',
    models: [],
    default: '',
    preferred: ['grok-3-mini', 'grok-3', 'grok-2-1212'],
    keyUrl: 'https://console.x.ai/',
    pricing: {
      'grok-3': { input: 3.00, output: 15.00 },
      'grok-3-mini': { input: 0.30, output: 0.50 },
      'grok-2-1212': { input: 2.00, output: 10.00 },
      default: { input: 0.30, output: 0.50 },
    },
  },
  deepseek: {
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    models: [],
    default: '',
    preferred: ['deepseek-chat', 'deepseek-reasoner'],
    keyUrl: 'https://platform.deepseek.com/api_keys',
    pricing: {
      'deepseek-chat': { input: 0.14, output: 0.28 },
      'deepseek-reasoner': { input: 0.55, output: 2.19 },
      default: { input: 0.14, output: 0.28 },
    },
  },
  mistral: {
    name: 'Mistral AI',
    baseUrl: 'https://api.mistral.ai/v1',
    models: [],
    default: '',
    preferred: ['mistral-small-latest', 'mistral-large-latest', 'codestral-latest'],
    keyUrl: 'https://console.mistral.ai/api-keys',
    pricing: {
      'mistral-large-latest': { input: 2.00, output: 6.00 },
      'mistral-small-latest': { input: 0.20, output: 0.60 },
      'codestral-latest': { input: 0.20, output: 0.60 },
      default: { input: 0.20, output: 0.60 },
    },
  },
  perplexity: {
    name: 'Perplexity (Web-grounded)',
    baseUrl: 'https://api.perplexity.ai',
    models: [],
    default: '',
    preferred: ['sonar', 'sonar-pro', 'sonar-reasoning'],
    keyUrl: 'https://www.perplexity.ai/settings/api',
    pricing: {
      'sonar': { input: 1.00, output: 1.00 },
      'sonar-pro': { input: 3.00, output: 15.00 },
      'sonar-reasoning': { input: 1.00, output: 5.00 },
      default: { input: 1.00, output: 1.00 },
    },
  },
  cohere: {
    name: 'Cohere',
    baseUrl: 'https://api.cohere.com/compatibility/v1',
    models: [],
    default: '',
    preferred: ['command-r-plus', 'command-r7b-12-2024'],
    keyUrl: 'https://dashboard.cohere.com/api-keys',
    pricing: {
      'command-r-plus': { input: 3.00, output: 15.00 },
      'command-r': { input: 0.50, output: 1.50 },
      default: { input: 0.50, output: 1.50 },
    },
  },
  cerebras: {
    name: 'Cerebras',
    baseUrl: 'https://api.cerebras.ai/v1',
    models: [],
    default: '',
    preferred: ['llama3.3-70b', 'llama3.1-8b'],
    keyUrl: 'https://cloud.cerebras.ai',
    pricing: { input: 0, output: 0, currency: 'USD', free: true },
  },
}

function withProviderUsage(telemetry, usage, provider) {
  if (!usage) return telemetry
  return {
    ...telemetry,
    promptTokens: usage.promptTokens || 0,
    completionTokens: usage.completionTokens || 0,
    totalTokens: usage.totalTokens || (usage.promptTokens || 0) + (usage.completionTokens || 0),
    usageSource: 'provider',
    usageProvider: provider,
  }
}

/**
 * Per-model adaptive max-token limits.
 * Prevents sending tiny maxTokens to big models (wastes context) and sending huge
 * values to small models (causes 400s). Keyed by case-insensitive substring match.
 */
const MODEL_MAX_TOKENS = [
  // Context-window giants — high output limits
  { match: /gemini-2\.5-pro/i,               max: 65536 },
  { match: /gemini-2\.5-flash/i,             max: 32768 },
  { match: /gemini-2\.0-flash/i,             max: 16384 },
  { match: /gemini-1\.5-pro/i,               max: 32768 },
  { match: /gemini-1\.5-flash/i,             max: 16384 },
  { match: /claude-(?:sonnet|opus)-4|claude-4/i, max: 64000 },
  { match: /claude-3-7/i,                    max: 64000 },
  { match: /claude-3-5/i,                    max: 32768 },
  { match: /claude-3-haiku/i,                max: 8192  },
  { match: /claude-3-opus/i,                 max: 32768 },
  { match: /gpt-4\.1/i,                      max: 32768 },
  { match: /gpt-4o/i,                        max: 16384 },
  { match: /gpt-4-turbo/i,                   max: 8192  },
  { match: /gpt-4\.5/i,                      max: 16384 },
  { match: /o[134]-mini/i,                   max: 65536 },
  { match: /o[134]/i,                        max: 65536 },
  { match: /deepseek-(?:r1|reasoner)/i,      max: 32768 },
  { match: /deepseek-(?:chat|v3)/i,          max: 16384 },
  { match: /qwen-2\.5-coder|qwen-2\.5-72b|qwen-max|qwen-plus/i, max: 16384 },
  { match: /qwen/i,                          max: 8192  },
  { match: /llama-3\.3-70b|llama-3-70b/i,   max: 8192  },
  { match: /llama-3\.1-8b|llama-3-8b/i,     max: 8192  },
  { match: /gemma-[23]/i,                    max: 8192  },
  { match: /phi-4/i,                         max: 8192  },
  { match: /nemotron-.*70b/i,                max: 8192  },
  { match: /nemotron-.*super/i,              max: 32768 },
  { match: /mistral-large/i,                 max: 16384 },
  { match: /mistral-small/i,                 max: 8192  },
  { match: /codestral/i,                     max: 16384 },
  { match: /sonar/i,                         max: 8192  },
  { match: /grok-3/i,                        max: 32768 },
  { match: /grok-2/i,                        max: 16384 },
  { match: /cerebras|llama3\.3-70b|llama3\.1-8b/i, max: 8192 },
]

/** Return the recommended maxTokens for a model, or a conservative fallback. */
export function getModelMaxTokens(modelId, fallback = 8192) {
  if (!modelId) return fallback
  for (const { match, max } of MODEL_MAX_TOKENS) {
    if (match.test(modelId)) return max
  }
  return fallback
}

export const THINKING_EFFORTS = {
  low: { id: 'low', label: 'Low', shortLabel: 'Low', description: 'Fast · light reasoning', reasoningEffort: 'low', anthropicBudget: 1024, minMaxTokens: 8192 },
  medium: { id: 'medium', label: 'Medium', shortLabel: 'Med', description: 'Balanced speed & depth', reasoningEffort: 'medium', anthropicBudget: 4096, minMaxTokens: 16384 },
  high: { id: 'high', label: 'High', shortLabel: 'High', description: 'Deep multi-step reasoning', reasoningEffort: 'high', anthropicBudget: 8192, minMaxTokens: 24576 },
  extra_high: { id: 'extra_high', label: 'Extra High', shortLabel: 'Max', description: 'Maximum reasoning depth', reasoningEffort: 'high', anthropicBudget: 16384, minMaxTokens: 32768 },
}

export function resolveThinkingConfig(effort, modelId = '') {
  const key = THINKING_EFFORTS[effort] ? effort : null
  if (!key) return null
  const cfg = THINKING_EFFORTS[key]
  const modelCap = getModelMaxTokens(modelId, 32768)
  return {
    ...cfg,
    maxTokens: Math.min(modelCap, cfg.minMaxTokens),
  }
}

/**
 * Capability flags per provider — what each supports natively.
 * Used to suppress unsupported params before sending (prevents 400s).
 */
const PROVIDER_CAPABILITIES = {
  anthropic:   { tools: true,  vision: true,  streaming: true,  promptCaching: true  },
  openai:      { tools: true,  vision: true,  streaming: true,  promptCaching: false },
  gemini:      { tools: true,  vision: true,  streaming: true,  promptCaching: false },
  groq:        { tools: true,  vision: false, streaming: true,  promptCaching: false },
  openrouter:  { tools: true,  vision: true,  streaming: true,  promptCaching: false },
  nvidia:      { tools: false, vision: false, streaming: true,  promptCaching: false },
  deepseek:    { tools: true,  vision: false, streaming: true,  promptCaching: false },
  mistral:     { tools: true,  vision: false, streaming: true,  promptCaching: false },
  perplexity:  { tools: false, vision: false, streaming: true,  promptCaching: false },
  cohere:      { tools: true,  vision: false, streaming: true,  promptCaching: false },
  xai:         { tools: true,  vision: true,  streaming: true,  promptCaching: false },
  cerebras:    { tools: true,  vision: false, streaming: true,  promptCaching: false },
  ollama:      { tools: true,  vision: true,  streaming: true,  promptCaching: false },
  local:       { tools: false, vision: false, streaming: true,  promptCaching: false },
  chromeai:    { tools: false, vision: false, streaming: true,  promptCaching: false },
}

export function getProviderCapabilities(providerId, modelId = '') {
  // NVIDIA NIM is a mixed catalog: some endpoints support native OpenAI
  // function tools while others do not. Keep the provider default conservative,
  // then opt in for models whose NIM reference explicitly exposes `tools`.
  if (providerId === 'nvidia' && /(?:nemotron-3\.5-(?:super(?:-vl)?-120b-a12b|lightning-30b-a3b|bolt-e4b)|qwen3\.5-122b-a10b)/i.test(String(modelId))) {
    return { ...PROVIDER_CAPABILITIES.nvidia, tools: true }
  }
  return PROVIDER_CAPABILITIES[providerId] || { tools: true, vision: false, streaming: true, promptCaching: false }
}

// Custom providers merged at runtime
let _customProviders = {}
export function registerCustomProviders(custom) { _customProviders = custom || {} }
export function getProviders() {
  const merged = { ...PROVIDERS }
  for (const [id, custom] of Object.entries(_customProviders || {})) {
    const builtin = PROVIDERS[id]
    const isOllamaLike = id === 'ollama' || custom?.isOllama || (custom?.baseUrl && /:11434/i.test(custom.baseUrl)) || (custom?.name && /ollama/i.test(custom.name))
    merged[id] = {
      ...(isOllamaLike && builtin ? builtin : {}),
      ...custom,
      ...(isOllamaLike ? { isOllama: true, isLocal: true, noKey: true, publicModels: true, offlineReady: true } : {}),
    }
  }
  return merged
}
export function getProviderModels(providerId) { return getProviders()[providerId]?.models || [] }
export function getDefaultModel(providerId) { return getProviders()[providerId]?.default || '' }
// The RAW built-in table, bypassing custom_providers overrides. Saving a
// provider via Quick Add (addProvider in api.js) can reuse a built-in id
// (e.g. 'nvidia') and thereby SHADOW its curated `preferred` model list —
// getProviders()[id] would then return the custom override, which has none.
// This is the one place that still gets the original curated list so it can
// be carried forward into the saved custom record instead of being lost.
export function getBuiltinProvider(id) { return PROVIDERS[id] || null }

export function normalizeModelName(m) {
  if (!m) return ''
  if (typeof m === 'string') {
    const trimmed = m.trim()
    return trimmed === '[object Object]' ? '' : trimmed
  }
  if (typeof m === 'object') {
    if (typeof m.id === 'string' && m.id.trim() && m.id !== '[object Object]') return m.id.trim()
    if (typeof m.name === 'string' && m.name.trim() && m.name !== '[object Object]') return m.name.trim()
    if (typeof m.model === 'string' && m.model.trim() && m.model !== '[object Object]') return m.model.trim()
    if (typeof m.value === 'string' && m.value.trim() && m.value !== '[object Object]') return m.value.trim()
  }
  const str = String(m || '').trim()
  return str === '[object Object]' ? '' : str
}

/**
 * Smart fetch — direct for CORS-friendly providers, proxied via /api/llm-proxy for others.
 * On localhost: Vite dev server proxy handles /api/llm-proxy.
 * On production: Firebase Cloud Function handles /api/llm-proxy.
 */
// Cloudflare Worker URL (VITE_LLM_PROXY_BASE). Empty → same-origin /api/llm-proxy,
// which the Vite plugin serves in dev.
// Guarded (not a bare `import.meta.env.X`): this file is also imported by the
// standalone MCP server (mcp-server/server.mjs) under plain Node, where
// import.meta.env does not exist at all — an unguarded read threw before
// this module could finish loading, taking every tool that transitively
// imports it (moretools' thesaurus/country_info via tools/http.js) down
// with it. Same guard style already used a few lines up for the Ollama
// baseUrl.
const FIRST_PARTY_WEB_PROXY = 'https://yogatik-llm-proxy.yogatik.workers.dev'
const PROXY_BASE = ((typeof import.meta !== 'undefined' && (import.meta.env?.VITE_LLM_PROXY_BASE || import.meta.env?.VITE_CORS_PROXY)) || '').replace(/\/+$/, '')
const isLocalhost = typeof location !== 'undefined' && /^(localhost|127\.0\.0\.1)$/.test(location.hostname)
const isFirstPartyWebOrigin = typeof location !== 'undefined' && /^(?:yogatik\.web\.app|yogatik\.firebaseapp\.com)$/i.test(location.hostname)

/** Extract clean, human-readable message from JSON API errors */
export function parseProviderError(status, rawText) {
  try {
    const data = JSON.parse(rawText)
    const msg = data.error?.message || data.error?.detail || data.message || data.detail || (typeof data.error === 'string' ? data.error : null)
    if (msg) return msg
  } catch { /* not JSON */ }
  return rawText ? `${status}: ${rawText.slice(0, 300)}` : `Provider request failed (${status})`
}

/** Private proxy we control: Vite dev plugin on localhost, Worker in prod. */
export function getProxyEndpoint() {
  if (isLocalhost) return '/api/llm-proxy'
  if (PROXY_BASE) return PROXY_BASE
  return isFirstPartyWebOrigin ? FIRST_PARTY_WEB_PROXY : null
}

export function proxyAvailable() { return Boolean(isElectron || getProxyEndpoint()) }

// In the Electron desktop app the main process strips CORS for provider hosts,
// so the renderer calls providers DIRECTLY (no Cloudflare worker needed) — the
// same model native desktop AI apps use. This removes the desktop dependency on
// a deployed proxy + a baked-in VITE_LLM_PROXY_BASE.
const isElectron = typeof window !== 'undefined' && !!window.__YOGATIK_ELECTRON__
const isNvidiaHost = (url) => typeof url === 'string' && url.includes('://integrate.api.nvidia.com')

// Nothing should hang forever: a stalled proxy or provider previously left the
// UI on "Connecting…" with no way out but the Stop button.
// Set to 600s (10 minutes) for massive models (such as Nemotron 550B) and deep multi-tool reasoning turns.
const REQUEST_TIMEOUT = 600_000

// Speed presets for remote providers (NVIDIA, OpenRouter, Groq, OpenAI, etc.).
// Lower temperature + lower max_tokens = faster time-to-first-token and fewer output tokens.
// Speed tiers: 'fast' (speed-optimized), 'balanced' (default), 'quality' (max output).
export const SPEED_PRESETS = {
  fast: { temperature: 0.3, maxTokens: 512, timeoutMs: 60_000 },
  balanced: { temperature: 0.7, maxTokens: 2048, timeoutMs: 120_000 },
  quality: { temperature: 1.0, maxTokens: 8192, timeoutMs: 300_000 },
}

// Per-provider overrides for speed presets (models known to be fast on specific providers).
// NVIDIA Nemotron Nano / OpenRouter small models can run with very low max_tokens.
export const PROVIDER_SPEED_OVERRIDES = {
  nvidia: {
    fast: { temperature: 0.2, maxTokens: 256, timeoutMs: 45_000 },
    balanced: { temperature: 0.5, maxTokens: 1024, timeoutMs: 90_000 },
    quality: { temperature: 0.8, maxTokens: 4096, timeoutMs: 180_000 },
  },
  openrouter: {
    fast: { temperature: 0.3, maxTokens: 512, timeoutMs: 60_000 },
    balanced: { temperature: 0.7, maxTokens: 2048, timeoutMs: 120_000 },
    quality: { temperature: 1.0, maxTokens: 8192, timeoutMs: 300_000 },
  },
  groq: {
    fast: { temperature: 0.2, maxTokens: 512, timeoutMs: 30_000 },
    balanced: { temperature: 0.7, maxTokens: 2048, timeoutMs: 90_000 },
    quality: { temperature: 1.0, maxTokens: 8192, timeoutMs: 240_000 },
  },
  openai: {
    fast: { temperature: 0.3, maxTokens: 512, timeoutMs: 60_000 },
    balanced: { temperature: 0.7, maxTokens: 2048, timeoutMs: 120_000 },
    quality: { temperature: 1.0, maxTokens: 8192, timeoutMs: 300_000 },
  },
}

// Speed tier constants — used by the smart router to prefer fast providers/models.
export const SPEED_TIER_FAST = 'fast'
export const SPEED_TIER_BALANCED = 'balanced'
export const SPEED_TIER_SLOW = 'slow'

// Rolling latency samples per provider+model key.
// Tracks TTFT (time-to-first-token) and full-response latency for routing decisions.
const LATENCY_SAMPLES = new Map() // key: `${provider}:${model}` -> { ttftMs: number[], totalMs: number[], tokPerSec: number[] }
const MAX_LATENCY_SAMPLES = 60

function latencyKey(providerId, modelId) {
  return `${providerId}:${(modelId || '').toLowerCase()}`
}

function pushSample(arr, value) {
  arr.push(value)
  if (arr.length > MAX_LATENCY_SAMPLES) arr.shift()
}

/**
 * Record a latency measurement for a provider+model call.
 * Call this from streamChat / chatComplete after each response completes.
 *
 * @param {string} providerId
 * @param {string} modelId
 * @param {object} m
 * @param {number} m.ttftMs - time to first token in ms
 * @param {number} m.totalMs - total request time in ms
 * @param {number} m.tokPerSec - tokens per second
 * @param {number} m.tokenCount - total tokens generated
 */
export function recordLatency(providerId, modelId, { ttftMs = 0, totalMs = 0, tokPerSec = 0, tokenCount = 0 } = {}) {
  const key = latencyKey(providerId, modelId)
  let entry = LATENCY_SAMPLES.get(key)
  if (!entry) {
    entry = { ttftMs: [], totalMs: [], tokPerSec: [], tokenCount: 0, count: 0 }
    LATENCY_SAMPLES.set(key, entry)
  }
  pushSample(entry.ttftMs, ttftMs)
  pushSample(entry.totalMs, totalMs)
  pushSample(entry.tokPerSec, tokPerSec)
  entry.tokenCount = tokenCount
  entry.count = (entry.count || 0) + 1
}

function percentile(arr, p) {
  if (!arr.length) return 0
  const sorted = [...arr].sort((a, b) => a - b)
  const idx = Math.ceil((p / 100) * sorted.length) - 1
  return sorted[Math.max(0, Math.min(idx, sorted.length - 1))]
}

/**
 * Get aggregated latency stats for a provider+model key.
 * Returns p50/p95 TTFT, p50/p95 total latency, avg tok/sec, sample count.
 */
export function getLatencyStats(providerId, modelId) {
  const entry = LATENCY_SAMPLES.get(latencyKey(providerId, modelId))
  if (!entry) return null
  return {
    provider: providerId,
    model: modelId,
    ttftP50Ms: Math.round(percentile(entry.ttftMs, 50)),
    ttftP95Ms: Math.round(percentile(entry.ttftMs, 95)),
    totalP50Ms: Math.round(percentile(entry.totalMs, 50)),
    totalP95Ms: Math.round(percentile(entry.totalMs, 95)),
    avgTokPerSec: entry.tokPerSec.length
      ? Math.round((entry.tokPerSec.reduce((a, b) => a + b, 0) / entry.tokPerSec.length) * 10) / 10
      : 0,
    sampleCount: entry.count,
  }
}

/**
 * Get all latency stats (every tracked provider+model).
 */
export function getAllLatencyStats() {
  const out = {}
  for (const [key] of LATENCY_SAMPLES) {
    const [provider, ...rest] = key.split(':')
    const model = rest.join(':')
    out[key] = getLatencyStats(provider, model)
  }
  return out
}

/**
 * Classify a provider+model into a speed tier based on recent latency history.
 * 'fast' if p50 TTFT < 600ms and p50 total < 4s; 'slow' if p50 TTFT > 2s or p50 total > 12s.
 */
export function getSpeedTier(providerId, modelId) {
  const stats = getLatencyStats(providerId, modelId)
  if (!stats || stats.sampleCount < 3) return SPEED_TIER_BALANCED
  if (stats.ttftP50Ms < 600 && stats.totalP50Ms < 4000) return SPEED_TIER_FAST
  if (stats.ttftP50Ms > 2000 || stats.totalP50Ms > 12000) return SPEED_TIER_SLOW
  return SPEED_TIER_BALANCED
}

function getSpeedPreset(providerId, tier = 'balanced') {
  // Preset configs per speed tier
  return {}
}

function withTimeout(options, ms = REQUEST_TIMEOUT) {
  const timeout = AbortSignal.timeout(ms)
  const signal = options?.signal
    ? (AbortSignal.any ? AbortSignal.any([options.signal, timeout]) : options.signal)
    : timeout
  return { ...options, signal }
}

async function smartFetch(url, rawOptions, prov, timeoutMs) {
  const options = withTimeout(rawOptions, timeoutMs)
  // Desktop: always direct (main process handles CORS).
  if (isElectron) return fetch(url, options)

  const endpoint = getProxyEndpoint()

  // Providers known to block browser CORS directly (like NVIDIA NIM and Anthropic) must go through proxy
  const requiresProxy = Boolean(
    prov?.needsProxy ||
    prov?.isAnthropic ||
    isNvidiaHost(url) ||
    (typeof url === 'string' && (url.includes('integrate.api.nvidia.com') || url.includes('api.anthropic.com'))) ||
    (prov?.baseUrl && (prov.baseUrl.includes('integrate.api.nvidia.com') || prov.baseUrl.includes('api.anthropic.com')))
  )

  if (requiresProxy) {
    if (!endpoint) throw new Error('This provider requires the CORS proxy, which is not configured.')
    return fetch(endpoint, { ...options, headers: { ...options.headers, 'X-Target-URL': url } })
  }

  const isLocalUrl = typeof url === 'string' && /^(https?:\/\/)?(127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\])(:\d+)?/i.test(url)

  // Try direct fetch first for CORS-compliant providers
  try {
    return await fetch(url, options)
  } catch (directErr) {
    // If user cancelled, don't fallback to proxy
    if (directErr?.name === 'AbortError' || options.signal?.aborted) throw directErr

    // If direct browser fetch failed (e.g. CORS preflight blocked on custom provider endpoint)
    // and proxy is configured, seamlessly fallback to proxy (never for private/localhost addresses)
    if (endpoint && !isLocalUrl) {
      try {
        return await fetch(endpoint, { ...options, headers: { ...options.headers, 'X-Target-URL': url } })
      } catch (proxyErr) {
        if (proxyErr?.name === 'AbortError' || options.signal?.aborted) throw proxyErr
      }
    }
    throw directErr
  }
}

/** Reuse the provider transport for non-chat inference endpoints such as NVIDIA video generation. */
export function fetchProviderRequest(url, options, provider = {}) {
  return smartFetch(url, options, provider, REQUEST_TIMEOUT)
}

/**
 * Ensure OpenAI/NVIDIA API compliant message order for function/tool calling.
 * Strict providers reject requests if a user reminder message is placed immediately after
 * tool results before the assistant responds. Folds trailing reminders into preceding tool message.
 */
export function sanitizeMessagesForToolCalling(messages = []) {
  if (!Array.isArray(messages) || messages.length <= 1) return messages
  const sanitized = []
  for (let i = 0; i < messages.length; i++) {
    const current = messages[i]
    const prev = sanitized[sanitized.length - 1]

    if (
      current?.role === 'user' &&
      prev?.role === 'tool' &&
      typeof current.content === 'string' &&
      /reminder|folder access|system note/i.test(current.content)
    ) {
      if (typeof prev.content === 'string') {
        prev.content += `\n\n[Instruction: ${current.content}]`
      }
      continue
    }

    sanitized.push({ ...current })
  }
  return sanitized
}

/**
 * Convert OpenAI-format message history to Anthropic native message format.
 *
 * Anthropic is strict:
 * - No `role: "system"` messages (must be pulled out to `body.system`).
 * - No `role: "tool"` messages — tool results must be `role: "user"` with
 *   `content: [{ type: "tool_result", tool_use_id, content }]`.
 * - Assistant messages that issued tool calls must carry `tool_use` content
 *   blocks; an empty `content` field causes the
 *   "model output must contain either output text or tool calls" 400 error.
 * - Consecutive same-role messages must be merged (Anthropic rejects them).
 */
export function toAnthropicMessages(messages = []) {
  const out = []

  for (const m of messages) {
    if (m.role === 'system') continue // stripped — goes to body.system

    if (m.role === 'tool') {
      // OpenAI tool result → Anthropic user message with tool_result block.
      const last = out[out.length - 1]
      const toolResultBlock = {
        type: 'tool_result',
        tool_use_id: m.tool_call_id || m.id || 'unknown',
        content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''),
      }
      if (last?.role === 'user' && Array.isArray(last.content)) {
        // Merge consecutive tool results into the same user turn.
        last.content.push(toolResultBlock)
      } else {
        out.push({ role: 'user', content: [toolResultBlock] })
      }
      continue
    }

    if (m.role === 'assistant') {
      const contentBlocks = []

      // Preserve any existing text content.
      if (typeof m.content === 'string' && m.content.trim()) {
        contentBlocks.push({ type: 'text', text: m.content })
      } else if (Array.isArray(m.content)) {
        for (const b of m.content) {
          if (b.type === 'text' && b.text?.trim()) contentBlocks.push(b)
          else if (b.type === 'tool_use') contentBlocks.push(b) // already native
        }
      }

      // Convert OpenAI tool_calls to Anthropic tool_use blocks.
      if (Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
        for (const tc of m.tool_calls) {
          let parsedInput = {}
          try { parsedInput = typeof tc.function?.arguments === 'string' ? JSON.parse(tc.function.arguments) : (tc.function?.arguments ?? {}) } catch { /* keep empty */ }
          contentBlocks.push({
            type: 'tool_use',
            id: tc.id || `call_${Math.random().toString(36).slice(2, 10)}`,
            name: tc.function?.name || tc.name || 'unknown',
            input: parsedInput,
          })
        }
      }

      // Anthropic rejects assistant messages with empty content — fallback to a space.
      if (contentBlocks.length === 0) {
        contentBlocks.push({ type: 'text', text: '...' })
      }

      // Merge with previous assistant turn if consecutive (Anthropic rejects same-role runs).
      const last = out[out.length - 1]
      if (last?.role === 'assistant' && Array.isArray(last.content)) {
        last.content.push(...contentBlocks)
      } else {
        out.push({ role: 'assistant', content: contentBlocks })
      }
      continue
    }

    if (m.role === 'user') {
      const normalised = {
        role: 'user',
        content: typeof m.content === 'string'
          ? m.content
          : (Array.isArray(m.content) ? m.content : String(m.content ?? '')),
      }
      // Merge consecutive user turns (Anthropic rejects them).
      const last = out[out.length - 1]
      if (last?.role === 'user') {
        if (typeof last.content === 'string' && typeof normalised.content === 'string') {
          last.content += '\n' + normalised.content
        } else {
          // At least one is an array — coerce both and concat.
          const a = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : last.content
          const b = typeof normalised.content === 'string' ? [{ type: 'text', text: normalised.content }] : normalised.content
          last.content = [...a, ...b]
        }
      } else {
        out.push(normalised)
      }
      continue
    }
  }

  return out
}

/**
 * Retry on rate limits, gateway timeouts (524), and transient upstream failures.
 * Honours Retry-After when present, else exponential backoff with jitter.
 */
// 520/522/524 are Cloudflare edge errors: the worker could not get a timely
// response from the provider. Worth retrying — free-tier model cold starts
// routinely blow past the 100s edge timeout on the first request of the day.
const RETRY_STATUS = new Set([429, 500, 502, 503, 504, 520, 522, 524])

async function fetchWithRetry(url, options, prov, { retries = 5, onStatus, timeoutMs = REQUEST_TIMEOUT } = {}) {
  let attempt = 0
  for (;;) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(new DOMException('Timeout', 'TimeoutError')), timeoutMs)

      // Combine caller signal + timeout signal
      let combinedSignal = controller.signal
      if (options?.signal) {
        if (options.signal.aborted) {
          clearTimeout(timer)
          throw options.signal.reason || new DOMException('Aborted', 'AbortError')
        }
        combinedSignal = AbortSignal.any ? AbortSignal.any([options.signal, controller.signal]) : options.signal
      }

      try {
        const resp = await smartFetch(url, { ...options, signal: combinedSignal }, prov)
        clearTimeout(timer)
        if (!RETRY_STATUS.has(resp.status) || attempt >= retries || options?.signal?.aborted) {
          return resp
        }

        attempt++
        onStatus?.(resp.status === 429
          ? `Rate limited — retrying immediately (${attempt}/${retries})…`
          : `Provider error ${resp.status} — reconnecting immediately (${attempt}/${retries})…`)
      } catch (err) {
        clearTimeout(timer)
        if (err.name === 'AbortError' || options?.signal?.aborted) {
          throw err
        }
        if (attempt < retries && (isTransientError(err) || RETRY_STATUS.has(err.status))) {
          attempt++
          onStatus?.(`Connection issue (${err.message || 'retrying'}) — reconnecting immediately (${attempt}/${retries})…`)
          continue
        }
        throw err
      }
    }
  }

// In-flight request deduplication: prevents the same prompt being fired twice
// (e.g. React StrictMode double-mount, rapid submit clicks, chat switch race).
const _INFLIGHT_STREAMS = new Map()

// Per-model cache of optional/default request parameters rejected by a provider
// with HTTP 400 (e.g. `presence_penalty` fixed at 0 on moonshotai/kimi-k3.1-pro),
// so subsequent turns omit them proactively without paying an extra 400 round-trip.
const UNSUPPORTED_MODEL_PARAMS = new Map()

export function _resetUnsupportedModelParams() {
  UNSUPPORTED_MODEL_PARAMS.clear()
}

const OPTIONAL_SAMPLING_PARAMS = ['presence_penalty', 'frequency_penalty', 'top_p', 'stream_options']

function getOmittedModelParams(provider, model, retriedOmitParams = []) {
  const key = `${provider}:${model}`
  return new Set([...(UNSUPPORTED_MODEL_PARAMS.get(key) || []), ...(Array.isArray(retriedOmitParams) ? retriedOmitParams : [])])
}

function rememberUnsupportedModelParams(provider, model, params = []) {
  if (!provider || !model || !params.length) return
  const key = `${provider}:${model}`
  const existing = UNSUPPORTED_MODEL_PARAMS.get(key) || new Set()
  for (const param of params) existing.add(param)
  UNSUPPORTED_MODEL_PARAMS.set(key, existing)
}

function detectRejectedOptionalParams(errText, body, alreadyOmitted = new Set()) {
  if (!errText || !body || typeof body !== 'object') return []
  const text = String(errText)
  const constraintRe = /(?:fixed at|not supported|unsupported|invalid|not allowed|not permitted|extra inputs?|remove the field|omit|unknown|extra_forbidden|unrecognized|cannot be|must be 0|must be 1)/i
  const rejected = new Set()

  if (/sampling parameters?.*(?:not supported|unsupported|not allowed|invalid)|(?:not supported|unsupported).*sampling parameters?/i.test(text)) {
    for (const field of ['top_p', 'presence_penalty', 'frequency_penalty']) {
      if (body[field] !== undefined && !alreadyOmitted.has(field)) rejected.add(field)
    }
  }

  for (const field of OPTIONAL_SAMPLING_PARAMS) {
    if (body[field] === undefined || alreadyOmitted.has(field)) continue
    const fieldPattern = new RegExp(`\\b${field.replace('_', '[_\\s]')}\\b`, 'i')
    if (fieldPattern.test(text) && constraintRe.test(text)) {
      rejected.add(field)
    }
  }

  // When a model rejects one auto-injected penalty (0.05), strip its sibling
  // default penalty too so we don't pay a second 400 round-trip on the next field.
  if (rejected.has('presence_penalty') && body.frequency_penalty === 0.05 && !alreadyOmitted.has('frequency_penalty')) {
    rejected.add('frequency_penalty')
  }
  if (rejected.has('frequency_penalty') && body.presence_penalty === 0.05 && !alreadyOmitted.has('presence_penalty')) {
    rejected.add('presence_penalty')
  }

  return [...rejected]
}

const DEFAULT_PAYLOAD_LIMIT_BYTES = 24 * 1024 * 1024
const NVIDIA_LARGE_PAYLOAD_LIMIT_BYTES = 60 * 1024 * 1024

function isPayloadLimitError(status, errText) {
  return status === 413
    || /payload.*(?:below\s+\d+\s*bytes|too large|exceed|size)|entity too large|request too large|67108864|26214400/i.test(String(errText || ''))
}

function serializedByteLength(value) {
  const json = typeof value === 'string' ? value : JSON.stringify(value)
  return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(json).length : json.length
}

function stripInlineDataUrlsFromContent(content, placeholder = '[inline image omitted to fit payload size limit]') {
  if (typeof content === 'string') {
    return content.replace(/data:(?:image|audio|video)\/[a-zA-Z0-9+.-]+;base64,[A-Za-z0-9+/=]{256,}/g, placeholder)
  }
  if (!Array.isArray(content)) return content
  return content.map((part) => {
    if (part?.type === 'image_url' && typeof part.image_url?.url === 'string' && part.image_url.url.startsWith('data:')) {
      return { type: 'text', text: placeholder }
    }
    if (part?.type === 'text' && typeof part.text === 'string') {
      return { ...part, text: stripInlineDataUrlsFromContent(part.text, placeholder) }
    }
    return part
  })
}

export function trimMessagesForPayloadLimit(messages = [], maxBytes = DEFAULT_PAYLOAD_LIMIT_BYTES, overheadBytes = 0) {
  if (!Array.isArray(messages) || !messages.length) return messages
  const budget = Math.max(512 * 1024, maxBytes - overheadBytes)
  if (serializedByteLength(messages) <= budget) return messages

  // Pass 1: strip inline data URLs from older turns while preserving the latest user turn's media.
  let lastImageMsgIdx = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    const content = messages[i]?.content
    const hasInline = typeof content === 'string'
      ? /data:(?:image|audio|video)\/[a-zA-Z0-9+.-]+;base64,[A-Za-z0-9+/=]{256,}/.test(content)
      : Array.isArray(content) && content.some(p => p?.type === 'image_url' && typeof p.image_url?.url === 'string' && p.image_url.url.startsWith('data:'))
    if (hasInline) { lastImageMsgIdx = i; break }
  }

  let candidate = messages.map((m, idx) => (idx < lastImageMsgIdx
    ? { ...m, content: stripInlineDataUrlsFromContent(m.content, '[earlier inline media omitted to fit payload limit]') }
    : m))
  if (serializedByteLength(candidate) <= budget) return candidate

  // Pass 2: drop older non-system messages, keeping system messages + most recent turns.
  const systemMsgs = candidate.filter(m => m.role === 'system')
  let nonSystem = candidate.filter(m => m.role !== 'system')
  while (nonSystem.length > 2 && serializedByteLength([...systemMsgs, ...nonSystem]) > budget) {
    nonSystem = nonSystem.slice(1)
  }
  candidate = [...systemMsgs, ...nonSystem]
  if (serializedByteLength(candidate) <= budget) return candidate

  // Pass 3: strip inline media even from remaining turns and truncate oversized text blobs.
  candidate = candidate.map(m => ({ ...m, content: stripInlineDataUrlsFromContent(m.content) }))
  if (serializedByteLength(candidate) <= budget) return candidate

  const perMsgCap = Math.max(4096, Math.floor(budget / Math.max(1, candidate.length * 2)))
  return candidate.map((m) => {
    if (typeof m.content === 'string' && m.content.length > perMsgCap) {
      return { ...m, content: `${m.content.slice(0, perMsgCap)}\n…[truncated to fit payload limit]` }
    }
    if (Array.isArray(m.content)) {
      return {
        ...m,
        content: m.content.map(part => (part?.type === 'text' && typeof part.text === 'string' && part.text.length > perMsgCap)
          ? { ...part, text: `${part.text.slice(0, perMsgCap)}\n…[truncated to fit payload limit]` }
          : part),
      }
    }
    return m
  })
}

export async function streamChat({
  provider, apiKey, model, messages, tools = null,
  temperature = 1.0, maxTokens = null, thinkingEffort = null, signal, onToken, onToolCall, onDone, onError, onStatus,
  retriedWithoutTools = false, onToolsRejected = null, retriedFixedTemp = false, retriedOmitTemp = false,
  retriedContextTrim = false, retriedUnsupportedPenalties = false, retriedWithoutEffort = false, retriedOmitParams = [], retriedPayloadTrim = false,
  providerOptions = null, responseFormat = null,
  streamRetryCount = 0, transportRetries,
  dedupe = false,   // Set true to enable in-flight deduplication for identical requests
}) {
  const prov = getProviders()[provider]
  if (!prov) throw new Error(`Unknown provider: ${provider}`)

  const cleanModel = normalizeModelName(model) || normalizeModelName(prov.default) || normalizeModelName(prov.preferred?.[0]) || (typeof prov.models?.[0] === 'string' ? prov.models[0] : '')
  const omittedModelParams = getOmittedModelParams(provider, cleanModel, retriedOmitParams)
  const thinkingCfg = retriedWithoutEffort ? null : resolveThinkingConfig(thinkingEffort, cleanModel)
  let requestProviderOptions = providerOptions
  if (retriedWithoutEffort && providerOptions && typeof providerOptions === 'object') {
    requestProviderOptions = { ...providerOptions }
    delete requestProviderOptions.effort
    delete requestProviderOptions.reasoning_effort
    delete requestProviderOptions.reasoningEffort
    if (requestProviderOptions.options && typeof requestProviderOptions.options === 'object') {
      requestProviderOptions.options = { ...requestProviderOptions.options }
      delete requestProviderOptions.options.effort
      delete requestProviderOptions.options.reasoning_effort
      delete requestProviderOptions.options.reasoningEffort
    }
  }

  // ── Adaptive maxTokens: if not explicitly provided, use per-model sensible defaults
  const baseMaxTokens = maxTokens || getModelMaxTokens(cleanModel, prov.isAnthropic ? 4096 : null)
  const resolvedMaxTokens = thinkingCfg
    ? Math.max(baseMaxTokens || 0, thinkingCfg.maxTokens) || thinkingCfg.maxTokens
    : baseMaxTokens

  if (provider === 'local') {
    const { streamLocal } = await import('./localLLM')
    return streamLocal({ model: cleanModel, messages, temperature, tools, signal, onToken, onToolCall, onDone, onError, onStatus })
  }

  // Chrome's built-in Gemini Nano — browser built-in
  if (provider === 'chromeai') {
    const { streamChromeAI } = await import('./chromeAI')
    return streamChromeAI({ model: cleanModel, messages, temperature, tools, signal, onToken, onToolCall, onDone, onError, onStatus })
  }

  const isOllamaProvider = provider === 'ollama' || prov?.isOllama || /:11434/i.test(prov?.baseUrl || '')

  if (!apiKey && !prov.noKey && !isOllamaProvider) {
    onError?.(new Error(`${prov.name || provider} API key is missing. Add a valid key in Provider settings.`))
    return
  }

  // Hoist temperature flags before the Ollama IPC branch — both that branch
  // and the main HTTP path use them. Declaring them only after the IPC block
  // caused a ReferenceError for every Electron + Ollama user (bug fix).
  const isNoTempModel = /(^|\/)(o[134](-mini|-preview)?|deepseek-r1|gpt-4o-realtime)/i.test(cleanModel)
  const isReasoningModel = isReasoningModelId(cleanModel) || /r1|reasoner|thinking/i.test(cleanModel)
    || /r1|reasoner|thinking/i.test(cleanModel)
  const shouldOmitTemp = retriedOmitTemp || isNoTempModel
  const isFixedTemp = (isReasoningModel && !shouldOmitTemp) || retriedFixedTemp

  if (isOllamaProvider && typeof window !== 'undefined' && window.__YOGATIK_OLLAMA__?.chatStream) {
    const reasoningTagger = createReasoningTagger()
    const localOptions = { ...(providerOptions?.options || providerOptions || {}) }
    delete localOptions.effort
    const localEffortLimit = isReasoningModel
      ? getModelMaxTokens(cleanModel, 32768)
      : resolvedMaxTokens
    const localEffortTokens = providerOptions?.effort
      ? budgetFor(providerOptions.effort, { reasoning: isReasoningModel, maxOutput: localEffortLimit }, maxTokens, localEffortLimit)
      : resolvedMaxTokens
    return new Promise((resolve) => {
      window.__YOGATIK_OLLAMA__.chatStream({
        model: cleanModel,
        messages: sanitizeMessagesForToolCalling(messages),
        temperature: shouldOmitTemp ? undefined : (isFixedTemp ? 1.0 : Math.max(0.2, temperature)),
        maxTokens: localEffortTokens,
        tools: tools && tools.length ? tools : null,
        options: {
          num_ctx: Math.min(localEffortTokens ? localEffortTokens * 4 : 8192, 16384),
          ...localOptions,
        },
        signal,
        onChunk: ({ content, reasoning }) => {
          if (reasoning) {
            const tagged = reasoningTagger.tag(reasoning)
            if (tagged) onToken?.(tagged)
          }
          if (content) {
            const endReasoning = reasoningTagger.end()
            if (endReasoning) onToken?.(endReasoning)
            onToken?.(content)
          }
        },
        onToolCall: (tc) => {
          if (Array.isArray(tc)) {
            tc.forEach(item => onToolCall?.(item))
          } else {
            onToolCall?.(tc)
          }
        },
        onDone: (telemetry) => {
          const tail = reasoningTagger.end()
          if (tail) onToken?.(tail)
          const usage = extractUsageFromResponse(telemetry, 'ollama') || (
            Number.isFinite(telemetry?.promptTokens) || Number.isFinite(telemetry?.completionTokens)
              ? {
                  promptTokens: telemetry.promptTokens || 0,
                  completionTokens: telemetry.completionTokens || 0,
                  totalTokens: telemetry.totalTokens || (telemetry.promptTokens || 0) + (telemetry.completionTokens || 0),
                }
              : null
          )
          onDone?.(withProviderUsage(telemetry, usage, 'ollama'))
          resolve()
        },
        onError: (err) => {
          onError?.(err)
          resolve()
        },
      })
    })
  }

  const headers = { 'Content-Type': 'application/json' }
  if (prov.isAnthropic) {
    // Anthropic uses x-api-key instead of Bearer, plus version, beta prompt caching, and browser access headers
    if (apiKey) headers['x-api-key'] = apiKey
    headers['anthropic-version'] = '2023-06-01'
    headers['anthropic-beta'] = 'prompt-caching-2024-07-31'
    headers['anthropic-dangerous-direct-browser-access'] = 'true'
  } else if (apiKey || !prov.noKey) {
    headers['Authorization'] = `Bearer ${apiKey}`
  }
  if (provider === 'openrouter') {
    headers['HTTP-Referer'] = 'https://yogatik.app'
    headers['X-Title'] = 'Yogatik'
  }

  // Temperature and reasoning flags hoisted above for Ollama IPC & standard chat completion

  let endpoint = `${prov.baseUrl}/chat/completions`
  // Place `model` and `stream` first so both sit well inside the first 65,536
  // bytes of JSON (NVIDIA NIM accepts up to 64 MiB instead of 25 MiB when present early).
  const body = {
    model: cleanModel,
    stream: true,
  }

  if (isOllamaProvider) {
    body.options = {
      num_ctx: Math.min(resolvedMaxTokens ? resolvedMaxTokens * 4 : 8192, 16384),
      ...(requestProviderOptions?.options || {}),
    }
  }

  if (shouldOmitTemp || omittedModelParams.has('temperature')) {
    // Model route rejects the temperature parameter completely
  } else if (isFixedTemp) {
    body.temperature = 1.0
  } else {
    body.temperature = Math.max(0.2, temperature)
    if (!omittedModelParams.has('top_p')) body.top_p = 0.95
  }

  if (resolvedMaxTokens && Number.isFinite(resolvedMaxTokens)) {
    const isOpenAIReasoning = /(^|\/)o[134](?:-mini|-preview)?$/i.test(cleanModel)
    if (isOpenAIReasoning) {
      body.max_completion_tokens = resolvedMaxTokens
    } else {
      body.max_tokens = resolvedMaxTokens
      if (provider === 'openai' || isReasoningModel) body.max_completion_tokens = resolvedMaxTokens
    }
  }

  if (provider === 'openrouter' && (isReasoningModel || /r1|deepseek/i.test(cleanModel))) {
    body.include_reasoning = true
  }

  if (thinkingCfg && !retriedWithoutEffort && !prov.isAnthropic && !prov.baseUrl.includes('anthropic')) {
    const supportsReasoningEffort = isReasoningModel || (provider === 'openai' && /(^|\/)(o[134]|gpt-5)/i.test(cleanModel))
    if (supportsReasoningEffort) {
      body.reasoning_effort = thinkingCfg.reasoningEffort
    }
  }

  // Add mild anti-repetition penalty for standard OpenAI/NVIDIA endpoints to prevent N-gram degeneration loops
  // (Skip for reasoning models or routes that reject sampling parameters)
  if (!retriedUnsupportedPenalties && !prov.isAnthropic && !prov.baseUrl.includes('anthropic') && !isFixedTemp && !shouldOmitTemp) {
    if (!omittedModelParams.has('presence_penalty')) body.presence_penalty = 0.05
    if (!omittedModelParams.has('frequency_penalty')) body.frequency_penalty = 0.05
  }

  const maxPayloadBytes = provider === 'nvidia' ? NVIDIA_LARGE_PAYLOAD_LIMIT_BYTES : DEFAULT_PAYLOAD_LIMIT_BYTES
  let requestMessages = sanitizeMessagesForToolCalling(messages)
  const caps = getProviderCapabilities(provider, cleanModel)

  if (prov.isAnthropic) {
    endpoint = `${prov.baseUrl}/messages`
    body.max_tokens = resolvedMaxTokens || 4096

    // Enable Anthropic thinking only for Claude 3.7 / Claude 4+ models that support extended thinking
    const isClaudeThinking = /claude-(?:3-7|4|(?:sonnet|opus|haiku)-4)/i.test(cleanModel)
    if (!retriedWithoutEffort && (isClaudeThinking || isReasoningModel)) {
      const budget = thinkingCfg
        ? thinkingCfg.anthropicBudget
        : Math.min(16384, Math.max(1024, Math.floor((body.max_tokens || 4096) / 2)))
      body.thinking = { type: 'enabled', budget_tokens: budget }
      if (body.max_tokens <= budget) {
        body.max_tokens = budget + 4096
      }
      body.temperature = 1.0 // Anthropic strictly requires temperature=1.0 when thinking is enabled
    }

    // Extract system prompt text (Anthropic uses a separate `system` field).
    const systemParts = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n')
    if (systemParts) {
      body.system = [
        {
          type: 'text',
          text: systemParts,
          cache_control: { type: 'ephemeral' },
        },
      ]
    }
    // Convert full OpenAI-format history → Anthropic native format.
    const anthropicMessages = toAnthropicMessages(messages)
    body.messages = anthropicMessages.length ? anthropicMessages : [{ role: 'user', content: 'hello' }]
  } else {
    body.messages = requestMessages
  }

  if (tools && tools.length > 0 && caps.tools) {
    body.tools = tools
    // NVIDIA NIM has mixed per-model tool support; use native tool choice only
    // for the model endpoints whose NIM schema advertises it.
    if ((!prov.needsProxy || caps.tools) && !prov.isAnthropic) body.tool_choice = 'auto'
  }

  // ── Suppress unsupported tool calls for providers that don't support them
  if (!caps.tools && body.tools) {
    delete body.tools
    delete body.tool_choice
  }

  // Provider-specific options (e.g., Anthropic thinking, OpenAI reasoning, effort ladder)
  if (requestProviderOptions && typeof requestProviderOptions === 'object') {
    if (requestProviderOptions.effort && prov.isAnthropic && body.thinking?.type === 'enabled') {
      const chosen = resolveEffortLevel(requestProviderOptions.effort, { reasoning: true })
      const thinkingBudget = Math.min(16384, chosen?.ceiling ?? 16384)
      body.thinking.budget_tokens = thinkingBudget
      body.max_tokens = Math.max(body.max_tokens || 4096, thinkingBudget + 2048)
    } else if (requestProviderOptions.effort && !prov.isAnthropic) {
      const outputLimit = isReasoningModel ? getModelMaxTokens(cleanModel, 32768) : (resolvedMaxTokens || 32768)
      const modelMeta = { reasoning: isReasoningModel, maxOutput: outputLimit }
      const patch = effortPatchFor(requestProviderOptions.effort, modelMeta)
      if (patch) Object.assign(body, patch)
      else {
        const effortTokens = budgetFor(requestProviderOptions.effort, modelMeta, maxTokens, outputLimit)
        body.max_tokens = effortTokens
        if (provider === 'openai' || isReasoningModel) body.max_completion_tokens = effortTokens
      }
    }
    const { effort: _ignoredEffort, ...restOpts } = requestProviderOptions
    Object.assign(body, restOpts)
  }

  // Some OpenAI-compatible model routes accept penalty fields only at zero.
  // When a provider identifies that constraint, retry once without either
  // optional penalty rather than failing the user's turn.
  if (retriedUnsupportedPenalties) {
    delete body.presence_penalty
    delete body.frequency_penalty
  }

  // Structured output (JSON mode) — only for OpenAI-compatible providers
  if (responseFormat && typeof responseFormat === 'object' && !prov.isAnthropic) {
    body.response_format = responseFormat
  }

  // Request final SSE usage where these providers document support. NVIDIA
  // NIM accepts the OpenAI-compatible stream_options field; OpenRouter uses
  // its own usage.include flag.
  if (provider === 'nvidia' || provider === 'openai') {
    if (!omittedModelParams.has('stream_options')) body.stream_options = { ...(body.stream_options || {}), include_usage: true }
  } else if (provider === 'openrouter') {
    body.usage = { ...(body.usage || {}), include: true }
  }

  let bodyJson = JSON.stringify(body)
  if (!prov.isAnthropic && serializedByteLength(bodyJson) > maxPayloadBytes) {
    const overhead = Math.max(0, serializedByteLength(JSON.stringify({ ...body, messages: [] })))
    body.messages = trimMessagesForPayloadLimit(requestMessages, maxPayloadBytes, overhead)
    bodyJson = JSON.stringify(body)
  }

  // ── In-flight deduplication: return the same promise for identical concurrent requests
  if (dedupe) {
    const dedupeKey = `${provider}:${cleanModel}:${JSON.stringify(messages?.slice(-2)?.map(m => m.content?.slice?.(0, 120)))}`
    if (_INFLIGHT_STREAMS.has(dedupeKey)) {
      return _INFLIGHT_STREAMS.get(dedupeKey)
    }
    const streamPromise = streamChat({
      provider, apiKey, model: cleanModel, messages, tools,
      temperature, maxTokens, thinkingEffort, signal, onToken, onToolCall, onDone, onError, onStatus,
      retriedWithoutTools, onToolsRejected, retriedFixedTemp, retriedOmitTemp,
      retriedContextTrim, retriedUnsupportedPenalties, retriedWithoutEffort, retriedOmitParams, retriedPayloadTrim, providerOptions, responseFormat, transportRetries, streamRetryCount,
      dedupe: false, // prevent infinite dedup loop
    })
    _INFLIGHT_STREAMS.set(dedupeKey, streamPromise)
    streamPromise.finally(() => _INFLIGHT_STREAMS.delete(dedupeKey))
    return streamPromise
  }

  const streamStartTime = performance.now()
  let firstTokenTime = null
  let tokenCount = 0

  try {
    const resp = await fetchWithRetry(endpoint, {
      method: 'POST', headers, body: bodyJson, signal,
    }, prov, { onStatus, retries: transportRetries })

    if (!resp.ok) {
      const err = await resp.text()
      const displayModelName = cleanModel || prov.name || provider

      // A renamed/withdrawn model 400s (NVIDIA does not 404 it). Surface it as
      // a model error so the caller prunes it — NOT as "tools rejected", which
      // would waste a second call in prompted mode on the same dead model.
      const modelGone = resp.status === 400 &&
        /does not exist|not found|unknown model|invalid model|no such model|no models provided/i.test(err) &&
        /model/i.test(err)
      if (modelGone) {
        onError?.(new Error(
          `"${displayModelName}" not found or unavailable. ${err.slice(0, 200)}`
        ))
        return
      }

      const isFixedZeroPenaltyError = /\b(?:presence|frequency)_penalty\b[\s\S]{0,200}\b(?:fixed\s+at\s+0|must\s+be\s+0|set\s+it\s+to\s+0)\b/i.test(err)
      if (resp.status === 400 && isFixedZeroPenaltyError && !retriedUnsupportedPenalties
        && (body.presence_penalty !== undefined || body.frequency_penalty !== undefined)) {
        rememberUnsupportedModelParams(provider, cleanModel, ['presence_penalty', 'frequency_penalty'])
        return streamChat({
          provider, apiKey, model: cleanModel, messages, tools,
          temperature, maxTokens, signal, onToken, onToolCall, onDone, onError, onStatus,
          retriedWithoutTools, onToolsRejected, retriedFixedTemp, retriedOmitTemp,
          retriedContextTrim, retriedUnsupportedPenalties: true, retriedWithoutEffort, retriedOmitParams, retriedPayloadTrim,
          providerOptions, responseFormat, transportRetries, streamRetryCount,
        })
      }

      const rejectedParams = resp.status === 400 ? detectRejectedOptionalParams(err, body, omittedModelParams) : []
      if (rejectedParams.length) {
        rememberUnsupportedModelParams(provider, cleanModel, rejectedParams)
        return streamChat({
          provider, apiKey, model: cleanModel, messages, tools,
          temperature, maxTokens, thinkingEffort, signal, onToken, onToolCall, onDone, onError, onStatus,
          retriedWithoutTools, onToolsRejected, retriedFixedTemp, retriedOmitTemp, retriedContextTrim,
          retriedUnsupportedPenalties, retriedWithoutEffort, retriedPayloadTrim,
          retriedOmitParams: [...omittedModelParams, ...rejectedParams],
          providerOptions, responseFormat, transportRetries, streamRetryCount,
        })
      }

      // Many models simply do not accept a `tools` array and answer 400.
      // Tell the caller so it can fall back to prompted tool calling, which
      // keeps the tools working instead of dropping them.
      if (resp.status === 400 && tools?.length && !retriedWithoutTools) {
        // onDone must still fire — the caller awaits it before retrying.
        if (onToolsRejected) { onToolsRejected(); onDone?.(); return }
        return streamChat({
          provider, apiKey, model: cleanModel, messages, tools: null,
          temperature, maxTokens, thinkingEffort, signal, onToken, onToolCall, onDone, onError, onStatus,
          retriedWithoutTools: true,
          retriedFixedTemp, retriedOmitTemp, retriedContextTrim, retriedUnsupportedPenalties,
          providerOptions, responseFormat, transportRetries,
        })
      }
      // 1. Certain models or provider routes strictly forbid the temperature parameter
      // (e.g. "The parameter 'temperature' is not supported by this model route. Remove the field...")
      const isOmitTempError = /temperature.*(not supported|remove the field)|(not supported|remove the field).*temperature/i.test(err)
      if (resp.status === 400 && isOmitTempError && !retriedOmitTemp) {
        rememberUnsupportedModelParams(provider, cleanModel, ['temperature', 'top_p', 'presence_penalty', 'frequency_penalty'])
        return streamChat({
          provider, apiKey, model: cleanModel, messages, tools,
          temperature, maxTokens, thinkingEffort, signal, onToken, onToolCall, onDone, onError, onStatus,
          retriedWithoutTools, onToolsRejected,
          retriedFixedTemp,
          retriedOmitTemp: true,
          retriedContextTrim, retriedUnsupportedPenalties, retriedWithoutEffort, retriedOmitParams, retriedPayloadTrim, providerOptions, responseFormat, transportRetries,
        })
      }

      // 2. Certain reasoning models/routes strictly enforce temperature: 1.0 (between 1.0 and 1.0)
      const isFixedTempError = /temperature.*(supported.*between 1|only supports 1\.0)|unsupported.*value.*temperature/i.test(err)
      if (resp.status === 400 && isFixedTempError && !retriedFixedTemp) {
        rememberUnsupportedModelParams(provider, cleanModel, ['top_p', 'presence_penalty', 'frequency_penalty'])
        return streamChat({
          provider, apiKey, model: cleanModel, messages, tools,
          temperature: 1.0, maxTokens, thinkingEffort, signal, onToken, onToolCall, onDone, onError, onStatus,
          retriedWithoutTools, onToolsRejected,
          retriedFixedTemp: true,
          retriedOmitTemp, retriedContextTrim, retriedUnsupportedPenalties, retriedWithoutEffort, retriedOmitParams, retriedPayloadTrim, providerOptions, responseFormat, transportRetries,
        })
      }

      const isEffortError = /reasoning_effort|thinking.*(?:not supported|unsupported|not allowed|invalid)|(?:not supported|unsupported).*thinking/i.test(err)
      if (resp.status === 400 && isEffortError && !retriedWithoutEffort) {
        return streamChat({
          provider, apiKey, model: cleanModel, messages, tools,
          temperature, maxTokens, thinkingEffort, signal, onToken, onToolCall, onDone, onError, onStatus,
          retriedWithoutTools, onToolsRejected, retriedFixedTemp, retriedOmitTemp, retriedContextTrim,
          retriedUnsupportedPenalties, retriedWithoutEffort: true, retriedOmitParams, retriedPayloadTrim,
          providerOptions, responseFormat, transportRetries, streamRetryCount,
        })
      }

      if (isPayloadLimitError(resp.status, err) && !retriedPayloadTrim) {
        const matchLimit = err.match(/below\s+(\d+)\s*bytes/i)
        const targetBytes = matchLimit ? Math.max(512 * 1024, Math.floor(Number(matchLimit[1]) * 0.9)) : DEFAULT_PAYLOAD_LIMIT_BYTES
        const overhead = Math.max(0, serializedByteLength(JSON.stringify({ ...body, messages: [] })))
        const trimmed = trimMessagesForPayloadLimit(messages, targetBytes, overhead)
        onStatus?.('⚠️ Request payload exceeded provider byte limit — trimming older media/history & retrying…')
        return streamChat({
          provider, apiKey, model: cleanModel, messages: trimmed, tools,
          temperature, maxTokens, thinkingEffort, signal, onToken, onToolCall, onDone, onError, onStatus,
          retriedWithoutTools, onToolsRejected, retriedFixedTemp, retriedOmitTemp, retriedContextTrim,
          retriedUnsupportedPenalties, retriedWithoutEffort, retriedOmitParams, retriedPayloadTrim: true,
          providerOptions, responseFormat, transportRetries, streamRetryCount,
        })
      }

      // 3. Model context window or completion token limit exceeded (e.g. NVIDIA NIM's "Please reduce the length of the messages or completion.")
      const isContextLimitError = resp.status === 400 &&
        /reduce the length of the messages or completion|reduce the length|context_length_exceeded|maximum context length|too long.*token/i.test(err)
      if (isContextLimitError && !retriedContextTrim) {
        onStatus?.('⚠️ Context boundary reached — auto-trimming history & retrying…')
        // Progressive trimming: remove oldest non-system messages one at a time
        // instead of nuclear drop to [system, last]. This preserves recent context.
        let trimmed = messages
        if (messages?.length > 4) {
          const system = messages.filter(m => m.role === 'system')
          const nonSystem = messages.filter(m => m.role !== 'system')
          // Keep system + most recent 60% of conversation (at least 2 turns)
          const keepCount = Math.max(2, Math.floor(nonSystem.length * 0.6))
          trimmed = [...system, ...nonSystem.slice(-keepCount)]
        } else if (messages?.length > 2) {
          trimmed = [messages[0], messages[messages.length - 1]]
        }
        const reducedMaxTokens = resolvedMaxTokens ? Math.max(1024, Math.floor(resolvedMaxTokens / 2)) : (maxTokens || null)
        return streamChat({
          provider, apiKey, model: cleanModel, messages: trimmed, tools,
          temperature, thinkingEffort, signal, onToken, onToolCall, onDone, onError, onStatus,
          retriedWithoutTools, onToolsRejected,
          retriedFixedTemp,
          retriedOmitTemp,
          retriedContextTrim: true,
          retriedUnsupportedPenalties, retriedWithoutEffort, retriedOmitParams, retriedPayloadTrim,
          maxTokens: reducedMaxTokens,
          providerOptions, responseFormat, transportRetries,
        })
      }

      if (resp.status === 400) {
        const parsed = parseProviderError(resp.status, err)
        onError?.(new Error(parsed.length > 20 ? parsed : `"${displayModelName}" rejected the request (400): ${parsed}`))
        return
      }
      if (resp.status === 404) {
        onError?.(new Error(
          `The provider does not serve "${displayModelName}" on its chat endpoint (404). ` +
          `It may be a base (non-chat) model or recently withdrawn. Pick another model.`
        ))
        return
      }
      if (resp.status === 401) {
        onError?.(new Error(
          `${prov.name || provider} rejected the API key (401 Unauthorized). ` +
          `Check that the key is valid, active, and has available credits.`
        ))
        return
      }
      if (resp.status === 403) {
        onError?.(new Error(
          `${prov.name || provider} denied access (403 Forbidden). ` +
          `Check that this key and account are allowed to use the selected model.`
        ))
        return
      }
      if (resp.status === 503) {
        onError?.(new Error(
          `${prov.name || provider} is temporarily unavailable or overloaded (503). ` +
          `Retry shortly or choose another model.`
        ))
        return
      }
      if ([500, 502, 504, 520, 522, 524].includes(resp.status)) {
        onError?.(new Error(
          `The provider encountered a server error (${resp.status}). Large models on free tiers ` +
          `can experience cold-starts or capacity spikes. Try a smaller/faster model like LLaMA 3.3 70B.`
        ))
        return
      }
      onError?.(new Error("HTTP " + resp.status + ": " + parseProviderError(resp.status, err)))
      return
    }

    // Guard: a misconfigured proxy returns index.html with 200 — detect it
    // instead of silently yielding an empty answer.
    const ctype = resp.headers.get('content-type') || ''
    if (ctype.includes('text/html')) {
      onError?.(new Error(`LLM proxy misconfigured — ${getProxyEndpoint()} returned HTML instead of a stream.`))
      return
    }
    if (!resp.body) { onError?.(new Error('Empty response body from provider')); return }

    const reader = resp.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let toolCalls = {}
    let sawData = false
    let providerUsage = null
    // Per-stream: wraps the provider's separate reasoning channel in <think>.
    const reasoningTagger = createReasoningTagger()

    // Sniff the first chunk by shape rather than trusting Content-Type alone:
    // some gateways return 200 + application/json containing SSE frames, or an
    // SSE endpoint returns a 200 JSON error envelope.
    let firstReadDone = false
    let prefetchedChunk = null
    try {
      const first = await reader.read()
      if (first.done) {
        firstReadDone = true
      } else {
        const sample = decoder.decode(first.value, { stream: true })
        const trimmed = sample.trimStart()
        if (/^<!doctype|^<html/i.test(trimmed)) {
          reader.cancel().catch(() => {})
          onError?.(new Error(`LLM proxy misconfigured — ${getProxyEndpoint()} returned HTML instead of a stream.`))
          return
        }
        if (trimmed.startsWith('{') && !/\bdata:\s*/.test(trimmed)) {
          try {
            const parsedJson = JSON.parse(trimmed)
            if (parsedJson?.error) {
              reader.cancel().catch(() => {})
              onError?.(new Error(parseProviderError(resp.status || 502, trimmed)))
              return
            }
          } catch {
            // Incomplete JSON or SSE-like chunk; fall through to normal stream loop
          }
        }
        prefetchedChunk = sample
      }
    } catch (sniffErr) {
      reader.cancel().catch(() => {})
      throw sniffErr
    }

    // 90s between-chunk watchdog: 30s was too aggressive on iOS/mobile where
    // 300s (5-minute) between-chunk watchdog for massive models (e.g. 550B) with
    // progressive status updates at 30s, 60s, 120s, 180s, and 240s so the user sees live progress.
    const STREAM_CHUNK_TIMEOUT_MS = 300000
    while (!firstReadDone) {
      let chunkRes
      if (prefetchedChunk !== null) {
        chunkRes = { done: false, value: null, __decoded: prefetchedChunk }
        prefetchedChunk = null
      } else {
        // Chunk-stall watchdog: aborts if provider connection freezes mid-stream
        let chunkTimer, nudge30, nudge60, nudge120, nudge180, nudge240
        const chunkPromise = new Promise((_, reject) => {
          nudge30 = setTimeout(() => onStatus?.('⏳ Still working — waiting for the model…'), 30000)
          nudge60 = setTimeout(() => onStatus?.('⏳ Large model processing deep context, please wait…'), 60000)
          nudge120 = setTimeout(() => onStatus?.('⏳ Massive model reasoning in progress — holding connection open…'), 120000)
          nudge180 = setTimeout(() => onStatus?.('⏳ Model formulating response — connection healthy…'), 180000)
          nudge240 = setTimeout(() => onStatus?.('⏳ Heavy inference in progress — waiting for tokens…'), 240000)
          chunkTimer = setTimeout(() => {
            const err = new Error('Stream stalled — no tokens received from provider for 300s.')
            err.name = 'TimeoutError'
            reject(err)
          }, STREAM_CHUNK_TIMEOUT_MS)
        })

        const readPromise = reader.read().finally(() => {
          clearTimeout(chunkTimer)
          clearTimeout(nudge30)
          clearTimeout(nudge60)
          clearTimeout(nudge120)
          clearTimeout(nudge180)
          clearTimeout(nudge240)
        })
        try {
          chunkRes = await Promise.race([readPromise, chunkPromise])
        } catch (raceErr) {
          reader.cancel().catch(() => {})
          throw raceErr
        }
      }
      const { done, value, __decoded } = chunkRes
      if (done) break

      buffer += __decoded !== undefined ? __decoded : decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop()

      for (const raw of lines) {
        const line = raw.trim()                       // strips \r from CRLF streams
        if (!line.startsWith('data:')) continue       // some providers omit the space
        const payload = line.slice(5).trim()
        if (!payload || payload === '[DONE]') continue
        sawData = true
        try {
          const parsed = JSON.parse(payload)
          const chunkUsage = extractUsageFromStreamChunk(parsed, provider)
          if (chunkUsage) {
            // Anthropic sends input and output counts in separate events; keep
            // the latest non-zero side rather than losing the message_start count.
            providerUsage = {
              promptTokens: chunkUsage.promptTokens || providerUsage?.promptTokens || 0,
              completionTokens: chunkUsage.completionTokens || providerUsage?.completionTokens || 0,
              totalTokens: Math.max(
                chunkUsage.totalTokens || 0,
                (chunkUsage.promptTokens || providerUsage?.promptTokens || 0) +
                (chunkUsage.completionTokens || providerUsage?.completionTokens || 0),
              ),
            }
          }
          const delta = parsed.choices?.[0]?.delta

          // Reasoning channel FIRST. Reasoning models stream their scratch-work
          // in a SEPARATE field — reasoning_content on DeepSeek/NVIDIA,
          // reasoning on OpenRouter, thinking_delta on Anthropic. Reading only
          // delta.content discarded all of it, so the Thinking panel stayed
          // empty for exactly the models that reason most. The tagger wraps it
          // in <think> so splitReasoning handles it everywhere, instead of
          // teaching every consumer about a second channel.
          const reasonDelta = delta?.reasoning_content
            ?? delta?.reasoning
            ?? delta?.thought
            ?? delta?.thinking
            ?? delta?.reasoning_text
            ?? (parsed.delta?.type === 'thinking_delta' ? parsed.delta?.thinking : null)
            ?? (parsed.type === 'thinking_delta' ? parsed.delta?.thinking : null)
          if (reasonDelta) {
            if (firstTokenTime === null) firstTokenTime = performance.now()
            tokenCount += Math.max(1, Math.round((reasonDelta.length || 1) / 3.8))
            const out = reasoningTagger.reasoning(reasonDelta)
            if (out) onToken?.(out)
          }

          // Content token (OpenAI delta or Anthropic text_delta)
          if (delta?.content) {
            if (firstTokenTime === null) firstTokenTime = performance.now()
            tokenCount += Math.max(1, Math.round((delta.content.length || 1) / 3.8))
            const out = reasoningTagger.content(delta.content)
            if (out) onToken?.(out)
          } else if (parsed.type === 'content_block_delta' && parsed.delta?.text) {
            if (firstTokenTime === null) firstTokenTime = performance.now()
            tokenCount += Math.max(1, Math.round((parsed.delta.text.length || 1) / 3.8))
            const out = reasoningTagger.content(parsed.delta.text)
            if (out) onToken?.(out)
          }

          // If a runaway repetition/dots loop was detected and suppressed, cancel reader and terminate stream early
          if (reasoningTagger.isContentLoopSuppressed?.()) {
            try { reader.cancel() } catch {}
            break
          }

          // Streaming tool calls (OpenAI/Groq/OpenRouter format)
          if (delta?.tool_calls) {
            if (firstTokenTime === null) firstTokenTime = performance.now()
            for (const tc of delta.tool_calls) {
              const idx = tc.index ?? 0
              if (!toolCalls[idx]) {
                toolCalls[idx] = { id: tc.id || `call_${idx}`, name: tc.function?.name || '', arguments: '' }
              }
              if (tc.function?.name) toolCalls[idx].name = tc.function.name
              if (tc.function?.arguments) toolCalls[idx].arguments += tc.function.arguments
            }
          }
        } catch {
          // Skip unparseable SSE lines
        }
      }
    }

    // Guard: if stream completed without ANY data events, provider returned empty stream
    if (!sawData) {
      onError?.(new Error('Provider returned no stream data — check model name and API key.'))
      return
    }

    const remaining = Object.values(toolCalls).filter(tc => tc.name)
    for (const tc of remaining) {
      try { tc.parsedArgs = JSON.parse(tc.arguments) } catch { tc.parsedArgs = {} }
      onToolCall?.(tc)
    }

    // A reply that was ALL reasoning leaves the block open; close it so the
    // consumer sees reasoning rather than a half-open tag.
    const tail = reasoningTagger.end()
    if (tail) onToken?.(tail)

    const durationMs = Math.round(performance.now() - streamStartTime)
    const ttftMs = firstTokenTime ? Math.round(firstTokenTime - streamStartTime) : durationMs
    const genDurationSec = (performance.now() - (firstTokenTime || streamStartTime)) / 1000
    const tokPerSec = (tokenCount > 0 && genDurationSec > 0.05)
      ? Math.round((tokenCount / genDurationSec) * 10) / 10
      : 0
    const telemetry = withProviderUsage({ ttftMs, tokPerSec, tokenCount, durationMs }, providerUsage, provider)

    onDone?.(telemetry)
  } catch (err) {
    if (err.name === 'TimeoutError' && transportRetries !== 0 && streamRetryCount < 2 && !signal?.aborted) {
      const nextRetry = streamRetryCount + 1
      onStatus?.(`⏳ Model stream delayed (timeout) — auto-reconnecting and retrying (${nextRetry}/2)…`)
      return streamChat({
        provider, apiKey, model: cleanModel, messages, tools,
        temperature, maxTokens, thinkingEffort, signal, onToken, onToolCall, onDone, onError, onStatus,
        retriedWithoutTools, onToolsRejected, retriedFixedTemp, retriedOmitTemp,
        retriedContextTrim, retriedUnsupportedPenalties, retriedWithoutEffort, retriedOmitParams, retriedPayloadTrim, providerOptions, responseFormat, transportRetries,
        streamRetryCount: nextRetry,
      })
    }
    if (err.name === 'TimeoutError') {
      onError?.(new Error(`No response after ${REQUEST_TIMEOUT / 1000}s (10 minutes) — the provider or proxy is not responding.`))
    } else if (err.name === 'AbortError') {
      // Stop was pressed. onDone MUST still fire: the agent awaits this promise
      // and swallowing the abort left the whole turn (and the UI) hanging.
      const durationMs = Math.round(performance.now() - streamStartTime)
      const ttftMs = firstTokenTime ? Math.round(firstTokenTime - streamStartTime) : durationMs
      const genDurationSec = (performance.now() - (firstTokenTime || streamStartTime)) / 1000
      const tokPerSec = (tokenCount > 0 && genDurationSec > 0.05)
        ? Math.round((tokenCount / genDurationSec) * 10) / 10
        : 0
      onDone?.({ ttftMs, tokPerSec, tokenCount, durationMs })
    } else {
      if (isOllamaProvider) {
        const isConnError = /failed to fetch|networkerror|connection refused|econnrefused|failed to connect/i.test(err?.message || '')
        if (isConnError) {
          const isWeb = typeof window !== 'undefined' && window.location?.protocol?.startsWith('http')
          const helpMsg = isWeb
            ? `Could not reach local Ollama (127.0.0.1:11434): allow https://yogatik.web.app in OLLAMA_ORIGINS and restart Ollama, or use the Yogatik Desktop App.`
            : `Could not reach local Ollama daemon (127.0.0.1:11434). Please ensure Ollama is installed and running ('ollama serve') with model '${cleanModel}'.`
          const wrapped = new Error(helpMsg)
          wrapped.originalError = err
          onError?.(wrapped)
          return
        }
      }
      onError?.(err)
    }
  }
}

/** Non-streaming completion (for tool result processing) */
export async function chatComplete({ provider, apiKey, model, messages, tools, temperature = 0.7, maxTokens, timeoutMs = REQUEST_TIMEOUT, retries, speed }) {
  const prov = getProviders()[provider]
  if (!prov) throw new Error(`Unknown provider: ${provider}`)
  // Apply speed presets (fast / balanced / quality) when caller requests a speed tier.
  // Overrides temperature, max_tokens, and timeout for faster remote-provider inference.
  if (speed && speed !== 'balanced') {
    const preset = getSpeedPreset(provider, speed)
    if (preset.temperature !== undefined) temperature = preset.temperature
    if (preset.maxTokens !== undefined) maxTokens = preset.maxTokens
    if (preset.timeoutMs !== undefined) timeoutMs = preset.timeoutMs
  }
  if (!apiKey && !prov.noKey && provider !== 'ollama' && !prov.isOllama) {
    throw new Error(`${prov.name || provider} API key is missing. Add a valid key in Provider settings.`)
  }
  const cleanModel = normalizeModelName(model) || normalizeModelName(prov?.default) || normalizeModelName(prov?.preferred?.[0]) || (typeof prov?.models?.[0] === 'string' ? prov.models[0] : '')
  const resolvedMax = maxTokens || getModelMaxTokens(cleanModel, 2048)
  if (provider === 'local') {
    const { streamLocal } = await import('./localLLM')
    let content = ''
    let streamError = null
    await streamLocal({
      model: cleanModel,
      messages,
      temperature,
      onToken: (token) => { content += token },
      onError: (error) => { streamError = error },
    })
    if (streamError) throw streamError
    return { choices: [{ message: { content } }], model: cleanModel }
  }
  const headers = { 'Content-Type': 'application/json' }
  if (prov?.isAnthropic) {
    if (apiKey) headers['x-api-key'] = apiKey
    headers['anthropic-version'] = '2023-06-01'
    headers['anthropic-beta'] = 'prompt-caching-2024-07-31'
    headers['anthropic-dangerous-direct-browser-access'] = 'true'
  } else if (apiKey || !prov?.noKey) {
    headers['Authorization'] = `Bearer ${apiKey}`
  }
  if (provider === 'openrouter') {
    headers['HTTP-Referer'] = 'https://yogatik.app'
    headers['X-Title'] = 'Yogatik'
  }
  const isNoTempModel = /(^|\/)(o[13](-mini|-preview)?|deepseek-r1|gpt-4o-realtime)/i.test(cleanModel)
  const isReasoningModel = /(^|\/)(o[13](-mini|-preview)?|nemotron-.*ultra|deepseek-r1)/i.test(cleanModel)
  const omittedModelParams = getOmittedModelParams(provider, cleanModel)
  let endpoint = `${prov.baseUrl}/chat/completions`
  const body = {
    model: cleanModel,
    ...(prov?.isAnthropic ? {} : { stream: false }),
  }
  if (isNoTempModel || omittedModelParams.has('temperature')) {
    // Model route rejects the temperature parameter completely
  } else if (isReasoningModel) {
    body.temperature = 1.0
  } else {
    body.temperature = temperature
  }
  if (resolvedMax) {
    body.max_tokens = resolvedMax
    if (provider === 'openai' || isReasoningModel) body.max_completion_tokens = resolvedMax
  }
  const caps2 = getProviderCapabilities(provider, cleanModel)

  if (prov?.isAnthropic) {
    endpoint = `${prov.baseUrl}/messages`
    body.max_tokens = resolvedMax || 2048
    const systemParts = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n')
    if (systemParts) {
      body.system = [
        {
          type: 'text',
          text: systemParts,
          cache_control: { type: 'ephemeral' },
        },
      ]
    }
    const anthropicMessages = toAnthropicMessages(messages)
    body.messages = anthropicMessages.length ? anthropicMessages : [{ role: 'user', content: 'hello' }]
  } else {
    body.messages = sanitizeMessagesForToolCalling(messages)
  }

  if (caps2.tools && tools?.length) { body.tools = tools; body.tool_choice = 'auto' }

  const maxPayloadBytes2 = provider === 'nvidia' ? NVIDIA_LARGE_PAYLOAD_LIMIT_BYTES : DEFAULT_PAYLOAD_LIMIT_BYTES
  let bodyJson2 = JSON.stringify(body)
  if (!prov?.isAnthropic && serializedByteLength(bodyJson2) > maxPayloadBytes2) {
    const overhead = Math.max(0, serializedByteLength(JSON.stringify({ ...body, messages: [] })))
    body.messages = trimMessagesForPayloadLimit(body.messages, maxPayloadBytes2, overhead)
    bodyJson2 = JSON.stringify(body)
  }

  const resp = await fetchWithRetry(endpoint, {
    method: 'POST', headers, body: bodyJson2,
  }, prov, { timeoutMs, retries })
  if (!resp.ok) {
    const raw = await resp.text()
    const isOmitTempError = /temperature.*(not supported|remove the field)|(not supported|remove the field).*temperature/i.test(raw)
    const isFixedTempError = /temperature.*(supported.*between 1|only supports 1\.0)|unsupported.*value.*temperature/i.test(raw)
    const rejectedParams = resp.status === 400 ? detectRejectedOptionalParams(raw, body, omittedModelParams) : []
    if (isPayloadLimitError(resp.status, raw) && !prov?.isAnthropic) {
      const matchLimit = raw.match(/below\s+(\d+)\s*bytes/i)
      const targetBytes = matchLimit ? Math.max(512 * 1024, Math.floor(Number(matchLimit[1]) * 0.9)) : DEFAULT_PAYLOAD_LIMIT_BYTES
      const overhead = Math.max(0, serializedByteLength(JSON.stringify({ ...body, messages: [] })))
      body.messages = trimMessagesForPayloadLimit(body.messages, targetBytes, overhead)
      const retryResp = await fetchWithRetry(endpoint, {
        method: 'POST', headers, body: JSON.stringify(body),
      }, prov, { timeoutMs, retries })
      if (retryResp.ok) return retryResp.json()
    } else if (resp.status === 400 && isOmitTempError && body.temperature !== undefined) {
      rememberUnsupportedModelParams(provider, cleanModel, ['temperature', 'top_p', 'presence_penalty', 'frequency_penalty'])
      delete body.temperature
      delete body.top_p
      delete body.presence_penalty
      delete body.frequency_penalty
      const retryResp = await fetchWithRetry(endpoint, {
        method: 'POST', headers, body: JSON.stringify(body),
      }, prov, { timeoutMs, retries })
      if (retryResp.ok) return retryResp.json()
    } else if (resp.status === 400 && isFixedTempError && body.temperature !== 1.0) {
      rememberUnsupportedModelParams(provider, cleanModel, ['top_p', 'presence_penalty', 'frequency_penalty'])
      body.temperature = 1.0
      delete body.top_p
      delete body.presence_penalty
      delete body.frequency_penalty
      const retryResp = await fetchWithRetry(endpoint, {
        method: 'POST', headers, body: JSON.stringify(body),
      }, prov, { timeoutMs, retries })
      if (retryResp.ok) return retryResp.json()
    } else if (rejectedParams.length) {
      rememberUnsupportedModelParams(provider, cleanModel, rejectedParams)
      for (const param of rejectedParams) delete body[param]
      const retryResp = await fetchWithRetry(endpoint, {
        method: 'POST', headers, body: JSON.stringify(body),
      }, prov, { timeoutMs, retries })
      if (retryResp.ok) return retryResp.json()
    }
    throw new Error(parseProviderError(resp.status, raw))
  }
  const data = await resp.json()
  if (prov?.isAnthropic && Array.isArray(data.content)) {
    const text = data.content
      .filter(b => b.type === 'text' && b.text)
      .map(b => b.text)
      .join('\n\n')
    if (text) {
      return { choices: [{ message: { content: text } }], model: data.model }
    }
  }
  return data
}

const INFLIGHT_MODELS = new Map()

/**
 * Fetch available models dynamically from provider's /v1/models endpoint.
 * Providers flagged `publicModels` (NVIDIA) work without a key.
 * Loads all models exposed by the provider.
 */
export async function fetchLiveModels(providerId, apiKey) {
  const prov = getProviders()[providerId]
  // Keyless providers (Ollama, on-device) don't need an API key.
  // For keyed providers, bail early if no key is supplied.
  const isOllamaLike = providerId === 'ollama' || prov?.isOllama || (prov?.baseUrl && /:11434/i.test(prov.baseUrl)) || (prov?.name && /ollama/i.test(prov.name))
  const isKeyless = isOllamaLike || prov?.noKey || prov?.isLocal
  if (!prov) return []
  if (!isKeyless && !prov.publicModels && !apiKey) return []

  // In Electron desktop app, probe the local daemon over IPC directly (fastest & bypasses browser networking)
  if (isOllamaLike && typeof window !== 'undefined' && window.__YOGATIK_OLLAMA__?.list) {
    try {
      const direct = await window.__YOGATIK_OLLAMA__.list()
      if (Array.isArray(direct) && direct.length > 0) {
        const ids = [...new Set(direct.map(m => normalizeModelName(m?.name || m?.model || m)).filter(Boolean))]
          .sort((a, b) => a.localeCompare(b))
        if (ids.length > 0) return ids
      }
    } catch {}
  }

  const dedupeKey = `${providerId}:${isKeyless ? 'keyless' : (apiKey || '').slice(0, 8)}`
  if (INFLIGHT_MODELS.has(dedupeKey)) {
    return INFLIGHT_MODELS.get(dedupeKey)
  }

  const p = (async () => {
    try {
      const headers = {}
      if (prov.isAnthropic) {
        if (apiKey) headers['x-api-key'] = apiKey
        headers['anthropic-version'] = '2023-06-01'
        headers['anthropic-dangerous-direct-browser-access'] = 'true'
      } else if (apiKey) {
        headers['Authorization'] = `Bearer ${apiKey}`
      }
      if (providerId === 'openrouter' || prov.baseUrl?.includes('openrouter')) {
        headers['HTTP-Referer'] = 'https://yogatik.app'
        headers['X-Title'] = 'Yogatik'
      }

      // Use a short timeout for local daemons — fail fast if Ollama isn't running
      // On hosted HTTPS pages (non-localhost), avoid spamming CORS-blocked localhost probes
      // repeatedly by caching a failed Ollama probe for 30s.
      const isHostedHttps = typeof window !== 'undefined'
        && window.location?.protocol === 'https:'
        && !['localhost', '127.0.0.1'].includes(window.location?.hostname || '')
      if (isOllamaLike && isHostedHttps && fetchLiveModels._ollamaCooldownUntil > Date.now()) {
        return []
      }
      const timeoutMs = isKeyless ? 4000 : 20000
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)

      const baseUrlClean = (prov.baseUrl || 'http://127.0.0.1:11434/v1').replace(/\/+$/, '')
      const targetUrl = isOllamaLike && !baseUrlClean.endsWith('/v1') ? `${baseUrlClean}/v1/models` : `${baseUrlClean}/models`
      let resp
      try {
        resp = await smartFetch(targetUrl, { method: 'GET', headers, signal: controller.signal }, prov)
      } catch (fetchErr) {
        if (isOllamaLike && isHostedHttps) {
          fetchLiveModels._ollamaCooldownUntil = Date.now() + 30000
          // A CORS-blocked hosted-web request cannot succeed through the
          // native /api/tags fallback either. That fallback used raw fetch,
          // bypassed this cooldown, and generated a second console error.
          return []
        }
        throw fetchErr
      } finally {
        clearTimeout(timer)
      }
      if (!resp.ok) {
        // Fallback for Ollama native /api/tags if /v1/models didn't answer
        if (isOllamaLike) {
          try {
            const tagsUrl = `${baseUrlClean.replace(/\/v1\/?$/, '')}/api/tags`
            const tagsResp = await smartFetch(tagsUrl, { method: 'GET' }, prov)
            if (tagsResp.ok) {
              const tagsData = await tagsResp.json().catch(() => null)
              const list = tagsData?.models || []
              const ids = [...new Set(list.map(m => normalizeModelName(m?.name || m?.model || m)).filter(Boolean))]
                .sort((a, b) => a.localeCompare(b))
              if (ids.length) return ids
            }
          } catch {}
        }
        if (resp.status !== 401 && resp.status !== 403) {
          const errText = await resp.text().catch(() => '')
          const msg = parseProviderError(resp.status, errText)
          console.warn(`[fetchLiveModels] ${providerId} returned ${resp.status}:`, msg)
        }
        return []
      }

      const contentType = resp.headers.get('content-type') || ''
      if (!contentType.includes('application/json')) return []

      let data = await resp.json()
      const modelList = [...(data.data || data.models || [])]
      const cursors = new Set()
      const paginationSignal = AbortSignal.timeout(timeoutMs)
      while (prov.isAnthropic && data.has_more && data.last_id && !cursors.has(data.last_id)) {
        cursors.add(data.last_id)
        const nextUrl = new URL(targetUrl)
        nextUrl.searchParams.set('after_id', data.last_id)
        const next = await smartFetch(nextUrl.toString(), { method: 'GET', headers, signal: paginationSignal }, prov)
        if (!next.ok) return []
        data = await next.json()
        modelList.push(...(data.data || []))
      }
      const ids = [...new Set(modelList.map(m => normalizeModelName(m?.id || m?.name || m?.model || m)).filter(id => id && id.length > 0 && id !== '[object Object]'))]
        .sort((a, b) => a.localeCompare(b))
      return ids
    } catch (err) {
      // Secondary fallback for Ollama native /api/tags on connection errors
      if (isOllamaLike) {
        try {
          const baseUrlClean = (prov.baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '')
          const tagsUrl = `${baseUrlClean.replace(/\/v1\/?$/, '')}/api/tags`
          const tagsResp = await fetch(tagsUrl, { method: 'GET' })
          if (tagsResp.ok) {
            const tagsData = await tagsResp.json().catch(() => null)
            const list = tagsData?.models || []
            const ids = [...new Set(list.map(m => normalizeModelName(m?.name || m?.model || m)).filter(Boolean))]
              .sort((a, b) => a.localeCompare(b))
            if (ids.length) return ids
          }
        } catch {}
      }
      if (providerId !== 'ollama') {
        console.warn(`[fetchLiveModels] ${providerId} error:`, err?.message)
      }
      return []
    }
  })().finally(() => {
    INFLIGHT_MODELS.delete(dedupeKey)
  })

  INFLIGHT_MODELS.set(dedupeKey, p)
  return p
}

/**
 * Query provider's /models endpoint with explicit error reporting.
 * Useful for validating an API key and fetching models when saving a provider.
 */
export async function queryProviderModels(providerId, apiKey, customProv = null) {
  const prov = customProv || getProviders()[providerId]
  if (!prov) return { success: false, error: 'Provider configuration not found.' }
  const isOllamaLike = providerId === 'ollama' || prov?.isOllama || (prov?.baseUrl && /:11434/i.test(prov.baseUrl)) || (prov?.name && /ollama/i.test(prov.name))
  const isKeyless = isOllamaLike || prov.noKey || prov.isLocal
  if (!isKeyless && !apiKey) return { success: false, error: 'Please enter an API key.' }

  // Check desktop IPC directly if Ollama
  if (isOllamaLike && typeof window !== 'undefined' && window.__YOGATIK_OLLAMA__?.list) {
    try {
      const direct = await window.__YOGATIK_OLLAMA__.list()
      if (Array.isArray(direct) && direct.length > 0) {
        const ids = [...new Set(direct.map(m => normalizeModelName(m?.name || m?.model || m)).filter(Boolean))]
          .sort((a, b) => a.localeCompare(b))
        if (ids.length > 0) return { success: true, models: ids, defaultModel: ids[0] }
      }
    } catch {}
  }

  try {
    const headers = {}
    if (prov.isAnthropic) {
      if (apiKey) headers['x-api-key'] = apiKey
      headers['anthropic-version'] = '2023-06-01'
      headers['anthropic-dangerous-direct-browser-access'] = 'true'
    } else if (apiKey) {
      headers['Authorization'] = `Bearer ${apiKey}`
    }
    if (providerId === 'openrouter' || prov.name?.toLowerCase().includes('openrouter') || prov.baseUrl?.includes('openrouter')) {
      headers['HTTP-Referer'] = 'https://yogatik.app'
      headers['X-Title'] = 'Yogatik'
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), isKeyless ? 5000 : 20000)
    const baseUrlClean = (prov.baseUrl || 'http://127.0.0.1:11434/v1').replace(/\/+$/, '')
    const targetUrl = isOllamaLike && !baseUrlClean.endsWith('/v1') ? `${baseUrlClean}/v1/models` : `${baseUrlClean}/models`

    let resp
    try {
      resp = await smartFetch(targetUrl, { method: 'GET', headers, signal: controller.signal }, prov)
    } finally {
      clearTimeout(timer)
    }

    if (!resp.ok) {
      if (isOllamaLike) {
        try {
          const tagsUrl = `${baseUrlClean.replace(/\/v1\/?$/, '')}/api/tags`
          const tagsResp = await smartFetch(tagsUrl, { method: 'GET' }, prov)
          if (tagsResp.ok) {
            const tagsData = await tagsResp.json().catch(() => null)
            const list = tagsData?.models || []
            const ids = [...new Set(list.map(m => normalizeModelName(m?.name || m?.model || m)).filter(Boolean))]
              .sort((a, b) => a.localeCompare(b))
            if (ids.length) return { success: true, models: ids, defaultModel: ids[0] }
          }
        } catch {}
      }
      const errText = await resp.text().catch(() => '')
      const msg = parseProviderError(resp.status, errText)
      return { success: false, error: msg || `Provider returned status ${resp.status}` }
    }

    const data = await resp.json().catch(() => null)
    if (!data) return { success: false, error: 'Invalid response from provider (expected JSON).' }

    const modelList = data.data || data.models || []
    const ids = [...new Set(modelList.map(m => normalizeModelName(m?.id || m?.name || m?.model || m)).filter(id => id && id.length > 0 && id !== '[object Object]'))]
      .sort((a, b) => a.localeCompare(b))

    if (!ids.length) {
      return { success: false, error: 'Provider connected but returned 0 models.' }
    }

    return { success: true, models: ids, defaultModel: ids[0] }
  } catch (err) {
    const msg = err?.name === 'AbortError' ? 'Connection timed out while fetching models.' : (err?.message || 'Network error')
    return { success: false, error: msg }
  }
}

/**
 * Preconnect and prefetch DNS for the active LLM provider endpoint
 * to eliminate 60-150ms handshake latency on user prompt submission.
 */
export function preconnectProvider(providerId) {
  if (typeof document === 'undefined' || !providerId) return
  const prov = PROVIDERS[providerId]
  if (!prov?.baseUrl || !prov.baseUrl.startsWith('http')) return
  try {
    const origin = new URL(prov.baseUrl).origin
    if (document.querySelector(`link[rel="preconnect"][href="${origin}"]`)) return
    const link1 = document.createElement('link')
    link1.rel = 'preconnect'
    link1.href = origin
    link1.crossOrigin = 'anonymous'
    const link2 = document.createElement('link')
    link2.rel = 'dns-prefetch'
    link2.href = origin
    document.head.appendChild(link1)
    document.head.appendChild(link2)
  } catch {}
}

/**
 * Classify user prompt intent into performance/cost profiles:
 * - 'vision': Attached image/video or explicit visual analysis query
 * - 'code': Code blocks, programming syntax, git/terminal commands
 * - 'reasoning': Complex math, logic puzzles, multi-step proofs, architecture design
 * - 'speed': Greetings, translations, short summaries, grammar fixes
 * - 'general': Standard queries
 */
export function classifyQueryIntent(prompt = '', attachments = [], hasTools = false) {
  if (attachments?.length > 0 || /\b(look at this (image|picture|screenshot)|what is in this (image|photo))\b/i.test(prompt)) {
    return 'vision'
  }

  const p = String(prompt || '').trim()

  const codePatterns = [
    /```[\s\S]*?```/,
    /\b(function|const|let|var|class|import|def|return|async|await|git\s+(commit|push|pull|merge|branch)|npm\s+(run|install)|docker|kubernetes|sql|select\s+.*from|regex|typescript|javascript|python|react)\b/i,
    /\b(write\s+(a\s+)?(function|script|component|hook|test|regex)|debug|refactor|fix\s+this\s+error|syntax\s+error)\b/i,
    /(\{|\}\s*;|\(\)\s*=>|System\.out|console\.log|println)/,
  ]
  if (codePatterns.some(rx => rx.test(p))) {
    return 'code'
  }

  const reasoningPatterns = [
    /\b(prove that|derive|step[- ]by[- ]step proof|solve for x|integral of|derivative of|bayes|nash equilibrium)\b/i,
    /\b(architectural trade-offs|distributed consensus|raft algorithm|byzantine|formal verification)\b/i,
    /\b(think deeply|analyze all consequences|compare and contrast in-depth)\b/i,
  ]
  if (reasoningPatterns.some(rx => rx.test(p))) {
    return 'reasoning'
  }

  const speedPatterns = [
    /^(hi|hello|hey|yo|greetings|good\s+(morning|afternoon|evening))\b/i,
    /^(summarize|tldr|translate\s+(this|to)|fix\s+grammar|spellcheck)\b/i,
    /\b(what time is it|who is|define\s+[a-z]+|synonym for)\b/i,
  ]
  if (p.length < 80 && speedPatterns.some(rx => rx.test(p))) {
    return 'speed'
  }

  return 'general'
}

/**
 * Returns optimal provider & model candidate recommendations for a given intent.
 * Prioritizes providers configured and ready with keys.
 * @param {string} intent
 * @param {Record<string, string>} configuredKeys - map of providerId -> apiKey
 * @param {string} currentProvider
 * @param {string} currentModel
 */
export function getSuggestedRoute(intent, configuredKeys = {}, currentProvider = '', currentModel = '') {
  const isReady = (p) => !!configuredKeys[p] || p === 'local' || p === 'ollama'

  const intentPicks = {
    vision: [
      { provider: 'gemini', model: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash (Ultra-fast Vision)' },
      { provider: 'openai', model: 'gpt-4o', label: 'GPT-4o (High-Fidelity Vision)' },
      { provider: 'anthropic', model: 'claude-3-7-sonnet-20250219', label: 'Claude 3.7 Sonnet' },
    ],
    code: [
      { provider: 'anthropic', model: 'claude-3-7-sonnet-20250219', label: 'Claude 3.7 Sonnet (Premier Coding)' },
      { provider: 'groq', model: 'llama-3.3-70b-versatile', label: 'Groq Llama 3.3 70B (Fast Coding)' },
      { provider: 'nvidia', model: 'meta/llama-3.3-70b-instruct', label: 'NVIDIA Llama 3.3 70B' },
      { provider: 'deepseek', model: 'deepseek-chat', label: 'DeepSeek V3' },
      { provider: 'openai', model: 'gpt-4o', label: 'GPT-4o' },
    ],
    reasoning: [
      { provider: 'deepseek', model: 'deepseek-reasoner', label: 'DeepSeek R1 Reasoner' },
      { provider: 'anthropic', model: 'claude-3-7-sonnet-20250219', label: 'Claude 3.7 Sonnet (Thinking)' },
      { provider: 'openai', model: 'o4-mini', label: 'OpenAI o-series' },
      { provider: 'gemini', model: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
    ],
    speed: [
      { provider: 'groq', model: 'llama-3.3-70b-versatile', label: 'Groq (Sub-second speed)' },
      { provider: 'nvidia', model: 'meta/llama-3.1-8b-instruct', label: 'NVIDIA Llama 3.1 8B (Free Instant)' },
      { provider: 'gemini', model: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
    ],
    general: [
      { provider: 'groq', model: 'llama-3.3-70b-versatile', label: 'Groq Llama 3.3 70B' },
      { provider: 'gemini', model: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
      { provider: 'nvidia', model: 'meta/llama-3.3-70b-instruct', label: 'NVIDIA Llama 3.3 70B' },
    ]
  }

  const candidateList = intentPicks[intent] || intentPicks.general

  for (const c of candidateList) {
    if (isReady(c.provider)) {
      const isAlreadyUsing = c.provider === currentProvider && c.model === currentModel
      return {
        intent,
        recommended: c,
        isAlreadyUsing,
        shouldSwitch: !isAlreadyUsing,
      }
    }
  }

  return {
    intent,
    recommended: null,
    isAlreadyUsing: true,
    shouldSwitch: false,
  }
}

/**
 * Race multiple remote providers in parallel and return the first successful response.
 * This is the single biggest latency win when you have NVIDIA + OpenRouter + Groq keys
 * configured — you don't wait on the slowest provider.
 *
 * Each candidate is { provider, model, apiKey }. Returns the first successful result
 * and cancels the remaining requests via AbortController.
 */
export async function raceProviders({
  candidates,
  messages,
  tools,
  speed = 'fast',
  temperature = 0.7,
  maxTokens,
  timeoutMs = 90_000,
  retries = 1,
}) {
  if (!candidates?.length) throw new Error('No candidates provided for raceProviders')
  const controller = new AbortController()
  let settled = false
  let firstError = null
  let result = null

  const launch = (candidate) => {
    const { provider, model, apiKey } = candidate
    return chatComplete({
      provider,
      apiKey,
      model,
      messages,
      tools,
      temperature,
      maxTokens,
      timeoutMs,
      retries,
      speed,
      signal: controller.signal,
    }).then((res) => {
      if (!settled) {
        settled = true
        result = res
        controller.abort() // cancel all other in-flight requests
      }
      return res
    }).catch((err) => {
      if (!settled) {
        firstError = err
      }
    })
  }

  // Launch all candidates in parallel
  const promises = candidates.map(launch)
  await Promise.race([...promises, new Promise((_, rej) =>
    setTimeout(() => rej(new Error('All providers timed out')), timeoutMs))])

  if (result) return result
  throw firstError || new Error('All providers failed')
}
