'use strict'

const fs = require('fs')
const path = require('path')
const os = require('os')
const { spawn } = require('child_process')
const { randomUUID } = require('node:crypto')

const MIME_EXT = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif',
  'image/avif': '.avif', 'image/bmp': '.bmp', 'image/tiff': '.tiff',
  'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov',
  'video/x-matroska': '.mkv', 'video/x-msvideo': '.avi', 'video/ogg': '.ogv',
  'audio/mpeg': '.mp3', 'audio/mp3': '.mp3', 'audio/wav': '.wav', 'audio/x-wav': '.wav',
  'audio/ogg': '.ogg', 'audio/webm': '.webm', 'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a',
  'audio/aac': '.aac', 'audio/flac': '.flac', 'audio/opus': '.opus',
}
const ALLOWED_EXT = new Set(Object.values(MIME_EXT))

function safeFilename(name, mime) {
  const candidate = path.basename(String(name || 'media').replace(/[\\/]/g, '_'))
  const parsed = path.parse(candidate)
  const stem = (parsed.name || 'media').replace(/[<>:"|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '').slice(0, 100) || 'media'
  const ext = ALLOWED_EXT.has(parsed.ext.toLowerCase()) ? parsed.ext.toLowerCase() : (MIME_EXT[String(mime || '').split(';')[0].toLowerCase()] || '')
  return `${stem}${ext}`
}

function getRoots() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
  return {
    primaryBase: path.join(localAppData, 'Comfy-Desktop', 'ComfyUI-Shared'),
    primary: path.join(localAppData, 'Comfy-Desktop', 'ComfyUI-Shared', 'output', 'yogatik-media'),
    fallback: 'G:\\Animation',
  }
}

async function writeMedia({ bytes, filename, mime }) {
  if (!(Buffer.isBuffer(bytes) || bytes instanceof Uint8Array)) throw new TypeError('Media bytes are required')
  const cleanMime = String(mime || '').split(';')[0].toLowerCase()
  if (!/^(image|video|audio)\//.test(cleanMime)) throw new TypeError('Only image, video, and audio files can be saved here')
  if (bytes.byteLength === 0) throw new TypeError('Media file is empty')

  const roots = getRoots()
  let primaryError = null
  try {
    // Treat a missing ComfyUI shared root as unavailable; keep the requested
    // G: location as the deterministic fallback instead of creating a fake one.
    await fs.promises.access(roots.primaryBase, fs.constants.W_OK)
    return await writeUnique(roots.primary, safeFilename(filename, cleanMime), bytes, 'comfy-shared')
  } catch (err) {
    primaryError = err
  }
  try {
    return await writeUnique(roots.fallback, safeFilename(filename, cleanMime), bytes, 'fallback')
  } catch (fallbackError) {
    return {
      success: false,
      primaryPath: roots.primary,
      fallbackPath: roots.fallback,
      error: fallbackError?.message || 'Media storage is unavailable',
      primaryError: primaryError?.message,
    }
  }
}

async function writeUnique(directory, filename, bytes, storage) {
  await fs.promises.mkdir(directory, { recursive: true })
  const parsed = path.parse(filename)
  for (let n = 0; n < 1000; n++) {
    const suffix = n === 0 ? '' : `-${n}`
    const target = path.join(directory, `${parsed.name}${suffix}${parsed.ext}`)
    try {
      await fs.promises.writeFile(target, Buffer.from(bytes), { flag: 'wx' })
      return { success: true, path: target, storage }
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err
    }
  }
  throw new Error('Could not allocate a unique media filename')
}

async function resolveFfmpeg() {
  const localAppData = process.env.LOCALAPPDATA || ''
  const candidates = [
    process.env.YOGATIK_FFMPEG_BIN,
    process.env.FFMPEG_PATH,
    localAppData ? path.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe') : '',
    localAppData ? path.join(localAppData, 'Comfy-Desktop', 'ComfyUI-Installs', 'ComfyUI', 'ComfyUI', '.venv', 'Lib', 'site-packages', 'imageio_ffmpeg', 'binaries', 'ffmpeg-win-x86_64-v9.0.2.exe') : '',
  ].filter(Boolean)
  if (localAppData) {
    try {
      const yogatikFfmpeg = path.join(localAppData, 'Yogatik', 'ffmpeg')
      if (fs.existsSync(yogatikFfmpeg)) {
        for (const entry of fs.readdirSync(yogatikFfmpeg, { withFileTypes: true })) {
          if (entry.isDirectory()) candidates.push(path.join(yogatikFfmpeg, entry.name, 'bin', 'ffmpeg.exe'))
        }
      }
    } catch {}
  }
  for (const candidate of candidates) {
    try { await fs.promises.access(candidate, fs.constants.X_OK); return candidate } catch {}
  }
  return process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
}

function inside(parent, target) {
  const relative = path.relative(path.resolve(parent), path.resolve(target))
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

function runFfmpeg(executable, args, timeoutMs = 60 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => child.kill(), timeoutMs)
    child.stderr.on('data', data => { if (stderr.length < 12000) stderr += data.toString() })
    child.on('error', error => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', code => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (code === 0) resolve()
      else reject(new Error(stderr.trim() || `ffmpeg exited with status ${code}`))
    })
  })
}

async function exportMatroska({ bytes, inputMime, defaultName }, { dialog, BrowserWindow, event }) {
  if (!(Buffer.isBuffer(bytes) || bytes instanceof Uint8Array || bytes instanceof ArrayBuffer)) {
    throw new TypeError('Rendered video bytes are required')
  }
  const input = bytes instanceof ArrayBuffer ? Buffer.from(bytes) : Buffer.from(bytes)
  if (!input.length) throw new TypeError('Rendered video is empty')
  const mime = String(inputMime || '').split(';')[0].toLowerCase()
  const inputExt = mime === 'video/mp4' ? '.mp4' : mime === 'video/webm' ? '.webm' : ''
  if (!inputExt) throw new TypeError('MKV export accepts an MP4 or WebM render from Video Studio')
  if (!dialog?.showSaveDialog) throw new Error('The native save dialog is unavailable.')

  const owner = BrowserWindow?.fromWebContents?.(event?.sender)
  const options = {
    title: 'Export video as Matroska',
    defaultPath: safeFilename(defaultName || `yogatik-video-${Date.now()}.mkv`, 'video/x-matroska'),
    filters: [{ name: 'Matroska video', extensions: ['mkv'] }],
  }
  const selection = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
  if (selection.canceled || !selection.filePath) return { success: false, canceled: true }

  let outputPath = selection.filePath
  if (path.extname(outputPath).toLowerCase() !== '.mkv') outputPath += '.mkv'
  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'yogatik-video-export-'))
  const inputPath = path.join(tempDir, `render${inputExt}`)
  const outputDir = path.dirname(outputPath)
  const stagingPath = path.join(outputDir, `.${path.basename(outputPath, '.mkv')}.yogatik-${randomUUID()}.mkv`)
  const backupPath = `${outputPath}.yogatik-${randomUUID()}.bak`
  let movedExisting = false
  try {
    await fs.promises.writeFile(inputPath, input)
    const ffmpeg = await resolveFfmpeg()
    await runFfmpeg(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-y', '-i', inputPath,
      '-map', '0:v:0', '-map', '0:a?',
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '192k', '-f', 'matroska', stagingPath,
    ])
    const stat = await fs.promises.stat(stagingPath)
    if (!stat.isFile() || stat.size === 0) throw new Error('FFmpeg created an empty MKV file.')
    try {
      await fs.promises.rename(outputPath, backupPath)
      movedExisting = true
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    await fs.promises.rename(stagingPath, outputPath)
    if (movedExisting) await fs.promises.rm(backupPath, { force: true })
    return { success: true, path: outputPath, bytes: stat.size, mime: 'video/x-matroska' }
  } catch (error) {
    if (movedExisting) {
      await fs.promises.rename(backupPath, outputPath).catch(() => {})
    }
    throw new Error(`Could not create the MKV file: ${error.message}`)
  } finally {
    await fs.promises.rm(stagingPath, { force: true }).catch(() => {})
    await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {})
  }
}

async function joinGeneratedVideos({ parts, filename } = {}) {
  if (!Array.isArray(parts) || parts.length < 2) throw new TypeError('At least two rendered parts are required')
  const roots = getRoots()
  const allowedRoots = [roots.primary, roots.fallback]
  const verified = []
  for (const part of parts) {
    const fullPath = path.resolve(String(part?.path || ''))
    if (!allowedRoots.some(root => inside(root, fullPath))) throw new Error('A video part is outside Yogatik media storage.')
    const realPath = await fs.promises.realpath(fullPath)
    if (!allowedRoots.some(root => inside(root, realPath))) throw new Error('A video part resolves outside Yogatik media storage.')
    const stat = await fs.promises.stat(realPath)
    if (!stat.isFile()) throw new Error('A video part is missing or is not a file.')
    verified.push({ ...part, path: realPath })
  }

  const outputDir = verified[0].path.startsWith(path.resolve(roots.fallback)) ? roots.fallback : roots.primary
  await fs.promises.mkdir(outputDir, { recursive: true })
  const outputName = safeFilename(filename || `yogatik-animation-${Date.now()}.mp4`, 'video/mp4')
  const outputPath = path.join(outputDir, outputName)
  const ffmpeg = await resolveFfmpeg()
  const durations = verified.map(part => Math.max(0.5, Number(part.duration_sec) || 120))
  const width = Math.max(256, Math.min(1920, Math.floor((Number(verified[0].width) || 1280) / 2) * 2))
  const height = Math.max(256, Math.min(1920, Math.floor((Number(verified[0].height) || 720) / 2) * 2))
  const fps = Math.max(12, Math.min(60, Math.round(Number(verified[0].fps) || 30)))
  const fade = Math.min(0.2, ...durations.map(seconds => seconds / 4))
  const hasAudio = verified.some(partHasAudio)
  const filter = []
  const args = ['-hide_banner', '-loglevel', 'error', '-y']
  for (const part of verified) args.push('-i', part.path)

  let videoLabel = 'v0'
  let elapsed = durations[0]
  filter.push(`[0:v:0]fps=${fps},scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p,settb=AVTB,setpts=PTS-STARTPTS[${videoLabel}]`)
  if (hasAudio) {
    if (partHasAudio(verified[0])) {
      filter.push(`[0:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS,apad=whole_dur=${durations[0]},atrim=duration=${durations[0]}[a0]`)
    } else {
      filter.push(`anullsrc=channel_layout=stereo:sample_rate=48000:d=${durations[0]},atrim=duration=${durations[0]}[a0]`)
    }
  }
  let audioLabel = hasAudio ? 'a0' : null

  for (let i = 1; i < verified.length; i++) {
    const currentVideo = `v${i}`
    filter.push(`[${i}:v:0]fps=${fps},scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p,settb=AVTB,setpts=PTS-STARTPTS[${currentVideo}]`)
    const nextVideo = `vx${i}`
    const offset = Math.max(0, elapsed - fade * i)
    filter.push(`[${videoLabel}][${currentVideo}]xfade=transition=fade:duration=${fade}:offset=${offset.toFixed(3)}[${nextVideo}]`)
    videoLabel = nextVideo
    if (hasAudio) {
      const currentAudio = `a${i}`
      if (partHasAudio(verified[i])) {
        filter.push(`[${i}:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS,apad=whole_dur=${durations[i]},atrim=duration=${durations[i]}[${currentAudio}]`)
      } else {
        filter.push(`anullsrc=channel_layout=stereo:sample_rate=48000:d=${durations[i]},atrim=duration=${durations[i]}[${currentAudio}]`)
      }
      const nextAudio = `ax${i}`
      filter.push(`[${audioLabel}][${currentAudio}]acrossfade=d=${fade}:c1=tri:c2=tri[${nextAudio}]`)
      audioLabel = nextAudio
    }
    elapsed += durations[i]
  }
  args.push('-filter_complex', filter.join(';'), '-map', `[${videoLabel}]`, '-c:v', 'libx264', '-preset', 'fast', '-crf', '17', '-pix_fmt', 'yuv420p')
  if (hasAudio) args.push('-map', `[${audioLabel}]`, '-c:a', 'aac', '-b:a', '192k')
  args.push('-movflags', '+faststart', outputPath)
  try { await runFfmpeg(ffmpeg, args) }
  catch (error) {
    await fs.promises.rm(outputPath, { force: true }).catch(() => {})
    throw new Error(`Could not assemble the video and audio into one file: ${error.message}`)
  }

  try {
    const stat = await fs.promises.stat(outputPath)
    return {
      success: true, path: outputPath, bytes: stat.size, mime: 'video/mp4',
      duration_sec: Math.max(0, durations.reduce((sum, seconds) => sum + seconds, 0) - fade * (verified.length - 1)),
      resolution: `${width}x${height}`, fps,
    }
  } catch (error) {
    await fs.promises.rm(outputPath, { force: true }).catch(() => {})
    throw error
  }
}

function partHasAudio(part) {
  return Boolean(part?.has_audio ?? part?.narrated ?? part?.audio_generated)
}

function registerMediaStorageIpc({ ipcMain, dialog, BrowserWindow }) {
  ipcMain.handle('media:save-generated', async (_event, payload = {}) => writeMedia(payload))
  ipcMain.handle('media:join-generated-videos', async (_event, payload = {}) => joinGeneratedVideos(payload))
  ipcMain.handle('media:export-mkv', async (event, payload = {}) => {
    try { return await exportMatroska(payload, { dialog, BrowserWindow, event }) }
    catch (error) { return { success: false, error: error?.message || String(error) } }
  })
}

module.exports = { registerMediaStorageIpc, writeMedia, joinGeneratedVideos, safeFilename, exportMatroska }
