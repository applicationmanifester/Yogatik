/**
 * agentToolPermissions.js
 *
 * Agent-tool permission matrix for Yogatik AI.
 *
 * Provides:
 *   - allowAgentTool(agentId, toolName) / revokeAgentTool(agentId, toolName) —
 *     per-agent tool allowlist/blocklist mutation
 *   - isToolAllowedForAgent(agentId, toolName) — permission check
 *   - getAgentAllowedTools(agentId) — effective tool set for an agent
 *   - recordToolCall(agentId, toolName, ok) — per-agent tool usage history
 *   - getAgentToolStats(agentId) — per-agent success/failure stats
 *
 * Uses a default "all allowed unless restricted" policy. An empty tools array
 * on an agent means all tools are permitted (existing behavior preserved).
 */

// In-memory store: agentId -> { allowed: Set<string>, blocked: Set<string>, stats: Map<string, {calls, successes, failures}> }
const agentPermissions = new Map();

function _entry(agentId) {
  if (!agentPermissions.has(agentId)) {
    agentPermissions.set(agentId, {
      allowed: new Set(),
      blocked: new Set(),
      stats: new Map(),
    });
  }
  return agentPermissions.get(agentId);
}

/**
 * Allow a specific tool for an agent (adds to allowlist).
 */
export function allowAgentTool(agentId, toolName) {
  const e = _entry(agentId);
  e.blocked.delete(toolName);
  e.allowed.add(toolName);
}

/**
 * Revoke / block a specific tool for an agent (adds to blocklist).
 */
export function revokeAgentTool(agentId, toolName) {
  const e = _entry(agentId);
  e.allowed.delete(toolName);
  e.blocked.add(toolName);
}

/**
 * Check whether a tool is allowed for a given agent.
 * Returns true if no explicit block/allow restriction applies (default allow).
 * If the agent has any explicit allowlist entries, only those are permitted.
 * Blocked entries always take precedence.
 *
 * @param {string} agentId
 * @param {string} toolName
 * @param {object} [agent] — optional agent record; its `tools` array is treated
 *        as an additional implicit allowlist (empty = all allowed).
 * @returns {boolean}
 */
export function isToolAllowedForAgent(agentId, toolName, agent = null) {
  const e = _entry(agentId);

  // Explicit block always wins
  if (e.blocked.has(toolName)) return false;

  // If the agent record has a tools array, treat it as an implicit allowlist
  // (empty array = all tools allowed, preserving existing behavior)
  if (agent && Array.isArray(agent.tools)) {
    if (agent.tools.length === 0) return true;
    return agent.tools.includes(toolName);
  }

  // If the agent has explicit allowlist entries, restrict to those
  if (e.allowed.size > 0) {
    return e.allowed.has(toolName);
  }

  // Default: allowed
  return true;
}

/**
 * Get the effective set of allowed tool names for an agent.
 * Returns null if no restrictions exist (all tools allowed).
 *
 * @param {string} agentId
 * @param {object} [agent]
 * @returns {Set<string> | null}
 */
export function getAgentAllowedTools(agentId, agent = null) {
  const e = _entry(agentId);

  if (agent && Array.isArray(agent.tools)) {
    if (agent.tools.length === 0) return null;
    return new Set(agent.tools.filter(t => !e.blocked.has(t)));
  }

  if (e.allowed.size > 0) {
    return new Set([...e.allowed].filter(t => !e.blocked.has(t)));
  }

  return null;
}

/**
 * Record a tool call outcome for an agent (for stats / anomaly detection).
 */
export function recordToolCall(agentId, toolName, ok = true) {
  const e = _entry(agentId);
  if (!e.stats.has(toolName)) {
    e.stats.set(toolName, { calls: 0, successes: 0, failures: 0 });
  }
  const s = e.stats.get(toolName);
  s.calls++;
  if (ok) s.successes++; else s.failures++;
}

/**
 * Get per-agent tool call statistics.
 */
export function getAgentToolStats(agentId) {
  const e = _entry(agentId);
  return e.stats ? Object.fromEntries(e.stats) : {};
}

/**
 * Get all agents with explicit permission entries.
 */
export function getAllPermissionEntries() {
  const result = {};
  for (const [agentId, entry] of agentPermissions) {
    result[agentId] = {
      allowed: [...entry.allowed],
      blocked: [...entry.blocked],
      stats: Object.fromEntries(entry.stats),
    };
  }
  return result;
}

/**
 * Clear all permission entries (admin reset).
 */
export function resetAllPermissions() {
  agentPermissions.clear();
}

/**
 * Middleware factory: wraps an agent's tool dispatcher to enforce permissions.
 * @param {Function} dispatchTool — (toolName, args, ctx) => Promise<result>
 * @returns {Function} guarded dispatcher
 */
export function makePermissionGuard(dispatchTool) {
  return async function guardedDispatch(agentId, toolName, args, ctx = {}) {
    const agent = ctx.agent || null;

    if (!isToolAllowedForAgent(agentId, toolName, agent)) {
      recordToolCall(agentId, toolName, false);
      return {
        success: false,
        error: `Tool "${toolName}" is not permitted for agent "${agentId}".`,
        permissionDenied: true,
      };
    }

    try {
      const result = await dispatchTool(toolName, args, ctx);
      recordToolCall(agentId, toolName, result?.success !== false);
      return result;
    } catch (err) {
      recordToolCall(agentId, toolName, false);
      throw err;
    }
  };
}

export default {
  allowAgentTool,
  revokeAgentTool,
  isToolAllowedForAgent,
  getAgentAllowedTools,
  recordToolCall,
  getAgentToolStats,
  getAllPermissionEntries,
  resetAllPermissions,
  makePermissionGuard,
};