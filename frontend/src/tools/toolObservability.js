/**
 * toolObservability.js
 *
 * Observability layer for Yogatik AI agent tools.
 * Tracks per-tool invocation metrics: call count, success/failure rate,
 * average execution time, last invocation timestamp, and per-agent usage.
 *
 * Metrics are held in-memory (reset on process restart) and exposed via
 * getMetrics() / getToolStats() for dashboards or debugging.
 */

// Per-tool metric snapshot
const toolMetrics = new Map(); // name -> ToolMetric
// Per-agent tool usage: agentId -> Map(toolName -> count)
const agentToolUsage = new Map();

export class ToolMetric {
  constructor(name) {
    this.name = name;
    this.callCount = 0;
    this.successCount = 0;
    this.failureCount = 0;
    this.totalMs = 0;
    this.minMs = Infinity;
    this.maxMs = -Infinity;
    this.lastCalledAt = null;
    this.lastError = null;
    this.lastSuccessAt = null;
    this.consecutiveFailures = 0;
    this.consecutiveSuccesses = 0;
  }

  recordStart() {
    this.lastCalledAt = Date.now();
  }

  recordSuccess(durationMs) {
    this.callCount++;
    this.successCount++;
    this.totalMs += durationMs;
    this.minMs = Math.min(this.minMs, durationMs);
    this.maxMs = Math.max(this.maxMs, durationMs);
    this.lastSuccessAt = Date.now();
    this.consecutiveFailures = 0;
    this.consecutiveSuccesses++;
  }

  recordFailure(error, durationMs) {
    this.callCount++;
    this.failureCount++;
    this.totalMs += durationMs;
    this.minMs = Math.min(this.minMs, durationMs);
    this.maxMs = Math.max(this.maxMs, durationMs);
    this.lastError = error?.message || String(error) || 'Unknown error';
    this.lastCalledAt = Date.now();
    this.consecutiveSuccesses = 0;
    this.consecutiveFailures++;
  }

  get averageMs() {
    return this.callCount > 0 ? this.totalMs / this.callCount : 0;
  }

  get successRate() {
    return this.callCount > 0 ? (this.successCount / this.callCount) * 100 : 0;
  }

  get failureRate() {
    return this.callCount > 0 ? (this.failureCount / this.callCount) * 100 : 0;
  }

  toJSON() {
    return {
      name: this.name,
      callCount: this.callCount,
      successCount: this.successCount,
      failureCount: this.failureCount,
      successRate: Math.round(this.successRate * 100) / 100,
      failureRate: Math.round(this.failureRate * 100) / 100,
      averageMs: Math.round(this.averageMs * 100) / 100,
      minMs: this.minMs === Infinity ? 0 : Math.round(this.minMs),
      maxMs: Math.round(this.maxMs),
      lastCalledAt: this.lastCalledAt,
      lastError: this.lastError,
      lastSuccessAt: this.lastSuccessAt,
      consecutiveFailures: this.consecutiveFailures,
      consecutiveSuccesses: this.consecutiveSuccesses,
    };
  }
}

function _getMetric(name) {
  if (!toolMetrics.has(name)) {
    toolMetrics.set(name, new ToolMetric(name));
  }
  return toolMetrics.get(name);
}

/**
 * Wrap a tool's execute function with observability tracking.
 * @param {Function} execute - original tool.execute(args, ctx)
 * @param {string} toolName - canonical tool name
 * @returns {Function} wrapped execute
 */
export function wrapExecuteWithObservability(execute, toolName) {
  return async function observedExecute(args, ctx) {
    const metric = _getMetric(toolName);
    metric.recordStart();
    const start = performance.now();

    try {
      const result = await execute.call(this, args, ctx);
      const duration = performance.now() - start;
      if (result?.success === false || (result?.error && result?.success !== true)) {
        metric.recordFailure(result.error || `${toolName} returned success:false`, duration);
      } else {
        metric.recordSuccess(duration);
      }
      return result;
    } catch (err) {
      const duration = performance.now() - start;
      metric.recordFailure(err, duration);
      throw err;
    }
  };
}

/**
 * Record tool usage against a specific agent (for permission/analytics).
 * @param {string|number} agentId
 * @param {string} toolName
 */
export function recordAgentToolUse(agentId, toolName) {
  if (!agentToolUsage.has(agentId)) {
    agentToolUsage.set(agentId, new Map());
  }
  const usage = agentToolUsage.get(agentId);
  usage.set(toolName, (usage.get(toolName) || 0) + 1);
}

/**
 * Get full metrics snapshot for all tools.
 * @returns {Array<import('./toolObservability.js').ToolMetricJSON>}
 */
export function getMetrics() {
  return [...toolMetrics.values()].map((m) => m.toJSON());
}

/**
 * Get stats for a single tool.
 * @param {string} toolName
 * @returns {object|null}
 */
export function getToolStats(toolName) {
  const m = toolMetrics.get(toolName);
  return m ? m.toJSON() : null;
}

/**
 * Get tool usage breakdown for a specific agent.
 * @param {string|number} agentId
 * @returns {Record<string, number>}
 */
export function getAgentToolUsage(agentId) {
  const usage = agentToolUsage.get(agentId);
  return usage ? Object.fromEntries(usage) : {};
}

/**
 * Reset all metrics (useful for tests or dashboards).
 */
export function resetMetrics() {
  toolMetrics.clear();
  agentToolUsage.clear();
}

export default {
  wrapExecuteWithObservability,
  recordAgentToolUse,
  getMetrics,
  getToolStats,
  getAgentToolUsage,
  resetMetrics,
};
