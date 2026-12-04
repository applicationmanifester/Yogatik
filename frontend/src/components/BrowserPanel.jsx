import React, { useEffect, useRef, useState, useCallback } from 'react'
import {
  ExternalLink, X, ArrowLeft, ArrowRight, RotateCw, Plus,
  ZoomIn, ZoomOut, Search, Download, FolderOpen, Eye, Layers, Check, Sparkles, Compass, RefreshCw,
  Crosshair, Smartphone, Globe, Bookmark, History, Copy, Star, Pin, Volume2, VolumeX, Menu, ChevronDown,
} from 'lucide-react'

const sessionKeyFor = (conversationId) => conversationId || '__default__'

function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

function normalizeBrowserAddress(input) {
  const value = String(input || '').trim()
  if (!value) return ''
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(value)) return value

  const shortcuts = {
    youtube: 'https://www.youtube.com',
    google: 'https://www.google.com',
    github: 'https://github.com',
    reddit: 'https://www.reddit.com',
    wikipedia: 'https://www.wikipedia.org',
    chatgpt: 'https://chatgpt.com',
  }
  const shortcut = shortcuts[value.toLowerCase()]
  if (shortcut) return shortcut

  const isHost = !/\s/.test(value) && (
    /^localhost(?::\d+)?(?:\/.*)?$/i.test(value)
    || /^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?:\/.*)?$/.test(value)
    || /^[a-z\d](?:[a-z\d-]*[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]*[a-z\d])?)+(?:[/:?#].*)?$/i.test(value)
  )
  return isHost
    ? `https://${value}`
    : `https://duckduckgo.com/?q=${encodeURIComponent(value)}`
}

// Chrome around a hole. A WebContentsView is an OS-level layer composited above
// the renderer's DOM — it cannot be occluded by React markup and z-index does not
// apply to it. So this panel renders the frame and reports where the native view
// should sit; main positions it to match.
export function BrowserPanel({ conversationId, url, onPopOut, onClose, occluded }) {
  const holeRef = useRef(null)
  const addrRef = useRef(null)
  const findRef = useRef(null)
  const downloadsWrapRef = useRef(null)
  const tabMenuRef = useRef(null)
  const bookmarksWrapRef = useRef(null)
  const initialUrl = url || 'https://yogatik.web.app/browser'
  const [addrValue, setAddrValue] = useState(initialUrl)
  const [nav, setNav] = useState({
    tabs: [{ tabId: 'tab-1', url: initialUrl, title: 'Yogatik Browser' }],
    activeTabId: 'tab-1',
    url: initialUrl,
    canGoBack: false,
    canGoForward: false,
    loading: false,
    zoomPercent: 100
  })
  const [findOpen, setFindOpen] = useState(false)
  const [findText, setFindText] = useState('')
  const [findResult, setFindResult] = useState({ matches: 0, activeMatchOrdinal: 0 })
  const [downloads, setDownloads] = useState([])
  const [downloadsOpen, setDownloadsOpen] = useState(false)
  const [indexState, setIndexState] = useState(null) // null | 'indexing' | 'indexed' | 'error'
  const [pickingElement, setPickingElement] = useState(false)
  const [viewportPreset, setViewportPreset] = useState('fill')

  // Tab context menu state
  const [tabMenu, setTabMenu] = useState(null) // { tabId, x, y }

  // Bookmarks & History state
  const [bookmarksOpen, setBookmarksOpen] = useState(false)
  const [bookmarksTab, setBookmarksTab] = useState('bookmarks') // 'bookmarks' | 'history'
  const [bookmarks, setBookmarks] = useState([])
  const [history, setHistory] = useState([])

  // Session restore state
  const [savedSession, setSavedSession] = useState(null)

  // Favicon cache
  const [favicons, setFavicons] = useState({})

  const handlePickElement = async () => {
    const b = br()
    if (!b?.pickElement || pickingElement) return
    setPickingElement(true)
    try {
      const res = await b.pickElement({ conversationId, tabId: nav.activeTabId })
      if (res?.success && res.picked) {
        const p = res.picked
        const snippet = `<${p.tag}> "${p.text || ''}" styles=${JSON.stringify(p.styles || {})} rect=${JSON.stringify(p.rect || {})}`
        window.dispatchEvent(new CustomEvent('yogatik:add-context-chip', {
          detail: {
            type: 'browser-element',
            label: p.selector || p.tag,
            selector: p.selector,
            url: p.url || nav.url,
            snippet,
            imageDataUrl: res.imageDataUrl || null,
          },
        }))
      }
    } catch { /* ignore cancel */ }
    setPickingElement(false)
  }

  const handleViewportChange = async (preset) => {
    setViewportPreset(preset)
    await br()?.setViewport?.({ conversationId, tabId: nav.activeTabId, preset }).catch(() => {})
  }

  const handleIndexCurrentPage = async () => {
    const targetUrl = nav.url || url
    if (!targetUrl || targetUrl.startsWith('about:')) return
    setIndexState('indexing')
    try {
      const { indexUrlDirect } = await import('../tools/localIndexEngine.js')
      await indexUrlDirect(targetUrl)
      setIndexState('indexed')
      setTimeout(() => setIndexState(null), 3000)
    } catch {
      setIndexState('error')
      setTimeout(() => setIndexState(null), 3000)
    }
  }

  // ── Agent Eye / DOM Inspector State ──
  const [inspectorOpen, setInspectorOpen] = useState(false)
  const [inspectorTab, setInspectorTab] = useState('tree')
  const [domNodes, setDomNodes] = useState([])
  const [inspectionLoading, setInspectionLoading] = useState(false)
  const [inspectionError, setInspectionError] = useState('')
  const inspectorRequestRef = useRef(0)

  const br = () => (typeof window !== 'undefined' && window.__YOGATIK_BROWSER__) || null

  const inspectCurrentPage = useCallback(async () => {
    const b = br()
    const requestId = ++inspectorRequestRef.current
    if (!b?.inspect) {
      setDomNodes([])
      setInspectionError('Browser bridge not available (web build)')
      return
    }
    setInspectionLoading(true)
    setInspectionError('')
    try {
      const res = await b.inspect({ conversationId, tabId: nav.activeTabId })
      if (requestId !== inspectorRequestRef.current) return
      if (res?.success) {
        setDomNodes(res.nodes || [])
      } else {
        setInspectionError(res?.error || 'Inspection failed')
        setDomNodes([])
      }
    } catch (err) {
      if (requestId === inspectorRequestRef.current) {
        setInspectionError(err?.message || String(err))
        setDomNodes([])
      }
    } finally {
      if (requestId === inspectorRequestRef.current) setInspectionLoading(false)
    }
  }, [conversationId, nav.activeTabId])

  // ── Navigation & Tab Management ──
  const goBack = () => br()?.history({ conversationId, direction: 'back' })
  const goForward = () => br()?.history({ conversationId, direction: 'forward' })
  const doReload = () => br()?.reload({ conversationId })

  const newTab = () => {
    if (br()) {
      br()?.newTab({ conversationId })
    } else {
      const newId = `tab-${Date.now()}`
      const newTabObj = { tabId: newId, url: '', title: 'New Tab' }
      setNav((prev) => {
        const existingTabs = prev.tabs && prev.tabs.length > 0
          ? prev.tabs
          : [{ tabId: 'tab-1', url: prev.url || '', title: 'Tab 1' }]
        return {
          ...prev,
          tabs: [...existingTabs, newTabObj],
          activeTabId: newId,
          url: '',
        }
      })
      setAddrValue('')
      setTimeout(() => addrRef.current?.focus(), 50)
    }
  }

  const selectTab = (tabId) => {
    if (br()) {
      br()?.selectTab({ conversationId, tabId })
    } else {
      setNav((prev) => {
        const t = prev.tabs?.find((tab) => tab.tabId === tabId)
        if (t) setAddrValue(t.url || '')
        return {
          ...prev,
          activeTabId: tabId,
          url: t ? t.url : prev.url,
        }
      })
    }
  }

  const closeTab = (e, tabId) => {
    e.stopPropagation()
    if (br()) {
      br()?.closeTab({ conversationId, tabId })
    } else {
      setNav((prev) => {
        const remaining = (prev.tabs || []).filter((t) => t.tabId !== tabId)
        const nextTabs = remaining.length > 0 ? remaining : [{ tabId: `tab-${Date.now()}`, url: '', title: 'New Tab' }]
        const nextActive = prev.activeTabId === tabId ? nextTabs[0].tabId : prev.activeTabId
        const activeTab = nextTabs.find((t) => t.tabId === nextActive)
        if (activeTab) setAddrValue(activeTab.url || '')
        return {
          ...prev,
          tabs: nextTabs,
          activeTabId: nextActive,
          url: activeTab ? activeTab.url : '',
        }
      })
    }
  }

  const zoom = (direction) => br()?.zoom({ conversationId, direction })

  const submitAddr = (e) => {
    e.preventDefault()
    const targetUrl = normalizeBrowserAddress(addrValue)
    if (!targetUrl) return
    setAddrValue(targetUrl)
    if (br()) {
      br()?.navigate({ conversationId, url: targetUrl })
    } else {
      setNav((prev) => {
        let title = targetUrl
        try { title = new URL(targetUrl).hostname.replace(/^www\./, '') } catch {}
        const updatedTabs = (prev.tabs || []).map((t) =>
          t.tabId === prev.activeTabId ? { ...t, url: targetUrl, title } : t
        )
        return {
          ...prev,
          url: targetUrl,
          tabs: updatedTabs.length > 0 ? updatedTabs : [{ tabId: 'tab-1', url: targetUrl, title }],
          activeTabId: prev.activeTabId || 'tab-1',
        }
      })
    }
    addrRef.current?.blur()
  }

  // The in-app view is a WebContentsView with its own session. A link the user
  // wants to keep, share or sign into elsewhere belongs in their REAL browser,
  // not in this isolated tab — and there was no way to get it there except
  // retyping the URL from the address bar.
  const openInDefaultBrowser = () => {
    const u = nav.url || url
    if (!u || /^(about:|yogatik:)/.test(u)) return
    const desktop = typeof window !== 'undefined' ? window.__YOGATIK_DESKTOP__ : null
    if (desktop?.openExternal) {
      try { Promise.resolve(desktop.openExternal(u)).catch(() => {}) } catch { /* bridge failed */ }
      return
    }
    try { window.open(u, '_blank', 'noopener,noreferrer') } catch { /* popup blocked */ }
  }

  const runFind = async (opts = {}) => {
    if (!findText.trim()) { setFindResult({ matches: 0, activeMatchOrdinal: 0 }); return }
    const res = await br()?.find({ conversationId, text: findText, forward: true, findNext: false, ...opts })
    if (res?.success) setFindResult({ matches: res.matches || 0, activeMatchOrdinal: res.activeMatchOrdinal || 0 })
  }
  const findKeyDown = (e) => {
    if (e.key === 'Escape') { setFindOpen(false); return }
    if (e.key !== 'Enter') return
    e.preventDefault()
    runFind({ findNext: true, forward: !e.shiftKey })
  }

  // ── Tab context menu handlers ──
  const openTabMenu = (e, tabId) => {
    e.preventDefault()
    e.stopPropagation()
    const rect = e.currentTarget.getBoundingClientRect()
    setTabMenu({ tabId, x: e.clientX, y: e.clientY })
  }

  const closeTabMenu = () => setTabMenu(null)

  const tabMenuAction = async (action, tabId) => {
    const b = br()
    if (!b) return
    switch (action) {
      case 'reload':
        await b.reload({ conversationId, tabId })
        break
      case 'duplicate':
        await b.newTab({ conversationId })
        // The new tab will get the same URL via nav-state push
        break
      case 'pin':
      case 'unpin':
        // Pin/unpin is a visual state; main process doesn't track it yet
        // Store locally and re-apply on nav-state updates
        setNav(prev => ({
          ...prev,
          tabs: prev.tabs.map(t => t.tabId === tabId ? { ...t, pinned: action === 'pin' } : t)
        }))
        break
      case 'group':
      case 'ungroup':
        // Grouping not yet implemented in main
        break
      case 'mute':
      case 'unmute':
        setNav(prev => ({
          ...prev,
          tabs: prev.tabs.map(t => t.tabId === tabId ? { ...t, muted: action === 'mute' } : t)
        }))
        break
      case 'reopen-closed':
        if (nav.closedTabs?.length) {
          await b.newTab({ conversationId })
        }
        break
      case 'close-others':
        await Promise.all(
          nav.tabs.filter(t => t.tabId !== tabId && !t.pinned).map(t =>
            b.closeTab({ conversationId, tabId: t.tabId })
          )
        )
        break
      case 'close':
        await b.closeTab({ conversationId, tabId })
        break
    }
    closeTabMenu()
  }

  // ── Bookmarks & History ──
  const toggleBookmarks = () => setBookmarksOpen(v => !v)

  const addBookmark = async () => {
    const u = nav.url
    if (!u || /^(about:|yogatik:)/.test(u)) return
    try {
      const title = new URL(u).hostname.replace(/^www\./, '')
      const newBm = { id: Date.now(), url: u, title, created: Date.now() }
      setBookmarks(prev => [newBm, ...prev])
      localStorage.setItem('yogatik-bookmarks', JSON.stringify([newBm, ...bookmarks]))
    } catch {}
  }

  const removeBookmark = (id) => {
    setBookmarks(prev => {
      const next = prev.filter(b => b.id !== id)
      localStorage.setItem('yogatik-bookmarks', JSON.stringify(next))
      return next
    })
  }

  const loadBookmarks = () => {
    try {
      const stored = JSON.parse(localStorage.getItem('yogatik-bookmarks') || '[]')
      setBookmarks(stored)
    } catch {}
  }

  const loadHistory = () => {
    // History is loaded from nav-state pushes; we can also persist locally
    try {
      const stored = JSON.parse(localStorage.getItem('yogatik-history') || '[]')
      setHistory(stored)
    } catch {}
  }

  const addToHistory = (url, title) => {
    if (!url || /^(about:|yogatik:)/.test(url)) return
    const entry = { url, title, visited: Date.now() }
    setHistory(prev => {
      const filtered = prev.filter(h => h.url !== url)
      const next = [entry, ...filtered].slice(0, 500)
      localStorage.setItem('yogatik-history', JSON.stringify(next))
      return next
    })
  }

  const openBookmark = (url) => {
    const b = br()
    if (b) b.navigate({ conversationId, url })
    else setNav(prev => ({ ...prev, url, activeTabId: prev.activeTabId }))
    setBookmarksOpen(false)
  }

  const openHistory = (url) => openBookmark(url)

  const clearHistory = () => {
    setHistory([])
    localStorage.removeItem('yogatik-history')
  }

  // ── Session restore ──
  const loadSavedSession = async () => {
    try {
      const stored = JSON.parse(localStorage.getItem('yogatik-session') || 'null')
      if (stored && Array.isArray(stored.tabs)) setSavedSession(stored)
    } catch {}
  }

  const restoreSession = async () => {
    if (!savedSession) return
    const b = br()
    if (!b) return
    for (const t of savedSession.tabs) {
      if (t.url && !/^(about:|yogatik:)/.test(t.url)) {
        await b.newTab({ conversationId })
        await new Promise(r => setTimeout(r, 50))
        await b.navigate({ conversationId, url: t.url })
      }
    }
    setSavedSession(null)
    localStorage.removeItem('yogatik-session')
  }

  const saveCurrentSession = () => {
    const session = {
      tabs: nav.tabs.map(t => ({ url: t.url, title: t.title })),
      saved: Date.now()
    }
    localStorage.setItem('yogatik-session', JSON.stringify(session))
    setSavedSession(session)
  }

  // ── Favicon helpers ──
  const getFavicon = (url) => {
    if (!url || !/^https?:/.test(url)) return null
    try {
      const host = new URL(url).hostname
      return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=32`
    } catch { return null }
  }

  // ── Keyboard shortcuts ──
  useEffect(() => {
    const handleKeyDown = (e) => {
      // Don't intercept if typing in an input
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable) return
      const mod = e.metaKey || e.ctrlKey
      if (!mod) return

      switch (e.key.toLowerCase()) {
        case 't': // New tab
          e.preventDefault()
          newTab()
          break
        case 'w': // Close tab
          e.preventDefault()
          if (nav.tabs.length > 1) closeTab(e, nav.activeTabId)
          break
        case 'tab': // Cycle tabs
          e.preventDefault()
          cycleTab(e.shiftKey ? -1 : 1)
          break
        case 'l': // Focus address bar
        case 'd':
          if (e.altKey && e.key === 'd') { // Alt+D
            e.preventDefault()
            addrRef.current?.focus()
            addrRef.current?.select()
          } else if (e.key === 'l' && !e.altKey) { // Ctrl+L
            e.preventDefault()
            addrRef.current?.focus()
            addrRef.current?.select()
          }
          break
        case 'f': // Find in page
          e.preventDefault()
          setFindOpen(true)
          break
        case 'r': // Reload
          e.preventDefault()
          doReload()
          break
        case 'n': // New window (pop out)
          e.preventDefault()
          onPopOut()
          break
        case '1': case '2': case '3': case '4':
        case '5': case '6': case '7': case '8': case '9': // Switch tab by index
          e.preventDefault()
          selectTabByIndex(Number(e.key))
          break
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [conversationId, nav.tabs, nav.activeTabId])

  // ── Click outside to close menus ──
  useEffect(() => {
    const onDocClick = (e) => {
      if (tabMenu && tabMenuRef.current && !tabMenuRef.current.contains(e.target)) closeTabMenu()
      if (bookmarksOpen && bookmarksWrapRef.current && !bookmarksWrapRef.current.contains(e.target)) setBookmarksOpen(false)
      if (downloadsOpen && downloadsWrapRef.current && !downloadsWrapRef.current.contains(e.target)) setDownloadsOpen(false)
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [tabMenu, bookmarksOpen, downloadsOpen])

  // Load bookmarks/history/session on mount
  useEffect(() => {
    loadBookmarks()
    loadHistory()
    loadSavedSession()
  }, [])

  // Track history when URL changes
  useEffect(() => {
    if (nav.url && !/^(about:|yogatik:)/.test(nav.url)) {
      addToHistory(nav.url, nav.tabs?.find(t => t.tabId === nav.activeTabId)?.title || '')
    }
  }, [nav.url, nav.activeTabId])

  // Persist session on tab changes
  useEffect(() => {
    if (nav.tabs?.length) saveCurrentSession()
  }, [nav.tabs])

  // Cycle tabs (Ctrl+Tab / Ctrl+Shift+Tab)
  const cycleTab = (direction) => {
    if (!nav.tabs.length) return
    const idx = nav.tabs.findIndex(t => t.tabId === nav.activeTabId)
    const nextIdx = (idx + direction + nav.tabs.length) % nav.tabs.length
    selectTab(nav.tabs[nextIdx].tabId)
  }

  // Select tab by index (Ctrl+1-9)
  const selectTabByIndex = (index) => {
    const tab = nav.tabs[index - 1]
    if (tab) selectTab(tab.tabId)
  }

  // ── Nav state subscription ──
  useEffect(() => {
    const b = br()
    if (!b) return
    let cancelled = false
    b.getNavState?.({ conversationId }).then((res) => {
      if (cancelled || !res) return
      setNav(res)
      if (document.activeElement !== addrRef.current) setAddrValue(res.url || '')
    }).catch(() => {})
    const unsub = b.onNavState?.((payload) => {
      if (!payload || payload.conversationId !== conversationId) return
      setNav(payload)
      if (document.activeElement !== addrRef.current) setAddrValue(payload.url || '')
    })
    return () => { cancelled = true; unsub?.() }
  }, [conversationId])

  // Ctrl/Cmd+F inside the PAGE never reaches this component — the page is a
  // separate top-level browsing context — so main intercepts it there and
  // pushes this event to open OUR find bar.
  useEffect(() => {
    const b = br()
    if (!b) return
    const unsub = b.onOpenFind?.((payload) => {
      if (!payload || payload.conversationId !== conversationId) return
      setFindOpen(true)
    })
    return () => unsub?.()
  }, [conversationId])

  useEffect(() => {
    if (findOpen) { setTimeout(() => findRef.current?.focus(), 0); return }
    br()?.findStop({ conversationId })
    setFindText('')
    setFindResult({ matches: 0, activeMatchOrdinal: 0 })
  }, [findOpen])

  // Downloads: seeded via a pull, then kept live via push — same shape as nav
  // state. Scoped by session key, since the record on the main-process side
  // carries the RAW key ('__default__' for no conversation) rather than the
  // null this component uses for the same case.
  useEffect(() => {
    const b = br()
    if (!b) return
    let cancelled = false
    const key = sessionKeyFor(conversationId)
    b.downloads?.({ conversationId }).then((res) => {
      if (cancelled || !res?.success) return
      setDownloads(res.downloads || [])
    }).catch(() => {})
    const unsub = b.onDownload?.((rec) => {
      if (!rec || rec.sessionKey !== key) return
      setDownloads((prev) => [rec, ...prev.filter((d) => d.id !== rec.id)].slice(0, 50))
    })
    return () => { cancelled = true; unsub?.() }
  }, [conversationId])

  // Ctrl/Cmd+L pressed while focus is inside the WebContentsView never reaches
  // this React chrome. Main pushes the same event it uses for Ctrl+F; without
  // this, panel mode was the only browser surface with a dead address shortcut.
  useEffect(() => {
    const off = br()?.onFocusAddress?.((payload) => {
      if (payload?.conversationId && payload.conversationId !== conversationId) return
      addrRef.current?.focus()
      addrRef.current?.select()
    })
    return () => { try { off?.() } catch { /* bridge torn down */ } }
  }, [conversationId])

  const inProgressCount = downloads.filter((d) => d.state === 'progressing').length

  const showTabStrip = Boolean(nav.tabs && nav.tabs.length > 0)

  return (
    <div className="browser-panel">
      <div className="browser-panel-header">
        <div className="browser-panel-toolbar">
          <button className="artifact-btn" onClick={goBack} disabled={!nav.canGoBack} title="Back" aria-label="Back">
            <ArrowLeft size={14} />
          </button>
          <button className="artifact-btn" onClick={goForward} disabled={!nav.canGoForward} title="Forward" aria-label="Forward">
            <ArrowRight size={14} />
          </button>
          <button className={`artifact-btn${nav.loading ? ' loading' : ''}`} onClick={doReload} title="Reload" aria-label="Reload">
            <RotateCw size={14} />
          </button>
          <form className="browser-panel-addr-form" onSubmit={submitAddr}>
            <input
              ref={addrRef}
              className="browser-panel-addr"
              value={addrValue}
              onChange={(e) => setAddrValue(e.target.value)}
              placeholder="Search or enter address"
              spellCheck={false}
              autoComplete="off"
              title={url}
            />
          </form>
          <button
            className="artifact-btn"
            onClick={openInDefaultBrowser}
            disabled={!nav.url || /^(about:|yogatik:)/.test(nav.url)}
            title="Open this page in your default browser"
            aria-label="Open in default browser"
          >
            <Globe size={14} />
          </button>
          <button
            className="artifact-btn"
            onClick={addBookmark}
            disabled={!nav.url || /^(about:|yogatik:)/.test(nav.url)}
            title="Bookmark this page (Ctrl+D)"
            aria-label="Bookmark this page"
          >
            <Bookmark size={14} />
          </button>
          <div className="browser-panel-bookmarks-wrap" ref={bookmarksWrapRef}>
            <button
              className="artifact-btn"
              onClick={toggleBookmarks}
              title="Bookmarks & History"
              aria-label="Bookmarks & History"
            >
              <Menu size={14} />
            </button>
            {bookmarksOpen && (
              <div className="browser-panel-bookmarks-menu">
                <div className="browser-panel-bookmarks-tabs">
                  <button
                    className={bookmarksTab === 'bookmarks' ? 'active' : ''}
                    onClick={() => setBookmarksTab('bookmarks')}
                  >
                    <Bookmark size={12} /> Bookmarks
                  </button>
                  <button
                    className={bookmarksTab === 'history' ? 'active' : ''}
                    onClick={() => setBookmarksTab('history')}
                  >
                    <History size={12} /> History
                  </button>
                </div>
                <div className="browser-panel-bookmarks-header">
                  <span>{bookmarksTab === 'bookmarks' ? 'Saved Bookmarks' : 'Browsing History'}</span>
                  <div style={{ display: 'flex', gap: 4 }}>
                    {bookmarksTab === 'bookmarks' && (
                      <button className="browser-panel-bookmarks-clear" onClick={() => { setBookmarks([]); localStorage.removeItem('yogatik-bookmarks'); }}>Clear All</button>
                    )}
                    {bookmarksTab === 'history' && (
                      <button className="browser-panel-bookmarks-clear" onClick={clearHistory}>Clear History</button>
                    )}
                    {savedSession && (
                      <button className="browser-panel-bookmarks-restore" onClick={restoreSession}>
                        <RotateCw size={12} /> Restore Session
                      </button>
                    )}
                    <button className="browser-panel-bookmarks-save" onClick={saveCurrentSession} title="Save current tabs as session">
                      <Bookmark size={12} /> Save Session
                    </button>
                  </div>
                </div>
                <div className="browser-panel-bookmarks-list">
                  {(bookmarksTab === 'bookmarks' ? bookmarks : history).length === 0 ? (
                    <div className="browser-panel-bookmarks-empty">
                      {bookmarksTab === 'bookmarks' ? 'No bookmarks yet. Click the star to save a page.' : 'No history yet.'}
                    </div>
                  ) : (
                    (bookmarksTab === 'bookmarks' ? bookmarks : history).map((item) => (
                      <div
                        key={item.id || item.url}
                        className="browser-panel-bookmark-row"
                        onClick={() => openBookmark(item.url)}
                      >
                        <div className="browser-panel-bookmark-info">
                          <span className="browser-panel-bookmark-title" title={item.title}>{item.title || item.url}</span>
                          <span className="browser-panel-bookmark-url">{item.url}</span>
                        </div>
                        <div className="browser-panel-bookmark-actions">
                          {bookmarksTab === 'bookmarks' && (
                            <button onClick={(e) => { e.stopPropagation(); removeBookmark(item.id) }} title="Remove" aria-label="Remove">
                              <X size={12} />
                            </button>
                          )}
                          <button onClick={(e) => { e.stopPropagation(); navigator.clipboard.writeText(item.url) }} title="Copy URL" aria-label="Copy URL">
                            <Copy size={12} />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
          <button className="artifact-btn" onClick={() => zoom('out')} title="Zoom out" aria-label="Zoom out">
            <ZoomOut size={14} />
          </button>
          <button className="browser-panel-zoom-pct" onClick={() => zoom('reset')} title="Reset zoom">
            {nav.zoomPercent ?? 100}%
          </button>
          <button className="artifact-btn" onClick={() => zoom('in')} title="Zoom in" aria-label="Zoom in">
            <ZoomIn size={14} />
          </button>
          <button className="artifact-btn" onClick={() => setFindOpen((v) => !v)} title="Find in page" aria-label="Find in page">
            <Search size={14} />
          </button>
          <div className="browser-panel-downloads-wrap" ref={downloadsWrapRef}>
            <button
              className={`artifact-btn${inProgressCount ? ' loading' : ''}`}
              onClick={() => setDownloadsOpen((v) => !v)}
              title="Downloads"
              aria-label="Downloads"
            >
              <Download size={14} />
              {downloads.length > 0 && <span className="browser-panel-badge">{inProgressCount || downloads.length}</span>}
            </button>
            {downloadsOpen && (
              <div className="browser-panel-downloads-menu">
                {downloads.length === 0 && <div className="browser-panel-downloads-empty">No downloads yet</div>}
                {downloads.map((d) => {
                  const pct = d.totalBytes > 0 ? Math.round((d.receivedBytes / d.totalBytes) * 100) : null
                  return (
                    <div key={d.id} className="browser-panel-download-row">
                      <div className="browser-panel-download-info">
                        <span className="browser-panel-download-name" title={d.filename}>{d.filename}</span>
                        <span className="browser-panel-download-meta">
                          {d.state === 'progressing' ? `${pct != null ? pct + '% · ' : ''}${formatBytes(d.receivedBytes)}` : d.state}
                        </span>
                      </div>
                      <div className="browser-panel-download-actions">
                        {d.state === 'progressing' && (
                          <button onClick={() => br()?.cancelDownload({ id: d.id })} title="Cancel">×</button>
                        )}
                        {d.state === 'completed' && (
                          <>
                            <button onClick={() => br()?.openDownload({ id: d.id })} title="Open"><ExternalLink size={12} /></button>
                            <button onClick={() => br()?.showDownload({ id: d.id })} title="Show in folder"><FolderOpen size={12} /></button>
                          </>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
          <button
            className={`artifact-btn${pickingElement ? ' active' : ''}`}
            onClick={handlePickElement}
            title="Pick a page element to attach as Composer Context Chip"
            aria-label="Pick Element"
            style={{
              background: pickingElement ? 'rgba(56, 189, 248, 0.25)' : undefined,
              color: pickingElement ? '#38bdf8' : undefined,
            }}
          >
            <Crosshair size={14} />
          </button>
          <select
            aria-label="Browser viewport preset"
            title="Responsive viewport preset"
            value={viewportPreset}
            onChange={(e) => handleViewportChange(e.target.value)}
            style={{ fontSize: 11, padding: '2px 4px', background: 'transparent', color: 'inherit', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 5 }}
          >
            <option value="fill">Fill</option>
            <option value="mobile">Mobile 390×844</option>
            <option value="tablet">Tablet 768×1024</option>
            <option value="desktop">Desktop 1280×800</option>
          </select>
          <button
            className={`artifact-btn${inspectorOpen ? ' active' : ''}`}
            onClick={() => setInspectorOpen((v) => !v)}
            title="Agent Eye / Live DOM Accessibility Inspector"
            aria-label="Agent Eye Inspector"
            style={{
              background: inspectorOpen ? 'rgba(99, 102, 241, 0.25)' : undefined,
              color: inspectorOpen ? '#a5b4fc' : undefined,
            }}
          >
            <Eye size={14} />
          </button>
          <button
            className={`artifact-btn${indexState === 'indexed' ? ' active' : ''}`}
            onClick={handleIndexCurrentPage}
            disabled={indexState === 'indexing' || !nav.url || nav.url.startsWith('about:')}
            title={indexState === 'indexed' ? 'Indexed into Yogatik Search Engine!' : 'Index page into Yogatik Search Engine'}
            aria-label="Index page into Yogatik Search Engine"
            style={{
              color: indexState === 'indexed' ? '#4ade80' : indexState === 'error' ? '#f87171' : undefined,
              background: indexState === 'indexed' ? 'rgba(34, 197, 94, 0.2)' : undefined,
            }}
          >
            {indexState === 'indexed' ? <Check size={14} /> : <Compass size={14} />}
          </button>
          {/* Take the Wheel / Human-in-the-loop (OpenBot pattern) */}
          {(nav.helpRequested || nav.humanControl) && (
            <button
              className="artifact-btn"
              onClick={async () => {
                if (nav.humanControl) {
                  await br()?.releaseWheel?.({ conversationId, tabId: nav.activeTabId })
                } else {
                  await br()?.takeWheel?.({ conversationId, tabId: nav.activeTabId })
                }
              }}
              title={nav.humanControl ? 'Human is driving. Click to hand back to AI agent.' : 'CAPTCHA / Challenge detected! Click to take the wheel.'}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                padding: '0 8px',
                height: '24px',
                fontSize: '11px',
                fontWeight: 600,
                borderRadius: '6px',
                background: nav.humanControl ? 'rgba(16, 185, 129, 0.2)' : 'rgba(239, 68, 68, 0.25)',
                color: nav.humanControl ? '#34d399' : '#f87171',
                border: `1px solid ${nav.humanControl ? 'rgba(16, 185, 129, 0.4)' : 'rgba(239, 68, 68, 0.5)'}`,
                cursor: 'pointer',
              }}
            >
              {nav.humanControl ? '🚗 Hand Back' : '⚠️ Take Wheel'}
            </button>
          )}
          <button className="artifact-btn" onClick={newTab} title="New tab (Ctrl+T)" aria-label="New tab">
            <Plus size={14} />
          </button>
        </div>
        <button className="artifact-btn" onClick={onPopOut} title="Open in a separate window" aria-label="Open in a separate window">
          <ExternalLink size={16} />
        </button>
        <button className="artifact-btn close" onClick={onClose} title="Close browser" aria-label="Close browser">
          <X size={16} />
        </button>
      </div>
      {showTabStrip && (
        <div className="browser-panel-tabs" ref={tabMenuRef}>
          {nav.tabs.map((t) => {
            const favicon = t.favicon || getFavicon(t.url)
            const isActive = t.tabId === nav.activeTabId
            return (
              <div
                key={t.tabId}
                ref={el => { if (isActive) el?.focus() }}
                className={`browser-panel-tab${isActive ? ' active' : ''}${t.pinned ? ' pinned' : ''}${t.muted ? ' muted' : ''}`}
                onClick={() => selectTab(t.tabId)}
                onContextMenu={(e) => openTabMenu(e, t.tabId)}
                onMouseDown={(e) => { if (e.button === 1) closeTab(e, t.tabId) }} // Middle-click to close
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectTab(t.tabId) }}}
                tabIndex={0}
                role="tab"
                aria-selected={isActive}
                aria-label={t.title || t.url || 'New tab'}
                title={t.url}
                style={{ borderTopColor: t.groupColor || 'transparent' }}
              >
                {favicon && <img src={favicon} alt="" className="browser-panel-tab-favicon" />}
                {t.pinned && <span className="browser-panel-tab-pin" title="Pinned"><Pin size={10} /></span>}
                <span className="browser-panel-tab-title">{t.title || t.url || 'New tab'}</span>
                {(t.audible || t.muted) ? (
                  <span className="browser-panel-tab-audio" title={t.muted ? 'Unmute tab' : 'Mute tab'}>
                    {t.muted ? <VolumeX size={10} /> : <Volume2 size={10} />}
                  </span>
                ) : null}
                {!t.pinned && (
                  <button
                    onClick={(e) => { e.stopPropagation(); closeTab(e, t.tabId) }}
                    title="Close tab"
                    aria-label="Close tab"
                    className="browser-panel-tab-close"
                  >
                    <X size={10} />
                  </button>
                )}
              </div>
            )
          })}
          <button
            className="browser-panel-tab-plus"
            onClick={newTab}
            title="New tab (Ctrl+T)"
            aria-label="New tab"
            style={{
              background: 'transparent',
              border: 'none',
              color: '#94a3b8',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '4px 8px',
              borderRadius: '6px',
            }}
          >
            <Plus size={14} />
          </button>
          {/* Tab context menu */}
          {tabMenu && (
            <div
              className="browser-panel-tab-menu"
              style={{ left: tabMenu.x, top: tabMenu.y }}
              role="menu"
            >
              <button role="menuitem" onClick={() => tabMenuAction('reload', tabMenu.tabId)}>Reload Tab</button>
              <button role="menuitem" onClick={() => tabMenuAction('duplicate', tabMenu.tabId)}>Duplicate Tab</button>
              <button role="menuitem" onClick={() => tabMenuAction(nav.tabs.find(t => t.tabId === tabMenu.tabId)?.pinned ? 'unpin' : 'pin', tabMenu.tabId)}>
                {nav.tabs.find(t => t.tabId === tabMenu.tabId)?.pinned ? 'Unpin Tab' : 'Pin Tab'}
              </button>
              <button role="menuitem" onClick={() => tabMenuAction(nav.tabs.find(t => t.tabId === tabMenu.tabId)?.groupId ? 'ungroup' : 'group', tabMenu.tabId)}>
                {nav.tabs.find(t => t.tabId === tabMenu.tabId)?.groupId ? 'Remove from Group' : 'Add to New Group'}
              </button>
              <button role="menuitem" onClick={() => tabMenuAction(nav.tabs.find(t => t.tabId === tabMenu.tabId)?.muted ? 'unmute' : 'mute', tabMenu.tabId)}>
                {nav.tabs.find(t => t.tabId === tabMenu.tabId)?.muted ? 'Unmute Tab' : 'Mute Tab'}
              </button>
              <hr className="browser-panel-menu-sep" />
              <button role="menuitem" onClick={() => tabMenuAction('reopen-closed', tabMenu.tabId)} disabled={!nav.closedTabs?.length}>
                Reopen Closed Tab
              </button>
              <button role="menuitem" onClick={() => tabMenuAction('close-others', tabMenu.tabId)}>Close Other Tabs</button>
              <button role="menuitem" onClick={() => tabMenuAction('close', tabMenu.tabId)}>Close Tab</button>
            </div>
          )}
        </div>
      )}
      {findOpen && (
        <div className="browser-panel-find">
          <input
            ref={findRef}
            value={findText}
            onChange={(e) => setFindText(e.target.value)}
            onKeyDown={findKeyDown}
            placeholder="Find in page"
            spellCheck={false}
            autoComplete="off"
          />
          <span className="browser-panel-find-count">
            {findText.trim() ? `${findResult.activeMatchOrdinal}/${findResult.matches}` : ''}
          </span>
          <button onClick={() => runFind({ findNext: true, forward: false })} title="Previous match" aria-label="Previous match">&#8593;</button>
          <button onClick={() => runFind({ findNext: true, forward: true })} title="Next match" aria-label="Next match">&#8595;</button>
          <button onClick={() => setFindOpen(false)} title="Close find" aria-label="Close find">×</button>
        </div>
      )}
      {inspectorOpen && (
        <div style={{
          position: 'relative',
          background: 'rgba(15, 23, 42, 0.96)',
          borderBottom: '1px solid rgba(255, 255, 255, 0.12)',
          maxHeight: '260px',
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          zIndex: 20,
          boxShadow: '0 8px 24px rgba(0,0,0,0.5)',
        }}>
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '6px 12px',
            borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
            background: 'rgba(255, 255, 255, 0.02)',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: '11px', fontWeight: 700, color: '#818cf8', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                <Eye size={12} /> Agent Eye Page Inspector
              </span>
              <div style={{ display: 'flex', gap: 4 }}>
                <button
                  onClick={() => setInspectorTab('tree')}
                  style={{
                    background: inspectorTab === 'tree' ? 'rgba(99, 102, 241, 0.2)' : 'none',
                    border: 'none',
                    color: inspectorTab === 'tree' ? '#a5b4fc' : '#94a3b8',
                    borderRadius: 4,
                    padding: '2px 6px',
                    fontSize: '10.5px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  DOM Tree ({domNodes.length})
                </button>
                <button
                  onClick={() => setInspectorTab('actions')}
                  style={{
                    background: inspectorTab === 'actions' ? 'rgba(99, 102, 241, 0.2)' : 'none',
                    border: 'none',
                    color: inspectorTab === 'actions' ? '#a5b4fc' : '#94a3b8',
                    borderRadius: 4,
                    padding: '2px 6px',
                    fontSize: '10.5px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  AI activity
                </button>
                {inspectorTab === 'tree' && (
                  <button
                    type="button"
                    onClick={inspectCurrentPage}
                    disabled={inspectionLoading || nav.loading}
                    aria-label="Refresh page inspection"
                    title="Refresh page inspection"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: 24,
                      height: 22,
                      border: '1px solid rgba(255,255,255,0.12)',
                      borderRadius: 5,
                      background: 'rgba(255,255,255,0.04)',
                      color: '#cbd5e1',
                      cursor: inspectionLoading || nav.loading ? 'wait' : 'pointer',
                      opacity: inspectionLoading || nav.loading ? 0.55 : 1,
                    }}
                  >
                    <RefreshCw size={12} className={inspectionLoading ? 'spin' : ''} />
                  </button>
                )}
              </div>
            </div>
            <button
              onClick={() => setInspectorOpen(false)}
              style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', padding: '2px' }}
              title="Close Inspector"
            >
              <X size={12} />
            </button>
          </div>

          <div style={{ padding: '8px 12px', fontSize: '11px', flex: 1, overflowY: 'auto' }}>
            {inspectorTab === 'tree' ? (
              domNodes.length ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {domNodes.map((n, i) => (
                    <div
                      key={`${i}:${n.role}`}
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 8,
                        padding: '6px 8px',
                        borderRadius: 4,
                        background: 'rgba(255,255,255,0.02)',
                        border: '1px solid rgba(255,255,255,0.04)',
                        cursor: 'pointer',
                      }}
                      onClick={() => {
                        window.dispatchEvent(new CustomEvent('yogatik:add-context-chip', {
                          detail: {
                            type: 'browser-element',
                            label: n.role || n.tag,
                            selector: n.selector,
                            url: n.url || nav.url,
                            snippet: `<${n.tag}> "${n.name || ''}" role="${n.role}" rect=${JSON.stringify(n.rect || {})}`,
                            imageDataUrl: null,
                          },
                        }))
                      }}
                    >
                      <span style={{ fontWeight: 600, color: '#818cf8', minWidth: 80 }}>{n.role || n.tag}</span>
                      <span style={{ color: '#cbd5e1', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {n.name || (n.rect ? `${Math.round(n.rect.x)},${Math.round(n.rect.y)} ${Math.round(n.rect.width)}×${Math.round(n.rect.height)}` : '')}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ color: '#64748b', fontSize: '11px', padding: '20px', textAlign: 'center' }}>
                  {inspectionLoading ? 'Inspecting page…' : inspectionError || 'Click "Refresh" to inspect the current page'}
                </div>
              )
            ) : (
              <div style={{ color: '#64748b', fontSize: '11px', padding: '20px', textAlign: 'center' }}>
                AI activity log coming soon
              </div>
            )}
          </div>
        </div>
      )}
      <div
        ref={holeRef}
        className="browser-panel-hole"
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          width: '100%',
          height: '100%',
          pointerEvents: 'none',
          zIndex: 1,
        }}
      />
    </div>
  )
}
