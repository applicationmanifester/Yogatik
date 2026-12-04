// Main-process Coordinator for Yogatik BitTorrent Engine
// Delegates all WebTorrent P2P networking, DHT, uTP, piece hashing, and disk I/O
// to a dedicated Electron utilityProcess (torrentWorker.cjs) so the main process
// and UI stay completely responsive.

const { ipcMain, app, shell, utilityProcess, webContents } = require('electron')
const path = require('path')
const fs = require('fs')

let worker = null
let reqSeq = 0
let cachedMaxActive = 2
const pendingRequests = new Map()
const subscribers = new Map() // webContentsId -> refCount

function getDefaultDownloadsDir() {
  try {
    return app.getPath('downloads')
  } catch {
    return path.join(app.getPath('home'), 'Downloads')
  }
}

function broadcastToSubscribers(channel, payload) {
  for (const [wcId] of [...subscribers.entries()]) {
    try {
      const wc = webContents.fromId(wcId)
      if (!wc || wc.isDestroyed()) {
        subscribers.delete(wcId)
        continue
      }
      wc.send(channel, payload)
    } catch {
      subscribers.delete(wcId)
    }
  }
}

function ensureWorker() {
  if (worker) return worker
  const workerPath = path.join(__dirname, 'torrentWorker.cjs')
  worker = utilityProcess.fork(workerPath, [], {
    serviceName: 'Yogatik BitTorrent Engine'
  })

  worker.on('message', (msg) => {
    if (!msg) return
    if (msg.id && pendingRequests.has(msg.id)) {
      const { resolve, timer } = pendingRequests.get(msg.id)
      clearTimeout(timer)
      pendingRequests.delete(msg.id)
      resolve(msg.result)
      return
    }
    if (msg.event === 'update') {
      broadcastToSubscribers('torrent:update', msg.payload)
    } else if (msg.event === 'config') {
      if (typeof msg.payload?.maxActiveDownloads === 'number') {
        cachedMaxActive = msg.payload.maxActiveDownloads
      }
      broadcastToSubscribers('torrent:config', msg.payload)
    }
  })

  worker.on('exit', (code) => {
    if (code !== 0 && code !== null) {
      console.warn(`[Yogatik BitTorrent] Worker exited with code ${code}`)
    }
    for (const [, pending] of pendingRequests.entries()) {
      clearTimeout(pending.timer)
      pending.resolve({ success: false, error: 'BitTorrent worker stopped unexpectedly' })
    }
    pendingRequests.clear()
    worker = null
  })

  if (cachedMaxActive !== 2) {
    worker.postMessage({ id: `tr_${++reqSeq}`, type: 'setConcurrency', payload: { maxActiveDownloads: cachedMaxActive } })
  }

  return worker
}

function callWorker(type, payload = {}, timeoutMs = 15000) {
  const w = ensureWorker()
  const id = `tr_${++reqSeq}`
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (pendingRequests.has(id)) {
        pendingRequests.delete(id)
        resolve({ success: false, error: `BitTorrent worker timeout (${type})` })
      }
    }, timeoutMs)
    pendingRequests.set(id, { resolve, timer })
    w.postMessage({ id, type, payload })
  })
}

function registerTorrentIpc() {
  ipcMain.on('torrent:subscribe', (event) => {
    const wc = event.sender
    if (!wc || wc.isDestroyed()) return
    const id = wc.id
    const prev = subscribers.get(id) || 0
    subscribers.set(id, prev + 1)
    if (prev === 0) {
      wc.once('destroyed', () => {
        subscribers.delete(id)
      })
    }
  })

  ipcMain.on('torrent:unsubscribe', (event) => {
    const wc = event.sender
    if (!wc) return
    const id = wc.id
    const prev = subscribers.get(id) || 0
    if (prev <= 1) {
      subscribers.delete(id)
    } else {
      subscribers.set(id, prev - 1)
    }
  })

  ipcMain.handle('torrent:getDefaultPath', () => getDefaultDownloadsDir())

  ipcMain.handle('torrent:add', async (_e, opts = {}) => {
    return callWorker('add', { ...opts, defaultDownloadsDir: getDefaultDownloadsDir() })
  })

  ipcMain.handle('torrent:list', async () => {
    if (!worker) return { success: true, torrents: [] }
    return callWorker('list')
  })

  ipcMain.handle('torrent:getFiles', async (_e, { infoHash } = {}) => {
    if (!worker || !infoHash) return { success: false, files: [] }
    return callWorker('getFiles', { infoHash })
  })

  ipcMain.handle('torrent:setExpandedHashes', async (_e, { infoHashes } = {}) => {
    if (!worker) return { success: true }
    return callWorker('setExpandedHashes', { infoHashes })
  })

  ipcMain.handle('torrent:pause', async (_e, { infoHash } = {}) => {
    if (!worker) return { success: false, error: 'Torrent engine not active' }
    return callWorker('pause', { infoHash })
  })

  ipcMain.handle('torrent:resume', async (_e, { infoHash } = {}) => {
    if (!worker) return { success: false, error: 'Torrent engine not active' }
    return callWorker('resume', { infoHash })
  })

  ipcMain.handle('torrent:forceStart', async (_e, { infoHash } = {}) => {
    if (!worker) return { success: false, error: 'Torrent engine not active' }
    return callWorker('forceStart', { infoHash })
  })

  ipcMain.handle('torrent:boost', async (_e, { infoHash } = {}) => {
    if (!worker) return { success: false, error: 'Torrent engine not active' }
    return callWorker('boost', { infoHash })
  })

  ipcMain.handle('torrent:setStrategy', async (_e, { infoHash, strategy } = {}) => {
    if (!worker) return { success: false, error: 'Torrent engine not active' }
    return callWorker('setStrategy', { infoHash, strategy })
  })

  ipcMain.handle('torrent:throttle', async (_e, { kind, rate } = {}) => {
    if (!worker) return { success: false, error: 'Torrent engine not active' }
    return callWorker('throttle', { kind, rate })
  })

  ipcMain.handle('torrent:fileSelect', async (_e, { infoHash, fileIndex, selected } = {}) => {
    if (!worker) return { success: false, error: 'Torrent engine not active' }
    return callWorker('fileSelect', { infoHash, fileIndex, selected })
  })

  ipcMain.handle('torrent:filePriority', async (_e, { infoHash, fileIndex, priority } = {}) => {
    if (!worker) return { success: false, error: 'Torrent engine not active' }
    return callWorker('filePriority', { infoHash, fileIndex, priority })
  })

  ipcMain.handle('torrent:moveStorage', async (_e, { infoHash, newPath } = {}) => {
    if (!worker) return { success: false, error: 'Torrent engine not active' }
    return callWorker('moveStorage', { infoHash, newPath })
  })

  ipcMain.handle('torrent:addTracker', async (_e, { infoHash, url } = {}) => {
    if (!worker) return { success: false, error: 'Torrent engine not active' }
    return callWorker('addTracker', { infoHash, url })
  })

  ipcMain.handle('torrent:setDHT', async (_e, { enabled } = {}) => {
    if (!worker) return { success: false, error: 'Torrent engine not active' }
    return callWorker('setDHT', { enabled })
  })

  ipcMain.handle('torrent:getPeers', async (_e, { infoHash } = {}) => {
    if (!worker) return { success: false, error: 'Torrent engine not active' }
    return callWorker('getPeers', { infoHash })
  })

  ipcMain.handle('torrent:getHealth', async (_e, { infoHash } = {}) => {
    if (!worker) return { success: false, error: 'Torrent engine not active' }
    return callWorker('getHealth', { infoHash })
  })

  ipcMain.handle('torrent:getStatus', async (_e, { infoHash } = {}) => {
    if (!worker) return { success: false, error: 'Torrent engine not active' }
    return callWorker('getStatus', { infoHash })
  })

  ipcMain.handle('torrent:remove', async (_e, { infoHash, deleteFiles = false } = {}) => {
    if (!worker) return { success: false, error: 'Torrent engine not active' }
    return callWorker('remove', { infoHash, deleteFiles })
  })

  ipcMain.handle('torrent:setConcurrency', async (_e, { maxActiveDownloads } = {}) => {
    const val = Number(maxActiveDownloads)
    cachedMaxActive = Number.isFinite(val) && val >= 0 ? Math.floor(val) : 2
    if (!worker) return { success: true, maxActiveDownloads: cachedMaxActive }
    return callWorker('setConcurrency', { maxActiveDownloads: cachedMaxActive })
  })

  ipcMain.handle('torrent:getConfig', async () => {
    if (!worker) return { success: true, maxActiveDownloads: cachedMaxActive }
    return callWorker('getConfig')
  })

  ipcMain.handle('torrent:openFolder', async (_e, { infoHash } = {}) => {
    if (!infoHash) return { success: false, error: 'infoHash is required' }
    const defaultDir = getDefaultDownloadsDir()
    let targetPath = defaultDir
    if (worker) {
      const info = await callWorker('openFolderInfo', { infoHash, defaultDownloadsDir: defaultDir })
      if (info?.targetPath) targetPath = info.targetPath
    }
    try {
      if (fs.existsSync(targetPath)) {
        shell.openPath(targetPath)
        return { success: true }
      }
      return { success: false, error: 'Directory does not exist' }
    } catch (err) {
      return { success: false, error: err.message }
    }
  })
}

function destroyTorrentManager() {
  subscribers.clear()
  if (worker) {
    const w = worker
    worker = null
    try {
      w.postMessage({ id: `tr_${++reqSeq}`, type: 'shutdown', payload: {} })
      setTimeout(() => {
        try { w.kill() } catch {}
      }, 300)
    } catch {
      try { w.kill() } catch {}
    }
  }
  pendingRequests.clear()
}

module.exports = {
  registerTorrentIpc,
  destroyTorrentManager
}
