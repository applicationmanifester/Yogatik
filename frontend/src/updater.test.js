import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'events'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const { createUpdaterController, isAutoUpdateSupported } = require('../electron/updater.cjs')
const { CHANNELS, TIER } = require('../electron/entitlementCore.cjs')

function makeFakeWindow() {
  const sent = []
  return {
    sent,
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      send: vi.fn((channel, payload) => {
        sent.push({ channel, payload })
      }),
    },
  }
}

describe('desktop in-app updater (updater.cjs)', () => {
  let fakeUpdater
  let fakeApp
  let fakeWin
  let notifications

  beforeEach(() => {
    // GitHub CI runs on Linux, where in-place updates are supported only for
    // AppImage builds. Simulate that packaged runtime on every platform.
    vi.stubEnv('APPIMAGE', '/tmp/yogatik.AppImage')
    fakeUpdater = new EventEmitter()
    fakeUpdater.autoDownload = false
    fakeUpdater.autoInstallOnAppQuit = false
    fakeUpdater.checkForUpdates = vi.fn().mockResolvedValue(undefined)
    fakeUpdater.checkForUpdatesAndNotify = vi.fn().mockResolvedValue(undefined)
    fakeUpdater.downloadUpdate = vi.fn().mockResolvedValue(undefined)
    fakeUpdater.quitAndInstall = vi.fn()

    fakeApp = {
      isPackaged: true,
      getVersion: () => '65.0.0',
    }
    fakeWin = makeFakeWindow()
    notifications = []
  })

  afterEach(() => vi.unstubAllEnvs())

  function buildController(appOverride = fakeApp) {
    return createUpdaterController({
      loadAutoUpdater: () => fakeUpdater,
      loadElectron: () => ({
        app: appOverride,
        Notification: class FakeNotification {
          constructor(opts) { notifications.push(opts) }
          show() {}
        },
      }),
    })
  }

  it('tracks check -> available -> progress -> downloaded -> install lifecycle', async () => {
    const onBeforeInstall = vi.fn()
    const handlers = {}
    const fakeIpc = { handle: vi.fn((ch, fn) => { handlers[ch] = fn }) }

    const ctrl = buildController()
    ctrl.registerUpdaterIpc(fakeIpc, {
      app: fakeApp,
      getWindow: () => fakeWin,
      onBeforeInstall,
    })

    expect(Object.keys(handlers)).toEqual([
      'updater:get-state',
      'updater:check',
      'updater:download',
      'updater:install',
    ])

    await handlers['updater:check']()
    expect(fakeUpdater.checkForUpdates).toHaveBeenCalledTimes(1)

    fakeUpdater.emit('checking-for-update')
    fakeUpdater.emit('update-available', {
      version: '66.0.0',
      releaseNotes: '<p>Faster video pipeline</p>',
    })
    fakeUpdater.emit('download-progress', {
      percent: 48.6,
      bytesPerSecond: 2_500_000,
      transferred: 25_000_000,
      total: 50_000_000,
    })

    let snap = await handlers['updater:get-state']()
    expect(snap.status).toBe('downloading')
    expect(snap.version).toBe('66.0.0')
    expect(snap.percent).toBeCloseTo(48.6, 1)
    expect(snap.releaseNotes).toBe('Faster video pipeline')

    fakeUpdater.emit('update-downloaded', { version: '66.0.0' })
    snap = await handlers['updater:get-state']()
    expect(snap.status).toBe('downloaded')
    expect(snap.percent).toBe(100)
    expect(notifications).toHaveLength(1)
    expect(fakeWin.sent.some(e => e.channel === 'menu' && e.payload === 'update-ready')).toBe(true)

    const installRes = await handlers['updater:install']()
    expect(installRes.ok).toBe(true)
    expect(onBeforeInstall).toHaveBeenCalledTimes(1)

    await new Promise(r => setTimeout(r, 20))
    expect(fakeUpdater.quitAndInstall).toHaveBeenCalledWith(false, true)
  })

  it('reports up-to-date when update-not-available fires', async () => {
    const ctrl = buildController()
    await ctrl.checkForUpdates(() => fakeWin, { manual: true })
    fakeUpdater.emit('update-not-available', { version: '65.0.0' })

    const snap = ctrl.getSnapshot()
    expect(snap.status).toBe('up-to-date')
    expect(snap.version).toBe('65.0.0')
  })

  it('shows friendly error on manual check failure but stays silent on background check', async () => {
    const ctrl = buildController()
    await ctrl.checkForUpdates(() => fakeWin, { manual: true })
    fakeUpdater.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED'))
    expect(ctrl.getSnapshot().status).toBe('error')
    expect(ctrl.getSnapshot().error).toMatch(/internet connection/i)

    // Background failure stays silent and returns to idle
    ctrl.initAutoUpdate(() => fakeWin, { app: fakeApp })
    fakeUpdater.emit('error', new Error('ETIMEDOUT'))
    expect(ctrl.getSnapshot().status).toBe('idle')
    expect(ctrl.getSnapshot().error).toBeNull()
  })

  it('reports unavailable in unpackaged dev mode', async () => {
    const devApp = { isPackaged: false, getVersion: () => '65.0.0' }
    const ctrl = buildController(devApp)
    const res = await ctrl.checkForUpdates(() => fakeWin, { manual: true })
    expect(res.ok).toBe(false)
    expect(res.state.status).toBe('unavailable')
    expect(isAutoUpdateSupported(devApp).supported).toBe(false)
  })

  it('allows all updater IPC channels cleanly in entitlement gate', () => {
    expect(CHANNELS['updater:get-state']).toEqual({ tier: TIER.FREE, capability: null })
    expect(CHANNELS['updater:check']).toEqual({ tier: TIER.FREE, capability: null })
    expect(CHANNELS['updater:download']).toEqual({ tier: TIER.FREE, capability: null })
    expect(CHANNELS['updater:install']).toEqual({ tier: TIER.FREE, capability: null })
  })
})
