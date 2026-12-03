/**
 * Per-provider token-bucket rate limiter + circuit breaker.
 *
 * Token bucket: refills at `ratePerMinute` tokens/min, bursts up to `burst`.
 * Each LLM call must `acquireProviderSlot(providerId)` before sending — if the
 * bucket is empty the promise resolves once a token is available (fair queue),
 * or rejects if the circuit breaker is open and cooldown hasn't elapsed.
 *
 * Circuit breaker: after `failureThreshold` consecutive failures for a
 * provider, the circuit opens for `cooldownMs` — all acquires reject fast
 * instead of burning retries against a dead upstream.
 */

const DEFAULT_RATE_PER_MIN = 10   // 10 requests/minute per provider
const DEFAULT_BURST = 3            // small burst allowance
const FAILURE_THRESHOLD = 5        // open circuit after 5 consecutive failures
const COOLDOWN_MS = 60_000         // 60s cooldown before half-open probe

// Per-provider state
const _buckets = new Map()  // providerId -> { tokens, lastRefill, ratePerMin, burst }
const _circuits = new Map() // providerId -> { failures, openedAt, state: 'closed'|'open'|'half-open' }
const _refillTimers = new Map()
const _queues = new Map()   // providerId -> Array of { resolve, reject }

function now() { return Date.now() }

function getBucket(providerId) {
  let b = _buckets.get(providerId)
  if (!b) {
    b = {
      tokens: DEFAULT_BURST,
      lastRefill: now(),
      ratePerMin: DEFAULT_RATE_PER_MIN,
      burst: DEFAULT_BURST,
    }
    _buckets.set(providerId, b)
  }
  return b
}

function getCircuit(providerId) {
  let c = _circuits.get(providerId)
  if (!c) {
    c = { failures: 0, openedAt: 0, state: 'closed' }
    _circuits.set(providerId, c)
  }
  return c
}

function refill(b) {
  const elapsed = now() - b.lastRefill
  const refillAmount = (elapsed / 60_000) * b.ratePerMin
  b.tokens = Math.min(b.burst, b.tokens + refillAmount)
  b.lastRefill = now()
}

function recordSuccess(providerId) {
  const c = getCircuit(providerId)
  c.failures = 0
  c.state = 'closed'
  c.openedAt = 0
}

function recordFailure(providerId) {
  const c = getCircuit(providerId)
  c.failures++
  if (c.failures >= FAILURE_THRESHOLD && c.state !== 'open') {
    c.state = 'open'
    c.openedAt = now()
  }
}

function canAcquire(b, c) {
  if (c.state === 'open') {
    if (now() - c.openedAt >= COOLDOWN_MS) {
      c.state = 'half-open'
    } else {
      return false
    }
  }
  return b.tokens >= 1
}

function drainQueue(providerId) {
  clearTimeout(_refillTimers.get(providerId))
  _refillTimers.delete(providerId)
  const queue = _queues.get(providerId)
  if (!queue?.length) return
  const bucket = getBucket(providerId)
  const circuit = getCircuit(providerId)
  refill(bucket)
  while (queue.length && canAcquire(bucket, circuit)) {
    bucket.tokens -= 1
    queue.shift().finish()
  }
  if (!queue.length) {
    _queues.delete(providerId)
    return
  }
  const untilToken = bucket.tokens >= 1 ? 0 : bucket.burst >= 1 && bucket.ratePerMin > 0
    ? (1 - bucket.tokens) * 60_000 / bucket.ratePerMin
    : Infinity
  const untilCircuit = circuit.state === "open" ? COOLDOWN_MS - (now() - circuit.openedAt) : 0
  const delay = Math.max(1, Math.ceil(untilToken), untilCircuit)
  if (Number.isFinite(delay)) _refillTimers.set(providerId, setTimeout(() => drainQueue(providerId), delay))
}

/**
 * Acquire a token for `providerId` before making an LLM call.
 * Resolves when a token is available (may wait for refill).
 * Rejects if the circuit breaker is open and cooldown hasn't elapsed,
 * or if `timeoutMs` elapses while queued.
 *
 * Callers MUST call `releaseProviderSlot(providerId, success)` when the call
 * completes so failures trip the circuit breaker.
 */
export async function acquireProviderSlot(providerId, { wait = false, timeoutMs, signal } = {}) {
  signal?.throwIfAborted()
  const b = getBucket(providerId)
  const c = getCircuit(providerId)

  if (c.state === 'open') {
    if (now() - c.openedAt >= COOLDOWN_MS) {
      c.state = 'half-open'
    } else {
      throw new Error(`Circuit breaker is open for provider ${providerId} (cooldown in effect).`)
    }
  }

  refill(b)
  if (b.tokens >= 1 && !_queues.get(providerId)?.length) {
    b.tokens -= 1
    return
  }

  if (!wait) {
    throw new Error(`Rate limit exceeded for provider ${providerId}; bucket empty.`)
  }

  return new Promise((resolve, reject) => {
    const queue = _queues.get(providerId) || []
    const remove = error => {
      const index = queue.indexOf(entry)
      if (index < 0) return
      queue.splice(index, 1)
      entry.finish(error)
      drainQueue(providerId)
    }
    const abort = () => remove(signal.reason || new DOMException("Aborted", "AbortError"))
    const timer = timeoutMs > 0 ? setTimeout(() => {
      remove(new Error("Rate limit wait timed out for " + providerId + " after " + timeoutMs + "ms."))
    }, timeoutMs) : null
    const entry = { finish(error) {
      clearTimeout(timer)
      signal?.removeEventListener("abort", abort)
      if (error) reject(error)
      else resolve()
    } }
    queue.push(entry)
    _queues.set(providerId, queue)
    signal?.addEventListener("abort", abort, { once: true })
    drainQueue(providerId)
  })
}

/**
 * Release a slot after a call completes.
 * @param {boolean} success — true if the call succeeded, false if it failed
 */
export function releaseProviderSlot(providerId, success = true) {
  if (success !== false) {
    if (success) recordSuccess(providerId)
    // Return the acquired token to the bucket (up to burst)
    const b = getBucket(providerId)
    b.tokens = Math.min(b.burst, b.tokens + 1)
    b.lastRefill = now()
  } else {
    recordFailure(providerId)
    refill(getBucket(providerId))
  }
  // NOTE: refill() is intentionally NOT called a second time here — the
  // success branch already returned the token to the bucket, and the
  // failure branch refilled once. A second unconditional refill removed
  // the rate limit entirely by topping the bucket back to burst on every
  // release.
  drainQueue(providerId)
}

/**
 * Return current limiter state for diagnostics / UI.
 */
export function getLimiterState(providerId) {
  const b = getBucket(providerId)
  const c = getCircuit(providerId)
  refill(b)
  return {
    providerId,
    tokens: Math.floor(b.tokens),
    burst: b.burst,
    ratePerMin: b.ratePerMin,
    circuitState: c.state,
    failures: c.failures,
    cooldownRemainingMs: c.state === 'open'
      ? Math.max(0, COOLDOWN_MS - (now() - c.openedAt))
      : 0,
    queued: (_queues.get(providerId) || []).length,
  }
}

/**
 * Configure a provider's limits (called from settings UI).
 */
export function configureProvider(providerId, { ratePerMin, burst } = {}) {
  const b = getBucket(providerId)
  if (ratePerMin != null) b.ratePerMin = ratePerMin
  if (burst != null) b.burst = burst
  if (_queues.get(providerId)?.length) drainQueue(providerId)
}

/**
 * Reset circuit breaker for a provider (admin / user action).
 */
export function resetCircuit(providerId) {
  const c = getCircuit(providerId)
  c.failures = 0
  c.state = 'closed'
  c.openedAt = 0
  drainQueue(providerId)
}
export { getBucket, getCircuit }
export default { acquireProviderSlot, releaseProviderSlot, getLimiterState, configureProvider, resetCircuit }
