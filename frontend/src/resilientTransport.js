/**
 * Resilient Transport Layer
 * Handles exponential backoff with full jitter, transient error classification,
 * and reliable connection recovery for streaming & completion requests.
 */

/**
 * Calculates exponential backoff delay with random jitter.
 * @param {number} attempt - 0-indexed attempt count
 * @param {object} opts
 * @param {number} opts.baseDelay - Initial base delay in ms (default 1000)
 * @param {number} opts.maxDelay - Maximum ceiling delay in ms (default 15000)
 * @param {number} opts.jitterRatio - Fractional jitter ratio [0, 1] (default 0.2)
 * @returns {number} Delay in milliseconds
 */
export function calculateBackoffWithJitter(attempt, { baseDelay = 1000, maxDelay = 15000, jitterRatio = 0.2 } = {}) {
  const exp = Math.min(maxDelay, baseDelay * Math.pow(2, attempt))
  if (jitterRatio <= 0) return exp
  const jitter = exp * jitterRatio * (Math.random() * 2 - 1)
  return Math.min(maxDelay, Math.max(baseDelay, Math.round(exp + jitter)))
}

export const FAILURE_KIND = Object.freeze({
  INVALID_REQUEST: 'invalid_request',
  CONTEXT_WINDOW: 'context_window',
  AUTH: 'auth',
  PERMISSION: 'permission',
  BILLING: 'billing',
  RATE_LIMIT: 'rate_limit',
  OVERLOADED: 'overloaded',
  TIMEOUT: 'timeout',
  UPSTREAM: 'upstream',
  UNAVAILABLE: 'unavailable',
  ABORTED: 'aborted',
  UNKNOWN: 'unknown',
})

export const FAILURE_SCOPE = Object.freeze({
  REQUEST: 'request',
  ACCOUNT: 'account',
  PROVIDER: 'provider',
  TRANSIENT: 'transient',
})

const COOLDOWN_LONG_MS = 120_000
const COOLDOWN_SHORT_MS = 5_000
const TRANSIENT_COOLDOWN_MS = 30_000

/**
 * Classify a failure into `{ kind, scope, retryable, cooldownMs, rule }`.
 * Separates request-scoped errors (invalid_request, context_window) from
 * account-scoped credential/billing errors and provider/transient errors.
 */
export function classifyFailure(err, { attempt = 0 } = {}) {
  if (!err) {
    return { kind: FAILURE_KIND.UNKNOWN, scope: FAILURE_SCOPE.TRANSIENT, retryable: false, cooldownMs: 0, rule: 'empty' }
  }
  if (err.name === 'AbortError') {
    return { kind: FAILURE_KIND.ABORTED, scope: FAILURE_SCOPE.REQUEST, retryable: false, cooldownMs: 0, rule: 'abort' }
  }

  const status = Number(err.status || err.statusCode || 0)
  const code = String(err.code || '').toLowerCase()
  const msg = String(err.message || err).toLowerCase()

  // Context window errors are request-scoped: compact history, never blind-retry
  if (
    code === 'context_length_exceeded' ||
    code === 'model_context_window_exceeded' ||
    /context_length_exceeded|maximum context length|context window exceeded|exceeds the context window|prompt is too long/i.test(msg)
  ) {
    return { kind: FAILURE_KIND.CONTEXT_WINDOW, scope: FAILURE_SCOPE.REQUEST, retryable: false, cooldownMs: 0, rule: 'context-window' }
  }

  if (status === 401 || /invalid_api_key|invalid credential|unauthorized|no credentials/i.test(msg)) {
    return { kind: FAILURE_KIND.AUTH, scope: FAILURE_SCOPE.ACCOUNT, retryable: false, cooldownMs: COOLDOWN_LONG_MS, rule: 'auth' }
  }
  if (status === 402 || /insufficient.*quota|billing|payment required/i.test(msg)) {
    return { kind: FAILURE_KIND.BILLING, scope: FAILURE_SCOPE.ACCOUNT, retryable: false, cooldownMs: COOLDOWN_LONG_MS, rule: 'billing' }
  }
  if (status === 403 || /permission_denied|forbidden|request not allowed/i.test(msg)) {
    return { kind: FAILURE_KIND.PERMISSION, scope: FAILURE_SCOPE.ACCOUNT, retryable: false, cooldownMs: COOLDOWN_SHORT_MS, rule: 'permission' }
  }
  if (status === 404 || /model_not_found/i.test(msg)) {
    return { kind: FAILURE_KIND.UNAVAILABLE, scope: FAILURE_SCOPE.ACCOUNT, retryable: false, cooldownMs: COOLDOWN_LONG_MS, rule: 'missing-model' }
  }
  if (status === 400 || /improperly formed request|invalid_request/i.test(msg)) {
    return { kind: FAILURE_KIND.INVALID_REQUEST, scope: FAILURE_SCOPE.REQUEST, retryable: false, cooldownMs: 0, rule: 'invalid-request' }
  }
  if (status === 429 || /too many requests|rate limit|quota exceeded/i.test(msg)) {
    const cooldownMs = calculateBackoffWithJitter(attempt, { baseDelay: 2000, maxDelay: 120_000 })
    return { kind: FAILURE_KIND.RATE_LIMIT, scope: FAILURE_SCOPE.ACCOUNT, retryable: true, cooldownMs, rule: 'rate-limit' }
  }
  if ([502, 503, 504, 529].includes(status) || /overloaded|capacity spikes|resource_?exhausted|service unavailable/i.test(msg)) {
    const cooldownMs = calculateBackoffWithJitter(attempt, { baseDelay: 2000, maxDelay: 120_000 })
    return { kind: FAILURE_KIND.OVERLOADED, scope: FAILURE_SCOPE.PROVIDER, retryable: true, cooldownMs, rule: 'overloaded' }
  }
  if (status === 408 || err.name === 'TimeoutError' || /etimedout|timeout|stream stalled/i.test(msg)) {
    return { kind: FAILURE_KIND.TIMEOUT, scope: FAILURE_SCOPE.TRANSIENT, retryable: true, cooldownMs: TRANSIENT_COOLDOWN_MS, rule: 'timeout' }
  }
  if (
    [500, 520, 522, 524].includes(status) ||
    /fetch failed|econnreset|network error|networkerror|failed to fetch|cold-starts/i.test(msg)
  ) {
    return { kind: FAILURE_KIND.UPSTREAM, scope: FAILURE_SCOPE.TRANSIENT, retryable: true, cooldownMs: TRANSIENT_COOLDOWN_MS, rule: 'transient-upstream' }
  }

  return { kind: FAILURE_KIND.UNKNOWN, scope: FAILURE_SCOPE.TRANSIENT, retryable: false, cooldownMs: 0, rule: 'unknown' }
}

/**
 * Determines if an error is transient (safe to retry with backoff).
 * @param {Error|object|string} err
 * @returns {boolean}
 */
export function isTransientError(err) {
  return classifyFailure(err).retryable
}

/**
 * Executes an async operation with automatic retry on transient errors.
 * @param {Function} operation - (attempt: number) => Promise<any>
 * @param {object} options
 * @param {number} options.maxRetries - Maximum retry attempts before giving up
 * @param {number} options.baseDelay - Initial delay in ms
 * @param {number} options.maxDelay - Maximum delay cap in ms
 * @param {number} options.jitterRatio - Random jitter ratio
 * @param {AbortSignal} options.signal - AbortController signal
 * @param {Function} options.onRetry - ({ attempt, maxRetries, delay, error }) => void
 * @returns {Promise<any>}
 */
export async function executeWithRetry(operation, {
 maxRetries = 10,
 baseDelay = 1000,
 maxDelay = 15000,
 jitterRatio = 0.2,
  signal = null,
  onRetry = null,
} = {}) {
  let attempt = 0
  while (true) {
    if (signal?.aborted) {
      const abortErr = new Error('Operation aborted')
      abortErr.name = 'AbortError'
      throw abortErr
    }
    try {
      return await operation(attempt)
    } catch (err) {
      if (signal?.aborted || err.name === 'AbortError') throw err
      if (!isTransientError(err) || attempt >= maxRetries) {
        throw err
      }
      attempt++
      const delay = calculateBackoffWithJitter(attempt, { baseDelay, maxDelay, jitterRatio })
      onRetry?.({ attempt, maxRetries, delay, error: err })
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, delay)
        signal?.addEventListener('abort', () => {
          clearTimeout(timer)
          const abortErr = new Error('Operation aborted')
          abortErr.name = 'AbortError'
          reject(abortErr)
        }, { once: true })
      })
    }
  }
}
