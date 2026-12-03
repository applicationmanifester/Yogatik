/**
 * Core pure logic for Local CLI & ACP Agent Drivers
 * (Claude Code, Codex CLI, Grok CLI, OpenCode, Kiro, Pi, Cursor, and custom ACP).
 * Normalizes each CLI's native output / ACP JSON-RPC stream into canonical events
 * and builds bidirectional permission/input frames.
 * Kept pure (no Electron imports) so it can be unit-tested directly under Vitest.
 */

const DRIVER_SPECS = {
  claude: {
    id: 'claude',
    label: 'Claude Code CLI',
    defaultBinary: 'claude',
    protocol: 'stream-json',
    description: 'Local Anthropic Claude Code CLI using your existing login/subscription.',
    capabilities: { fork: true, steer: false, plan: true, interactivePermissions: true, sessionResume: true },
  },
  codex: {
    id: 'codex',
    label: 'OpenAI Codex CLI',
    defaultBinary: 'codex',
    protocol: 'json-rpc',
    description: 'Local OpenAI Codex CLI using your existing ChatGPT/API login.',
    capabilities: { fork: true, steer: true, plan: true, interactivePermissions: true, sessionResume: true },
  },
  grok: {
    id: 'grok',
    label: 'Grok CLI',
    defaultBinary: 'grok',
    protocol: 'acp',
    acpArgs: ['acp'],
    fallbackArgs: ['--prompt'],
    description: 'Local xAI Grok CLI using your existing SuperGrok/xAI login.',
    capabilities: { fork: false, steer: false, plan: false, interactivePermissions: true, sessionResume: false },
  },
  opencode: {
    id: 'opencode',
    label: 'OpenCode (ACP)',
    defaultBinary: 'opencode',
    protocol: 'acp',
    acpArgs: ['acp'],
    description: 'OpenCode coding agent connected over the Agent Client Protocol (ACP).',
    capabilities: { fork: false, steer: true, plan: true, interactivePermissions: true, sessionResume: true },
  },
  kiro: {
    id: 'kiro',
    label: 'Kiro CLI (ACP)',
    defaultBinary: 'kiro-cli',
    protocol: 'acp',
    acpArgs: ['acp'],
    description: 'Kiro coding agent connected over the Agent Client Protocol (ACP).',
    capabilities: { fork: false, steer: false, plan: false, interactivePermissions: true, sessionResume: false },
  },
  pi: {
    id: 'pi',
    label: 'Pi Agent (ACP)',
    defaultBinary: 'pi',
    protocol: 'acp',
    acpArgs: ['--acp'],
    description: 'Pi agent runtime connected over the Agent Client Protocol (ACP).',
    capabilities: { fork: false, steer: true, plan: true, interactivePermissions: true, sessionResume: true },
  },
  cursor: {
    id: 'cursor',
    label: 'Cursor CLI (ACP)',
    defaultBinary: 'agent',
    protocol: 'acp',
    acpArgs: ['acp'],
    description: 'Cursor CLI agent running over ACP with your local Cursor login.',
    capabilities: { fork: false, steer: false, plan: true, interactivePermissions: true, sessionResume: false },
  },
  acp: {
    id: 'acp',
    label: 'Custom ACP Agent',
    defaultBinary: '',
    protocol: 'acp',
    acpArgs: [],
    description: 'Any local ACP v1/v2-compatible executable + literal arguments (no shell expansion).',
    capabilities: { fork: false, steer: true, plan: true, interactivePermissions: true, sessionResume: true },
  },
}

const VALID_ENGINES = Object.keys(DRIVER_SPECS)

/**
 * Validates that an engine id is supported.
 * @param {string} engine
 */
function assertEngine(engine) {
  const id = String(engine || '').toLowerCase().trim()
  if (!VALID_ENGINES.includes(id)) {
    throw new Error(`Unsupported CLI driver engine "${engine}". Expected one of: ${VALID_ENGINES.join(', ')}`)
  }
  return id
}

/**
 * Validates an ACP / custom CLI literal args list (never runs through a shell).
 * @param {unknown} rawArgs
 * @returns {string[]}
 */
function sanitizeLiteralArgs(rawArgs) {
  if (!Array.isArray(rawArgs)) return []
  return rawArgs
    .map((a) => String(a ?? '').trim())
    .filter((a) => a.length > 0 && !/[\0\r\n]/.test(a))
}

/**
 * Sanitizes per-instance environment overrides.
 * Strips null bytes and dangerous loader variables.
 * @param {unknown} envObj
 * @returns {Record<string, string>}
 */
function sanitizeEnvOverrides(envObj) {
  if (!envObj || typeof envObj !== 'object') return {}
  const blocked = new Set(['LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE'])
  const out = {}
  for (const [k, v] of Object.entries(envObj)) {
    const key = String(k || '').trim()
    if (!key || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    if (blocked.has(key.toUpperCase())) continue
    if (v === undefined || v === null) continue
    const val = String(v).replace(/\0/g, '')
    out[key] = val
  }
  return out
}

/**
 * Builds safe spawn arguments (no shell interpolation) for a given CLI/ACP engine.
 * @param {string} engine
 * @param {{ prompt?: string, model?: string, sessionId?: string, autoApprove?: boolean, literalArgs?: string[] }} opts
 */
function buildCliArgs(engine, opts = {}) {
  const id = assertEngine(engine)
  const spec = DRIVER_SPECS[id]
  const prompt = String(opts.prompt || '')
  const model = opts.model ? String(opts.model).trim() : ''

  if (id === 'claude') {
    const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose']
    if (model) args.push('--model', model)
    if (opts.sessionId) args.push('--resume', String(opts.sessionId))
    if (opts.autoApprove) args.push('--dangerously-skip-permissions')
    return args
  }

  if (id === 'codex') {
    const args = ['exec', '--json']
    if (model) args.push('--model', model)
    if (opts.autoApprove) args.push('--full-auto')
    args.push(prompt)
    return args
  }

  if (spec.protocol === 'acp') {
    const custom = sanitizeLiteralArgs(opts.literalArgs)
    return custom.length ? custom : [...(spec.acpArgs || [])]
  }

  return []
}

// ── ACP JSON-RPC framing (ACP v1 / v2 negotiation) ──────────────────────────

function buildAcpInitializeRequest(id = 1) {
  return JSON.stringify({
    jsonrpc: '2.0',
    id,
    method: 'initialize',
    params: {
      protocolVersion: 2,
      supportedProtocolVersions: [2, 1],
      clientCapabilities: {
        fs: { readTextFile: true, writeTextFile: true },
        terminal: true,
      },
      clientInfo: { name: 'Yogatik', version: '36.3.0' },
    },
  }) + '\n'
}

function buildAcpSessionNewRequest(id = 2, cwd = process.cwd(), mcpServers = []) {
  return JSON.stringify({
    jsonrpc: '2.0',
    id,
    method: 'session/new',
    params: {
      cwd: String(cwd || '.'),
      mcpServers: Array.isArray(mcpServers) ? mcpServers : [],
    },
  }) + '\n'
}

function buildAcpPromptRequest(id = 3, sessionId, promptText) {
  return JSON.stringify({
    jsonrpc: '2.0',
    id,
    method: 'session/prompt',
    params: {
      sessionId: String(sessionId || ''),
      prompt: [{ type: 'text', text: String(promptText || '') }],
    },
  }) + '\n'
}

function buildPermissionReplyLine(engine, requestId, allow, optionId = null) {
  const id = String(engine || '').toLowerCase().trim()
  const spec = DRIVER_SPECS[id]

  if (spec?.protocol === 'acp') {
    const chosenOption = optionId || (allow ? 'allow_once' : 'reject_once')
    return JSON.stringify({
      jsonrpc: '2.0',
      id: requestId,
      result: {
        outcome: allow
          ? { outcome: 'selected', optionId: chosenOption }
          : { outcome: 'cancelled' },
      },
    }) + '\n'
  }

  if (id === 'claude') {
    return JSON.stringify({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: requestId,
        response: { behavior: allow ? 'allow' : 'deny' },
      },
    }) + '\n'
  }

  return JSON.stringify({
    jsonrpc: '2.0',
    id: requestId,
    result: { approved: Boolean(allow), decision: allow ? 'approved' : 'denied' },
  }) + '\n'
}

/**
 * Normalizes a single stdout line from a CLI or ACP driver into canonical events.
 * Canonical event shapes:
 *   { type: 'text', text: string }
 *   { type: 'plan', steps: Array }
 *   { type: 'tool_use', id?: string, name: string, input?: any }
 *   { type: 'tool_result', id?: string, output: string, isError?: boolean }
 *   { type: 'permission_request', id: string|number, tool: string, description: string, options?: Array, args?: any }
 *   { type: 'rpc_result', id: any, result?: any, error?: any }
 *   { type: 'status', message: string }
 *   { type: 'error', message: string }
 *   { type: 'done', sessionId?: string }
 */
function normalizeCliLine(engine, rawLine) {
  const line = String(rawLine || '').trim()
  if (!line) return []

  let parsed = null
  try {
    parsed = JSON.parse(line)
  } catch {
    return [{ type: 'text', text: line + '\n', raw: true }]
  }

  if (!parsed || typeof parsed !== 'object') {
    return [{ type: 'text', text: line + '\n', raw: true }]
  }

  // ACP / JSON-RPC responses & server-initiated requests/notifications
  if (parsed.jsonrpc === '2.0') {
    if (parsed.id !== undefined && ('result' in parsed || 'error' in parsed) && !parsed.method) {
      if (parsed.error) {
        return [{
          type: 'rpc_result',
          id: parsed.id,
          error: parsed.error.message || JSON.stringify(parsed.error),
        }]
      }
      return [{ type: 'rpc_result', id: parsed.id, result: parsed.result }]
    }

    if (parsed.method === 'session/update' && parsed.params?.update) {
      const upd = parsed.params.update
      const kind = upd.sessionUpdate || upd.type || ''
      if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
        const text = typeof upd.content === 'string'
          ? upd.content
          : (upd.content?.text || '')
        if (text) return [{ type: kind === 'agent_thought_chunk' ? 'status' : 'text', text, message: text }]
      }
      if (kind === 'tool_call') {
        return [{
          type: 'tool_use',
          id: upd.toolCallId || upd.id,
          name: upd.title || upd.kind || 'tool',
          input: upd.rawInput || upd.locations || {},
        }]
      }
      if (kind === 'tool_call_update') {
        if (upd.status === 'completed' || upd.status === 'failed') {
          const textOut = Array.isArray(upd.content)
            ? upd.content.map(c => c?.content?.text || c?.text || '').filter(Boolean).join('\n')
            : ''
          return [{
            type: 'tool_result',
            id: upd.toolCallId,
            output: textOut || upd.title || upd.status,
            isError: upd.status === 'failed',
          }]
        }
        return upd.title ? [{ type: 'status', message: upd.title }] : []
      }
      if (kind === 'plan' && Array.isArray(upd.entries)) {
        return [{ type: 'plan', steps: upd.entries }]
      }
    }

    if (parsed.method === 'session/request_permission' && parsed.id !== undefined) {
      const p = parsed.params || {}
      const tc = p.toolCall || {}
      return [{
        type: 'permission_request',
        id: parsed.id,
        tool: tc.title || tc.kind || 'acp_action',
        description: tc.title ? `Allow ${tc.title}?` : 'Approve agent action?',
        options: Array.isArray(p.options) ? p.options : [],
        args: tc.rawInput || tc,
      }]
    }
  }

  // Claude stream-json format
  if (engine === 'claude') {
    if (parsed.type === 'control_request' && parsed.request_id) {
      const req = parsed.request || {}
      return [{
        type: 'permission_request',
        id: parsed.request_id,
        tool: req.tool_name || req.subtype || 'claude_tool',
        description: `Approve ${req.tool_name || 'action'}?`,
        args: req.input || req,
      }]
    }
    if (parsed.type === 'assistant' && parsed.message && Array.isArray(parsed.message.content)) {
      const events = []
      for (const block of parsed.message.content) {
        if (block.type === 'text' && block.text) {
          events.push({ type: 'text', text: block.text })
        } else if (block.type === 'tool_use') {
          events.push({ type: 'tool_use', id: block.id, name: block.name || 'tool', input: block.input })
        }
      }
      return events
    }
    if (parsed.type === 'content_block_delta' && parsed.delta?.text) {
      return [{ type: 'text', text: parsed.delta.text }]
    }
    if (parsed.type === 'result') {
      const out = []
      if (typeof parsed.result === 'string' && parsed.result) {
        out.push({ type: 'text', text: parsed.result })
      }
      out.push({ type: 'done', sessionId: parsed.session_id || undefined })
      return out
    }
    if (parsed.type === 'error' || parsed.is_error) {
      return [{ type: 'error', message: parsed.error?.message || parsed.message || 'Claude CLI error' }]
    }
  }

  // Codex exec --json format
  if (engine === 'codex') {
    if (parsed.type === 'item.completed' && parsed.item) {
      const item = parsed.item
      if (item.type === 'agent_message' && item.text) {
        return [{ type: 'text', text: item.text }]
      }
      if (item.type === 'command_execution' || item.type === 'mcp_tool_call') {
        return [{
          type: 'tool_use',
          id: item.id,
          name: item.name || 'shell',
          input: item.command || item.arguments,
        }]
      }
    }
    if (parsed.type === 'turn.completed') {
      return [{ type: 'done', sessionId: parsed.thread_id || undefined }]
    }
    if (parsed.type === 'error' || parsed.type === 'turn.failed') {
      return [{ type: 'error', message: parsed.message || parsed.error?.message || 'Codex CLI error' }]
    }
  }

  // Generic JSON / fallback
  if (parsed.type === 'permission_request') {
    return [{
      type: 'permission_request',
      id: parsed.id ?? String(Date.now()),
      tool: String(parsed.tool || 'command'),
      description: String(parsed.description || 'Approve action?'),
      options: Array.isArray(parsed.options) ? parsed.options : [],
      args: parsed.args || {},
    }]
  }
  if (typeof parsed.text === 'string') {
    return [{ type: 'text', text: parsed.text }]
  }
  if (typeof parsed.content === 'string') {
    return [{ type: 'text', text: parsed.content }]
  }
  if (parsed.type === 'done' || parsed.done === true) {
    return [{ type: 'done', sessionId: parsed.sessionId }]
  }
  if (parsed.error) {
    return [{ type: 'error', message: typeof parsed.error === 'string' ? parsed.error : (parsed.error.message || 'CLI error') }]
  }

  return []
}

module.exports = {
  DRIVER_SPECS,
  VALID_ENGINES,
  assertEngine,
  sanitizeLiteralArgs,
  sanitizeEnvOverrides,
  buildCliArgs,
  buildAcpInitializeRequest,
  buildAcpSessionNewRequest,
  buildAcpPromptRequest,
  buildPermissionReplyLine,
  normalizeCliLine,
}
