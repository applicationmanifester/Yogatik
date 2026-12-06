import { describe, it, expect, beforeEach } from 'vitest'
import { logError, getErrorLog, clearErrorLog, diagnoseError, getDiagnosticsReport } from './errorLog'

beforeEach(() => clearErrorLog())

describe('error log ring buffer', () => {
  it('records entries with kind, message and time', () => {
    logError('error', 'boom', 'at x')
    const log = getErrorLog()
    expect(log).toHaveLength(1)
    expect(log[0]).toMatchObject({ kind: 'error', message: 'boom' })
    expect(typeof log[0].at).toBe('number')
  })

  it('caps at 50 newest entries', () => {
    for (let i = 0; i < 60; i++) logError('error', `e${i}`)
    const log = getErrorLog()
    expect(log).toHaveLength(50)
    expect(log[0].message).toBe('e10')      // oldest 10 dropped
    expect(log.at(-1).message).toBe('e59')
  })
})

describe('diagnoseError', () => {
  it('suggests the exact hosted origin for local Ollama CORS', () => {
    const d = diagnoseError('Failed to fetch 127.0.0.1:11434 due to CORS')
    expect(d.type).toBe('ollama')
    expect(d.suggestion).toContain('https://yogatik.web.app')
    expect(d.suggestion).not.toContain('OLLAMA_ORIGINS="*"')
  })

  it('diagnoses auth errors and suggests updating key', () => {
    const d = diagnoseError('401 Unauthorized: Invalid API key provided')
    expect(d.type).toBe('auth')
    expect(d.actionType).toBe('settings')
  })

  it('diagnoses rate limit and quota exhaustion', () => {
    const d = diagnoseError('429 Too Many Requests: Rate limit reached')
    expect(d.type).toBe('quota')
    expect(d.actionType).toBe('autopick')
  })

  it('diagnoses retired / not found model', () => {
    const d = diagnoseError('Error 404: The model `gpt-3.5-turbo-0301` has been decommissioned')
    expect(d.type).toBe('model_not_found')
    expect(d.actionType).toBe('autopick')
  })

  it('diagnoses network disconnection', () => {
    const d = diagnoseError('TypeError: Failed to fetch')
    expect(d.type).toBe('network')
    expect(d.actionType).toBe('retry')
  })

  it('generates a valid diagnostics dump', () => {
    logError('error', 'Test error report')
    const report = JSON.parse(getDiagnosticsReport())
    expect(report.errorCount).toBe(1)
    expect(report.recentErrors[0].message).toBe('Test error report')
  })
})

describe('diagnoseError — on-device model storage', () => {
  // The literal string from a real report (WebLLM, provider "local"). It has no
  // provider in it at all: WebLLM streams weights through the Cache API, so this
  // is local disk. It used to fall through to the generic bucket and tell the
  // user "an unexpected response was received from the model provider".
  it('recognises a Cache API write failure as a local download problem', () => {
    const d = diagnoseError("Failed to execute 'add' on 'Cache': Request failed")
    expect(d.type).toBe('model_storage')
    expect(d.category).toBe('On-Device Model Storage')
    expect(d.suggestion).not.toMatch(/provider/i)
  })

  it('reports a browser storage quota failure as disk space, not a rate limit', () => {
    const d = diagnoseError("QuotaExceededError: Failed to execute 'put' on 'Cache': Quota exceeded.")
    expect(d.type).toBe('model_storage')
    // The bare `quota` test would otherwise claim a provider rate limit and
    // offer Auto-Pick, which cannot fix a full disk.
    expect(d.actionType).not.toBe('autopick')
    expect(d.title).toMatch(/space/i)
  })

  it('still treats a genuine provider quota error as a rate limit', () => {
    const d = diagnoseError('429: You exceeded your current quota, please check your plan and billing details')
    expect(d.type).toBe('quota')
    expect(d.actionType).toBe('autopick')
  })
})

describe('diagnoseError — prompt-injection canary leak', () => {
  // The literal message agent.js's checkCanaryForLeak logs. Reported through the
  // generic bucket this read as "Model Execution Failed — an unexpected response
  // was received from the model provider" and sent the user to their API key for
  // a security event that has nothing to do with one.
  it('recognises a canary leak as a security event, not a provider failure', () => {
    const d = diagnoseError(
      'Prompt-injection defense: canary leak detected — the reply echoed an internal marker it was ' +
      'told never to reveal.',
    )
    expect(d.type).toBe('prompt_injection')
    expect(d.category).toBe('Prompt-Injection Defense')
    expect(d.suggestion).not.toMatch(/provider/i)
    expect(d.actionType).toBe('dismiss')
  })

  it('does not collide with the quota/storage buckets it sits next to', () => {
    expect(diagnoseError('429: You exceeded your current quota').type).toBe('quota')
    expect(diagnoseError("QuotaExceededError: Failed to execute 'put' on 'Cache'").type).toBe('model_storage')
  })
})

describe('tool-argument errors are not provider failures', () => {
  // Field report: fs_search returned "query is required" and the UI announced
  // "Model Execution Failed — an unexpected response was received from the
  // model provider". That sends the user to check their API key over a missing
  // argument the model simply forgot.
  const cases = [
    'query is required',
    'path is required',
    'command is required',
    'Missing required parameter: url',
    'text is required to type',
    'Provide a job title or role to search for.',
    'url is required to navigate',
    'Invalid argument: depth must be a number',
    'old_string and new_string are required (e.g. { path: "src/file.js", old_string: "...", new_string: "..." })',
  ]

  for (const msg of cases) {
    it(`classifies "${msg}" as a tool input problem`, () => {
      const d = diagnoseError(msg)
      expect(d.category).not.toMatch(/provider/i)
      expect(d.suggestion).not.toMatch(/model provider/i)
      expect(d.type).toBe('tool_input')
    })
  }

  it('still blames the provider for a genuine provider failure', () => {
    const d = diagnoseError('502 Bad Gateway from upstream')
    expect(d.type).not.toBe('tool_input')
  })

  it('does not hijack an auth error that happens to say "required"', () => {
    const d = diagnoseError('401 Unauthorized: API key required')
    expect(d.type).not.toBe('tool_input')
  })
})

describe('bucket ordering (the bugs are always ordering bugs)', () => {
  // MEASURED in the field: browser_control answered `refresh` with "Unsupported
  // action" and the card read "PROVIDER / EXECUTION ERROR — Model Execution
  // Failed — an unexpected response was received from the model provider".
  // That points the user at their API key, network and credit balance for a
  // problem that is none of those, and the model at nothing at all.
  it('blames the tool call, not the provider, for an unsupported action', () => {
    for (const msg of [
      'Unsupported action: go_back. Valid actions are: navigate, read, click.',
      'Unknown action: refresh',
      'Unsupported git operation: rebase',
    ]) {
      const d = diagnoseError(msg)
      expect(d.type, msg).toBe('tool_input')
      expect(d.category, msg).not.toMatch(/provider/i)
      expect(d.suggestion, msg).not.toMatch(/model provider/i)
    }
  })

  it('reports a locked capability as the paywall, not as a missing argument', () => {
    // "Yogatik Pro IS REQUIRED for file access" matches the tool_input bucket's
    // /\b[a-z_]+ is required\b/ — so if the entitlement check is moved below it,
    // the paywall is reported as the model forgetting a parameter, with a Try
    // Again button that can only ever fail again.
    const d = diagnoseError('Yogatik Pro is required for file access. The trial has ended.')
    expect(d.type).toBe('entitlement')
    expect(d.actionType).toBe('upgrade')
  })

  it('reports a locked capability as the paywall, not as "wrong build"', () => {
    // The workspace bucket matches /desktop app/, which would tell someone
    // running the desktop app that they need the desktop app.
    const d = diagnoseError('Yogatik Pro is required for shell and process access in the desktop app.')
    expect(d.type).toBe('entitlement')
    expect(d.title).not.toMatch(/not available in this build/i)
  })

  it('still lets a real provider failure through', () => {
    expect(diagnoseError('502 Bad Gateway from upstream').type).toBe('general')
    expect(diagnoseError('401 Unauthorized').type).not.toBe('tool_input')
  })
})

describe('a browser timeout is not a provider failure', () => {
  it('classifies a wait timeout as a page problem', () => {
    const d = diagnoseError('Timed out after 10000ms waiting for "#root > *" on http://localhost:5176. Nothing has rendered on that page at all.')
    expect(d.type).toBe('tool_input')
    expect(d.category).not.toMatch(/provider/i)
    expect(d.suggestion).not.toMatch(/model provider/i)
    expect(d.title).toBe('The Page Did Not Match')
  })

  it('still blames the provider for a real provider failure', () => {
    expect(diagnoseError('503 Service Unavailable').type).toBe('general')
  })
})

describe('fs_edit and workspace errors are never misdiagnosed as model retirement', () => {
  it('diagnoses "old_string not found in file" as a file edit mismatch, not a model error', () => {
    const d = diagnoseError("Error invoking remote method 'fs_edit': Error: old_string not found in file")
    expect(d.type).toBe('fs_edit_mismatch')
    expect(d.category).toBe('File Edit Mismatch')
    expect(d.title).toBe('Target Text Not Found in File')
    expect(d.suggestion).not.toMatch(/provider|auto-pick|model/i)
  })

  it('diagnoses "old_string is not unique" with helpful advice', () => {
    const d = diagnoseError('Error: old_string is not unique (3 matches) within lines 10 to 50')
    expect(d.type).toBe('fs_edit_mismatch')
    expect(d.title).toBe('Multiple Matches Found in File')
    expect(d.suggestion).toMatch(/replace_all/i)
  })

  it('diagnoses missing files without claiming the model is retired', () => {
    const d = diagnoseError('File not found: src/components/Missing.jsx (no such file or directory)')
    expect(d.type).toBe('fs_not_found')
    expect(d.category).toBe('File Not Found')
    expect(d.title).toBe('File Not Found on Disk')
    expect(d.suggestion).not.toMatch(/provider|auto-pick|model/i)
  })

  it('diagnoses "Path is a directory, not a file" as a directory issue, not a provider failure', () => {
    const d = diagnoseError("Error invoking remote method 'fs_read': Error: Path is a directory, not a file")
    expect(d.type).toBe('fs_directory')
    expect(d.category).toBe('Directory Specified')
    expect(d.title).toBe('Path Is a Directory, Not a File')
    expect(d.suggestion).toMatch(/fs_list|fs_file_tree/i)
    expect(d.suggestion).not.toMatch(/model provider/i)
  })

  it('diagnoses permission denied errors properly', () => {
    const d = diagnoseError('Error: EACCES: permission denied, open "/etc/shadow"')
    expect(d.type).toBe('fs_permission')
    expect(d.category).toBe('File Permissions')
    expect(d.title).toBe('Permission Denied')
    expect(d.suggestion).not.toMatch(/model provider/i)
  })

  it('diagnoses NVIDIA NIM context length limit error with actionable auto-pick suggestion', () => {
    const d = diagnoseError('Please reduce the length of the messages or completion.')
    expect(d.type).toBe('context_length')
    expect(d.category).toBe('Context Window / Token Limit')
    expect(d.title).toBe('Prompt Exceeds Context Window')
    expect(d.actionType).toBe('autopick')
    expect(d.actionLabel).toBe('Auto-Pick High-Context Model')
  })
})

