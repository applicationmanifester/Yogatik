/**
 * toolResilience.js
 *
 * Resilience layer for Yogatik AI agent tools.
 * Provides:
 *   - Retry with exponential backoff for transient failures
 *   - Circuit breaker per tool (open after N consecutive failures,
 *     half-open after cooldown, closed on success)
 *   - Per-tool rate limiting (max calls per time window)
 *
 * Usage:
 *   const resilientExecute = wrapExecuteWithResilience(
 *     executeFn,
 *     toolName,
 *     { maxRetries: 3, baseDelayMs: 500, circuitBreakerThreshold: 5, circuitCooldownMs: 30000 }
 *   );
 */

const DEFAULT_CONFIG = {
  maxRetries: 3,
  baseDelayMs: 500,
  maxDelayMs: 8000,
  circuitBreakerThreshold: 5,      // consecutive failures to open circuit
  circuitCooldownMs: 30000,        // ms before half-open
  rateLimitMaxCalls: 100,          // max calls per window
  rateLimitWindowMs: 60000,        // window size in ms
};

// Circuit states
const CLOSED = 'closed';
const OPEN = 'open';
const HALF_OPEN = 'half-open';

// Per-tool resilience state
const toolState = new Map(); // name -> ToolResilienceState

class ToolResilienceState {
  constructor(name, config) {
    this.name = name;
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.circuitState = CLOSED;
    this.consecutiveFailures = 0;
    this.circuitOpenedAt = null;
    this.rateWindowStart = Date.now();
    this.rateCallCount = 0;
  }

  shouldAllow() {
    const now = Date.now();

    // --- Circuit breaker ---
    if (this.circuitState === OPEN) {
      if (now - this.circuitOpenedAt >= this.config.circuitCooldownMs) {
        // Cooldown elapsed: move to half-open to allow a test call
        this.circuitState = HALF_OPEN;
      } else {
        return { allowed: false, reason: 'circuit_open' };
      }
    }

    // --- Rate limiting ---
    if (now - this.rateWindowStart >= this.config.rateLimitWindowMs) {
      // Window elapsed: reset counter
      this.rateWindowStart = now;
      this.rateCallCount = 0;
    }
    if (this.rateCallCount >= this.config.rateLimitMaxCalls) {
      return { allowed: false, reason: 'rate_limited' };
    }

    return { allowed: true, reason: null };
  }

  recordCall() {
    this.rateCallCount++;
  }

  recordSuccess() {
    this.consecutiveFailures = 0;
    if (this.circuitState === HALF_OPEN) {
      this.circuitState = CLOSED;
    }
  }

  recordFailure() {
    this.consecutiveFailures++;
    if (this.consecutiveFailures >= this.config.circuitBreakerThreshold) {
      this.circuitState = OPEN;
      this.circuitOpenedAt = Date.now();
    }
  }

  getCircuitState() {
    return this.circuitState;
  }
}

function _getState(name, config) {
  if (!toolState.has(name)) {
    toolState.set(name, new ToolResilienceState(name, config));
  }
  return toolState.get(name);
}

/**
 * Sleep for a given number of milliseconds.
 * @param {number} ms
 * @returns {Promise<void>}
 */
function _sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Calculate exponential backoff delay with jitter.
 * @param {number} attempt - 0-based attempt index
 * @param {number} baseDelayMs
 * @param {number} maxDelayMs
 * @returns {number}
 */
function backoffDelay(attempt, baseDelayMs, maxDelayMs) {
  const exponential = baseDelayMs * Math.pow(2, attempt);
  const capped = Math.min(exponential, maxDelayMs);
  // Add jitter: random value between 0 and capped/2
  const jitter = Math.floor(Math.random() * (capped / 2));
  return capped + jitter;
}

function isInputOrPathError(result) {
  if (!result || typeof result !== 'object') return false
  const msg = String(result.error || '')
  return /ENOENT|no such file|not found|does not exist|invalid path|is a directory|required|outside.*workspace/i.test(msg)
}

function isTransientToolFailure(result) {
  if (!result || typeof result !== 'object') return false
  if (result.retryable === true) return true
  const status = Number(result.status || result.statusCode || result.httpStatus)
  if (status === 408 || status === 425 || status === 429 || status >= 500) return true
  return /\b(408|425|429|500|502|503|504)\b|timeout|timed out|temporarily unavailable|connection reset|network error|fetch failed/i
    .test(String(result.error || result.message || ''))
}

/**
 * Wrap a tool's execute function with retry + circuit breaker resilience.
 * @param {Function} execute - original tool.execute(args, ctx)
 * @param {string} toolName - canonical tool name
 * @param {object} config - resilience config overrides
 * @returns {Function} wrapped execute
 */
export function wrapExecuteWithResilience(execute, toolName, config = {}) {
  return async function resilientExecute(args, ctx) {
    const state = _getState(toolName, config);
    const cfg = state.config;
    const lastError = { message: `${toolName} failed after ${cfg.maxRetries} retries` };

    for (let attempt = 0; attempt <= cfg.maxRetries; attempt++) {
      // Circuit / rate limit check
      const check = state.shouldAllow();
      if (!check.allowed) {
        if (check.reason === 'circuit_open') {
          return {
            success: false,
            error: `${toolName}: circuit breaker is open. Retry after ${cfg.circuitCooldownMs}ms.`,
            circuitOpen: true,
            retryAfterMs: cfg.circuitCooldownMs,
          };
        }
        if (check.reason === 'rate_limited') {
          return {
            success: false,
            error: `${toolName}: rate limit exceeded. Try again later.`,
            rateLimited: true,
            retryAfterMs: cfg.rateLimitWindowMs,
          };
        }
      }

      state.recordCall();

      try {
        const result = await execute.call(this, args, ctx);
        const failed = result?.success === false || Boolean(result?.error)
        if (failed) {
          if (!isInputOrPathError(result)) {
            state.recordFailure()
          }
          if (attempt < cfg.maxRetries && isTransientToolFailure(result)) {
            await _sleep(backoffDelay(attempt, cfg.baseDelayMs, cfg.maxDelayMs))
            continue
          }
        } else {
          state.recordSuccess();
        }
        return result;
      } catch (err) {
        state.recordFailure();
        lastError.message = err?.message || String(err) || `${toolName} failed`;

        // Don't retry on AbortError or explicit user stop
        if (err?.name === 'AbortError' || (ctx?.signal && ctx.signal.aborted)) {
          return { success: false, error: 'Stopped', aborted: true };
        }

        // If this was the last attempt, throw
        if (attempt === cfg.maxRetries) {
          throw err;
        }

        // Wait before retrying with exponential backoff + jitter
        await _sleep(backoffDelay(attempt, cfg.baseDelayMs, cfg.maxDelayMs));
      }
    }

    // Should not reach here, but safety net
    return { success: false, error: lastError.message };
  };
}

/**
 * Get resilience state for a tool (for monitoring/dashboards).
 * @param {string} toolName
 * @returns {object|null}
 */
export function getResilienceState(toolName) {
  const s = toolState.get(toolName);
  if (!s) return null;
  return {
    name: s.name,
    circuitState: s.getCircuitState(),
    consecutiveFailures: s.consecutiveFailures,
    rateCallCount: s.rateCallCount,
    circuitOpenedAt: s.circuitOpenedAt,
  };
}

/**
 * Manually reset a tool's circuit breaker (admin action).
 * @param {string} toolName
 * @returns {boolean}
 */
export function resetCircuitBreaker(toolName) {
  const s = toolState.get(toolName);
  if (!s) return false;
  s.circuitState = CLOSED;
  s.consecutiveFailures = 0;
  s.circuitOpenedAt = null;
  return true;
}

/**
 * Reset all resilience state.
 */
export function resetAllResilience() {
  toolState.clear();
}

export default {
  wrapExecuteWithResilience,
  getResilienceState,
  resetCircuitBreaker,
  resetAllResilience,
};
