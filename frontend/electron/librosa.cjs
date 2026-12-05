// Optional local librosa analysis. Audio paths are resolved through Yogatik's
// workspace roots before Python is started; no shell is involved.
const { ipcMain } = require('electron')
const { spawn } = require('child_process')
const path = require('path')
const fs = require('fs')

function runPython(script, audioPath, timeoutMs = 120000) {
  const windows = process.platform === 'win32'
  const command = windows ? 'py' : 'python3'
  const args = windows ? ['-3', script, audioPath] : [script, audioPath]
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = '', stderr = ''
    const timer = setTimeout(() => child.kill(), timeoutMs)
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    child.once('error', error => {
      clearTimeout(timer)
      if (error.code === 'ENOENT') reject(new Error('Python was not found. Install Python 3.10+ and restart Yogatik.'))
      else reject(error)
    })
    child.once('close', code => {
      clearTimeout(timer)
      if (code !== 0) {
        if (/No module named ['"]?librosa/i.test(stderr)) {
          reject(new Error('librosa is not installed in the Python environment Yogatik launched. Install it with `py -3 -m pip install librosa` on Windows or `python3 -m pip install librosa` on macOS/Linux.'))
          return
        }
        reject(new Error((stderr || stdout || `librosa exited with code ${code}`).slice(-1600)))
        return
      }
      try { resolve(JSON.parse(stdout)) }
      catch { reject(new Error('librosa returned invalid analysis data.')) }
    })
  })
}

function registerLibrosaIpc({ resolvePath }) {
  ipcMain.handle('librosa:analyze', async (_event, { path: requestedPath, ctx } = {}) => {
    if (!requestedPath || typeof requestedPath !== 'string') return { success: false, error: 'An audio file path is required.' }
    try {
      const resolved = resolvePath?.(ctx, requestedPath)
      if (!resolved) return { success: false, error: 'Choose an audio file inside a folder granted to Yogatik.' }
      const stat = fs.statSync(resolved)
      if (!stat.isFile()) return { success: false, error: 'The selected audio path is not a file.' }
      if (stat.size > 200 * 1024 * 1024) return { success: false, error: 'Audio files must be 200 MB or smaller.' }
      const data = await runPython(path.join(__dirname, 'librosaAnalyze.py'), resolved)
      return { success: true, ...data }
    } catch (error) {
      return { success: false, error: error?.message || String(error) }
    }
  })
}

module.exports = { registerLibrosaIpc }
