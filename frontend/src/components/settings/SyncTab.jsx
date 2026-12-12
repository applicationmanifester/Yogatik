import React, { useState, useEffect } from 'react'
import { RefreshCw, Download, CheckCircle2, AlertCircle } from 'lucide-react'
import {
  syncCloudKeys, pushCloudData, pullCloudData, cloudSyncStatus,
  downloadBackup
} from '../../api'
import { pullPrefs, pushPrefs } from '../../prefsSync'
import { AnalyticsToggle } from '../AnalyticsToggle'
import AuditPanel from '../AuditPanel'

export function SyncTab({
  user = null,
  onSignIn,
  onProviderSaved,
}) {
  const [syncState, setSyncState] = useState({ enabled: false, syncing: false, at: null, outcome: null })
  const [storageEstimate, setStorageEstimate] = useState(null)

  useEffect(() => {
    cloudSyncStatus().then(st => setSyncState(s => ({ ...s, ...st }))).catch(() => {})
    if (navigator?.storage?.estimate) {
      navigator.storage.estimate().then(setStorageEstimate).catch(() => {})
    }
  }, [])

  const handleSyncNow = async () => {
    setSyncState(s => ({ ...s, syncing: true, outcome: null }))
    try {
      const keys = await syncCloudKeys({ force: true })
      const pulled = await pullCloudData('merge')
      if (pulled?.reason) throw new Error(`Cloud snapshot read failed: ${pulled.reason}`)
      const pushed = await pushCloudData()
      if (pushed?.reason && !pushed.synced) throw new Error(`Cloud snapshot write failed: ${pushed.reason}`)
      // Manual Sync Now bypasses the auto-sync gate, and that is the point:
      // "bring everything over" means prefs and feature flags too, not just
      // chats. Field-level LWW resolves inside prefsSync; both best-effort.
      const prefsPull = await pullPrefs({ force: true })
      const prefsPush = prefsPull?.reason
        ? { pushed: false, reason: prefsPull.reason }
        : await pushPrefs({ force: true })
      const st = await cloudSyncStatus()
      const errors = [keys?.reason, pulled?.reason, pushed?.reason, prefsPull?.reason, prefsPush?.reason]
        .filter(reason => reason && reason !== 'disabled')
      const synced = (keys?.pulled || 0) + (keys?.pushed || 0) + (pulled?.pulled || 0) > 0 ||
        pushed?.synced === true || prefsPull?.pulled > 0 || prefsPush?.pushed === true
      const outcome = !(user?.uid || user?.id)
        ? { ok: false, message: 'You are not signed in. Sign in again before syncing across devices.' }
        : errors.length
          ? { ok: false, message: `Sync could not finish: ${[...new Set(errors)].join('; ')}` }
          : { ok: true, message: synced ? 'Sync complete. Your account data is up to date.' : 'Sync completed. No newer changes were found.' }
      setSyncState(s => ({ ...s, ...st, syncing: false, outcome }))
      onProviderSaved?.()
    } catch (err) {
      setSyncState(s => ({ ...s, syncing: false, outcome: { ok: false, message: err?.message || 'Sync failed. Check your connection and sign-in.' } }))
    }
  }

  return (
    <section className="settings-pane">
      <div className="settings-pane-header">
        <div>
          <h3 className="settings-pane-title">Privacy, Backup &amp; Encrypted Sync</h3>
          <p className="settings-pane-subtitle">
            Your chats, keys, and documents are stored locally in IndexedDB with zero telemetry.
          </p>
        </div>
        {syncState.outcome && (
          <p role="status" aria-live="polite" style={{ display: 'flex', alignItems: 'flex-start', gap: 8, margin: '12px 0 0', color: syncState.outcome.ok ? 'var(--success, #16845b)' : 'var(--danger, #b42318)' }}>
            {syncState.outcome.ok ? <CheckCircle2 size={15} /> : <AlertCircle size={15} />}
            <span>{syncState.outcome.message}</span>
          </p>
        )}
        {syncState.at && <p className="setting-desc" style={{ margin: '8px 0 0' }}>Last successful sync: {new Date(syncState.at).toLocaleString()}</p>}
      </div>

      <div className="settings-section-card">
        <h4>End-to-End Encrypted Cloud Sync</h4>
        <div className="setting-row">
          <div className="setting-info">
            <span className="setting-name">Encrypted Sync</span>
            <span className="setting-desc">
              {user ? `Connected to ${user.email}. Use Sync Now to copy saved keys and chats to this account. Keys are encrypted before upload; automatic key backup follows the Providers & Keys setting.` : 'Sign in to sync keys across devices. Enable automatic key backup in Providers & Keys, or use Sync Now for a one-time sync.'}
            </span>
          </div>
          {user ? (
            <button className="settings-btn primary sm" onClick={handleSyncNow} disabled={syncState.syncing}>
              <RefreshCw size={12} className={syncState.syncing ? 'spinning' : ''} />
              {syncState.syncing ? 'Syncing…' : 'Sync Now'}
            </button>
          ) : (
            <button className="settings-btn primary sm" onClick={onSignIn}>
              Sign In to Sync
            </button>
          )}
        </div>
      </div>

      <AnalyticsToggle />

      {/* The audit panel lives beside the analytics toggle — both are "what
          does this app record / send" transparency surfaces. It pulls its data
          through auditTrail.js itself; SyncTab passes no props. */}
      <AuditPanel />

      <div className="settings-section-card">
        <h4>Local Storage &amp; Backup</h4>
        <div className="setting-row">
          <div className="setting-info">
            <span className="setting-name">On-Device Storage Footprint</span>
            <span className="setting-desc">
              {storageEstimate ? `Using approx ${(storageEstimate.usage / (1024 * 1024)).toFixed(1)} MB of local storage.` : 'IndexedDB client-side database.'}
            </span>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="settings-btn secondary sm" onClick={() => downloadBackup()}>
              <Download size={12} /> Backup All (.json)
            </button>
          </div>
        </div>
      </div>
    </section>
  )
}
