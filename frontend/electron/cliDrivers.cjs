/**
 * Electron main-process manager for Local CLI & ACP Agent Drivers
 * (claude, codex, grok, opencode, kiro, pi, cursor, custom ACP).
 * Spawns local binaries with shell: false, negotiates bidirectional ACP v1/v2
 * sessions over stdio JSON-RPC, forwards permission requests, and isolates
 * per-instance profiles/credentials.
 */

const { ipcMain, app } = require('electron')
const { safeSend } = require('./safeWindow.cjs')
const { spawn, execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')
const {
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
} = require('./cliDriversCore.cjs')

const activeRuns = new Map() // runId -> { proc, engine, botId, startedAt, protocol, acp }
const customBinaryPaths = new Map() // engine -> string
const instanceProfiles = new Map() // instanceId -> { id, engine, name, binaryPath, literalArgs, env, isolatedHome }
let storeLoaded = false

function configFilePath() {
  return path.join(app.getPath('userData'), 'cli-drivers.json')
}

function loadStore() {
  if (storeLoaded) return
  storeLoaded = true
  try {
    const file = configFilePath()
    if (!fs.existsSync(file)) return
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!raw || typeof raw !== 'object') return

    // Backward-compatible format: top-level `{ claude: '/path', ... }` OR `{ paths, instances }`
    const pathsObj = raw.paths && typeof raw.paths === 'object' ? raw.paths : raw
    for (const [k, v] of Object.entries(pathsObj || {})) {
      if (VALID_ENGINES.includes(k) && typeof v === 'string' && v.trim()) {
        customBinaryPaths.set(k, v.trim())
      }
    }
    if (Array.isArray(raw.instances)) {
      for (const inst of raw.instances) {
        if (!inst || !inst.id || !VALID_ENGINES.includes(inst.engine)) continue
        instanceProfiles.set(String(inst.id), {
          id: String(inst.id),
          engine: inst.engine,
          name: String(inst.name || `${inst.engine} profile`),
          binaryPath: inst.binaryPath ? String(inst.binaryPath).trim() : '',
          literalArgs: sanitizeLiteralArgs(inst.literalArgs),
          env: sanitizeEnvOverrides(inst.env),
          isolatedHome: Boolean(inst.isolatedHome),
        })
      }
    }
  } catch {
    // ignore corrupt config
  }
}

function saveStore() {
  try {
    const paths = {}
    for (const [k, v] of customBinaryPaths.entries()) paths[k] = v
    const payload = {
      paths,
      instances: Array.from(instanceProfiles.values()),
    }
    fs.writeFileSync(configFilePath(), JSON.stringify(payload, null, 2), 'utf8')
  } catch {
    // ignore disk errors
  }
}

function probeBinary(bin) {
  if (!bin) return null
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which'
    const out = execFileSync(cmd, [bin], { encoding: 'utf8', timeout: 2500, stdio: ['ignore', 'pipe', 'ignore'] })
    const first = String(out || '').split(/\r?\n/).map(s => s.trim()).find(Boolean)
    return first || null
  } catch {
    return null
  }
}

function detectDrivers() {
  loadStore()
  return VALID_ENGINES.map((id) => {
    const spec = DRIVER_SPECS[id]
    const configuredPath = customBinaryPaths.get(id) || null
    const bin = configuredPath || spec.defaultBinary
    const resolvedPath = bin ? probeBinary(bin) : null
    return {
      ...spec,
      configuredPath,
      resolvedPath,
      available: Boolean(resolvedPath),
    }
  })
}

function listInstances() {
  loadStore()
  return Array.from(instanceProfiles.values())
}

function emitEvent(getWindow, payload) {
  try {
    const win = typeof getWindow === 'function' ? getWindow() : null
    if (win && !win.isDestroyed()) {
      safeSend(win, 'cli-drivers:event', payload)
    }
  } catch {
    // ignore closed window
  }
}

function writeStdin(proc, text) {
  try {
    if (proc && proc.stdin && !proc.stdin.destroyed && proc.stdin.writable) {
      proc.stdin.write(String(text))
      return true
    }
  } catch {
    // ignore broken pipe
  }
  return false
}

function startCliRun(
  { runId, engine, instanceId, botId, prompt, model, cwd, sessionId, autoApprove, literalArgs },
  getWindow
) {
  loadStore()
  const inst = instanceId ? instanceProfiles.get(String(instanceId)) : null
  const id = assertEngine(inst?.engine || engine)
  const spec = DRIVER_SPECS[id]
  const rid = String(runId || `cli_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`)
  if (activeRuns.has(rid)) {
    throw new Error(`CLI run "${rid}" is already active.`)
  }

  const bin = inst?.binaryPath || customBinaryPaths.get(id) || spec.defaultBinary
  if (!bin) {
    throw new Error(`No binary configured for ${spec.label}. Set a custom executable path first.`)
  }

  const runCwd = cwd || process.cwd()
  const args = buildCliArgs(id, {
    prompt,
    model,
    sessionId,
    autoApprove,
    literalArgs: inst?.literalArgs?.length ? inst.literalArgs : literalArgs,
  })

  const env = { ...process.env, ...(inst?.env ? sanitizeEnvOverrides(inst.env) : {}) }
  if (inst?.isolatedHome) {
    // Strip ambient API keys from other profiles when strict instance isolation is enabled
    for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'XAI_API_KEY']) {
      if (!(k in (inst.env || {}))) delete env[k]
    }
    const isoDir = path.join(app.getPath('userData'), 'driver-homes', String(inst.id).replace(/[^A-Za-z0-9_-]/g, '_'))
    fs.mkdirSync(isoDir, { recursive: true })
    env.HOME = isoDir
    env.USERPROFILE = isoDir
  }

  const proc = spawn(bin, args, {
    cwd: runCwd,
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env,
  })

  const isAcp = spec.protocol === 'acp'
  const runEntry = {
    proc,
    engine: id,
    protocol: spec.protocol,
    botId: botId || null,
    startedAt: Date.now(),
    autoApprove: Boolean(autoApprove),
    acp: isAcp ? { stage: 'init', sessionId: sessionId || null, promptId: 3 } : null,
  }
  activeRuns.set(rid, runEntry)
  emitEvent(getWindow, {
    runId: rid,
    botId,
    engine: id,
    event: { type: 'status', message: `Started ${spec.label}${inst ? ` (${inst.name})` : ''}` },
  })

  if (isAcp) {
    writeStdin(proc, buildAcpInitializeRequest(1))
  }

  let stdoutBuf = ''
  proc.stdout.on('data', (chunk) => {
    stdoutBuf += chunk.toString('utf8')
    const lines = stdoutBuf.split(/\r?\n/)
    stdoutBuf = lines.pop() || ''
    for (const line of lines) {
      const events = normalizeCliLine(id, line)
      for (const event of events) {
        // Drive ACP handshake state machine transparently
        if (runEntry.acp && event.type === 'rpc_result') {
          if (event.error) {
            emitEvent(getWindow, { runId: rid, botId, engine: id, event: { type: 'error', message: event.error } })
            continue
          }
          if (event.id === 1 && runEntry.acp.stage === 'init') {
            if (runEntry.acp.sessionId) {
              runEntry.acp.stage = 'prompt'
              writeStdin(proc, buildAcpPromptRequest(3, runEntry.acp.sessionId, prompt))
            } else {
              runEntry.acp.stage = 'new_session'
              writeStdin(proc, buildAcpSessionNewRequest(2, runCwd))
            }
            continue
          }
          if (event.id === 2 && runEntry.acp.stage === 'new_session') {
            runEntry.acp.sessionId = event.result?.sessionId || `acp_${Date.now()}`
            runEntry.acp.stage = 'prompt'
            writeStdin(proc, buildAcpPromptRequest(3, runEntry.acp.sessionId, prompt))
            continue
          }
          if (event.id === 3 && runEntry.acp.stage === 'prompt') {
            activeRuns.delete(rid)
            emitEvent(getWindow, {
              runId: rid,
              botId,
              engine: id,
              event: { type: 'done', sessionId: runEntry.acp.sessionId || undefined },
            })
            try { proc.stdin.end() } catch { /* ignore */ }
            continue
          }
          continue
        }

        if (event.type === 'permission_request' && runEntry.autoApprove) {
          const allowOpt = Array.isArray(event.options)
            ? (event.options.find(o => /allow/i.test(o?.kind || o?.optionId || ''))?.optionId || null)
            : null
          writeStdin(proc, buildPermissionReplyLine(id, event.id, true, allowOpt))
          emitEvent(getWindow, {
            runId: rid,
            botId,
            engine: id,
            event: { type: 'status', message: `Auto-approved ${event.tool}` },
          })
          continue
        }

        emitEvent(getWindow, { runId: rid, botId, engine: id, event })
      }
    }
  })

  proc.stderr.on('data', (chunk) => {
    const text = chunk.toString('utf8').trim()
    if (text) {
      emitEvent(getWindow, { runId: rid, botId, engine: id, event: { type: 'status', message: text } })
    }
  })

  proc.on('error', (err) => {
    activeRuns.delete(rid)
    emitEvent(getWindow, {
      runId: rid,
      botId,
      engine: id,
      event: { type: 'error', message: `Failed to launch ${bin}: ${err.message}` },
    })
  })

  proc.on('close', (code) => {
    if (stdoutBuf.trim()) {
      for (const event of normalizeCliLine(id, stdoutBuf)) {
        if (event.type !== 'rpc_result') {
          emitEvent(getWindow, { runId: rid, botId, engine: id, event })
        }
      }
    }
    const stillActive = activeRuns.delete(rid)
    if (stillActive) {
      emitEvent(getWindow, {
        runId: rid,
        botId,
        engine: id,
        event: { type: 'done', exitCode: code, sessionId: runEntry.acp?.sessionId || undefined },
      })
    }
  })

  return { success: true, runId: rid, protocol: spec.protocol, capabilities: spec.capabilities }
}

function replyCliPermission({ runId, requestId, allow, optionId }) {
  const entry = activeRuns.get(String(runId || ''))
  if (!entry) return { success: false, error: 'Run is no longer active.' }
  const line = buildPermissionReplyLine(entry.engine, requestId, Boolean(allow), optionId)
  const ok = writeStdin(entry.proc, line)
  return ok ? { success: true } : { success: false, error: 'Driver stdin is closed.' }
}

function sendCliInput({ runId, text }) {
  const entry = activeRuns.get(String(runId || ''))
  if (!entry) return { success: false, error: 'Run is no longer active.' }
  const payload = entry.protocol === 'acp' && entry.acp?.sessionId
    ? buildAcpPromptRequest(++entry.acp.promptId, entry.acp.sessionId, String(text || ''))
    : String(text || '').replace(/\r?\n?$/, '\n')
  const ok = writeStdin(entry.proc, payload)
  return ok ? { success: true } : { success: false, error: 'Driver stdin is closed.' }
}

function stopCliRun(runId) {
  const entry = activeRuns.get(String(runId || ''))
  if (!entry) return { success: false, error: 'Run not found' }
  try {
    entry.proc.kill()
  } catch {
    // ignore
  }
  activeRuns.delete(String(runId))
  return { success: true }
}

function killAllCliDrivers() {
  for (const [rid, entry] of activeRuns.entries()) {
    try {
      entry.proc.kill()
    } catch {
      // ignore
    }
    activeRuns.delete(rid)
  }
}

function registerCliDriversIpc(getWindow) {
  ipcMain.handle('cli-drivers:detect', async () => ({
    success: true,
    drivers: detectDrivers(),
    instances: listInstances(),
  }))

  ipcMain.handle('cli-drivers:set-path', async (_e, { engine, binaryPath } = {}) => {
    loadStore()
    const id = assertEngine(engine)
    const trimmed = String(binaryPath || '').trim()
    if (trimmed) customBinaryPaths.set(id, trimmed)
    else customBinaryPaths.delete(id)
    saveStore()
    return { success: true, drivers: detectDrivers() }
  })

  ipcMain.handle('cli-drivers:run', async (_e, opts = {}) => {
    try {
      return startCliRun(opts, getWindow)
    } catch (err) {
      return { success: false, error: err.message }
    }
  })

  ipcMain.handle('cli-drivers:reply-permission', async (_e, opts = {}) => replyCliPermission(opts))
  ipcMain.handle('cli-drivers:send-input', async (_e, opts = {}) => sendCliInput(opts))

  ipcMain.handle('cli-drivers:list-instances', async () => ({
    success: true,
    instances: listInstances(),
  }))

  ipcMain.handle('cli-drivers:save-instance', async (_e, instance = {}) => {
    loadStore()
    const id = String(instance.id || `inst_${Date.now()}`).trim()
    const engine = assertEngine(instance.engine || 'acp')
    const saved = {
      id,
      engine,
      name: String(instance.name || `${engine} profile`).trim(),
      binaryPath: instance.binaryPath ? String(instance.binaryPath).trim() : '',
      literalArgs: sanitizeLiteralArgs(instance.literalArgs),
      env: sanitizeEnvOverrides(instance.env),
      isolatedHome: Boolean(instance.isolatedHome),
    }
    instanceProfiles.set(id, saved)
    saveStore()
    return { success: true, instance: saved, instances: listInstances() }
  })

  ipcMain.handle('cli-drivers:delete-instance', async (_e, instanceId) => {
    loadStore()
    instanceProfiles.delete(String(instanceId || ''))
    saveStore()
    return { success: true, instances: listInstances() }
  })

  ipcMain.handle('cli-drivers:stop', async (_e, runId) => stopCliRun(runId))

  ipcMain.handle('cli-drivers:list', async () => ({
    success: true,
    runs: Array.from(activeRuns.entries()).map(([runId, r]) => ({
      runId,
      engine: r.engine,
      protocol: r.protocol,
      botId: r.botId,
      startedAt: r.startedAt,
    })),
  }))
}

module.exports = {
  registerCliDriversIpc,
  killAllCliDrivers,
  detectDrivers,
}
