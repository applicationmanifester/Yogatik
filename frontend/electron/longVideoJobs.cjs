'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron')

const videoExtensions = ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v']
const workersStarting = new Set()

function saveJson(file, value) {
  const temporary = file + '.' + randomUUID() + '.tmp'
  fs.writeFileSync(temporary, JSON.stringify(value), 'utf8')
  fs.renameSync(temporary, file)
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function jobRoot() {
  return path.join(app.getPath('userData'), 'long-video-jobs')
}

function currentJob() {
  const pointer = path.join(jobRoot(), 'current.json')
  if (!fs.existsSync(pointer)) return null
  const { id } = readJson(pointer)
  const directory = path.join(jobRoot(), id)
  return { directory, job: readJson(path.join(directory, 'job.json')), state: readJson(path.join(directory, 'state.json')) }
}

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid < 1) return false
  try { process.kill(pid, 0); return true } catch (error) { return error.code === 'EPERM' }
}

function describe(record) {
  if (!record) return null
  const { directory, job, state } = record
  let { status, stage } = state
  if (['running', 'queued'].includes(status)) {
    if (!workersStarting.has(job.id) && !isAlive(state.pid)) {
      status = 'interrupted'
      stage = 'Render interrupted. Completed checkpoints are available.'
    } else if (fs.existsSync(path.join(directory, 'pause'))) {
      status = 'pausing'
      stage = 'Pausing at the next checkpoint'
    }
  }
  return { ...job, ...state, status, stage }
}

function workerPath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'animation_movie_studio', 'long_job.py')
    : path.resolve(__dirname, '../../animation_movie_studio/long_job.py')
}

function startWorker(record) {
  const { directory, job } = record
  if (workersStarting.has(job.id)) return
  const entry = workerPath()
  if (!fs.existsSync(entry)) throw new Error('The video render worker is missing. Reinstall Yogatik to restore it.')
  const binDir = path.join(process.resourcesPath, 'video-tools')
  const bundledPython = path.join(binDir, 'python', 'python.exe')
  const pythonLauncher = process.platform === 'win32' ? 'py' : 'python3'
  const python = process.env.YOGATIK_PYTHON || (fs.existsSync(bundledPython) ? bundledPython : pythonLauncher)
  const pythonArgs = process.platform === 'win32' && !process.env.YOGATIK_PYTHON && python === 'py'
    ? ['-3', entry, directory]
    : [entry, directory]
  const env = { ...process.env, PYTHONUTF8: '1' }
  if (process.env.YOGATIK_LONG_VIDEO_OFFLINE === '1') env.YOGATIK_LONG_VIDEO_OFFLINE = '1'
  for (const tool of ['ffmpeg', 'ffprobe']) {
    const key = 'YOGATIK_' + tool.toUpperCase() + '_BIN'
    const bundled = path.join(binDir, process.platform === 'win32' ? tool + '.exe' : tool)
    if (!env[key] && fs.existsSync(bundled)) env[key] = bundled
  }
  const log = fs.openSync(path.join(directory, 'worker.log'), 'a')
  let child
  try {
    child = spawn(python, pythonArgs, { cwd: directory, env, windowsHide: true, detached: true, stdio: ['ignore', log, log] })
  } finally {
    fs.closeSync(log)
  }
  workersStarting.add(job.id)
  child.once('error', (error) => {
    workersStarting.delete(job.id)
    const stateFile = path.join(directory, 'state.json')
    const message = error.code === 'ENOENT' ? 'Python 3 was not found. Install Python 3 or set YOGATIK_PYTHON, then resume this job.' : error.message
    const state = readJson(stateFile)
    if (!isAlive(state.pid)) saveJson(stateFile, { ...state, pid: null, status: 'failed', stage: 'Could not start render', error: message })
  })
  child.once('exit', (code, signal) => {
    workersStarting.delete(job.id)
    const stateFile = path.join(directory, 'state.json')
    const state = readJson(stateFile)
    if (state.status === 'queued' && code !== 0) {
      saveJson(stateFile, { ...state, status: 'failed', stage: 'Could not start render', error: 'Python exited before starting the render (' + (signal || code) + '). See ' + path.join(directory, 'worker.log') })
    }
  })
  child.unref()
}

function validateRequest({ prompt, style, durationHours, sourceVideo } = {}) {
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.trim().length > 4000) throw new Error('Enter a brief of 1 to 4,000 characters.')
  if (!['normal', 'animation'].includes(style)) throw new Error('Choose Normal or Animation.')
  const durationSeconds = Math.ceil(durationHours * 3600)
  if (!Number.isFinite(durationHours) || durationHours < 3 || !Number.isSafeInteger(durationSeconds)) throw new Error('Enter a duration of at least 3 hours.')
  if (sourceVideo && (style !== 'normal' || typeof sourceVideo !== 'string' || !path.isAbsolute(sourceVideo) ||
      !videoExtensions.includes(path.extname(sourceVideo).toLowerCase().slice(1)) || !fs.statSync(sourceVideo).isFile())) {
    throw new Error('Choose a local video file for Normal mode.')
  }
  return { prompt: prompt.trim(), style, durationHours, durationSeconds, sourceVideo: sourceVideo || null }
}

function startJob(options) {
  const config = validateRequest(options)
  const previous = describe(currentJob())
  if (previous && ['queued', 'running', 'pausing'].includes(previous.status)) throw new Error('A video is already rendering.')
  const id = randomUUID()
  const directory = path.join(jobRoot(), id)
  const outputDirectory = path.join(app.getPath('videos'), 'Yogatik')
  fs.mkdirSync(outputDirectory, { recursive: true })
  fs.mkdirSync(directory, { recursive: true })
  const title = config.prompt.slice(0, 48).replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').trim()
  const output = path.join(outputDirectory, (title || 'Video') + ' - ' + id.slice(0, 8) + '.mp4')
  const job = { id, ...config, output, createdAt: Date.now() }
  const state = { status: 'queued', progress: 0, stage: 'Starting render', pid: null }
  const record = { directory, job, state }
  saveJson(path.join(directory, 'job.json'), job)
  saveJson(path.join(directory, 'state.json'), state)
  saveJson(path.join(jobRoot(), 'current.json'), { id })
  startWorker(record)
  return { job: describe(record) }
}

function registerLongVideoIpc() {
  function handle(channel, action) {
    ipcMain.handle('movie:long:' + channel, async (event, options) => {
      try { return { ok: true, ...await action(options, event) } }
      catch (error) { return { ok: false, error: error.message } }
    })
  }
  handle('start', startJob)
  handle('status', () => ({ job: describe(currentJob()) }))
  handle('pause', () => {
    const record = currentJob()
    if (!['running', 'queued', 'pausing'].includes(describe(record)?.status)) throw new Error('There is no active render to pause.')
    fs.writeFileSync(path.join(record.directory, 'pause'), '')
    return { job: describe(record) }
  })
  handle('resume', () => {
    const record = currentJob()
    if (!['failed', 'paused', 'interrupted'].includes(describe(record)?.status)) throw new Error('There is no interrupted or paused render to resume.')
    fs.rmSync(path.join(record.directory, 'pause'), { force: true })
    record.state = { ...record.state, status: 'queued', stage: 'Resuming render', pid: null, error: null }
    saveJson(path.join(record.directory, 'state.json'), record.state)
    startWorker(record)
    return { job: describe(record) }
  })
  handle('open', () => {
    const record = currentJob()
    if (record?.state.status !== 'completed' || !fs.existsSync(record.job.output)) throw new Error('The finished video is unavailable.')
    shell.showItemInFolder(record.job.output)
  })
  handle('source', async (_options, event) => {
    const options = { title: 'Choose source footage', properties: ['openFile'], filters: [{ name: 'Videos', extensions: videoExtensions }] }
    const owner = BrowserWindow.fromWebContents(event.sender)
    const result = await (owner ? dialog.showOpenDialog(owner, options) : dialog.showOpenDialog(options))
    return { path: result.filePaths[0] || null }
  })

  // A detached worker survives window/app closure. On a fresh app launch its
  // kernel-held job lock also lets us safely recover from power loss or reboot.
  const record = currentJob()
  if (record && ['queued', 'running'].includes(record.state.status)) startWorker(record)
}

module.exports = { registerLongVideoIpc }
