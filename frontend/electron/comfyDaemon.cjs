/**
 * comfyDaemon.cjs — local image/video generation via a user-installed ComfyUI.
 *
 * Same shape as ollamaDaemon.cjs, deliberately: probe the HTTP endpoint first
 * (covers ComfyUI Desktop, or a copy the user already has running), spawn a
 * managed process only if a folder has been pointed at and nothing answers,
 * and never pretend a capability that isn't there.
 *
 * WHY THIS IS A "POINT ME AT YOUR INSTALL" MODEL, NOT A BUNDLED ONE — unlike
 * Ollama (one official installer per OS), ComfyUI ships as a portable zip, a
 * git clone + venv, or its own Desktop app, with no single binary this process
 * could locate by convention. Bundling diffusers/torch/CUDA into the Electron
 * installer was rejected for the same reason google/sam was: multi-GB,
 * platform- and driver-specific, architecturally opposite to this app's
 * zero-backend design. So the user installs ComfyUI once, themselves, same as
 * Ollama — the daemon's job is detecting it, starting it, and talking to it,
 * never installing it.
 *
 * IPC surface:
 *   comfy:status         → { installed, running, root, port, checkpoints, svdCheckpoints, samplers, schedulers, videoModels, runtime, diagnostics }
 *   comfy:set-root        { root } → validate + persist + return status
 *   comfy:start           → spawn the managed process if a root is known and nothing is running
 *   comfy:generate-image   { prompt, negative, width, height, steps, cfg, seed, checkpoint, sampler, scheduler }
 *                          → { success, bytes (base64 PNG), mime, filename, seed, width, height }
 *   comfy:generate-video   { imageBytes (base64), imageMime, checkpoint, width, height, videoFrames, fps,
 *                            motionBucketId, seed, steps, cfg }
 *                          → { success, bytes (base64 animated WEBP), mime, filename, seed, frames, fps }
 *   comfy:generate-video-from-text { prompt, Hunyuan model files, width, height, videoFrames, fps, seed }
 *                          → { success, bytes (base64 MP4), mime, filename, seed, frames, fps }
 *   comfy:cancel          → best-effort POST /interrupt
 */

'use strict'

const { ipcMain, app } = require('electron')
const { spawn, execFileSync } = require('child_process')
const http = require('http')
const fs = require('fs')
const path = require('path')
const { safeSend } = require('./safeWindow.cjs')
const {
  buildTxt2ImgGraph,
  buildImg2VidGraph,
  buildTextToVideoGraph,
  buildMp4MuxGraph,
  buildAnimeTxt2ImgGraph,
  buildAudioGraph,
  buildAnimationGraph,
  ANIME_PRESETS,
  parseObjectInfo,
} = require('./comfyWorkflows.cjs')
const ttsDaemon = require('./ttsDaemon.cjs')
const musicDaemon = require('./musicDaemon.cjs')
const MP4Muxer = require('mp4-muxer')

const DEFAULT_PORT = 8188
const IMAGE_TIMEOUT_MS = 3 * 60 * 1000
const VIDEO_TIMEOUT_MS = 10 * 60 * 1000
const AUDIO_TIMEOUT_MS = 10 * 60 * 1000
const ANIMATION_TIMEOUT_MS = 15 * 60 * 1000
const POLL_INTERVAL_MS = 900

function log(msg) { console.log(`[comfy] ${msg}`) }

/* ── config persistence ─────────────────────────────────────────────────── */

let configPath = null
let _config = { root: null, port: DEFAULT_PORT }
let _daemonProcess = null
let _startPromise = null

function loadConfig(userDataDir) {
  configPath = path.join(userDataDir, 'comfy-config.json')
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    _config = { root: raw.root || null, port: Number(raw.port) || DEFAULT_PORT }
  } catch { /* no config yet */ }
}

function saveConfig() {
  if (!configPath) return
  try { fs.writeFileSync(configPath, JSON.stringify(_config, null, 2)) } catch { /* best effort */ }
}

/* ── HTTP helpers against the ComfyUI server ────────────────────────────── */

function port() { return _config.port || DEFAULT_PORT }

function httpJson(method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? Buffer.from(JSON.stringify(body)) : null
    const req = http.request({
      host: '127.0.0.1', port: port(), path: urlPath, method,
      headers: payload
        ? { 'Content-Type': 'application/json', 'Content-Length': payload.length }
        : undefined,
    }, (res) => {
      let buf = ''
      res.on('data', c => { buf += c })
      res.on('end', () => {
        if (res.statusCode >= 400) { reject(new Error(`ComfyUI ${method} ${urlPath} → ${res.statusCode}: ${buf.slice(0, 500)}`)); return }
        try { resolve(buf ? JSON.parse(buf) : null) } catch (e) { reject(e) }
      })
    })
    req.on('error', reject)
    req.setTimeout(15000, () => { req.destroy(new Error('ComfyUI request timed out')) })
    if (payload) req.write(payload)
    req.end()
  })
}

/** Raw bytes — used for /view (image/webp output) and multipart upload. */
function httpBytes(method, urlPath, headers, bodyBuffer) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: port(), path: urlPath, method, headers }, (res) => {
      if (res.statusCode >= 400) {
        let buf = ''
        res.on('data', c => { buf += c })
        res.on('end', () => reject(new Error(`ComfyUI ${method} ${urlPath} → ${res.statusCode}: ${buf.slice(0, 300)}`)))
        return
      }
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => resolve({ buffer: Buffer.concat(chunks), contentType: res.headers['content-type'] || '' }))
    })
    req.on('error', reject)
    req.setTimeout(60000, () => { req.destroy(new Error('ComfyUI request timed out')) })
    if (bodyBuffer) req.write(bodyBuffer)
    req.end()
  })
}

function probeHttp(timeoutMs = 2500) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: port(), path: '/system_stats', method: 'GET' }, (res) => {
      res.resume()
      resolve(res.statusCode >= 200 && res.statusCode < 300)
    })
    req.on('error', () => resolve(false))
    req.setTimeout(timeoutMs, () => { req.destroy(); resolve(false) })
    req.end()
  })
}

async function waitForServer(maxMs = 45000, intervalMs = 700) {
  const deadline = Date.now() + maxMs
  while (Date.now() < deadline) {
    if (await probeHttp(2000)) return true
    await new Promise(r => setTimeout(r, intervalMs))
  }
  return false
}

/* ── locating an install to spawn ───────────────────────────────────────── */

/**
 * Resolve how to launch a configured ComfyUI folder. A Windows portable build
 * ships its own interpreter and must use it (the system Python, if any, has
 * none of ComfyUI's dependencies installed). ComfyUI Desktop uses
 * <root>/standalone-env/python.exe; a git clone may use <root>/.venv or
 * <root>/venv. Anything else falls back to `python` or `python3` from PATH,
 * which only works if it has ComfyUI's dependencies.
 */
function resolveEntry(root) {
  if (!root) return null
  const portableWin = {
    python: path.join(root, 'python_embeded', 'python.exe'),
    script: path.join(root, 'ComfyUI', 'main.py'),
    cwd: path.join(root, 'ComfyUI'),
  }
  if (fs.existsSync(portableWin.python) && fs.existsSync(portableWin.script)) return portableWin

  const directMain = path.join(root, 'main.py')
  if (fs.existsSync(directMain)) {
    const venvCandidates = process.platform === 'win32'
      ? ['standalone-env', '.venv', 'venv', 'env'].map(name => path.join(root, name, 'Scripts', 'python.exe'))
        .concat([path.join(root, 'standalone-env', 'python.exe')])
      : ['.venv', 'venv', 'env'].map(name => path.join(root, name, 'bin', 'python'))
    const python = venvCandidates.find(candidate => fs.existsSync(candidate)) || (process.platform === 'win32' ? 'python' : 'python3')
    return { python, script: directMain, cwd: root }
  }
  return null
}

async function isRootValid(root) {
  return !!resolveEntry(root)
}

/** Find the standard Windows ComfyUI Desktop install if the user hasn't set a root. */
function discoverComfyDesktopRoot() {
  if (process.platform !== 'win32') return null
  const localAppData = process.env.LOCALAPPDATA || path.join(require('os').homedir(), 'AppData', 'Local')
  const installsDir = path.join(localAppData, 'Comfy-Desktop', 'ComfyUI-Installs')
  const candidates = [installsDir]
  try {
    for (const entry of fs.readdirSync(installsDir, { withFileTypes: true })) {
      if (entry.isDirectory()) candidates.push(path.join(installsDir, entry.name))
    }
  } catch { /* ComfyUI Desktop is not installed in its standard location. */ }
  return candidates.find(candidate => resolveEntry(candidate)) || null
}

async function spawnServer(entry) {
  if (_startPromise) return _startPromise
  _startPromise = (async () => {
    if (await probeHttp()) { log('server already running'); return { ok: true, already: true } }

    log(`spawning: ${entry.python} ${entry.script} --listen 127.0.0.1 --port ${port()}`)
    const child = spawn(entry.python, [entry.script, '--listen', '127.0.0.1', '--port', String(port())], {
      cwd: entry.cwd,
      detached: false,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env },
    })
    _daemonProcess = child
    child.on('error', err => log(`spawn error: ${err.message}`))
    child.on('exit', (code, sig) => {
      log(`server exited code=${code} sig=${sig}`)
      if (_daemonProcess === child) _daemonProcess = null
    })

    const ready = await waitForServer()
    if (!ready) {
      try { child.kill() } catch { /* process may already have exited */ }
      if (_daemonProcess === child) _daemonProcess = null
      return { ok: false, error: 'ComfyUI did not come up within 45 seconds. The launch process was stopped. Check the folder, Python environment and startup log.' }
    }
    log('server ready')
    return { ok: true, already: false }
  })()

  try { return await _startPromise }
  finally { _startPromise = null }
}

/* ── generation ──────────────────────────────────────────────────────────── */

async function submitAndWait(graph, outputNodeId, timeoutMs) {
  const submitted = await httpJson('POST', '/prompt', { prompt: graph, client_id: 'yogatik' })
  const promptId = submitted?.prompt_id
  if (!promptId) throw new Error('ComfyUI accepted no prompt_id — the graph was likely rejected. Check the checkpoint name.')

  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, POLL_INTERVAL_MS))
    let history
    try { history = await httpJson('GET', `/history/${promptId}`) } catch { continue }
    const entry = history?.[promptId]
    if (!entry) continue
    if (entry.status?.status_str === 'error') {
      throw new Error('ComfyUI reported an error while generating. Open the ComfyUI window/log for details.')
    }
    const outputs = entry.outputs?.[outputNodeId]
    // Core and custom save nodes expose different keys for stills, motion,
    // and generated audio. Accept each common ComfyUI output category.
    const files = [outputs?.images, outputs?.gifs, outputs?.videos, outputs?.audio]
      .find(items => Array.isArray(items) && items.length)
    if (files?.length) return files[0]
    if (entry.status?.status_str === 'success') {
      throw new Error(`ComfyUI completed the run but output node ${outputNodeId} did not save a file. Add a Save node to the workflow and retry.`)
    }
  }
  throw new Error(`Timed out waiting for ComfyUI after ${Math.round(timeoutMs / 1000)}s.`)
}

async function fetchOutputBytes(file) {
  const qs = new URLSearchParams({
    filename: file.filename, subfolder: file.subfolder || '', type: file.type || 'output',
  })
  const { buffer, contentType } = await httpBytes('GET', `/view?${qs}`)
  return { buffer, contentType, filename: file.filename }
}

async function uploadImage(buffer, mime, filename) {
  const boundary = `----yogatik${Date.now()}`
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`
  )
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`)
  const body = Buffer.concat([head, buffer, tail])
  const res = await httpBytes('POST', '/upload/image', {
    'Content-Type': `multipart/form-data; boundary=${boundary}`,
    'Content-Length': body.length,
  }, body)
  let parsed
  try { parsed = JSON.parse(res.buffer.toString('utf8')) } catch { throw new Error('Unexpected response from ComfyUI image upload') }
  if (!parsed?.name) throw new Error('ComfyUI did not return an uploaded filename')
  return parsed.name
}

/* ── status ──────────────────────────────────────────────────────────────── */

async function buildStatus() {
  const running = await probeHttp()
  let checkpoints = [], svdCheckpoints = [], samplers = [], schedulers = [], videoModels = null
  let runtime = null, capabilitiesError = null, runtimeError = null
  if (running) {
    try {
      const info = await httpJson('GET', '/object_info')
      const parsed = parseObjectInfo(info)
      checkpoints = parsed.checkpoints
      svdCheckpoints = parsed.svdCheckpoints
      samplers = parsed.samplers
      schedulers = parsed.schedulers
      videoModels = parsed.videoModels
    } catch (error) {
      capabilitiesError = error?.message || 'ComfyUI model/node inventory could not be read.'
    }
    try {
      const stats = await httpJson('GET', '/system_stats')
      const devices = Array.isArray(stats?.devices) ? stats.devices : []
      const gpuDevices = devices.filter(d => String(d?.type || '').toLowerCase() !== 'cpu')
      const activeDevices = gpuDevices.length ? gpuDevices : devices
      const device = activeDevices[0] || null
      const totalVram = activeDevices.reduce((sum, d) => sum + (Number.isFinite(d?.vram_total) ? d.vram_total : 0), 0)
      const freeVram = activeDevices.reduce((sum, d) => sum + (Number.isFinite(d?.vram_free) ? d.vram_free : 0), 0)
      const gpuNames = [...new Set(activeDevices.map(d => d?.name).filter(Boolean))]
      runtime = {
        version: stats?.system?.comfyui_version || null,
        gpu: activeDevices.length > 1
          ? (gpuNames.length === 1 ? `${activeDevices.length}x ${gpuNames[0]}` : gpuNames.join(' + '))
          : (device?.name || null),
        gpuCount: activeDevices.length,
        gpus: activeDevices.map((d, idx) => ({
          index: idx,
          name: d?.name || 'GPU',
          vramTotal: Number.isFinite(d?.vram_total) ? d.vram_total : null,
          vramFree: Number.isFinite(d?.vram_free) ? d.vram_free : null,
        })),
        vramTotal: totalVram > 0 ? totalVram : (Number.isFinite(device?.vram_total) ? device.vram_total : null),
        vramFree: freeVram > 0 ? freeVram : (Number.isFinite(device?.vram_free) ? device.vram_free : null),
        ramTotal: Number.isFinite(stats?.system?.ram_total) ? stats.system.ram_total : null,
        ramFree: Number.isFinite(stats?.system?.ram_free) ? stats.system.ram_free : null,
      }
    } catch (error) {
      runtimeError = error?.message || 'ComfyUI hardware details could not be read.'
    }
  }
  const installed = running || !!(_config.root && await isRootValid(_config.root))
  return {
    installed, running, root: _config.root, port: port(),
    checkpoints, svdCheckpoints, samplers, schedulers, videoModels, runtime, capabilitiesError, runtimeError,
  }
}

/**
 * Start the configured ComfyUI server during Yogatik startup. If ComfyUI is
 * already responding, leave that process alone. A missing or stale install
 * path is reported as a skipped/failed result so it never blocks app startup.
 */
async function startConfiguredComfy() {
  if (await probeHttp()) return { ok: true, already: true }
  if (!_config.root) {
    _config.root = discoverComfyDesktopRoot()
    if (_config.root) saveConfig()
  }
  if (_config.root && !resolveEntry(_config.root)) {
    const discovered = discoverComfyDesktopRoot()
    if (discovered) {
      _config.root = discovered
      saveConfig()
    } else {
      return { ok: false, skipped: true, error: 'The configured ComfyUI folder is no longer valid.' }
    }
  }
  if (!_config.root) {
    return { ok: false, skipped: true, error: 'No ComfyUI installation was configured or found in the standard ComfyUI Desktop location.' }
  }
  const entry = resolveEntry(_config.root)
  if (!entry) {
    return { ok: false, skipped: true, error: 'The configured ComfyUI folder is no longer valid.' }
  }
  return spawnServer(entry)
}

/* ── IPC ─────────────────────────────────────────────────────────────────── */

function registerComfyIpc(getWindow) {
  ipcMain.handle('comfy:status', async () => buildStatus())

  ipcMain.handle('comfy:set-root', async (_e, { root } = {}) => {
    if (!root || typeof root !== 'string') return { ok: false, error: 'root is required' }
    const entry = resolveEntry(root)
    if (!entry) {
      return {
        ok: false,
        error: 'No main.py found there (checked the portable python_embeded layout and a direct clone). Point this at the folder that contains ComfyUI\'s main.py.',
      }
    }
    _config.root = root
    saveConfig()
    return { ok: true, status: await buildStatus() }
  })

  ipcMain.handle('comfy:start', async () => {
    const result = await startConfiguredComfy()
    if (result.skipped && !_config.root) {
      return { ...result, error: 'No ComfyUI folder is set. Pick the folder ComfyUI is installed in, or start it yourself — Yogatik will detect it.' }
    }
    return result
  })

  ipcMain.handle('comfy:generate-image', async (_e, args = {}) => {
    const win = getWindow?.()
    try {
      if (!await probeHttp()) throw new Error('ComfyUI is not running. Call comfy:start first, or start it yourself.')
      const { graph, outputNodeId, seed, width, height } = buildTxt2ImgGraph(args)
      safeSend(win, 'comfy:progress', { phase: 'queued', kind: 'image' })
      const file = await submitAndWait(graph, outputNodeId, IMAGE_TIMEOUT_MS)
      safeSend(win, 'comfy:progress', { phase: 'fetching', kind: 'image' })
      const { buffer, contentType } = await fetchOutputBytes(file)
      return {
        success: true, bytes: buffer.toString('base64'), mime: contentType || 'image/png',
        filename: file.filename, seed, width, height,
      }
    } catch (e) {
      return { success: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle('comfy:generate-video', async (_e, args = {}) => {
    const win = getWindow?.()
    try {
      if (!await probeHttp()) throw new Error('ComfyUI is not running. Call comfy:start first, or start it yourself.')
      if (!args.imageBytes) throw new Error('imageBytes (base64) is required — img2vid animates a still image, it does not generate one from text.')
      const imgBuf = Buffer.from(args.imageBytes, 'base64')
      const ext = /jpeg|jpg/i.test(args.imageMime || '') ? 'jpg' : 'png'
      safeSend(win, 'comfy:progress', { phase: 'uploading', kind: 'video' })
      const imageName = await uploadImage(imgBuf, args.imageMime || 'image/png', `yogatik-src-${Date.now()}.${ext}`)
      const { graph, outputNodeId, seed, fps, videoFrames } = buildImg2VidGraph({ ...args, imageName })
      safeSend(win, 'comfy:progress', { phase: 'queued', kind: 'video' })
      const file = await submitAndWait(graph, outputNodeId, VIDEO_TIMEOUT_MS)
      safeSend(win, 'comfy:progress', { phase: 'fetching', kind: 'video' })
      const { buffer, contentType } = await fetchOutputBytes(file)
      return {
        success: true, bytes: buffer.toString('base64'), mime: contentType || 'image/webp',
        filename: file.filename, seed, fps, frames: videoFrames,
      }
    } catch (e) {
      return { success: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle('comfy:cancel', async () => {
    try { await httpJson('POST', '/interrupt'); return { ok: true } }
    catch (e) { return { ok: false, error: e?.message || String(e) } }
  })

  /* ── text-to-video (true text→video, not image→video) ────────────────── */

  ipcMain.handle('comfy:generate-video-from-text', async (_e, args = {}) => {
    const win = getWindow?.()
    try {
      if (!await probeHttp()) throw new Error('ComfyUI is not running. Call comfy:start first, or start it yourself.')
      let imageName = args.imageName
      if (args.imageBytes) {
        const imageBuffer = Buffer.from(args.imageBytes, 'base64')
        const mime = args.imageMime || 'image/png'
        const ext = /jpe?g/i.test(mime) ? 'jpg' : /webp/i.test(mime) ? 'webp' : 'png'
        imageName = await uploadImage(imageBuffer, mime, `yogatik-hunyuan-reference-${Date.now()}.${ext}`)
      }
      const { graph, outputNodeId, seed, width, height, fps, videoFrames, referenceConditioned, modelFamily } = buildTextToVideoGraph({ ...args, imageName })
      safeSend(win, 'comfy:progress', { phase: 'queued', kind: 'video' })
      const file = await submitAndWait(graph, outputNodeId, VIDEO_TIMEOUT_MS)
      safeSend(win, 'comfy:progress', { phase: 'fetching', kind: 'video' })
      const { buffer, contentType } = await fetchOutputBytes(file)
      return {
        success: true, bytes: buffer.toString('base64'), mime: contentType || 'video/mp4',
        filename: file.filename, seed, width, height, fps, frames: videoFrames, reference_conditioned: !!referenceConditioned, model_family: modelFamily || null,
      }
    } catch (e) {
      return { success: false, error: e?.message || String(e) }
    }
  })

  /* ── anime text-to-image ─────────────────────────────────────────────── */

  ipcMain.handle('comfy:generate-image-anime', async (_e, args = {}) => {
    const win = getWindow?.()
    try {
      if (!await probeHttp()) throw new Error('ComfyUI is not running. Call comfy:start first, or start it yourself.')
      const { graph, outputNodeId, seed, width, height } = buildAnimeTxt2ImgGraph(args)
      safeSend(win, 'comfy:progress', { phase: 'queued', kind: 'image' })
      const file = await submitAndWait(graph, outputNodeId, IMAGE_TIMEOUT_MS)
      safeSend(win, 'comfy:progress', { phase: 'fetching', kind: 'image' })
      const { buffer, contentType } = await fetchOutputBytes(file)
      return {
        success: true, bytes: buffer.toString('base64'), mime: contentType || 'image/png',
        filename: file.filename, seed, width, height,
      }
    } catch (e) {
      return { success: false, error: e?.message || String(e) }
    }
  })

  /* ── MP4 mux from decoded frames ─────────────────────────────────────── */

  ipcMain.handle('comfy:mux-mp4', async (_e, args = {}) => {
    const win = getWindow?.()
    try {
      if (!await probeHttp()) throw new Error('ComfyUI is not running. Call comfy:start first, or start it yourself.')
      const { graph, outputNodeId, width, height, fps } = buildMp4MuxGraph(args)
      safeSend(win, 'comfy:progress', { phase: 'queued', kind: 'video' })
      const file = await submitAndWait(graph, outputNodeId, VIDEO_TIMEOUT_MS)
      safeSend(win, 'comfy:progress', { phase: 'fetching', kind: 'video' })
      const { buffer, contentType } = await fetchOutputBytes(file)
      return {
        success: true, bytes: buffer.toString('base64'), mime: contentType || 'video/mp4',
        filename: file.filename, width, height, fps,
      }
    } catch (e) {
      return { success: false, error: e?.message || String(e) }
    }
  })

  /* ── anime presets (reference for frontend UI dropdowns) ─────────────── */

  ipcMain.handle('comfy:anime-presets', async () => {
    return { presets: ANIME_PRESETS }
  })

  /* ── arbitrary workflow execution ─────────────────────────────────────── */

  ipcMain.handle('comfy:execute-workflow', async (_e, { workflow, client_id } = {}) => {
    const win = getWindow?.()
    try {
      if (!await probeHttp()) throw new Error('ComfyUI is not running. Call comfy:start first, or start it yourself.')
      if (!workflow || typeof workflow !== 'object') throw new Error('workflow (ComfyUI prompt JSON) is required')
      if (Array.isArray(workflow.nodes) || Array.isArray(workflow.links)) {
        throw new Error('This is a ComfyUI canvas workflow. Export it as API Format JSON (Save → Export API Format) before running it in Yogatik.')
      }
      const workflowNodes = Object.values(workflow)
      if (!workflowNodes.length || workflowNodes.some(node => !node || typeof node.class_type !== 'string' || !node.inputs || typeof node.inputs !== 'object')) {
        throw new Error('Invalid ComfyUI API workflow: expected a node-ID map with class_type and inputs on every node.')
      }

      safeSend(win, 'comfy:progress', { phase: 'queued', kind: 'workflow' })
      const submitted = await httpJson('POST', '/prompt', { prompt: workflow, client_id: client_id || 'yogatik-workflow' })
      const promptId = submitted?.prompt_id
      if (!promptId) throw new Error('ComfyUI accepted no prompt_id — the workflow was likely rejected.')

      // Wait for completion
      const deadline = Date.now() + 10 * 60 * 1000 // 10 min max for arbitrary workflows
      let outputs = []
      while (Date.now() < deadline) {
        await new Promise(r => setTimeout(r, POLL_INTERVAL_MS))
        let history
        try { history = await httpJson('GET', `/history/${promptId}`) } catch { continue }
        const entry = history?.[promptId]
        if (!entry) continue
        if (entry.status?.status_str === 'error') {
          throw new Error('ComfyUI reported an error. Open the ComfyUI window/log for details.')
        }
        if (entry.outputs) {
          outputs = Object.values(entry.outputs).flatMap(o => [o.images, o.gifs, o.videos, o.audio]
            .filter(Array.isArray).flat())
          break
        }
        if (entry.status?.status_str === 'success') {
          break
        }
      }
      if (!outputs.length) throw new Error('Workflow completed but produced no outputs.')

      // Fetch all output files
      const fetched = []
      for (const file of outputs) {
        try {
          const { buffer, contentType, filename } = await fetchOutputBytes(file)
          fetched.push({
            type: file.type || 'image',
            data: buffer.toString('base64'),
            mime: contentType,
            filename,
            subfolder: file.subfolder,
          })
        } catch (e) {
          console.warn('[comfy] failed to fetch output:', e?.message)
        }
      }

      safeSend(win, 'comfy:progress', { phase: 'fetching', kind: 'workflow' })
      return { success: true, outputs: fetched, prompt_id: promptId }
    } catch (e) {
      return { success: false, error: e?.message || String(e) }
    }
  })

  /* ── animation video + audio helpers ─────────────────────────────────── */

  /**
   * Save base64-encoded audio/video bytes to a file under the ComfyUI output
   * directory (or a custom root if configured).
   */
  function saveBase64Bytes(bytesBase64, outputDir, filename) {
    const dir = outputDir || (_config.root || path.join(app.getPath('userData'), 'yogatik-output'))
    fs.mkdirSync(dir, { recursive: true })
    const fullPath = path.join(dir, filename)
    const buf = Buffer.from(bytesBase64, 'base64')
    fs.writeFileSync(fullPath, buf)
    return fullPath
  }

  function resolveFfmpegBin() {
    if (process.env.YOGATIK_FFMPEG_BIN && fs.existsSync(process.env.YOGATIK_FFMPEG_BIN)) {
      return process.env.YOGATIK_FFMPEG_BIN
    }
    const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
    const localAppData = process.env.LOCALAPPDATA || ''
    if (localAppData) {
      const yogatikFfmpeg = path.join(localAppData, 'Yogatik', 'ffmpeg')
      if (fs.existsSync(yogatikFfmpeg)) {
        try {
          for (const entry of fs.readdirSync(yogatikFfmpeg, { withFileTypes: true })) {
            if (entry.isDirectory()) {
              const candidate = path.join(yogatikFfmpeg, entry.name, 'bin', exe)
              if (fs.existsSync(candidate)) return candidate
            }
          }
        } catch { /* ignore */ }
      }
      const wingetFfmpeg = path.join(localAppData, 'Microsoft', 'WinGet', 'Links', exe)
      if (fs.existsSync(wingetFfmpeg)) return wingetFfmpeg
    }
    try {
      execFileSync(exe, ['-version'], { stdio: 'ignore' })
      return exe
    } catch {
      return null
    }
  }

  /**
   * Mux a video file and an audio file into a single MP4 animation using
   * ffmpeg (preferred, enforces 30fps CFR + loudnorm + faststart) or mp4-muxer.
   */
  async function muxVideoAudio(videoPath, audioPath, outputPath, opts = {}) {
    const {
      crf = 18,
      preset = 'medium',
      audioBitrate = '192k',
      targetFps = 30,
      sourceFps = null,
      interpolate = false,
      copyVideo = false,
      normalizeAudio = true,
    } = opts

    const ffmpegPath = resolveFfmpegBin()

    if (ffmpegPath) {
      fs.mkdirSync(path.dirname(outputPath), { recursive: true })
      const args = ['-y', '-i', videoPath]
      if (audioPath) args.push('-i', audioPath)
      args.push('-map', '0:v:0')
      if (audioPath) args.push('-map', '1:a:0')

      if (copyVideo) {
        args.push('-c:v', 'copy')
      } else {
        const fpsInt = Math.max(1, Math.round(Number(targetFps) || 30))
        const shouldInterpolate = interpolate && (!sourceFps || Number(sourceFps) < fpsInt - 0.5)
        const vf = shouldInterpolate
          ? `minterpolate=fps=${fpsInt}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1,setsar=1`
          : `fps=${fpsInt},setsar=1`
        args.push(
          '-vf', vf,
          '-fps_mode', 'cfr',
          '-video_track_timescale', String(fpsInt * 1000),
          '-c:v', 'libx264',
          '-crf', String(crf),
          '-preset', preset,
          '-pix_fmt', 'yuv420p',
        )
      }

      if (audioPath) {
        const audioFilters = ['aresample=async=1:first_pts=0']
        if (normalizeAudio) audioFilters.push('loudnorm=I=-16:TP=-1.5:LRA=11', 'alimiter=limit=0.95')
        args.push(
          '-af', audioFilters.join(','),
          '-c:a', 'aac',
          '-b:a', audioBitrate,
          '-ar', '48000',
          '-ac', '2',
          '-shortest',
        )
      }
      args.push('-movflags', '+faststart', outputPath)
      execFileSync(ffmpegPath, args, { stdio: 'ignore' })
      return { success: true, outputPath }
    }

    // Pure-JS fallback via mp4-muxer. Works best when video is already H.264
    // MP4 and audio is AAC/MP3; re-encode may be needed for other codecs.
    return new Promise((resolve, reject) => {
      try {
        const muxer = new MP4Muxer({ width: 1280, height: 720 })
        const videoTrack = muxer.addTrack({ type: 'video', codec: 'avc1', width: 1280, height: 720 })
        const audioTrack = muxer.addTrack({ type: 'audio', codec: 'mp4a', sampleRate: 44100, channelCount: 2 })

        const videoData = fs.readFileSync(videoPath)
        const audioData = audioPath ? fs.readFileSync(audioPath) : null

        muxer.writeSample(videoTrack, { data: videoData, duration: 1, flags: { keyframe: true } })
        if (audioData) muxer.writeSample(audioTrack, { data: audioData, duration: 1 })

        const buf = muxer.getBufferedData()
        fs.mkdirSync(path.dirname(outputPath), { recursive: true })
        fs.writeFileSync(outputPath, Buffer.concat(buf))
        resolve({ success: true, outputPath })
      } catch (e) {
        reject(new Error(`mp4-muxer failed: ${e?.message || String(e)}`))
      }
    })
  }

  /* ── IPC handlers ───────────────────────────────────────────────────── */

  /**
   * comfy:generate-audio
   * Generate an audio track via TTS (speak) or Music daemon.
   * Args: { mode: 'tts'|'music', prompt/text, voiceId?, durationSeconds?, genre?, bpm?, seed?, outputName?, saveDir? }
   */
  ipcMain.handle('comfy:generate-audio', async (_e, args = {}) => {
    const win = getWindow?.()
    const mode = String(args.mode || 'tts')
    const outputName = args.outputName || `yogatik-audio-${mode}-${Date.now()}.wav`
    const saveDir = args.saveDir || (_config.root || path.join(app.getPath('userData'), 'yogatik-output'))

    try {
      let result
      if (mode === 'tts') {
        result = await ttsDaemon.speakTts({
          text: args.text || args.prompt || '',
          voiceId: args.voiceId || null,
          speed: args.speed,
          pitch: args.pitch,
          ssml: args.ssml || false,
        }, win)
      } else if (mode === 'music') {
        result = await musicDaemon.generateMusic({
          prompt: args.prompt || '',
          durationSeconds: args.durationSeconds || 15,
          genre: args.genre || '',
          bpm: args.bpm,
          seed: args.seed,
        }, win)
      } else {
        throw new Error("audio mode must be 'tts' or 'music'")
      }

      if (!result.success) throw new Error(result.error || 'audio generation failed')

      const savedPath = saveBase64Bytes(result.bytes, saveDir, outputName)
      safeSend(win, 'comfy:progress', { phase: 'done', kind: 'audio', mode })
      return {
        success: true,
        mode,
        audioPath: savedPath,
        filename: path.basename(savedPath),
        mime: result.mime || 'audio/wav',
        bytes: result.bytes,
      }
    } catch (e) {
      safeSend(win, 'comfy:progress', { phase: 'error', kind: 'audio', mode })
      return { success: false, error: e?.message || String(e), mode }
    }
  })

  /**
   * comfy:mux-video-audio
   * Combine a generated video with an audio track into a final animation MP4.
   * Args: { videoPath, audioPath?, outputName?, crf?, preset?, audioBitrate? }
   */
  ipcMain.handle('comfy:mux-video-audio', async (_e, args = {}) => {
    const win = getWindow?.()
    if (!args.videoPath) throw new Error('videoPath is required for muxing')
    if (!fs.existsSync(args.videoPath)) throw new Error(`video file not found: ${args.videoPath}`)
    if (args.audioPath && !fs.existsSync(args.audioPath)) throw new Error(`audio file not found: ${args.audioPath}`)

    const outputName = args.outputName || `yogatik-animation-${Date.now()}.mp4`
    const saveDir = args.saveDir || (_config.root || path.join(app.getPath('userData'), 'yogatik-output'))
    const outputPath = path.join(saveDir, outputName)

    try {
      safeSend(win, 'comfy:progress', { phase: 'muxing', kind: 'animation' })
      const result = await muxVideoAudio(args.videoPath, args.audioPath || null, outputPath, {
        crf: args.crf,
        preset: args.preset,
        audioBitrate: args.audioBitrate,
      })
      safeSend(win, 'comfy:progress', { phase: 'done', kind: 'animation' })
      return { success: true, animationPath: result.outputPath, filename: path.basename(result.outputPath) }
    } catch (e) {
      safeSend(win, 'comfy:progress', { phase: 'error', kind: 'animation' })
      return { success: false, error: e?.message || String(e) }
    }
  })

  /**
   * comfy:generate-animation
   * Full pipeline: generate video via ComfyUI → generate audio via TTS/Music
   * → mux into final animation MP4.
   * Args: { videoPrompt?, videoMode?, audioMode, audioPrompt/text, ... }
   */
  ipcMain.handle('comfy:generate-animation', async (_e, args = {}) => {
    const win = getWindow?.()
    const results = { video: null, audio: null, animation: null }

    try {
      // Step 1 — Generate video via ComfyUI
      safeSend(win, 'comfy:progress', { phase: 'video', kind: 'animation' })

      let videoGraph
      if (args.videoMode === 'img2vid' && args.imageFile) {
        videoGraph = buildImg2VidGraph({
          checkpoint: args.checkpoint,
          imageName: args.imageFile,
          seed: args.videoSeed,
          fps: args.videoFps || 16,
          width: args.videoWidth || 576,
          height: args.videoHeight || 320,
        })
      } else {
        videoGraph = buildTextToVideoGraph({
          diffusionModel: args.diffusionModel || '',
          clipL: args.clipL || '',
          textEncoder: args.textEncoder || '',
          vae: args.vae || '',
          prompt: args.videoPrompt || 'A cinematic animation scene',
          videoFrames: args.videoDuration ? Math.round(args.videoDuration * (args.videoFps || 16)) : 80,
          fps: args.videoFps || 16,
          width: args.videoWidth || 576,
          height: args.videoHeight || 320,
          seed: args.videoSeed,
        })
      }

      const file = await submitAndWait(videoGraph.graph, videoGraph.outputNodeId, VIDEO_TIMEOUT_MS)
      results.video = { filename: file.filename, seed: videoGraph.seed, fps: videoGraph.fps, frames: videoGraph.videoFrames }

      // Download video output bytes from ComfyUI /view endpoint
      const viewBytes = await fetchOutputBytes(file)

      // Save video to local file
      const saveDir = args.saveDir || (_config.root || path.join(app.getPath('userData'), 'yogatik-output'))
      fs.mkdirSync(saveDir, { recursive: true })
      const videoFilename = file.filename || `yogatik-video-${Date.now()}.mp4`
      const videoPath = path.join(saveDir, videoFilename)
      fs.writeFileSync(videoPath, viewBytes.buffer)

      // Step 2 — Generate audio via TTS/Music daemon
      safeSend(win, 'comfy:progress', { phase: 'audio', kind: 'animation' })
      const audioMode = args.audioMode || 'tts'
      let audioResult
      if (audioMode === 'music') {
        audioResult = await musicDaemon.generateMusic({
          prompt: args.audioPrompt || '',
          durationSeconds: args.audioDurationSeconds || 15,
          genre: args.audioGenre || '',
          bpm: args.audioBpm,
          seed: args.audioSeed,
        }, win)
      } else {
        audioResult = await ttsDaemon.speakTts({
          text: args.audioText || args.audioPrompt || '',
          voiceId: args.audioVoiceId || null,
          speed: args.audioSpeed,
          pitch: args.audioPitch,
          ssml: args.audioSsml || false,
        }, win)
      }
      if (!audioResult.success) throw new Error(`audio generation failed: ${audioResult.error}`)
      results.audio = audioResult

      // Save audio to file
      const audioFilename = `yogatik-animation-audio-${Date.now()}.wav`
      const audioPath = saveBase64Bytes(audioResult.bytes, saveDir, audioFilename)

      // Step 3 — Mux video + audio into final animation MP4
      safeSend(win, 'comfy:progress', { phase: 'muxing', kind: 'animation' })
      const animFilename = `yogatik-animation-${Date.now()}.mp4`
      const animPath = path.join(saveDir, animFilename)
      const muxResult = await muxVideoAudio(videoPath, audioPath, animPath, {
        crf: args.crf,
        preset: args.preset,
        audioBitrate: args.audioBitrate,
        sourceFps: videoGraph.fps,
        targetFps: args.targetFps || 30,
        interpolate: args.interpolate !== false,
      })
      results.animation = muxResult

      safeSend(win, 'comfy:progress', { phase: 'done', kind: 'animation' })
      return {
        success: true,
        animationPath: muxResult.outputPath,
        filename: path.basename(muxResult.outputPath),
        video: results.video,
        audio: results.audio,
      }
    } catch (e) {
      safeSend(win, 'comfy:progress', { phase: 'error', kind: 'animation' })
      return { success: false, error: e?.message || String(e), video: results.video, audio: results.audio }
    }
  })

  log('IPC registered')
}

function destroyComfyDaemon() {
  if (_daemonProcess) {
    try { _daemonProcess.kill('SIGTERM') } catch { /* already gone */ }
    _daemonProcess = null
  }
}

module.exports = { loadConfig, registerComfyIpc, startConfiguredComfy, destroyComfyDaemon }
