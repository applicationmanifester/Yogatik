/**
 * Permission broker — the enforcement layer for tool calls.
 *
 * Before this existed, `disabled_tools` was a global on/off switch and nothing
 * else: with fs_delete and terminal_run enabled, the model could delete any tree
 * inside the granted folders or run any shell command with no confirmation. The
 * "confirm before irreversible actions" line in the system prompt is guidance a
 * model can simply ignore; this is the part it cannot.
 *
 * Design rules:
 *  - FAIL CLOSED. No prompt handler, or a handler that throws, means DENY.
 *  - A denial is a normal tool result, not an exception, so the model adapts
 *    instead of the turn hanging.
 *  - Rules are layered chat -> project -> global, like the working-folder
 *    bindings, and DENY always beats ALLOW.
 */

import { getSetting, setSetting } from './db'
/** Tools that do something worth stopping for. Everything else reads. */
export const TOOL_RISK = {
  fs_read: 'read',
  fs_list: 'read',
  fs_search: 'read',
  fs_file_info: 'read',
  fs_write: 'write',
  fs_edit: 'write',
  fs_replace_content: 'write',
  fs_multi_replace: 'write',
  fs_batch_write: 'write',
  fs_mkdir: 'write',
  fs_move: 'write',
  fs_delete: 'destructive',
  terminal_run: 'destructive',
  terminal_exec: 'destructive',
  // proc_start spawns a shell exactly like terminal_run — the only difference
  // is that it keeps running, which makes it MORE consequential, not less.
  proc_start: 'destructive',
  // Reading output, stopping a process you started, and read-only git are safe.
  proc_output: 'read',
  proc_stop: 'read',
  proc_list: 'read',
  git_status: 'read',
  git_log: 'read',
  git_diff: 'read',
  watch: 'read',
  fs_undo: 'write',
}

/** Unknown tools are 'read': this layer must not silently gate the other 80
 *  tools (weather, calculator, …) that never touch the user's machine. */
export function riskOf(tool) {
  // Arbitrary MCP tools can mutate external accounts or data. Until the user
  // saves an allow rule, treat them like writes instead of silently allowing.
  if (String(tool || '').startsWith('mcp__')) return 'write'
  return TOOL_RISK[tool] || 'read'
}

/** The argument that best identifies what a call will act on. */
function targetOf(tool, args = {}) {
  if (tool === 'terminal_run') return args.command || ''
  return args.path || args.src || args.dest || ''
}

function globToRegExp(glob) {
  const esc = String(glob).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  return new RegExp('^' + esc + '$', 'i')
}

export function ruleMatches(rule, tool, args) {
  if (!rule || rule.tool !== tool) return false
  if (!rule.pattern) return true
  return globToRegExp(rule.pattern).test(targetOf(tool, args))
}

function inScope(rule, ctx = {}) {
  if (rule.scope === 'chat') return rule.conversationId != null && String(rule.conversationId) === String(ctx.conversationId)
  if (rule.scope === 'project') return rule.projectId != null && String(rule.projectId) === String(ctx.projectId)
  return true // global
}

/**
 * Pure decision: 'allow' | 'deny' | 'ask'. Deny wins over allow regardless of
 * order or scope — a stored "never" must not be overridable by a broader yes.
 */
export function decide(rules, tool, args, ctx) {
  const applicable = (rules || []).filter(r => inScope(r, ctx) && ruleMatches(r, tool, args))
  if (applicable.some(r => r.outcome === 'deny')) return { outcome: 'deny', reason: 'a saved rule denies this' }
  if (applicable.some(r => r.outcome === 'allow')) return { outcome: 'allow', reason: 'a saved rule allows this' }
  if (riskOf(tool) === 'read') return { outcome: 'allow', reason: 'read-only' }
  return { outcome: 'ask', reason: 'no rule' }
}

/** Human-readable one-liner for the approval card. */
export function describeCall(tool, args = {}) {
  switch (tool) {
    case 'terminal_run':
      return `Run shell command: ${args.command || '(empty)'}`
    case 'fs_delete':
      return `Delete ${args.recursive ? 'recursively (whole directory tree): ' : ''}${args.path || '(unknown)'}`
    case 'fs_write':
      return `Write file: ${args.path || '(unknown)'}`
    case 'fs_edit':
      return `Edit file: ${args.path || '(unknown)'}`
    case 'fs_mkdir':
      return `Create directory: ${args.path || '(unknown)'}`
    case 'fs_move':
      return `Move ${args.src || '?'} → ${args.dest || '?'}`
    default:
      return `${tool} ${JSON.stringify(args).slice(0, 200)}`
  }
}

/**
 * Compute the patch a write would apply, by reading the file's current
 * contents. Returns null when there is nothing useful to show (new file with no
 * prior version, non-file tool, or the read failed).
 */
async function buildDiffPreview(tool, args = {}) {
  if (tool !== 'fs_write' && tool !== 'fs_edit') return null
  const { isDesktop } = await import('./tools/localFs')
  if (!isDesktop()) return null

  const core = window.__TAURI__?.core
  if (!core?.invoke) return null

  const { getWorkspaceCtx } = await import('./tools/localFs')
  let before = ''
  try {
    const raw = await core.invoke('fs_read', { path: args.path, ctx: getWorkspaceCtx() })
    before = typeof raw === 'string' ? raw : (raw?.content || '')
  } catch { before = '' } // new file

  let after
  if (tool === 'fs_write') {
    after = args.content ?? ''
  } else {
    const { oldString, newString, replaceAll } = args
    if (!oldString || !before.includes(oldString)) return null
    after = replaceAll
      ? before.split(oldString).join(newString ?? '')
      : before.replace(oldString, newString ?? '')
  }

  const { unifiedDiff, lineDiff, summarizeDiff } = await import('./diffPreview')
  const text = unifiedDiff(before, after, { maxLines: 120 })
  if (text === 'No changes.') return { text, ...summarizeDiff([]) }
  return { text, ...summarizeDiff(lineDiff(before, after)) }
}

// ── Runtime wiring ──────────────────────────────────────────────────────────

const RULES_KEY = 'permission_rules'
let promptFn = null
let rulesCache = null

/** App.jsx installs the UI here. Absent = deny (fail closed). */
export function setPermissionPrompt(fn) {
  promptFn = typeof fn === 'function' ? fn : null
}

export function _resetPermissions() {
  promptFn = null
  rulesCache = null
}

async function loadRules() {
  if (rulesCache) return rulesCache
  try { rulesCache = (await getSetting(RULES_KEY, [])) || [] } catch { rulesCache = [] }
  return rulesCache
}

async function saveRule(rule) {
  const rules = await loadRules()
  rulesCache = [...rules, rule]
  try { await setSetting(RULES_KEY, rulesCache) } catch { /* stays in memory */ }
}

export async function getPermissionRules() { return loadRules() }

export async function clearPermissionRules() {
  rulesCache = []
  try { await setSetting(RULES_KEY, []) } catch { /* ignore */ }
}

/* ── [audit] tool-permission decisions → local audit trail ──────────────────
 * requestPermission is THE central choke point for consequential tool
 * decisions, so every roll lands here — rule-derived, settings-preference,
 * user choice, or fail-closed. The trail gets the tool NAME + allowed boolean
 * + a coarse "how" decoded from the decision's own reason string. It NEVER
 * gets args bodies, command lines, file paths or the diff preview. The reason
 * strings are app-authored constants, so a drifted wording degrades to
 * how:'unknown' rather than to a lie. Recording is best-effort: a trail
 * failure must never change (or even delay) an approval decision.
 */
function auditHow(reason = '') {
  const r = String(reason)
  if (/saved rule|read-only/i.test(r)) return 'rule'
  if (/settings|auto-execution|Autonomous|Read Only|mode —/i.test(r)) return 'settings'
  if (/user/i.test(r)) return 'user'
  if (/approval UI|approval prompt/i.test(r)) return 'fail-closed'
  return 'unknown'
}

export async function requestPermission(tool, args, ctx = {}) {
  const decision = await _requestPermission(tool, args, ctx)
  try {
    // Audit persistence is best-effort. Do not put IndexedDB latency on the
    // tool-call critical path; a slow or blocked audit write must not stall an
    // otherwise-approved tool execution.
    import('./auditTrail').then(({ record }) => record('tool_permission_roll', {
      tool: String(tool || ''),
      allowed: !!(decision && decision.allowed),
      how: auditHow(decision && decision.reason),
    })).catch(() => {})
  } catch { /* [audit] a failing trail never breaks or delays the broker */ }
  return decision
}

/**
 * Gate one tool call. Returns {allowed, reason} — never throws, so a refusal
 * flows back to the model as an ordinary tool result. (The [audit] wrapper
 * above adds a best-effort trail entry around this; the decision is untouched.)
 */
async function _requestPermission(tool, args, ctx = {}) {
  let rules = []
  try { rules = await loadRules() } catch { rules = [] }

  const verdict = decide(rules, tool, args, ctx)
  if (verdict.outcome === 'allow') return { allowed: true, reason: verdict.reason }
  if (verdict.outcome === 'deny') return { allowed: false, reason: `Denied: ${verdict.reason}` }

  // Fail closed when no approval UI is installed (headless / tests)
  if (!promptFn) {
    return { allowed: false, reason: 'Denied: no approval UI is available to confirm this action.' }
  }

async function loadFeaturePrefs() {
  try {
    const chatPrefs = await getSetting('chat_prefs', null)
    if (chatPrefs?.features) return chatPrefs.features
    const legacyPrefs = await getSetting('prefs', null)
    return legacyPrefs?.features || {}
  } catch {
    return {}
  }
}

  // ── Permission Mode (global override) ──────────────────────────────────────
  // Modes: 'review' (default) | 'default' | 'auto' | 'turbo' | 'read-only'
  //   review    → prompt for every non-read tool (original behaviour)
  //   default   → prompt for destructive; auto-allow write (like prior default)
  //   auto      → auto-allow write & terminal; prompt only for truly destructive
  //   turbo     → auto-allow everything except explicitly dangerous destructive
  //   read-only → deny ALL non-read tools globally
  try {
    const features = await loadFeaturePrefs()
    const mode = features?.permissionMode || 'review'
    const risk = riskOf(tool)

    if (mode === 'read-only') {
      if (risk !== 'read') return { allowed: false, reason: 'Read Only mode — all write/terminal operations are disabled.' }
    } else if (mode === 'turbo') {
      // Turbo: auto-allow write & terminal, block only fs_delete with recursive flag
      if (tool === 'fs_delete' && args?.recursive) {
        // Fall through to prompt — recursive delete is always too dangerous
      } else if (risk === 'write' || risk === 'destructive') {
        return { allowed: true, reason: 'Turbo mode — command auto-approved.' }
      }
    } else if (mode === 'auto') {
      // Auto: auto-allow write, auto-allow terminal; still prompt fs_delete
      if (risk === 'write') return { allowed: true, reason: 'Auto mode — file operation auto-approved.' }
      if (['terminal_run', 'terminal_exec', 'proc_start'].includes(tool)) {
        return { allowed: true, reason: 'Auto mode — terminal auto-execution enabled.' }
      }
    } else if (mode === 'default') {
      // Default: same as prior per-tool settings behaviour but unified
      if (risk === 'write') return { allowed: true, reason: 'Default mode — file write auto-approved.' }
    }
    // 'review' mode (or unrecognised) falls through to per-tool checks below
  } catch {}

  // Check user preference for Terminal Command Auto Execution (legacy prefs)
  if (['terminal_run', 'terminal_exec', 'proc_start'].includes(tool)) {
    try {
      const features = await loadFeaturePrefs()
      const termSetting = features?.terminalApproval
      if (termSetting === 'auto') return { allowed: true, reason: 'Terminal auto-execution enabled in settings.' }
      if (termSetting === 'deny') return { allowed: false, reason: 'Terminal execution disabled in settings (Read Only).' }
    } catch {}
  }

  // Check user preference for File Edit & Write Auto Execution (legacy prefs)
  const WRITE_TOOLS = [
    'fs_write', 'fs_edit', 'fs_replace_content', 'fs_multi_replace',
    'fs_batch_replace', 'fs_patch', 'fs_batch_write', 'fs_write_append',
    'fs_mkdir', 'fs_move', 'fs_copy', 'fs_atomic_write',
  ]
  if (WRITE_TOOLS.includes(tool)) {
    try {
      const features = await loadFeaturePrefs()
      const writeSetting = features?.fileWriteApproval
      if (writeSetting === 'auto') return { allowed: true, reason: 'Autonomous file write/edit enabled in settings.' }
      if (writeSetting === 'deny') return { allowed: false, reason: 'File modification disabled in settings (Read Only).' }
    } catch {}
  }

  // Show the actual patch for a write — approving "write src/app.js" tells you
  // nothing; approving a visible diff does. Best-effort: never block on it.
  let diff = null
  try { diff = await buildDiffPreview(tool, args) } catch { diff = null }

  let answer
  try {
    answer = await promptFn({
      tool,
      args,
      ctx,
      risk: riskOf(tool),
      description: describeCall(tool, args),
      diff,
    })
  } catch {
    return { allowed: false, reason: 'Denied: the approval prompt failed.' }
  }

  if (!answer || answer.outcome !== 'allow') {
    return { allowed: false, reason: 'Denied by the user.' }
  }

  // remember: 'once' (default) | 'chat' | 'project' | 'global'
  if (answer.remember && answer.remember !== 'once') {
    const rule = { tool, outcome: 'allow', scope: answer.remember, at: Date.now() }
    if (answer.remember === 'chat') rule.conversationId = ctx.conversationId
    if (answer.remember === 'project') rule.projectId = ctx.projectId
    if (answer.pattern) rule.pattern = answer.pattern
    await saveRule(rule)
  }
  return { allowed: true, reason: 'Approved by the user.' }
}
