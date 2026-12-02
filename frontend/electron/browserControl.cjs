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

const { app, BrowserWindow, WebContentsView, ipcMain, session: electronSession, shell } = require('electron')
const { enableHTTPSUpgrade } = require('./httpsUpgrade.cjs')
const { applyFingerprintProtection } = require('./fingerprintProtection.cjs')
const fs = require('fs')
const path = require('path')
const { pathToFileURL } = require('url')
const { safeSend } = require('./safeWindow.cjs')
const {
  buildTree, walkerSource, refResolverSource, elementRefExpression, parseRef, isStaleRef,
  normalizeAddressInput, stepZoom,
  findRelocationMatch, relocateScanSource, relocateResolverSource,
} = require('./browserTree.cjs')
const {
  injectAdShield, getAdShieldStats, isAdShieldEnabled, setAdShieldEnabled,
  addUserAllowHost, removeUserAllowHost, isSiteAllowed,
} = require('./adBlocker.cjs')
const CONFIG = require('./browserConfig.cjs')
const { applyRestoreState } = require('./browserRestoreState.cjs')

const NEW_TAB_URL = pathToFileURL(path.join(__dirname, 'newtab.html')).href

function isNewTabUrl(u) {
  if (!u) return true
  const str = String(u)
  return str === 'about:blank' || str === 'yogatik://newtab' || str === NEW_TAB_URL || str.includes('newtab.html')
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

// ===== TAB HIBERNATION & SESSION CLEANUP =====
// Tracks last active time per tab for hibernation
const tabLastActive = new Map() // tabId -> Date.now() of last activity
let hibernationTimer = null
let cleanupTimer = null

function startHibernationAndCleanupTimers() {
  if (hibernationTimer || cleanupTimer) return
  
  // Hibernation check: every minute, hibernate tabs based on inactivity AND memory pressure
  hibernationTimer = setInterval(() => {
    if (!CONFIG.hibernation?.enabled) return
    const now = Date.now()
    const timeThreshold = CONFIG.hibernation.afterMs || 5 * 60 * 1000
    
    // Check memory pressure for adaptive hibernation
    let memoryPressureFactor = 1
    try {
      if (process.getSystemMemoryInfo) {
        const memInfo = process.getSystemMemoryInfo()
        const usagePercentage = (memInfo.total - memInfo.free) / memInfo.total
        
        // Increase hibernation aggression as memory usage increases
        // At 50% usage: 1x normal aggression
        // At 80% usage: 2x normal aggression (half the time threshold)
        // At 95% usage: 4x normal aggression (quarter the time threshold)
        if (usagePercentage > 0.5) {
          memoryPressureFactor = Math.pow(2, (usagePercentage - 0.5) * 4)
        }
      }
    } catch (e) {
      // Fallback to time-based only if memory info unavailable
      console.warn('[Hibernation] Could not get system memory info:', e.message)
    }
    
    const adaptiveThreshold = timeThreshold / memoryPressureFactor
    
    for (const [sessionKey, s] of sessions) {
      for (const [tabId, tab] of s.tabs) {
        if (tab.hibernated) continue
        const lastActive = tabLastActive.get(tabId) || 0
        if (now - lastActive > adaptiveThreshold && tabId !== s.activeTabId) {
          hibernateTab(s, tabId)
        }
      }
    }
  }, 60 * 1000)
  
  // Session cleanup: every 5 minutes, destroy sessions idle > sessionTTL
  cleanupTimer = setInterval(() => {
    const now = Date.now()
    const ttl = CONFIG.browser?.sessionTTL || 30 * 60 * 1000
    
    for (const [sessionKey, s] of sessions) {
      // Skip if session has active tabs or is the default session with recent activity
      let hasRecentActivity = false
      for (const [tabId, tab] of s.tabs) {
        const lastActive = tabLastActive.get(tabId) || 0
        if (now - lastActive < ttl) {
          hasRecentActivity = true
          break
        }
      }
      if (!hasRecentActivity && s.tabs.size === 0) {
        destroySession(sessionKey)
      }
    }
  }, 5 * 60 * 1000)
}

function stopHibernationAndCleanupTimers() {
  if (hibernationTimer) { clearInterval(hibernationTimer); hibernationTimer = null }
  if (cleanupTimer) { clearInterval(cleanupTimer); cleanupTimer = null }
}

function markTabActive(tabId) {
  tabLastActive.set(tabId, Date.now())
}

async function hibernateTab(s, tabId) {
  const tab = s.tabs.get(tabId)
  if (!tab || tab.hibernated) return

  try {
    // Save scroll position and form state before hibernating.
    // executeJavaScript returns a Promise — it must be awaited, otherwise
    // `state.url` is always undefined and the guard below bails out, so the
    // tab never actually hibernates.  userGesture=true avoids permission
    // prompts in newer Electron.
    const state = await tab.view.webContents.executeJavaScript(`(() => ({
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      url: location.href,
      title: document.title,
      forms: Array.from(document.forms).map(f => ({
        id: f.id,
        data: Object.fromEntries(new FormData(f).entries())
      }))
    }))()`, true)

    // Never hibernate an unreadable/blank page — we would lose it entirely.
    if (!state || !state.url || state.url === 'about:blank') return

    tab.hibernationState = { ...state, hibernatedAt: Date.now() }
    tab.hibernated = true

    // Abort any pending load, then clear the view content to free memory.
    try { tab.view.webContents.stop() } catch { /* ignore */ }
    tab.view.webContents.executeJavaScript('document.body.innerHTML = ""').catch(() => {})

    console.log(`[Hibernation] Tab ${tabId} hibernated`)
  } catch (e) {
    console.warn('[Hibernation] Failed to hibernate tab:', e.message)
  }
}

function restoreTab(s, tabId) {
  const tab = s.tabs.get(tabId)
  if (!tab || !tab.hibernated) return

  try {
    // Read the saved URL *before* clearing the state.
    const savedUrl = tab.hibernationState?.url
    const savedState = tab.hibernationState
    // Restore the page by navigating back
    if (savedUrl) {
      navigate(s, tabId, savedUrl)
      // Queue scroll + form restoration for when the page finishes loading.
      if (savedState && (savedState.scrollX || savedState.scrollY || (savedState.forms && savedState.forms.length))) {
        tab.restoreState = savedState
      }
    }
    tab.hibernated = false
    tab.hibernationState = null
    console.log(`[Hibernation] Tab ${tabId} restored`)
  } catch (e) {
    console.warn('[Hibernation] Failed to restore tab:', e.message)
  }
}

// Hibernation restore-on-activate is handled inside the real showActive below.
// A second `function showActive` here would be shadowed by it (the last
// declaration in a scope wins), so this wrapper would never run.

// NOTE: a truncated duplicate navigate() was removed here; the complete
// implementation is defined further down in this file.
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
      // Tab groups / workspaces
      tabGroups: new Map(), // groupId -> { id, label, tabIds: [] }
      nextGroupId: 1,
      closedTabs: [], // stack of { url, title } for Ctrl+Shift+T reopen
      // AI panel state
      aiPanelOpen: false,
      aiPanelWidth: CONFIG.ui?.aiPanelWidth || 340,
      // Tab orientation
      tabOrientation: CONFIG.ui?.tabOrientation || 'horizontal',
    }
    sessions.set(key, s)
    // Start timers on first session creation
    startHibernationAndCleanupTimers()
  } else if (mode && mode !== s.mode) {
    setMode(s, mode)
  }
  return s
}

const GROUP_COLORS = ['#6366f1', '#10b981', '#f59e0b', '#ec4899', '#06b6d4', '#a855f7']

// ===== TAB GROUPS / WORKSPACES =====
function createTabGroup(s, label = 'New Group') {
  const idx = s.nextGroupId++
  const groupId = `group-${idx}`
  const color = GROUP_COLORS[(idx - 1) % GROUP_COLORS.length]
  const group = { id: groupId, label, color, tabIds: [], createdAt: Date.now() }
  s.tabGroups.set(groupId, group)
  return group
}

function getSessionFilePath() {
  try {
    return path.join(app.getPath('userData'), 'yogatik-browser-session.json')
  } catch {
    return null
  }
}

function saveBrowserSession(s) {
  if (!s || s.key !== '__default__') return
  const filePath = getSessionFilePath()
  if (!filePath) return
  try {
    const items = []
    let activeIndex = 0
    for (const [tabId, t] of s.tabs.entries()) {
      const rawUrl = t.hibernated
        ? t.hibernationState?.url
        : safe(() => t.view.webContents.getURL(), '')
      if (!rawUrl || isNewTabUrl(rawUrl) || !/^https?:/.test(rawUrl)) continue
      if (tabId === s.activeTabId) activeIndex = items.length
      items.push({
        url: rawUrl,
        title: t.hibernated ? (t.hibernationState?.title || rawUrl) : (safe(() => t.view.webContents.getTitle(), '') || rawUrl),
        pinned: !!t.pinned,
      })
    }
    if (items.length > 0) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true })
      fs.writeFileSync(filePath, JSON.stringify({ tabs: items, activeIndex, savedAt: Date.now() }))
    }
  } catch { /* ignore */ }
}

function loadSavedSession() {
  const filePath = getSessionFilePath()
  if (!filePath) return null
  try {
    if (!fs.existsSync(filePath)) return null
    const data = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    if (data && Array.isArray(data.tabs) && data.tabs.length > 0) return data
  } catch { /* ignore */ }
  return null
}

function restoreSavedSession(s) {
  const saved = loadSavedSession()
  if (!saved) return 0
  let restored = 0
  let targetActiveId = null
  for (let i = 0; i < saved.tabs.length; i++) {
    const entry = saved.tabs[i]
    if (!entry?.url || !/^https?:/.test(entry.url)) continue
    const id = createTab(s, entry.url)
    const tab = s.tabs.get(id)
    if (tab && entry.pinned) tab.pinned = true
    if (i === saved.activeIndex || !targetActiveId) targetActiveId = id
    restored++
  }
  if (targetActiveId) {
    s.activeTabId = targetActiveId
    showActive(s)
  }
  return restored
}

function moveTabToGroup(s, tabId, groupId) {
  // Remove from current group
  for (const g of s.tabGroups.values()) {
    const idx = g.tabIds.indexOf(tabId)
    if (idx >= 0) g.tabIds.splice(idx, 1)
  }
  // Add to new group
  const group = s.tabGroups.get(groupId)
  if (group) group.tabIds.push(tabId)
  return group
}

function deleteTabGroup(s, groupId) {
  const group = s.tabGroups.get(groupId)
  if (!group) return false
  // Move tabs to ungrouped
  for (const tabId of group.tabIds) {
    const tab = s.tabs.get(tabId)
    if (tab) tab.groupId = null
  }
  s.tabGroups.delete(groupId)
  return true
}

function listTabGroups(s) {
  return [...s.tabGroups.values()].map(g => ({
    id: g.id,
    label: g.label,
    tabIds: g.tabIds,
    count: g.tabIds.length,
  }))
}

// ===== VERTICAL TABS TOGGLE =====
function setTabOrientation(s, orientation) {
  if (!['horizontal', 'vertical'].includes(orientation)) return false
  s.tabOrientation = orientation
  syncTabBar(s)
  return true
}

function toggleTabOrientation(s) {
  const next = s.tabOrientation === 'horizontal' ? 'vertical' : 'horizontal'
  return setTabOrientation(s, next)
}

// ===== RESIZABLE AI SIDECAR =====
function setAiPanelWidth(s, width) {
  const min = 200
  const max = 600
  s.aiPanelWidth = Math.max(min, Math.min(max, Math.round(width)))
  layout(s)
  syncTabBar(s)
  return s.aiPanelWidth
}

function toggleAiPanel(s) {
  s.aiPanelOpen = !s.aiPanelOpen
  layout(s)
  syncTabBar(s)
  return s.aiPanelOpen
}

function activeTab(s) {
  if (!s || !s.activeTabId) return null
  return s.tabs.get(s.activeTabId) || null
}

function tabFor(s, tabId) {
  if (tabId) return s.tabs.get(tabId) || null
  return activeTab(s)
}

function listTabs(s) {
  const entries = [...s.tabs.entries()]
  // Show pinned tabs first while preserving creation order within each group
  entries.sort((a, b) => (b[1].pinned ? 1 : 0) - (a[1].pinned ? 1 : 0))
  return entries.map(([tabId, t]) => {
    const rawUrl = safe(() => t.view.webContents.getURL(), '')
    const isHome = isNewTabUrl(rawUrl)
    const group = t.groupId ? s.tabGroups.get(t.groupId) : null
    return {
      tabId,
      url: isHome ? '' : rawUrl,
      title: isHome ? 'New Tab' : (safe(() => t.view.webContents.getTitle(), '') || 'New Tab'),
      active: tabId === s.activeTabId,
      loading: safe(() => t.view.webContents.isLoading(), false),
      pinned: !!t.pinned,
      groupId: t.groupId || null,
      groupColor: group?.color || null,
      groupLabel: group?.label || null,
      audible: safe(() => t.view.webContents.isCurrentlyAudible(), false),
      muted: safe(() => t.view.webContents.isAudioMuted(), false),
    }
  })
}

// ── Surfaces ──────────────────────────────────────────────────────────────

function createWindowSurface(s) {
  if (s.win && !s.win.isDestroyed()) {
    // A mode switch hides this window rather than destroying it (see setMode).
    if (!s.win.isVisible()) s.win.show()
    return s.win
  }
  s.win = new BrowserWindow({
    width: 1100,
    height: 800,
    show: true,
    autoHideMenuBar: true,
    title: 'Yogatik Browser',
    backgroundColor: '#0a0e14',
    icon: path.join(__dirname, 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'browserWindowPreload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })
    const eSession = s.win.webContents.session
  enableHTTPSUpgrade(eSession)
  s.win.loadFile(path.join(__dirname, 'browserWindow.html'))
  s.win.webContents.on('did-finish-load', () => {
    syncTabBar(s)
    // Individual downloads are pushed one-at-a-time as they progress
    // (broadcastDownload) — a window that opens (or reopens) AFTER some of
    // that already happened needs the backlog seeded once, or its list stays
    // empty until the next byte arrives on an in-flight download.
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
      if (t) {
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
  if (!t || !h || h.isDestroyed()) return
  if (s.mode === 'panel') {
    if (s.detached || !s.bounds) return
    t.view.setBounds(s.bounds)
  } else {
    const [w, hh] = h.getContentSize()
    if (s.isHtmlFullScreen) {
      t.view.setBounds({ x: 0, y: 0, width: w, height: hh })
    } else {
      const sideW = (s.mode === 'window' && s.aiPanelOpen) ? 340 : 0
      t.view.setBounds({ x: 0, y: TAB_BAR_H, width: Math.max(200, w - sideW), height: Math.max(0, hh - TAB_BAR_H) })
    }
  }
}

function showActive(s) {
  // Bring a hibernated tab back before layout (its view was blanked).
  const active = activeTab(s)
  if (active && active.hibernated) restoreTab(s, s.activeTabId)
  if (s.activeTabId) markTabActive(s.activeTabId)
  const h = host(s)
  if (!h || h.isDestroyed()) return
  for (const [tabId, t] of s.tabs) {
    const attached = h.contentView.children.includes(t.view)
    const shouldShow = tabId === s.activeTabId && !s.detached
    if (shouldShow && !attached) h.contentView.addChildView(t.view)
    if (!shouldShow && attached) h.contentView.removeChildView(t.view)
  }
  layout(s)
  syncTabBar(s)
}

// The toolbar (address bar + back/forward/reload) needs the ACTIVE tab's own
// nav state, not just the tab strip — without it the address bar could only
// ever show what was last typed, never what a click on the page navigated
// to, and back/forward would have no way to grey out.
function navSnapshot(s) {
  const t = activeTab(s)
  const rawUrl = t ? (t._pendingUrl || safe(() => t.view.webContents.getURL(), '')) : ''
  const isHome = isNewTabUrl(rawUrl)
  return {
    conversationId: s.key === '__default__' ? null : s.key,
    tabs: listTabs(s),
    activeTabId: s.activeTabId,
    url: isHome ? '' : rawUrl,
    canGoBack: t ? safe(() => t.view.webContents.navigationHistory.canGoBack(), false) : false,
    canGoForward: t ? safe(() => t.view.webContents.navigationHistory.canGoForward(), false) : false,
    loading: t ? safe(() => t.view.webContents.isLoading(), false) : false,
    zoomPercent: t ? Math.round(safe(() => t.view.webContents.getZoomFactor(), 1) * 100) : 100,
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
function syncTabBar(s) {
  if (s.mode === 'window') {
    if (!s.win || s.win.isDestroyed()) return
    const snap = navSnapshot(s)
    const payload = JSON.stringify(snap.tabs)
    const active = JSON.stringify(snap.activeTabId)
    const siteHost = safe(() => new URL(snap.url).hostname, '')
    const navPayload = JSON.stringify({
      activeTabId: snap.activeTabId,
      url: snap.url, canGoBack: snap.canGoBack, canGoForward: snap.canGoForward,
      loading: snap.loading, zoomPercent: snap.zoomPercent,
      shield: snap.shield,
      siteHost,
      siteAllowed: siteHost ? isSiteAllowed(siteHost) : false,
      aiPanelOpen: snap.aiPanelOpen,
      humanControl: snap.humanControl, helpRequested: snap.helpRequested,
      canReopen: (s.closedTabs?.length || 0) > 0,
      hasSavedSession: !!loadSavedSession(),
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

  const view = new WebContentsView({ webPreferences: webPrefs })
  const tabId = newTabId()
  // `console` is a ring of the page's own console output and uncaught errors.
  // Without it the model has no way to answer "does the UI work" — it was
  // observed inventing `window.__errors` and evaluating that, because reading
  // the real console was not a capability the tool offered.
  const tab = {
    view, refEpoch: 0, console: [], failed: [],
    // CDP (Network domain) request/response capture — see ensureDebugger().
    network: [], debuggerAttached: false, debuggerWired: false, pendingRequests: new Map(),
    humanControl: false,
    helpRequested: false,
    isAgent,
  }
  s.tabs.set(tabId, tab)
  s.activeTabId = tabId

  const wc = view.webContents
  injectAdShield(wc)
  if (CONFIG.fingerprint?.enabled !== false) {
    applyFingerprintProtection(wc, s.key, CONFIG.fingerprint)
    wc.on('dom-ready', () => {
      if (CONFIG.fingerprint?.enabled !== false) {
        applyFingerprintProtection(wc, s.key, CONFIG.fingerprint)
      }
    })
  }
  try {
    const defaultUA = wc.getUserAgent()
    const cleanedUA = defaultUA
      .replace(/Electron\/[0-9\.]+\s?/gi, '')
      .replace(/Yogatik[A-Za-z0-9_-]*\/[0-9\.]+\s?/gi, '')
      .trim()
    wc.setUserAgent(cleanedUA)
  } catch {}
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
    // The address bar should track the location the instant a navigation
    // starts (loading state, and the URL for a redirect chain), not only
    // once the page finishes — a slow page left the toolbar showing the
    // PREVIOUS url/spinner state for however long it took to load.
    syncTabBar(s)
  })
  wc.on('did-navigate', () => {
    tab._pendingUrl = null
    syncTabBar(s)
  })
  // pushState/replaceState/hash changes never fire did-start-navigation or
  // did-finish-load at all (there is no real navigation), so an SPA route
  // change left the address bar showing the URL the tab was created with.
  wc.on('did-navigate-in-page', () => {
    tab._pendingUrl = null
    syncTabBar(s)
  })

  const LEVELS = ['debug', 'info', 'warning', 'error']
  const pushLog = (entry) => {
    tab.console.push(entry)
    // A render loop can emit thousands of identical warnings; keep the tail.
    if (tab.console.length > 300) tab.console.splice(0, tab.console.length - 300)
  }
  wc.on('console-message', (...args) => {
    // Electron changed this signature: newer versions pass ONE event object,
    // older ones pass (event, level, message, line, sourceId). Handling only
    // one shape means the capture silently records nothing on the other.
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
  // A page that throws during render logs nothing to the console in some
  // frameworks — this is the other half of "did the UI actually work".
  wc.on('preload-error', (_e, preloadPath, error) => {
    pushLog({ level: 'error', message: `Preload failed: ${error?.message || error}`, source: preloadPath, line: null, at: Date.now() })
  })
  wc.on('did-fail-load', (_e, code, desc, failedUrl, isMainFrame) => {
    // -3 is ERR_ABORTED, which same-page redirects raise routinely.
    if (code === -3) return
    tab.failed.push({ code, description: desc, url: failedUrl, mainFrame: !!isMainFrame, at: Date.now() })
    if (tab.failed.length > 50) tab.failed.shift()
  })
  wc.on('page-title-updated', () => syncTabBar(s))
  // Phase 2 — replay the hibernation snapshot (scroll + form fields) into the
  // freshly loaded page. did-stop-loading fires for every load stop, including
  // the one that follows restoreTab()'s navigation back to the saved URL.
  wc.on('did-stop-loading', () => applyRestoreState(tab))
  wc.on('did-finish-load', () => {
    syncTabBar(s)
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
  // When a video goes fullscreen, the WebContentsView must expand to cover the
  // entire window (y: 0, height: hh), covering the top toolbar and tab strip.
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

    // Escape exits HTML fullscreen if currently active
    if (input.key === 'Escape' && s.isHtmlFullScreen) {
      wc.executeJavaScript('document.exitFullscreen ? document.exitFullscreen() : (document.webkitExitFullscreen && document.webkitExitFullscreen())').catch(() => {})
      return
    }

    const mod = process.platform === 'darwin' ? input.meta : input.control
    const key = String(input.key || '').toLowerCase()

    // F11: toggle window fullscreen
    if (input.key === 'F11' && s.mode === 'window' && s.win && !s.win.isDestroyed()) {
      event.preventDefault()
      s.win.setFullScreen(!s.win.isFullScreen())
      return
    }

    // Ctrl/Cmd+Shift+T: Reopen last closed tab
    if (mod && input.shift && !input.alt && key === 't') {
      event.preventDefault()
      reopenClosedTab(s)
      return
    }

    // Ctrl/Cmd+T: New Tab
    if (mod && !input.shift && !input.alt && key === 't') {
      event.preventDefault()
      const id = createTab(s, null)
      s.activeTabId = id
      showActive(s)
      return
    }

    // Ctrl+Tab / Ctrl+Shift+Tab: Cycle tabs
    if (input.control && !input.alt && key === 'tab') {
      event.preventDefault()
      cycleTab(s, input.shift ? -1 : 1)
      return
    }

    // Ctrl/Cmd+1..9: Switch tab by index
    if (mod && !input.alt && !input.shift && /^[1-9]$/.test(key)) {
      event.preventDefault()
      selectTabByIndex(s, Number(key))
      return
    }

    // Ctrl/Cmd+W: Close current tab
    if (mod && !input.alt && key === 'w') {
      event.preventDefault()
      if (s.activeTabId) closeTab(s, s.activeTabId)
      return
    }

    // Ctrl/Cmd+R or F5: Reload
    if ((mod && !input.alt && key === 'r') || input.key === 'F5') {
      event.preventDefault()
      wc.reload()
      return
    }

    // Ctrl/Cmd+L or Alt+D: Focus address bar in window mode
    if ((mod && !input.alt && key === 'l') || (input.alt && key === 'd')) {
      if (s.mode === 'window' && s.win && !s.win.isDestroyed()) {
        event.preventDefault()
        s.win.webContents.executeJavaScript('document.getElementById("addr")?.focus(); document.getElementById("addr")?.select();').catch(() => {})
        return
      }
    }

    // Ctrl/Cmd+F: Find in page
    if (mod && !input.alt && key === 'f') {
      event.preventDefault()
      if (s.mode === 'window' && s.win && !s.win.isDestroyed()) {
        s.win.webContents.executeJavaScript('window.__openFind && window.__openFind()').catch(() => {})
      } else {
        safeSend(mainWindowGetter(), 'browser:open-find', { conversationId: s.key === '__default__' ? null : s.key })
      }
      return
    }

    // Ctrl/Cmd+I: Toggle AI Companion side panel
    if (mod && !input.alt && key === 'i') {
      event.preventDefault()
      if (s.mode === 'window' && s.win && !s.win.isDestroyed()) {
        s.aiPanelOpen = !s.aiPanelOpen
        layout(s)
        syncTabBar(s)
      }
      return
    }

    // Ctrl/Cmd+D: Bookmark active tab
    if (mod && !input.alt && key === 'd') {
      if (s.mode === 'window' && s.win && !s.win.isDestroyed()) {
        event.preventDefault()
        s.win.webContents.executeJavaScript('window.__toggleBookmark && window.__toggleBookmark()').catch(() => {})
        return
      }
    }

    // Ctrl/Cmd + Plus/Equals: Zoom in
    if (mod && !input.alt && (key === '=' || key === '+')) {
      event.preventDefault()
      stepZoom(wc, 'in')
      syncTabBar(s)
      return
    }

    // Ctrl/Cmd + Minus: Zoom out
    if (mod && !input.alt && (key === '-' || key === '_')) {
      event.preventDefault()
      stepZoom(wc, 'out')
      syncTabBar(s)
      return
    }

    // Ctrl/Cmd + 0: Reset zoom
    if (mod && !input.alt && key === '0') {
      event.preventDefault()
      stepZoom(wc, 'reset')
      syncTabBar(s)
      return
    }
  })
  // Pop-ups become real tabs, but OAuth/SSO login flows (Google, X, etc.) need native child popups
  // so window.opener is preserved for token exchanges without 'exchange-token-error'.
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
  wc.on('render-process-gone', () => {
    // Mirror closeTab's cleanup order: detach the view from its host BEFORE
    // dropping it from s.tabs. showActive() only ever removes/attaches views
    // for tabIds still present in the map, so deleting first (as this used to)
    // left a crashed tab's WebContentsView permanently attached to
    // h.contentView.children with no code path left to ever remove it — an
    // orphaned, unusable view leaked for the life of the session.
    const t = s.tabs.get(tabId)
    const h = host(s)
    if (t && h && !h.isDestroyed() && h.contentView.children.includes(t.view)) {
      safe(() => h.contentView.removeChildView(t.view))
    }
    s.tabs.delete(tabId)
    if (s.activeTabId === tabId) s.activeTabId = [...s.tabs.keys()][0] || null
    showActive(s)
  })

  showActive(s)
  const targetUrl = isNewTabUrl(url) ? NEW_TAB_URL : url
  navigate(s, tabId, targetUrl)
  return tabId
}

function navigate(s, tabId, url) {
  const targetUrl = isNewTabUrl(url) ? NEW_TAB_URL : url
  const t = tabFor(s, tabId)
  if (!t) return Promise.resolve({ success: false, error: 'No such tab' })
  if (t.hibernated) {
    // Navigating away: wake the view without first loading the stale URL.
    t.hibernated = false
    t.hibernationState = null
    t.restoreState = null
    console.log(`[Hibernation] Tab ${tabId} woken for navigation`)
  }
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
  // Record closed tab URL for Ctrl+Shift+T reopen
  const closedUrl = t.hibernated
    ? t.hibernationState?.url
    : safe(() => t.view.webContents.getURL(), '')
  if (closedUrl && !isNewTabUrl(closedUrl)) {
    if (!s.closedTabs) s.closedTabs = []
    const closedTitle = t.hibernated
      ? (t.hibernationState?.title || closedUrl)
      : (safe(() => t.view.webContents.getTitle(), '') || closedUrl)
    s.closedTabs.push({ url: closedUrl, title: closedTitle })
    if (s.closedTabs.length > 20) s.closedTabs.shift()
  }
  const h = host(s)
  if (h && !h.isDestroyed() && h.contentView.children.includes(t.view)) {
    h.contentView.removeChildView(t.view)
  }
  if (s.tabs.size === 1) saveBrowserSession(s)
  safe(() => t.view.webContents.close())
  s.tabs.delete(tabId)
  if (s.activeTabId === tabId) s.activeTabId = [...s.tabs.keys()][0] || null
  // Last tab closed: hide the surface, but keep the session so the next call
  // reopens it. Hidden rather than destroyed for the same reason as setMode.
  if (!s.tabs.size && s.mode === 'window' && s.win && !s.win.isDestroyed()) s.win.hide()
  showActive(s)
  return { success: true, tabs: listTabs(s) }
}

function reopenClosedTab(s) {
  if (!s.closedTabs || !s.closedTabs.length) return null
  const entry = s.closedTabs.pop()
  const id = createTab(s, entry.url)
  s.activeTabId = id
  showActive(s)
  return id
}

function orderedTabIds(s) {
  return listTabs(s).map(t => t.tabId)
}

function cycleTab(s, delta) {
  const ids = orderedTabIds(s)
  if (ids.length < 2) return
  const idx = Math.max(0, ids.indexOf(s.activeTabId))
  const next = (idx + delta + ids.length) % ids.length
  s.activeTabId = ids[next]
  showActive(s)
}

function selectTabByIndex(s, oneBased) {
  const ids = orderedTabIds(s)
  if (!ids.length) return
  const idx = oneBased === 9 ? ids.length - 1 : Math.min(oneBased - 1, ids.length - 1)
  if (idx >= 0 && ids[idx]) {
    s.activeTabId = ids[idx]
    showActive(s)
  }
}

function destroySession(key) {
  const s = sessions.get(key)
  if (!s) return
  saveBrowserSession(s)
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

// Read-only snapshot for the BrowserPanel inspector. Unlike readPage, this
// does not advance the agent's ref epoch or replace window.__yogatikRefs__, so
// opening the UI inspector cannot invalidate a tool call already in flight.
async function inspectPage(s, tabId) {
  const t = tabFor(s, tabId)
  if (!t) return { success: false, error: 'No such tab' }
  try {
    const raw = await t.view.webContents.executeJavaScript(walkerSource(0, false), true)
    const nodes = (raw?.nodes || []).slice(0, 160).map((n) => ({
      role: n.role || 'node',
      name: (n.name || n.text || n.role || 'Unnamed element').slice(0, 160),
      text: (n.text || '').slice(0, 160),
      depth: Math.max(0, Math.min(Number(n.depth) || 0, 10)),
      interactive: !!n.interactive,
    }))
    return {
      success: true,
      url: raw?.url || '',
      title: raw?.title || '',
      nodes,
      truncated: (raw?.nodes || []).length > nodes.length,
    }
  } catch (e) {
    return { success: false, error: e?.message || 'Could not inspect this page' }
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
// ===== PERSISTENT DOWNLOAD REGISTRY =====
// Module-level registry that survives window close/reopen and mode switches
const DOWNLOAD_CAP = 200
const downloadRegistry = new Map() // id -> record (persistent across windows)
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
  if (downloadRegistry.size <= DOWNLOAD_CAP) return
  const evictable = [...downloadRegistry.values()]
    .filter(d => d.state !== 'progressing')
    .sort((a, b) => a.startedAt - b.startedAt)
  for (const d of evictable) {
    if (downloadRegistry.size <= DOWNLOAD_CAP) break
    downloadRegistry.delete(d.id)
    downloadItems.delete(d.id)
  }
}

function broadcastDownload(rec) {
  // Broadcast to all windows (window mode)
  for (const s of sessions.values()) {
    if (s.mode === 'window' && s.win && !s.win.isDestroyed()) {
      safe(() => s.win.webContents.executeJavaScript(`window.__setDownload && window.__setDownload(${JSON.stringify(rec)})`).catch(() => {}))
    }
  }
  // Broadcast to panel mode via main window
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
    downloadRegistry.set(id, rec)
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
  const scoped = [...downloadRegistry.values()]
    .filter(d => d.sessionKey === key)
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, n)
  return { success: true, downloads: scoped }
}

function findDownload(id) {
  return downloadRegistry.get(id) || null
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

function registerBrowserControl(getMainWindow) {
  mainWindowGetter = typeof getMainWindow === 'function' ? getMainWindow : () => null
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
  ipcMain.handle('browser:inspect', (_e, p = {}) => inspectPage(S(p), p.tabId))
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
    markTabActive(s.activeTabId)
    // Clicking a sleeping tab must show its page again, not a blank view.
    if (s.tabs.get(p.tabId).hibernated) restoreTab(s, p.tabId)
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

  // ===== TAB GROUPS / WORKSPACES =====
  ipcMain.handle('browser:tab-group-create', (_e, p = {}) => {
    const s = S(p)
    const group = createTabGroup(s, p.label)
    return { success: true, group, groups: listTabGroups(s) }
  })

  ipcMain.handle('browser:tab-group-move', (_e, p = {}) => {
    const s = S(p)
    if (!p.tabId || !p.groupId) return { success: false, error: 'tabId and groupId required' }
    const group = moveTabToGroup(s, p.tabId, p.groupId)
    return { success: true, group, groups: listTabGroups(s) }
  })

  ipcMain.handle('browser:tab-group-delete', (_e, p = {}) => {
    const s = S(p)
    if (!p.groupId) return { success: false, error: 'groupId required' }
    const ok = deleteTabGroup(s, p.groupId)
    return { success: ok, groups: listTabGroups(s) }
  })

  ipcMain.handle('browser:tab-groups', (_e, p = {}) => {
    const s = getSession(p.conversationId)
    if (!s) return { success: true, groups: [] }
    return { success: true, groups: listTabGroups(s) }
  })

  // ===== VERTICAL TABS TOGGLE =====
  ipcMain.handle('browser:set-tab-orientation', (_e, p = {}) => {
    const s = S(p)
    const ok = setTabOrientation(s, p.orientation)
    return { success: ok, orientation: s.tabOrientation }
  })

  ipcMain.handle('browser:toggle-tab-orientation', (_e, p = {}) => {
    const s = S(p)
    const orientation = toggleTabOrientation(s)
    return { success: true, orientation }
  })

  // ===== RESIZABLE AI SIDECAR =====
  ipcMain.handle('browser:set-ai-panel-width', (_e, p = {}) => {
    const s = S(p)
    if (typeof p.width !== 'number') return { success: false, error: 'width required' }
    const width = setAiPanelWidth(s, p.width)
    return { success: true, width }
  })

  ipcMain.handle('browser:toggle-ai-panel', (_e, p = {}) => {
    const s = S(p)
    const open = toggleAiPanel(s)
    return { success: true, open }
  })

  // ===== FULL-PAGE SCREENSHOT =====
  ipcMain.handle('browser:capture-full-page', async (_e, p = {}) => {
    const s = S(p)
    const t = tabFor(s, p.tabId)
    if (!t) return { success: false, error: 'No such tab' }
    try {
      // Get full page dimensions
      const dims = await t.view.webContents.executeJavaScript(`({
        width: document.documentElement.scrollWidth,
        height: document.documentElement.scrollHeight,
        clientWidth: document.documentElement.clientWidth,
        clientHeight: document.documentElement.clientHeight
      })`, false)
      
      if (!dims || dims.width === 0 || dims.height === 0) {
        return { success: false, error: 'Could not determine page dimensions' }
      }
      
      // Capture full page
      const img = await t.view.webContents.capturePage({
        x: 0, y: 0,
        width: Math.ceil(dims.width),
        height: Math.ceil(dims.height)
      })
      
      if (img.isEmpty()) throw new Error('empty capture')
      
      return { success: true, image: img.toDataURL(), width: dims.width, height: dims.height }
    } catch (err) {
      return { success: false, error: err?.message || String(err) }
    }
  })

  // ===== READER MODE =====
  ipcMain.handle('browser:toggle-reader-mode', async (_e, p = {}) => {
    const s = S(p)
    const t = tabFor(s, p.tabId)
    if (!t) return { success: false, error: 'No such tab' }
    try {
      const result = await t.view.webContents.executeJavaScript(`(() => {
        // Check if already in reader mode
        if (document.body.classList.contains('yogatik-reader-mode')) {
          // Exit reader mode
          document.body.classList.remove('yogatik-reader-mode')
          const original = document.body.getAttribute('data-reader-original')
          if (original) document.body.innerHTML = original
          return { enabled: false }
        }
        
        // Enter reader mode - extract article content
        const article = document.querySelector('article') || 
          document.querySelector('[role="main"]') ||
          document.querySelector('main') ||
          document.body
        
        const clone = article.cloneNode(true)
        // Remove scripts, styles, ads, nav, etc.
        clone.querySelectorAll('script, style, nav, header, footer, aside, [role="banner"], [role="navigation"], .ad, .ads, #ads, [class*="advertisement"]').forEach(e => e.remove())
        
        // Save original
        document.body.setAttribute('data-reader-original', document.body.innerHTML)
        document.body.classList.add('yogatik-reader-mode')
        document.body.innerHTML = ''
        document.body.appendChild(clone)
        
        // Add reader mode styles
        const style = document.createElement('style')
        style.textContent = \`
          .yogatik-reader-mode { background: #0d1117 !important; color: #e6e6e6 !important; }
          .yogatik-reader-mode * { background: transparent !important; color: inherit !important; }
          .yogatik-reader-mode article, .yogatik-reader-mode main, .yogatik-reader-mode [role="main"] { max-width: 800px; margin: 0 auto; padding: 2rem 1rem; line-height: 1.7; font-size: 1.1rem; }
          .yogatik-reader-mode img, .yogatik-reader-mode video { max-width: 100%; height: auto; }
          .yogatik-reader-mode a { color: #6b8afd; }
          .yogatik-reader-mode h1, .yogatik-reader-mode h2, .yogatik-reader-mode h3 { color: #fff; margin-top: 2rem; margin-bottom: 1rem; }
          .yogatik-reader-mode p { margin-bottom: 1rem; }
        \`
        document.head.appendChild(style)
        
        return { enabled: true }
      })()`, false)
      return { success: true, ...result }
    } catch (err) {
      return { success: false, error: err?.message || String(err) }
    }
  })

  ipcMain.handle('browser:close', (_e, p = {}) => {
    destroySession((p && p.conversationId) || '__default__')
    return { success: true }
  })

  ipcMain.handle('browser:pick-element', async (_e, p = {}) => {
    const s = S(p)
    const t = tabFor(s, p.tabId)
    if (!t || t.view.webContents.isDestroyed()) return { success: false, error: 'Tab not found' }
    const wc = t.view.webContents
    try {
      const picked = await wc.executeJavaScript(`
        new Promise((resolve) => {
          if (window.__yogatikPickerCleanup) { try { window.__yogatikPickerCleanup() } catch {} }
          const box = document.createElement('div');
          box.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #38bdf8;background:rgba(56,189,248,0.14);border-radius:3px;transition:all 0.05s linear;display:none;';
          const tip = document.createElement('div');
          tip.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;background:#0f172a;color:#38bdf8;font:600 11px/1.3 ui-monospace,monospace;padding:2px 6px;border-radius:4px;border:1px solid #38bdf8;display:none;';
          document.documentElement.appendChild(box);
          document.documentElement.appendChild(tip);

          const cssSelector = (el) => {
            if (!el || el.nodeType !== 1) return '';
            if (el.id) return '#' + CSS.escape(el.id);
            const parts = [];
            let cur = el;
            while (cur && cur.nodeType === 1 && parts.length < 4) {
              let seg = cur.tagName.toLowerCase();
              if (cur.classList && cur.classList.length) {
                seg += '.' + Array.from(cur.classList).slice(0, 2).map(c => CSS.escape(c)).join('.');
              }
              parts.unshift(seg);
              cur = cur.parentElement;
            }
            return parts.join(' > ');
          };

          const cleanup = () => {
            document.removeEventListener('mousemove', onMove, true);
            document.removeEventListener('click', onClick, true);
            document.removeEventListener('keydown', onKey, true);
            box.remove(); tip.remove();
            delete window.__yogatikPickerCleanup;
          };
          window.__yogatikPickerCleanup = cleanup;

          const onMove = (e) => {
            const el = document.elementFromPoint(e.clientX, e.clientY);
            if (!el || el === box || el === tip) return;
            const r = el.getBoundingClientRect();
            box.style.display = 'block';
            box.style.left = r.left + 'px'; box.style.top = r.top + 'px';
            box.style.width = r.width + 'px'; box.style.height = r.height + 'px';
            tip.style.display = 'block';
            tip.style.left = Math.max(4, r.left) + 'px';
            tip.style.top = Math.max(4, r.top - 22) + 'px';
            tip.textContent = cssSelector(el);
          };
          const onClick = (e) => {
            e.preventDefault(); e.stopPropagation();
            const el = document.elementFromPoint(e.clientX, e.clientY);
            cleanup();
            if (!el) return resolve({ cancelled: true });
            const r = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            resolve({
              selector: cssSelector(el),
              tag: el.tagName.toLowerCase(),
              id: el.id || '',
              className: typeof el.className === 'string' ? el.className : '',
              text: String(el.innerText || el.textContent || '').trim().slice(0, 300),
              rect: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
              styles: { display: cs.display, color: cs.color, backgroundColor: cs.backgroundColor, fontSize: cs.fontSize },
              url: location.href,
              title: document.title,
            });
          };
          const onKey = (e) => {
            if (e.key === 'Escape') { e.preventDefault(); cleanup(); resolve({ cancelled: true }); }
          };
          document.addEventListener('mousemove', onMove, true);
          document.addEventListener('click', onClick, true);
          document.addEventListener('keydown', onKey, true);
        })
      `, true)
      if (!picked || picked.cancelled) return { success: false, cancelled: true }
      let imageDataUrl = null
      try {
        const shot = await wc.capturePage()
        imageDataUrl = shot.toDataURL('image/jpeg', 80)
      } catch {}
      return { success: true, picked, imageDataUrl }
    } catch (err) {
      return { success: false, error: err?.message || String(err) }
    }
  })

  ipcMain.handle('browser:set-viewport', async (_e, p = {}) => {
    const s = S(p)
    const t = tabFor(s, p.tabId)
    if (!t || t.view.webContents.isDestroyed()) return { success: false, error: 'Tab not found' }
    const presets = {
      fill: null,
      mobile: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true },
      tablet: { width: 768, height: 1024, deviceScaleFactor: 2, mobile: true },
      desktop: { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false },
    }
    const presetKey = String(p.preset || 'fill').toLowerCase()
    try {
      await ensureDebugger(t)
      const dbg = t.view.webContents.debugger
      const metrics = presets[presetKey]
      if (!metrics) {
        await dbg.sendCommand('Emulation.clearDeviceMetricsOverride')
      } else {
        await dbg.sendCommand('Emulation.setDeviceMetricsOverride', metrics)
      }
      return { success: true, preset: presetKey, metrics }
    } catch (err) {
      return { success: false, error: err?.message || String(err) }
    }
  })

  ipcMain.handle('browser:take-wheel', (_e, p = {}) => {
    const s = S(p)
    const t = tabFor(s, p.tabId)
    if (t) {
      t.humanControl = true
      t.helpRequested = false
      syncTabBar(s)
      return { success: true, humanControl: true }
    }
    return { success: false, error: 'Tab not found' }
  })

  ipcMain.handle('browser:release-wheel', (_e, p = {}) => {
    const s = S(p)
    const t = tabFor(s, p.tabId)
    if (t) {
      t.humanControl = false
      t.helpRequested = false
      syncTabBar(s)
      return { success: true, humanControl: false }
    }
    return { success: false, error: 'Tab not found' }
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
        if (typeof tabId === 'string' && s.tabs.has(tabId)) { s.activeTabId = tabId; showActive(s) }
        break
      case 'new-tab': {
        const id = createTab(s, null)
        s.activeTabId = id
        showActive(s)
        break
      }
      case 'duplicate-tab': {
        const targetTab = (typeof tabId === 'string' && s.tabs.get(tabId)) || t
        const dupUrl = targetTab
          ? (targetTab.hibernated ? targetTab.hibernationState?.url : safe(() => targetTab.view.webContents.getURL(), ''))
          : null
        const id = createTab(s, dupUrl && !isNewTabUrl(dupUrl) ? dupUrl : null)
        s.activeTabId = id
        showActive(s)
        break
      }
      case 'reopen-closed-tab':
        reopenClosedTab(s)
        break
      case 'toggle-pin':
        if (typeof tabId === 'string' && s.tabs.has(tabId)) {
          const tab = s.tabs.get(tabId)
          if (tab) { tab.pinned = !tab.pinned; syncTabBar(s) }
        }
        break
      case 'close-other-tabs':
        if (typeof tabId === 'string' && s.tabs.has(tabId)) {
          for (const [id, tab] of [...s.tabs.entries()]) {
            if (id !== tabId && !tab.pinned) closeTab(s, id)
          }
          s.activeTabId = tabId
          showActive(s)
        }
        break
      case 'reload-tab':
        if (typeof tabId === 'string' && s.tabs.has(tabId)) {
          const tab = s.tabs.get(tabId)
          if (tab) { tab.view.webContents.reloadIgnoringCache(); tab.refEpoch++ }
        }
        break
      case 'next-tab':
        cycleTab(s, 1)
        break
      case 'prev-tab':
        cycleTab(s, -1)
        break
      case 'select-index':
        if (Number.isFinite(arg)) selectTabByIndex(s, Number(arg))
        break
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
      case 'toggle-shield':
        setAdShieldEnabled(!isAdShieldEnabled())
        syncTabBar(s)
        break
      case 'toggle-site-shield': {
        const curUrl = t ? safe(() => t.view.webContents.getURL(), '') : ''
        const host = curUrl ? safe(() => new URL(curUrl).hostname, '') : ''
        if (host) {
          if (isSiteAllowed(host)) removeUserAllowHost(host)
          else addUserAllowHost(host)
          t.view.webContents.reload()
          syncTabBar(s)
        }
        break
      }
      case 'restore-session':
        restoreSavedSession(s)
        break
      case 'group-tab':
        if (typeof tabId === 'string' && s.tabs.has(tabId)) {
          const tab = s.tabs.get(tabId)
          const g = createTabGroup(s, `Group ${s.tabGroups.size + 1}`)
          moveTabToGroup(s, tabId, g.id)
          if (tab) tab.groupId = g.id
          syncTabBar(s)
        }
        break
      case 'ungroup-tab':
        if (typeof tabId === 'string' && s.tabs.has(tabId)) {
          const tab = s.tabs.get(tabId)
          for (const g of s.tabGroups.values()) {
            const idx = g.tabIds.indexOf(tabId)
            if (idx >= 0) g.tabIds.splice(idx, 1)
          }
          if (tab) tab.groupId = null
          syncTabBar(s)
        }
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
          t.helpRequested = false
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
      case 'send-to-main-chat': {
        const payload = arg && typeof arg === 'object' ? arg : {}
        const mw = mainWindowGetter()
        if (mw && !mw.isDestroyed()) {
          safeSend(mw, 'browser:insert-into-chat', payload)
        }
        break
      }
      default:
        break
    }
  })
}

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

async function handleBrowserAiQuery(s, payload) {
  const t = activeTab(s)
  if (!t || !s.win || s.win.isDestroyed()) return
  const wc = t.view.webContents
  const type = payload.type || 'summarize'
  const question = payload.question || ''

  try {
    const info = await wc.executeJavaScript(`
      (() => {
        const title = document.title || 'Untitled Page'
        const url = location.href
        const isYouTube = location.hostname.includes('youtube.com')
        const ytTitle = document.querySelector('h1.ytd-watch-metadata yt-formatted-string')?.innerText || ''
        const ytChannel = document.querySelector('#owner-sub-count, #upload-info #text a')?.innerText || ''
        const ytDesc = document.querySelector('#description-inline-expander, #description')?.innerText || ''
        
        const clone = document.body.cloneNode(true)
        const remove = clone.querySelectorAll('script, style, noscript, svg, nav, footer, header, [role="banner"], [role="navigation"]')
        remove.forEach(e => e.remove())
        const text = (clone.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 15000)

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
      })()
    `)

    if (!info) {
      s.win.webContents.executeJavaScript(
        `window.__setAiResult && window.__setAiResult(${JSON.stringify({ error: 'Unable to read page contents' })})`
      ).catch(() => {})
      return
    }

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

    s.win.webContents.executeJavaScript(
      `window.__setAiResult && window.__setAiResult(${JSON.stringify({
        type,
        result: responseMarkdown,
        title: info.title,
        url: info.url,
      })})`
    ).catch(() => {})
  } catch (err) {
    s.win.webContents.executeJavaScript(
      `window.__setAiResult && window.__setAiResult(${JSON.stringify({ error: err.message || 'Analysis failed' })})`
    ).catch(() => {})
  }
}

// ── Cookies ──────────────────────────────────────────────────────────────
ipcMain.handle('browser:get-cookies', async (_e, p = {}) => {
  const s = getSession(p.conversationId || '__default__')
  const t = tabFor(s, p.tabId)
  if (!t) return { success: false, error: 'No such tab' }
  try {
    const cookies = await t.view.webContents.session.cookies.get({ url: p.url })
    return { success: true, cookies }
  } catch (err) {
    return { success: false, error: err?.message || String(err) }
  }
})

ipcMain.handle('browser:set-cookies', async (_e, p = {}) => {
  const s = getSession(p.conversationId || '__default__')
  const t = tabFor(s, p.tabId)
  if (!t) return { success: false, error: 'No such tab' }
  if (!Array.isArray(p.cookies)) return { success: false, error: 'cookies array required' }
  try {
    for (const cookie of p.cookies) {
      await t.view.webContents.session.cookies.set(cookie)
    }
    return { success: true, set: p.cookies.length }
  } catch (err) {
    return { success: false, error: err?.message || String(err) }
  }
})

// ── Storage ────────────────────────────────────────────────────────────────
ipcMain.handle('browser:get-storage', async (_e, p = {}) => {
  const s = getSession(p.conversationId || '__default__')
  const t = tabFor(s, p.tabId)
  if (!t) return { success: false, error: 'No such tab' }
  if (!p.type || !['local', 'session'].includes(p.type)) {
    return { success: false, error: 'type must be "local" or "session"' }
  }
  try {
    const data = await t.view.webContents.executeJavaScript(`(() => {
      const store = (() => {
        try { return window.${p.type}Storage } catch { return null }
      })()
      if (!store) return null
      const out = {}
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i)
        out[key] = store.getItem(key)
      }
      return out
    })()`, false)
    return { success: true, type: p.type, data }
  } catch (err) {
    return { success: false, error: err?.message || String(err) }
  }
})

ipcMain.handle('browser:set-storage', async (_e, p = {}) => {
  const s = getSession(p.conversationId || '__default__')
  const t = tabFor(s, p.tabId)
  if (!t) return { success: false, error: 'No such tab' }
  if (!p.type || !['local', 'session'].includes(p.type)) {
    return { success: false, error: 'type must be "local" or "session"' }
  }
  if (!p.key) return { success: false, error: 'key required' }
  try {
    await t.view.webContents.executeJavaScript(`(() => {
      window.${p.type}Storage.setItem(${JSON.stringify(p.key)}, ${JSON.stringify(p.value)})
    })()`, false)
    return { success: true }
  } catch (err) {
    return { success: false, error: err?.message || String(err) }
  }
})

// ── Downloads list & cancel ───────────────────────────────────────────────
ipcMain.handle('browser:get-downloads', async (_e, p = {}) => {
  const s = getSession(p.conversationId || '__default__')
  const all = Array.from(downloadRegistry.values()).filter(d => !p.sessionKey || d.sessionKey === s.key)
  return { success: true, downloads: all.sort((a, b) => b.startTime - a.startTime) }
})

ipcMain.handle('browser:cancel-download', async (_e, p = {}) => {
  const dl = downloadRegistry.get(p.downloadId)
  if (!dl) return { success: false, error: 'No such download' }
  try {
    dl.state = 'cancelled'
    dl.endTime = Date.now()
    return { success: true }
  } catch (err) {
    return { success: false, error: err?.message || String(err) }
  }
})

// ── Zoom ──────────────────────────────────────────────────────────────────
ipcMain.handle('browser:set-zoom', async (_e, p = {}) => {
  const s = getSession(p.conversationId || '__default__')
  const t = tabFor(s, p.tabId)
  if (!t) return { success: false, error: 'No such tab' }
  if (typeof p.zoomFactor !== 'number') return { success: false, error: 'zoomFactor required' }
  try {
    t.view.webContents.setZoomLevel(Math.log2(p.zoomFactor))
    t.zoomFactor = p.zoomFactor
    return { success: true, zoomFactor: p.zoomFactor }
  } catch (err) {
    return { success: false, error: err?.message || String(err) }
  }
})

module.exports = {
  sessions, getSession, ensureSession, listTabs, setMode, showActive, layout,
  createTab, navigate, closeTab, destroySession, destroyAllSessions,
  tabFor, activeTab, readPage, click, typeText, pressKey, scroll, screenshot,
  zoomTab, findInPage, stopFindInPage, listDownloads, navSnapshot,
  registerBrowserControl,
  createTabGroup, moveTabToGroup, deleteTabGroup, listTabGroups,
  setTabOrientation, toggleTabOrientation,
  setAiPanelWidth, toggleAiPanel,
  hibernateTab, restoreTab, markTabActive,
  startHibernationAndCleanupTimers, stopHibernationAndCleanupTimers,
}
