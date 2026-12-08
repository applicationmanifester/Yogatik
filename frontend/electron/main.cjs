// Yogatik — Electron main process (thin orchestrator).
// Wraps the same Vite build as the web app and wires the desktop-native modules:
//   fsBridge   — scoped local-file IPC (mirrors the Tauri commands)
//   cors       — direct provider calls without a browser proxy
//   menu       — native app menu + shortcuts
//   windowState— remember size/position between launches
//   tui        — Terminal UI mode (blessed-based)
//   headless   — Headless automation mode

const { app, BrowserWindow, shell, globalShortcut, ipcMain, desktopCapturer, screen, clipboard, nativeImage, Menu } = require('electron')
const path = require('path')
const os = require('os')
const http = require('http')
const url = require('url')
const { spawn, exec } = require('child_process')
const fs = require('fs')

// Ensure Windows WinGet Links and Yogatik-managed ffmpeg dirs are on PATH so
// terminal:run, mediaStorage, and video workers always discover ffmpeg/ffprobe.
if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
  const extraDirs = [path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links')]
  const yogatikFfmpegDir = path.join(process.env.LOCALAPPDATA, 'Yogatik', 'ffmpeg')
  try {
    if (fs.existsSync(yogatikFfmpegDir)) {
      for (const entry of fs.readdirSync(yogatikFfmpegDir, { withFileTypes: true })) {
        if (entry.isDirectory()) extraDirs.push(path.join(yogatikFfmpegDir, entry.name, 'bin'))
      }
    }
  } catch { /* ignore */ }
  const curPath = process.env.PATH || ''
  const toPrepend = extraDirs.filter(d => fs.existsSync(d) && !curPath.toLowerCase().includes(d.toLowerCase()))
  if (toPrepend.length) process.env.PATH = toPrepend.join(path.delimiter) + path.delimiter + curPath
}

const { registerFsBridge, initJournal, snapshot: fsSnapshot } = require('./fsBridge.cjs')
const { writeFileAtomic } = require('./fsCore.cjs')

// `registerFsBridge()` is invoked inside `app.whenReady()` after `registerRootsIpc()` and `initJournal()`.

let _ollamaReg = null
let _comfyReg = null
let _diffusionReg = null
let _musicReg = null
let _ttsReg = null
let _castReg = null
let _torrentReg = null
let _videoStudioReg = null
let _movieReg = null
let _toolWindowsReg = null

// ── Register optional daemon IPC handlers ───────────────────────────────
// Lazy-loads ComfyUI, Music, and TTS daemon modules and registers their
// ipcMain.handle channels. Uses a getWindow callback so handlers work
// even before mainWindow is created.
function registerDaemonIpc() {
  const comfyReg = getComfyReg()
  if (comfyReg && typeof comfyReg.registerComfyIpc === 'function') {
    comfyReg.registerComfyIpc(() => mainWindow)
  }
  const diffReg = getLocalDiffusionReg()
  if (diffReg && typeof diffReg.registerLocalDiffusionIpc === 'function') {
    diffReg.registerLocalDiffusionIpc(() => mainWindow)
  }
  const musicReg = getMusicReg()
  if (musicReg && typeof musicReg.registerMusicIpc === 'function') {
    musicReg.registerMusicIpc(() => mainWindow)
  }
  const ttsReg = getTtsReg()
  if (ttsReg && typeof ttsReg.registerTtsIpc === 'function') {
    ttsReg.registerTtsIpc(() => mainWindow)
  }
}
// Daemon IPCs (Comfy, LocalDiffusion, Music, TTS) are registered inside app.whenReady() after loadConfig().

// ── Colon-notation IPC handlers for yogatikIpc.invoke(channel, payload) ──
// These mirror the same underlying fs_* operations but accept the renderer
// payload shape { path, content } etc. from ipcBridge.cjs.
ipcMain.handle('fs:writeFile', async (_event, { path: relPath, content }) => {
  if (!relPath || typeof relPath !== 'string') throw new Error('fs:writeFile requires path')
  return writeFileAtomic(relPath, content ?? '')
})

ipcMain.handle('fs:readFile', async (_event, { path: relPath }) => {
  if (!relPath || typeof relPath !== 'string') throw new Error('fs:readFile requires path')
  const { readFileSmart } = require('./fsCore.cjs')
  return readFileSmart(relPath)
})

ipcMain.handle('fs:listDir', async (_event, { dir }) => {
  if (!dir || typeof dir !== 'string') throw new Error('fs:listDir requires dir')
  const { listDir } = require('./fsIndex.cjs')
  return listDir(dir)
})

// ── IPC batching for high-frequency renderer events ──
const ipcBatchQueue = new Map()
let batchTimer = null

function batchIpc(channel, payload) {
  if (!ipcBatchQueue.has(channel)) ipcBatchQueue.set(channel, [])
  ipcBatchQueue.get(channel).push(payload)
  if (!batchTimer) {
    batchTimer = setImmediate(() => {
      batchTimer = null
      const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
      if (!win) {
        ipcBatchQueue.clear()
        return
      }
      for (const [ch, payloads] of ipcBatchQueue.entries()) {
        safeSend(win, ch, payloads)
      }
      ipcBatchQueue.clear()
    })
  }
}

function sendBatched(win, channel, payload) {
  // Bypass batching for large or one-off payloads; batch only rapid ticks
  if (payload && typeof payload === 'object' && payload._batch !== false) {
    batchIpc(channel, payload)
  } else {
    safeSend(win, channel, payload)
  }
}
exports.initJournal = initJournal
const { safeSend, safeWin, alive } = require('./safeWindow.cjs')
const entitlement = require('./entitlement.cjs')
const { registerMediaStorageIpc } = require('./mediaStorage.cjs')
const { registerRootsIpc, rootPathsFor, resolvePath, getTrustState } = require('./roots.cjs')
const { enableProviderCors } = require('./cors.cjs')
const { enableAdBlocker } = require('./adBlocker.cjs')
const { applyCSP, registerDisplayMediaHandler } = require('./security.cjs')
const { buildMenu } = require('./menu.cjs')
const { registerDeepLink, handleSecondInstance } = require('./deepLink.cjs')
const { createTray } = require('./tray.cjs')
const { registerNotifications } = require('./notify.cjs')
const { initAutoUpdate, checkForUpdates } = require('./updater.cjs')
const { startScheduler, stopScheduler, registerSchedulerIPC } = require('./scheduler.cjs')
const { registerSubAgentIPC } = require('./subAgentRunner.cjs')
const { registerCliDriversIpc, killAllCliDrivers } = require('./cliDrivers.cjs')
const { registerHarnessIpc, stopHarnessServer } = require('./harnessServer.cjs')
const { registerLocalGatewayIpc, stopLocalGateway } = require('./localGateway.cjs')
const { registerKeychain } = require('./keychain.cjs')
const { registerClipboard, stopPolling } = require('./clipboardManager.cjs')
const { registerWatcher, stopAllWatchers } = require('./watcher.cjs')
const { registerCodebaseMap } = require('./codebaseMap.cjs')
const { registerPower } = require('./power.cjs')
const { registerDialogs } = require('./dialogs.cjs')
const { registerProcesses } = require('./processes.cjs')
const {
  registerTerminalSession, stopAllTerminals, runBlock: runTerminalBlock,
} = require('./terminalSession.cjs')
const { registerMcpStdio, killAllMcpStdio } = require('./mcpStdio.cjs')
const { registerCompanionInput, invalidateControlRefs } = require('./companionInput.cjs')
const { registerBrowserControl, destroyAllSessions } = require('./browserControl.cjs')
const { registerCompanion, toggle: toggleCompanion, destroy: destroyCompanion, isVisible: isCompanionVisible, sendToCompanion } = require('./companionWindow.cjs')
const { registerBgProcessIpc, killAllBgProcesses } = require('./bgProcesses.cjs')
const { registerGitIpc } = require('./git.cjs')
const { registerFsWatcherIpc, stopAllFsWatchers } = require('./fsWatcher.cjs')
const { registerMcpStdioClientIpc, stopAllMcpStdioClients } = require('./mcpStdioClient.cjs')
const windowState = require('./windowState.cjs')

// ── Optional daemon modules (lazy-loaded on first use) ─────────────────────
// These are NOT required at top level so cold start stays fast and memory
// stays low until the user actually opens a companion window, starts Ollama,
// ComfyUI, music, TTS, cast, torrent, video studio, or tool windows.
// (Registry variables declared near top of file before registerDaemonIpc().)

function getOllamaReg() {
  if (!_ollamaReg) _ollamaReg = require('./ollamaDaemon.cjs')
  return _ollamaReg
}
function getComfyReg() {
  if (!_comfyReg) _comfyReg = require('./comfyDaemon.cjs')
  return _comfyReg
}
function getLocalDiffusionReg() {
  if (!_diffusionReg) _diffusionReg = require('./localDiffusionDaemon.cjs')
  return _diffusionReg
}
function getMusicReg() {
  if (!_musicReg) _musicReg = require('./musicDaemon.cjs')
  return _musicReg
}
function getTtsReg() {
  if (!_ttsReg) _ttsReg = require('./ttsDaemon.cjs')
  return _ttsReg
}
function getCastReg() {
  if (!_castReg) _castReg = require('./castControl.cjs')
  return _castReg
}
function getTorrentReg() {
  if (!_torrentReg) _torrentReg = require('./torrentManager.cjs')
  return _torrentReg
}
function getVideoStudioReg() {
  if (!_videoStudioReg) _videoStudioReg = require('./videoStudioWindow.cjs')
  return _videoStudioReg
}
function getMovieReg() {
  if (!_movieReg) _movieReg = require('./movieBridge.cjs')
  return _movieReg
}
function getToolWindowsReg() {
  if (!_toolWindowsReg) _toolWindowsReg = require('./toolWindows.cjs')
  return _toolWindowsReg
}

const isDev = !app.isPackaged
let mainWindow = null
let tuiWindow = null
let isHeadless = false
let headlessPrompt = null
let headlessModel = null
let headlessCwd = null
let headlessResolve = null
let headlessReject = null

// ── Last-resort crash guard ────────────────────────────────────────────────
//
// Electron's DEFAULT behaviour for an uncaught exception in main is the modal
// "A JavaScript error occurred in the main process" dialog, after which the app
// is dead. There is no recovery path, no log the user can find, and — because
// it fires before or during first paint — it can be the very first thing
// somebody sees after installing.
//
// The class of error that actually reaches here is a TEARDOWN RACE: a timer, an
// autoUpdater event or a watcher flush landing a tick after the window was
// destroyed. Those are harmless by definition — the work they were doing has no
// destination any more — so killing the app over one is strictly wrong.
//
// This is deliberately NOT a blanket "ignore all errors": anything else is
// logged with its stack and rethrown on the next tick so it still surfaces as a
// real crash rather than being silently swallowed.
const TEARDOWN_NOISE = /Object has been destroyed|Render frame was disposed|WebContents .* destroyed|has already been destroyed/i

process.on('uncaughtException', (err) => {
  const msg = String(err?.message || err)
  if (TEARDOWN_NOISE.test(msg)) {
    console.warn('[main] ignored teardown race:', msg)
    return
  }
  console.error('[main] uncaught exception:', err?.stack || msg)
  // Rethrow OUTSIDE this handler so genuine bugs are not hidden by the guard.
  setImmediate(() => { throw err })
})

process.on('unhandledRejection', (reason) => {
  const msg = String(reason?.message || reason)
  if (TEARDOWN_NOISE.test(msg)) return
  console.error('[main] unhandled rejection:', reason?.stack || msg)
})

// ── App Identity ──────────────────────────────────────────────────────────
app.setName('Yogatik')

// Windows needs an explicit AppUserModelID for notifications and taskbar grouping.
// In development, we create a Start Menu shortcut with the AppUserModelId pointing to icon.ico
// so Windows Taskbar renders the Yogatik brand icon instead of the generic electron.exe binary icon.
if (process.platform === 'win32') {
  const appId = 'app.yogatik.desktop'
  app.setAppUserModelId(appId)

  if (process.env.APPDATA) {
    try {
      const startMenuDir = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
      const shortcutPath = path.join(startMenuDir, 'Yogatik.lnk')
      const iconPath = path.join(__dirname, 'icon.ico')
      const exists = fs.existsSync(shortcutPath)
      const op = exists ? 'update' : 'create'

      shell.writeShortcutLink(shortcutPath, op, {
        target: process.execPath,
        ...(app.isPackaged ? {} : { args: `"${path.resolve(__dirname, '..')}"` }),
        appUserModelId: appId,
        icon: app.isPackaged ? process.execPath : iconPath,
        iconIndex: 0,
        description: 'Yogatik AI Workspace',
      })

      // Clean up legacy/stale dev shortcut named "Electron.lnk" so Windows Search shows "Yogatik"
      const legacyShortcut = path.join(startMenuDir, 'Electron.lnk')
      if (fs.existsSync(legacyShortcut)) {
        try {
          const detail = shell.readShortcutLink(legacyShortcut)
          if (detail?.target && (detail.target.includes('Yogatik') || detail.target.includes('electron.exe') || detail.target.includes('AI ChatBot'))) {
            fs.unlinkSync(legacyShortcut)
          }
        } catch {}
      }
    } catch {}
  }
}

// ── Smooth Performance & GPU Hardware Acceleration ─────────────────────────
app.commandLine.appendSwitch('enable-gpu-rasterization')
app.commandLine.appendSwitch('enable-webgl2-compute-context')
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
// Prevent Windows DWM occlusion lag, disable buggy multiplane overlays (MPO) and widget layering stalls
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,HardwareOverlays,WidgetLayering')
app.commandLine.appendSwitch('enable-smooth-scrolling')
app.commandLine.appendSwitch('high-dpi-support', '1')
const videoFeatures = process.platform === 'win32'
  ? 'MediaFoundationVideoDecoder,D3D11VideoDecoder,WebGPU'
  : 'VaapiVideoDecoder,WebGPU'
app.commandLine.appendSwitch('enable-features', videoFeatures)
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=2048')

function createWindow() {
  const state = windowState.restore({ width: 1200, height: 820 })
  // Load the brand icon from the SHIPPED FILE, in dev AND packaged. In a
  // packaged build __dirname is inside app.asar and nativeImage reads .ico
  // from asar archives fine. The old code used process.execPath here on
  // Windows — nativeImage cannot decode an exe, so the icon came back empty,
  // the path string failed Electron's converter too, and the packaged window
  // shipped with NO explicit icon: the taskbar fell back to whatever the
  // shell resolved, often the generic Electron icon.
  const iconPath = path.join(__dirname, process.platform === 'win32' ? 'icon.ico' : 'icon.png')
  let appIcon = nativeImage.createFromPath(iconPath)
  if (appIcon.isEmpty()) {
    const pngPath = path.join(__dirname, 'icon.png')
    const pngIcon = nativeImage.createFromPath(pngPath)
    if (!pngIcon.isEmpty()) appIcon = pngIcon
  }

  mainWindow = new BrowserWindow({
    width: state.width,
    height: state.height,
    x: state.x,
    y: state.y,
    minWidth: 380,
    minHeight: 560,
    show: false,
    paintWhenInitiallyHidden: true,
    icon: appIcon.isEmpty() ? iconPath : appIcon,
    backgroundColor: '#0a0e14',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      spellcheck: false,
      enableWebGL: true,
      hardwareAcceleration: true,
      offscreen: false,
    },
  })

  if (process.platform === 'win32' && !appIcon.isEmpty()) {
    try {
      mainWindow.setIcon(appIcon)
    } catch {}
  }

  // Apply CSP headers
  applyCSP(mainWindow)

  if (state.maximized) mainWindow.maximize()
  windowState.track(mainWindow)

  // `mainWindow` is nulled by the 'closed' handler below, so a window destroyed
  // before it is ready would call .show() on null here.
  mainWindow.once('ready-to-show', () => { safeWin(mainWindow, w => w.show()) })

  const candidateElectronHtml = [
    path.join(__dirname, '..', 'dist-electron', 'index.html'),
    path.join(app.getAppPath(), 'dist-electron', 'index.html'),
  ].find(p => fs.existsSync(p)) || path.join(__dirname, '..', 'dist-electron', 'index.html')

  mainWindow.webContents.once('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    if (validatedURL && validatedURL.startsWith('http://localhost:5173')) {
      console.warn(`[main] Dev server unreachable (${errorDescription}). Falling back to local dist-electron bundle.`)
      mainWindow.loadFile(candidateElectronHtml)
    }
  })

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173').catch(() => {
      mainWindow.loadFile(candidateElectronHtml)
    })
  } else {
    mainWindow.loadFile(candidateElectronHtml)
  }

  // External links open in the user's default browser, not inside the Electron window.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // Route standalone tool popouts (e.g. window.open('...?torrent_downloader=1')) to native Electron tool windows
    const toolMap = [
      ['animation_studio=1', 'animation_studio'],
      ['torrent_downloader=1', 'torrent_downloader'],
      ['media_studio=1', 'media_studio'],
      ['stock_trading=1', 'stock_trading'],
      ['domain_hub=1', 'domain_hub'],
    ]
    for (const [needle, toolId] of toolMap) {
      if (url.includes(needle)) {
        try { getToolWindowsReg().createToolWindow?.(toolId) } catch {}
        return { action: 'deny' }
      }
    }
    if (/^https?:\/\//.test(url)) {
      shell.openExternal(url)
      return { action: 'deny' }
    }
    if (url.startsWith('file://')) {
      const parts = url.split(/[/\\]/).filter(Boolean)
      const lastPart = parts[parts.length - 1] || ''
      const cleanPath = lastPart.replace(/\.html$/i, '')
      shell.openExternal(`https://yogatik.web.app/${cleanPath}`)
      return { action: 'deny' }
    }
    return { action: 'deny' }
  })

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (/^https?:/.test(url) && !url.startsWith('http://localhost:5173')) {
      event.preventDefault()
      shell.openExternal(url)
    } else if (url.startsWith('file://') && !url.includes('index.html')) {
      event.preventDefault()
      const parts = url.split(/[/\\]/).filter(Boolean)
      const lastPart = parts[parts.length - 1] || ''
      const cleanPath = lastPart.replace(/\.html$/i, '')
      shell.openExternal(`https://yogatik.web.app/${cleanPath}`)
    }
  })

  // Closing hides to the tray (background) instead of quitting; real quit sets
  // app.isQuitting (tray menu / Cmd+Q).
  mainWindow.on('close', (e) => {
    if (!app.isQuitting) { e.preventDefault(); safeWin(mainWindow, w => w.hide()) }
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  // ── Register ComfyUI IPC handlers ──
  try { getComfyReg().registerComfyIpc(mainWindow) } catch {}

  // The native menu has no chat context, so it shows the global default folder.
  buildMenu(mainWindow, {
    getRoot: () => rootPathsFor({})[0] || null,
    onCheckUpdates: () => checkForUpdates(() => mainWindow),
  })
}

// Single instance: focus the existing window on a second launch.
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', (_e, argv) => {
    // A yogatik:// link launched this second process; the URL is in its argv.
    // Without this the link only ever works on macOS.
    try { handleSecondInstance(argv) } catch { /* still focus the window below */ }
    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore()
        mainWindow.show()
        mainWindow.focus()
      } else {
        createWindow()
      }
    } catch {
      createWindow()
    }
  })

  const getWindow = () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null)

  let searchSidecar = null
  let searchPort = null

  function startSearchSidecar() {
    const binName = process.platform === 'win32' ? 'search-sidecar.exe' : 'search-sidecar'
    const binPath = path.join(process.resourcesPath, binName)

    return new Promise((resolve, reject) => {
      const child = spawn(binPath, ['--port=0'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })

      let output = ''
      child.stdout.on('data', (data) => {
        output += data.toString()
        const match = output.match(/PORT=(\d+)/)
        if (match) {
          searchPort = parseInt(match[1], 10)
          log(`Search sidecar started on port ${searchPort}`)
          resolve()
        }
      })

      child.stderr.on('data', (data) => {
        log(`[search-sidecar] ${data}`)
      })

      child.on('error', (err) => {
        log(`Failed to start search sidecar: ${err.message}`)
        reject(err)
      })

      child.on('exit', (code) => {
        if (searchSidecar === child) {
          searchSidecar = null
          searchPort = null
          log(`Search sidecar exited with code ${code}`)
        }
      })

      searchSidecar = child

      // Timeout after 10 seconds
      setTimeout(() => {
        if (!searchPort) {
          child.kill()
          reject(new Error('Search sidecar startup timeout'))
        }
      }, 10000)
    })
  }

  function log(msg) {
    console.log(`[main] ${msg}`)
  }

  app.whenReady().then(async () => {
    // Parse command line args for headless/TUI mode
    const argv = process.argv.slice(1)
    isHeadless = argv.includes('--headless') || argv.includes('--headless=new')
    const isTUI = argv.includes('--tui')
    
    if (isHeadless) {
      // Headless mode: parse args and run without UI
      const promptIdx = argv.findIndex(a => a.startsWith('--prompt='))
      const modelIdx = argv.findIndex(a => a.startsWith('--model='))
      const cwdIdx = argv.findIndex(a => a.startsWith('--cwd='))
      
      headlessPrompt = promptIdx >= 0 ? argv[promptIdx].split('=')[1] : ''
      headlessModel = modelIdx >= 0 ? argv[modelIdx].split('=')[1] : ''
      headlessCwd = cwdIdx >= 0 ? argv[cwdIdx].split('=')[1] : process.cwd()
      
      // Disable GPU for headless
      app.commandLine.appendSwitch('disable-gpu')
      app.commandLine.appendSwitch('headless', 'new')
      
      // Create a minimal window for IPC
      mainWindow = new BrowserWindow({
        show: false,
        webPreferences: {
          preload: path.join(__dirname, 'preload.cjs'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: false,
          backgroundThrottling: false
        }
      })
      
      if (isDev) {
        await mainWindow.loadURL('http://localhost:5173')
      } else {
        await mainWindow.loadFile(path.join(__dirname, '..', 'dist-electron', 'index.html'))
      }
      
      // Wait for load then execute headless prompt
      await new Promise(resolve => mainWindow.webContents.once('did-finish-load', resolve))
      
      // Send the prompt via the existing event system
      if (headlessPrompt) {
        mainWindow.webContents.executeJavaScript(`
          window.dispatchEvent(new CustomEvent('yogatik:submit-prompt', {
            detail: { prompt: ${JSON.stringify(headlessPrompt)} }
          }))
        `)
      }
      
      // Set up headless result capture
      ipcMain.once('headless:result', (_, result) => {
        console.log(result)
        app.exit(0)
      })
      
      ipcMain.once('headless:error', (_, error) => {
        console.error(error)
        app.exit(1)
      })
      
      // Timeout after 5 minutes
      setTimeout(() => {
        console.error('Headless execution timeout')
        app.exit(1)
      }, 300000)
      
      return // Skip normal window creation
    }
    
    if (isTUI) {
      // TUI mode: launch the blessed-based TUI
      require('./tui.cjs')
      return // Skip normal window creation
    }

    enableProviderCors()
    enableAdBlocker(require('electron').session.defaultSession)
    registerDisplayMediaHandler()

    // ── The gate goes FIRST, before any handler exists ──────────────────────
    // installGate wraps ipcMain.handle itself, so every channel registered
    // after this line is checked by name and an unclassified one fails closed.
    // Register anything above it and that handler is permanently ungated — and
    // the first things registered here are the FILE handlers. In a `personal`
    // build installGate is a no-op and no wrapper exists at all.
    entitlement.load(app.getPath('userData'))
    entitlement.installGate(ipcMain)
    entitlement.registerEntitlementIpc(ipcMain, { shell })
    registerMediaStorageIpc({ ipcMain })

    registerDeepLink({ getWindow })

    // Roots first: it loads the state fsBridge resolves every path against.
    registerRootsIpc({ getWindow })
    // Undo journal for file mutations; lives beside the roots registry.
    initJournal(path.join(app.getPath('userData'), 'yogatik-journal'))
    registerFsBridge()
    // Dev loop: background processes + hooks, git, file watching. All scoped to
    // the calling chat's bound roots by the same resolver the fs tools use.
    // ── The window comes FIRST ───────────────────────────────────────────────
    // Everything below this line registers IPC the RENDERER calls, and the
    // renderer cannot call anything until it has loaded — several hundred
    // milliseconds away. Doing all of it before createWindow() simply delayed
    // the window by the sum of its parts for no benefit whatsoever.
    //
    // Only the handlers the first paint genuinely depends on stay above:
    // roots (which fsBridge resolves every path against), the journal, and the
    // fs bridge itself, because the workspace chip reads them on mount.
    createWindow()
    applyCSP(mainWindow)

    // Register dedicated tool windows and BitTorrent IPC immediately so pop-outs
    // (Torrent Downloader, Media Studio, Trading Terminal, Domain Hub) and torrent:*
    // handlers are always ready before any window loads.
    const safeReg = (name, fn) => {
      try { fn() } catch (err) { log(`${name} registration error: ${err?.message || err}`) }
    }
    safeReg('ToolWindows', () => getToolWindowsReg().registerToolWindowsIpc?.({ dev: isDev, getMainWindow: getWindow }))
    safeReg('Torrent', () => getTorrentReg().registerTorrentIpc?.(getWindow))

    // Registered on the next turn of the loop, so the window is already on
    // screen and painting while these run. They land long before the renderer
    // finishes loading its own bundle, which is what makes this safe.
    setImmediate(() => {
      safeReg('BgProcess', () => registerBgProcessIpc({ rootPathsFor, resolvePath, getTrustState }))
      // snapshot: a destructive git operation journals the working tree first,
      // which is the only thing that makes discard/reset recoverable at all.
      safeReg('Git', () => registerGitIpc({ rootPathsFor, snapshot: fsSnapshot }))
      safeReg('FsWatcher', () => registerFsWatcherIpc({ rootPathsFor }))
      // Not on the first-paint path (unlike roots/journal/fsBridge above): a
      // map is built lazily on the model's first codebase_map call, never on
      // window boot.
      safeReg('CodebaseMap', () => registerCodebaseMap())
      safeReg('McpStdioClient', () => registerMcpStdioClientIpc())
      safeReg('Notifications', () => registerNotifications(getWindow))
      safeReg('Scheduler', () => registerSchedulerIPC({ getWindow }))
      safeReg('SubAgent', () => registerSubAgentIPC())
      safeReg('CliDrivers', () => registerCliDriversIpc(getWindow))
      safeReg('Harness', () => registerHarnessIpc(getWindow))
      safeReg('LocalGateway', () => registerLocalGatewayIpc())
      // Desktop-only capability modules (safeStorage vault, clipboard history,
      // file watcher, power/idle, native dialogs, process manager, PTY).
      safeReg('Keychain', () => registerKeychain())
      safeReg('Clipboard', () => registerClipboard(getWindow))
      safeReg('Watcher', () => registerWatcher(getWindow))
      safeReg('Power', () => registerPower(getWindow, { pauseScheduler: stopScheduler, resumeScheduler: startScheduler }))
      safeReg('Dialogs', () => registerDialogs(getWindow))
      safeReg('Processes', () => registerProcesses())
      safeReg('TerminalSession', () => registerTerminalSession(getWindow))
      safeReg('McpStdio', () => registerMcpStdio())
      safeReg('Librosa', () => require('./librosa.cjs').registerLibrosaIpc({ resolvePath, rootPathsFor }))
      safeReg('CompanionInput', () => registerCompanionInput())
      safeReg('BrowserControl', () => registerBrowserControl(getWindow))
      safeReg('Companion', () => registerCompanion({ dev: isDev }))
      safeReg('StartScheduler', () => startScheduler())
      safeReg('Tray', () => createTray(getWindow, { onToggleCompanion: toggleCompanion }))
      safeReg('AutoUpdate', () => initAutoUpdate(getWindow))
      safeReg('Ollama', () => getOllamaReg().registerOllamaIpc?.(getWindow))
      safeReg('Comfy', () => { const m = getComfyReg(); m.loadConfig?.(app.getPath('userData')); m.registerComfyIpc?.(getWindow) })
      safeReg('LocalDiffusion', () => { const m = getLocalDiffusionReg(); m.loadConfig?.(app.getPath('userData')); m.registerLocalDiffusionIpc?.(getWindow) })
      safeReg('Music', () => { const m = getMusicReg(); m.loadConfig?.(app.getPath('userData')); m.registerMusicIpc?.(getWindow) })
      safeReg('Tts', () => { const m = getTtsReg(); m.loadConfig?.(app.getPath('userData')); m.registerTtsIpc?.(getWindow) })
      safeReg('Cast', () => getCastReg().registerCastIpc?.())
      safeReg('VideoStudio', () => getVideoStudioReg().registerVideoStudioIpc?.({ dev: isDev, getMainWindow: getWindow }))
      safeReg('Movie', () => getMovieReg().registerMovieIpc?.(getWindow))
    })

    // Start the local search sidecar WITHOUT awaiting it.
    //
    // Every ipcMain.handle below this point sat behind that await, so a slow or
    // hanging sidecar left desktop:getSystemInfo and the window controls
    // unregistered for as long as it took — the renderer would call them and
    // get "no handler" for a reason that had nothing to do with them. Nothing
    // here depends on the sidecar being up.
    startSearchSidecar().catch((err) => log(`Search sidecar unavailable: ${err.message}`))

    // Desktop system info & window controls
    ipcMain.handle('desktop:isAlwaysOnTop', () => {
      return safeWin(mainWindow, w => w.isAlwaysOnTop()) || false
    })

    ipcMain.handle('desktop:toggleAlwaysOnTop', (_, flag) => {
      if (!mainWindow || mainWindow.isDestroyed()) return false
      const current = mainWindow.isAlwaysOnTop()
      const next = flag !== undefined ? Boolean(flag) : !current
      mainWindow.setAlwaysOnTop(next)
      safeSend(mainWindow, 'menu', { type: 'always-on-top-changed', value: next })
      return next
    })

    ipcMain.handle('desktop:getSystemInfo', () => {
      return {
        platform: process.platform,
        arch: process.arch,
        cpus: os.cpus()?.length || 1,
        cpuModel: os.cpus()?.[0]?.model || 'Unknown CPU',
        totalMemory: os.totalmem(),
        freeMemory: os.freemem(),
        uptime: os.uptime(),
        electronVersion: process.versions.electron,
        chromeVersion: process.versions.chrome,
        nodeVersion: process.versions.node,
      }
    })

    ipcMain.handle('desktop:showItemInFolder', async (_, p) => {
      if (typeof p !== 'string' || !p) return false
      shell.showItemInFolder(path.normalize(p))
      return true
    })

    ipcMain.handle('desktop:openPath', async (_, p) => {
      if (typeof p !== 'string' || !p) return false
      await shell.openPath(path.normalize(p))
      return true
    })

    ipcMain.handle('desktop:openVlc', async (_, targetPath) => {
      if (!targetPath) return { success: false, error: 'No path provided' }
      const fs = require('fs')

// Ensure Windows WinGet Links and Yogatik-managed ffmpeg dirs are on PATH so
// terminal:run, mediaStorage, and video workers always discover ffmpeg/ffprobe.
if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
  const extraDirs = [path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links')]
  const yogatikFfmpegDir = path.join(process.env.LOCALAPPDATA, 'Yogatik', 'ffmpeg')
  try {
    if (fs.existsSync(yogatikFfmpegDir)) {
      for (const entry of fs.readdirSync(yogatikFfmpegDir, { withFileTypes: true })) {
        if (entry.isDirectory()) extraDirs.push(path.join(yogatikFfmpegDir, entry.name, 'bin'))
      }
    }
  } catch { /* ignore */ }
  const curPath = process.env.PATH || ''
  const toPrepend = extraDirs.filter(d => fs.existsSync(d) && !curPath.toLowerCase().includes(d.toLowerCase()))
  if (toPrepend.length) process.env.PATH = toPrepend.join(path.delimiter) + path.delimiter + curPath
}
      const norm = path.normalize(targetPath)
      const isWin = process.platform === 'win32'
      const isMac = process.platform === 'darwin'

      const candidatePaths = []
      if (isWin) {
        candidatePaths.push(
          'C:\\Program Files\\VideoLAN\\VLC\\vlc.exe',
          'C:\\Program Files (x86)\\VideoLAN\\VLC\\vlc.exe'
        )
      } else if (isMac) {
        candidatePaths.push('/Applications/VLC.app/Contents/MacOS/VLC')
      } else {
        candidatePaths.push('/usr/bin/vlc', '/usr/local/bin/vlc')
      }

      let vlcExe = candidatePaths.find(p => {
        try { return fs.existsSync(p) } catch { return false }
      })

      if (vlcExe) {
        try {
          spawn(vlcExe, [norm], { detached: true, stdio: 'ignore' }).unref()
          return { success: true, player: 'vlc', path: vlcExe }
        } catch (e) {
          console.warn('[VLC] Failed to spawn VLC executable directly:', e)
        }
      }

      try {
        const proc = spawn('vlc', [norm], { detached: true, stdio: 'ignore' })
        proc.on('error', async () => {
          await shell.openPath(norm)
        })
        proc.unref()
        return { success: true, player: 'vlc-path' }
      } catch {
        await shell.openPath(norm)
        return { success: true, player: 'system-default' }
      }
    })

    ipcMain.handle('desktop:openExternal', async (_, url) => {
      if (!url) return false
      try {
        if (/^https?:/.test(url)) {
          await shell.openExternal(url)
          return true
        }
      } catch { /* ignore */ }
      return false
    })

    ipcMain.handle('desktop:eval-js', async (_, { code, timeoutMs = 5000 }) => {
      if (!code || typeof code !== 'string') return { success: false, error: 'No code provided' }
      const vm = require('vm')
      const logs = []
      const customConsole = {
        log: (...args) => logs.push(args.map(a => typeof a === 'object' ? JSON.stringify(a, null, 2) : String(a)).join(' ')),
        info: (...args) => logs.push(args.map(a => typeof a === 'object' ? JSON.stringify(a, null, 2) : String(a)).join(' ')),
        warn: (...args) => logs.push('[WARN] ' + args.map(a => typeof a === 'object' ? JSON.stringify(a, null, 2) : String(a)).join(' ')),
        error: (...args) => logs.push('[ERROR] ' + args.map(a => typeof a === 'object' ? JSON.stringify(a, null, 2) : String(a)).join(' ')),
      }
      const sandbox = {
        console: customConsole,
        setTimeout, clearTimeout, setInterval, clearInterval,
        URL, URLSearchParams,
        Math, JSON,
      }
      const context = vm.createContext(sandbox)
      const wrappedCode = `(async () => {\n${code}\n})()`
      try {
        const script = new vm.Script(wrappedCode)
        const promise = script.runInContext(context, { timeout: Math.min(Math.max(250, Number(timeoutMs) || 5000), 30000) })
        const result = await promise
        const out = logs.join('\n').trim()
        return {
          success: true,
          result: result !== undefined ? (typeof result === 'object' ? JSON.stringify(result, null, 2) : result) : out,
          logs,
          output: out,
        }
      } catch (err) {
        return {
          success: false,
          error: err && (err.stack || err.message) ? String(err.stack || err.message) : String(err),
          logs,
        }
      }
    })

    // Portable config: load .yogatik/config.json from working directory
    ipcMain.handle('yogatik:loadConfig', async (_, { cwd = process.cwd() } = {}) => {
      const configPath = path.join(cwd, '.yogatik', 'config.json')
      if (fs.existsSync(configPath)) {
        try {
          return JSON.parse(fs.readFileSync(configPath, 'utf-8'))
        } catch (err) {
          return { error: `Failed to parse config: ${err.message}` }
        }
      }
      return null
    })

    ipcMain.handle('yogatik:saveConfig', async (_, { config, cwd = process.cwd() }) => {
      const configDir = path.join(cwd, '.yogatik')
      if (!fs.existsSync(configDir)) {
        fs.mkdirSync(configDir, { recursive: true })
      }
      const configPath = path.join(configDir, 'config.json')
      try {
        fs.writeFileSync(configPath, JSON.stringify(config, null, 2))
        return { success: true }
      } catch (err) {
        return { success: false, error: err.message }
      }
    })

    // Headless mode result handlers (renderer -> main)
    ipcMain.on('headless:result', (_, result) => {
      if (headlessResolve) headlessResolve(result)
    })

    ipcMain.on('headless:error', (_, error) => {
      if (headlessReject) headlessReject(new Error(error))
    })

    // TUI mode streaming handlers (renderer -> main -> TUI)
    ipcMain.on('tui:stream-token', (_, token) => {
      // Forward to TUI process if running
      if (tuiWindow) {
        safeSend(tuiWindow, 'tui-stream-token', token)
      }
    })

    ipcMain.on('tui:stream-done', (_, content) => {
      if (tuiWindow) {
        safeSend(tuiWindow, 'tui-stream-done', content)
      }
    })

    ipcMain.on('tui:stream-error', (_, error) => {
      if (tuiWindow) {
        safeSend(tuiWindow, 'tui-stream-error', error)
      }
    })

    // IPC for local search
    ipcMain.handle('local-search', async (_, query, options = {}) => {
      if (typeof query !== 'string' || !query.trim()) {
        throw new Error('Search query must be a non-empty string')
      }
      const opts = options && typeof options === 'object' ? options : {}
      if (!searchPort) {
        throw new Error('Search sidecar not running')
      }
      const params = new URLSearchParams({
        q: query,
        count: String(Number(opts.count) || 8),
        recency: typeof opts.recency === 'string' ? opts.recency : 'any',
        engines: typeof opts.engines === 'string' ? opts.engines : 'all',
      })
      if (typeof opts.site === 'string' && opts.site) params.set('site', opts.site)

      const resp = await fetch(`http://127.0.0.1:${searchPort}/search?${params}`)
      if (!resp.ok) throw new Error(`Search failed: ${resp.status}`)
      return resp.json()
    })

    // Native Rust accelerator sidecar (yogatik-accel)
    const rustAccel = require('./services/rustAccel.cjs')
    ipcMain.handle('rust:status', () => ({ available: rustAccel.isAvailable() }))
    ipcMain.handle('rust:tokens', (_, text) =>
      rustAccel.sendCommand(`TOKENS ${String(text || '').replace(/[\r\n]+/g, ' ')}`))
    ipcMain.handle('rust:route', (_, query, hasVisual) =>
      rustAccel.sendCommand(`ROUTE ${hasVisual ? '1' : '0'} ${String(query || '').replace(/[\r\n]+/g, ' ')}`))
    ipcMain.handle('rust:audio', (_, samples, sampleRate = 16000) => {
      const list = Array.isArray(samples) ? samples.join(',') : ''
      return rustAccel.sendCommand(`AUDIO ${Number(sampleRate) || 16000} ${list}`)
    })
    ipcMain.handle('rust:dhash', (_, luma, prevHex = '0') => {
      const list = Array.isArray(luma) ? luma.join(',') : ''
      return rustAccel.sendCommand(`DHASH ${String(prevHex || '0')} ${list}`)
    })
    ipcMain.handle('rust:topk', (_, queryVec, docVecs, k = 5) => {
      const q = Array.isArray(queryVec) ? queryVec.join(',') : ''
      const docs = Array.isArray(docVecs) ? docVecs.map(v => (Array.isArray(v) ? v.join(',') : '')).join(';') : ''
      return rustAccel.sendCommand(`TOPK ${Number(k) || 5} ${q}|${docs}`)
    })

    // The AGENT's shell. It goes through the SAME per-chat timeline the human's
    // terminal drawer renders, so every command the model runs is watchable and
    // interruptible as it happens. Before this it collected stdout and stderr
    // and forwarded none of it until the process closed — a 30-second command
    // was a spinner and then a card, and anything run before the panel was
    // opened was invisible forever.
    ipcMain.handle('terminal:exec', async (_e, { ctx, command, cwd, timeout = 300000, env: extraEnv, shell } = {}) => {
      const block = await runTerminalBlock({
        ctx, command, cwd, timeout, env: extraEnv, author: 'agent', shell,
      })
      return {
        // A non-zero exit code is a RESULT, not a tool failure. Only "never
        // started" is an error — otherwise a missing folder, a bad cwd and a
        // failing test all print as "terminal_run: Unknown error".
        success: block.status === 'exited' && block.exitCode === 0,
        exitCode: block.exitCode,
        stdout: block.output || '',
        stderr: '',
        shell: block.shell,
        killed: block.status === 'killed',
        blockId: block.id,
        durationMs: block.durationMs,
        ...(block.error ? { error: block.error } : {}),
        ...(block.status === 'killed'
          ? { note: `Timed out after ${timeout}ms and was killed. Use proc_start for long-running commands.` }
          : {}),
      }
    })

    // ─── AI Companion & Screen-Watcher IPC Handlers ───────────────────────────
    let preCompanionBounds = null
    let isCompanionActive = false

    // 1. Capture primary screen or target window for vision AI analysis
    ipcMain.handle('desktop:captureScreen', async () => {
      try {
        const sources = await desktopCapturer.getSources({
          types: ['screen', 'window'],
          thumbnailSize: { width: 1920, height: 1080 },
        })
        const primaryDisplay = screen.getPrimaryDisplay()
        const primaryPrefix = `screen:${primaryDisplay?.id}`
        const primary = sources.find(s => s.id === primaryPrefix || s.id.startsWith(`${primaryPrefix}:`))
          || sources.find(s => s.id.startsWith('screen:'))
          || sources[0]
        if (!primary) return { success: false, error: 'No screen source found' }
        const sourceDisplayId = /^screen:(\d+)(?::|$)/.exec(primary.id)?.[1]
        const display = screen.getAllDisplays().find(d => String(d.id) === sourceDisplayId) || primaryDisplay
        const scaleFactor = display?.scaleFactor || 1
        const dataUrl = primary.thumbnail.toDataURL('image/jpeg', 85)
        return {
          success: true,
          name: primary.name,
          dataUrl,
          width: primary.thumbnail.getSize().width,
          height: primary.thumbnail.getSize().height,
          // computer_control coordinates are mapped from this screenshot's
          // thumbnail pixels to the primary display's physical pixel space.
          displayWidth: Math.round((display?.size?.width || 0) * scaleFactor),
          displayHeight: Math.round((display?.size?.height || 0) * scaleFactor),
          displayOriginX: Math.round((display?.bounds?.x || 0) * scaleFactor),
          displayOriginY: Math.round((display?.bounds?.y || 0) * scaleFactor),
          capturedAt: Date.now(),
        }
      } catch (err) {
        return { success: false, error: err.message }
      }
    })

    // 1b. SnapShot Active Window (captures foreground window screenshot + app/title context for composer chip)
    async function captureWindowSnapshot() {
      let winMeta = { appName: 'Desktop', title: 'Active Window', processId: null }
      if (process.platform === 'win32') {
        try {
          winMeta = await new Promise((resolve) => {
            const psScript = `
              $sig = '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int count); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);'
              Add-Type -MemberDefinition $sig -Name "SnapWin32" -Namespace "Win32" -ErrorAction SilentlyContinue
              $h = [Win32.SnapWin32]::GetForegroundWindow()
              $sb = New-Object System.Text.StringBuilder 256
              [void][Win32.SnapWin32]::GetWindowText($h, $sb, 256)
              $p = 0
              [void][Win32.SnapWin32]::GetWindowThreadProcessId($h, [ref]$p)
              $pr = Get-Process -Id $p -ErrorAction SilentlyContinue
              @{ appName = ($pr.ProcessName ?? 'Desktop'); title = $sb.ToString(); processId = $p } | ConvertTo-Json -Compress
            `
            exec(`powershell -NoProfile -Command "${psScript.replace(/"/g, '\\"')}"`, { windowsHide: true, timeout: 2500 }, (err, stdout) => {
              if (!err && stdout) {
                try { return resolve(JSON.parse(stdout.trim())) } catch {}
              }
              resolve(winMeta)
            })
          })
        } catch {}
      }
      const sources = await desktopCapturer.getSources({
        types: ['window', 'screen'],
        thumbnailSize: { width: 1440, height: 900 },
      })
      const match = (winMeta.title && sources.find(s => s.id.startsWith('window:') && s.name && s.name.includes(winMeta.title.slice(0, 24))))
        || sources.find(s => s.id.startsWith('window:') && !/^Yogatik/i.test(s.name || ''))
        || sources.find(s => s.id.startsWith('screen:'))
        || sources[0]
      if (!match) return { success: false, error: 'No window or screen source found' }
      return {
        success: true,
        appName: winMeta.appName || 'Desktop',
        windowTitle: winMeta.title || match.name || 'Window',
        sourceName: match.name,
        dataUrl: match.thumbnail.toDataURL('image/jpeg', 85),
        capturedAt: Date.now(),
      }
    }

    ipcMain.handle('desktop:snapshotWindow', async () => {
      try { return await captureWindowSnapshot() } catch (err) { return { success: false, error: err.message } }
    })

    // 2. Query the active foreground application & window title (Windows OS)
    ipcMain.handle('desktop:getActiveWindow', async () => {
      if (process.platform !== 'win32') {
        return { success: true, appName: 'Desktop App', title: 'Active Window' }
      }
      return new Promise((resolve) => {
        // PowerShell command to query the active foreground window
        const psScript = `
          $sig = @'
            [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
            [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int count);
            [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
'@
          Add-Type -MemberDefinition $sig -Name "Win32Util" -Namespace "Win32" -ErrorAction SilentlyContinue
          $hwnd = [Win32.Win32Util]::GetForegroundWindow()
          $sb = New-Object System.Text.StringBuilder 256
          [void][Win32.Win32Util]::GetWindowText($hwnd, $sb, 256)
          $pidVal = 0
          [void][Win32.Win32Util]::GetWindowThreadProcessId($hwnd, [ref]$pidVal)
          $proc = Get-Process -Id $pidVal -ErrorAction SilentlyContinue
          [PSCustomObject]@{
            appName = if ($proc) { $proc.ProcessName } else { "Unknown" }
            title   = $sb.ToString()
            pid     = $pidVal
          } | ConvertTo-Json -Compress
        `
        exec(`powershell -NoProfile -NonInteractive -Command "${psScript.replace(/\r?\n/g, ' ')}"`, { timeout: 3000, windowsHide: true }, (err, stdout) => {
          if (err || !stdout.trim()) {
            resolve({ success: true, appName: 'External Application', title: 'Active Window' })
            return
          }
          try {
            const data = JSON.parse(stdout.trim())
            resolve({ success: true, appName: data.appName || 'Application', title: data.title || '', pid: data.pid })
          } catch {
            resolve({ success: true, appName: 'External App', title: stdout.trim() })
          }
        })
      })
    })

    // 3. Toggle Always-on-Top Floating Companion Mode (compact overlay widget)
    ipcMain.handle('desktop:setCompanionMode', async (_, enable) => {
      if (!mainWindow || mainWindow.isDestroyed()) return false
      const next = enable !== undefined ? Boolean(enable) : !isCompanionActive
      if (next && !isCompanionActive) {
        preCompanionBounds = mainWindow.getBounds()
        isCompanionActive = true
        const primary = screen.getPrimaryDisplay()
        const workArea = primary.workArea
        const compWidth = 380
        const compHeight = 600
        mainWindow.setAlwaysOnTop(true, 'floating')
        mainWindow.setBounds({
          x: Math.round(workArea.x + workArea.width - compWidth - 20),
          y: Math.round(workArea.y + workArea.height - compHeight - 20),
          width: compWidth,
          height: compHeight,
        })
      } else if (!next && isCompanionActive) {
        isCompanionActive = false
        mainWindow.setAlwaysOnTop(false)
        if (preCompanionBounds) {
          mainWindow.setBounds(preCompanionBounds)
        } else {
          mainWindow.setSize(1200, 820)
          mainWindow.center()
        }
      }
      safeSend(mainWindow, 'companion-mode-changed', isCompanionActive)
      return isCompanionActive
    })

    // 4. Perform synthetic action in target window or desktop (type, hotkey, open, clipboard)
    ipcMain.handle('desktop:executeAction', async (_, action) => {
      const { type, text, keys, targetUrl, targetApp } = action || {}
      const { execFile } = require('child_process')
      invalidateControlRefs()
      const sendKeys = (value) => new Promise((resolve) => {
        execFile(
          'powershell',
          ['-NoProfile', '-NonInteractive', '-Command', 'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait($env:YOGATIK_SENDKEYS_TEXT)'],
          {
            windowsHide: true,
            timeout: 15000,
            env: { ...process.env, YOGATIK_SENDKEYS_TEXT: value },
          },
          (err) => resolve(err
            ? { success: false, error: err.message || 'Windows input dispatch failed.' }
            : { success: true }),
        )
      })
      try {
        if (type === 'type' && typeof text === 'string' && text.length > 0) {
          // Send keystrokes via Windows Forms SendKeys without shell interpolation
          const escaped = text.replace(/[{}+^%~()]/g, '{$&}')
          const result = await sendKeys(escaped)
          return { ...result, action: 'type', ...(result.success ? { text } : {}) }
        }
        if (type === 'hotkey' && typeof keys === 'string' && /^[a-zA-Z0-9+^%~{}() ]{1,64}$/.test(keys)) {
          const result = await sendKeys(keys)
          return { ...result, action: 'hotkey', ...(result.success ? { keys } : {}) }
        }
        if (type === 'clipboard' && typeof text === 'string' && text.length > 0) {
          clipboard.writeText(text)
          return { success: true, action: 'clipboard', length: text.length }
        }
        if (type === 'launch' && (targetUrl || targetApp)) {
          if (targetUrl) {
            const parsed = new URL(String(targetUrl))
            if (!['http:', 'https:'].includes(parsed.protocol)) {
              return { success: false, error: `Disallowed URL protocol: ${parsed.protocol}` }
            }
            await shell.openExternal(parsed.toString())
          } else if (targetApp) {
            await shell.openPath(String(targetApp))
          }
          return { success: true, action: 'launch', target: targetUrl || targetApp }
        }
        return { success: false, error: `Unsupported action type: ${type}` }
      } catch (e) {
        return { success: false, error: e.message }
      }
    })

    // ─── Native Google OAuth Desktop Bridge ─────────────────────────────────
    ipcMain.handle('auth:google-desktop', async () => {
      return new Promise((resolve) => {
        let server = null
        let timeoutTimer = null

        const cleanup = () => {
          if (timeoutTimer) clearTimeout(timeoutTimer)
          if (server) {
            try { server.close() } catch {}
            server = null
          }
        }

        server = http.createServer((req, res) => {
          try {
            const reqUrl = url.parse(req.url, true)
            if (reqUrl.pathname === '/callback') {
              const rawData = reqUrl.query.data
              if (rawData) {
                const parsed = JSON.parse(rawData)
                res.writeHead(200, {
                  'Content-Type': 'text/html; charset=utf-8',
                  'Access-Control-Allow-Origin': '*',
                })
                res.end(`<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Signed in to Yogatik Desktop</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #0a0e14; color: #f0f4f8; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
    .box { background: #121820; border: 1px solid #1e2632; border-radius: 16px; padding: 40px; text-align: center; max-width: 440px; box-shadow: 0 10px 30px rgba(0,0,0,0.5); }
    h1 { color: #ff6b35; font-size: 22px; margin-bottom: 12px; }
    p { color: #8892b0; font-size: 14px; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="box">
    <h1>✨ Signed in successfully!</h1>
    <p>You are now authenticated in Yogatik Desktop. You can close this browser tab and return to the application.</p>
  </div>
</body>
</html>`)
                cleanup()
                try {
                  if (mainWindow && !mainWindow.isDestroyed()) {
                    if (mainWindow.isMinimized()) mainWindow.restore()
                    mainWindow.show()
                    mainWindow.focus()
                  }
                } catch {}
                resolve({ success: true, user: parsed, idToken: parsed.idToken, googleIdToken: parsed.googleIdToken || null })
                return
              }
            }
            res.writeHead(400, { 'Content-Type': 'text/plain' })
            res.end('Bad Request')
          } catch (err) {
            res.writeHead(500, { 'Content-Type': 'text/plain' })
            res.end('Internal Error: ' + err.message)
            cleanup()
            resolve({ success: false, error: err.message })
          }
        })

        // Listen on random available port
        server.listen(0, '127.0.0.1', () => {
          const port = server.address().port
          const callbackUrl = `http://127.0.0.1:${port}/callback`
          const targetAuthUrl = `https://yogatik.web.app/auth-desktop.html?callback=${encodeURIComponent(callbackUrl)}`
          shell.openExternal(targetAuthUrl)

          // 2 minute timeout
          timeoutTimer = setTimeout(() => {
            cleanup()
            resolve({ success: false, error: 'Sign-in timed out. Please try again.' })
          }, 120_000)
        })

        server.on('error', (err) => {
          cleanup()
          resolve({ success: false, error: err.message })
        })
      })
    })

    // Global show/focus hotkey (works even when the window is hidden to tray).
    globalShortcut.register('CommandOrControl+Shift+Y', () => {
      try {
        if (!mainWindow || mainWindow.isDestroyed()) {
          createWindow()
          return
        }
        if (mainWindow.isVisible() && mainWindow.isFocused()) mainWindow.hide()
        else { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus() }
      } catch {}
    })

    // Global Companion Mode Hotkey (Ctrl+Shift+Space) to summon/toggle floating companion
    globalShortcut.register('CommandOrControl+Shift+Space', () => {
      // Toggles the real floating companion window. This used to raise the MAIN
      // window and send 'toggle-companion-hotkey', which nothing listened for —
      // so the "floating companion" was only ever the app coming to the front.
      toggleCompanion()
    })

    // Global "act on my selection" hotkey: copy the foreground selection, then
    // relay the copied text to the renderer as a ready-to-send prompt.
    globalShortcut.register('CommandOrControl+Alt+C', () => {
      const relay = () => {
        try {
          const text = clipboard.readText() || ''
          // If the companion is the window the user is looking at, the selection
          // belongs THERE: raising the main app over their work is exactly what
          // the floating companion exists to avoid.
          if (isCompanionVisible() && sendToCompanion('clipboard-selection-hotkey', { text, at: Date.now() })) return
          if (!alive(mainWindow)) return
          safeWin(mainWindow, w => {
            if (w.isMinimized()) w.restore()
            w.show(); w.focus()
          })
          safeSend(mainWindow, 'clipboard-selection-hotkey', { text, at: Date.now() })
        } catch {}
      }
      if (process.platform === 'win32') {
        // Send Ctrl+C to the foreground app first, then read after a short beat.
        exec(`powershell -NoProfile -Command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('^c')"`,
          { windowsHide: true },
          () => setTimeout(relay, 250))
      } else {
        relay()
      }
    })

    // Global quick search hotkey (brings up Yogatik and triggers the search modal)
    globalShortcut.register('CommandOrControl+Alt+K', () => {
      try {
        if (!mainWindow || mainWindow.isDestroyed()) {
          createWindow()
          return
        }
        if (mainWindow.isMinimized()) mainWindow.restore()
        mainWindow.show()
        mainWindow.focus()
        safeSend(mainWindow, 'menu', 'open-palette')
      } catch {}
    })

    // Global Window SnapShot hotkey: captures foreground window + metadata into Composer draft
    globalShortcut.register('CommandOrControl+Shift+S', async () => {
      try {
        const snap = await captureWindowSnapshot()
        if (!alive(mainWindow)) createWindow()
        safeWin(mainWindow, w => {
          if (w.isMinimized()) w.restore()
          w.show(); w.focus()
        })
        if (snap?.success) {
          safeSend(mainWindow, 'window-snapshot', snap)
        }
      } catch {}
    })

    app.on('activate', () => {
      try {
        if (BrowserWindow.getAllWindows().length === 0 || !mainWindow || mainWindow.isDestroyed()) createWindow()
        else mainWindow.show()
      } catch {
        createWindow()
      }
    })
  })

  app.on('before-quit', () => {
    app.isQuitting = true
    try { require('./services/rustAccel.cjs').stopWorker() } catch {}
  })
  app.on('will-quit', async () => {
    globalShortcut.unregisterAll()
    stopScheduler()  // Stop the cron daemon gracefully
    stopPolling()    // Stop the clipboard poller
    stopAllWatchers()
    stopAllTerminals()
    killAllMcpStdio()
    killAllCliDrivers()
    stopHarnessServer()
    stopLocalGateway()
    killAllBgProcesses()   // never orphan a background process on quit
    stopAllFsWatchers()
    stopAllMcpStdioClients()
    destroyAllSessions()   // close any agent browser windows and their tabs
    destroyCompanion()     // and the floating companion

    // Tear down optional daemon modules (only if already loaded)
    try { _toolWindowsReg?.destroyAllToolWindows?.() } catch {}
    try { _ollamaReg?.destroyOllamaDaemon?.() } catch {}
    try { _comfyReg?.destroyComfyDaemon?.() } catch {}
    try { _diffusionReg?.destroyLocalDiffusionDaemon?.() } catch {}
    try { _musicReg?.destroyMusicDaemon?.() } catch {}
    try { _ttsReg?.destroyTtsDaemon?.() } catch {}
    try { _castReg?.destroyCastControl?.() } catch {}
    try { _torrentReg?.destroyTorrentManager?.() } catch {}

    if (searchSidecar) {
      searchSidecar.kill()
    }
  })

  // With a tray icon the app intentionally keeps running when all windows close.
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && app.isQuitting) app.quit()
  })
}
