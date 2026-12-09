/**
 * electron/ipc_long_render.cjs — Electron main-process IPC for long-form
 * multi-hour video assembly.
 *
 * Registers handlers the renderer calls via window.yogatikIpc.invoke(...):
 *   long-render:write-part   { path, data }      -> write a part MP4 to disk
 *   long-render:ffmpeg       { args }            -> spawn ffmpeg, stream logs
 *   long-render:cleanup      { paths[] }         -> delete temp part files
 *
 * Import and call registerLongRenderIpc(ipcMain, { tempDir, ffmpegPath })
 * from electron/main.cjs inside app.whenReady(), alongside the other
 * register*Ipc() calls.
 *
 * Why a separate module: the renderer (video render pipeline) runs in the
 * browser sandbox and cannot spawn ffmpeg or write arbitrary files directly.
 * All disk/FFmpeg work happens here in the main process.
 */

const fs = require('fs')
const path = require('path')
const { execFile } = require('child_process')
const { promisify } = require('util')

const execFileAsync = promisify(execFile)

/**
 * @param {import('electron').IpcMain} ipcMain
 * @param {object} opts
 * @param {string} [opts.tempDir='./render_parts'] - working dir for parts/playlists
 * @param {string} [opts.ffmpegPath] - path to ffmpeg binary
 * @param {number} [opts.timeoutMs=86400000] - ffmpeg timeout (24h for 3-hour renders)
 */
function registerLongRenderIpc(ipcMain, { tempDir = './render_parts', ffmpegPath, timeoutMs = 86400000 } = {}) {
  const resolvedTempDir = path.resolve(tempDir)
  const ffmpegName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
  const candidates = [
    process.resourcesPath && path.join(process.resourcesPath, 'ffmpeg', ffmpegName),
    path.join(__dirname, '..', '..', 'ffmpeg_bin', 'ffmpeg-master-latest-win64-gpl', 'bin', ffmpegName),
  ].filter(Boolean)
  const resolvedFfmpeg = ffmpegPath || candidates.find((candidate) => fs.existsSync(candidate)) || 'ffmpeg'

  function resolveTempFilePath(filePath) {
    if (typeof filePath !== 'string' || !filePath.trim()) {
      throw new Error('A render-part path is required.')
    }
    const absolutePath = path.resolve(resolvedTempDir, filePath)
    const relativePath = path.relative(resolvedTempDir, absolutePath)
    if (!relativePath || relativePath === '..' || relativePath.startsWith(`..${path.sep}`) || path.isAbsolute(relativePath)) {
      throw new Error('Render-part paths must stay inside the render workspace.')
    }
    return absolutePath
  }

  fs.mkdirSync(resolvedTempDir, { recursive: true })

  // ── Write a part MP4 (or any binary) to disk ──
  ipcMain.handle('long-render:write-part', async (_event, { path: filePath, data }) => {
    if (!filePath || !data) throw new Error('long-render:write-part requires path and data.')
    const abs = resolveTempFilePath(filePath)
    const dir = path.dirname(abs)
    fs.mkdirSync(dir, { recursive: true })
    const buf = Buffer.from(data)
    fs.writeFileSync(abs, buf)
    return { path: abs, bytes: buf.length }
  })

  // ── Run ffmpeg (stream-copy concat, etc.) ──
  ipcMain.handle('long-render:ffmpeg', async (_event, { args }) => {
    if (!Array.isArray(args) || !args.length) {
      throw new Error('long-render:ffmpeg requires a non-empty args array.')
    }
    try {
      const { stdout, stderr } = await execFileAsync(resolvedFfmpeg, args, {
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
      })
      return { code: 0, stdout: String(stdout), stderr: String(stderr) }
    } catch (err) {
      const message = err.stderr ? String(err.stderr) : String(err.message || err)
      throw new Error(`ffmpeg failed (exit ${err.code}): ${message.slice(0, 3000)}`)
    }
  })

  // ── Clean up temp part files after successful assembly ──
  ipcMain.handle('long-render:cleanup', async (_event, { paths } = {}) => {
    if (!Array.isArray(paths)) return { removed: 0 }
    const safePaths = paths.map(resolveTempFilePath)
    let removed = 0
    for (const p of safePaths) {
      try {
        fs.unlinkSync(p)
        removed++
      } catch {
        // already gone — fine
      }
    }
    return { removed }
  })

  return {
    tempDir: resolvedTempDir,
    ffmpegPath: resolvedFfmpeg,
  }
}

module.exports = { registerLongRenderIpc }
