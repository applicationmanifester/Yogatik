/**
 * Yogatik Native BitTorrent Client Tooling
 * Connects the renderer UI and autonomous AI agents to the Electron P2P BitTorrent engine.
 * Optimized for high-throughput, blazing-fast P2P downloads.
 */

export function isTorrentAvailable() {
  return typeof window !== 'undefined' && Boolean(window.__YOGATIK_TORRENT__)
}

export async function addTorrent({ uri, downloadPath, strategy = 'rarest' }) {
  if (!isTorrentAvailable()) {
    return {
      success: false,
      error: 'BitTorrent engine is only available in Yogatik Desktop app.'
    }
  }
  return window.__YOGATIK_TORRENT__.add({ uri, downloadPath, strategy })
}

export async function listTorrents() {
  if (!isTorrentAvailable()) {
    return { success: false, torrents: [], error: 'Desktop only' }
  }
  return window.__YOGATIK_TORRENT__.list()
}

export async function pauseTorrent(infoHash) {
  if (!isTorrentAvailable()) return { success: false, error: 'Desktop only' }
  return window.__YOGATIK_TORRENT__.pause({ infoHash })
}

export async function resumeTorrent(infoHash) {
  if (!isTorrentAvailable()) return { success: false, error: 'Desktop only' }
  return window.__YOGATIK_TORRENT__.resume({ infoHash })
}

export async function forceStartTorrent(infoHash) {
  if (!isTorrentAvailable()) return { success: false, error: 'Desktop only' }
  if (typeof window.__YOGATIK_TORRENT__.forceStart === 'function') {
    return window.__YOGATIK_TORRENT__.forceStart({ infoHash })
  }
  return window.__YOGATIK_TORRENT__.resume({ infoHash })
}

export async function getTorrentFiles(infoHash) {
  if (!isTorrentAvailable()) return { success: false, files: [] }
  if (typeof window.__YOGATIK_TORRENT__.getFiles === 'function') {
    return window.__YOGATIK_TORRENT__.getFiles({ infoHash })
  }
  return { success: false, files: [] }
}

export async function setExpandedTorrentHashes(infoHashes) {
  if (!isTorrentAvailable()) return { success: false }
  if (typeof window.__YOGATIK_TORRENT__.setExpandedHashes === 'function') {
    return window.__YOGATIK_TORRENT__.setExpandedHashes({ infoHashes })
  }
  return { success: false }
}

export async function setTorrentConcurrency(maxActiveDownloads) {
  if (!isTorrentAvailable()) return { success: false, error: 'Desktop only' }
  if (typeof window.__YOGATIK_TORRENT__.setConcurrency === 'function') {
    return window.__YOGATIK_TORRENT__.setConcurrency({ maxActiveDownloads })
  }
  return { success: false, error: 'Concurrency control not supported by current desktop build' }
}

export async function getTorrentConfig() {
  if (!isTorrentAvailable()) return { success: false, maxActiveDownloads: 2 }
  if (typeof window.__YOGATIK_TORRENT__.getConfig === 'function') {
    return window.__YOGATIK_TORRENT__.getConfig()
  }
  return { success: true, maxActiveDownloads: 2 }
}

export async function boostTorrent(infoHash) {
  if (!isTorrentAvailable()) return { success: false, error: 'Desktop only' }
  if (typeof window.__YOGATIK_TORRENT__.boost === 'function') {
    return window.__YOGATIK_TORRENT__.boost({ infoHash })
  }
  return { success: false, error: 'Boost is not supported by current desktop build' }
}

export async function setTorrentStrategy(infoHash, strategy) {
  if (!isTorrentAvailable()) return { success: false, error: 'Desktop only' }
  if (typeof window.__YOGATIK_TORRENT__.setStrategy === 'function') {
    return window.__YOGATIK_TORRENT__.setStrategy({ infoHash, strategy })
  }
  return { success: false, error: 'Strategy switching is not supported by current desktop build' }
}

export async function removeTorrent(infoHash, deleteFiles = false) {
  if (!isTorrentAvailable()) return { success: false, error: 'Desktop only' }
  return window.__YOGATIK_TORRENT__.remove({ infoHash, deleteFiles })
}

export async function openTorrentFolder(infoHash) {
  if (!isTorrentAvailable()) return { success: false, error: 'Desktop only' }
  return window.__YOGATIK_TORRENT__.openFolder({ infoHash })
}

export async function getDefaultDownloadPath() {
  if (!isTorrentAvailable()) return ''
  try {
    const res = await window.__YOGATIK_TORRENT__.getDefaultPath()
    return typeof res === 'string' ? res : ''
  } catch {
    return ''
  }
}

export function subscribeTorrentUpdates(callback) {
  if (!isTorrentAvailable() || typeof callback !== 'function') return () => {}
  return window.__YOGATIK_TORRENT__.onUpdate(callback)
}

export function formatBytes(bytes, decimals = 1) {
  if (!bytes || bytes <= 0) return '0 B'
  const k = 1024
  const dm = decimals < 0 ? 0 : decimals
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i]
}

export function formatSpeed(bytesPerSec) {
  if (!bytesPerSec || bytesPerSec <= 0) return '0 KB/s'
  return `${formatBytes(bytesPerSec)}/s`
}

export function formatEta(seconds) {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return '∞'
  if (seconds < 60) return `${Math.round(seconds)}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`
  const hours = Math.floor(seconds / 3600)
  const mins = Math.floor((seconds % 3600) / 60)
  return `${hours}h ${mins}m`
}
