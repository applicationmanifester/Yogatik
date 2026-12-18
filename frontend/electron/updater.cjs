const { safeSend, alive } = require('./safeWindow.cjs')

function normalizeReleaseNotes(notes) {
  if (!notes) return null
  if (typeof notes === 'string') return notes.replace(/<[^>]+>/g, '').trim() || null
  if (Array.isArray(notes)) {
    const joined = notes
      .map(entry => {
        if (typeof entry === 'string') return entry
        const ver = entry?.version ? `v${entry.version}: ` : ''
        const note = typeof entry?.note === 'string' ? entry.note.replace(/<[^>]+>/g, '').trim() : ''
        return note ? `${ver}${note}` : ''
      })
      .filter(Boolean)
      .join('\n')
    return joined || null
  }
  return null
}

function friendlyUpdaterError(err) {
  const raw = String(err?.message || err || 'Unknown updater error')
  if (/ERR_INTERNET_DISCONNECTED|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|net::ERR_/i.test(raw)) {
    return 'Unable to reach the update server. Check your internet connection and try again.'
  }
  if (/No published versions|Cannot find latest.*\.yml|404/i.test(raw)) {
    return 'No matching desktop release metadata was found yet.'
  }
  if (/signature|sha512|checksum/i.test(raw)) {
    return 'Update verification failed. Please try again or download the latest installer.'
  }
  return raw.split('\n')[0].slice(0, 240)
}

function getAppVersion(app) {
  try {
    return typeof app?.getVersion === 'function' ? app.getVersion() : ''
  } catch {
    return ''
  }
}

function isAutoUpdateSupported(app) {
  if (!app?.isPackaged) {
    return {
      supported: false,
      reason: 'In-app updates only run in packaged desktop builds (currently running in development mode).',
    }
  }
  if (process.platform === 'win32' && process.env.PORTABLE_EXECUTABLE_DIR) {
    return {
      supported: false,
      reason: 'Portable builds cannot update in place. Use the Yogatik Setup installer for in-app updates.',
    }
  }
  if (process.platform === 'linux' && !process.env.APPIMAGE) {
    return {
      supported: false,
      reason: 'Linux in-app auto-update requires the AppImage build.',
    }
  }
  return { supported: true, reason: null }
}

function createUpdaterController(deps = {}) {
  const loadElectron = deps.loadElectron || (() => require('electron'))
  const loadAutoUpdater = deps.loadAutoUpdater || (() => require('electron-updater').autoUpdater)

  let getWindowRef = null
  let appRef = null
  let onBeforeInstallRef = null
  let wiredUpdater = null
  let autoCheckTimer = null

  let state = {
    status: 'idle',
    currentVersion: '',
    version: null,
    releaseNotes: null,
    releaseDate: null,
    percent: 0,
    bytesPerSecond: 0,
    transferred: 0,
    total: 0,
    error: null,
    manual: false,
    checkedAt: null,
    canAutoUpdate: true,
    installing: false,
  }

  function resolveApp() {
    if (appRef) return appRef
    try { return loadElectron().app } catch { return null }
  }

  function getSnapshot() {
    const app = resolveApp()
    const support = app ? isAutoUpdateSupported(app) : { supported: state.canAutoUpdate }
    return {
      ...state,
      currentVersion: state.currentVersion || getAppVersion(app),
      canAutoUpdate: support.supported,
    }
  }

  function broadcast() {
    const snap = getSnapshot()
    const win = getWindowRef && getWindowRef()
    if (alive(win)) safeSend(win, 'updater:status', snap)
    return snap
  }

  function setState(patch) {
    state = { ...state, ...patch }
    return broadcast()
  }

  function resolveUpdater() {
    try { return loadAutoUpdater() } catch { return null }
  }

  function ensureListeners(autoUpdater) {
    if (!autoUpdater || wiredUpdater === autoUpdater) return
    wiredUpdater = autoUpdater

    try {
      autoUpdater.autoDownload = true
      autoUpdater.autoInstallOnAppQuit = true
    } catch { /* ignore read-only mock */ }

    autoUpdater.on('checking-for-update', () => {
      setState({
        status: 'checking',
        error: null,
        installing: false,
      })
    })

    autoUpdater.on('update-available', (info) => {
      setState({
        status: 'available',
        version: info?.version || null,
        releaseNotes: normalizeReleaseNotes(info?.releaseNotes),
        releaseDate: info?.releaseDate || null,
        percent: 0,
        transferred: 0,
        total: 0,
        bytesPerSecond: 0,
        error: null,
        checkedAt: Date.now(),
      })
    })

    autoUpdater.on('download-progress', (progress) => {
      const pct = Number(progress?.percent)
      setState({
        status: 'downloading',
        percent: Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : state.percent,
        bytesPerSecond: Number(progress?.bytesPerSecond) || 0,
        transferred: Number(progress?.transferred) || 0,
        total: Number(progress?.total) || 0,
        error: null,
      })
    })

    autoUpdater.on('update-downloaded', (info) => {
      const version = info?.version || state.version
      setState({
        status: 'downloaded',
        version,
        releaseNotes: normalizeReleaseNotes(info?.releaseNotes) || state.releaseNotes,
        releaseDate: info?.releaseDate || state.releaseDate,
        percent: 100,
        error: null,
        checkedAt: Date.now(),
      })

      const win = getWindowRef && getWindowRef()
      safeSend(win, 'menu', 'update-ready')

      try {
        const electronMod = loadElectron()
        if (electronMod?.Notification) {
          new electronMod.Notification({
            title: 'Yogatik update ready',
            body: `Version ${version || ''} downloaded and will install when you restart.`,
          }).show()
        }
      } catch { /* ignore notification errors */ }
    })

    autoUpdater.on('update-not-available', (info) => {
      setState({
        status: 'up-to-date',
        version: info?.version || state.currentVersion || null,
        percent: 0,
        error: null,
        checkedAt: Date.now(),
      })
    })

    autoUpdater.on('error', (err) => {
      // Background checks fail silently (e.g. offline launch) so we do not
      // interrupt the user with spurious network errors.
      if (!state.manual) {
        setState({ status: state.status === 'downloaded' ? 'downloaded' : 'idle', error: null })
        return
      }
      setState({
        status: 'error',
        error: friendlyUpdaterError(err),
        installing: false,
      })
    })
  }

  function configure(opts = {}) {
    if (opts.getWindow) getWindowRef = opts.getWindow
    if (opts.app) appRef = opts.app
    if (typeof opts.onBeforeInstall === 'function') onBeforeInstallRef = opts.onBeforeInstall
    const app = resolveApp()
    if (app) {
      state.currentVersion = getAppVersion(app)
      state.canAutoUpdate = isAutoUpdateSupported(app).supported
    }
  }

  function initAutoUpdate(getWindow, opts = {}) {
    configure({ ...opts, getWindow })
    const autoUpdater = resolveUpdater()
    if (!autoUpdater) return
    ensureListeners(autoUpdater)

    const app = resolveApp()
    const support = app ? isAutoUpdateSupported(app) : { supported: false }
    if (!support.supported) return

    state = { ...state, manual: false }
    if (autoCheckTimer) clearTimeout(autoCheckTimer)
    autoCheckTimer = setTimeout(() => {
      autoCheckTimer = null
      try {
        state = { ...state, manual: false }
        const maybePromise = typeof autoUpdater.checkForUpdatesAndNotify === 'function'
          ? autoUpdater.checkForUpdatesAndNotify()
          : autoUpdater.checkForUpdates()
        if (maybePromise && typeof maybePromise.catch === 'function') maybePromise.catch(() => {})
      } catch { /* offline / unconfigured */ }
    }, 4000)
  }

  async function checkForUpdates(getWindow, opts = {}) {
    if (getWindow) configure({ getWindow })
    const manual = opts.manual !== false

    const app = resolveApp()
    const support = app ? isAutoUpdateSupported(app) : { supported: true, reason: null }
    if (!support.supported) {
      const snap = setState({
        status: 'unavailable',
        error: support.reason,
        manual,
        checkedAt: Date.now(),
      })
      return { ok: false, state: snap }
    }

    const autoUpdater = resolveUpdater()
    if (!autoUpdater) {
      const snap = setState({
        status: 'unavailable',
        error: 'Updater module is not available in this build.',
        manual,
        checkedAt: Date.now(),
      })
      return { ok: false, state: snap }
    }

    ensureListeners(autoUpdater)

    if (state.status === 'downloaded' || state.status === 'downloading' || state.status === 'checking') {
      const snap = setState({ manual })
      return { ok: true, state: snap }
    }

    const checkingSnap = setState({
      status: 'checking',
      error: null,
      manual,
    })

    try {
      await autoUpdater.checkForUpdates()
      return { ok: true, state: getSnapshot() }
    } catch (err) {
      const errorSnap = manual
        ? setState({ status: 'error', error: friendlyUpdaterError(err), manual })
        : setState({ status: 'idle', error: null, manual })
      return { ok: false, state: errorSnap || checkingSnap }
    }
  }

  async function downloadUpdate() {
    const autoUpdater = resolveUpdater()
    if (!autoUpdater || typeof autoUpdater.downloadUpdate !== 'function') {
      return { ok: false, state: getSnapshot() }
    }
    ensureListeners(autoUpdater)
    try {
      setState({ status: 'downloading', error: null })
      await autoUpdater.downloadUpdate()
      return { ok: true, state: getSnapshot() }
    } catch (err) {
      return {
        ok: false,
        state: setState({ status: 'error', error: friendlyUpdaterError(err), manual: true }),
      }
    }
  }

  function installUpdate() {
    const autoUpdater = resolveUpdater()
    if (!autoUpdater || typeof autoUpdater.quitAndInstall !== 'function') {
      return { ok: false, error: 'Updater is unavailable in this build.' }
    }
    if (state.status !== 'downloaded') {
      return { ok: false, error: 'No downloaded update is ready to install yet.' }
    }

    setState({ installing: true, error: null })
    try { onBeforeInstallRef?.() } catch { /* ignore */ }
    const schedule = typeof setImmediate === 'function' ? setImmediate : (fn) => setTimeout(fn, 10)
    schedule(() => {
      try { autoUpdater.quitAndInstall(false, true) } catch { /* ignore */ }
    })
    return { ok: true, state: getSnapshot() }
  }

  function registerUpdaterIpc(ipcMain, opts = {}) {
    configure(opts)
    if (!ipcMain || typeof ipcMain.handle !== 'function') return

    ipcMain.handle('updater:get-state', () => getSnapshot())
    ipcMain.handle('updater:check', () => checkForUpdates(getWindowRef, { manual: true }))
    ipcMain.handle('updater:download', () => downloadUpdate())
    ipcMain.handle('updater:install', () => installUpdate())
  }

  return {
    initAutoUpdate,
    checkForUpdates,
    downloadUpdate,
    installUpdate,
    registerUpdaterIpc,
    getSnapshot,
  }
}

const defaultController = createUpdaterController()

module.exports = {
  initAutoUpdate: defaultController.initAutoUpdate,
  checkForUpdates: defaultController.checkForUpdates,
  downloadUpdate: defaultController.downloadUpdate,
  installUpdate: defaultController.installUpdate,
  registerUpdaterIpc: defaultController.registerUpdaterIpc,
  getUpdaterState: defaultController.getSnapshot,
  createUpdaterController,
  normalizeReleaseNotes,
  friendlyUpdaterError,
  isAutoUpdateSupported,
}
