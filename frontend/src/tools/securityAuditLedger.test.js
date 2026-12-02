import { describe, it, expect } from 'vitest'
import {
  createCoverageLedger,
  upsertLedgerUnit,
  recordLedgerAttempt,
  validateCoverageLedger,
  createFindingRecord,
  validateFindings,
  compileAuditReports,
  ATTACK_CLASS_GUIDES,
} from './securityAuditLedger'
import { deepsecTool } from './deepsec'

describe('Security Audit Ledger & Findings Schema', () => {
  it('creates and validates a coverage ledger with attempts', () => {
    const ledger = createCoverageLedger({
      target: 'yogatik',
      units: [
        {
          coverage_id: 'unit-cors-proxy',
          surface: 'http-proxy',
          boundary: 'browser -> cors-proxy/worker.js -> provider API',
          subsystem: 'cors-proxy',
          attack_class: 'WEB-PROTOCOL-AND-AUTH',
          starting_paths: ['cors-proxy/worker.js'],
        },
      ],
    })

    expect(validateCoverageLedger(ledger).valid).toBe(true)

    recordLedgerAttempt(ledger, 'unit-cors-proxy', {
      wave: 1,
      status: 'covered',
      agent_id: 'hunter-1',
      reviewed_paths: ['cors-proxy/worker.js'],
      local_checks: ['corsPolicy.test.js'],
      result_fingerprints: ['fp-cors-1'],
    })

    const check = validateCoverageLedger(ledger)
    expect(check.valid).toBe(true)
    expect(check.stats.by_status.covered).toBe(1)
  })

  it('rejects covered ledger units without reviewed_paths or duplicate IDs', () => {
    const ledger = createCoverageLedger({ target: 'test' })
    upsertLedgerUnit(ledger, {
      coverage_id: 'u1',
      starting_paths: ['a.js'],
      status: 'covered',
      reviewed_paths: [],
    })
    const res = validateCoverageLedger(ledger)
    expect(res.valid).toBe(false)
    expect(res.errors.some(e => e.includes('reviewed_paths'))).toBe(true)
  })

  it('enforces separation of duties and needs_validation without severity', () => {
    const confirmed = createFindingRecord({
      finding_id: 'F-1',
      status: 'confirmed',
      title: 'Unguarded external tool output',
      severity: 'HIGH',
      hunter_agent_id: 'hunter-a',
      verifier_agent_id: 'verifier-b',
      confidence: { level: 'high', rationale: 'Verified direct data flow in agent.js' },
      trust_boundary: {
        lower_trust_principal: 'external web page',
        accepted_input: 'tool output text',
        intended_control: 'guardExternal',
        boundary_crossed: 'tool -> LLM system/user context',
        affected_resource: 'agent prompt context',
        observed_result: 'prompt injection directives pass unsanitized',
      },
      source_trace: [{ file: 'frontend/src/agent.js', line: 529 }],
    })

    const needsVal = createFindingRecord({
      finding_id: 'F-2',
      status: 'needs_validation',
      title: 'Potential SSRF in custom endpoint',
      unresolved_facts: ['Whether custom endpoint routes through worker'],
      validation_plan: 'Trace tools/http.js against cors-proxy/worker.js',
    })

    const rejected = createFindingRecord({
      finding_id: 'F-3',
      status: 'rejected',
      title: 'Missing HSTS header on localhost dev server',
      rejection_rationale: 'Checklist deviation only; localhost is not a remote TLS trust boundary.',
    })

    const valid = validateFindings({ findings: [confirmed, needsVal, rejected] })
    expect(valid.valid).toBe(true)
    expect(valid.summary).toEqual({ total: 3, confirmed: 1, needs_validation: 1, rejected: 1 })

    // Violate separation of duties
    const sameAgent = { ...confirmed, verifier_agent_id: 'hunter-a' }
    expect(validateFindings({ findings: [sameAgent] }).valid).toBe(false)

    // Violate no-severity rule on needs_validation
    const badNeedsVal = { ...needsVal, severity: 'HIGH' }
    expect(validateFindings({ findings: [badNeedsVal] }).valid).toBe(false)
  })

  it('compiles target-neutral Markdown reports via deepsecTool actions', async () => {
    const confirmed = createFindingRecord({
      finding_id: 'F-10',
      status: 'confirmed',
      title: 'CORS fallback origin leak',
      severity: 'HIGH',
      hunter_agent_id: 'hunter-1',
      verifier_agent_id: 'verifier-2',
      confidence: { level: 'high', rationale: 'Confirmed in worker.js' },
      trust_boundary: {
        lower_trust_principal: 'untrusted origin',
        boundary_crossed: 'Origin header -> CORS response',
        observed_result: 'Access-Control-Allow-Origin reflects allowlist[0]',
      },
      source_trace: [{ file: 'cors-proxy/worker.js', line: 67 }],
      remediation: 'Return 403 when origin is not in ALLOWED_ORIGINS.',
    })

    const res = await deepsecTool.execute({
      action: 'export_reports',
      findings: { target: 'Yogatik', findings: [confirmed] },
    })

    expect(res.success).toBe(true)
    expect(res.reportMd).toContain('Confirmed:** 1')
    expect(res.findingsDetailMd).toContain('F-10: CORS fallback origin leak')
    expect(res.needsValidationMd).toContain('No unresolved hypotheses')

    const guides = await deepsecTool.execute({ action: 'attack_guides', attackClass: 'AI-AND-LLM' })
    expect(guides.success).toBe(true)
    expect(guides.guide.title).toBe(ATTACK_CLASS_GUIDES['AI-AND-LLM'].title)
  })
})
