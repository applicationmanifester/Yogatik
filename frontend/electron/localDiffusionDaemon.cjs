/**
 * localDiffusionDaemon.cjs — Built-in PyTorch + Diffusers engine inside Yogatik.
 *
 * Replaces any external ComfyUI dependency by managing Yogatik's own local
 * Python runtime (.venv), HuggingFace/local checkpoint folder, GPU memory profile,
 * and local image/video/node-graph generation worker on 127.0.0.1:7865.
 */

'use strict'

const { ipcMain } = require('electron')
const { spawn, execFile } = require('child_process')
const http = require('http')
const net = require('net')
const fs = require('fs')
const path = require('path')
const { safeSend } = require('./safeWindow.cjs')
const {
  SAMPLERS,
  SCHEDULERS,
  PORT_COLORS,
  LOCAL_DIFFUSION_PRESETS,
  NODE_CATALOG,
  WORKFLOW_PRESETS,
  resolveVramProfile,
  canvasToApiWorkflow,
  apiToCanvasWorkflow,
} = require('./localDiffusionCore.cjs')

const DEFAULT_PORT = 7865
const IMAGE_TIMEOUT_MS = 5 * 60 * 1000
// First-time Hugging Face downloads and CPU-offloaded temporal video runs can
// legitimately take longer than image inference; avoid killing their socket
// while the Python worker is still producing frames.
const VIDEO_TIMEOUT_MS = 60 * 60 * 1000
const DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1000

function log(msg) {
  console.log(`[diffusion] ${msg}`)
}

let _userDataDir = null
let configPath = null
let _config = { port: DEFAULT_PORT, modelsDir: null, extraDirs: [] }
let _daemonProcess = null
let _startPromise = null
let _installPromise = null
let _installState = { installing: false, log: '', error: null }

function ensureDirs() {
  if (!_userDataDir) return {}
  const modelsDir = _config.modelsDir || path.join(_userDataDir, 'yogatik-models')
  const venvDir = path.join(_userDataDir, 'yogatik-diffusion-venv')
  const serverCopy = path.join(_userDataDir, 'yogatik-diffusion-server.py')
  try { fs.mkdirSync(modelsDir, { recursive: true }) } catch {}
  return { modelsDir, venvDir, serverCopy }
}

function loadConfig(userDataDir) {
  _userDataDir = userDataDir
  configPath = path.join(userDataDir, 'local-diffusion-config.json')
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    const configuredPort = Number(raw.port)
    _config = {
      port: Number.isInteger(configuredPort) && configuredPort >= 1024 && configuredPort <= 65535 ? configuredPort : DEFAULT_PORT,
      modelsDir: raw.modelsDir || null,
      extraDirs: Array.isArray(raw.extraDirs) ? raw.extraDirs.filter(Boolean) : [],
    }
  } catch {
    /* fresh config */
  }
  ensureDirs()
}

function saveConfig() {
  if (!configPath) return
  try { fs.writeFileSync(configPath, JSON.stringify(_config, null, 2)) } catch {}
}

function port() {
  const configuredPort = Number(_config.port)
  return Number.isInteger(configuredPort) && configuredPort >= 1024 && configuredPort <= 65535 ? configuredPort : DEFAULT_PORT
}

function canBindPort(candidate) {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.once('error', () => resolve(false))
    server.listen(candidate, '127.0.0.1', () => {
      server.close(error => resolve(!error))
    })
  })
}

function pickEphemeralPort() {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.once('error', () => resolve(null))
    server.listen(0, '127.0.0.1', () => {
      const selected = server.address()?.port || null
      server.close(error => resolve(error ? null : selected))
    })
  })
}

async function ensureAvailablePort() {
  const preferred = port()
  if (await canBindPort(preferred)) return preferred
  const selected = await pickEphemeralPort()
  if (!selected) return null
  _config.port = selected
  saveConfig()
  log(`port ${preferred} is occupied; using available loopback port ${selected}`)
  return selected
}

function venvPythonPath() {
  const { venvDir } = ensureDirs()
  if (!venvDir) return null
  return process.platform === 'win32'
    ? path.join(venvDir, 'Scripts', 'python.exe')
    : path.join(venvDir, 'bin', 'python')
}

function hasVenvInstalled() {
  const py = venvPythonPath()
  return !!(py && fs.existsSync(py))
}

function execPromise(cmd, args, timeoutMs = 10000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: timeoutMs }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || ''), err })
    })
  })
}

async function detectNvidiaGpu() {
  const res = await execPromise('nvidia-smi', ['--query-gpu=index,name,memory.total,memory.free', '--format=csv,noheader,nounits'], 5000)
  if (!res.ok || !res.stdout.trim()) return null
  const lines = res.stdout.trim().split(/\r?\n/).filter(Boolean)
  const gpus = lines.map((line, i) => {
    const parts = line.split(',').map(s => s.trim())
    const totalMb = Number(parts[2]) || 0
    const freeMb = Number(parts[3]) || 0
    return {
      index: Number.isFinite(Number(parts[0])) ? Number(parts[0]) : i,
      name: parts[1] || 'NVIDIA GPU',
      vramTotal: totalMb * 1024 * 1024,
      vramFree: freeMb * 1024 * 1024,
    }
  })
  if (!gpus.length) return null
  const uniqueNames = [...new Set(gpus.map(g => g.name))]
  const name = gpus.length === 1
    ? gpus[0].name
    : (uniqueNames.length === 1 ? `${gpus.length}x ${uniqueNames[0]}` : gpus.map(g => g.name).join(' + '))
  return {
    name,
    gpuCount: gpus.length,
    gpus,
    vramTotal: gpus.reduce((sum, g) => sum + g.vramTotal, 0),
    vramFree: gpus.reduce((sum, g) => sum + g.vramFree, 0),
  }
}

async function detectSystemPython() {
  // Prefer Python 3.12 / 3.11 / 3.10 on Windows before generic `py -3`,
  // because `py -3` can resolve to Python 3.14+ where PyTorch CUDA wheels are
  // often unavailable.
  const candidates = process.platform === 'win32'
    ? [
        ['py', ['-3.12']],
        ['py', ['-3.11']],
        ['py', ['-3.10']],
        ['py', ['-3']],
        ['python3.12', []],
        ['python3.11', []],
        ['python', []],
        ['python3', []],
      ]
    : [['python3.12', []], ['python3.11', []], ['python3', []], ['python', []]]
  for (const [cmd, prefix] of candidates) {
    const res = await execPromise(cmd, [...prefix, '--version'], 4000)
    const ver = (res.stdout + res.stderr).trim()
    if (res.ok && /Python\s+3\.(1[0-4]|[89])\b/i.test(ver)) {
      return { cmd, prefix, version: ver }
    }
  }
  return null
}

async function checkPackages(pythonExe, prefixArgs = []) {
  const res = await execPromise(
    pythonExe,
    [
      ...prefixArgs,
      '-c',
      'import json; pkgs={};\nfor m in ("torch","diffusers","transformers","accelerate","safetensors","huggingface_hub","PIL","imageio"):\n try: mod=__import__(m); pkgs[m]=getattr(mod,"__version__","ok")\n except Exception: pkgs[m]=None\nimport torch\nprint(json.dumps({"pkgs":pkgs,"cuda":bool(torch.cuda.is_available()) if pkgs.get("torch") else False}))',
    ],
    12000
  )
  if (!res.ok) return null
  try {
    return JSON.parse(res.stdout.trim().split(/\r?\n/).pop())
  } catch {
    return null
  }
}

function httpJson(method, urlPath, body, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const payload = body ? Buffer.from(JSON.stringify(body)) : null
    const req = http.request({
      host: '127.0.0.1',
      port: port(),
      path: urlPath,
      method,
      headers: payload
        ? { 'Content-Type': 'application/json', 'Content-Length': payload.length }
        : undefined,
    }, (res) => {
      let buf = ''
      res.on('data', c => { buf += c })
      res.on('end', () => {
        if (res.statusCode >= 400) {
          reject(new Error(`Yogatik Diffusion ${method} ${urlPath} → ${res.statusCode}: ${buf.slice(0, 400)}`))
          return
        }
        try { resolve(buf ? JSON.parse(buf) : null) } catch (e) { reject(e) }
      })
    })
    req.on('error', reject)
    req.setTimeout(timeoutMs, () => { req.destroy(new Error('Local diffusion request timed out')) })
    if (payload) req.write(payload)
    req.end()
  })
}

async function probeServer({ readyOnly = false } = {}) {
  try {
    // Startup must not wait for torch/diffusers imports. The worker exposes a
    // lightweight /ready route that only confirms the HTTP server is accepting
    // loopback requests; /health can be slower while it probes GPU/runtime data.
    const health = await httpJson('GET', readyOnly ? '/ready' : '/health', null, readyOnly ? 2000 : 8000)
    const isYogatikWorker = health?.service === 'yogatik-local-diffusion'
      || (health?.ok && typeof health?.python === 'string' && typeof health?.ready === 'boolean' && typeof health?.device === 'string')
    if (readyOnly && health?.listening !== true) return null
    return isYogatikWorker ? health : null
  } catch {
    return null
  }
}

async function ensureServerScriptFile() {
  const { serverCopy } = ensureDirs()
  const bundled = path.join(__dirname, 'localDiffusionServer.py')
  if (fs.existsSync(bundled)) {
    const src = fs.readFileSync(bundled, 'utf8')
    let shouldWrite = true
    try {
      if (fs.existsSync(serverCopy) && fs.readFileSync(serverCopy, 'utf8') === src) {
        shouldWrite = false
      }
    } catch {}
    if (shouldWrite) fs.writeFileSync(serverCopy, src, 'utf8')
    return serverCopy
  }
  return fs.existsSync(serverCopy) ? serverCopy : null
}

async function waitForServer(maxMs = 30000, child = null) {
  const deadline = Date.now() + maxMs
  while (Date.now() < deadline) {
    if (child && (child.exitCode !== null || child.signalCode !== null || child._yogatikSpawnError)) return null
    const h = await probeServer({ readyOnly: true })
    if (h?.ok) return h
    await new Promise(r => setTimeout(r, 450))
  }
  return null
}

async function spawnServer() {
  const already = await probeServer({ readyOnly: true }) || await probeServer()
  if (already?.ok) return { ok: true, already: true, health: already }
  if (_startPromise) return _startPromise

  _startPromise = (async () => {
    let pyCmd = null
    let pyPrefix = []
    if (hasVenvInstalled()) {
      pyCmd = venvPythonPath()
    } else {
      const sysPy = await detectSystemPython()
      if (sysPy) {
        const pkg = await checkPackages(sysPy.cmd, sysPy.prefix)
        if (pkg?.pkgs?.torch && pkg?.pkgs?.diffusers && pkg?.pkgs?.transformers && pkg?.pkgs?.PIL) {
          pyCmd = sysPy.cmd
          pyPrefix = sysPy.prefix
        }
      }
    }

    if (!pyCmd) {
      return { ok: false, error: 'Built-in PyTorch/Diffusers runtime is not installed yet. Click Install Runtime in Providers & Keys.' }
    }

    const scriptPath = await ensureServerScriptFile()
    if (!scriptPath) {
      return { ok: false, error: 'Missing localDiffusionServer.py script.' }
    }

    const selectedPort = await ensureAvailablePort()
    if (!selectedPort) return { ok: false, error: 'Could not reserve a loopback port for the local diffusion worker.' }

    const { modelsDir } = ensureDirs()
    const env = {
      ...process.env,
      PYTHONUNBUFFERED: '1',
      YOGATIK_DIFFUSION_PORT: String(selectedPort),
      YOGATIK_MODELS_DIR: modelsDir,
      YOGATIK_EXTRA_MODELS_DIRS: (_config.extraDirs || []).join(path.delimiter),
    }

    log(`starting built-in diffusion worker: ${pyCmd} ${[...pyPrefix, scriptPath].join(' ')}`)
    const child = spawn(pyCmd, [...pyPrefix, scriptPath], {
      detached: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    })
    _daemonProcess = child
    let startupOutput = ''
    let spawnError = ''
    const captureStartup = (stream, data) => {
      const chunk = String(data || '')
      startupOutput = `${startupOutput}${chunk}`.slice(-2400)
      log(`${stream}: ${chunk.trim()}`)
    }
    child.stdout?.on('data', d => captureStartup('stdout', d))
    child.stderr?.on('data', d => captureStartup('stderr', d))
    child.on('error', error => {
      spawnError = error?.message || String(error)
      child._yogatikSpawnError = true
      log(`spawn error: ${spawnError}`)
    })
    child.on('exit', (code, sig) => {
      log(`worker exited code=${code} sig=${sig}`)
      if (_daemonProcess === child) _daemonProcess = null
    })

    const ready = await waitForServer(30000, child)
    if (!ready) {
      try { child.kill() } catch {}
      if (_daemonProcess === child) _daemonProcess = null
      const detail = spawnError || startupOutput.trim().split(/\r?\n/).filter(Boolean).slice(-4).join(' · ')
      return {
        ok: false,
        error: detail
          ? `Yogatik Diffusion could not start on 127.0.0.1:${selectedPort}: ${detail}`
          : `Yogatik Diffusion did not answer its health check on 127.0.0.1:${selectedPort} within 30 seconds. Check the local Python runtime and worker log.`,
      }
    }
    return { ok: true, already: false, health: ready }
  })()

  try { return await _startPromise } finally { _startPromise = null }
}

async function installRuntime(getWindow) {
  if (_installPromise) return _installPromise
  const win = getWindow?.()
  const emit = (patch) => {
    _installState = { ..._installState, ...patch }
    safeSend(win, 'diffusion:progress', { type: 'install', ..._installState })
  }

  _installPromise = (async () => {
    emit({ installing: true, error: null, log: 'Checking Python installation…\n' })
    const sysPy = await detectSystemPython()
    if (!sysPy) {
      const err = 'Python 3.10–3.13 was not found on PATH. Install Python from python.org first, then retry.'
      emit({ installing: false, error: err })
      return { ok: false, error: err }
    }

    const { venvDir } = ensureDirs()
    const appendLog = (chunk) => {
      const text = (_installState.log + chunk).slice(-8000)
      emit({ log: text })
    }

    const runStep = (cmd, args, label) => new Promise((resolve) => {
      appendLog(`\n▶ ${label}\n$ ${cmd} ${args.join(' ')}\n`)
      const p = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      p.stdout?.on('data', d => appendLog(d.toString()))
      p.stderr?.on('data', d => appendLog(d.toString()))
      p.on('error', err => resolve({ ok: false, error: err.message }))
      p.on('close', code => resolve({ ok: code === 0, error: code === 0 ? null : `Command exited with code ${code}` }))
    })

    if (!hasVenvInstalled()) {
      const mk = await runStep(sysPy.cmd, [...sysPy.prefix, '-m', 'venv', venvDir], 'Creating isolated Yogatik Diffusion .venv')
      if (!mk.ok) {
        emit({ installing: false, error: mk.error })
        return { ok: false, error: mk.error }
      }
    }

    const py = venvPythonPath()
    const gpu = await detectNvidiaGpu()
    await runStep(py, ['-m', 'pip', 'install', '--upgrade', 'pip'], 'Upgrading pip')

    let torchStep
    if (gpu) {
      appendLog(`\nDetected GPU: ${gpu.name} — installing CUDA PyTorch…\n`)
      torchStep = await runStep(
        py,
        ['-m', 'pip', 'install', '--upgrade', 'torch', 'torchvision', '--index-url', 'https://download.pytorch.org/whl/cu124'],
        'Installing PyTorch (CUDA 12.4)'
      )
      if (!torchStep.ok) {
        appendLog('\nCUDA wheel index failed, retrying default PyPI PyTorch…\n')
        torchStep = await runStep(py, ['-m', 'pip', 'install', '--upgrade', 'torch', 'torchvision'], 'Installing PyTorch')
      }
    } else {
      torchStep = await runStep(py, ['-m', 'pip', 'install', '--upgrade', 'torch', 'torchvision'], 'Installing PyTorch')
    }
    if (!torchStep.ok) {
      emit({ installing: false, error: torchStep.error })
      return { ok: false, error: torchStep.error }
    }

    const libsStep = await runStep(
      py,
      ['-m', 'pip', 'install', '--upgrade', 'diffusers', 'transformers', 'accelerate', 'safetensors', 'huggingface_hub', 'pillow', 'imageio', 'imageio-ffmpeg'],
      'Installing Diffusers, Transformers, Safetensors & Video dependencies'
    )
    if (!libsStep.ok) {
      emit({ installing: false, error: libsStep.error })
      return { ok: false, error: libsStep.error }
    }

    appendLog('\n✓ Runtime ready! Starting built-in diffusion engine…\n')
    emit({ installing: false, error: null })
    const started = await spawnServer()
    return { ok: true, started, status: await buildStatus() }
  })()

  try { return await _installPromise } finally { _installPromise = null }
}

async function buildStatus() {
  const { modelsDir } = ensureDirs()
  const readiness = await probeServer({ readyOnly: true })
  // Keep the daemon marked as running even if the optional hardware probe is
  // slow on first torch import. This avoids reporting a listening worker as
  // "not installed" while still filling in GPU details when /health responds.
  const health = await probeServer()
  const running = !!readiness?.ok || !!health?.ok

  let models = { checkpoints: [], diffusers: [], loras: [], video_models: [] }
  if (running) {
    try { models = await httpJson('GET', '/models', null, 4000) } catch {}
  }

  let runtimeReady = typeof health?.ready === 'boolean' ? health.ready : running
  let venvReady = hasVenvInstalled()
  let sysPython = null
  let gpu = health?.gpu
    ? {
        name: health.gpu,
        gpuCount: health.gpu_count || (Array.isArray(health.gpus) ? health.gpus.length : 1),
        gpus: health.gpus || [],
        vramTotal: health.vram_total,
        vramFree: health.vram_free,
      }
    : null

  if (!gpu) gpu = await detectNvidiaGpu()

  if (!running) {
    sysPython = await detectSystemPython()
    if (venvReady) {
      const pkg = await checkPackages(venvPythonPath())
      runtimeReady = !!(pkg?.pkgs?.torch && pkg?.pkgs?.diffusers && pkg?.pkgs?.transformers && pkg?.pkgs?.PIL)
    } else if (sysPython) {
      const pkg = await checkPackages(sysPython.cmd, sysPython.prefix)
      runtimeReady = !!(pkg?.pkgs?.torch && pkg?.pkgs?.diffusers && pkg?.pkgs?.transformers && pkg?.pkgs?.PIL)
    }
  }

  const vramTotal = gpu?.vramTotal || health?.vram_total || 0
  return {
    builtIn: true,
    running,
    runtimeReady,
    venvReady,
    pythonVersion: health?.python || sysPython?.version || null,
    port: port(),
    modelsDir,
    extraDirs: _config.extraDirs || [],
    gpu: gpu?.name || null,
    gpuCount: gpu?.gpuCount || health?.gpu_count || (gpu ? 1 : 0),
    gpus: gpu?.gpus || health?.gpus || [],
    cuda: !!(health?.cuda || gpu),
    vramTotal,
    vramFree: gpu?.vramFree || health?.vram_free || 0,
    vramProfile: resolveVramProfile(vramTotal, 'image'),
    checkpoints: (models.checkpoints || []).map(m => m.name),
    diffusersModels: (models.diffusers || []).map(m => m.name),
    loras: (models.loras || []).map(m => m.name),
    videoModels: (models.video_models || []).map(m => m.name),
    videoModelDetails: (models.video_models || []).map(m => ({ name: m.name, source: m.source || null })),
    presets: LOCAL_DIFFUSION_PRESETS,
    samplers: SAMPLERS,
    schedulers: SCHEDULERS,
    installing: _installState.installing,
    installError: _installState.error,
  }
}

async function withProgressPolling(getWindow, fn) {
  const win = getWindow?.()
  let active = true
  const timer = setInterval(async () => {
    if (!active) return
    try {
      const p = await httpJson('GET', '/progress', null, 1500)
      if (active && p) safeSend(win, 'diffusion:progress', p)
    } catch {}
  }, 600)
  try {
    return await fn()
  } finally {
    active = false
    clearInterval(timer)
  }
}

function registerLocalDiffusionIpc(getWindow) {
  ipcMain.handle('diffusion:status', async () => buildStatus())

  ipcMain.handle('diffusion:install-runtime', async () => installRuntime(getWindow))

  ipcMain.handle('diffusion:start', async () => spawnServer())

  ipcMain.handle('diffusion:stop', async () => {
    destroyLocalDiffusionDaemon()
    return { ok: true }
  })

  ipcMain.handle('diffusion:cancel', async () => {
    try { await httpJson('POST', '/interrupt', {}, 3000) } catch {}
    return { ok: true }
  })

  ipcMain.handle('diffusion:add-models-dir', async (_e, { dir } = {}) => {
    if (!dir || typeof dir !== 'string' || !fs.existsSync(dir)) {
      return { ok: false, error: 'Selected folder does not exist.' }
    }
    if (!(_config.extraDirs || []).includes(dir)) {
      _config.extraDirs = [...(_config.extraDirs || []), dir]
      saveConfig()
      if (await probeServer()) {
        destroyLocalDiffusionDaemon()
        await spawnServer()
      }
    }
    return { ok: true, status: await buildStatus() }
  })

  ipcMain.handle('diffusion:remove-models-dir', async (_e, { dir } = {}) => {
    _config.extraDirs = (_config.extraDirs || []).filter(d => d !== dir)
    saveConfig()
    if (await probeServer()) {
      destroyLocalDiffusionDaemon()
      await spawnServer()
    }
    return { ok: true, status: await buildStatus() }
  })

  ipcMain.handle('diffusion:download-model', async (_e, { repo } = {}) => {
    const start = await spawnServer()
    if (!start.ok) return { success: false, error: start.error }
    return withProgressPolling(getWindow, () =>
      httpJson('POST', '/download-model', { repo }, DOWNLOAD_TIMEOUT_MS)
    )
  })

  ipcMain.handle('diffusion:generate-image', async (_e, args = {}) => {
    const start = await spawnServer()
    if (!start.ok) return { success: false, error: start.error }
    return withProgressPolling(getWindow, () =>
      httpJson('POST', '/generate/image', args, IMAGE_TIMEOUT_MS)
    )
  })

  ipcMain.handle('diffusion:generate-video', async (_e, args = {}) => {
    const start = await spawnServer()
    if (!start.ok) return { success: false, error: start.error }
    return withProgressPolling(getWindow, () =>
      httpJson('POST', '/generate/video', args, VIDEO_TIMEOUT_MS)
    )
  })

  ipcMain.handle('diffusion:execute-workflow', async (_e, args = {}) => {
    const start = await spawnServer()
    if (!start.ok) return { success: false, error: start.error }
    const apiWorkflow = args.canvas ? canvasToApiWorkflow(args.canvas) : args.workflow
    return withProgressPolling(getWindow, () =>
      httpJson('POST', '/workflow/execute', { workflow: apiWorkflow }, VIDEO_TIMEOUT_MS)
    )
  })

  ipcMain.handle('diffusion:catalog', async () => ({
    samplers: SAMPLERS,
    schedulers: SCHEDULERS,
    portColors: PORT_COLORS,
    presets: LOCAL_DIFFUSION_PRESETS,
    nodeCatalog: NODE_CATALOG,
    workflowPresets: WORKFLOW_PRESETS,
  }))

  ipcMain.handle('diffusion:compile-canvas', async (_e, { canvas } = {}) => ({
    ok: true,
    workflow: canvasToApiWorkflow(canvas),
  }))

  ipcMain.handle('diffusion:import-api', async (_e, { workflow } = {}) => {
    try {
      return { ok: true, canvas: apiToCanvasWorkflow(workflow) }
    } catch (e) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  log('IPC registered')
}

function destroyLocalDiffusionDaemon() {
  if (_daemonProcess) {
    try { _daemonProcess.kill('SIGTERM') } catch {}
    _daemonProcess = null
  }
}

module.exports = {
  loadConfig,
  registerLocalDiffusionIpc,
  destroyLocalDiffusionDaemon,
  buildStatus,
  spawnServer,
}
