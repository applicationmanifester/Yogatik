// Dedicated UtilityProcess BitTorrent Engine for Yogatik Desktop
// Isolates WebTorrent P2P networking, DHT, uTP, SHA-1 piece hashing, and disk I/O
// from the Electron main process event loop so UI and IPC stay responsive.

const path = require('path')
const fs = require('fs')

let client = null
let WebTorrentClass = null
let statusTimer = null
let broadcastTick = 0

// Concurrency & Queue configuration
let maxActiveDownloads = 2 // 0 = unlimited; default 2 prevents bandwidth/upload-slot dilution
const expandedHashes = new Set()

// Map of infoHash -> { torrent, paused, autoStoppedOnDone, userManuallyResumed, customPath, strategy, addedAt, error }
const activeTorrents = new Map()
// Map of queueKey -> { id, infoHash, uri, torrentSource, isBuffer, customPath, strategy, name, addedAt, queued: true }
const queuedTorrents = new Map()

const HIGH_SPEED_PUBLIC_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://tracker.bittor.pw:1337/announce',
  'udp://tracker.dler.org:6969/announce',
  'udp://explodie.org:6969/announce',
  'udp://tracker.openbittorrent.com:6969/announce',
  'udp://open.demonii.com:1337/announce',
  'udp://tracker.moeking.me:6969/announce',
  'udp://p4p.arenabg.com:1337/announce',
  'udp://movies.zsw.ca:6969/announce',
  'udp://tracker.altrosky.nl:6969/announce',
  'udp://tracker.theoks.net:6969/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.filemail.com:6969/announce',
  'udp://tracker.skyts.net:6969/announce',
  'udp://tracker-udp.gbitt.info:80/announce',
  'http://tracker.opentrackr.org:1337/announce',
  'http://tracker.openbittorrent.com:80/announce',
  'https://tracker.tamersunion.org:443/announce',
  'http://torrent.ubuntu.com:6969/announce',
  'wss://tracker.openwebtorrent.com',
  'wss://tracker.webtorrent.dev',
  'wss://tracker.files.fm:7073/announce'
]

function postEvent(event, payload) {
  if (process.parentPort) {
    process.parentPort.postMessage({ event, payload })
  }
}

function extractMagnetInfo(uri) {
  if (typeof uri !== 'string') return { infoHash: null, name: null }
  const btihMatch = uri.match(/urn:btih:([a-fA-F0-9]{40}|[a-zA-Z2-7]{32})/i)
  const infoHash = btihMatch ? btihMatch[1].toLowerCase() : null
  let name = null
  try {
    const dnMatch = uri.match(/[?&]dn=([^&]+)/i)
    if (dnMatch && dnMatch[1]) {
      name = decodeURIComponent(dnMatch[1].replace(/\+/g, ' '))
    }
  } catch { /* ignore */ }
  return { infoHash, name }
}

async function getWebTorrentClient() {
  if (client) return client
  if (!WebTorrentClass) {
    const mod = await import('webtorrent')
    WebTorrentClass = mod.default || mod
  }
  client = new WebTorrentClass({
    dht: true,
    tracker: true,
    lsd: true,
    // Enable uTP + TCP fallback so NAT-restricted peers remain reachable.
    utp: true,
    utPex: true,
    natUpnp: true,
    natPmp: true,
    maxConns: 500,
    downloadLimit: -1,
    uploadLimit: -1,
    seedOutgoingConnections: true
  })

  client.on('error', (err) => {
    console.error('[Yogatik BitTorrent Worker] Client error:', err?.message || err)
  })

  return client
}

function getActiveDownloadCount() {
  let count = 0
  for (const [, record] of activeTorrents.entries()) {
    if (!record.torrent || record.paused) continue
    const isDone = Boolean(record.torrent.done || (record.torrent.progress != null && record.torrent.progress >= 1))
    if (!isDone) count++
  }
  return count
}

function stopTorrentSeeding(record) {
  if (!record || !record.torrent) return
  record.paused = true
  record.autoStoppedOnDone = true
  try {
    record.torrent.pause()
  } catch (err) {
    console.error('[Yogatik BitTorrent Worker] Error pausing torrent:', err?.message || err)
  }
  if (Array.isArray(record.torrent.wires)) {
    for (const wire of [...record.torrent.wires]) {
      try { wire.destroy() } catch {}
    }
  }
}

function setupTorrentOptimizations(torrent, record) {
  if (!torrent || torrent._yogatikOptimized) return
  torrent._yogatikOptimized = true

  torrent.on('wire', (wire) => {
    try {
      const sock = wire._conn || wire.conn
      if (sock) {
        if (typeof sock.setNoDelay === 'function') sock.setNoDelay(true)
        if (typeof sock.setKeepAlive === 'function') sock.setKeepAlive(true, 10000)
      }
    } catch {}

    const now = Date.now()
    wire._connectedAt = now
    wire._lastActiveTime = now
    wire.on('download', () => {
      const t = Date.now()
      if (t - wire._lastActiveTime > 2000) {
        wire._lastActiveTime = t
      }
    })
  })

  torrent.on('metadata', () => {
    broadcastTorrentList(true)
  })

  torrent.on('error', (err) => {
    console.error('[Yogatik BitTorrent Worker] Torrent error:', err?.message || err)
    record.error = err?.message || String(err)
    broadcastTorrentList()
  })

  torrent.on('done', () => {
    stopTorrentSeeding(record)
    promoteNextQueued()
    broadcastTorrentList(true)
  })

  if (torrent.done || (torrent.progress != null && torrent.progress >= 1)) {
    stopTorrentSeeding(record)
  }
}

function boostSwarm(record, { forceAnnounce = true } = {}) {
  if (!record || !record.torrent || record.paused) {
    return { success: false, error: 'Torrent is paused or inactive' }
  }
  const t = record.torrent
  const now = Date.now()
  let trackerCount = 0
  let dhtTriggered = false
  let recycledPeers = 0

  // Avoid spamming public trackers faster than 5m on background maintenance
  // (manual Boost still forces an immediate announce).
  if (forceAnnounce || now - (record._lastTrackerBoostAt || 0) >= 300000) {
    record._lastTrackerBoostAt = now
    try {
      if (t.discovery && t.discovery.tracker) {
        if (typeof t.discovery.tracker.update === 'function') {
          t.discovery.tracker.update()
          trackerCount = Array.isArray(t.discovery._announce) ? t.discovery._announce.length : 1
        } else if (typeof t.discovery.tracker._announce === 'function') {
          t.discovery.tracker._announce()
        }
      }
    } catch {}
  }

  if (forceAnnounce || now - (record._lastDhtBoostAt || 0) >= 60000) {
    record._lastDhtBoostAt = now
    try {
      if (t.discovery) {
        if (typeof t.discovery._dhtAnnounce === 'function') {
          t.discovery._dhtAnnounce()
          dhtTriggered = true
        }
        if (t.discovery.dht && typeof t.discovery.dht.lookup === 'function') {
          t.discovery.dht.lookup(t.infoHash)
          dhtTriggered = true
        }
      }
    } catch {}
  }

  try {
    // Only recycle choked, zero-speed wires when replacement peers are queued
    // so we never shrink a partial swarm down to 0 peers.
    const hasQueuedPeers = Boolean(t._queue && t._queue.length > 0)
    if (Array.isArray(t.wires) && hasQueuedPeers) {
      for (const wire of [...t.wires]) {
        const wireSpeed = typeof wire.downloadSpeed === 'function' ? wire.downloadSpeed() : 0
        const idleDuration = now - (wire._lastActiveTime || wire._connectedAt || now)
        const isChokedStall = wire.peerChoking && wireSpeed === 0 && idleDuration > 20000
        if (isChokedStall) {
          try {
            wire.destroy()
            recycledPeers++
          } catch {}
        }
      }
    }
    if (typeof t._drain === 'function') {
      t._drain()
    }
  } catch {}

  return {
    success: true,
    numPeers: t.numPeers || 0,
    trackerCount,
    dhtTriggered,
    recycledPeers
  }
}

function computeHealth(t) {
  if (!t) return null
  const isDone = Boolean(t.done || (t.progress != null && t.progress >= 1))
  if (isDone) return 'completed'
  const seeds = t.numSeeds || 0
  const peers = t.numPeers || 0
  if (seeds === 0 && peers === 0) return 'stalled'
  if (seeds === 0 && peers > 0) return 'warning'
  return 'healthy'
}

function formatTorrentData(t, isPaused = false, error = null, includeFiles = false) {
  if (!t) return null
  const isDone = Boolean(t.done || (t.progress != null && t.progress >= 1))
  const fileList = t.files || []
  const data = {
    name: t.name || 'Retrieving metadata...',
    infoHash: t.infoHash,
    magnetURI: t.magnetURI,
    progress: Math.min(1, Math.max(0, t.progress || 0)),
    downloaded: t.downloaded || 0,
    uploaded: t.uploaded || 0,
    downloadSpeed: isPaused ? 0 : (t.downloadSpeed || 0),
    uploadSpeed: isPaused ? 0 : (t.uploadSpeed || 0),
    numPeers: isPaused ? 0 : (t.numPeers || 0),
    length: t.length || 0,
    timeRemaining: isDone ? 0 : (isPaused ? Infinity : (t.timeRemaining || 0)),
    done: isDone,
    paused: Boolean(isPaused),
    queued: false,
    path: t.path || '',
    error: error || null,
    strategy: t.strategy || 'rarest',
    wiresCount: Array.isArray(t.wires) ? t.wires.length : 0,
    maxConns: t.client?.maxConns || 500,
    health: computeHealth(t),
    fileCount: fileList.length
  }
  if (includeFiles || expandedHashes.has(t.infoHash)) {
    data.files = fileList.map(f => ({
      name: f.name,
      path: f.path,
      length: f.length,
      downloaded: f.downloaded,
      progress: f.progress
    }))
  }
  return data
}

function formatQueuedData(q) {
  return {
    name: q.name || 'Queued Torrent',
    infoHash: q.id,
    magnetURI: typeof q.uri === 'string' && q.uri.startsWith('magnet:') ? q.uri : '',
    progress: 0,
    downloaded: 0,
    uploaded: 0,
    downloadSpeed: 0,
    uploadSpeed: 0,
    numPeers: 0,
    length: 0,
    timeRemaining: Infinity,
    done: false,
    paused: true,
    queued: true,
    path: q.customPath || '',
    error: null,
    strategy: q.strategy || 'rarest',
    wiresCount: 0,
    maxConns: 500,
    fileCount: 0
  }
}

function registerTorrentRecord(torrent, targetDir) {
  if (!torrent || !torrent.infoHash) return null
  let record = activeTorrents.get(torrent.infoHash)
  if (!record) {
    record = {
      torrent,
      paused: false,
      autoStoppedOnDone: false,
      userManuallyResumed: false,
      customPath: targetDir,
      addedAt: Date.now(),
      error: null
    }
    activeTorrents.set(torrent.infoHash, record)
    setupTorrentOptimizations(torrent, record)
  }
  startBroadcasting()
  return record
}

function buildTorrentList(forceIncludeFiles = false) {
  const list = []
  for (const [, record] of activeTorrents.entries()) {
    if (record.torrent) {
      const isDone = Boolean(record.torrent.done || (record.torrent.progress != null && record.torrent.progress >= 1))
      if (isDone && !record.autoStoppedOnDone && !record.userManuallyResumed && !record.paused) {
        stopTorrentSeeding(record)
        promoteNextQueued()
      }
      list.push(formatTorrentData(record.torrent, record.paused, record.error, forceIncludeFiles))
    }
  }
  for (const [, q] of queuedTorrents.entries()) {
    list.push(formatQueuedData(q))
  }
  return list
}

function broadcastTorrentList(forceIncludeFiles = false) {
  postEvent('update', buildTorrentList(forceIncludeFiles))
}

function startBroadcasting() {
  if (statusTimer) return
  statusTimer = setInterval(() => {
    if (!activeTorrents.size && !queuedTorrents.size) {
      clearInterval(statusTimer)
      statusTimer = null
      return
    }

    broadcastTick++

    // Swarm auto-maintenance every 30 seconds for starved or slow downloads
    if (broadcastTick % 30 === 0) {
      for (const [, record] of activeTorrents.entries()) {
        if (record.torrent && !record.paused && !record.torrent.done) {
          const peers = record.torrent.numPeers || 0
          const speed = record.torrent.downloadSpeed || 0
          if (peers < 10 || speed < 64 * 1024) {
            boostSwarm(record, { forceAnnounce: false })
          }
        }
      }
    }

    broadcastTorrentList(false)
  }, 1000)
}

async function startTorrentEngine({ torrentSource, targetDir, strategy = 'rarest', webSeeds = [], trackers = [] }) {
  const torrentClient = await getWebTorrentClient()
  return new Promise((resolve) => {
    let settled = false

    const uploadSlots = maxActiveDownloads === 1 ? 16 : 10
    const addOpts = {
      path: targetDir,
      announce: [...HIGH_SPEED_PUBLIC_TRACKERS, ...trackers],
      urlList: webSeeds,
      strategy: strategy === 'sequential' ? 'sequential' : 'rarest',
      storeCacheSlots: 1024,
      maxWebConns: 32,
      uploads: uploadSlots,
      alwaysChokeSeeders: true
    }

    const pending = torrentClient.add(torrentSource, addOpts, (torrent) => {
      const record = registerTorrentRecord(torrent, targetDir)
      broadcastTorrentList(true)
      if (!settled) {
        settled = true
        resolve({
          success: true,
          infoHash: torrent.infoHash,
          torrent: formatTorrentData(torrent, record?.paused, record?.error, true)
        })
      }
    })

    const onInfoHashReady = () => {
      if (pending?.infoHash) {
        const record = registerTorrentRecord(pending, targetDir)
        broadcastTorrentList(false)
        if (!settled) {
          settled = true
          resolve({
            success: true,
            infoHash: pending.infoHash,
            torrent: formatTorrentData(pending, record?.paused, record?.error, true)
          })
        }
      }
    }

    if (pending) {
      if (pending.infoHash) {
        onInfoHashReady()
      } else if (typeof pending.once === 'function') {
        pending.once('infoHash', onInfoHashReady)
      }
      if (typeof pending.once === 'function') {
        pending.once('error', (err) => {
          if (!settled) {
            settled = true
            resolve({ success: false, error: err?.message || 'Failed to load torrent' })
          }
        })
      }
    }

    const onClientError = (err) => {
      if (!settled) {
        settled = true
        resolve({ success: false, error: err.message || 'BitTorrent client error' })
      }
    }
    torrentClient.once('error', onClientError)

    setTimeout(() => {
      torrentClient.removeListener('error', onClientError)
      if (!settled) {
        settled = true
        const lowerTrimmed = typeof torrentSource === 'string' ? torrentSource.toLowerCase() : ''
        const found = pending?.infoHash ? pending : torrentClient.torrents.find(t =>
          (t.infoHash && lowerTrimmed.includes(t.infoHash.toLowerCase())) || (t.magnetURI && t.magnetURI === torrentSource)
        )
        if (found) {
          const record = registerTorrentRecord(found, targetDir)
          broadcastTorrentList(false)
          resolve({
            success: true,
            infoHash: found.infoHash,
            torrent: formatTorrentData(found, record?.paused, record?.error, true),
            note: 'Torrent added; connecting to high-speed swarm in background.'
          })
        } else {
          resolve({
            success: true,
            note: 'Torrent queued in background; connecting to swarm trackers.'
          })
        }
      }
    }, 3500)
  })
}

function promoteNextQueued() {
  if (!queuedTorrents.size) return
  if (maxActiveDownloads > 0 && getActiveDownloadCount() >= maxActiveDownloads) return

  const firstKey = queuedTorrents.keys().next().value
  if (!firstKey) return
  const q = queuedTorrents.get(firstKey)
  queuedTorrents.delete(firstKey)

  const torrentSource = q.isBuffer ? Buffer.from(q.base64, 'base64') : q.uri
  startTorrentEngine({
    torrentSource,
    targetDir: q.customPath,
    strategy: q.strategy
  }).catch(() => {})
}

async function handleCommand(type, payload = {}) {
  switch (type) {
    case 'add': {
      const { uri, downloadPath, strategy = 'rarest', webSeeds = [], trackers = [] } = payload
      if (!uri || typeof uri !== 'string') {
        return { success: false, error: 'A valid Magnet URI or .torrent file path is required.' }
      }

      const trimmed = uri.trim()
      let torrentSource = trimmed
      let isBuffer = false
      let base64Data = null
      if (trimmed.startsWith('data:') && trimmed.includes(';base64,')) {
        const b64 = trimmed.split(';base64,')[1]
        if (b64) {
          torrentSource = Buffer.from(b64, 'base64')
          isBuffer = true
          base64Data = b64
        }
      }

      const targetDir = downloadPath && typeof downloadPath === 'string' && downloadPath.trim()
        ? path.resolve(downloadPath.trim())
        : payload.defaultDownloadsDir
      try {
        if (!fs.existsSync(targetDir)) {
          fs.mkdirSync(targetDir, { recursive: true })
        }
      } catch (err) {
        return { success: false, error: `Failed to access target folder: ${err.message}` }
      }

      const { infoHash: rawHash, name: magnetName } = extractMagnetInfo(trimmed)
      if (rawHash) {
        const existing = activeTorrents.get(rawHash) || [...activeTorrents.values()].find(r =>
          r?.torrent?.magnetURI && r.torrent.magnetURI.toLowerCase().includes(`urn:btih:${rawHash}`)
        )
        if (existing?.torrent) {
          return {
            success: true,
            duplicate: true,
            infoHash: existing.torrent.infoHash,
            torrent: formatTorrentData(existing.torrent, existing.paused, existing.error, true)
          }
        }
        const existingQueued = queuedTorrents.get(rawHash)
        if (existingQueued) {
          return {
            success: true,
            duplicate: true,
            queued: true,
            infoHash: existingQueued.id,
            torrent: formatQueuedData(existingQueued)
          }
        }
      }

      // Queue if active download limit reached
      if (maxActiveDownloads > 0 && getActiveDownloadCount() >= maxActiveDownloads) {
        const qId = rawHash || `queued-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
        const qRecord = {
          id: qId,
          uri: trimmed,
          isBuffer,
          base64: base64Data,
          customPath: targetDir,
          strategy: strategy === 'sequential' ? 'sequential' : 'rarest',
          name: magnetName || (isBuffer ? 'Queued .torrent file' : 'Queued Torrent'),
          addedAt: Date.now(),
          queued: true
        }
        queuedTorrents.set(qId, qRecord)
        startBroadcasting()
        broadcastTorrentList(false)
        return {
          success: true,
          queued: true,
          infoHash: qId,
          torrent: formatQueuedData(qRecord)
        }
      }

      return startTorrentEngine({ torrentSource, targetDir, strategy, webSeeds, trackers })
    }

    case 'list': {
      return { success: true, torrents: buildTorrentList(true) }
    }

    case 'getFiles': {
      const { infoHash } = payload
      const record = activeTorrents.get(infoHash)
      if (!record || !record.torrent) return { success: false, files: [] }
      return {
        success: true,
        files: (record.torrent.files || []).map(f => ({
          name: f.name,
          path: f.path,
          length: f.length,
          downloaded: f.downloaded,
          progress: f.progress
        }))
      }
    }

    case 'setExpandedHashes': {
      expandedHashes.clear()
      if (Array.isArray(payload.infoHashes)) {
        for (const h of payload.infoHashes) {
          if (typeof h === 'string') expandedHashes.add(h)
        }
      }
      return { success: true }
    }

    case 'pause': {
      const { infoHash } = payload
      if (!infoHash) return { success: false, error: 'infoHash is required' }
      const record = activeTorrents.get(infoHash)
      if (!record || !record.torrent) return { success: false, error: 'Torrent not found' }
      stopTorrentSeeding(record)
      promoteNextQueued()
      broadcastTorrentList(false)
      return { success: true }
    }

    case 'resume':
    case 'forceStart': {
      const { infoHash } = payload
      if (!infoHash) return { success: false, error: 'infoHash is required' }

      if (queuedTorrents.has(infoHash)) {
        const q = queuedTorrents.get(infoHash)
        queuedTorrents.delete(infoHash)
        const torrentSource = q.isBuffer ? Buffer.from(q.base64, 'base64') : q.uri
        return startTorrentEngine({
          torrentSource,
          targetDir: q.customPath,
          strategy: q.strategy
        })
      }

      const record = activeTorrents.get(infoHash)
      if (!record || !record.torrent) return { success: false, error: 'Torrent not found' }
      record.userManuallyResumed = true
      record.paused = false
      record.torrent.resume()
      broadcastTorrentList(false)
      return { success: true }
    }

    case 'boost': {
      const { infoHash } = payload
      if (!infoHash) return { success: false, error: 'infoHash is required' }
      const record = activeTorrents.get(infoHash)
      if (!record || !record.torrent) return { success: false, error: 'Torrent not found' }
      return boostSwarm(record)
    }

    case 'setStrategy': {
      const { infoHash, strategy } = payload
      if (!infoHash) return { success: false, error: 'infoHash is required' }
      const validStrategy = strategy === 'sequential' ? 'sequential' : 'rarest'
      if (queuedTorrents.has(infoHash)) {
        queuedTorrents.get(infoHash).strategy = validStrategy
        broadcastTorrentList(false)
        return { success: true, strategy: validStrategy }
      }
      const record = activeTorrents.get(infoHash)
      if (!record || !record.torrent) return { success: false, error: 'Torrent not found' }
      record.torrent.strategy = validStrategy
      broadcastTorrentList(false)
      return { success: true, strategy: validStrategy }
    }

    case 'remove': {
      const { infoHash, deleteFiles = false } = payload
      if (!infoHash) return { success: false, error: 'infoHash is required' }

      if (queuedTorrents.has(infoHash)) {
        queuedTorrents.delete(infoHash)
        broadcastTorrentList(false)
        return { success: true }
      }

      const record = activeTorrents.get(infoHash)
      if (!record || !record.torrent) return { success: false, error: 'Torrent not found' }

      const torrentPath = record.torrent.path
      const torrentName = record.torrent.name

      record.torrent.destroy({ destroyStore: Boolean(deleteFiles) }, () => {
        activeTorrents.delete(infoHash)
        promoteNextQueued()
        broadcastTorrentList(false)
      })

      if (deleteFiles && torrentPath && torrentName) {
        const fullPath = path.join(torrentPath, torrentName)
        fs.promises.rm(fullPath, { recursive: true, force: true }).catch(() => {})
      }

      activeTorrents.delete(infoHash)
      promoteNextQueued()
      broadcastTorrentList(false)
      return { success: true }
    }

    case 'openFolderInfo': {
      const { infoHash } = payload
      const q = queuedTorrents.get(infoHash)
      if (q) return { targetPath: q.customPath || payload.defaultDownloadsDir }
      const record = activeTorrents.get(infoHash)
      return { targetPath: record?.torrent?.path || record?.customPath || payload.defaultDownloadsDir }
    }

    case 'setConcurrency': {
      const val = Number(payload.maxActiveDownloads)
      maxActiveDownloads = Number.isFinite(val) && val >= 0 ? Math.floor(val) : 2
      // Promote queued torrents up to new limit
      while (queuedTorrents.size > 0 && (maxActiveDownloads === 0 || getActiveDownloadCount() < maxActiveDownloads)) {
        promoteNextQueued()
      }
      const cfg = { maxActiveDownloads }
      postEvent('config', cfg)
      broadcastTorrentList(false)
      return { success: true, ...cfg }
    }

    case 'getConfig': {
      return { success: true, maxActiveDownloads }
    }

    case 'shutdown': {
      if (statusTimer) {
        clearInterval(statusTimer)
        statusTimer = null
      }
      if (client) {
        try { client.destroy() } catch {}
        client = null
      }
      activeTorrents.clear()
      queuedTorrents.clear()
      return { success: true }
    }

    case 'throttle': {
      const { kind, rate } = payload
      if (!client) return { success: false, error: 'Engine not ready' }
      try {
        if (kind === 'download') client.throttleDownload(Number(rate))
        else if (kind === 'upload') client.throttleUpload(Number(rate))
        else return { success: false, error: "kind must be 'download' or 'upload'" }
        return { success: true, kind, rate }
      } catch (err) {
        return { success: false, error: err?.message || String(err) }
      }
    }

    case 'fileSelect': {
      const { infoHash, fileIndex, selected } = payload
      const record = activeTorrents.get(infoHash)
      if (!record || !record.torrent) return { success: false, error: 'Torrent not found' }
      const file = (record.torrent.files || [])[Number(fileIndex)]
      if (!file) return { success: false, error: 'File not found' }
      try {
        if (selected) file.select()
        else file.deselect()
        broadcastTorrentList(false)
        return { success: true }
      } catch (err) {
        return { success: false, error: err?.message || String(err) }
      }
    }

    case 'filePriority': {
      const { infoHash, fileIndex, priority } = payload
      const record = activeTorrents.get(infoHash)
      if (!record || !record.torrent) return { success: false, error: 'Torrent not found' }
      const file = (record.torrent.files || [])[Number(fileIndex)]
      if (!file) return { success: false, error: 'File not found' }
      try {
        file.select(Number(priority))
        broadcastTorrentList(false)
        return { success: true }
      } catch (err) {
        return { success: false, error: err?.message || String(err) }
      }
    }

    case 'moveStorage': {
      const { infoHash, newPath } = payload
      if (!infoHash || !newPath) return { success: false, error: 'infoHash and newPath are required' }
      const record = activeTorrents.get(infoHash)
      if (!record) return { success: false, error: 'Torrent not found' }
      record.customPath = newPath
      record.pendingMovePath = newPath
      broadcastTorrentList(false)
      return { success: true, note: 'Storage path updated; applies fully on restart/re-add.' }
    }

    case 'addTracker': {
      const { infoHash, url } = payload
      if (!infoHash || !url) return { success: false, error: 'infoHash and url are required' }
      const record = activeTorrents.get(infoHash)
      if (!record || !record.torrent) return { success: false, error: 'Torrent not found' }
      try {
        if (typeof record.torrent.addTracker === 'function') record.torrent.addTracker(url)
        record.pendingTrackers = record.pendingTrackers || []
        if (!record.pendingTrackers.includes(url)) record.pendingTrackers.push(url)
        broadcastTorrentList(false)
        return { success: true }
      } catch (err) {
        return { success: false, error: err?.message || String(err) }
      }
    }

    case 'setDHT': {
      const { enabled } = payload
      try {
        if (client && client.dht && !enabled) {
          try { client.dht.destroy() } catch {}
        }
        return { success: true, enabled }
      } catch (err) {
        return { success: false, error: err?.message || String(err) }
      }
    }

    case 'getPeers': {
      const { infoHash } = payload
      const record = activeTorrents.get(infoHash)
      if (!record || !record.torrent) return { success: false, error: 'Torrent not found' }
      const t = record.torrent
      const peers = []
      if (Array.isArray(t.wires)) {
        for (const w of t.wires) {
          peers.push({
            ip: w.remoteAddress || null,
            port: typeof w.remotePort === 'number' ? w.remotePort : 0,
            downloadSpeed: typeof w.downloadSpeed === 'function' ? w.downloadSpeed() : 0
          })
        }
      }
      return { success: true, numPeers: t.numPeers || 0, peers }
    }

    case 'getHealth': {
      const { infoHash } = payload
      const record = activeTorrents.get(infoHash)
      if (!record || !record.torrent) return { success: false, error: 'Torrent not found' }
      const t = record.torrent
      const health = computeHealth(t)
      return {
        success: true,
        health,
        numSeeds: t.numSeeds || 0,
        numPeers: t.numPeers || 0,
        progress: t.progress || 0,
        done: Boolean(t.done)
      }
    }

    case 'getStatus': {
      const { infoHash } = payload
      const record = activeTorrents.get(infoHash)
      if (!record || !record.torrent) return { success: false, error: 'Torrent not found' }
      return {
        success: true,
        torrent: formatTorrentData(record.torrent, record.paused, record.error, true)
      }
    }

    default:
      return { success: false, error: `Unknown worker command: ${type}` }
  }
}

if (process.parentPort) {
  process.parentPort.on('message', async (e) => {
    const { id, type, payload } = e.data || {}
    if (!id || !type) return
    try {
      const result = await handleCommand(type, payload)
      process.parentPort.postMessage({ id, result })
    } catch (err) {
      process.parentPort.postMessage({ id, result: { success: false, error: err?.message || String(err) } })
    }
  })
}
