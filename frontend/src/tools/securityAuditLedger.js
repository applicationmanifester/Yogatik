/**
 * securityAuditLedger.js — Multi-phase Security Audit Ledger, Findings Schema,
 * Zero-Dependency Validators, and Attack-Class Reference Guides.
 *
 * Implements the structured, adversarial audit model from
 * cloudflare/security-audit-skill:
 *  - Coordinator-owned coverage-ledger.json tracking evaluation units & waves
 *  - Strict separation between hunter candidates and fresh verifier verdicts
 *  - Schema-validated findings.json (confirmed | needs_validation | rejected)
 *  - Trust Boundary & Result Rule (no severity on needs_validation; no
 *    checklist deviations promoted as vulnerabilities)
 *  - Target-neutral Markdown report compilation (REPORT.md, FINDINGS-DETAIL.md,
 *    NEEDS-VALIDATION.md)
 */

export const LEDGER_STATUSES = [
  'planned',
  'not_applicable',
  'out_of_scope',
  'in_progress',
  'covered',
  'candidate',
  'blocked',
  'deferred',
]

export const PRIOR_STATUSES = [
  'new',
  'prior_confirmed_same_source',
  'prior_confirmed_changed_source',
  'prior_needs_validation',
  'prior_deferred',
  'prior_blocked',
  'prior_out_of_scope',
  'prior_covered_same_source',
  'prior_covered_changed_source',
  'prior_rejected_claim_changed',
  'none',
]

export const FINDING_VERDICTS = ['confirmed', 'needs_validation', 'rejected']
export const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']
export const CONFIDENCE_LEVELS = ['low', 'medium', 'high']

const LEDGER_STATUS_SET = new Set(LEDGER_STATUSES)
const PRIOR_STATUS_SET = new Set(PRIOR_STATUSES)
const VERDICT_SET = new Set(FINDING_VERDICTS)
const SEVERITY_SET = new Set(SEVERITIES)
const CONFIDENCE_SET = new Set(CONFIDENCE_LEVELS)

export const ATTACK_CLASS_GUIDES = {
  'CLIENT-SIDE': {
    id: 'CLIENT-SIDE',
    title: 'Client-Side, Browser, Electron IPC & DOM Security',
    surfaces: ['DOM rendering', 'postMessage / WebView', 'Electron IPC / preload', 'CSP / CORS', 'prototype pollution'],
    checks: [
      'Trace untrusted data (URL params, Markdown/HTML, postMessage, IPC payloads) to DOM sinks (innerHTML, dangerouslySetInnerHTML, document.write).',
      'Verify Electron preload bridges validate sender frame/origin and never expose raw Node require/fs without path containment.',
      'Check postMessage listeners for strict event.origin checks before acting on payload data.',
      'Inspect object merge/clone helpers for __proto__, constructor, or prototype key assignment.',
    ],
    antiPatterns: [
      'Do NOT flag missing CSP/HSTS headers as a standalone vulnerability without an injection or downgrade path across a trust boundary.',
    ],
  },
  'AI-AND-LLM': {
    id: 'AI-AND-LLM',
    title: 'AI, LLM, Agent Tooling & MCP Trust Boundaries',
    surfaces: ['web/MCP tool outputs', 'system prompt assembly', 'repo-loaded instructions/skills', 'tool permission broker', 'canary/PII guards'],
    checks: [
      'Verify external-content tools (web_search, lightpanda, firecrawl, mcp__*) pass through prompt-injection sanitization before entering model context.',
      'Verify repo-supplied instructions/commands (e.g. .yogatik/commands, SKILL.md) cannot override user-edited skills or auto-execute shell commands.',
      'Check tool permission brokers fail closed when no approval UI is present and never trust model-supplied workspace/chat IDs.',
      'Check canary/secret-redaction guards bound memory and run on tool/model egress.',
    ],
    antiPatterns: [
      'Do NOT report theoretical prompt-injection phrasing as confirmed without showing which lower-trust source crosses into a privileged tool or secret sink.',
    ],
  },
  'WEB-PROTOCOL-AND-AUTH': {
    id: 'WEB-PROTOCOL-AND-AUTH',
    title: 'HTTP Protocols, Auth, Access Control, SSRF & CORS',
    surfaces: ['auth middleware', 'IDOR/tenant scoping', 'CORS proxy / relays', 'webhooks', 'SSRF'],
    checks: [
      'Verify every resource read/write scopes queries by authenticated principal/tenant ID.',
      'Check outbound fetch/proxy handlers for protocol/host allowlists, redirect handling, and credential header stripping.',
      'Verify CORS origin checks reject untrusted origins instead of falling back to an allowed origin or wildcard with credentials.',
    ],
    antiPatterns: [
      'Do NOT flag missing rate limits as a vulnerability unless an abuse path causes concrete resource/auth compromise.',
    ],
  },
  'SUPPLY-CHAIN-AND-RELEASE': {
    id: 'SUPPLY-CHAIN-AND-RELEASE',
    title: 'Supply Chain, Plugins, CI/CD & Auto-Update',
    surfaces: ['plugin/skill bundles', 'auto-updater', 'CI workflows', 'package scripts'],
    checks: [
      'Verify imported plugin/skill JSON or Markdown bundles cannot execute arbitrary code or tamper with built-in security rules.',
      'Check CI workflows for untrusted PR input interpolated into shell run steps.',
    ],
    antiPatterns: [
      'Do NOT report unpinned devDependencies alone without a reachable build/runtime compromise path.',
    ],
  },
  'MEMORY-SAFETY-AND-BINARY': {
    id: 'MEMORY-SAFETY-AND-BINARY',
    title: 'Native Code, FFI, Rust/C++ & Binary Boundaries',
    surfaces: ['unsafe Rust blocks', 'FFI/N-API bridges', 'subprocess spawning', 'archive/parser bounds'],
    checks: [
      'Inspect FFI/native bindings and archive/media parsers for unchecked lengths, integer overflows, or command argument injection.',
    ],
    antiPatterns: [
      'Do NOT report parser panics on unreachable internal-only fixtures as remote exploits.',
    ],
  },
}

function normalizeStringArray(arr) {
  return Array.isArray(arr) ? arr.map(x => String(x || '').trim()).filter(Boolean) : []
}

/**
 * Create a new coordinator-owned coverage ledger.
 */
export function createCoverageLedger({ target = 'workspace', units = [] } = {}) {
  const ledger = {
    schema_version: '1.0.0',
    target: String(target || 'workspace'),
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    units: [],
  }
  for (const unit of units) {
    upsertLedgerUnit(ledger, unit)
  }
  return ledger
}

/**
 * Insert or update an evaluation unit in the ledger (coordinator-only).
 */
export function upsertLedgerUnit(ledger, unit = {}) {
  if (!ledger || !Array.isArray(ledger.units)) {
    throw new Error('Invalid ledger object')
  }
  const coverageId = String(unit.coverage_id || '').trim()
  if (!coverageId) throw new Error('coverage_id is required')

  const normalized = {
    coverage_id: coverageId,
    canonical_refs: normalizeStringArray(unit.canonical_refs),
    surface: String(unit.surface || 'unknown').trim(),
    boundary: String(unit.boundary || 'unspecified').trim(),
    subsystem: String(unit.subsystem || 'core').trim(),
    attack_class: String(unit.attack_class || 'CLIENT-SIDE').trim(),
    starting_paths: normalizeStringArray(unit.starting_paths),
    ordinary_attack_class_block: unit.ordinary_attack_class_block || null,
    selected_companion_blocks: normalizeStringArray(unit.selected_companion_blocks),
    excluded_blocks: normalizeStringArray(unit.excluded_blocks),
    prior_status: PRIOR_STATUS_SET.has(unit.prior_status) ? unit.prior_status : 'new',
    wave: Number.isInteger(unit.wave) && unit.wave >= 0 ? unit.wave : 0,
    status: LEDGER_STATUS_SET.has(unit.status) ? unit.status : 'planned',
    agent_id: unit.agent_id ? String(unit.agent_id).toLowerCase().replace(/[^a-z0-9_-]/g, '') : null,
    reviewed_paths: normalizeStringArray(unit.reviewed_paths),
    local_checks: normalizeStringArray(unit.local_checks),
    result_fingerprints: normalizeStringArray(unit.result_fingerprints),
    unresolved: normalizeStringArray(unit.unresolved),
    attempts: Array.isArray(unit.attempts) ? unit.attempts : [],
  }

  const idx = ledger.units.findIndex(u => u.coverage_id === coverageId)
  if (idx >= 0) ledger.units[idx] = normalized
  else ledger.units.push(normalized)
  ledger.updated_at = new Date().toISOString()
  return normalized
}

/**
 * Record one hunter/critic attempt against an existing ledger unit.
 */
export function recordLedgerAttempt(ledger, coverageId, attempt = {}) {
  const unit = ledger?.units?.find(u => u.coverage_id === coverageId)
  if (!unit) throw new Error(`Unknown coverage_id: ${coverageId}`)

  const cleanAttempt = {
    wave: Number.isInteger(attempt.wave) ? attempt.wave : unit.wave + 1,
    status: LEDGER_STATUS_SET.has(attempt.status) ? attempt.status : 'covered',
    agent_id: String(attempt.agent_id || 'hunter').toLowerCase().replace(/[^a-z0-9_-]/g, ''),
    reviewed_paths: normalizeStringArray(attempt.reviewed_paths),
    local_checks: normalizeStringArray(attempt.local_checks),
    result_fingerprints: normalizeStringArray(attempt.result_fingerprints),
    unresolved: normalizeStringArray(attempt.unresolved),
    reassignment_reason: attempt.reassignment_reason ? String(attempt.reassignment_reason) : null,
    recorded_at: new Date().toISOString(),
  }

  unit.attempts.push(cleanAttempt)
  unit.wave = cleanAttempt.wave
  unit.status = cleanAttempt.status
  unit.agent_id = cleanAttempt.agent_id
  unit.reviewed_paths = [...new Set([...unit.reviewed_paths, ...cleanAttempt.reviewed_paths])]
  unit.local_checks = [...new Set([...unit.local_checks, ...cleanAttempt.local_checks])]
  unit.result_fingerprints = [...new Set([...unit.result_fingerprints, ...cleanAttempt.result_fingerprints])]
  unit.unresolved = cleanAttempt.unresolved
  ledger.updated_at = new Date().toISOString()
  return unit
}

/**
 * Zero-dependency validator for coverage-ledger.json.
 */
export function validateCoverageLedger(ledger) {
  const errors = []
  if (!ledger || typeof ledger !== 'object' || !Array.isArray(ledger.units)) {
    return { valid: false, errors: ['Ledger must be an object with a units array.'], stats: null }
  }

  const seenIds = new Set()
  const statusCounts = {}

  ledger.units.forEach((u, idx) => {
    const prefix = `units[${idx}]`
    if (!u || typeof u !== 'object') {
      errors.push(`${prefix}: unit must be an object`)
      return
    }
    if (!u.coverage_id || typeof u.coverage_id !== 'string') {
      errors.push(`${prefix}: missing coverage_id`)
    } else if (seenIds.has(u.coverage_id)) {
      errors.push(`${prefix}: duplicate coverage_id "${u.coverage_id}"`)
    } else {
      seenIds.add(u.coverage_id)
    }

    if (!LEDGER_STATUS_SET.has(u.status)) {
      errors.push(`${prefix} (${u.coverage_id}): invalid status "${u.status}"`)
    } else {
      statusCounts[u.status] = (statusCounts[u.status] || 0) + 1
    }

    if (u.prior_status && !PRIOR_STATUS_SET.has(u.prior_status)) {
      errors.push(`${prefix} (${u.coverage_id}): invalid prior_status "${u.prior_status}"`)
    }

    if (!Array.isArray(u.starting_paths) || u.starting_paths.length === 0) {
      errors.push(`${prefix} (${u.coverage_id}): starting_paths must be a non-empty array`)
    }

    if ((u.status === 'covered' || u.status === 'candidate') && (!Array.isArray(u.reviewed_paths) || u.reviewed_paths.length === 0)) {
      errors.push(`${prefix} (${u.coverage_id}): status "${u.status}" requires non-empty reviewed_paths`)
    }

    if (u.status === 'covered' && (!Array.isArray(u.attempts) || u.attempts.length === 0)) {
      errors.push(`${prefix} (${u.coverage_id}): status "covered" requires at least one recorded attempt`)
    }
  })

  return {
    valid: errors.length === 0,
    errors,
    stats: {
      total_units: ledger.units.length,
      by_status: statusCounts,
    },
  }
}

/**
 * Create a structured finding record for findings.json.
 */
export function createFindingRecord(input = {}) {
  const verdict = VERDICT_SET.has(input.status) ? input.status : 'needs_validation'
  const record = {
    finding_id: String(input.finding_id || `FIND-${Date.now().toString(36).toUpperCase()}`),
    coverage_id: input.coverage_id ? String(input.coverage_id) : null,
    fingerprint: String(input.fingerprint || `${input.title || 'finding'}:${input.source_trace?.[0]?.file || 'unknown'}:${input.source_trace?.[0]?.line || 0}`),
    status: verdict,
    title: String(input.title || '').trim(),
    attack_class: String(input.attack_class || 'CLIENT-SIDE'),
    cwe: input.cwe || null,
    hunter_agent_id: input.hunter_agent_id || 'hunter',
    verifier_agent_id: input.verifier_agent_id || null,
    trust_boundary: input.trust_boundary || null,
    source_trace: Array.isArray(input.source_trace) ? input.source_trace : [],
    remediation: input.remediation ? String(input.remediation) : null,
  }

  if (verdict === 'confirmed') {
    record.severity = SEVERITY_SET.has(String(input.severity || '').toUpperCase())
      ? String(input.severity).toUpperCase()
      : 'MEDIUM'
    record.confidence = input.confidence || { level: 'medium', rationale: '' }
  } else if (verdict === 'needs_validation') {
    // Cloudflare rule: needs_validation MUST NOT carry a severity rating
    record.unresolved_facts = normalizeStringArray(input.unresolved_facts)
    record.validation_plan = String(input.validation_plan || '').trim()
  } else if (verdict === 'rejected') {
    record.rejection_rationale = String(input.rejection_rationale || '').trim()
  }

  return record
}

/**
 * Zero-dependency validator for findings.json (mirrors validate-findings.cjs).
 */
export function validateFindings(doc) {
  const errors = []
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.findings)) {
    return { valid: false, errors: ['Findings document must be an object with a findings array.'], summary: null }
  }

  const seenIds = new Set()
  const counts = { confirmed: 0, needs_validation: 0, rejected: 0 }

  doc.findings.forEach((f, idx) => {
    const prefix = `findings[${idx}]`
    if (!f || typeof f !== 'object') {
      errors.push(`${prefix}: finding must be an object`)
      return
    }
    if (!f.finding_id) errors.push(`${prefix}: missing finding_id`)
    else if (seenIds.has(f.finding_id)) errors.push(`${prefix}: duplicate finding_id "${f.finding_id}"`)
    else seenIds.add(f.finding_id)

    if (!f.title) errors.push(`${prefix} (${f.finding_id}): missing title`)
    if (!VERDICT_SET.has(f.status)) {
      errors.push(`${prefix} (${f.finding_id}): invalid status "${f.status}"`)
      return
    }
    counts[f.status]++

    if (f.status === 'confirmed') {
      if (!SEVERITY_SET.has(f.severity)) {
        errors.push(`${prefix} (${f.finding_id}): confirmed finding requires valid severity`)
      }
      if (!f.confidence || !CONFIDENCE_SET.has(f.confidence.level) || !f.confidence.rationale) {
        errors.push(`${prefix} (${f.finding_id}): confirmed finding requires confidence { level, rationale }`)
      }
      const tb = f.trust_boundary
      if (!tb || !tb.lower_trust_principal || !tb.boundary_crossed || !tb.observed_result) {
        errors.push(`${prefix} (${f.finding_id}): confirmed finding requires trust_boundary { lower_trust_principal, boundary_crossed, observed_result }`)
      }
      if (!Array.isArray(f.source_trace) || f.source_trace.length === 0) {
        errors.push(`${prefix} (${f.finding_id}): confirmed finding requires non-empty source_trace`)
      }
      if (f.verifier_agent_id && f.hunter_agent_id && f.verifier_agent_id === f.hunter_agent_id) {
        errors.push(`${prefix} (${f.finding_id}): separation of duties violated (hunter and verifier cannot be the same agent)`)
      }
    } else if (f.status === 'needs_validation') {
      if (f.severity !== undefined && f.severity !== null) {
        errors.push(`${prefix} (${f.finding_id}): needs_validation record must NOT carry a severity rating`)
      }
      if (!Array.isArray(f.unresolved_facts) || f.unresolved_facts.length === 0) {
        errors.push(`${prefix} (${f.finding_id}): needs_validation record requires unresolved_facts`)
      }
      if (!f.validation_plan) {
        errors.push(`${prefix} (${f.finding_id}): needs_validation record requires validation_plan`)
      }
    } else if (f.status === 'rejected') {
      if (!f.rejection_rationale) {
        errors.push(`${prefix} (${f.finding_id}): rejected record requires rejection_rationale`)
      }
    }
  })

  return {
    valid: errors.length === 0,
    errors,
    summary: {
      total: doc.findings.length,
      ...counts,
    },
  }
}

/**
 * Compile target-neutral REPORT.md, FINDINGS-DETAIL.md, and NEEDS-VALIDATION.md
 * strictly from validated findings and coverage ledger.
 */
export function compileAuditReports(doc = { findings: [] }, ledger = null) {
  const findings = Array.isArray(doc.findings) ? doc.findings : []
  const confirmed = findings.filter(f => f.status === 'confirmed')
  const needsValidation = findings.filter(f => f.status === 'needs_validation')
  const rejected = findings.filter(f => f.status === 'rejected')
  const target = doc.target || ledger?.target || 'Workspace'

  const ledgerStats = ledger ? validateCoverageLedger(ledger).stats : null
  let reportMd = `# Security Audit Report — ${target}\n\n`
  reportMd += `- **Confirmed:** ${confirmed.length}\n`
  reportMd += `- **Needs Validation:** ${needsValidation.length}\n`
  reportMd += `- **Rejected (Disproved):** ${rejected.length}\n`
  if (ledgerStats) {
    reportMd += `- **Coverage Units:** ${ledgerStats.total_units} (${JSON.stringify(ledgerStats.by_status)})\n`
  }
  reportMd += `\n## Confirmed Findings\n\n`
  if (confirmed.length === 0) {
    reportMd += `No confirmed vulnerabilities survived adversarial verification.\n`
  } else {
    reportMd += `| ID | Severity | Title | Boundary Crossed | Confidence |\n|---|---|---|---|---|\n`
    for (const f of confirmed) {
      reportMd += `| ${f.finding_id} | ${f.severity} | ${f.title} | ${f.trust_boundary?.boundary_crossed || '-'} | ${f.confidence?.level || '-'} |\n`
    }
  }

  let findingsDetailMd = `# Confirmed Findings Detail — ${target}\n\n`
  if (confirmed.length === 0) {
    findingsDetailMd += `No confirmed findings.\n`
  } else {
    for (const f of confirmed) {
      const tb = f.trust_boundary || {}
      findingsDetailMd += `## ${f.finding_id}: ${f.title} (${f.severity})\n\n`
      findingsDetailMd += `- **Attack Class:** ${f.attack_class}${f.cwe ? ` | **CWE:** ${f.cwe}` : ''}\n`
      findingsDetailMd += `- **Confidence:** ${f.confidence?.level} — ${f.confidence?.rationale}\n`
      findingsDetailMd += `- **Trust Boundary:** ${tb.lower_trust_principal} -> ${tb.boundary_crossed} -> ${tb.affected_resource || 'target'}\n`
      findingsDetailMd += `- **Observed Result:** ${tb.observed_result}\n`
      if (f.source_trace?.length) {
        findingsDetailMd += `- **Source Trace:**\n${f.source_trace.map(s => `  - \`${s.file}:${s.line}\`${s.symbol ? ` (${s.symbol})` : ''}`).join('\n')}\n`
      }
      if (f.remediation) findingsDetailMd += `\n**Remediation:**\n${f.remediation}\n`
      findingsDetailMd += `\n---\n\n`
    }
  }

  let needsValidationMd = `# Findings Needing Validation — ${target}\n\n`
  if (needsValidation.length === 0) {
    needsValidationMd += `No unresolved hypotheses.\n`
  } else {
    for (const f of needsValidation) {
      needsValidationMd += `## ${f.finding_id}: ${f.title}\n\n`
      needsValidationMd += `- **Unresolved Facts:**\n${(f.unresolved_facts || []).map(u => `  - ${u}`).join('\n')}\n`
      needsValidationMd += `- **Validation Plan:** ${f.validation_plan}\n\n`
    }
  }

  return { reportMd, findingsDetailMd, needsValidationMd }
}
