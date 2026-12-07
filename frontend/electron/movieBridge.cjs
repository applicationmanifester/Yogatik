// Yogatik — Movie Bridge IPC
// Exposes feature-film animation pipeline controls to the renderer.
// Handlers:
//   movie:script:parse    → parse a screenplay into shots/scenes/characters
//   movie:feature:start   → start distributed feature render (async, streams progress)
//   movie:feature:status  → get current render status
// Progress/logs are pushed to the renderer via `movie:progress` / `movie:log` channels.

const { ipcMain } = require('electron')
const { safeSend } = require('./safeWindow.cjs')
const path = require('path')
const { spawn } = require('child_process')
const fs = require('fs')

let winGetter = null
let activeProc = null
let currentJob = null

function getWindow() {
  return winGetter ? winGetter() : null
}

function pushProgress(payload) {
  const w = getWindow()
  if (w) safeSend(w, 'movie:progress', payload)
}
function pushLog(payload) {
  const w = getWindow()
  if (w) safeSend(w, 'movie:log', payload)
}

function resolvePython() {
  // Prefer the `py` launcher on Windows, fall back to `python`
  return process.platform === 'win32' ? 'py' : 'python3'
}

function pipelineRoot() {
  // main.cjs is at <root>/frontend/electron/main.cjs
  // pipeline is at <root>/animation_movie_studio/pipeline
  const mainDir = path.dirname(__dirname) // <root>/frontend/electron
  const rootDir = path.dirname(mainDir)   // <root>
  return path.join(rootDir, 'animation_movie_studio', 'pipeline')
}

function scriptFor(featurePipelinePath) {
  // Try to find a usable screenplay in the workspace
  const candidates = [
    path.join(pipelineRoot(), '..', 'test_script.txt'),
    path.join(pipelineRoot(), '..', '..', 'test_script.txt'),
  ]
  for (const c of candidates) {
    if (fs.existsSync(c)) return c
  }
  return null
}

function registerMovieIpc(getWindowFn) {
  winGetter = getWindowFn
  require('./longVideoJobs.cjs').registerLongVideoIpc()

  ipcMain.handle('movie:script:parse', async (_e, { scriptPath }) => {
    const py = resolvePython()
    const prjRoot = path.join(pipelineRoot(), '..', '..')
    const probe = path.join(prjRoot, 'verify_parser_v3.py')

    return new Promise((resolve) => {
      const proc = spawn(py, [probe], { cwd: prjRoot, stdio: ['pipe', 'pipe', 'pipe'] })
      let out = ''
      let err = ''
      proc.stdout.on('data', (d) => (out += d.toString()))
      proc.stderr.on('data', (d) => (err += d.toString()))
      proc.on('close', (code) => {
        if (code !== 0) {
          resolve({ ok: false, error: err || `exit code ${code}` })
          return
        }
        resolve({ ok: true, parsed: out.trim() })
      })
    })
  })

  ipcMain.handle('movie:feature:start', async (_e, {
    scriptPath,
    width = 1920,
    height = 1080,
    fps = 30,
    durationHours = 3,
    output = 'feature_master.mp4',
    comfyUrl = 'http://127.0.0.1:8188',
    distributed = false,
  } = {}) => {
    if (activeProc) {
      return { ok: false, error: 'A feature render is already running' }
    }
    outAccum = ''
    errAccum = ''

    const prjRoot = path.join(pipelineRoot(), '..', '..')
    const py = resolvePython()
    const entry = path.join(pipelineRoot(), 'feature_pipeline.py')

    // Resolve script path (fall back to bundled test script)
    let resolvedScript = scriptPath
    if (!resolvedScript || !fs.existsSync(resolvedScript)) {
      resolvedScript = scriptFor(entry)
    }
    if (!resolvedScript) {
      return { ok: false, error: 'No screenplay found. Provide scriptPath.' }
    }

    const args = [
      entry,
      '--script', resolvedScript,
      '--width', String(width),
      '--height', String(height),
      '--fps', String(fps),
      '--duration-hours', String(durationHours),
      '--output', output,
      '--comfy-url', comfyUrl,
    ]
    if (distributed) args.push('--distributed')

    currentJob = {
      script: resolvedScript,
      output,
      startTime: Date.now(),
      width, height, fps, durationHours,
      distributed,
    }

    pushLog({ msg: `[movie] Starting feature render: ${resolvedScript}`, level: 'info' })
    pushLog({ msg: `[movie] Resolution: ${width}x${height} @ ${fps}fps, ${durationHours}h target`, level: 'info' })

    return new Promise((resolve) => {
      activeProc = spawn(py, args, { cwd: prjRoot, stdio: ['pipe', 'pipe', 'pipe'] })

      activeProc.stdout.on('data', (d) => {
        const text = d.toString()
        outAccum += text
        // Stream progress lines
        for (const line of text.split(/\r?\n/).filter(Boolean)) {
          pushLog({ msg: line, level: 'info' })
          const m = line.match(/(\d+)%/)
          if (m) pushProgress({ pct: parseInt(m[1], 10), stage: line.slice(0, 60) })
        }
      })

      activeProc.stderr.on('data', (d) => {
        const text = d.toString()
        errAccum += text
        pushLog({ msg: text, level: 'warn' })
      })

      activeProc.on('close', (code) => {
        activeProc = null
        if (code === 0) {
          pushProgress({ pct: 100, stage: 'complete' })
          pushLog({ msg: `[movie] Feature render complete → ${output}`, level: 'info' })
          resolve({ ok: true, output, job: currentJob })
        } else {
          pushLog({ msg: `[movie] Render failed (exit ${code}): ${errAccum.slice(-500)}`, level: 'error' })
          resolve({ ok: false, error: errAccum || `exit code ${code}`, job: currentJob })
        }
        currentJob = null
      })
    })
  })

  ipcMain.handle('movie:feature:status', () => ({
    ok: true,
    active: !!activeProc,
    job: currentJob,
  }))
}

let outAccum = ''
let errAccum = ''

module.exports = { registerMovieIpc }
