// Yogatik Browser — Standalone Electron main process.
//
// This is the BROWSER-ONLY entry point. It does NOT load:
//   - Terminal sessions, MCP stdio, Ollama daemon, local diffusion workflows
//   - Sub-agent runners, companion windows, cast control
//   - File system bridges, git integration, code editors
//
// It initializes:
//   - A single BrowserWindow with the browser chrome
//   - Tab management via browserControl.cjs
//   - Ad/tracker blocking via adBlocker.cjs
//   - Window state persistence
//   - CSP security headers

const { app, BrowserWindow, globalShortcut, Notification, ipcMain, shell, session: electronSession } = require('electron')
const path = require('path')

const { enableAdBlocker, isAdShieldEnabled, shouldBlockUrl, recordBlocked } = require('./adBlocker.cjs')
const { registerBrowserControl, destroyAllSessions, restoreSavedSession, sessions, toggleSplitView, ensureSession, createTab, showActive, layout, syncTabBar } = require('./browserControl.cjs') // layout/syncTabBar: [page-pipeline]
const { get: getSetting } = require('./settings/store.cjs')
const { loadChromeExtensions } = require('./extensions.cjs')

// ── App Identity ──────────────────────────────────────────────────────────
app.setName('Yogatik Browser')

if (process.platform === 'win32') {
  const appId = 'app.yogatik.browser'
  app.setAppUserModelId(appId)

  if (!app.isPackaged && process.env.APPDATA) {
    try {
      const iconPath = path.join(__dirname, 'assets', 'icon.ico')
      const startMenuDir = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
      const shortcutPath = path.join(startMenuDir, 'Yogatik Browser.lnk')
      shell.writeShortcutLink(shortcutPath, 'create', {
        target: process.execPath,
        args: `"${path.resolve(__dirname, '..')}"`,
        appUserModelId: appId,
        icon: iconPath,
        iconIndex: 0,
        description: 'Yogatik Browser',
      })
    } catch {}
  }
}

// Isolated user data — never share cookies/state with Yogatik Studio
const BROWSER_DATA = path.join(app.getPath('appData'), 'YogatikBrowser')
app.setPath('userData', BROWSER_DATA)

// ── Single Instance Lock ──────────────────────────────────────────────────
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) { app.quit(); return }

// ── [chromium-privacy] Privacy & network stack — boot block ───────────────
// Encrypted DNS (DoH + ECH): command-line switches only take effect when
// appended BEFORE app.ready, so this stays at module top-level — never move
// it inside whenReady. Everything else the stack needs (CSP injection hook,
// container sessions, storage-audit IPC) installs from the matching
// [chromium-privacy] block in whenReady below. Honors settings privacy.dns
// { mode: 'off'|'secure'|'auto', template }.
const privacyStack = require('./privacyStack.cjs')
try {
  privacyStack.enableSecureDns(app, getSetting('privacy.dns'))
} catch (err) {
  console.warn('[chromium-privacy] secure DNS setup failed:', (err && err.message) || err)
}
// ── [/chromium-privacy] boot block ─────────────────────────────────────────

// ── Window State Persistence ──────────────────────────────────────────────
const fs = require('fs')
const STATE_FILE = path.join(BROWSER_DATA, 'window-state.json')

function loadWindowState() {
  try {
    const raw = fs.readFileSync(STATE_FILE, 'utf-8')
    return JSON.parse(raw)
  } catch { return null }
}

function saveWindowState(win) {
  if (!win || win.isDestroyed()) return
  const bounds = win.getBounds()
  const maximized = win.isMaximized()
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true })
    fs.writeFileSync(STATE_FILE, JSON.stringify({ bounds, maximized }))
  } catch {}
}

// ── Splash Screen ─────────────────────────────────────────────────────────
let splashWin = null

function showSplash() {
  splashWin = new BrowserWindow({
    width: 420,
    height: 320,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  splashWin.loadFile(path.join(__dirname, 'assets', 'splash.html'))
  splashWin.center()
}

function closeSplash() {
  if (splashWin && !splashWin.isDestroyed()) {
    splashWin.close()
  }
  splashWin = null
}

// ── Auto-Updates (electron-updater) ───────────────────────────────────────
// The GitHub publish config in package.json generates app-update.yml at
// packaging time; electron-updater reads it and polls the 'browser' channel.
// Downloads run silently in the background and install on quit — the user
// is only ever interrupted by a single notification that a restart is due.
let updaterStarted = false

function startAutoUpdater() {
  if (updaterStarted) return
  // electron-updater is only meaningful in a packaged build (app-update.yml
  // does not exist in dev, and checking would just 404).
  if (!app.isPackaged) return
  try {
    const { autoUpdater } = require('electron-updater')
    autoUpdater.autoDownload = true
    autoUpdater.autoInstallOnAppQuit = true

    autoUpdater.on('update-downloaded', (info) => {
      try {
        new Notification({
          title: 'Yogatik Browser — Update Ready',
          body: `Version ${info.version} downloaded. It installs next time you restart.`,
          icon: path.join(__dirname, 'assets', 'icon.png'),
          silent: true,
        }).show()
      } catch {}
    })

    autoUpdater.on('error', () => { /* offline / no release — stay silent */ })

    // First check shortly after launch (after the window is up), then every 4h.
    setTimeout(() => autoUpdater.checkForUpdates().catch(() => {}), 15_000)
    setInterval(() => autoUpdater.checkForUpdates().catch(() => {}), 4 * 60 * 60 * 1000)
    updaterStarted = true
  } catch (err) {
    console.warn('[updater] electron-updater unavailable:', err.message)
  }
}

// ── Main Browser Window ───────────────────────────────────────────────────
let mainWin = null

function createMainWindow() {
  const saved = loadWindowState()

  // Drop saved x/y that would land on a disconnected monitor so the window
  // always restores onto a visible display instead of stranding off-screen.
  if (saved?.bounds && Number.isFinite(saved.bounds.x) && Number.isFinite(saved.bounds.y)) {
    try {
      const visible = require('electron').screen.getAllDisplays().some((d) => {
        const wa = d.workArea
        return (
          saved.bounds.x >= wa.x - 40 && saved.bounds.x < wa.x + wa.width &&
          saved.bounds.y >= wa.y - 40 && saved.bounds.y < wa.y + wa.height
        )
      })
      if (!visible) {
        delete saved.bounds.x
        delete saved.bounds.y
      }
    } catch {}
  }

const opts = {
    width: saved?.bounds?.width || 1200,
    height: saved?.bounds?.height || 850,
    x: saved?.bounds?.x,
    y: saved?.bounds?.y,
    show: false,
    title: 'Yogatik Browser',
    backgroundColor: '#0a0e14',
    icon: path.join(__dirname, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'browserWindowPreload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      enableSiteIsolation: true,
    },
  };

  mainWin = new BrowserWindow(opts)

  if (saved?.maximized) mainWin.maximize()

  mainWin.loadFile(path.join(__dirname, 'browserWindow.html'))

  mainWin.webContents.on('did-finish-load', () => {
    closeSplash()
    mainWin.show()
    // Restore the previous session's tabs (urls, titles, active tab, pinned
    // state). Falls back to a fresh new tab when nothing was saved.
    setTimeout(() => {
      const s = ensureSession('__default__', 'window')
      s.win = mainWin
      const restored = restoreSavedSession(() => mainWin)
      if (!restored || !s.tabs.size) {
        const id = createTab(s, null)
        s.activeTabId = id
        showActive(s)
      }
    }, 50)
  })

  // Persist window state on move/resize
  const debounceSave = (() => {
    let timer
    return () => {
      clearTimeout(timer)
      timer = setTimeout(() => saveWindowState(mainWin), 300)
    }
  })()
  mainWin.on('resize', debounceSave)
  mainWin.on('move', debounceSave)
  mainWin.on('maximize', debounceSave)
  mainWin.on('unmaximize', debounceSave)

  mainWin.on('closed', () => {
    mainWin = null
  })

  return mainWin
}

// ── Security: CSP Headers & Permission Hardening ─────────────────────────
// Network privacy: DNS-over-HTTPS (encrypted resolution — the ISP can no
// longer see or poison domain lookups) and HTTPS-only mode (every plain
// http:// request is transparently upgraded; localhost stays exempt).

function applyNetworkPrivacy() {
  // DNS-over-HTTPS via Chromium's DnsOverHttps feature. Quad9 (Switzerland,
  // no-logs) is the privacy default; Cloudflare as the fallback template.
  if (getSetting('dnsOverHttps') !== false) {
    try {
      app.commandLine.appendSwitch('enable-features', 'DnsOverHttps')
      app.commandLine.appendSwitch(
        'dns-over-https-templates',
        getSetting('dohTemplate') || 'https://dns.quad9.net/dns-query https://cloudflare-dns.com/dns-query'
      )
    } catch {}
  }

  // Unified onBeforeRequest handler: Electron allows only ONE onBeforeRequest
  // listener per session (a second registration silently replaces the first).
  // Runs in order: (1) Ad & tracker blocking, (2) HTTPS-only upgrade,
  // (3) Tracking query parameter stripping on GET navigations.
  electronSession.defaultSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*'] },
    (details, cb) => {
      const url = details.url || ''
      if (isAdShieldEnabled() && shouldBlockUrl(url)) {
        recordBlocked()
        cb({ cancel: true })
        return
      }
      const httpsUrl = privacyStack.upgradeHttpsUrl(url, details.method)
      if (httpsUrl) {
        cb({ redirectURL: httpsUrl })
        return
      }
      const method = String(details.method || 'GET').toUpperCase()
      const isNav = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame'
      if (isNav && method === 'GET' && getSetting('privacy.stripTrackingParams') !== false) {
        const cleaned = privacyStack.stripTrackingParams(url)
        if (cleaned.strippedCount > 0) {
          cb({ redirectURL: cleaned.url })
          return
        }
      }
      cb({ cancel: false })
    }
  )
}

function configureSecureUserAgent() {
  const CHROME_VERSION = process.versions.chrome || '130.0.6723.117'
  const CHROME_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_VERSION} Safari/537.36`

  app.userAgentFallback = CHROME_UA
  electronSession.defaultSession.setUserAgent(CHROME_UA)

  electronSession.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = { ...details.requestHeaders }
    headers['User-Agent'] = CHROME_UA
    headers['Sec-Ch-Ua'] = `"Chromium";v="${CHROME_VERSION.split('.')[0]}", "Google Chrome";v="${CHROME_VERSION.split('.')[0]}", "Not?A_Brand";v="99"`
    if (getSetting('privacy.doNotTrack') !== false) {
      headers['Sec-GPC'] = '1'
      headers['DNT'] = '1'
    }
    callback({ requestHeaders: headers })
  })
}

function applyCSP() {
  electronSession.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const url = details.url || ''
    const isChrome = (url.startsWith('file://') || url.startsWith('yogatik://')) &&
      (url.includes('browserWindow.html') || url.includes('newtab.html') || url.includes('splash.html'))

    if (isChrome) {
const csp = [
         "default-src 'self'",
         "script-src 'self' https:",
         "style-src 'self' 'unsafe-inline'",
         "img-src 'self' data: blob: https:",
         "font-src 'self' data:",
         "connect-src 'self' https: wss:",
         "frame-src 'none'",
         "object-src 'none'",
         "base-uri 'none'",
         "form-action 'none'",
       ].join(' ')

      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [csp],
          'X-Content-Type-Options': ['nosniff'],
          'X-Frame-Options': ['DENY'],
          'Referrer-Policy': ['strict-origin-when-cross-origin'],
          'Permissions-Policy': ['camera=(), microphone=(), geolocation=()'],
        },
      })
      return
    }

    // For user web content (external sites like YouTube, GitHub, Wikipedia):
    // Do NOT inject strict application CSP that blocks site assets, Polymer, or video streams.
    // Ensure standard baseline security headers are preserved.
    // [chromium-privacy] Optional CSP injection (privacy.cspInjection, off by
    // default) must run in THIS handler: Electron registers a single
    // onHeadersReceived listener per session, so a second handler would
    // silently replace applyCSP and drop the baseline headers below.
    const responseHeaders = privacyStack.withOptionalCsp(url, {
      ...details.responseHeaders,
      'X-Content-Type-Options': ['nosniff'],
      'Referrer-Policy': ['strict-origin-when-cross-origin'],
    }, getSetting('privacy.cspInjection'))
    callback({ responseHeaders })
  })
}

function setupPermissionHandler() {
  electronSession.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const url = webContents ? webContents.getURL() : ''
    const isInternal = url.startsWith('file:') || url.startsWith('yogatik:') || url.startsWith('http://localhost')

    // Internal app chrome permissions can be granted
    if (isInternal) {
      callback(true)
      return
    }

    // Per-site exceptions: the user may have explicitly granted this
    // permission for this origin via the Site Permissions panel (persisted
    // in settings.json as sitePermissions["https://host"][permission]).
    try {
      const origin = new URL(url).origin
      const grants = getSetting('sitePermissions')
      if (grants && typeof grants === 'object' && grants[origin]?.[permission] === true) {
        callback(true)
        return
      }
    } catch {}

    // Auto-deny sensitive device and privacy permissions on untrusted external origins
    const sensitive = [
      'camera',
      'microphone',
      'geolocation',
      'notifications',
      'clipboard-read',
      'clipboard-sanitized-write',
      'mediaKeySystem',
      'screen-wake-lock',
      'midi',
      'openExternal',
    ]

    if (sensitive.includes(permission)) {
      callback(false)
      return
    }

    // Safe default for others
    callback(false)
  })
}

// ── Keyboard Shortcuts ────────────────────────────────────────────────────
function registerShortcuts() {
  // These are window-level shortcuts, not global
  if (!mainWin) return

  mainWin.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    const ctrl = input.control || input.meta
    const key = String(input.key || '').toLowerCase()

    // Ctrl+T: New Tab
    if (ctrl && !input.shift && key === 't') {
      event.preventDefault()
      ipcMain.emit('browser:quick-action', null, { action: 'new-tab' })
      return
    }
    // Ctrl+W: Close Tab
    if (ctrl && !input.shift && key === 'w') {
      event.preventDefault()
      ipcMain.emit('browser:quick-action', null, { action: 'close-active' })
      return
    }
    // Ctrl+L: Focus Address Bar
    if (ctrl && key === 'l') {
      event.preventDefault()
      mainWin.webContents.executeJavaScript(
        'document.getElementById("addr")?.focus(); document.getElementById("addr")?.select()'
      ).catch(() => {})
      return
    }
    // Ctrl+K: Command Palette
    if (ctrl && key === 'k') {
      event.preventDefault()
      mainWin.webContents.executeJavaScript(
        'window.__toggleCommandPalette && window.__toggleCommandPalette()'
      ).catch(() => {})
      return
    }
    // Ctrl+Shift+R: Reader Mode
    if (ctrl && input.shift && input.key === 'R') {
      ipcMain.emit('browser:quick-action', null, { action: 'toggle-reader' })
    }
    // F5: Reload
    if (input.key === 'F5') {
      ipcMain.emit('browser:quick-action', null, { action: 'reload' })
    }
    // Ctrl+F: Find
    if (ctrl && input.key === 'f') {
      mainWin.webContents.executeJavaScript(
        'window.__openFind && window.__openFind()'
      ).catch(() => {})
    }
    // Ctrl+D: Bookmark
    if (ctrl && input.key === 'd') {
      mainWin.webContents.executeJavaScript(
        'window.__toggleBookmark && window.__toggleBookmark()'
      ).catch(() => {})
    }
    // Ctrl+Tab / Ctrl+Shift+Tab: cycle tabs (next / previous)
    if (ctrl && input.key === 'Tab') {
      ipcMain.emit('browser:quick-action', null, {
        action: input.shift ? 'cycle-tab-prev' : 'cycle-tab-next',
      })
      event.preventDefault()
    }
    // Ctrl+Shift+T: Reopen last closed tab
    if (ctrl && input.shift && input.key === 'T') {
      ipcMain.emit('browser:quick-action', null, { action: 'reopen-tab' })
      event.preventDefault()
    }
    // Ctrl+\: Split View
    if (ctrl && input.key === '\\') {
      const s = [...sessions.values()].find(x => x.win === mainWin)
      if (s) toggleSplitView(s)
      event.preventDefault()
    }
    // Ctrl+Shift+S: Screenshot
    if (ctrl && input.shift && input.key === 'S') {
      ipcMain.emit('browser:quick-action', null, { action: 'screenshot' })
    }
  })
}

// ── App Lifecycle ─────────────────────────────────────────────────────────
app.whenReady().then(() => {
  // Show splash while loading
  showSplash()

  // Initialize ad/tracker pattern list (network hook runs in applyNetworkPrivacy)
  enableAdBlocker(electronSession.defaultSession, { skipRequestHook: true })

  // Load unpacked Chrome extensions from <userData>/chrome-extensions/
  loadChromeExtensions(electronSession.defaultSession)

  // Apply security headers & permission hardening
  configureSecureUserAgent()
  applyCSP()
  setupPermissionHandler()
  applyNetworkPrivacy()

  // Register browser IPC handlers
  registerBrowserControl(ipcMain, () => mainWin)

  // ── [page-pipeline] ─────────────────────────────────────────────────────
  // Page-as-Context AI pipeline: one bounded IPC bridge, the tab context
  // menu ("Ask Yogatik about selection" / "Save page as PDF" / "Read this
  // page"), and pageMonitor change events → notification + watch log. All
  // logic lives in pagePipeline.cjs; this is the only hook in main.cjs.
  try {
    const pagePipeline = require('./pagePipeline.cjs')
    pagePipeline.wirePagePipeline({
      ipcMain,
      app,
      getMainWindow: () => mainWin,
      sessions,
      layout,
      syncTabBar,
    })
  } catch (err) {
    console.warn('[page-pipeline] wiring failed:', err?.message || err)
  }
  // ── [/page-pipeline] ────────────────────────────────────────────────────

  // ── [lifecycle] ─────────────────────────────────────────────────────────
  // Tab lifecycle & performance: sleeping tabs (settings
  // performance.sleepAfterMs + blocklist), a 10s per-tab CPU/memory sampler
  // (browser:metrics-style API for a future HUD), crash resilience — a gone
  // renderer is auto-restored at most once, then needs user action —
  // spellcheck on the default session, and a power-save blocker that holds
  // the display awake only while the ACTIVE tab plays media. Entirely
  // additive: removing this block returns the browser to plain tab behavior.
  try {
    const lifecycle = require('./tabLifecycle.cjs')
    lifecycle.init({ sessions })
    app.on('will-quit', () => lifecycle.stopAll())
  } catch (err) {
    console.warn('[lifecycle] wiring failed:', err?.message || err)
  }
  // ── [/lifecycle] ────────────────────────────────────────────────────────

  // ── [chromium-privacy] Privacy & network stack — session-level block ────
  // Container sessions (isolated persist:container-<id> partitions, distinct
  // user agents opt-in), the privacy IPC bridge (containers list/create/open,
  // per-origin storage audit + wipe), and CSP injection for container
  // sessions. All logic lives in privacyStack.cjs; DNS switches were already
  // appended in the [chromium-privacy] boot block at module top-level.
  try {
    const { set: setSetting } = require('./settings/store.cjs')
    privacyStack.wirePrivacyStack({
      ipcMain,
      getSetting,
      setSetting,
      defaultSession: electronSession.defaultSession,
      sessions,
      ensureSession,
      createTab,
      showActive,
      mainWindowGetter: () => mainWin,
    })
  } catch (err) {
    console.warn('[chromium-privacy] privacy stack wiring failed:', err?.message || err)
  }
  // ── [/chromium-privacy] session-level block ─────────────────────────────

  // Create the main browser window
  createMainWindow()
  registerShortcuts()

  // Start background update checks (packaged builds only)
  startAutoUpdater()

  // macOS: re-create window when dock icon is clicked
  app.on('activate', () => {
    if (!mainWin) {
      createMainWindow()
      registerShortcuts()
    }
  })
})

// Second instance: focus existing window
app.on('second-instance', () => {
  if (mainWin) {
    if (mainWin.isMinimized()) mainWin.restore()
    mainWin.focus()
  }
})

app.on('window-all-closed', () => {
  destroyAllSessions()
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  if (mainWin) saveWindowState(mainWin)
  destroyAllSessions()
  // Stop page monitors and their hidden view.
  try { require('./pageMonitor.cjs').destroyMonitors() } catch {}
})
