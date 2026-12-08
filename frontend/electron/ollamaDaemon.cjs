/**
 * ollamaDaemon.cjs — Zero-touch Ollama manager for the Electron main process.
 *
 * What it does automatically (no terminal needed by the user):
 *  1. Detects whether `ollama` is installed on the PATH.
 *  2. Probes http://localhost:11434 — if already running, done.
 *  3. If not running, spawns `ollama serve` as a managed child process.
 *  4. Lists models already pulled with `ollama list`.
 *  5. Pulls any missing model with `ollama pull <name>` and streams progress
 *     back to the renderer as { type:'progress', model, percent, status }.
 *
 * IPC channels registered:
 *  ollama:status   → { installed, running, models[] }
 *  ollama:start    → starts daemon if not running; resolves when ready
 *  ollama:list     → [ { name, size, modified } ]
 *  ollama:pull     → streams progress events, resolves on success
 *  ollama:cancel   → cancels an in-progress pull
 */

'use strict'

const { ipcMain } = require('electron')
const { spawn, exec } = require('child_process')
const fs = require('fs')
const http = require('http')
const path = require('path')
const os = require('os')
const { safeSend } = require('./safeWindow.cjs')

// ── Ollama binary resolution ───────────────────────────────────────────────
// Common install locations per platform.
// os.homedir(), NOT 'C:\Users\' + os.userInfo().username.
//
// Windows truncates a long account name when it creates the profile folder, so
// the two routinely disagree — an account called "Bhargav G K" can live in
// C:\Users\bharg_4mtuttl. Building the path from the username then points at a
// directory that does not exist, findOllamaBin returns null, and the app
// reports "Ollama is not installed" on a machine where it plainly is.
// homedir() asks the OS where the profile actually is.
const HOME = os.homedir()

const OLLAMA_PATHS = {
  win32: [
    'ollama',
    path.join(HOME, 'AppData', 'Local', 'Programs', 'Ollama', 'ollama.exe'),
    // A machine-wide install, and the winget/choco shim location.
    'C:\\Program Files\\Ollama\\ollama.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama.exe'),
    path.join(process.env.ProgramFiles || '', 'Ollama', 'ollama.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps', 'ollama.exe'),
  ].filter(p => p && !p.startsWith('\\')),
  darwin: [
    'ollama',
    '/usr/local/bin/ollama',
    '/opt/homebrew/bin/ollama',
    // The .app bundle ships the CLI inside it, and a user who installed by
    // dragging to Applications has nothing on PATH at all.
    '/Applications/Ollama.app/Contents/Resources/ollama',
    path.join(HOME, 'Applications', 'Ollama.app', 'Contents', 'Resources', 'ollama'),
  ],
  linux: ['ollama', '/usr/bin/ollama', '/usr/local/bin/ollama', path.join(HOME, '.local', 'bin', 'ollama')],
}

let _daemonProcess = null   // child_process for the managed daemon
let _pullProcesses = {}     // { [model]: child_process }
let _activeChatRequests = new Map() // { [id]: http.ClientRequest }
let _startPromise = null    // deduplicate concurrent start requests
let _ollamaBin = null       // resolved binary path (cached after first find)

// ── Utility ────────────────────────────────────────────────────────────────
function log(msg) { console.log(`[ollama] ${msg}`) }

/**
 * Tuned inference defaults from the AI capability probe (core/AiCapabilities).
 *
 * The probe lives in the compiled TypeScript output, whose location differs
 * per packaging layout (dev: ../../dist-electron/, packaged: ./core/), so
 * each candidate is tried in order. Returns null when none resolve — the
 * renderer then uses Ollama's own defaults, which is a slower token rate at
 * worst, never a broken card.
 */
async function inferenceDefaults() {
  const candidates = [
    '../../dist-electron/core/AiCapabilities',   // dev: electron/*.cjs entry
    './core/AiCapabilities',                     // packaged: dist-electron/*
    '../core/AiCapabilities',                    // fallback
  ]
  for (const candidate of candidates) {
    try {
      const { probeAiCapabilities } = require(candidate)
      const caps = await probeAiCapabilities()
      return {
        numGpuLayers: caps.inference.ollamaNumGpuLayers,
        numThread: caps.inference.ollamaNumThread,
        vramBytesEstimate: caps.gpu.vramBytesEstimate,
        gpuAvailable: caps.gpu.available,
      }
    } catch { /* try the next candidate path */ }
  }
  return null
}

/** Find the ollama binary: try each candidate path in order. */
async function findOllamaBin() {
  if (_ollamaBin) return _ollamaBin
  const candidates = OLLAMA_PATHS[process.platform] || ['ollama']
  for (const bin of candidates) {
    if (bin !== 'ollama' && fs.existsSync(bin)) {
      _ollamaBin = bin
      return bin
    }
    const found = await new Promise(resolve => {
      exec(`"${bin}" --version`, { timeout: 3000, windowsHide: true }, (err) =>
        resolve(err ? null : bin)
      )
    })
    if (found) { _ollamaBin = found; return found }
  }
  return null
}

/** Probe the Ollama HTTP endpoint. Returns true if the daemon is responding. */
function probeHttp(host = '127.0.0.1', port = 11434, timeoutMs = 3000) {
  return new Promise(resolve => {
    const req = http.request({ host, port, path: '/', method: 'GET' }, () => resolve(true))
    req.on('error', () => resolve(false))
    req.setTimeout(timeoutMs, () => { req.destroy(); resolve(false) })
    req.end()
  })
}

/**
 * List models straight from the daemon's HTTP API.
 *
 * The fallback for when the daemon is running but the BINARY could not be
 * found — the common Windows case where a GUI app's inherited PATH predates
 * the Ollama install. `ollama list` is unavailable there, but /api/tags is
 * not, and it is the same information.
 */
function listModelsHttp(host = '127.0.0.1', port = 11434, timeoutMs = 4000) {
  return new Promise(resolve => {
    const req = http.request({ host, port, path: '/api/tags', method: 'GET' }, (res) => {
      let body = ''
      res.on('data', c => { body += c })
      res.on('end', () => {
        try {
          const parsed = JSON.parse(body)
          resolve((parsed?.models || []).map(m => ({
            // `name` and `model` have both been used by different Ollama
            // versions for the same tag — never trust one alone.
            name: m.name || m.model || '',
            size: m.size ? `${(m.size / 1e9).toFixed(1)} GB` : '',
            modified: m.modified_at || '',
          })).filter(m => m.name))
        } catch { resolve([]) }
      })
    })
    req.on('error', () => resolve([]))
    req.setTimeout(timeoutMs, () => { req.destroy(); resolve([]) })
    req.end()
  })
}

/**
 * The best available model list for a daemon already confirmed RUNNING.
 *
 * The CLI is tried first when a binary was found (it matches `ollama list`'s
 * own formatting exactly), but the daemon's HTTP endpoint is the actual
 * source of truth — if a found binary produces NOTHING, that is far more
 * likely to be a CLI-parsing quirk (a locale/output-format difference, a
 * permissions issue, a Windows Store build's `list` subcommand behaving
 * differently) than a daemon that is running but genuinely has zero models.
 * Reporting "no models" in that case is indistinguishable from a real empty
 * install, and is exactly the "daemon running, app shows nothing" complaint
 * this function exists to stop — so an empty CLI result falls back to the
 * HTTP endpoint rather than being trusted as final.
 */
async function listModels(bin) {
  if (bin) {
    const viaCli = await listLocalModels(bin)
    if (viaCli.length) return { models: viaCli, viaHttp: false }
  }
  return { models: await listModelsHttp(), viaHttp: true }
}

/** Wait until the daemon HTTP endpoint is up, with a deadline. */
async function waitForDaemon(maxMs = 12000, intervalMs = 400) {
  const deadline = Date.now() + maxMs
  while (Date.now() < deadline) {
    if (await probeHttp()) return true
    await new Promise(r => setTimeout(r, intervalMs))
  }
  return false
}

/** Start the Ollama daemon process; resolves when the HTTP endpoint answers. */
async function startDaemon(bin) {
  if (_startPromise) return _startPromise
  _startPromise = (async () => {
    if (await probeHttp()) { log('daemon already running'); return { ok: true, already: true } }

    log(`spawning: ${bin} serve`)
    _daemonProcess = spawn(bin, ['serve'], {
      detached: false,
      stdio: 'ignore',
      windowsHide: true,
      // Inherit parent env so PATH is correct inside the child, permit all origins,
      // and spread models across multiple GPUs when more than one GPU is present.
      env: { ...process.env, OLLAMA_ORIGINS: '*', OLLAMA_SCHED_SPREAD: process.env.OLLAMA_SCHED_SPREAD ?? '1' },
    })

    _daemonProcess.on('error', err => log(`daemon error: ${err.message}`))
    _daemonProcess.on('exit', (code, sig) => {
      log(`daemon exited code=${code} sig=${sig}`)
      if (_daemonProcess) _daemonProcess = null
    })

    const ready = await waitForDaemon(15000)
    if (!ready) {
      log('daemon did not become ready in 15s')
      return { ok: false, error: 'Ollama daemon did not start within 15 seconds.' }
    }
    log('daemon ready')
    return { ok: true, already: false }
  })()

  try { return await _startPromise }
  finally { _startPromise = null }
}

/** Run `ollama list` and return parsed model entries. */
function listLocalModels(bin) {
  return new Promise(resolve => {
    exec(`"${bin}" list`, { timeout: 8000, windowsHide: true }, (err, stdout) => {
      if (err) { resolve([]); return }
      // Header: NAME  ID  SIZE  MODIFIED
      const lines = stdout.trim().split('\n').slice(1)  // skip header
      const models = lines
        .map(l => {
          const parts = l.trim().split(/\s{2,}/)
          return parts[0] ? { name: parts[0], size: parts[2] || '', modified: parts[3] || '' } : null
        })
        .filter(Boolean)
      resolve(models)
    })
  })
}

/** Pull a model, streaming progress events. Returns a promise that resolves on success. */
function pullModel(bin, modelName, onProgress, signal) {
  return new Promise((resolve, reject) => {
    if (_pullProcesses[modelName]) {
      reject(new Error(`A pull for "${modelName}" is already in progress.`))
      return
    }

    const child = spawn(bin, ['pull', modelName], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env },
    })
    _pullProcesses[modelName] = child

    let lastLine = ''
    const parseLine = (line) => {
      // Typical output: "pulling manifest"  /  "pulling abc123... 45%"  /  "success"
      const percentMatch = line.match(/(\d+)%/)
      const percent = percentMatch ? parseInt(percentMatch[1], 10) : null
      onProgress({ model: modelName, status: line.trim(), percent })
    }

    child.stdout.on('data', chunk => {
      const text = lastLine + chunk.toString()
      const lines = text.split('\n')
      lastLine = lines.pop()
      lines.forEach(l => { if (l.trim()) parseLine(l) })
    })
    child.stderr.on('data', chunk => {
      const text = chunk.toString()
      text.split('\n').forEach(l => { if (l.trim()) parseLine(l) })
    })

    signal?.addEventListener('abort', () => {
      child.kill('SIGTERM')
      delete _pullProcesses[modelName]
      reject(new Error('Pull cancelled'))
    }, { once: true })

    child.on('error', err => {
      delete _pullProcesses[modelName]
      reject(err)
    })

    child.on('exit', (code) => {
      if (lastLine.trim()) parseLine(lastLine)
      delete _pullProcesses[modelName]
      if (code === 0) {
        onProgress({ model: modelName, status: 'success', percent: 100 })
        resolve({ ok: true })
      } else {
        reject(new Error(`ollama pull exited with code ${code}`))
      }
    })
  })
}

/** Pull a model via HTTP when binary CLI is not accessible. */
function pullModelHttp(host = '127.0.0.1', port = 11434, modelName, onProgress, signal) {
  return new Promise((resolve, reject) => {
    const postData = JSON.stringify({ name: modelName, stream: true })
    const req = http.request({
      host,
      port,
      path: '/api/pull',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(postData),
      },
    }, (res) => {
      let buffer = ''
      res.on('data', chunk => {
        buffer += chunk.toString()
        const lines = buffer.split('\n')
        buffer = lines.pop()
        for (const line of lines) {
          if (!line.trim()) continue
          try {
            const data = JSON.parse(line)
            let percent = null
            if (data.total && data.completed) {
              percent = Math.round((data.completed / data.total) * 100)
            }
            onProgress({ model: modelName, status: data.status || '', percent })
          } catch {}
        }
      })
      res.on('end', () => {
        onProgress({ model: modelName, status: 'success', percent: 100 })
        resolve({ ok: true })
      })
    })
    req.on('error', reject)
    signal?.addEventListener('abort', () => {
      req.destroy()
      reject(new Error('Pull cancelled'))
    }, { once: true })
    req.write(postData)
    req.end()
  })
}

// ── IPC handlers ───────────────────────────────────────────────────────────
function registerOllamaIpc(getWindow) {
  /**
   * ollama:status → { installed, running, models, bin }
   * Called by the renderer on startup and whenever the Ollama card is shown.
   */
  ipcMain.handle('ollama:status', async () => {
    // Probe the PORT first, and treat a responding daemon as installed even
    // when no binary was found.
    //
    // A GUI app on Windows inherits the PATH from whenever Explorer started,
    // which is often BEFORE Ollama was installed — so `ollama --version` fails
    // in this process while the daemon is running perfectly well on 11434.
    // Reporting "not installed" there is both wrong and unfixable by the user,
    // who can see Ollama running in their tray. The HTTP endpoint is the fact
    // that matters; the binary is only needed for `list` and `pull`.
    const running = await probeHttp()
    const bin = await findOllamaBin()
    if (!bin && !running) return { installed: false, running: false, models: [], bin: null, inference: null }

    const { models, viaHttp } = running ? await listModels(bin) : { models: [], viaHttp: false }
    // Tuned inference defaults from the hardware probe (GPU layers, threads).
    // Fail-open null: the renderer then falls back to Ollama's own defaults,
    // and a missing probe module must not make the Ollama card look broken.
    const inference = await inferenceDefaults()
    return { installed: true, running, models, bin, viaHttp, inference }
  })

  /**
   * ollama:start → { ok, already, error? }
   * Starts the daemon if it isn't running. Safe to call redundantly.
   */
  ipcMain.handle('ollama:start', async () => {
    const bin = await findOllamaBin()
    if (!bin) return { ok: false, error: 'Ollama is not installed. Download it from https://ollama.com/download' }
    return startDaemon(bin)
  })

  /**
   * ollama:list → [{ name, size, modified }]
   * Returns models that are already pulled locally.
   */
  ipcMain.handle('ollama:list', async () => {
    const running = await probeHttp()
    if (!running) return []
    const bin = await findOllamaBin()
    // Same reasoning as ollama:status — a running daemon can list its models
    // over HTTP whether or not this process can find the CLI, and a found
    // CLI that yields nothing falls back to HTTP rather than being trusted.
    const { models } = await listModels(bin)
    return models
  })

  /**
   * ollama:pull { model } → { ok }
   * Pulls a model and pushes progress events back to the renderer window
   * via 'ollama:pull-progress' push event.
   */
  ipcMain.handle('ollama:pull', async (event, { model }) => {
    const bin = await findOllamaBin()
    if (!bin) {
      const running = await probeHttp()
      if (!running) throw new Error('Ollama not installed')
    }

    // Make sure daemon is running first
    const running = await probeHttp()
    if (!running) {
      const r = await startDaemon(bin)
      if (!r.ok) throw new Error(r.error || 'Could not start Ollama daemon')
    }

    const win = getWindow?.()
    const push = (payload) => {
      safeSend(win, 'ollama:pull-progress', payload)
    }

    if (bin) {
      return pullModel(bin, model, push)
    }
    return pullModelHttp('127.0.0.1', 11434, model, push)
  })

  /**
   * ollama:cancel { model } — kill an in-progress pull.
   */
  ipcMain.handle('ollama:cancel', async (_, { model }) => {
    const child = _pullProcesses[model]
    if (child) { child.kill('SIGTERM'); delete _pullProcesses[model] }
    return { ok: true }
  })

  /**
   * ollama:chat-stream { id, model, messages, temperature, maxTokens, tools, options }
   * Direct Node http streaming proxy to local Ollama daemon.
   * Completely immune to renderer CORS, origin checks, or CSP.
   */
  ipcMain.handle('ollama:chat-stream', async (event, { id, model, messages, temperature, maxTokens, tools, options }) => {
    const running = await probeHttp()
    if (!running) {
      const bin = await findOllamaBin()
      if (bin) await startDaemon(bin)
    }

    const win = getWindow?.()
    const postData = JSON.stringify({
      model,
      messages,
      stream: true,
      ...(typeof temperature === 'number' ? { temperature } : {}),
      ...(maxTokens ? { max_tokens: maxTokens } : {}),
      ...(tools && tools.length ? { tools } : {}),
      options: {
        num_ctx: Math.min(maxTokens ? maxTokens * 4 : 8192, 16384),
        ...(options?.options || options || {}),
      },
    })

    const startTime = Date.now()
    let firstTokenTime = null
    let tokenCount = 0
    let providerUsage = null

    const req = http.request({
      host: '127.0.0.1',
      port: 11434,
      path: '/v1/chat/completions',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(postData),
      },
    }, (res) => {
      if (res.statusCode && res.statusCode >= 400) {
        let errBody = ''
        res.on('data', d => { errBody += d })
        res.on('end', () => {
          safeSend(win, `ollama:chat-error:${id}`, { message: `Ollama returned ${res.statusCode}: ${errBody || res.statusMessage}` })
          _activeChatRequests.delete(id)
        })
        return
      }

      let buffer = ''
      res.on('data', (chunk) => {
        buffer += chunk.toString('utf8')
        const lines = buffer.split('\n')
        buffer = lines.pop()

        for (const rawLine of lines) {
          const line = rawLine.trim()
          if (!line || line.startsWith(':')) continue
          if (line === 'data: [DONE]') continue
          if (line.startsWith('data: ')) {
            try {
              const parsed = JSON.parse(line.slice(6))
              const usage = parsed?.usage
              if (usage && typeof usage === 'object') {
                const promptTokens = Number(usage.prompt_tokens ?? usage.input_tokens ?? usage.prompt_eval_count) || 0
                const completionTokens = Number(usage.completion_tokens ?? usage.output_tokens ?? usage.eval_count) || 0
                if (promptTokens || completionTokens) {
                  providerUsage = {
                    promptTokens,
                    completionTokens,
                    totalTokens: Number(usage.total_tokens) || promptTokens + completionTokens,
                  }
                }
              }
              const choice = parsed?.choices?.[0]
              if (!choice) continue
              const delta = choice.delta || {}
              if (delta.content || delta.reasoning_content) {
                if (!firstTokenTime) firstTokenTime = Date.now()
                tokenCount++
                safeSend(win, `ollama:chat-chunk:${id}`, {
                  content: delta.content || '',
                  reasoning: delta.reasoning_content || '',
                })
              }
              if (delta.tool_calls) {
                safeSend(win, `ollama:chat-tool:${id}`, delta.tool_calls)
              }
            } catch {}
          }
        }
      })

      res.on('end', () => {
        _activeChatRequests.delete(id)
        const durationMs = Date.now() - startTime
        const ttftMs = firstTokenTime ? firstTokenTime - startTime : durationMs
        const genSec = (Date.now() - (firstTokenTime || startTime)) / 1000
        const tokPerSec = (tokenCount > 0 && genSec > 0.05) ? Math.round((tokenCount / genSec) * 10) / 10 : 0
        safeSend(win, `ollama:chat-done:${id}`, {
          ttftMs, tokPerSec, tokenCount, durationMs,
          ...(providerUsage ? { ...providerUsage, usageSource: 'provider', usageProvider: 'ollama' } : {}),
        })
      })
    })

    req.on('error', (err) => {
      _activeChatRequests.delete(id)
      safeSend(win, `ollama:chat-error:${id}`, { message: err.message })
    })

    _activeChatRequests.set(id, req)
    req.write(postData)
    req.end()
    return { ok: true }
  })

  /**
   * ollama:chat-abort { id } — cancel an in-flight chat stream.
   */
  ipcMain.handle('ollama:chat-abort', async (_, { id }) => {
    const req = _activeChatRequests.get(id)
    if (req) {
      req.destroy()
      _activeChatRequests.delete(id)
    }
    return { ok: true }
  })

  log('IPC registered')
}

/** Kill managed daemon and all pull processes cleanly at app exit. */
function destroyOllamaDaemon() {
  _activeChatRequests.forEach(r => { try { r.destroy() } catch {} })
  _activeChatRequests.clear()
  Object.values(_pullProcesses).forEach(c => { try { c.kill('SIGTERM') } catch {} })
  _pullProcesses = {}
  if (_daemonProcess) {
    try { _daemonProcess.kill('SIGTERM') } catch {}
    _daemonProcess = null
  }
}

module.exports = {
  registerOllamaIpc, destroyOllamaDaemon,
  // Exported for ollamaDaemon.test.js only — the model-listing fallback
  // logic is worth pinning directly rather than only through the full IPC
  // round trip.
  listModelsHttp, listLocalModels, listModels,
}
