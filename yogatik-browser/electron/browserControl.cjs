// A real browser the agent can drive, and the user can watch.
//
// The web build cannot do this at all: cross-origin iframes are refused by
// X-Frame-Options on most real sites and are opaque to the parent even when
// allowed. A WebContentsView is a genuine top-level browsing context.
//
// Two surfaces, ONE set of views. Window mode parents the views to a dedicated
// BrowserWindow; panel mode parents the same views to the main window at bounds
// the renderer reports. Switching mode re-parents — it never rebuilds, so tabs,
// history, cookies and refs survive.
//
// Sessions are keyed by conversationId: a logged-in tab must not follow the user
// into an unrelated chat.

const { BrowserWindow, WebContentsView, ipcMain, dialog, session: electronSession, shell, clipboard, app } = require('electron')
const path = require('path')
const fs = require('fs')
const crypto = require('crypto')
const { pathToFileURL } = require('url')
const { safeSend } = require('./safeWindow.cjs')
const {
  buildTree, walkerSource, refResolverSource, elementRefExpression, parseRef, isStaleRef,
  normalizeAddressInput, stepZoom,
  findRelocationMatch, relocateScanSource, relocateResolverSource,
} = require('./browserTree.cjs')
const { injectAdShield, getAdShieldStats, isAdShieldEnabled, setAdShieldEnabled } = require('./adBlocker.cjs')
const { toggleReaderMode } = require('./readerMode.cjs')
const { load: loadSettings, get: getSetting, set: setSetting } = require('./settings/store.cjs')
const { injectExtensions } = require('./extensions.cjs')
const aiEngine = require('./aiEngine.cjs')
const { injectVideoControls } = require('./videoControls.cjs')
const { injectConsentBlocker } = require('./consentBlocker.cjs')
const { applyVimKeydown, toggleVimHints } = require('./vimNav.cjs')
const { injectFingerprintShield } = require('./fingerprintShield.cjs')
const pageMonitor = require('./pageMonitor.cjs')

const NEW_TAB_URL = pathToFileURL(path.join(__dirname, 'newtab.html')).href

const CHROME_VERSION = process.versions.chrome || '130.0.6723.117'
const CHROME_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_VERSION} Safari/537.36`

function isNewTabUrl(u) {
  if (!u) return true
  const str = String(u)
  return str === 'about:blank' || str === 'yogatik://newtab' || str === NEW_TAB_URL || str.includes('newtab.html')
}


// ── Tab Hibernation & Memory Management ───────────────────────────────────
const HIBERNATE_AFTER_MS = 5 * 60 * 1000 // 5 minutes
const hibernationTimers = new Map() // tabId -> timeoutId

function scheduleTabHibernation(s, tabId) {
  if (!tabId || tabId === s.activeTabId) return
  if (hibernationTimers.has(tabId)) clearTimeout(hibernationTimers.get(tabId))

  hibernationTimers.set(tabId, setTimeout(() => {
    hibernateTab(s, tabId)
  }, HIBERNATE_AFTER_MS))
}

async function hibernateTab(s, tabId) {
  const tab = s.tabs.get(tabId)
  if (!tab || tab.hibernating || tabId === s.activeTabId || !tab.view) return
  // [lifecycle] Never destroy an audible tab's renderer — that kills its
  // playback — and never a pinned or agent tab: pinned tabs are kept on
  // purpose and an agent tab's automation state cannot survive a reload.
  // tabLifecycle.cjs's settings-driven sweeper applies the same guards.
  if (tab.pinned || tab.isAgent) return
  if (safe(() => tab.view.webContents.isCurrentlyAudible(), false)) return

  try {
    tab.savedUrl = safe(() => tab.view.webContents.getURL(), tab._pendingUrl || '')
    tab.savedTitle = safe(() => tab.view.webContents.getTitle(), '')
    if (isNewTabUrl(tab.savedUrl)) return

    tab.savedScroll = await tab.view.webContents.executeJavaScript(
      '({ x: window.scrollX || 0, y: window.scrollY || 0 })'
    ).catch(() => ({ x: 0, y: 0 }))
  } catch {}

  const h = host(s)
  if (h && !h.isDestroyed() && tab.view) {
    if (h.contentView.children.includes(tab.view)) {
      h.contentView.removeChildView(tab.view)
    }
  }
  try {
    tab.view.webContents.destroy()
  } catch {}
  tab.view = null
  tab.hibernating = true
  syncTabBar(s)
}

async function restoreTab(s, tabId) {
  const tab = s.tabs.get(tabId)
  if (!tab || !tab.hibernating || tab.view) return

  const webPrefs = {
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    autoplayPolicy: 'no-user-gesture-required',
  }
  tab.view = new WebContentsView({ webPreferences: webPrefs })
  const wc = tab.view.webContents
  injectAdShield(wc)
  try {
    wc.setUserAgent(CHROME_UA)
  } catch {}

  wireTabListeners(s, tabId, tab)
  tab.hibernating = false
  tab.viewCreated = true

  const targetUrl = tab.savedUrl || NEW_TAB_URL
  wc.loadURL(targetUrl).catch(() => {})

  if (tab.savedScroll && (tab.savedScroll.x > 0 || tab.savedScroll.y > 0)) {
    wc.once('did-finish-load', () => {
      wc.executeJavaScript(`window.scrollTo(${tab.savedScroll.x}, ${tab.savedScroll.y})`).catch(() => {})
    })
  }
}

async function activateTab(s, tabId) {
  if (!s || !tabId || !s.tabs.has(tabId)) return
  if (tabId === s.activeTabId) return

  const prevId = s.activeTabId
  if (prevId && prevId !== tabId) {
    scheduleTabHibernation(s, prevId)
  }

  const targetTab = s.tabs.get(tabId)
  if (targetTab?.hibernating) {
    await restoreTab(s, tabId)
  } else {
    // If the tab is not hibernating but also not viewCreated, we should create the view.
    if (!targetTab.viewCreated) {
      ensureView(s, tabId)
    }
  }

  s.activeTabId = tabId
  showActive(s)
}

// Window-mode chrome height: the toolbar (back/forward/reload/address bar)
// plus the tab strip beneath it, both 36px in browserWindow.html's own CSS.
// Must stay in lockstep with that file — it is what tells the content view
// where the chrome actually ends and the page begins.
const TAB_BAR_H = 72
const LOAD_TIMEOUT = 30_000

const sessions = new Map() // conversationId -> session
let mainWindowGetter = () => null
let tabSeq = 0

function newTabId() { return `tab-${++tabSeq}` }

function safe(fn, fallback) {
  try { return fn() } catch { return fallback }
}

function getSession(conversationId) {
  return sessions.get(conversationId || '__default__') || null
}

function ensureSession(conversationId, mode) {
  const key = conversationId || '__default__'
  let s = sessions.get(key)
  if (!s) {
    s = {
      key, mode: mode || 'window', win: null,
      tabs: new Map(), activeTabId: null, bounds: null, detached: false,
    }
    const mw = mainWindowGetter()
    if (mw && !mw.isDestroyed()) s.win = mw
    sessions.set(key, s)
  } else if (mode && mode !== s.mode) {
    setMode(s, mode)
  }
  if (!s.win || s.win.isDestroyed()) {
    const mw = mainWindowGetter()
    if (mw && !mw.isDestroyed()) s.win = mw
  }
  return s
}

function activeTab(s) {
  if (!s || !s.activeTabId) return null
  return s.tabs.get(s.activeTabId) || null
}

function tabFor(s, tabId) {
  if (tabId) return s.tabs.get(tabId) || null
  return activeTab(s)
}

// Privacy-friendly favicon lookup (DuckDuckGo's icon proxy — no request
// logging, unlike Google's s2 service). The chrome page fetches these images
// itself; the main process only computes the URL from the hostname.
function faviconUrlFor(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return ''
  try {
    const host = new URL(rawUrl).hostname
    if (!host || host === 'about:blank') return ''
    return `https://icons.duckduckgo.com/ip3/${host}.ico`
  } catch {
    return ''
  }
}

function listTabs(s) {
  const entries = [...s.tabs.entries()].map(([tabId, t]) => {
    const rawUrl = t.hibernating ? (t.savedUrl || '') : safe(() => t.view.webContents.getURL(), '')
    const isHome = isNewTabUrl(rawUrl)
    return {
      tabId,
      url: isHome ? '' : rawUrl,
      title: isHome ? 'New Tab' : (t.hibernating ? (t.savedTitle || 'Tab') : (safe(() => t.view.webContents.getTitle(), '') || 'New Tab')),
      active: tabId === s.activeTabId,
      hibernating: !!t.hibernating,
      audible: t.hibernating ? false : safe(() => t.view.webContents.isCurrentlyAudible(), false),
      muted: t.hibernating ? false : safe(() => t.view.webContents.isAudioMuted(), false),
      pinned: !!t.pinned,
      favicon: isHome ? '' : faviconUrlFor(rawUrl),
    }
  })
  // Pinned tabs always come first, in pin order, then recency order.
  const pinned = entries.filter(t => t.pinned)
  const rest = entries.filter(t => !t.pinned)
  return [...pinned, ...rest]
}

// ── Surfaces ──────────────────────────────────────────────────────────────

function createWindowSurface(s) {
  const mw = mainWindowGetter()
  if (mw && !mw.isDestroyed()) {
    s.win = mw
    if (!s._listenersWired) {
      s._listenersWired = true
      s.win.on('resize', () => layout(s))
      s.win.on('enter-full-screen', () => layout(s))
      s.win.on('leave-full-screen', () => {
        if (s.isHtmlFullScreen) {
          s.isHtmlFullScreen = false
          const t = activeTab(s)
          if (t && t.view) {
            t.view.webContents.executeJavaScript('document.exitFullscreen ? document.exitFullscreen() : (document.webkitExitFullscreen && document.webkitExitFullscreen())').catch(() => {})
          }
          if (s.win && !s.win.isDestroyed()) {
            s.win.webContents.executeJavaScript('document.body.classList.remove("fullscreen-mode")').catch(() => {})
          }
        }
        layout(s)
      })
    }
    return mw
  }
  if (s.win && !s.win.isDestroyed()) {
    // A mode switch hides this window rather than destroying it (see setMode).
    if (!s.win.isVisible()) s.win.show()
    return s.win
  }
  s.win = new BrowserWindow({
    width: 1100,
    height: 800,
    show: true,
    title: 'Yogatik Browser',
    backgroundColor: '#0a0e14',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'browserWindowPreload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      // Sandboxed like the main window — the chrome preload only uses
      // contextBridge + ipcRenderer, which are sandbox-compatible.
      sandbox: true,
    },
  })
  s.win.loadFile(path.join(__dirname, 'browserWindow.html'))
  s.win.webContents.on('did-finish-load', () => {
    syncTabBar(s)
    const { downloads: existing } = listDownloads(s.key === '__default__' ? null : s.key, {})
    for (const rec of existing) {
      s.win.webContents
        .executeJavaScript(`window.__setDownload && window.__setDownload(${JSON.stringify(rec)})`)
        .catch(() => {})
    }
  })
  s.win.on('resize', () => layout(s))
  s.win.on('enter-full-screen', () => layout(s))
  s.win.on('leave-full-screen', () => {
    if (s.isHtmlFullScreen) {
      s.isHtmlFullScreen = false
      const t = activeTab(s)
      if (t && t.view) {
        t.view.webContents.executeJavaScript('document.exitFullscreen ? document.exitFullscreen() : (document.webkitExitFullscreen && document.webkitExitFullscreen())').catch(() => {})
      }
      if (s.win && !s.win.isDestroyed()) {
        s.win.webContents.executeJavaScript('document.body.classList.remove("fullscreen-mode")').catch(() => {})
      }
    }
    layout(s)
  })
  // The user closing the browser ends the session; the next call opens a fresh one.
  s.win.on('closed', () => { s.win = null; destroySession(s.key) })
  return s.win
}

function host(s) {
  if (s.mode === 'panel') {
    const mw = mainWindowGetter()
    return (mw && !mw.isDestroyed()) ? mw : null
  }
  return createWindowSurface(s)
}

function layout(s) {
  const t = activeTab(s)
  const h = host(s)
  if (!t || !t.view || !h || h.isDestroyed()) return
  if (s.mode === 'panel') {
    if (s.detached || !s.bounds) return
    t.view.setBounds(s.bounds)
  } else {
    const [w, hh] = h.getContentSize()
    if (s.isHtmlFullScreen) {
      t.view.setBounds({ x: 0, y: 0, width: w, height: hh })
      const st = s.splitTabId ? s.tabs.get(s.splitTabId) : null
      if (st?.view) st.view.setBounds({ x: 0, y: 0, width: 0, height: 0 }) // collapsed in fullscreen
    } else {
      const sideW = (s.mode === 'window' && s.aiPanelOpen) ? 340 : 0
      const avail = Math.max(200, w - sideW)
      // Split view: the active tab takes the left half, the secondary tab the
      // right — 50/50, no draggable gutter (drag-state complexity for marginal
      // value; 50/50 is what split view is FOR).
      const splitTab = s.splitTabId ? s.tabs.get(s.splitTabId) : null
      if (splitTab?.view && s.splitTabId !== s.activeTabId) {
        const half = Math.floor(avail / 2)
        t.view.setBounds({ x: 0, y: TAB_BAR_H, width: half, height: Math.max(0, hh - TAB_BAR_H) })
        splitTab.view.setBounds({ x: half, y: TAB_BAR_H, width: avail - half, height: Math.max(0, hh - TAB_BAR_H) })
      } else {
        t.view.setBounds({ x: 0, y: TAB_BAR_H, width: avail, height: Math.max(0, hh - TAB_BAR_H) })
      }
    }
  }
}

function showActive(s) {
  const h = host(s)
  if (!h || h.isDestroyed()) return
  for (const [tabId, t] of s.tabs) {
    if (!t.view) continue
    const attached = h.contentView.children.includes(t.view)
    // Split view: the secondary tab stays visible alongside the active tab.
    const isSplitSecondary = s.splitTabId === tabId && tabId !== s.activeTabId && !s.detached && !s.isHtmlFullScreen
    const shouldShow = tabId === s.activeTabId || isSplitSecondary
    if (shouldShow && !attached) h.contentView.addChildView(t.view)
    if (!shouldShow && attached) h.contentView.removeChildView(t.view)
  }
  layout(s)
  syncTabBar(s)
}

/** Toggle split view: active tab + the most recent other tab, 50/50. */
function toggleSplitView(s) {
  if (s.splitTabId) {
    // Exit split — showActive() hides the secondary and re-lays-out.
    s.splitTabId = null
    showActive(s)
    return { success: true, split: false }
  }
  // Enter split: pair the active tab with the most recent other tab.
  const ids = [...s.tabs.keys()].filter(id => id !== s.activeTabId)
  if (!ids.length) return { success: false, error: 'Only one tab — open another to split' }
  const otherId = ids[ids.length - 1]
  const other = s.tabs.get(otherId)
  if (other?.hibernating) {
    restoreTab(s, otherId).catch(() => {})
  }
  s.splitTabId = otherId
  showActive(s)
  return { success: true, split: true }
}

// The toolbar (address bar + back/forward/reload) needs the ACTIVE tab's own
// nav state, not just the tab strip — without it the address bar could only
// ever show what was last typed, never what a click on the page navigated
// to, and back/forward would have no way to grey out.
function navSnapshot(s) {
  const t = activeTab(s)
  // _pendingUrl: set as soon as did-start-navigation fires (so addr bar
  // reflects the destination immediately), cleared on did-navigate.
  // After clearing, webContents.getURL() should hold the committed URL —
  // but on some pages (YouTube SPA, redirect chains) Electron emits
  // did-navigate before the URL is fully committed, so getURL() still
  // returns the old newtab / about:blank value for a brief window.
  // Fall back to savedUrl (written on did-finish-load) when getURL()
  // would produce a home URL but savedUrl has a real http(s) destination.
  let rawUrl = ''
  if (t) {
    if (t._pendingUrl) {
      rawUrl = t._pendingUrl
    } else if (t.hibernating) {
      rawUrl = t.savedUrl || ''
    } else {
      const live = safe(() => t.view.webContents.getURL(), '')
      // If the live URL looks like a home/newtab URL but we have a real
      // saved URL from a previous committed load, prefer the saved one so
      // the address bar doesn't momentarily go blank mid-navigation.
      rawUrl = (isNewTabUrl(live) && t.savedUrl && !isNewTabUrl(t.savedUrl))
        ? t.savedUrl
        : live
    }
  }
  const isHome = isNewTabUrl(rawUrl)
  return {
    conversationId: s.key === '__default__' ? null : s.key,
    tabs: listTabs(s),
    activeTabId: s.activeTabId,
    url: isHome ? '' : rawUrl,
    canGoBack: t && !t.hibernating ? safe(() => t.view.webContents.navigationHistory.canGoBack(), false) : false,
    canGoForward: t && !t.hibernating ? safe(() => t.view.webContents.navigationHistory.canGoForward(), false) : false,
    loading: t && !t.hibernating ? safe(() => t.view.webContents.isLoading(), false) : false,
    zoomPercent: t && !t.hibernating ? Math.round(safe(() => t.view.webContents.getZoomFactor(), 1) * 100) : 100,
    shield: getAdShieldStats(),
    aiPanelOpen: !!s.aiPanelOpen,
    humanControl: !!t?.humanControl,
    helpRequested: !!t?.helpRequested,
  }
}

// Pushes current chrome state to whichever surface owns it. Window mode has
// its own dedicated chrome document (browserWindow.html) and is pushed via
// executeJavaScript; panel mode's chrome is the React panel living in the
// MAIN window's renderer, which has no equivalent inbound call — it is
// pushed a plain IPC event instead, mirroring the __YOGATIK_MENU__ push
// pattern rather than making the panel poll.
// [lifecycle] Optional observer hook. tabLifecycle.cjs registers here to
// see every tab mutation (they all funnel through syncTabBar) so it can
// timestamp activity and track the power-save blocker. Set to null to detach.
let tabBarSyncHook = null
function setTabBarSyncHook(fn) { tabBarSyncHook = typeof fn === 'function' ? fn : null }

// [lifecycle] Crash handler override. When set, a gone renderer keeps its
// tab node (marked 'crashed' with the reason) instead of being deleted;
// tabLifecycle.cjs owns the single-auto-restore policy. Called as
// (session, tabId, detail) where detail is webContents 'render-process-gone'.
let onTabCrashed = null
function setCrashHandler(fn) { onTabCrashed = typeof fn === 'function' ? fn : null }

function syncTabBar(s) {
  if (tabBarSyncHook) { try { tabBarSyncHook(s) } catch {} }
  // Every tab mutation (create/close/activate/pin/navigate) funnels through
  // showActive → syncTabBar, so this is the single hook for session
  // persistence. Debounced inside persistSession.
  persistSession(s)
  if (s.mode === 'window') {
    if (!s.win || s.win.isDestroyed()) return
    const snap = navSnapshot(s)
    const payload = JSON.stringify(snap.tabs)
    const active = JSON.stringify(snap.activeTabId)
    const navPayload = JSON.stringify({
      url: snap.url, canGoBack: snap.canGoBack, canGoForward: snap.canGoForward,
      loading: snap.loading, zoomPercent: snap.zoomPercent,
      shield: snap.shield, aiPanelOpen: snap.aiPanelOpen,
      humanControl: snap.humanControl, helpRequested: snap.helpRequested,
    })
    s.win.webContents
      .executeJavaScript(`window.__setTabs && window.__setTabs(${payload}, ${active}, ${navPayload})`)
      .catch(() => {})
    return
  }
  if (s.mode === 'panel') {
    safeSend(mainWindowGetter(), 'browser:nav-state', navSnapshot(s))
  }
}

// Re-parent, never rebuild: tabs, cookies and refs survive a mode switch.
function setMode(s, mode) {
  const next = mode === 'panel' ? 'panel' : 'window'
  if (next === s.mode) return s.mode
  const prev = host(s)
  if (prev && !prev.isDestroyed()) {
    for (const t of s.tabs.values()) {
      if (prev.contentView.children.includes(t.view)) prev.contentView.removeChildView(t.view)
    }
  }
  // HIDE, never destroy. Destroying a BrowserWindow while its WebContentsViews
  // are still alive orphans them, and closing an orphaned view later crashes the
  // process natively (not a catchable throw) — verified on Electron 43.
  // destroySession() is the only place a browser window is destroyed, and it
  // closes every view FIRST.
  if (s.mode === 'window' && s.win && !s.win.isDestroyed()) s.win.hide()
  s.mode = next
  showActive(s)
  return s.mode
}

// ── Tabs ──────────────────────────────────────────────────────────────────

function createTab(s, url, opts = {}) {
  const isAgent = !!opts?.isAgent
  const partition = opts?.partition || (isAgent ? 'persist:agent-workspace' : undefined)
  const webPrefs = {
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    autoplayPolicy: 'no-user-gesture-required',
  }
  if (partition) webPrefs.partition = partition

  const tabId = newTabId()
  // `console` is a ring of the page's own console output and uncaught errors.
  // Without it the model has no way to answer "does the UI work" — it was
  // observed inventing `window.__errors` and evaluating that, because reading
  // the real console was not a capability the tool offered.
  const tab = {
    view: null,
    viewCreated: false,
    webPrefs,
    refEpoch: 0,
    console: [],
    failed: [],
    // CDP (Network domain) request/response capture — see ensureDebugger().
    network: [],
    debuggerAttached: false,
    debuggerWired: false,
    pendingRequests: new Map(),
    humanControl: false,
    helpRequested: false,
    isAgent,
    pinned: false,
    _pendingUrl: null,
    savedUrl: null,
    savedTitle: null,
    savedScroll: null,
    hibernating: false,
  }
  s.tabs.set(tabId, tab)
  s.activeTabId = tabId

  // If not lazy, create view now
  if (!opts?.lazy) {
    ensureView(s, tabId)
    // After view created, navigate to targetUrl
    const targetUrl = isNewTabUrl(url) ? NEW_TAB_URL : url
    navigate(s, tabId, targetUrl)
  } else {
    // Store pending URL for later when view is created
    tab._pendingUrl = isNewTabUrl(url) ? NEW_TAB_URL : url
  }

  showActive(s)
  return tabId
}

/**
 * Create the WebContentsView for a tab that doesn't have one yet (fresh tab
 * or a lazy/hibernated tab being woken). Modeled on restoreTab: same web
 * prefs, AdShield injection, cleaned UA, wired listeners.
 */
function ensureView(s, tabId) {
  const tab = s.tabs.get(tabId)
  if (!tab || tab.view) return

  const webPrefs = { ...tab.webPrefs }
  tab.view = new WebContentsView({ webPreferences: webPrefs })
  const wc = tab.view.webContents
  injectAdShield(wc)
  try {
    wc.setUserAgent(CHROME_UA)
  } catch {}

  wireTabListeners(s, tabId, tab)
  tab.viewCreated = true

  if (tab._pendingUrl) {
    wc.loadURL(tab._pendingUrl).catch(() => {})
  }
  showActive(s)
}

function wireTabListeners(s, tabId, tab) {
  const wc = tab.view.webContents
  // A fresh document invalidates every ref issued against the old one.
  wc.on('did-start-navigation', (_e, navUrl, _inPlace, isMainFrame) => {
    if (isMainFrame) {
      tab.refEpoch++
      // Console output belongs to the DOCUMENT. Carrying warnings from the
      // previous page into a report about this one would be worse than none.
      tab.console = []
      tab.failed = []
      // Same reasoning: a captured request belongs to the document that made
      // it. Carrying the previous page's network log into a report about this
      // one is worse than an empty one.
      tab.network = []
      tab.pendingRequests.clear()
      if (navUrl && !isNewTabUrl(navUrl)) {
        tab._pendingUrl = navUrl
      } else {
        tab._pendingUrl = null
      }
    }
    syncTabBar(s)
  })
  wc.on('did-navigate', () => {
    tab._pendingUrl = null
    // Update savedUrl immediately on commit so navSnapshot fallback is current.
    const committedUrl = safe(() => wc.getURL(), '')
    if (committedUrl && !isNewTabUrl(committedUrl)) tab.savedUrl = committedUrl
    // Per-site zoom: re-apply the user's saved zoom for this hostname on every
    // navigation — a site you keep at 150% should stay at 150%.
    try {
      const host = committedUrl ? new URL(committedUrl).hostname : ''
      const saved = host ? getSetting('siteZoom') : null
      const percent = saved && typeof saved === 'object' ? Number(saved[host]) : NaN
      if (Number.isFinite(percent) && percent > 0) {
        wc.setZoomFactor(percent / 100)
      }
    } catch {}
    syncTabBar(s)
  })
  wc.on('did-navigate-in-page', () => {
    tab._pendingUrl = null
    const committedUrl = safe(() => wc.getURL(), '')
    if (committedUrl && !isNewTabUrl(committedUrl)) tab.savedUrl = committedUrl
    syncTabBar(s)
  })

  const LEVELS = ['debug', 'info', 'warning', 'error']
  const pushLog = (entry) => {
    tab.console.push(entry)
    if (tab.console.length > 300) tab.console.splice(0, tab.console.length - 300)
  }
  wc.on('console-message', (...args) => {
    const e = args[0]
    const modern = e && typeof e === 'object' && ('message' in e || 'level' in e)
    const level = modern ? e.level : args[1]
    const message = modern ? e.message : args[2]
    const line = modern ? e.lineNumber : args[3]
    const source = modern ? e.sourceId : args[4]
    pushLog({
      level: typeof level === 'number' ? (LEVELS[level] || 'log') : String(level || 'log'),
      message: String(message ?? '').slice(0, 2000),
      source: source ? String(source).slice(0, 300) : null,
      line: Number(line) || null,
      at: Date.now(),
    })
  })
  wc.on('preload-error', (_e, preloadPath, error) => {
    pushLog({ level: 'error', message: `Preload failed: ${error?.message || error}`, source: preloadPath, line: null, at: Date.now() })
  })
  wc.on('did-fail-load', (_e, code, desc, failedUrl, isMainFrame) => {
    if (code === -3) return
    tab.failed.push({ code, description: desc, url: failedUrl, mainFrame: !!isMainFrame, at: Date.now() })
    if (tab.failed.length > 50) tab.failed.shift()
  })
  wc.on('page-title-updated', () => syncTabBar(s))
  // Fingerprint farbling must land BEFORE page scripts read fingerprints —
  // dom-ready fires earlier than did-finish-load.
  wc.on('dom-ready', () => {
    if (getSetting('fingerprintRandomize') !== false) {
      const u = safe(() => wc.getURL(), '')
      if (u && (u.startsWith('http://') || u.startsWith('https://'))) {
        injectFingerprintShield(wc).catch(() => {})
      }
    }
  })
  // Vim-style keyboard navigation (opt-in). Tab-level before-input-event so
  // j/k/g/G/h/l and link hints work inside the page; typing is guarded in
  // the injected script itself.
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    if (getSetting('vimNavEnabled') !== true) return
    const key = input.key
    if (key === 'f') {
      toggleVimHints(wc).catch(() => {})
      event.preventDefault()
      return
    }
    if (['j', 'k', 'g', 'G', 'h', 'l'].includes(key)) {
      applyVimKeydown(wc, key).then((res) => {
        if (res && res.handled) event.preventDefault()
      }).catch(() => {})
    }
  })
  wc.on('did-finish-load', () => {
    syncTabBar(s)

    // User script and custom extension injection
    const pageUrl = safe(() => wc.getURL(), '')
    if (pageUrl && (pageUrl.startsWith('http://') || pageUrl.startsWith('https://'))) {
      injectExtensions(wc, pageUrl).catch(() => {})
      // Cookie banner auto-consent (auto-reject non-essential cookies)
      if (getSetting('cookieAutoReject') !== false) {
        injectConsentBlocker(wc).catch(() => {})
      }
      // Universal video controls on any page with a <video> element
      if (getSetting('videoControlsEnabled') !== false) {
        injectVideoControls(wc).catch(() => {})
      }
    }

    // Automated Challenge / 2FA Detection for agent tabs (OpenBot pattern)
    if (tab.isAgent && !tab.humanControl) {
      wc.executeJavaScript(`
        (() => {
          const isCaptcha = !!(
            document.querySelector('iframe[src*="challenges.cloudflare.com"]') ||
            document.querySelector('iframe[src*="recaptcha"]') ||
            document.querySelector('iframe[src*="hcaptcha"]') ||
            document.querySelector('[data-sitekey]') ||
            document.querySelector('#challenge-running') ||
            document.querySelector('input[autocomplete="one-time-code"]') ||
            document.querySelector('input[name*="otp" i], input[name*="2fa" i]')
          )
          return isCaptcha
        })()
      `).then((isChallenge) => {
        if (isChallenge) {
          tab.helpRequested = true
          syncTabBar(s)
          if (s.win && !s.win.isDestroyed()) {
            s.win.webContents.executeJavaScript(`window.__notifyHelpRequested && window.__notifyHelpRequested("CAPTCHA / 2FA challenge detected. Please take the wheel to continue.")`).catch(() => {})
          }
        }
      }).catch(() => {})
    }
  })
  wc.on('media-started-playing', () => syncTabBar(s))
  wc.on('media-paused', () => syncTabBar(s))

  // HTML5 Fullscreen (YouTube, video players, games, presentations)
  wc.on('enter-html-full-screen', () => {
    s.isHtmlFullScreen = true
    if (s.mode === 'window' && s.win && !s.win.isDestroyed()) {
      s.wasFullScreen = s.win.isFullScreen()
      if (!s.wasFullScreen) {
        s.win.setFullScreen(true)
      }
      s.win.webContents.executeJavaScript('document.body.classList.add("fullscreen-mode")').catch(() => {})
    }
    layout(s)
  })

  wc.on('leave-html-full-screen', () => {
    s.isHtmlFullScreen = false
    if (s.mode === 'window' && s.win && !s.win.isDestroyed()) {
      if (!s.wasFullScreen && s.win.isFullScreen()) {
        s.win.setFullScreen(false)
      }
      s.win.webContents.executeJavaScript('document.body.classList.remove("fullscreen-mode")').catch(() => {})
    }
    layout(s)
  })

  // Keyboard navigation & shortcuts inside the web view
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return

    if (input.key === 'Escape' && s.isHtmlFullScreen) {
      wc.executeJavaScript('document.exitFullscreen ? document.exitFullscreen() : (document.webkitExitFullscreen && document.webkitExitFullscreen())').catch(() => {})
      return
    }

    const mod = process.platform === 'darwin' ? input.meta : input.control
    const key = String(input.key || '').toLowerCase()

    if (input.key === 'F11' && s.mode === 'window' && s.win && !s.win.isDestroyed()) {
      event.preventDefault()
      s.win.setFullScreen(!s.win.isFullScreen())
      return
    }

    if (mod && !input.alt && key === 't') {
      event.preventDefault()
      const id = createTab(s, null)
      s.activeTabId = id
      showActive(s)
      return
    }

    if (mod && !input.alt && key === 'w') {
      event.preventDefault()
      if (s.activeTabId) closeTab(s, s.activeTabId)
      return
    }

    if ((mod && !input.alt && key === 'r') || input.key === 'F5') {
      event.preventDefault()
      wc.reload()
      return
    }

    if ((mod && !input.alt && key === 'l') || (input.alt && key === 'd')) {
      if (s.mode === 'window' && s.win && !s.win.isDestroyed()) {
        event.preventDefault()
        s.win.webContents.executeJavaScript('document.getElementById("addr")?.focus(); document.getElementById("addr")?.select();').catch(() => {})
        return
      }
    }

    if (mod && !input.alt && key === 'f') {
      event.preventDefault()
      if (s.mode === 'window' && s.win && !s.win.isDestroyed()) {
        s.win.webContents.executeJavaScript('window.__openFind && window.__openFind()').catch(() => {})
      } else {
        safeSend(mainWindowGetter(), 'browser:open-find', { conversationId: s.key === '__default__' ? null : s.key })
      }
      return
    }

    if (mod && !input.alt && key === 'i') {
      event.preventDefault()
      if (s.mode === 'window' && s.win && !s.win.isDestroyed()) {
        s.aiPanelOpen = !s.aiPanelOpen
        layout(s)
        syncTabBar(s)
      }
      return
    }

    if (mod && !input.alt && key === 'd') {
      if (s.mode === 'window' && s.win && !s.win.isDestroyed()) {
        event.preventDefault()
        s.win.webContents.executeJavaScript('window.__toggleBookmark && window.__toggleBookmark()').catch(() => {})
        return
      }
    }

    if (mod && !input.alt && (key === '=' || key === '+')) {
      event.preventDefault()
      stepZoom(wc, 'in')
      syncTabBar(s)
      return
    }

    if (mod && !input.alt && (key === '-' || key === '_')) {
      event.preventDefault()
      stepZoom(wc, 'out')
      syncTabBar(s)
      return
    }

    if (mod && !input.alt && key === '0') {
      event.preventDefault()
      stepZoom(wc, 'reset')
      syncTabBar(s)
      return
    }
  })

  wc.setWindowOpenHandler(({ url: target }) => {
    const isOAuth = /accounts\.(google|x|youtube)\.com|accounts\.x\.ai|(api\.)?twitter\.com|x\.com\/i\/flow|appleid\.apple\.com|login\.microsoftonline\.com|github\.com\/login\/oauth/i.test(target)
    if (isOAuth) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 580,
          height: 700,
          autoHideMenuBar: true,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          }
        }
      }
    }
    if (/^https?:/.test(target)) {
      const id = createTab(s, target)
      s.activeTabId = id
      showActive(s)
    }
    return { action: 'deny' }
  })

  wc.on('render-process-gone', (_e, detail) => {
    const t = s.tabs.get(tabId)
    const h = host(s)
    if (t && t.view && h && !h.isDestroyed() && h.contentView.children.includes(t.view)) {
      safe(() => h.contentView.removeChildView(t.view))
    }
    // [lifecycle] With a crash handler registered the tab NODE is kept —
    // marked 'crashed' with the reason, restored automatically at most once
    // (see tabLifecycle.handleCrash) — instead of being deleted outright.
    if (onTabCrashed) {
      try { onTabCrashed(s, tabId, detail) } catch {}
      return
    }
    s.tabs.delete(tabId)
    if (s.activeTabId === tabId) s.activeTabId = [...s.tabs.keys()][0] || null
    showActive(s)
  })
}

function navigate(s, tabId, url) {
  const targetUrl = isNewTabUrl(url) ? NEW_TAB_URL : url
  const t = tabFor(s, tabId)
  if (!t) return Promise.resolve({ success: false, error: 'No such tab' })
  const wc = t.view.webContents
  return new Promise((resolve) => {
    let settled = false
    const done = (payload) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      wc.removeListener('did-finish-load', ok)
      wc.removeListener('did-fail-load', fail)
      resolve(payload)
    }
    const ok = () => done({
      success: true,
      url: safe(() => wc.getURL(), targetUrl),
      title: safe(() => wc.getTitle(), ''),
    })
    const fail = (_e, code, desc, failedUrl, isMainFrame) => {
      if (!isMainFrame) return
      // -3 is ERR_ABORTED, which a same-page redirect raises routinely.
      if (code === -3) return
      done({ success: false, error: `${desc} (${code})`, url: failedUrl })
    }
    // Never hang the turn on a page that never settles.
    const timer = setTimeout(() => done({
      success: true,
      timeout: true,
      url: safe(() => wc.getURL(), targetUrl),
      title: safe(() => wc.getTitle(), ''),
      note: 'Load did not finish within 30s; reporting what rendered so far.',
    }), LOAD_TIMEOUT)
    wc.on('did-finish-load', ok)
    wc.on('did-fail-load', fail)
    wc.loadURL(targetUrl).catch(err => done({ success: false, error: err.message }))
  })
}

// Closed-tab memory for Ctrl+Shift+T — capped so a long session can't grow
// this forever. Most-recent-last stack of { url, pinned }.
const CLOSED_TAB_CAP = 10
const closedTabs = []

function closeTab(s, tabId) {
  const t = s.tabs.get(tabId)
  if (!t) return { success: false, error: 'No such tab' }
  if (s.isHtmlFullScreen && s.activeTabId === tabId) {
    s.isHtmlFullScreen = false
    if (s.mode === 'window' && s.win && !s.win.isDestroyed()) {
      if (!s.wasFullScreen && s.win.isFullScreen()) s.win.setFullScreen(false)
      s.win.webContents.executeJavaScript('document.body.classList.remove("fullscreen-mode")').catch(() => {})
    }
  }
  const h = host(s)
  if (h && !h.isDestroyed() && h.contentView.children.includes(t.view)) {
    h.contentView.removeChildView(t.view)
  }
  safe(() => t.view.webContents.close())
  s.tabs.delete(tabId)
  // Closing the split's secondary (or promoting it to active) ends the split.
  if (s.splitTabId === tabId) s.splitTabId = null
  if (s.activeTabId === tabId) s.activeTabId = [...s.tabs.keys()][0] || null
  // Last tab closed: hide the surface, but keep the session so the next call
  // reopens it. Hidden rather than destroyed for the same reason as setMode.
  if (!s.tabs.size && s.mode === 'window' && s.win && !s.win.isDestroyed()) s.win.hide()
  // Remember what was closed so Ctrl+Shift+T can bring it back — capped so a
  // long session can't grow this forever.
  const closedUrl = (t.savedUrl && !isNewTabUrl(t.savedUrl))
    ? t.savedUrl
    : safe(() => t.view?.webContents?.getURL(), '')
  if (closedUrl && !isNewTabUrl(closedUrl)) {
    closedTabs.push({ url: closedUrl, pinned: !!t.pinned })
    if (closedTabs.length > CLOSED_TAB_CAP) closedTabs.shift()
  }
  showActive(s)
  return { success: true, tabs: listTabs(s) }
}

/**
 * Reopen the most recently closed tab (Ctrl+Shift+T). Restores url and pinned
 * state; position/history inside the page is gone, which is standard.
 */
function reopenLastTab(s) {
  const entry = closedTabs.pop()
  if (!entry) return { success: false, error: 'No closed tabs to reopen' }
  const tabId = createTab(s, entry.url)
  if (entry.pinned) {
    const t = s.tabs.get(tabId)
    if (t) t.pinned = true
  }
  s.activeTabId = tabId
  showActive(s)
  return { success: true, tabId, url: entry.url }
}

/** Cycle to the next (or previous) tab in list order — pinned tabs first. */
function cycleTab(s, direction) {
  const ids = listTabs(s).map(t => t.tabId)
  if (ids.length < 2) return { success: false, error: 'Only one tab' }
  const idx = ids.indexOf(s.activeTabId)
  const nextIdx = direction === 'prev'
    ? (idx - 1 + ids.length) % ids.length
    : (idx + 1) % ids.length
  activateTab(s, ids[nextIdx])
  return { success: true, tabId: ids[nextIdx] }
}

// ── Tab Session Persistence ───────────────────────────────────────────────
//
// Restarts must restore what the user had open: urls, titles, active tab and
// pinned state. Written debounced whenever tabs change and on quit; restored
// once at startup. Hibernation and per-tab scroll are beyond this — Chrome
// behaves the same way for a cold start.

const SESSION_FILE_NAME = 'tab-session.json'
let sessionSaveTimer = null

function sessionFilePath() {
  try {
    return path.join(app.getPath('userData'), SESSION_FILE_NAME)
  } catch {
    return path.join(__dirname, '..', SESSION_FILE_NAME)
  }
}

function loadSavedSession() {
  try {
    const raw = fs.readFileSync(sessionFilePath(), 'utf-8')
    const parsed = JSON.parse(raw)
    if (!parsed || !Array.isArray(parsed.tabs)) return null
    return parsed
  } catch { return null }
}

/** Persist the default session's open tabs. Debounced — fires on every tab
 *  mutation otherwise (each keystroke of a rename, each navigation). */
function persistSession(s) {
  if (s.key !== '__default__') return // only the standalone browser window persists
  if (sessionSaveTimer) clearTimeout(sessionSaveTimer)
  sessionSaveTimer = setTimeout(() => writeSessionFile(s), 400)
}

function writeSessionFile(s) {
  if (!s || s.tabs.size === 0) return
  const tabs = []
  for (const [tabId, t] of s.tabs) {
    const url = t.hibernating ? (t.savedUrl || '') : safe(() => t.view.webContents.getURL(), '')
    // New-tab placeholders carry no state worth restoring — a restart must
    // not reopen a row of blank tabs.
    if (isNewTabUrl(url)) continue
    tabs.push({
      url,
      title: t.hibernating ? (t.savedTitle || '') : safe(() => t.view.webContents.getTitle(), ''),
      pinned: !!t.pinned,
      active: tabId === s.activeTabId,
    })
  }
  if (!tabs.length) return
  try {
    fs.mkdirSync(path.dirname(sessionFilePath()), { recursive: true })
    fs.writeFileSync(sessionFilePath(), JSON.stringify({ tabs, savedAt: Date.now() }))
  } catch {}
}

/**
 * Restore the persisted tab session at startup. Called from main.cjs after
 * the chrome window finishes loading. Returns true when at least one real
 * page was restored; false means "nothing saved" and the caller should open
 * a fresh new tab.
 */
function restoreSavedSession(getMainWin) {
  const saved = loadSavedSession()
  if (!saved || !saved.tabs.length) return false
  const real = saved.tabs.filter(t => t.url && !isNewTabUrl(t.url))
  if (!real.length) return false

  const s = ensureSession('__default__', 'window')
  const mw = getMainWin ? getMainWin() : null
  if (mw && !mw.isDestroyed()) s.win = mw

  let activeId = null
  for (const t of real) {
    const tabId = createTab(s, t.url)
    const tab = s.tabs.get(tabId)
    if (tab) tab.pinned = !!t.pinned
    if (t.active || !activeId) activeId = tabId
  }
  // createTab() marks each new tab active as it goes; settle on the saved one.
  if (activeId) s.activeTabId = activeId
  showActive(s)
  return true
}

function destroySession(key) {
  const s = sessions.get(key)
  if (!s) return
  for (const [, t] of s.tabs) safe(() => t.view.webContents.close())
  s.tabs.clear()
  if (s.win && !s.win.isDestroyed()) {
    const win = s.win
    s.win = null
    win.removeAllListeners('closed')
    win.destroy()
  }
  sessions.delete(key)
}

function destroyAllSessions() {
  for (const key of [...sessions.keys()]) destroySession(key)
}

// ── Read & interact ───────────────────────────────────────────────────────

async function readPage(s, tabId) {
  const t = tabFor(s, tabId)
  if (!t) return { success: false, error: 'No such tab' }
  const epoch = ++t.refEpoch
  try {
    const raw = await t.view.webContents.executeJavaScript(walkerSource(epoch), true)
    const tree = buildTree(raw.nodes, { epoch })
    // Remembered so a ref from THIS epoch that later resolves to nothing (an
    // SPA re-render swapped its DOM node for an equivalent one, without a
    // navigation and without the model calling read again) can be relocated
    // by structural similarity instead of only refused — see tryRelocate.
    // Keyed by ref string; overwritten whole on every read, so a ref from a
    // superseded epoch never finds a stale descriptor to match against.
    t.refDescriptors = new Map(
      tree.nodes.filter(n => n.ref).map(n => [n.ref, { role: n.role, name: n.name, text: n.text }])
    )
    return {
      success: true,
      url: raw.url,
      title: raw.title,
      tree: tree.text,
      truncated: tree.truncated,
      interactive_count: tree.interactiveCount,
    }
  } catch (e) {
    return { success: false, error: e.message }
  }
}

// Adaptive relocation (Scrapling-style): before refusing a ref whose exact DOM
// node is gone, try to find the SAME logical element again by matching what it
// looked like (role/name/text) against a fresh scan of the page's current
// interactive elements. Only ever returns a point when findRelocationMatch is
// confident and unambiguous — see browserTree.cjs for why a wrong relocation
// is worse than the refusal it replaces, and why the scan never touches
// window.__yogatikRefs__ (the live mapping every other outstanding ref from
// this epoch still resolves through).
async function tryRelocate(t, ref) {
  const target = t.refDescriptors && t.refDescriptors.get(ref)
  if (!target) return null
  try {
    const candidates = await t.view.webContents.executeJavaScript(relocateScanSource(), true)
    if (!Array.isArray(candidates) || !candidates.length) return null
    const idx = findRelocationMatch(target, candidates)
    if (idx == null) return null
    const p = await t.view.webContents.executeJavaScript(relocateResolverSource(idx), true)
    if (!p) return null
    return { ...p, relocated: true }
  } catch {
    return null
  }
}

// A ref resolves to a point measured NOW. A stale ref is refused outright — it
// must never fall back to a coordinate, because clicking the wrong element looks
// exactly like success. Relocation is the one exception, and it is not a
// fallback to "whatever is at that index now": it re-identifies the SAME
// element by what it looked like, and refuses just as hard when it cannot be
// sure — see tryRelocate.
async function pointFor(t, ref) {
  if (isStaleRef(ref, t.refEpoch)) {
    return { error: 'stale ref — the page changed; call read again', stale: true }
  }
  const { index } = parseRef(ref)
  try {
    const p = await t.view.webContents.executeJavaScript(refResolverSource(index), true)
    if (p) return p
    // Same epoch, but the exact element the walker saw is gone — most often
    // an SPA re-render swapped it for an equivalent one. Try to relocate it
    // before reporting stale.
    const relocated = await tryRelocate(t, ref)
    if (relocated) return relocated
    return { error: 'stale ref — element is gone; call read again', stale: true }
  } catch (e) {
    return { error: e.message }
  }
}

async function resolveTarget(t, { ref, x, y }) {
  if (ref) return pointFor(t, ref)
  if (typeof x === 'number' && typeof y === 'number') return { x, y }
  return { error: 'Provide either a ref (preferred) or x and y' }
}

async function click(s, { tabId, ref, x, y, button = 'left', double = false } = {}) {
  const t = tabFor(s, tabId)
  if (!t) return { success: false, error: 'No such tab' }
  if (t.humanControl) {
    return { success: false, error: 'Action blocked: Human has taken the wheel on this tab. Click "Hand Back" in the toolbar to resume automated control.' }
  }
  const pt = await resolveTarget(t, { ref, x, y })
  if (pt.error) return { success: false, error: pt.error, stale: !!pt.stale }
  const wc = t.view.webContents
  const base = { x: pt.x, y: pt.y, button, clickCount: double ? 2 : 1 }
  wc.sendInputEvent({ ...base, type: 'mouseDown' })
  wc.sendInputEvent({ ...base, type: 'mouseUp' })
  // `relocated` tells the model (and the tool-result the user sees) that this
  // click landed on the same logical element found again after its exact DOM
  // node was gone — never left silent, the same discipline the prompt-
  // injection guard and every other "say what happened" fix in this app follows.
  return { success: true, clicked: { x: pt.x, y: pt.y }, ref: ref || null, relocated: !!pt.relocated }
}

async function typeText(s, { tabId, ref, text, submit = false, clear = false } = {}) {
  const t = tabFor(s, tabId)
  if (!t) return { success: false, error: 'No such tab' }
  if (t.humanControl) {
    return { success: false, error: 'Action blocked: Human has taken the wheel on this tab. Click "Hand Back" in the toolbar to resume automated control.' }
  }
  if (typeof text !== 'string') return { success: false, error: 'text is required' }
  let relocated = false
  if (ref) {
    const r = await click(s, { tabId, ref })
    if (!r.success) return r
    relocated = !!r.relocated
  }
  const wc = t.view.webContents

  // Typing APPENDED to whatever the field already held. A search box the model
  // had just used, or a form the page had prefilled, silently became
  // "londonnew york" — no error, and the model reported the field as set.
  //
  // Select-all + Delete rather than assigning .value directly: a React or Vue
  // controlled input ignores a programmatic value assignment (its state never
  // changes, and the next render puts the old value back), whereas real key
  // events go through the framework's own onChange.
  if (clear) {
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'a', modifiers: [process.platform === 'darwin' ? 'meta' : 'control'] })
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'a', modifiers: [process.platform === 'darwin' ? 'meta' : 'control'] })
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Delete' })
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Delete' })
  }

  for (const ch of text) {
    wc.sendInputEvent({ type: 'char', keyCode: ch })
  }
  if (submit) {
    // keyUp as well: a handler bound to keyup (or one that tracks key state)
    // never fired, so "type and press Enter" worked on some forms and silently
    // did nothing on others. pressKey() has always sent both.
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Return' })
  }
  return { success: true, typed: text.length, cleared: !!clear, submitted: !!submit, relocated }
}

/**
 * Choose an option in a <select>.
 *
 * There is no input-event path to this: a native dropdown opens an OS-level
 * popup that sendInputEvent cannot reach, so typing at it does nothing at all
 * while reporting success. Setting .value and dispatching input+change is the
 * only way, and the events are what make React/Vue see the change.
 *
 * Matching is by value, then exact label, then case-insensitive label, then
 * index — the model rarely knows which of those it has.
 */
// Shared by both attempts below — the direct lookup and, if that fails, the
// relocated one — so the "match wanted against value/label/index, then set
// + dispatch input/change" logic exists in exactly one place rather than two
// copies that could drift.
function selectApplyScript(elExpr, wanted) {
  return `(() => {
      const wanted = ${JSON.stringify(String(wanted))}
      const el = ${elExpr}
      if (!el) return { ok: false, error: 'Element not found' }
      if (el.tagName !== 'SELECT') return { ok: false, error: 'Not a <select> element: ' + el.tagName + '. Use type or click instead.' }
      const opts = Array.from(el.options)
      let idx = opts.findIndex(o => o.value === wanted)
      if (idx < 0) idx = opts.findIndex(o => (o.label || o.text || '').trim() === wanted)
      if (idx < 0) idx = opts.findIndex(o => (o.label || o.text || '').trim().toLowerCase() === wanted.toLowerCase())
      if (idx < 0 && /^\\d+$/.test(wanted) && Number(wanted) < opts.length) idx = Number(wanted)
      if (idx < 0) {
        return { ok: false, error: 'No matching option', options: opts.slice(0, 40).map(o => ({ value: o.value, label: (o.label || o.text || '').trim() })) }
      }
      el.selectedIndex = idx
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
      return { ok: true, selected: { value: opts[idx].value, label: (opts[idx].label || opts[idx].text || '').trim(), index: idx } }
    })()`
}

async function selectOption(s, { tabId, ref, selector, value } = {}) {
  const t = tabFor(s, tabId)
  if (!t) return { success: false, error: 'No such tab' }
  if (value == null) return { success: false, error: 'value is required' }

  const cssSelector = selector || ''
  // A stale ref is refused, never degraded to "whatever is at that index now" —
  // silently changing the wrong dropdown looks exactly like success.
  if (ref && !cssSelector && isStaleRef(ref, t.refEpoch)) {
    return { success: false, stale: true, error: `${ref} is from an earlier version of this page. Call read again.` }
  }

  // Index into window.__yogatikRefs__ by the parsed NUMBER, never the ref
  // STRING — an array has no property literally named "ref_5_3", so indexing
  // by the string always misses and every by-ref select reported "Element
  // not found" even when the ref was perfectly live.
  const parsed = ref ? parseRef(ref) : null
  const directExpr = cssSelector
    ? `document.querySelector(${JSON.stringify(cssSelector)})`
    : `(window.__yogatikRefs__ && window.__yogatikRefs__[${Number(parsed?.index) || 0}]) || null`

  try {
    const out = await t.view.webContents.executeJavaScript(selectApplyScript(directExpr, value), false)
    if (out?.ok) return { success: true, ...out.selected }

    // Same-epoch relocation, same rule as click/hover/scroll: only when the
    // direct element genuinely was not found (not on a real mismatch like
    // "not a <select>" or "no matching option", which relocating cannot fix
    // and would only make more confusing), only for a ref (a selector already
    // re-queries the live DOM every time, so it cannot go stale this way),
    // and only on a confident, unambiguous match.
    if (out?.error === 'Element not found' && ref && !cssSelector) {
      const target = t.refDescriptors && t.refDescriptors.get(ref)
      if (target) {
        const candidates = await t.view.webContents.executeJavaScript(relocateScanSource(), true).catch(() => null)
        const idx = Array.isArray(candidates) ? findRelocationMatch(target, candidates) : null
        if (idx != null) {
          const relocExpr = `(window.__yogatikRelocateScan__ && window.__yogatikRelocateScan__[${idx}]) || null`
          const out2 = await t.view.webContents.executeJavaScript(selectApplyScript(relocExpr, value), false)
          if (out2?.ok) return { success: true, ...out2.selected, relocated: true }
        }
      }
    }
    return { success: false, error: out?.error || 'select failed', options: out?.options }
  } catch (err) {
    return { success: false, error: err?.message || String(err) }
  }
}

const KEYMAP = {
  enter: 'Return', return: 'Return', tab: 'Tab', escape: 'Escape', esc: 'Escape',
  backspace: 'Backspace', delete: 'Delete', up: 'Up', down: 'Down', left: 'Left',
  right: 'Right', home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown',
  space: 'Space',
}

async function pressKey(s, { tabId, keys } = {}) {
  const t = tabFor(s, tabId)
  if (!t) return { success: false, error: 'No such tab' }
  if (!keys) return { success: false, error: 'keys is required' }
  const parts = String(keys).toLowerCase().split('+').map(p => p.trim()).filter(Boolean)
  const key = parts.pop()
  const modifiers = parts.map(p => ({ ctrl: 'control', cmd: 'meta', command: 'meta' }[p] || p))
  const keyCode = KEYMAP[key] || (key && key.length === 1 ? key : null)
  if (!keyCode) return { success: false, error: `Unsupported key: ${keys}` }
  const wc = t.view.webContents
  wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
  wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
  return { success: true, keys }
}

async function scroll(s, { tabId, ref, amount = -400 } = {}) {
  const t = tabFor(s, tabId)
  if (!t) return { success: false, error: 'No such tab' }
  let pt = { x: 400, y: 400 }
  if (ref) {
    const p = await pointFor(t, ref)
    if (p.error) return { success: false, error: p.error, stale: !!p.stale }
    pt = p
  }
  t.view.webContents.sendInputEvent({
    type: 'mouseWheel', x: pt.x, y: pt.y, deltaX: 0, deltaY: amount, canScroll: true,
  })
  return { success: true, scrolled: amount, relocated: !!pt.relocated }
}

// capturePage fails with UnknownVizError when the view has not been composited
// yet — a cold capture right after the surface is created loses the race. Make
// sure the surface is on screen, then retry once before giving up.
async function screenshot(s, param = {}) {
  const tabId = typeof param === 'string' ? param : param?.tabId
  const ref = typeof param === 'object' ? param?.ref : null
  const selector = typeof param === 'object' ? param?.selector : null

  const t = tabFor(s, tabId)
  if (!t) return { success: false, error: 'No such tab' }
  const attempt = () => t.view.webContents.capturePage()
  try {
    let img = await attempt()
    if (img.isEmpty()) {
      const h = host(s)
      if (h && !h.isDestroyed() && !h.isVisible()) h.show()
      showActive(s)
      await new Promise(r => setTimeout(r, 350))
      img = await attempt()
    }
    if (img.isEmpty()) throw new Error('empty capture')

    // Optional crop to ref or selector bounding box
    if (ref || selector) {
      const rect = await t.view.webContents.executeJavaScript(`(() => {
        let el = null
        if (${JSON.stringify(ref || '')} && window.__yogatikRefs__) {
          el = window.__yogatikRefs__[${JSON.stringify(ref || '')}]
        }
        if (!el && ${JSON.stringify(selector || '')}) {
          el = document.querySelector(${JSON.stringify(selector || '')})
        }
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { x: Math.max(0, Math.round(r.x)), y: Math.max(0, Math.round(r.y)), width: Math.round(r.width), height: Math.round(r.height) }
      })()`, false).catch(() => null)

      if (rect && rect.width > 0 && rect.height > 0) {
        const size = img.getSize()
        const cropX = Math.min(rect.x, size.width - 1)
        const cropY = Math.min(rect.y, size.height - 1)
        const cropW = Math.min(rect.width, size.width - cropX)
        const cropH = Math.min(rect.height, size.height - cropY)
        if (cropW > 0 && cropH > 0) {
          img = img.crop({ x: cropX, y: cropY, width: cropW, height: cropH })
        }
      }
    }

    return { success: true, image: img.toDataURL() }
  } catch (e2) {
    return { success: false, error: `Could not capture the page (${e2.message}). The browser may still be painting.` }
  }
}

async function hover(s, { tabId, ref, x, y } = {}) {
  const t = tabFor(s, tabId)
  if (!t) return { success: false, error: 'No such tab' }
  const pt = await resolveTarget(t, { ref, x, y })
  if (pt.error) return { success: false, error: pt.error, stale: !!pt.stale }
  t.view.webContents.sendInputEvent({ type: 'mouseMove', x: pt.x, y: pt.y })
  return { success: true, hovered: { x: pt.x, y: pt.y }, ref: ref || null, relocated: !!pt.relocated }
}

async function printToPDF(s, { tabId, landscape = false } = {}) {
  const t = tabFor(s, tabId)
  if (!t) return { success: false, error: 'No such tab' }
  try {
    const data = await t.view.webContents.printToPDF({ landscape: !!landscape })
    return { success: true, pdfBase64: data.toString('base64'), bytes: data.length }
  } catch (err) {
    return { success: false, error: err?.message || String(err) }
  }
}

async function handleCookies(s, { tabId, action = 'get', name, value, domain } = {}) {
  const t = tabFor(s, tabId)
  if (!t) return { success: false, error: 'No such tab' }
  try {
    const currentUrl = t.view.webContents.getURL() || ''
    const ses = t.view.webContents.session
    if (action === 'clear') {
      await ses.clearStorageData({ storages: ['cookies'] })
      return { success: true, cleared: true }
    }
    if (action === 'set' && name && value) {
      await ses.cookies.set({ url: currentUrl, name, value, domain: domain || undefined })
      return { success: true, set: { name, value } }
    }
    const cookieList = await ses.cookies.get(currentUrl ? { url: currentUrl } : {})
    return { success: true, count: cookieList.length, cookies: cookieList.map(c => ({ name: c.name, domain: c.domain, path: c.path, secure: c.secure })) }
  } catch (err) {
    return { success: false, error: err?.message || String(err) }
  }
}

async function handleStorage(s, { tabId, type = 'local' } = {}) {
  const t = tabFor(s, tabId)
  if (!t) return { success: false, error: 'No such tab' }
  try {
    const targetStorage = type === 'session' ? 'sessionStorage' : 'localStorage'
    const items = await t.view.webContents.executeJavaScript(
      `(() => {
        try {
          const store = window.${targetStorage}
          const out = {}
          for (let i = 0; i < store.length; i++) {
            const k = store.key(i)
            out[k] = store.getItem(k)
          }
          return out
        } catch (e) {
          return { error: e.message }
        }
      })()`,
      false,
    )
    return { success: true, storageType: targetStorage, items }
  } catch (err) {
    return { success: false, error: err?.message || String(err) }
  }
}

// ── Zoom ──────────────────────────────────────────────────────────────────

function zoomTab(s, { tabId, direction } = {}) {
  const t = tabFor(s, tabId)
  if (!t) return { success: false, error: 'No such tab' }
  if (!['in', 'out', 'reset'].includes(direction)) return { success: false, error: 'direction must be "in", "out" or "reset"' }
  const wc = t.view.webContents
  const next = stepZoom(safe(() => wc.getZoomFactor(), 1), direction)
  wc.setZoomFactor(next)
  // Persist per-site so the same hostname comes back at this zoom next visit.
  try {
    const url = safe(() => wc.getURL(), '')
    const host = url ? new URL(url).hostname : ''
    if (host && !isNewTabUrl(url)) {
      const siteZoom = getSetting('siteZoom') || {}
      const updated = (typeof siteZoom === 'object' && !Array.isArray(siteZoom)) ? siteZoom : {}
      if (direction === 'reset') delete updated[host]
      else updated[host] = Math.round(next * 100)
      setSetting('siteZoom', updated)
    }
  } catch {}
  syncTabBar(s)
  return { success: true, zoomFactor: next, zoomPercent: Math.round(next * 100) }
}

// ── Find in page ──────────────────────────────────────────────────────────
//
// webContents.findInPage() does not return a promise — results arrive later
// as a 'found-in-page' event, keyed by the request id it hands back
// synchronously. That id is not useful to a caller waiting for a RESULT, so
// this waits for the next finalUpdate instead and resolves with the count —
// the shape an address-bar-style find UI actually needs (X of Y matches).

async function findInPage(s, { tabId, text, forward = true, findNext = false } = {}) {
  const t = tabFor(s, tabId)
  if (!t) return { success: false, error: 'No such tab' }
  const wc = t.view.webContents
  const query = String(text || '')
  if (!query.trim()) {
    wc.stopFindInPage('clearSelection')
    return { success: true, stopped: true }
  }
  return new Promise((resolve) => {
    let settled = false
    const done = (payload) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      wc.removeListener('found-in-page', onFound)
      resolve(payload)
    }
    const onFound = (_e, result) => {
      // Chrome fires several partial updates while a page is still being
      // searched (async, off the main thread) before the final tally — only
      // the LAST one is the count a UI should actually display.
      if (!result.finalUpdate) return
      done({ success: true, matches: result.matches, activeMatchOrdinal: result.activeMatchOrdinal })
    }
    wc.on('found-in-page', onFound)
    // A page findInPage() never completing (rare, but possible on a huge or
    // still-loading document) must not hang the IPC call forever.
    const timer = setTimeout(() => done({ success: true, matches: 0, activeMatchOrdinal: 0, timeout: true }), 5000)
    try {
      wc.findInPage(query, { forward: !!forward, findNext: !!findNext, matchCase: false })
    } catch (err) {
      done({ success: false, error: err?.message || String(err) })
    }
  })
}

function stopFindInPage(s, { tabId, action = 'clearSelection' } = {}) {
  const t = tabFor(s, tabId)
  if (!t) return { success: false, error: 'No such tab' }
  t.view.webContents.stopFindInPage(action === 'keepSelection' ? 'keepSelection' : 'clearSelection')
  return { success: true }
}

// ── Downloads ─────────────────────────────────────────────────────────────
//
// Every WebContentsView created above shares Electron's default session (no
// `partition` was ever set — deliberately, so the agent browser sees the
// same cookies/logins as the rest of the app), which means 'will-download'
// fires from ONE place for every tab across every conversation. The event's
// third argument is the initiating webContents, which is the only way to
// attribute a download back to the tab/session that triggered it.

const DOWNLOAD_CAP = 200
const downloads = new Map() // id -> record (JSON-serialisable, crosses IPC)
const downloadItems = new Map() // id -> live DownloadItem (main-process only, for cancel)
let downloadSeq = 0
let downloadsWired = false

function findTabOwner(wc) {
  for (const s of sessions.values()) {
    for (const [tabId, t] of s.tabs) {
      if (t.view.webContents === wc) return { sessionKey: s.key, tabId }
    }
  }
  return null
}

function pruneDownloads() {
  if (downloads.size <= DOWNLOAD_CAP) return
  // Never evict something still in flight — only completed/cancelled/failed
  // entries are eligible, oldest first.
  const evictable = [...downloads.values()]
    .filter(d => d.state !== 'progressing')
    .sort((a, b) => a.startedAt - b.startedAt)
  for (const d of evictable) {
    if (downloads.size <= DOWNLOAD_CAP) break
    downloads.delete(d.id)
    downloadItems.delete(d.id)
  }
}

function broadcastDownload(rec) {
  const s = rec.sessionKey ? sessions.get(rec.sessionKey) : null
  if (s?.mode === 'window' && s.win && !s.win.isDestroyed()) {
    safe(() => s.win.webContents.executeJavaScript(`window.__setDownload && window.__setDownload(${JSON.stringify(rec)})`).catch(() => {}))
  }
  safeSend(mainWindowGetter(), 'browser:download', rec)
}

function wireDownloads() {
  if (downloadsWired) return
  downloadsWired = true
  electronSession.defaultSession.on('will-download', (_event, item, wc) => {
    const owner = findTabOwner(wc)
    const id = `dl-${++downloadSeq}`
    const rec = {
      id,
      filename: item.getFilename(),
      url: item.getURL(),
      state: 'progressing',
      receivedBytes: 0,
      totalBytes: item.getTotalBytes(),
      savePath: null,
      startedAt: Date.now(),
      tabId: owner?.tabId || null,
      sessionKey: owner?.sessionKey || null,
    }
    downloads.set(id, rec)
    downloadItems.set(id, item)
    pruneDownloads()
    const push = () => {
      rec.receivedBytes = safe(() => item.getReceivedBytes(), rec.receivedBytes)
      rec.savePath = safe(() => item.getSavePath(), rec.savePath)
      broadcastDownload(rec)
    }
    item.on('updated', (_e2, state) => { rec.state = state; push() })
    item.once('done', (_e2, state) => {
      rec.state = state
      push()
      // The item is only needed for cancel(), which is meaningless once done.
      downloadItems.delete(id)
    })
    push()
  })
}

// Scoped by conversationId key directly (not a session object) so a
// conversation whose browser was never opened — no session, nothing to be
// "unscoped" about — correctly reports zero downloads rather than every
// download from every other conversation.
function listDownloads(conversationKey, { limit } = {}) {
  const n = Math.min(Math.max(1, Number(limit) || 50), DOWNLOAD_CAP)
  const key = conversationKey || '__default__'
  const scoped = [...downloads.values()]
    .filter(d => d.sessionKey === key)
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, n)
  return { success: true, downloads: scoped }
}

function findDownload(id) {
  return downloads.get(id) || null
}

// Shared by the panel's invoke-based bridge and the window-mode toolbar's
// fire-and-forget tab-action channel, so the two surfaces cannot drift on
// what "cancel"/"open"/"show" actually do.
function cancelDownloadById(id) {
  const d = findDownload(id)
  if (!d) return { success: false, error: 'No such download' }
  const item = downloadItems.get(id)
  if (!item) return { success: false, error: 'Download already finished' }
  try { item.cancel() } catch (err) { return { success: false, error: err?.message || String(err) } }
  return { success: true }
}

function openDownloadById(id) {
  const d = findDownload(id)
  if (!d || !d.savePath) return { success: false, error: 'No such download' }
  shell.openPath(d.savePath)
  return { success: true }
}

function showDownloadById(id) {
  const d = findDownload(id)
  if (!d || !d.savePath) return { success: false, error: 'No such download' }
  shell.showItemInFolder(d.savePath)
  return { success: true }
}

// ── CDP: file upload + network inspection ───────────────────────────────
//
// Electron's own Chromium already speaks CDP (webContents.debugger) — this is
// how the app gets Puppeteer/Playwright-grade capability (real file inputs,
// real request logging) without bundling a second browser engine.

const NETWORK_CAP = 200

function pushNetwork(t, entry) {
  t.network.push(entry)
  if (t.network.length > NETWORK_CAP) t.network.splice(0, t.network.length - NETWORK_CAP)
}

// Idempotent: safe to call before every upload/network action. Attaching a
// debugger that is already attached throws — caught and ignored, since it
// means the earlier attach already wired everything this call needs.
async function ensureDebugger(t) {
  const wc = t.view.webContents
  const dbg = wc.debugger
  if (!t.debuggerAttached) {
    try {
      dbg.attach('1.3')
      t.debuggerAttached = true
    } catch (e) {
      // "already attached" is not an error for our purposes; anything else is.
      if (!/already attach/i.test(String(e?.message || e))) throw e
      t.debuggerAttached = true
    }
  }
  // Detaching (devtools opened, tab closed, crash) must flip the flag back, or
  // the next call believes the domain is still enabled when it is not.
  if (!t._debuggerDetachWired) {
    dbg.on('detach', () => { t.debuggerAttached = false; t.debuggerWired = false })
    t._debuggerDetachWired = true
  }
  if (!t.debuggerWired) {
    dbg.on('message', (_e, method, params) => {
      if (method === 'Network.requestWillBeSent') {
        t.pendingRequests.set(params.requestId, {
          url: params.request?.url, method: params.request?.method, at: Date.now(),
        })
      } else if (method === 'Network.responseReceived') {
        const pending = t.pendingRequests.get(params.requestId)
        pushNetwork(t, {
          requestId: params.requestId,
          url: params.response?.url || pending?.url,
          method: pending?.method || null,
          status: params.response?.status,
          statusText: params.response?.statusText,
          mimeType: params.response?.mimeType,
          type: params.type,
          failed: false,
          at: Date.now(),
        })
      } else if (method === 'Network.loadingFailed') {
        const pending = t.pendingRequests.get(params.requestId)
        pushNetwork(t, {
          requestId: params.requestId,
          url: pending?.url || null,
          method: pending?.method || null,
          status: null,
          errorText: params.errorText,
          type: params.type,
          failed: true,
          at: Date.now(),
        })
        t.pendingRequests.delete(params.requestId)
      } else if (method === 'Network.loadingFinished') {
        t.pendingRequests.delete(params.requestId)
      }
    })
    t.debuggerWired = true
  }
  await dbg.sendCommand('Network.enable')
  await dbg.sendCommand('DOM.enable')
}

// DOM.setFileInputFiles is the ONLY way to put real files into a page's
// <input type=file> from outside it — a page never exposes a settable .value
// on one (browsers refuse it, for the obvious reason). This is genuinely a
// gap the ref/click/type system cannot cover, not a duplicate of `type`.
async function uploadFiles(s, { tabId, ref, files } = {}) {
  const t = tabFor(s, tabId)
  if (!t) return { success: false, error: 'No such tab' }
  if (!ref) return { success: false, error: 'ref is required — read the page first and pass the file input\'s ref' }
  if (isStaleRef(ref, t.refEpoch)) {
    return { success: false, error: 'stale ref — the page changed; call read again', stale: true }
  }
  if (!Array.isArray(files) || !files.length || files.some(f => typeof f !== 'string' || !f.trim())) {
    return { success: false, error: 'files is required — a non-empty array of absolute file paths. Use file_dialog to let the user pick real files first.' }
  }
  const { index } = parseRef(ref)
  const dbg = t.view.webContents.debugger
  try {
    await ensureDebugger(t)
    const evalRes = await dbg.sendCommand('Runtime.evaluate', {
      expression: elementRefExpression(index),
      returnByValue: false,
    })
    if (evalRes.exceptionDetails) {
      // The page-side throw (e.g. "ref does not point at a file input") is the
      // most actionable message available — surface it verbatim.
      const msg = evalRes.exceptionDetails.exception?.description
        || evalRes.exceptionDetails.text || 'element could not be resolved'
      return { success: false, error: msg }
    }
    if (!evalRes.result?.objectId) {
      return { success: false, error: 'stale ref — element is gone; call read again', stale: true }
    }
    await dbg.sendCommand('DOM.setFileInputFiles', {
      files,
      objectId: evalRes.result.objectId,
    })
    return { success: true, uploaded: files.length, ref }
  } catch (err) {
    return { success: false, error: err?.message || String(err) }
  }
}

async function readNetwork(s, { tabId, limit } = {}) {
  const t = tabFor(s, tabId)
  if (!t) return { success: false, error: 'No such tab' }
  try {
    await ensureDebugger(t)
  } catch (err) {
    return { success: false, error: err?.message || String(err) }
  }
  const n = Math.min(Math.max(1, Number(limit) || 50), NETWORK_CAP)
  return {
    success: true,
    url: safe(() => t.view.webContents.getURL(), ''),
    requests: t.network.slice(-n).reverse(),
    count: t.network.length,
    note: t.network.length
      ? 'Newest first. Capture began when network inspection was first requested on this page — requests made before that are not included.'
      : 'No requests captured yet. Network inspection just attached; reload or navigate, then call again.',
  }
}

// ── IPC ───────────────────────────────────────────────────────────────────

function registerBrowserControl(first, second) {
  const getMainWindow = typeof first === 'function' ? first : (typeof second === 'function' ? second : () => null)
  mainWindowGetter = getMainWindow
  // Session-wide, wired once regardless of how many conversations' browser
  // sessions come and go — 'will-download' fires on the shared default
  // session, not per-tab.
  wireDownloads()

  // conversationId is supplied by the renderer as an opaque key, exactly like the
  // workspace-roots ctx. It names a session, never a filesystem path.
  const S = (p, mode) => ensureSession(p && p.conversationId, mode || (p && p.display))

  ipcMain.handle('browser:navigate', async (_e, p = {}) => {
    const s = S(p)
    let tabId = p.tabId
    if (!s.tabs.size) tabId = createTab(s, null)
    const res = await navigate(s, tabId, p.url)
    showActive(s)
    return { ...res, tabId: tabId || s.activeTabId, mode: s.mode }
  })

  ipcMain.handle('browser:read', (_e, p = {}) => readPage(S(p), p.tabId))
  ipcMain.handle('browser:click', (_e, p = {}) => click(S(p), p))
  ipcMain.handle('browser:hover', (_e, p = {}) => hover(S(p), p))
  ipcMain.handle('browser:type', (_e, p = {}) => typeText(S(p), p))
  ipcMain.handle('browser:select', (_e, p = {}) => selectOption(S(p), p))
  ipcMain.handle('browser:upload', (_e, p = {}) => uploadFiles(S(p), p))
  ipcMain.handle('browser:key', (_e, p = {}) => pressKey(S(p), p))
  ipcMain.handle('browser:scroll', (_e, p = {}) => scroll(S(p), p))
  ipcMain.handle('browser:screenshot', (_e, p = {}) => screenshot(S(p), p))
  ipcMain.handle('browser:pdf', (_e, p = {}) => printToPDF(S(p), p))
  ipcMain.handle('browser:cookies', (_e, p = {}) => handleCookies(S(p), p))
  ipcMain.handle('browser:storage', (_e, p = {}) => handleStorage(S(p), p))
  ipcMain.handle('browser:zoom', (_e, p = {}) => zoomTab(S(p), p))
  ipcMain.handle('browser:find', (_e, p = {}) => findInPage(S(p), p))
  ipcMain.handle('browser:find-stop', (_e, p = {}) => stopFindInPage(S(p), p))

  ipcMain.handle('browser:downloads', (_e, p = {}) => listDownloads(p.conversationId, p))
  ipcMain.handle('browser:cancel-download', (_e, p = {}) => cancelDownloadById(p?.id))
  ipcMain.handle('browser:open-download', (_e, p = {}) => openDownloadById(p?.id))
  ipcMain.handle('browser:show-download', (_e, p = {}) => showDownloadById(p?.id))

  ipcMain.handle('browser:assert', async (_e, p = {}) => {
    const s = S(p)
    const t = tabFor(s, p.tabId)
    if (!t) return { success: false, error: 'No such tab' }
    const type = String(p.type || 'text').toLowerCase()
    const target = String(p.target || p.selector || '')
    const expected = p.expected != null ? p.expected : p.value
    const timeout = Math.min(Math.max(500, Number(p.timeout) || 4000), 20000)
    const started = Date.now()

    while (Date.now() - started < timeout) {
      try {
        const check = await t.view.webContents.executeJavaScript(`(() => {
          try {
            if (${JSON.stringify(type)} === 'text') {
              const bodyText = document.body ? document.body.innerText || '' : ''
              const exp = ${JSON.stringify(String(expected || ''))}
              if (${JSON.stringify(target)}) {
                const el = document.querySelector(${JSON.stringify(target)})
                if (!el) return { passed: false, actual: null, error: 'Target element not found: ' + ${JSON.stringify(target)} }
                const txt = el.innerText || el.textContent || ''
                return { passed: txt.includes(exp), actual: txt.slice(0, 300) }
              }
              return { passed: bodyText.includes(exp), actual: bodyText.slice(0, 300) }
            }
            if (${JSON.stringify(type)} === 'element' || ${JSON.stringify(type)} === 'visible') {
              const el = document.querySelector(${JSON.stringify(target)})
              if (!el) return { passed: false, actual: 'not_found' }
              const rect = el.getBoundingClientRect()
              const style = window.getComputedStyle(el)
              const isVisible = rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0'
              return { passed: isVisible, actual: isVisible ? 'visible' : 'hidden', tagName: el.tagName }
            }
            if (${JSON.stringify(type)} === 'count') {
              const els = document.querySelectorAll(${JSON.stringify(target)})
              const expCount = Number(${JSON.stringify(expected)})
              return { passed: els.length === expCount, actual: els.length, expected: expCount }
            }
            if (${JSON.stringify(type)} === 'attribute') {
              const el = document.querySelector(${JSON.stringify(target)})
              if (!el) return { passed: false, actual: null, error: 'Element not found' }
              const attrName = ${JSON.stringify(String(p.attribute || ''))}
              const val = el.getAttribute(attrName)
              const expVal = ${JSON.stringify(String(expected ?? ''))}
              return { passed: expVal ? val === expVal : val !== null, actual: val }
            }
            if (${JSON.stringify(type)} === 'url') {
              const cur = window.location.href
              const exp = ${JSON.stringify(String(expected || ''))}
              return { passed: cur.includes(exp), actual: cur }
            }
            if (${JSON.stringify(type)} === 'title') {
              const cur = document.title
              const exp = ${JSON.stringify(String(expected || ''))}
              return { passed: cur.includes(exp), actual: cur }
            }
            return { passed: false, error: 'Unknown assertion type: ' + ${JSON.stringify(type)} }
          } catch (e) {
            return { passed: false, error: e.message }
          }
        })()`, false)

        if (check && check.passed) {
          return { success: true, passed: true, type, target, expected, actual: check.actual, waitedMs: Date.now() - started }
        }
      } catch { /* page navigating */ }
      await new Promise(r => setTimeout(r, 200))
    }

    return {
      success: true,
      passed: false,
      type,
      target,
      expected,
      message: `Assertion failed: expected ${type} "${target || expected}" within ${timeout}ms`,
      waitedMs: Date.now() - started,
    }
  })

  ipcMain.handle('browser:audit-a11y', async (_e, p = {}) => {
    const s = S(p)
    const t = tabFor(s, p.tabId)
    if (!t) return { success: false, error: 'No such tab' }
    try {
      const result = await t.view.webContents.executeJavaScript(`(() => {
        const issues = []
        let idCount = {}
        
        // 1. Missing image alt
        document.querySelectorAll('img:not([alt])').forEach(img => {
          issues.push({
            rule: 'image-alt',
            severity: 'critical',
            message: 'Image missing alt attribute',
            selector: img.src ? 'img[src*="' + img.src.split('/').pop().slice(0, 30) + '"]' : 'img',
            snippet: img.outerHTML.slice(0, 150),
          })
        })

        // 2. Unlabeled form controls
        document.querySelectorAll('input:not([type="hidden"]):not([type="submit"]):not([type="button"]), select, textarea').forEach(el => {
          const id = el.id
          const hasLabel = (id && document.querySelector('label[for="' + id + '"]')) ||
                          el.closest('label') ||
                          el.getAttribute('aria-label') ||
                          el.getAttribute('aria-labelledby') ||
                          el.getAttribute('title') ||
                          el.getAttribute('placeholder')
          if (!hasLabel) {
            issues.push({
              rule: 'form-label',
              severity: 'serious',
              message: 'Form control lacks accessible label or aria-label',
              selector: el.tagName.toLowerCase() + (el.id ? '#' + el.id : (el.name ? '[name="' + el.name + '"]' : '')),
              snippet: el.outerHTML.slice(0, 150),
            })
          }
        })

        // 3. Buttons / Links without accessible name
        document.querySelectorAll('button, a[href]').forEach(el => {
          const text = (el.innerText || el.textContent || '').trim()
          const aria = el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.getAttribute('title')
          const img = el.querySelector('img[alt]')
          if (!text && !aria && !img) {
            issues.push({
              rule: 'button-name',
              severity: 'serious',
              message: (el.tagName === 'BUTTON' ? 'Button' : 'Link') + ' has no text, aria-label, or title',
              selector: el.tagName.toLowerCase() + (el.id ? '#' + el.id : (el.className ? '.' + el.className.split(' ')[0] : '')),
              snippet: el.outerHTML.slice(0, 150),
            })
          }
        })

        // 4. Duplicate IDs
        document.querySelectorAll('[id]').forEach(el => {
          const id = el.id.trim()
          if (id) {
            idCount[id] = (idCount[id] || 0) + 1
            if (idCount[id] === 2) {
              issues.push({
                rule: 'duplicate-id',
                severity: 'moderate',
                message: 'Duplicate ID attribute on page: "#' + id + '"',
                selector: '#' + id,
              })
            }
          }
        })

        // 5. Document language
        if (!document.documentElement.lang) {
          issues.push({
            rule: 'html-has-lang',
            severity: 'moderate',
            message: '<html> element does not have a [lang] attribute',
            selector: 'html',
          })
        }

        // 6. Heading hierarchy check
        const h1s = document.querySelectorAll('h1')
        if (h1s.length === 0) {
          issues.push({
            rule: 'page-has-h1',
            severity: 'moderate',
            message: 'Page has no <h1> primary heading',
            selector: 'body',
          })
        } else if (h1s.length > 1) {
          issues.push({
            rule: 'single-h1',
            severity: 'minor',
            message: 'Page has multiple (' + h1s.length + ') <h1> headings',
            selector: 'h1',
          })
        }

        const counts = { critical: 0, serious: 0, moderate: 0, minor: 0 }
        issues.forEach(i => { counts[i.severity] = (counts[i.severity] || 0) + 1 })
        const score = Math.max(0, 100 - (counts.critical * 25 + counts.serious * 15 + counts.moderate * 8 + counts.minor * 3))

        return {
          url: window.location.href,
          title: document.title,
          score,
          totalIssues: issues.length,
          severityCounts: counts,
          issues: issues.slice(0, 50),
        }
      })()`, false)

      return { success: true, ...result }
    } catch (err) {
      return { success: false, error: err?.message || String(err) }
    }
  })

  ipcMain.handle('browser:new-tab', async (_e, p = {}) => {
    const s = S(p)
    const tabId = createTab(s, null)
    const res = p.url ? await navigate(s, tabId, p.url) : { success: true }
    showActive(s)
    return { ...res, tabId, tabs: listTabs(s), mode: s.mode }
  })

  ipcMain.handle('browser:list-tabs', (_e, p = {}) => {
    const s = getSession(p.conversationId)
    return { success: true, tabs: s ? listTabs(s) : [], mode: s ? s.mode : null }
  })

  // One-shot pull, for the panel toolbar to seed its address bar / back-forward
  // state on mount rather than sitting blank until the next push event.
  ipcMain.handle('browser:get-nav-state', (_e, p = {}) => {
    const s = getSession(p.conversationId)
    return { success: true, ...(s ? navSnapshot(s) : { tabs: [], activeTabId: null, url: '', canGoBack: false, canGoForward: false, loading: false }) }
  })

  ipcMain.handle('browser:select-tab', (_e, p = {}) => {
    const s = S(p)
    if (!s.tabs.has(p.tabId)) return { success: false, error: 'No such tab' }
    s.activeTabId = p.tabId
    showActive(s)
    return { success: true, tabs: listTabs(s) }
  })

  ipcMain.handle('browser:close-tab', (_e, p = {}) => closeTab(S(p), p.tabId))

  // ── evaluate / get-html / wait-for ────────────────────────────────────────
  //
  // The tool schema has advertised `evaluate`, `extract_text` and `wait_for`
  // since it was written, and NONE of them could work: the first two needed
  // bridge methods that did not exist ("evaluate is not supported by this
  // browser bridge version"), and wait_for fell back to string-matching a CSS
  // selector against the ACCESSIBILITY TREE, which essentially never matches —
  // so it polled for ten seconds and reported a timeout.
  //
  // That is the same class of failure as the missing `reload`: the model is
  // told a capability exists, reaches for it, and concludes the whole tool is
  // broken. "Verify the UI on localhost" reaches for exactly these.
  //
  // SECURITY: this runs model-written JavaScript in a real browsing context
  // that may hold the user's logged-in sessions. It is not sandboxed and
  // cannot be — that is the point of the tool. It is reachable only on desktop,
  // only behind the SHELL/BROWSER entitlement, and only through a tool the
  // permission layer classifies as destructive. Do not widen it further.
  ipcMain.handle('browser:evaluate', async (_e, p = {}) => {
    const s = S(p)
    const t = tabFor(s, p.tabId)
    if (!t) return { success: false, error: 'No such tab' }
    const expression = String(p.expression ?? '')
    if (!expression.trim()) return { success: false, error: 'expression is required' }
    try {
      // userGesture:false — a script must not be able to trigger things the
      // page only allows in response to a real click (popups, autoplay,
      // permission prompts).
      // Wrapped so a bare expression AND a statement body both work: the model
      // writes both, and `executeJavaScript('const x = 1; x')` throws.
      //
      // The retry must fire ONLY on a SyntaxError. A blanket `.catch(retry)`
      // re-ran the expression whenever the FIRST form rejected at runtime — so
      // `document.querySelector('#buy').click()` that threw after clicking
      // executed a second time. Double-clicking Buy because the first attempt
      // errored is not a recoverable mistake.
      let value
      try {
        value = await t.view.webContents.executeJavaScript(`(async () => { return (${expression}) })()`, false)
      } catch (first) {
        const isSyntax = first?.name === 'SyntaxError'
          || /SyntaxError|Unexpected (token|identifier|end of input)/i.test(String(first?.message || first))
        if (!isSyntax) throw first
        // Statement-body form. Safe to run now: the expression form never
        // reached execution, so nothing has happened yet.
        value = await t.view.webContents.executeJavaScript(`(async () => { ${expression} })()`, false)
      }
      // The result crosses IPC, so it must be structured-cloneable. A DOM node
      // or a function is not, and would arrive as an opaque failure.
      let result = value
      try { result = JSON.parse(JSON.stringify(value ?? null)) } catch { result = String(value) }
      // `document.body.innerHTML` on a real page is megabytes, and every byte
      // of it lands in the model's context. Truncate and say so.
      const MAX_RESULT = 100_000
      if (typeof result === 'string' && result.length > MAX_RESULT) {
        return {
          success: true,
          result: result.slice(0, MAX_RESULT),
          truncated: true,
          totalLength: result.length,
          note: `Result truncated to ${MAX_RESULT} characters. Narrow the expression, or use extract_text.`,
        }
      }
      return { success: true, result }
    } catch (err) {
      // A page-script error is a RESULT the model can act on, not a tool
      // failure — it usually means the selector was wrong.
      return { success: false, error: `Script error: ${err?.message || err}` }
    }
  })

  ipcMain.handle('browser:get-html', async (_e, p = {}) => {
    const s = S(p)
    const t = tabFor(s, p.tabId)
    if (!t) return { success: false, error: 'No such tab' }
    try {
      const html = await t.view.webContents.executeJavaScript(
        'document.documentElement.outerHTML', false,
      )
      return { success: true, html: String(html || '').slice(0, 2_000_000) }
    } catch (err) {
      return { success: false, error: err?.message || String(err) }
    }
  })

  // A REAL wait: polled IN THE PAGE against the live DOM, so a CSS selector
  // means what the model thinks it means.
  ipcMain.handle('browser:wait-for', async (_e, p = {}) => {
    const s = S(p)
    const t = tabFor(s, p.tabId)
    if (!t) return { success: false, error: 'No such tab' }
    const selector = String(p.selector ?? '')
    if (!selector.trim()) return { success: false, error: 'selector is required' }
    const timeout = Math.min(Math.max(1000, Number(p.timeout) || 10000), 30000)
    const started = Date.now()

    while (Date.now() - started < timeout) {
      try {
        // JSON.stringify, not string interpolation: a selector containing a
        // quote would otherwise terminate the literal and change the script.
        const found = await t.view.webContents.executeJavaScript(
          `!!document.querySelector(${JSON.stringify(selector)})`, false,
        )
        if (found) return { success: true, found: selector, waitedMs: Date.now() - started }
      } catch { /* mid-navigation: the context is being replaced, keep waiting */ }
      await new Promise(r => setTimeout(r, 250))
    }
    // "Timed out waiting for #root > *" with no context is unactionable — it
    // does not say WHICH PAGE was being watched, and the commonest cause is
    // that the tab was never navigated there in the first place. Report the
    // url, the title and whether anything rendered at all.
    let where = { url: safe(() => t.view.webContents.getURL(), ''), title: '', bodyLength: 0 }
    try {
      const probe = await t.view.webContents.executeJavaScript(
        '({ title: document.title, bodyLength: (document.body?.innerText || "").trim().length,' +
        ' readyState: document.readyState })', false,
      )
      where = { ...where, ...probe }
    } catch { /* the page is not scriptable; the url alone still helps */ }

    const errs = t.console.filter(l => l.level === 'error').slice(-5)
    return {
      success: false,
      url: where.url,
      title: where.title,
      ready_state: where.readyState,
      visible_text_length: where.bodyLength,
      console_errors: errs,
      error:
        `Timed out after ${timeout}ms waiting for "${selector}" on ${where.url || 'an unknown page'}. ` +
        (where.bodyLength === 0
          ? 'Nothing has rendered on that page at all' + (errs.length ? ` and it logged ${errs.length} console error(s)` : '') + '. '
          : `The page has ${where.bodyLength} characters of visible text, so the selector is probably wrong. `) +
        'Use action "diagnose" for a full report, or "read" to see the actual elements.',
    }
  })

  ipcMain.handle('browser:network', (_e, p = {}) => readNetwork(S(p), p))

  ipcMain.handle('browser:console', (_e, p = {}) => {
    const s = S(p)
    const t = tabFor(s, p.tabId)
    if (!t) return { success: false, error: 'No such tab' }
    const level = String(p.level || 'all')
    const wanted = level === 'errors'
      ? (l) => l.level === 'error'
      : level === 'warnings'
        ? (l) => l.level === 'error' || l.level === 'warning'
        : () => true
    const logs = t.console.filter(wanted).slice(-Number(p.limit || 100))
    return {
      success: true,
      url: safe(() => t.view.webContents.getURL(), ''),
      logs,
      failed_requests: t.failed.slice(-20),
      errors: t.console.filter(l => l.level === 'error').length,
      warnings: t.console.filter(l => l.level === 'warning').length,
    }
  })

  /**
   * ONE call that answers "is this page actually working".
   *
   * MEASURED: a "verify the UI on localhost" turn spent 27 steps and still
   * failed. The model has to navigate, guess a selector, wait for it, time out
   * with no idea what page it is on, then invent `window.__errors` to look for
   * problems. Every one of those is a round trip, and the round cap kills the
   * turn before it can answer.
   *
   * This is the shape of the question that was actually being asked, so it is
   * the shape of the tool: navigate if asked, wait for the app to render,
   * report what is on the page and everything that went wrong.
   */
  ipcMain.handle('browser:diagnose', async (_e, p = {}) => {
    const s = S(p)
    let t = tabFor(s, p.tabId)
    if (p.url) {
      const tabId = t ? (p.tabId || s.activeTabId) : createTab(s, null)
      await navigate(s, tabId, p.url)
      t = tabFor(s, tabId)
    }
    if (!t) return { success: false, error: 'No tab is open. Pass a url to open one.' }
    const wc = t.view.webContents
    const budget = Math.min(Math.max(1000, Number(p.timeout) || 12000), 30000)
    const started = Date.now()

    // Wait for the app to actually RENDER, not merely for the document to
    // load. A single-page app serves an empty <div id="root"> instantly; the
    // interesting question is whether anything mounted into it.
    const probe = `(() => {
      const body = document.body
      const mounts = ['#root', '#app', 'main', '[data-reactroot]']
      let mounted = false, mountSel = null
      for (const sel of mounts) {
        const el = document.querySelector(sel)
        if (el && el.children.length > 0) { mounted = true; mountSel = sel; break }
      }
      const text = (body ? body.innerText || '' : '').trim()
      return {
        readyState: document.readyState,
        title: document.title,
        mounted,
        mountSelector: mountSel,
        textLength: text.length,
        sample: text.slice(0, 1500),
        headings: [...document.querySelectorAll('h1,h2')].slice(0, 10).map(h => h.innerText.trim()).filter(Boolean),
        interactive: document.querySelectorAll('button,a[href],input,select,textarea').length,
      }
    })()`

    let snap = null
    while (Date.now() - started < budget) {
      try {
        snap = await wc.executeJavaScript(probe, false)
        if (snap && (snap.mounted || snap.textLength > 0)) break
      } catch { /* mid-navigation: the execution context is being replaced */ }
      await new Promise(r => setTimeout(r, 300))
    }

    const errors = t.console.filter(l => l.level === 'error')
    const warnings = t.console.filter(l => l.level === 'warning')
    const url = safe(() => wc.getURL(), '')

    return {
      success: true,
      url,
      title: snap?.title || safe(() => wc.getTitle(), ''),
      // The verdict, stated plainly, so the model does not have to infer it
      // from four separate fields and get it wrong.
      rendered: !!(snap && (snap.mounted || snap.textLength > 20)),
      ready_state: snap?.readyState || 'unknown',
      mounted_into: snap?.mountSelector || null,
      visible_text_length: snap?.textLength ?? 0,
      text_sample: snap?.sample || '',
      headings: snap?.headings || [],
      interactive_elements: snap?.interactive ?? 0,
      console_errors: errors.slice(-25),
      console_warnings: warnings.slice(-15),
      failed_requests: t.failed.slice(-15),
      waited_ms: Date.now() - started,
      note: !snap
        ? 'The page never became scriptable. It may still be loading, or the dev server may not be serving this URL.'
        : (!snap.mounted && snap.textLength === 0
          ? 'The document loaded but nothing rendered into it — for a single-page app that usually means a JavaScript error. Check console_errors.'
          : undefined),
    }
  })

  ipcMain.handle('browser:reload', (_e, p = {}) => {
    const s = S(p)
    const t = tabFor(s, p.tabId)
    if (!t) return { success: false, error: 'No such tab' }
    // reloadIgnoringCache: the reason a human reloads a page an agent is
    // driving is almost always that it is showing something stale.
    t.view.webContents.reloadIgnoringCache()
    // Refs are page-scoped, keyed off t.refEpoch (see did-start-navigation
    // above, which bumps it on every main-frame nav) — NOT a session-level
    // field. This used to write `s.epoch`, a field nothing ever read (refs
    // are validated against t.refEpoch via isStaleRef in browserTree.cjs), so
    // the "refs_invalidated" claim below was true only by accident of the
    // navigation listener also firing, not because of anything this handler
    // did. Bumped explicitly here too so invalidation does not depend solely
    // on that event having already fired by the time this resolves.
    t.refEpoch++
    return { success: true, url: safe(() => t.view.webContents.getURL(), ''), refs_invalidated: true }
  })

  ipcMain.handle('browser:history', (_e, p = {}) => {
    const s = S(p)
    const t = tabFor(s, p.tabId)
    if (!t) return { success: false, error: 'No such tab' }
    const nav = t.view.webContents.navigationHistory
    if (p.direction === 'forward') {
      if (!nav.canGoForward()) return { success: false, error: 'No forward history' }
      nav.goForward()
    } else {
      if (!nav.canGoBack()) return { success: false, error: 'No back history' }
      nav.goBack()
    }
    return { success: true, url: safe(() => t.view.webContents.getURL(), '') }
  })

  ipcMain.handle('browser:set-mode', (_e, p = {}) => {
    const s = S(p)
    return { success: true, mode: setMode(s, p.display) }
  })

  // Panel geometry. A WebContentsView composites ABOVE the DOM, so the React
  // panel is chrome around a hole and reports where the hole is. A rectangle
  // cannot escape a sandbox, so trusting the renderer here is safe — this is not
  // an exception to "the renderer never names a filesystem root".
  ipcMain.handle('browser:set-bounds', (_e, p = {}) => {
    const s = getSession(p.conversationId)
    if (!s) return { success: false }
    if (s.mode !== 'panel') {
      setMode(s, 'panel')
    }
    s.bounds = {
      x: Math.round(p.x || 0),
      y: Math.round(p.y || 0),
      width: Math.max(0, Math.round(p.width || 0)),
      height: Math.max(0, Math.round(p.height || 0)),
    }
    showActive(s)
    layout(s)
    return { success: true }
  })

  // An overlay that should cover the panel would be painted UNDER the view, so
  // the panel detaches it while a modal is open and re-attaches on close.
  ipcMain.handle('browser:set-detached', (_e, p = {}) => {
    const s = getSession(p.conversationId)
    if (!s) return { success: false }
    s.detached = !!p.detached
    showActive(s)
    return { success: true, detached: s.detached }
  })

  ipcMain.handle('browser:close', (_e, p = {}) => {
    destroySession((p && p.conversationId) || '__default__')
    return { success: true }
  })

  // Initialize session-level downloads monitoring
  wireDownloads()

  // Settings IPC Handlers
  ipcMain.handle('settings:get', (_e, key) => getSetting(key))
  ipcMain.handle('settings:set', (_e, key, val) => setSetting(key, val))
  ipcMain.handle('settings:all', () => loadSettings())
  // AI engine state for the companion panel (local Ollama / cloud / templates).
  ipcMain.handle('browser:ai-status', async () => {
    await aiEngine.probeOllama()
    return aiEngine.getStatus()
  })

  // ── Scheduled page monitoring ──
  pageMonitor.wireMonitors({
    toast: (text) => {
      // Push a toast into the browser chrome (first window-mode session wins).
      const s = [...sessions.values()].find(x => x.win && !x.win.isDestroyed())
      if (!s) return
      s.win.webContents.executeJavaScript(`window.__setToast && window.__setToast(${JSON.stringify(text)})`).catch(() => {})
    },
  })
  ipcMain.handle('browser:monitor-add', (_e, p = {}) => pageMonitor.addMonitor(p))
  ipcMain.handle('browser:monitor-remove', (_e, p = {}) => pageMonitor.removeMonitor(p?.id))
  ipcMain.handle('browser:monitor-list', () => pageMonitor.listMonitors())

  // ── Encrypted profile backup (sync-free E2E) ──
  // AES-256-GCM with a scrypt-derived key from the user's password. The
  // password never leaves the machine and is never stored — lose it and the
  // backup is unrecoverable, which is the point.
  ipcMain.handle('browser:backup-export', async (_e, p = {}) => {
    try {
      const password = String(p.password || '')
      if (password.length < 6) return { success: false, error: 'Password must be at least 6 characters' }
      const s = [...sessions.values()].find(x => x.win && !x.win.isDestroyed())
      let chromeData = {}
      if (s) {
        chromeData = await s.win.webContents.executeJavaScript(`
          ({
            bookmarks: localStorage.getItem('yogatik_browser_bookmarks') || '[]',
            tabGroups: localStorage.getItem('yogatik_tab_groups') || '[]',
            scratchpad: localStorage.getItem('yogatik_newtab_notes') || '',
            theme: localStorage.getItem('yogatik_browser_theme') || 'midnight',
            engineIdx: localStorage.getItem('yogatik_engine_idx') || '0',
            verticalTabs: localStorage.getItem('yogatik_vertical_tabs') || 'false',
          })
        `).catch(() => ({}))
      }
      const settingsFile = path.join(app.getPath('userData'), 'settings.json')
      const settingsData = fs.existsSync(settingsFile)
        ? fs.readFileSync(settingsFile, 'utf-8')
        : '{}'

      const payload = JSON.stringify({
        version: 1,
        createdAt: Date.now(),
        chrome: chromeData,
        settings: JSON.parse(settingsData || '{}'),
      })

      const salt = crypto.randomBytes(16)
      const iv = crypto.randomBytes(12)
      const key = crypto.scryptSync(password, salt, 32)
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
      const ciphertext = Buffer.concat([cipher.update(payload, 'utf-8'), cipher.final()])
      const tag = cipher.getAuthTag()

      const envelope = JSON.stringify({
        yogatikBackup: 1,
        salt: salt.toString('base64'),
        iv: iv.toString('base64'),
        tag: tag.toString('base64'),
        data: ciphertext.toString('base64'),
      })

      const { canceled, filePath } = await dialog.showSaveDialog(s?.win || null, {
        title: 'Export Encrypted Profile Backup',
        defaultPath: path.join(app.getPath('downloads'), `yogatik-browser-backup-${new Date().toISOString().slice(0, 10)}.yogabak`),
        filters: [{ name: 'Yogatik Backup', extensions: ['yogabak'] }],
      })
      if (canceled || !filePath) return { success: false, canceled: true }
      fs.writeFileSync(filePath, envelope, 'utf-8')
      return { success: true, filePath }
    } catch (err) {
      return { success: false, error: err.message }
    }
  })

  ipcMain.handle('browser:backup-import', async (_e, p = {}) => {
    try {
      const password = String(p.password || '')
      const { canceled, filePaths } = await dialog.showOpenDialog(null, {
        title: 'Import Encrypted Profile Backup',
        filters: [{ name: 'Yogatik Backup', extensions: ['yogabak'] }],
        properties: ['openFile'],
      })
      if (canceled || !filePaths || !filePaths[0]) return { success: false, canceled: true }
      const envelope = JSON.parse(fs.readFileSync(filePaths[0], 'utf-8'))
      if (!envelope.yogatikBackup) return { success: false, error: 'Not a Yogatik backup file' }
      const salt = Buffer.from(envelope.salt, 'base64')
      const iv = Buffer.from(envelope.iv, 'base64')
      const tag = Buffer.from(envelope.tag, 'base64')
      const ciphertext = Buffer.from(envelope.data, 'base64')
      const key = crypto.scryptSync(password, salt, 32)
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAuthTag(tag)
      const payload = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf-8')
      const parsed = JSON.parse(payload)

      // Restore settings (permission grants, zoom map, AI config come back).
      const settingsFile = path.join(app.getPath('userData'), 'settings.json')
      fs.writeFileSync(settingsFile, JSON.stringify(parsed.settings || {}, null, 2), 'utf-8')

      // Restore chrome localStorage in the live chrome (bookmarks, groups,
      // scratchpad, theme).
      const s = [...sessions.values()].find(x => x.win && !x.win.isDestroyed())
      if (s && parsed.chrome) {
        const chromeJson = JSON.stringify(parsed.chrome)
        await s.win.webContents.executeJavaScript(`
          (() => {
            const data = ${chromeJson}
            for (const [k, v] of Object.entries(data)) {
              try { localStorage.setItem(k, v) } catch {}
            }
            return true
          })()
        `).catch(() => {})
      }
      return { success: true }
    } catch (err) {
      const msg = String(err.message || err)
      return { success: false, error: /auth|Unsupported state|decrypt/i.test(msg) ? 'Wrong password or corrupted backup' : msg }
    }
  })

  // Clicks and typing in the window-mode toolbar/tab strip. This is real
  // browser chrome now (address bar, back/forward/reload, a manual + button)
  // and not just the tab strip the channel name still describes — kept as
  // one channel rather than one per button, matching the tab strip's own
  // shape, since every action here resolves against the SAME "which session
  // owns this window" lookup.
  ipcMain.on('browser:tab-action', (e, { action, tabId, arg } = {}) => {
    let s = [...sessions.values()].find(x => x.win && (x.win.webContents === e.sender || (x.win.webContents && x.win.webContents.id === e.sender.id)))
    if (!s) {
      s = ensureSession('__default__', 'window')
    }
    if (s && (!s.win || s.win.isDestroyed())) {
      const win = BrowserWindow.fromWebContents(e.sender) || (mainWindowGetter ? mainWindowGetter() : null)
      if (win && !win.isDestroyed()) s.win = win
    }
    if (!s) return
    const t = activeTab(s)
    switch (action) {
      case 'close':
        if (typeof tabId === 'string') closeTab(s, tabId)
        break
      case 'select':
        if (typeof tabId === 'string' && s.tabs.has(tabId)) {
          activateTab(s, tabId)
        }
        break
      case 'new-tab': {
        const id = createTab(s, null)
        s.activeTabId = id
        showActive(s)
        break
      }
      case 'back':
        if (t?.view.webContents.navigationHistory.canGoBack()) t.view.webContents.navigationHistory.goBack()
        break
      case 'forward':
        if (t?.view.webContents.navigationHistory.canGoForward()) t.view.webContents.navigationHistory.goForward()
        break
      case 'reload':
        if (t) { t.view.webContents.reloadIgnoringCache(); t.refEpoch++ }
        break
      case 'navigate': {
        const url = normalizeAddressInput(arg)
        if (url) {
          if (!s.tabs.size) { const id = createTab(s, url); s.activeTabId = id; showActive(s) }
          else navigate(s, s.activeTabId, url)
        }
        break
      }
      case 'zoom':
        // zoomTab() already calls syncTabBar(), which pushes the new
        // zoomPercent back into the toolbar — no separate response needed.
        zoomTab(s, { direction: arg })
        break
      case 'find': {
        // findInPage() is async (the result arrives via a later
        // 'found-in-page' event, not a return value) — push the count back
        // once it resolves rather than blocking this fire-and-forget channel.
        const payload = arg && typeof arg === 'object' ? arg : {}
        findInPage(s, payload).then((res) => {
          if (!s.win || s.win.isDestroyed()) return
          s.win.webContents
            .executeJavaScript(`window.__setFindResult && window.__setFindResult(${JSON.stringify(res)})`)
            .catch(() => {})
        }).catch(() => {})
        break
      }
      case 'find-stop':
        stopFindInPage(s, {})
        break
      case 'cancel-download':
        if (typeof arg === 'string') cancelDownloadById(arg)
        break
      case 'open-download':
        if (typeof arg === 'string') openDownloadById(arg)
        break
      case 'show-download':
        if (typeof arg === 'string') showDownloadById(arg)
        break
      case 'toggle-mute':
        if (typeof tabId === 'string' && s.tabs.has(tabId)) {
          const tab = s.tabs.get(tabId)
          if (tab) {
            tab.view.webContents.setAudioMuted(!tab.view.webContents.isAudioMuted())
            syncTabBar(s)
          }
        }
        break
      case 'toggle-pin':
        if (typeof tabId === 'string' && s.tabs.has(tabId)) {
          const tab = s.tabs.get(tabId)
          if (tab) {
            tab.pinned = !tab.pinned
            syncTabBar(s)
          }
        }
        break
      case 'pip':
        if (t) {
          t.view.webContents.executeJavaScript(`
            (() => {
              const v = document.querySelector('video')
              if (v) {
                if (document.pictureInPictureElement) {
                  document.exitPictureInPicture().catch(() => {})
                } else if (v.requestPictureInPicture) {
                  v.requestPictureInPicture().catch(() => {})
                }
              }
            })()
          `).catch(() => {})
        }
        break
      case 'toggle-split':
        toggleSplitView(s)
        break
      case 'toggle-shield':
        setAdShieldEnabled(!isAdShieldEnabled())
        syncTabBar(s)
        break
      case 'take-wheel':
        if (t) {
          t.humanControl = true
          t.helpRequested = false
          syncTabBar(s)
        }
        break
      case 'release-wheel':
        if (t) {
          t.humanControl = false
          syncTabBar(s)
        }
        break
      case 'toggle-ai-panel':
        s.aiPanelOpen = !s.aiPanelOpen
        layout(s)
        syncTabBar(s)
        break
      case 'ai-query': {
        const payload = arg && typeof arg === 'object' ? arg : {}
        handleBrowserAiQuery(s, payload)
        break
      }
      case 'toggle-reader': {
        if (t) toggleReaderMode(t.view.webContents)
        break
      }
      case 'screenshot': {
        if (t) {
          t.view.webContents.capturePage().then((img) => {
            clipboard.writeImage(img)
            const dlPath = path.join(app.getPath('downloads'), `Yogatik_Screenshot_${Date.now()}.png`)
            fs.writeFile(dlPath, img.toPNG(), () => {})
            if (s.win && !s.win.isDestroyed()) {
              s.win.webContents.executeJavaScript(`alert('Screenshot copied to clipboard and saved to Downloads!')`).catch(() => {})
            }
          }).catch(() => {})
        }
        break
      }
      case 'send-to-main-chat': {
        const payload = arg && typeof arg === 'object' ? arg : {}
        const mw = mainWindowGetter()
        if (mw && !mw.isDestroyed()) {
          safeSend(mw, 'browser:insert-into-chat', payload)
        }
        break
      }
      case 'new-tab-group': {
        // Handled in renderer; just sync state
        break
      }
      case 'toggle-vertical-tabs': {
        // Handled in renderer; just sync state
        break
      }
      case 'collapse-sidebar': {
        // Handled in renderer; just sync state
        break
      }
      case 'rename-tab-group': {
        // Handled in renderer; just sync state
        break
      }
      case 'delete-tab-group': {
        // Handled in renderer; just sync state
        break
      }
      default:
        break
    }
  })

  ipcMain.on('browser:quick-action', (_e, { action } = {}) => {
    let s = getSession('__default__') || [...sessions.values()][0]
    if (!s) s = ensureSession('__default__', 'window')
    if (s && (!s.win || s.win.isDestroyed()) && mainWindowGetter) {
      const mw = mainWindowGetter()
      if (mw && !mw.isDestroyed()) s.win = mw
    }
    if (!s) return
    const t = activeTab(s)
    switch (action) {
      case 'new-tab': {
        const id = createTab(s, null)
        s.activeTabId = id
        showActive(s)
        break
      }
      case 'close-active': {
        if (s.activeTabId) closeTab(s, s.activeTabId)
        break
      }
      case 'cycle-tab-next':
        cycleTab(s, 'next')
        break
      case 'cycle-tab-prev':
        cycleTab(s, 'prev')
        break
      case 'reopen-tab':
        reopenLastTab(s)
        break
      case 'reload': {
        if (t) { t.view.webContents.reloadIgnoringCache(); t.refEpoch++ }
        break
      }
      case 'toggle-reader': {
        if (t) toggleReaderMode(t.view.webContents)
        break
      }
      case 'screenshot': {
        if (t) {
          t.view.webContents.capturePage().then((img) => {
            clipboard.writeImage(img)
            const dlPath = path.join(app.getPath('downloads'), `Yogatik_Screenshot_${Date.now()}.png`)
            fs.writeFile(dlPath, img.toPNG(), () => {})
            if (s.win && !s.win.isDestroyed()) {
              s.win.webContents.executeJavaScript(`alert('Screenshot copied to clipboard and saved to Downloads!')`).catch(() => {})
            }
          }).catch(() => {})
        }
        break
      }
    }
  })
}

// ── Screen Capture & Record IPC Handlers ───────────────────────────────
ipcMain.handle('screen-capture-save', async (event, { dataUrl }) => {
  try {
    if (typeof dataUrl !== 'string' || dataUrl.length > 80 * 1024 * 1024 || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(dataUrl)) {
      return { success: false, error: 'Invalid or oversized PNG capture' }
    }
    const win = BrowserWindow.fromWebContents(event.sender)
    const choice = await dialog.showSaveDialog(win, {
      title: 'Save screen capture',
      defaultPath: path.join(app.getPath('downloads'), `Yogatik_Capture_${Date.now()}.png`),
      filters: [{ name: 'PNG image', extensions: ['png'] }],
    })
    if (choice.canceled || !choice.filePath) return { success: false, canceled: true }
    const base64 = dataUrl.slice('data:image/png;base64,'.length)
    await fs.promises.writeFile(choice.filePath, Buffer.from(base64, 'base64'))
    return { success: true, path: choice.filePath }
  } catch (e) {
    return { success: false, error: e.message }
  }
})

ipcMain.handle('screen-record-save', async (event, { bytes, mimeType }) => {
  try {
    const buffer = Buffer.from(bytes || [])
    if (!buffer.length || buffer.length > 500 * 1024 * 1024 || !/^video\/(webm|mp4)(;|$)/i.test(String(mimeType || ''))) {
      return { success: false, error: 'Invalid or oversized recording' }
    }
    const extension = /mp4/i.test(mimeType) ? 'mp4' : 'webm'
    const win = BrowserWindow.fromWebContents(event.sender)
    const choice = await dialog.showSaveDialog(win, {
      title: 'Save screen recording',
      defaultPath: path.join(app.getPath('downloads'), `Yogatik_Recording_${Date.now()}.${extension}`),
      filters: [{ name: `${extension.toUpperCase()} video`, extensions: [extension] }],
    })
    if (choice.canceled || !choice.filePath) return { success: false, canceled: true }
    await fs.promises.writeFile(choice.filePath, buffer)
    return { success: true, path: choice.filePath }
  } catch (e) {
    return { success: false, error: e.message }
  }
})

// ── Performance Stats IPC Handler ─────────────────────────────────────
ipcMain.handle('performance-stats', async (event) => {
  const tabs = []
  const ownerWindow = BrowserWindow.fromWebContents(event.sender)
  const ownedSessions = ownerWindow ? [...sessions.values()].filter(s => s.win === ownerWindow) : []
  for (const s of ownedSessions) {
    for (const [tabId, t] of s.tabs) {
      const wc = t.view?.webContents
      if (!wc || wc.isDestroyed()) {
        tabs.push({ id: tabId, title: t.savedTitle || 'Sleeping tab', url: t.savedUrl || '', memoryKB: 0, cpuPercent: null, isActive: tabId === s.activeTabId, isPinned: !!t.pinned, isMuted: false, isSleeping: true })
        continue
      }
      try {
        const memInfo = await wc.getProcessMemoryInfo().catch(() => ({}))
        tabs.push({
          id: tabId,
          title: safe(() => wc.getTitle(), 'Untitled') || 'Untitled',
          url: safe(() => wc.getURL(), ''),
          memoryKB: Number(memInfo.workingSetSize) || 0,
          cpuPercent: null,
          isActive: tabId === s.activeTabId,
          isPinned: !!t.pinned,
          isMuted: safe(() => wc.isAudioMuted(), false),
          isSleeping: !!t.hibernating,
        })
      } catch { /* renderer exited while the dashboard was sampling */ }
    }
  }

  return {
    tabs,
    summary: {
      totalTabs: tabs.length,
      totalMemoryMB: (tabs.reduce((a, b) => a + (b.memoryKB || 0), 0) / 1024).toFixed(1),
      chrome: process.versions.chrome || 'unknown',
      electron: process.versions.electron || 'unknown',
      timestamp: Date.now(),
    },
  }
})

// ── Previous / Next Track IPC Handlers ─────────────────────────────────
ipcMain.handle('previous-track', async (event) => {
  try {
    const wc = event.sender
    if (!wc || wc.isDestroyed()) return { success: false }
    await wc.executeJavaScript(`
      (() => {
        const media = document.querySelector('video, audio')
        if (!media) return
        if (media.currentTime < 3) media.currentTime = 0
        else media.currentTime = 0
      })()
    `).catch(() => {})
    return { success: true }
  } catch (e) {
    return { success: false, error: e.message }
  }
})

ipcMain.handle('next-track', async (event) => {
  try {
    const wc = event.sender
    if (!wc || wc.isDestroyed()) return { success: false }
    await wc.executeJavaScript(`
      (() => {
        const media = document.querySelector('video, audio')
        if (media) media.currentTime = media.duration || media.currentTime
      })()
    `).catch(() => {})
    return { success: true }
  } catch (e) {
    return { success: false, error: e.message }
  }
})


function generateExecutiveSummary(info) {
  const parts = []
  parts.push(`### 📄 Executive Summary: ${info.title}\n`)
  if (info.isYouTube) {
    if (info.channel) parts.push(`**Creator / Channel**: ${info.channel}\n`)
    if (info.description) parts.push(`**Overview**: ${info.description.slice(0, 300)}...\n`)
  }
  
  const paragraphs = (info.text || '')
    .split(/\n\s*\n/)
    .map(p => p.trim())
    .filter(p => p.length > 40 && !p.startsWith('Copyright') && !p.startsWith('Cookie'))
    .slice(0, 8)

  parts.push(`#### 📌 Core Topic\n`)
  parts.push(paragraphs[0] || (info.text ? info.text.slice(0, 250) + '...' : 'Content loaded from current webpage.'))

  parts.push(`\n#### 🔑 Key Highlights\n`)
  if (info.headings && info.headings.length > 0) {
    for (const h of info.headings.slice(0, 5)) {
      parts.push(`- **${h}**`)
    }
  } else if (paragraphs.length > 1) {
    for (let i = 1; i < Math.min(paragraphs.length, 5); i++) {
      parts.push(`- ${paragraphs[i].slice(0, 160)}...`)
    }
  } else {
    parts.push(`- Active page analyzed from ${safe(() => new URL(info.url).hostname, 'web')}`)
    parts.push(`- Real-time DOM extracted without tracking overhead`)
  }

  parts.push(`\n#### 💡 Conclusion & Context\n`)
  const lastPara = paragraphs[paragraphs.length - 1] || paragraphs[0]
  parts.push(lastPara ? (lastPara.slice(0, 200) + '...') : 'Analysis complete.')
  return parts.join('\n')
}

function generateKeypoints(info) {
  const parts = []
  parts.push(`### 📋 Key Takeaways: ${info.title}\n`)
  const rawSentences = (info.text || '')
    .split(/(?<=[.?!])\s+/)
    .map(s => s.trim())
    .filter(s => s.length > 35 && s.length < 240 && !/cookie|sign in|subscribe|terms|privacy/i.test(s))
    .slice(0, 8)

  if (rawSentences.length > 0) {
    for (const s of rawSentences) {
      parts.push(`- ${s}`)
    }
  } else {
    parts.push(`- Content from ${info.url}`)
    parts.push(`- Clean text extracted (${(info.text || '').length} characters)`)
  }
  return parts.join('\n')
}

function generateVideoAnalysis(info) {
  const parts = []
  parts.push(`### 🎬 Video Deep Dive: ${info.title}\n`)
  if (info.channel) parts.push(`**Channel**: ${info.channel}\n`)
  parts.push(`**URL**: ${info.url}\n`)
  if (info.description) {
    parts.push(`#### 📝 Description & Highlights\n`)
    parts.push(info.description.slice(0, 600))
    parts.push('\n')
  }
  parts.push(`#### 🎯 Recommended Action\n`)
  parts.push(`You can play this video in full-screen (top bar hides automatically) or click the Picture-in-Picture (PiP) button to keep watching while multitasking.`)
  return parts.join('\n')
}

function generateContextualAnswer(info, question) {
  const q = (question || '').toLowerCase()
  const sentences = (info.text || '').split(/(?<=[.?!])\s+/).map(s => s.trim())
  const matches = sentences.filter(s => {
    const sl = s.toLowerCase()
    const words = q.split(/\s+/).filter(w => w.length > 3)
    return words.some(w => sl.includes(w))
  }).slice(0, 4)

  const parts = []
  parts.push(`### 💬 Answer to: "${question}"\n`)
  if (matches.length > 0) {
    parts.push(`Based on the content of **${info.title}**:\n`)
    for (const m of matches) {
      parts.push(`> "${m}"\n`)
    }
    parts.push(`\n**Summary Insight**: The page directly addresses this topic in the passages above.`)
  } else {
    parts.push(`Based on our scan of **${info.title}** (${safe(() => new URL(info.url).hostname, 'web')}):\n`)
    parts.push(`The specific terms were not directly found in the primary body text, but here is what the page is about:`)
    parts.push(`\n> ${(info.text || '').slice(0, 300)}...`)
    parts.push(`\n*Tip: Click 'Send to Yogatik Chat' below for deep multi-turn LLM reasoning.*`)
  }
  return parts.join('\n')
}

// Reusable page-content extraction injected into a tab's webContents.
const EXTRACT_PAGE_INFO_SRC = `
  (function (maxChars) {
    const title = document.title || 'Untitled Page'
    const url = location.href
    const isYouTube = location.hostname.includes('youtube.com')
    const ytTitle = document.querySelector('h1.ytd-watch-metadata yt-formatted-string')?.innerText || ''
    const ytChannel = document.querySelector('#owner-sub-count, #upload-info #text a')?.innerText || ''
    const ytDesc = document.querySelector('#description-inline-expander, #description')?.innerText || ''

    const clone = document.body.cloneNode(true)
    const remove = clone.querySelectorAll('script, style, noscript, svg, nav, footer, header, [role="banner"], [role="navigation"]')
    remove.forEach(e => e.remove())
    const text = (clone.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, maxChars || 15000)

    const headings = Array.from(document.querySelectorAll('h1, h2, h3'))
      .map(h => h.innerText.trim())
      .filter(h => h.length > 2 && h.length < 120)
      .slice(0, 12)

    return {
      title: ytTitle || title,
      url,
      isYouTube,
      channel: ytChannel,
      description: ytDesc.slice(0, 1500),
      text,
      headings,
    }
  })
`

async function extractPageInfo(wc, maxChars) {
  if (!wc || wc.isDestroyed()) return null
  try {
    return await wc.executeJavaScript(`${EXTRACT_PAGE_INFO_SRC}(${Number(maxChars) || 15000})`)
  } catch {
    return null
  }
}

// ── Multi-tab intelligence ────────────────────────────────────────────────
// The old companion could only ever see the ACTIVE tab. This gathers a
// snippet from every open tab so the model can compare, cluster and search
// across the whole workspace.
async function collectAllTabsInfo(s, { perTab = 2500 } = {}) {
  const out = []
  for (const [tabId, t] of s.tabs) {
    if (t.isAgent) continue
    let title = ''
    let url = ''
    let text = ''
    if (t.view && !t.hibernating) {
      const info = await extractPageInfo(t.view.webContents, perTab)
      if (info) {
        title = info.title
        url = info.url
        text = info.text
      }
    }
    if (!url) {
      url = t.savedUrl || ''
      title = t.savedTitle || 'Tab'
    }
    if (!url || isNewTabUrl(url)) continue
    out.push({ tabId, title, url, text })
  }
  return out
}

// ── Auto tab-grouping ─────────────────────────────────────────────────────
const GROUP_COLOR_POOL = ['#ff7a18', '#10b981', '#3b82f6', '#cba6f7', '#f59e0b', '#ec4899', '#06b6d4', '#84cc16']

function heuristicGroups(tabs) {
  const buckets = [
    { name: 'Docs & Code', keys: /github|docs|stackoverflow|mdn|gitlab|npm|dev\.to|documentation/i },
    { name: 'Media & Video', keys: /youtube|vimeo|netflix|twitch|spotify|soundcloud/i },
    { name: 'News & Reading', keys: /news|hacker|reuters|bbc|guardian|medium|substack|blog/i },
    { name: 'Shopping', keys: /amazon|flipkart|ebay|myntra|shop|store|price/i },
    { name: 'AI & Research', keys: /openai|perplexity|anthropic|huggingface|ollama|chatgpt|gemini/i },
  ].map(b => ({ ...b, tabs: [] }))
  const general = { name: 'General', color: GROUP_COLOR_POOL[0], tabs: [] }
  for (const t of tabs) {
    const hay = `${t.title} ${t.url}`
    const hit = buckets.find(b => b.keys.test(hay))
    if (hit) hit.tabs.push(t.tabId)
    else general.tabs.push(t.tabId)
  }
  return [...buckets.filter(b => b.tabs.length), general]
    .map((g, i) => ({ name: g.name, color: g.color || GROUP_COLOR_POOL[i % GROUP_COLOR_POOL.length], tabIds: g.tabs }))
}

function applyGroupsToRenderer(s, groups) {
  if (!s.win || s.win.isDestroyed()) return
  s.win.webContents
    .executeJavaScript(`window.__applyAiGroups && window.__applyAiGroups(${JSON.stringify(groups)})`)
    .catch(() => {})
}

// ── AI Companion ──────────────────────────────────────────────────────────
async function handleBrowserAiQuery(s, payload) {
  const t = activeTab(s)
  const type = payload.type || 'summarize'
  const question = payload.question || ''

  const post = (obj) => {
    if (!s.win || s.win.isDestroyed()) return
    s.win.webContents
      .executeJavaScript(`window.__setAiResult && window.__setAiResult(${JSON.stringify(obj)})`)
      .catch(() => {})
  }
  const postProgress = (text) => {
    if (!s.win || s.win.isDestroyed()) return
    s.win.webContents
      .executeJavaScript(`window.__setAiProgress && window.__setAiProgress(${JSON.stringify(text)})`)
      .catch(() => {})
  }
  const postToken = (tok) => {
    if (!s.win || s.win.isDestroyed()) return
    s.win.webContents
      .executeJavaScript(`window.__appendAiToken && window.__appendAiToken(${JSON.stringify(tok)})`)
      .catch(() => {})
  }

  // Streamed LLM answer into the panel; falls back to the template answer
  // when no model is reachable — the panel ALWAYS gets something.
  const answerWithModel = async (system, user, fallbackMarkdown) => {
    postProgress('Thinking with ' + aiEngine.getStatus().label + '…')
    let got = false
    let streamed = ''
    try {
      const { text, via, model } = await aiEngine.chat([
        { role: 'system', content: system },
        { role: 'user', content: user },
      ], {
        onToken: (tok) => {
          if (!got) { got = true; postProgress('') }
          streamed += tok
          postToken(tok)
        },
      })
      if (!text.trim()) throw new Error('empty')
      return { markdown: text, via, model }
    } catch {
      postProgress('')
      if (streamed.trim()) return { markdown: streamed, via: 'Ollama (partial)', model: '' }
      return { markdown: fallbackMarkdown, via: 'Templates', model: '' }
    }
  }

  try {
    // ── Research agent: goal → plan → multi-tab read → cited report ──
    if (type === 'research') {
      const goal = (question || '').trim()
      if (!goal) { post({ error: 'Describe what to research' }); return }

      postProgress('🧭 Planning search queries…')
      const planned = await aiEngine.askJson(
        'You are a web research planner. Given a goal, return ONLY a JSON array of 3 diverse, specific search engine queries. No prose.',
        goal,
      )
      const queries = (Array.isArray(planned) && planned.length)
        ? planned.map(q => String(q)).filter(Boolean).slice(0, 3)
        : [goal]

      // Metasearch: run each query on a background tab, harvest result links.
      const sources = []
      const bgTabId = createTab(s, null, { lazy: true })
      const bgTab = s.tabs.get(bgTabId)
      try {
        for (const q of queries) {
          postProgress(`🔎 Searching: ${q.slice(0, 60)}…`)
          if (!bgTab.view) ensureView(s, bgTabId)
          if (!bgTab.view) break
          const wc = bgTab.view.webContents
          await navigate(s, bgTabId, 'https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q))
          const links = await wc.executeJavaScript(
            `Array.from(document.querySelectorAll('.result__a')).slice(0, 4).map(a => ({ title: (a.innerText || '').trim(), url: a.href }))`
          ).catch(() => [])
          for (const l of (links || [])) {
            if (l.url && l.title && !sources.some(x => x.url === l.url)) sources.push(l)
            if (sources.length >= 6) break
          }
          if (sources.length >= 6) break
        }

        // Read the top pages.
        const extracts = []
        let i = 0
        for (const src of sources) {
          i++
          postProgress(`📄 Reading (${i}/${sources.length}): ${src.title.slice(0, 60)}…`)
          await navigate(s, bgTabId, src.url)
          const info = await extractPageInfo(wc, 6000)
          if (info && info.text && info.text.length > 200) {
            extracts.push({ title: info.title, url: src.url, text: info.text })
          }
          if (extracts.length >= 4) break
        }

        if (!extracts.length) {
          post({ type: 'research', result: '### 🧭 Research\n\nNo readable sources found for this goal. Try rephrasing it.', title: 'Research', url: '' })
          return
        }

        postProgress('🧠 Synthesizing cited report…')
        const context = extracts
          .map((e, n) => `[${n + 1}] ${e.title}\nURL: ${e.url}\n${e.text}`)
          .join('\n\n---\n\n')
        const system = 'You are a rigorous research assistant. Synthesize the provided page extracts into a well-structured Markdown report answering the user goal. Cite sources inline as [1], [2] and end with a Sources list. If the extracts do not fully answer the goal, say what is missing.'
        const fallback = '### 🧭 Research: ' + goal + '\n\n' + extracts
          .map((e, n) => `**${n + 1}. ${e.title}**\n${e.url}\n${e.text.slice(0, 400)}…`)
          .join('\n\n')
        const { markdown, via, model } = await answerWithModel(system, `Goal: ${goal}\n\nPage extracts:\n\n${context}`, fallback)
        post({ type: 'research', result: markdown, via, model, title: 'Research', url: '' })
      } finally {
        try {
          if (bgTab?.view) closeTab(s, bgTabId)
          else s.tabs.delete(bgTabId)
        } catch {}
      }
      return
    }

    // ── Auto tab-grouping by topic ──
    if (type === 'group-tabs') {
      const tabs = await collectAllTabsInfo(s, { perTab: 400 })
      if (tabs.length < 2) {
        applyGroupsToRenderer(s, null)
        post({ type: 'group-tabs', result: 'Open at least two real pages first.' })
        return
      }
      postProgress('🧠 Clustering tabs by topic…')
      const listing = tabs.map(t => `${t.tabId} | ${t.title} | ${t.url.slice(0, 120)}`).join('\n')
      const planned = await aiEngine.askJson(
        'You group browser tabs into topic groups. Return ONLY JSON: {"groups":[{"name":"short name","color":"#hex","tabIds":["tab-1"]}]} — every tabId must appear in exactly one group.',
        listing,
      )
      let groups = null
      if (planned && Array.isArray(planned.groups)) {
        const validIds = new Set(tabs.map(t => t.tabId))
        groups = planned.groups
          .map(g => ({
            name: String(g.name || 'Group').slice(0, 24),
            color: /^#[0-9a-f]{6}$/i.test(g.color || '') ? g.color : GROUP_COLOR_POOL[Math.floor(Math.random() * GROUP_COLOR_POOL.length)],
            tabIds: (Array.isArray(g.tabIds) ? g.tabIds : []).filter(id => validIds.has(id)),
          }))
          .filter(g => g.tabIds.length)
        const covered = groups.flatMap(g => g.tabIds)
        const missing = tabs.filter(t => !covered.includes(t.tabId))
        if (missing.length && groups.length) {
          groups[0].tabIds.push(...missing.map(t => t.tabId))
        }
      }
      if (!groups || !groups.length) groups = heuristicGroups(tabs)
      applyGroupsToRenderer(s, groups)
      postProgress('')
      post({ type: 'group-tabs', result: `Grouped ${tabs.length} tabs into ${groups.length} topic groups.`, title: 'Auto-Group', url: '' })
      return
    }

    // ── Multi-tab intelligence ──
    if (type === 'all-tabs' || type === 'find-tabs') {
      const tabs = await collectAllTabsInfo(s)
      if (!tabs.length) { post({ error: 'No open pages to analyze' }); return }
      postProgress(`Reading ${tabs.length} open tab${tabs.length > 1 ? 's' : ''}…`)

      if (type === 'find-tabs') {
        const q = (question || '').trim()
        if (!q) { post({ error: 'Type what to look for across tabs' }); return }
        // With a model: ask which tabs answer the question. Without: keyword rank.
        const listing = tabs.map((t, n) => `[${n + 1}] ${t.title}\nURL: ${t.url}\n${t.text.slice(0, 1200)}`).join('\n\n')
        const system = 'You search across the user\'s open browser tabs. Given the question and tab extracts, return ONLY a JSON array of the tab numbers that answer it, best first, e.g. [3,1]. No prose.'
        const picked = await aiEngine.askJson(system, `Question: ${q}\n\nTabs:\n\n${listing}`)
        let ranked = []
        if (Array.isArray(picked)) {
          ranked = picked.map(n => tabs[Number(n) - 1]).filter(Boolean)
        } else {
          const terms = q.toLowerCase().split(/\s+/).filter(w => w.length > 2)
          ranked = tabs
            .map(t => ({ t, score: terms.reduce((a, w) => a + ((t.title + ' ' + t.text).toLowerCase().includes(w) ? 1 : 0), 0) }))
            .filter(x => x.score > 0)
            .sort((a, b) => b.score - a.score)
            .map(x => x.t)
        }
        postProgress('')
        if (!ranked.length) {
          post({ type: 'find-tabs', result: `No open tab matches “${q}”.`, title: 'Find in Tabs', url: '' })
          return
        }
        const md = `### 🔎 Found in ${ranked.length} open tab${ranked.length > 1 ? 's' : ''}\n\n` +
          ranked.map((t, n) => `**${n + 1}. ${t.title}**\n${t.url}\n> ${t.text.slice(0, 260)}…`).join('\n\n')
        post({ type: 'find-tabs', result: md, title: 'Find in Tabs', url: ranked[0].url })
        return
      }

      // all-tabs: cross-tab workspace summary (model) or per-tab digest.
      const listing = tabs.map((t, n) => `[${n + 1}] ${t.title}\nURL: ${t.url}\n${t.text.slice(0, 1500)}`).join('\n\n---\n\n')
      const system = 'You summarize the user\'s open browser tabs as one coherent workspace. Produce a Markdown overview: what the workspace is about, per-tab one-liners in a table, cross-tab themes, and suggested next actions.'
      const fallback = '### 🗂️ Workspace: ' + tabs.length + ' tabs\n\n' +
        tabs.map((t, n) => `**${n + 1}. ${t.title}** — ${t.url}`).join('\n')
      const { markdown, via, model } = await answerWithModel(system, listing, fallback)
      post({ type: 'all-tabs', result: markdown, via, model, title: 'All Tabs', url: '' })
      return
    }

    // ── Single-tab types (summarize / keypoints / video / markdown / chat) ──
    if (!t || !s.win || s.win.isDestroyed()) return
    const wc = t.view.webContents
    const info = await extractPageInfo(wc, 15000)
    if (!info) {
      post({ error: 'Unable to read page contents' })
      return
    }

    // A real model is the primary path for page Q&A; the old templates are
    // only the offline fallback now.
    const systemByType = {
      summarize: 'You summarize web pages. Produce a tight Markdown summary: one-line TL;DR, key points as bullets, and any numbers/claims worth noting. Plain, factual, no fluff.',
      chat: 'You answer questions about the web page the user is viewing, using ONLY the provided page content. If the answer is not in the page, say so plainly. Markdown, concise.',
    }
    const userByType = {
      summarize: `Page: ${info.title}\nURL: ${info.url}\n\nContent:\n${info.text}`,
      chat: `Page: ${info.title}\nURL: ${info.url}\n\nQuestion: ${question}\n\nContent:\n${info.text}`,
    }

    const wantModel = type === 'summarize' || type === 'chat'
    if (wantModel && aiEngine.getStatus().mode !== 'template') {
      const fallback = type === 'summarize'
        ? generateExecutiveSummary(info)
        : generateContextualAnswer(info, question)
      const { markdown, via, model } = await answerWithModel(systemByType[type], userByType[type], fallback)
      post({ type, result: markdown, via, model, title: info.title, url: info.url })
      return
    }

    // Template fallbacks (offline, no model).
    let responseMarkdown = ''
    if (type === 'summarize') {
      responseMarkdown = generateExecutiveSummary(info)
    } else if (type === 'keypoints') {
      responseMarkdown = generateKeypoints(info)
    } else if (type === 'video') {
      responseMarkdown = generateVideoAnalysis(info)
    } else if (type === 'markdown') {
      responseMarkdown = `# ${info.title}\n\n**Source**: ${info.url}\n\n${(info.text || '').slice(0, 4000)}...`
    } else if (type === 'chat') {
      responseMarkdown = generateContextualAnswer(info, question)
    }

    post({ type, result: responseMarkdown, via: 'Templates', title: info.title, url: info.url })
  } catch (err) {
    post({ error: err.message || 'Analysis failed' })
  }
}

module.exports = {
  sessions, getSession, ensureSession, listTabs, setMode, showActive, layout,
  createTab, navigate, closeTab, destroySession, destroyAllSessions,
  tabFor, activeTab, readPage, click, typeText, pressKey, scroll, screenshot,
  zoomTab, findInPage, stopFindInPage, listDownloads, navSnapshot,
  registerBrowserControl,
  restoreSavedSession, reopenLastTab, cycleTab, persistSession,
  syncTabBar, // [page-pipeline] lets pagePipeline push companion-panel state
  // [lifecycle] seams tabLifecycle.cjs builds on: listener re-wiring for
  // woken views, plus the mutation/crash hooks it registers at init.
  wireTabListeners, setTabBarSyncHook, setCrashHandler,
}
