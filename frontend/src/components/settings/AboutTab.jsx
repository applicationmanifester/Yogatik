import React, { useEffect, useState } from 'react'
import { Download, RefreshCw, CheckCircle2 } from 'lucide-react'
import { APP_VERSION, BUILD_DATE, APP_CODENAME, APP_RELEASES } from '../../version'

export function AboutTab() {
  const desktopUpdater = typeof window !== 'undefined' ? window.__YOGATIK_UPDATER__ : null
  const [updateState, setUpdateState] = useState(null)

  useEffect(() => {
    if (!desktopUpdater) return
    let active = true
    desktopUpdater.getState?.().then((s) => { if (active && s) setUpdateState(s) }).catch(() => {})
    const unsub = desktopUpdater.onStatus?.((s) => { if (active && s) setUpdateState(s) })
    return () => {
      active = false
      if (typeof unsub === 'function') unsub()
    }
  }, [desktopUpdater])

  const status = updateState?.status || 'idle'
  const percent = Math.max(0, Math.min(100, Math.round(Number(updateState?.percent) || 0)))

  return (
    <section className="settings-pane">
      <div className="settings-pane-header">
        <div>
          <h3 className="settings-pane-title">App Version &amp; Release Updates</h3>
          <p className="settings-pane-subtitle">
            Continuous improvements, performance tuning, and feature changelog.
          </p>
        </div>
      </div>

      <div className="settings-section-card" style={{ background: 'linear-gradient(135deg, rgba(255, 107, 53, 0.08) 0%, rgba(168, 85, 247, 0.08) 100%)', border: '1px solid rgba(255, 107, 53, 0.2)' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <h4 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>
                Yogatik v{updateState?.currentVersion || APP_VERSION}
              </h4>
              <span className="settings-badge green">Active Release</span>
            </div>
            <p style={{ margin: '4px 0 0 0', fontSize: 12, color: 'var(--text-muted)' }}>
              Codename: {APP_CODENAME} · Built {BUILD_DATE}
            </p>
          </div>

          {desktopUpdater && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {status === 'downloaded' ? (
                <button
                  className="small-btn btn-primary"
                  onClick={() => desktopUpdater.install?.()}
                  disabled={Boolean(updateState?.installing)}
                >
                  <RefreshCw size={12} className={updateState?.installing ? 'spin' : ''} />
                  {updateState?.installing
                    ? 'Installing…'
                    : `Restart to update (v${updateState?.version || 'new'})`}
                </button>
              ) : (
                <button
                  className="small-btn btn-primary"
                  onClick={() => desktopUpdater.check?.()}
                  disabled={status === 'checking' || status === 'downloading'}
                >
                  {status === 'checking' || status === 'downloading'
                    ? <RefreshCw size={12} className="spin" />
                    : <Download size={12} />}
                  {status === 'checking'
                    ? 'Checking…'
                    : status === 'downloading'
                      ? `Downloading ${percent}%`
                      : 'Check for updates'}
                </button>
              )}
            </div>
          )}
        </div>

        {desktopUpdater && (status === 'downloading' || status === 'up-to-date' || status === 'error' || status === 'unavailable') && (
          <div style={{ marginTop: 10, fontSize: 12, color: 'var(--text-muted)' }}>
            {status === 'downloading' && (
              <div className="desktop-update-progress-track">
                <div className="desktop-update-progress-fill" style={{ width: `${percent}%` }} />
              </div>
            )}
            {status === 'up-to-date' && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#22c55e' }}>
                <CheckCircle2 size={13} /> You are running the latest desktop version.
              </span>
            )}
            {(status === 'error' || status === 'unavailable') && updateState?.error && (
              <span>{updateState.error}</span>
            )}
          </div>
        )}
      </div>

      {APP_RELEASES.map(rel => (
        <div key={rel.version} className="settings-section-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <h4 style={{ margin: 0, fontSize: 14 }}>
              v{rel.version} — {rel.title}
            </h4>
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{rel.date}</span>
          </div>
          {rel.highlights && (
            <ul style={{ margin: '8px 0 0 0', paddingLeft: 18, fontSize: 12, color: 'var(--text-secondary)', display: 'flex', flexDirection: 'column', gap: 4 }}>
              {rel.highlights.map((hl, hIdx) => (
                <li key={hIdx}>{hl}</li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </section>
  )
}
