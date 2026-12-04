import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  isTorrentAvailable,
  addTorrent,
  listTorrents,
  pauseTorrent,
  resumeTorrent,
  forceStartTorrent,
  getTorrentFiles,
  setExpandedTorrentHashes,
  setTorrentConcurrency,
  getTorrentConfig,
  boostTorrent,
  setTorrentStrategy,
  removeTorrent,
  openTorrentFolder,
  getDefaultDownloadPath,
  formatBytes,
  formatSpeed,
  formatEta,
  subscribeTorrentUpdates,
  parseMagnet,
  isMagnet
} from './torrentClient'

describe('torrentClient', () => {
  beforeEach(() => {
    delete window.__YOGATIK_TORRENT__
  })

  afterEach(() => {
    delete window.__YOGATIK_TORRENT__
  })

  it('detects when torrent bridge is absent', () => {
    expect(isTorrentAvailable()).toBe(false)
  })

  it('detects when torrent bridge is present', () => {
    window.__YOGATIK_TORRENT__ = { add: vi.fn() }
    expect(isTorrentAvailable()).toBe(true)
  })

  it('formats bytes, speed, and ETA correctly', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(1024)).toBe('1 KB')
    expect(formatBytes(1048576 * 1.5)).toBe('1.5 MB')

    expect(formatSpeed(0)).toBe('0 KB/s')
    expect(formatSpeed(2048)).toBe('2 KB/s')

    expect(formatEta(0)).toBe('∞')
    expect(formatEta(45)).toBe('45s')
    expect(formatEta(125)).toBe('2m 5s')
    expect(formatEta(3665)).toBe('1h 1m')
  })

  it('gracefully handles calls when bridge is unavailable', async () => {
    const r1 = await addTorrent({ uri: 'magnet:?xt=urn:btih:123' })
    expect(r1.success).toBe(false)
    expect(r1.error).toContain('Desktop app')

    const r2 = await listTorrents()
    expect(r2.success).toBe(false)

    const r3 = await pauseTorrent('123')
    expect(r3.success).toBe(false)

    const r4 = await boostTorrent('123')
    expect(r4.success).toBe(false)

    const r5 = await setTorrentStrategy('123', 'rarest')
    expect(r5.success).toBe(false)

    const unsub = subscribeTorrentUpdates(() => {})
    expect(typeof unsub).toBe('function')
  })

  it('delegates calls to window.__YOGATIK_TORRENT__ when available', async () => {
    const addMock = vi.fn().mockResolvedValue({ success: true, infoHash: 'abc' })
    const listMock = vi.fn().mockResolvedValue({ success: true, torrents: [{ infoHash: 'abc' }] })
    const pauseMock = vi.fn().mockResolvedValue({ success: true })
    const resumeMock = vi.fn().mockResolvedValue({ success: true })
    const boostMock = vi.fn().mockResolvedValue({ success: true, numPeers: 15 })
    const setStrategyMock = vi.fn().mockResolvedValue({ success: true, strategy: 'rarest' })
    const removeMock = vi.fn().mockResolvedValue({ success: true })
    const openMock = vi.fn().mockResolvedValue({ success: true })
    const getPathMock = vi.fn().mockResolvedValue('C:\\Downloads')
    const onUpdateMock = vi.fn().mockReturnValue(() => {})

    window.__YOGATIK_TORRENT__ = {
      add: addMock,
      list: listMock,
      pause: pauseMock,
      resume: resumeMock,
      boost: boostMock,
      setStrategy: setStrategyMock,
      remove: removeMock,
      openFolder: openMock,
      getDefaultPath: getPathMock,
      onUpdate: onUpdateMock
    }

    const res = await addTorrent({ uri: 'magnet:?xt=urn:btih:abc', downloadPath: 'C:\\Downloads', strategy: 'rarest' })
    expect(res.success).toBe(true)
    expect(addMock).toHaveBeenCalledWith({ uri: 'magnet:?xt=urn:btih:abc', downloadPath: 'C:\\Downloads', strategy: 'rarest' })

    const list = await listTorrents()
    expect(list.torrents.length).toBe(1)

    await pauseTorrent('abc')
    expect(pauseMock).toHaveBeenCalledWith({ infoHash: 'abc' })

    await resumeTorrent('abc')
    expect(resumeMock).toHaveBeenCalledWith({ infoHash: 'abc' })

    const bRes = await boostTorrent('abc')
    expect(bRes.success).toBe(true)
    expect(boostMock).toHaveBeenCalledWith({ infoHash: 'abc' })

    const sRes = await setTorrentStrategy('abc', 'rarest')
    expect(sRes.success).toBe(true)
    expect(setStrategyMock).toHaveBeenCalledWith({ infoHash: 'abc', strategy: 'rarest' })

    await removeTorrent('abc', true)
    expect(removeMock).toHaveBeenCalledWith({ infoHash: 'abc', deleteFiles: true })

    await openTorrentFolder('abc')
    expect(openMock).toHaveBeenCalledWith({ infoHash: 'abc' })

    const defaultPath = await getDefaultDownloadPath()
    expect(defaultPath).toBe('C:\\Downloads')

    subscribeTorrentUpdates(() => {})
    expect(onUpdateMock).toHaveBeenCalled()

    window.__YOGATIK_TORRENT__.forceStart = vi.fn().mockResolvedValue({ success: true })
    window.__YOGATIK_TORRENT__.getFiles = vi.fn().mockResolvedValue({ success: true, files: [{ name: 'movie.mkv' }] })
    window.__YOGATIK_TORRENT__.setExpandedHashes = vi.fn().mockResolvedValue({ success: true })
    window.__YOGATIK_TORRENT__.setConcurrency = vi.fn().mockResolvedValue({ success: true, maxActiveDownloads: 1 })
    window.__YOGATIK_TORRENT__.getConfig = vi.fn().mockResolvedValue({ success: true, maxActiveDownloads: 2 })

    expect((await forceStartTorrent('abc')).success).toBe(true)
    expect((await getTorrentFiles('abc')).files.length).toBe(1)
    expect((await setExpandedTorrentHashes(['abc'])).success).toBe(true)
    expect((await setTorrentConcurrency(1)).maxActiveDownloads).toBe(1)
    expect((await getTorrentConfig()).maxActiveDownloads).toBe(2)
  })
})

describe('parseMagnet', () => {
  it('parses a valid magnet URI', () => {
    const uri = 'magnet:?xt=urn:btih:abcdef1234567890abcdef1234567890abcdef12&dn=Example%20Torrent&tr=http%3A%2F%2Ftracker.example.com%2Fannounce'
    const r = parseMagnet(uri)
    expect(r.valid).toBe(true)
    expect(r.infoHash).toBe('abcdef1234567890abcdef1234567890abcdef12')
    expect(r.name).toBe('Example Torrent')
    expect(r.trackers).toContain('http://tracker.example.com/announce')
    expect(r.uri).toBe(uri)
  })

  it('parses info hash in mixed case and normalizes to lowercase', () => {
    const r = parseMagnet('magnet:?xt=urn:btih:ABCDEF1234567890ABCDEF1234567890ABCDEF12')
    expect(r.valid).toBe(true)
    expect(r.infoHash).toBe('abcdef1234567890abcdef1234567890abcdef12')
  })

  it('rejects non-magnet strings', () => {
    expect(parseMagnet('http://example.com/file.torrent').valid).toBe(false)
    expect(parseMagnet('not-a-magnet').valid).toBe(false)
    expect(parseMagnet('').valid).toBe(false)
    expect(parseMagnet(null).valid).toBe(false)
    expect(parseMagnet(undefined).valid).toBe(false)
  })

  it('rejects magnet URIs without an xt parameter', () => {
    expect(parseMagnet('magnet:?dn=NoInfoHash').valid).toBe(false)
  })

  it('rejects non-hex or wrong-length info hashes', () => {
    expect(parseMagnet('magnet:?xt=urn:btih:notvalid').valid).toBe(false)
    expect(parseMagnet('magnet:?xt=urn:btih:' + 'a'.repeat(39)).valid).toBe(false)
  })
})

describe('isMagnet', () => {
  it('returns true for magnet URIs', () => {
    expect(isMagnet('magnet:?xt=urn:btih:abc')).toBe(true)
  })

  it('returns false for non-magnets', () => {
    expect(isMagnet('http://example.com')).toBe(false)
    expect(isMagnet('')).toBe(false)
    expect(isMagnet(null)).toBe(false)
    expect(isMagnet(undefined)).toBe(false)
  })
})
