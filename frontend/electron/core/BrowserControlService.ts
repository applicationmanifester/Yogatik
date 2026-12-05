// Yogatik Browser Control Service
import { BrowserWindow, webContents } from 'electron'
import type { BrowserTab, DownloadRecord } from './BrowserTypes'

// Tab registry keyed by tabId string for reliable lookup.
const tabRegistry = new Map<string, BrowserTab>()
const windowTabs = new Map<number, string[]>()
const activeTabPerWindow = new Map<number, string>()
const downloadRegistry = new Map<string, DownloadRecord>()
let tabSeq = 0

function nextTabId(): string { return `tab_${++tabSeq}_${Date.now()}` }

// ── URL validation ──
export function validateUrl(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== 'string') throw new Error('URL must be non-empty')
  const trimmed = rawUrl.trim()
  try { new URL(trimmed) } catch { if (!/^(about|yogatik|file):/i.test(trimmed)) throw new Error('Invalid URL') }
  return trimmed
}

// ── Navigation ──
export function goBack(webContentsId: number): boolean {
  const wc = webContents.fromId(webContentsId)
  if (!wc || wc.isDestroyed() || !wc.canGoBack()) return false
  wc.goBack()
  return true
}
export function goForward(webContentsId: number): boolean {
  const wc = webContents.fromId(webContentsId)
  if (!wc || wc.isDestroyed() || !wc.canGoForward()) return false
  wc.goForward()
  return true
}
export function refresh(webContentsId: number): void { const wc = webContents.fromId(webContentsId); if (wc && !wc.isDestroyed()) wc.reload() }
export function stop(webContentsId: number): void { const wc = webContents.fromId(webContentsId); if (wc && !wc.isDestroyed()) wc.stop() }

// ── Tab management ──
export function newTab(winId: number, url?: string): BrowserTab {
  const win = BrowserWindow.fromId(winId)
  if (!win) throw new Error(`Window ${winId} not found`)
  const tab: BrowserTab = {
    id: nextTabId(),
    webContentsId: 0,
    windowId: winId,
    url: validateUrl(url || 'about:blank'),
    title: '',
    active: true,
    isPinned: false,
    createdAt: Date.now(),
    lastActiveAt: Date.now(),
    zoomFactor: 1,
    historyIndex: 0,
    historyLength: 1,
    suspended: false,
    history: [],
  }
  tabRegistry.set(tab.id, tab)
  const ids = windowTabs.get(winId) || []
  ids.push(tab.id)
  windowTabs.set(winId, ids)
  activeTabPerWindow.set(winId, tab.id)
  return tab
}

export function duplicateTab(tabId: string): BrowserTab | null {
  const tab = getTab(tabId)
  if (!tab) return null
  return newTab(tab.windowId, tab.url)
}

export function closeTab(tabId: string): boolean {
  const tab = getTab(tabId)
  if (!tab) return false

  const wc = webContents.fromId(tab.webContentsId)
  if (wc && !wc.isDestroyed()) {
    const windowTabsList = windowTabs.get(tab.windowId) || []
    if (windowTabsList.length <= 1) {
      const win = BrowserWindow.fromId(tab.windowId)
      if (win && !win.isDestroyed()) win.close()
    }
  }

  tabRegistry.delete(tab.id)
  const remaining = windowTabs.get(tab.windowId)?.filter(id => id !== tabId) || []
  windowTabs.set(tab.windowId, remaining)

  if (activeTabPerWindow.get(tab.windowId) === tabId && remaining.length > 0) {
    const nextTabId2 = remaining[remaining.length - 1]
    const nextTab = getTab(nextTabId2)
    if (nextTab) {
      activeTabPerWindow.set(tab.windowId, nextTabId2)
      nextTab.active = true
      const nextWc = webContents.fromId(nextTab.webContentsId)
      if (nextWc && !nextWc.isDestroyed()) nextWc.focus()
    }
  }

  return true
}

export function switchTab(windowId: number, tabId: string): boolean {
  const tabs = windowTabs.get(windowId) || []
  if (!tabs.includes(tabId)) return false
  const tab = getTab(tabId)
  if (!tab) return false

  for (const tid of tabs) {
    const t = getTab(tid)
    if (t) t.active = false
  }

  tab.active = true
  activeTabPerWindow.set(windowId, tabId)

  const wc = webContents.fromId(tab.webContentsId)
  if (wc && !wc.isDestroyed()) wc.focus()
  return true
}

export function listTabs(windowId?: number): BrowserTab[] {
  if (windowId !== undefined) {
    const ids = windowTabs.get(windowId) || []
    return ids.map(id => getTab(id)).filter(Boolean) as BrowserTab[]
  }
  return Array.from(tabRegistry.values())
}

export function getTab(tabId: string): BrowserTab | undefined {
  return tabRegistry.get(tabId)
}

export function getActiveTab(windowId: number): BrowserTab | undefined {
  const activeTabId = activeTabPerWindow.get(windowId)
  if (!activeTabId) return undefined
  return getTab(activeTabId)
}

export function attachTab(tabId: string, webContentsId: number, winId: number): void {
  const existing = tabRegistry.get(tabId)
  if (existing) {
    existing.webContentsId = webContentsId
    existing.windowId = winId
    tabRegistry.set(existing.id, existing)
    return
  }

  const tab: BrowserTab = {
    id: tabId,
    webContentsId,
    windowId: winId,
    url: 'about:blank',
    title: '',
    active: true,
    isPinned: false,
    createdAt: Date.now(),
    lastActiveAt: Date.now(),
    zoomFactor: 1,
    historyIndex: 0,
    historyLength: 1,
    suspended: false,
    history: [],
  }
  tabRegistry.set(tab.id, tab)
}

export function registerDownload(download: DownloadRecord): void { downloadRegistry.set(download.id, download) }
export function listDownloads(sessionKey?: string): DownloadRecord[] {
  const all = Array.from(downloadRegistry.values())
  if (!sessionKey) return all
  return all.filter(d => d.sessionKey === sessionKey)
}
export function cancelDownload(downloadId: string): boolean {
  const dl = downloadRegistry.get(downloadId)
  if (!dl) return false
  dl.state = 'cancelled'
  dl.endTime = Date.now()
  return true
}
export function getDownload(downloadId: string): DownloadRecord | undefined {
  return downloadRegistry.get(downloadId)
}
