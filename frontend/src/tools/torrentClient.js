/**
 * Yogatik Native BitTorrent Client Tooling
 * Connects the renderer UI and autonomous AI agents to the Electron P2P BitTorrent engine.
 * Optimized for high-throughput, blazing-fast P2P downloads.
 */

export function isTorrentAvailable() {
  return typeof window !== 'undefined' && Boolean(window.__YOGATIK_TORRENT__)
}

export async function addTorrent({ uri, downloadPath, strategy = 'rarest', webSeeds = [], trackers = [] }) {
  if (!isTorrentAvailable()) {
    return {
      success: false,
      error: 'BitTorrent engine is only available in Yogatik Desktop app.'
    }
  }
  const payload = { uri, downloadPath, strategy }
  if (webSeeds && webSeeds.length) payload.webSeeds = webSeeds
  if (trackers && trackers.length) payload.trackers = trackers
  return window.__YOGATIK_TORRENT__.add(payload)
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

/* ------------------------------------------------------------------ */
/* New: client-side magnet URI parsing & validation                   */
/* ------------------------------------------------------------------ */

/**
 * Parse and validate a magnet URI client-side so the UI can show the
 * info hash / name before sending it to the P2P engine.
 * Returns { valid, infoHash, name, trackers, uri }.
 */
export function parseMagnet(uri) {
  if (!uri || typeof uri !== 'string') {
    return { valid: false, infoHash: null, name: null, trackers: [], uri: null }
  }
  if (!uri.startsWith('magnet:')) {
    return { valid: false, infoHash: null, name: null, trackers: [], uri }
  }
  const xtMatch = uri.match(/xt=urn:btih:([A-Za-z0-9]+)(?:&|$)/)
  if (!xtMatch) {
    return { valid: false, infoHash: null, name: null, trackers: [], uri }
  }
  const infoHash = xtMatch[1].toLowerCase()
  const valid = /^[0-9a-f]{40}$/.test(infoHash)
  let name = null
  const nameMatch = uri.match(/dn=([^&]*)/)
  if (nameMatch) name = decodeURIComponent(nameMatch[1])
  const trackers = []
  const trMatches = uri.match(/tr=([^&]*)/g) || []
  for (const m of trMatches) trackers.push(decodeURIComponent(m.slice(3)))
  return { valid, infoHash, name, trackers, uri }
}

export function isMagnet(uri) {
  return typeof uri === 'string' && uri.startsWith('magnet:')
}

/* ------------------------------------------------------------------ */
/* New: IPC-backed engine controls                                    */
/* ------------------------------------------------------------------ */

async function _torrentCmd(cmd, payload) {
  if (!isTorrentAvailable()) {
    return { success: false, error: 'Desktop only', ...payload }
  }
  const fn = window.__YOGATIK_TORRENT__[cmd]
  if (typeof fn !== 'function') {
    return { success: false, error: `${cmd} is not supported by current desktop build` }
  }
  try {
    return await fn(payload)
  } catch (err) {
    return { success: false, error: err && err.message ? err.message : String(err), ...payload }
  }
}

/**
 * Global bandwidth throttle (WebTorrent throttles at the client level).
 * kind: 'download' | 'upload'. rate in bytes/sec (-1 disables throttling).
 */
export async function throttleDownload(bytesPerSec) {
  return _torrentCmd('throttle', { kind: 'download', rate: Number(bytesPerSec) })
}

export async function throttleUpload(bytesPerSec) {
  return _torrentCmd('throttle', { kind: 'upload', rate: Number(bytesPerSec) })
}

/**
 * Select/deselect an individual file inside a torrent (skip files you don't need).
 */
export async function setFileSelection(infoHash, fileIndex, selected) {
  return _torrentCmd('fileSelect', { infoHash, fileIndex, selected })
}

/**
 * Set piece-priority for an individual file inside a torrent.
 */
export async function setFilePriority(infoHash, fileIndex, priority) {
  return _torrentCmd('filePriority', { infoHash, fileIndex, priority })
}

/**
 * Record a desired new storage path. Applied on restart / re-add (WebTorrent
 * fixes the download path at torrent creation time).
 */
export async function moveStorage(infoHash, newPath) {
  return _torrentCmd('moveStorage', { infoHash, newPath })
}

/**
 * Add a tracker announce URL to a running torrent (best-effort; falls back to
 * storing it so it is applied on the next start).
 */
export async function addTracker(infoHash, url) {
  return _torrentCmd('addTracker', { infoHash, url })
}

/**
 * Enable/disable DHT (requires engine restart to take full effect).
 */
export async function setDHT(enabled) {
  return _torrentCmd('setDHT', { enabled })
}

/**
 * Peer list for a torrent (count-based where the engine does not expose peer objects).
 */
export async function getPeers(infoHash) {
  return _torrentCmd('getPeers', { infoHash })
}

/**
 * Health summary for a torrent: healthy | warning | stalled | completed.
 */
export async function getHealth(infoHash) {
  return _torrentCmd('getHealth', { infoHash })
}

/**
 * Detailed live status for a single torrent.
 */
export async function getTorrentStatus(infoHash) {
  return _torrentCmd('getStatus', { infoHash })
}
