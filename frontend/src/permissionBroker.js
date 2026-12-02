/**
 * Inline Permission Broker for tool and shell execution.
 * Classifies risk levels and manages pending Allow / Deny / Allow-for-Session decisions.
 */

export const RISK_LEVELS = {
  SAFE: 'safe',
  MODERATE: 'moderate',
  HIGH: 'high',
  CRITICAL: 'critical',
};

const CRITICAL_PATTERNS = [
  /\brm\s+-rf\s+[/~]/i,
  /\bdel\s+\/[sq]/i,
  /\bformat\s+[a-z]:/i,
  /\bmkfs\b/i,
  /\bdd\s+if=/i,
  /\bshutdown\b/i,
  /\breboot\b/i,
  /\bdrop\s+(database|table)\b/i,
];

const HIGH_RISK_PATTERNS = [
  /\brm\s+-rf?\b/i,
  /\bgit\s+push\s+.*--force\b/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bchmod\s+777\b/i,
  /\bcurl\b.*\|\s*(sh|bash|pwsh)/i,
  /\bnpm\s+publish\b/i,
  /\bsudo\b/i,
];

const MODERATE_TOOLS = new Set([
  'write_file',
  'edit_file',
  'delete_file',
  'computer_control',
  'browser_action',
]);

/**
 * Assesses the risk level of a tool invocation.
 * @param {string} toolName
 * @param {Record<string, any>} args
 * @returns {'safe'|'moderate'|'high'|'critical'}
 */
export function assessToolRisk(toolName, args = {}) {
  const serialized = typeof args === 'string' ? args : JSON.stringify(args || {});
  if (CRITICAL_PATTERNS.some((re) => re.test(serialized))) {
    return RISK_LEVELS.CRITICAL;
  }
  if (HIGH_RISK_PATTERNS.some((re) => re.test(serialized))) {
    return RISK_LEVELS.HIGH;
  }
  if (toolName === 'run_command' || toolName === 'shell_exec' || toolName === 'bash') {
    return RISK_LEVELS.HIGH;
  }
  if (MODERATE_TOOLS.has(toolName)) {
    return RISK_LEVELS.MODERATE;
  }
  return RISK_LEVELS.SAFE;
}

/**
 * Creates a permission broker instance for managing inline approval cards.
 */
export function createPermissionBroker({ autoApproveSafe = true } = {}) {
  const sessionAllowlist = new Set();
  const pending = new Map();
  let seq = 0;

  function getSignature(toolName, args) {
    return `${toolName}:${typeof args === 'string' ? args : JSON.stringify(args || {})}`;
  }

  function requestApproval({ toolName, args = {}, botId = 'default', reason = '' }) {
    const risk = assessToolRisk(toolName, args);
    if (autoApproveSafe && risk === RISK_LEVELS.SAFE) {
      return Promise.resolve({ approved: true, scope: 'auto', risk });
    }
    if (sessionAllowlist.has(toolName) || sessionAllowlist.has(getSignature(toolName, args))) {
      return Promise.resolve({ approved: true, scope: 'session', risk });
    }

    const id = `perm_${++seq}_${Date.now()}`;
    return new Promise((resolve) => {
      pending.set(id, {
        id,
        toolName,
        args,
        botId,
        risk,
        reason,
        createdAt: Date.now(),
        resolve,
      });
    });
  }

  function decide(id, decision) {
    const entry = pending.get(id);
    if (!entry) return false;
    pending.delete(id);

    if (decision === 'allow_session') {
      sessionAllowlist.add(entry.toolName);
      entry.resolve({ approved: true, scope: 'session', risk: entry.risk });
    } else if (decision === 'allow_once') {
      entry.resolve({ approved: true, scope: 'once', risk: entry.risk });
    } else {
      entry.resolve({ approved: false, scope: 'denied', risk: entry.risk });
    }
    return true;
  }

  function listPending() {
    return Array.from(pending.values()).map(({ resolve, ...rest }) => rest);
  }

  function clearSessionAllowlist() {
    sessionAllowlist.clear();
  }

  return {
    requestApproval,
    decide,
    listPending,
    clearSessionAllowlist,
    isSessionAllowed: (toolName) => sessionAllowlist.has(toolName),
  };
}
