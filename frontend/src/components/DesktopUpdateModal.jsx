import React, { useState } from 'react'
import { Download, RefreshCw, CheckCircle2, AlertCircle, Sparkles, ExternalLink } from 'lucide-react'
import { Modal } from './Modal'
import { APP_VERSION } from '../version'

export function formatUpdateBytes(bytes) {
  const n = Number(bytes) || 0
  if (n <= 0) return '0 MB'
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

export function DesktopUpdateModal({
  updateState,
  onClose,
  onCheck,
  onInstall,
  onDownload,
}) {
  const [installingLocal, setInstallingLocal] = useState(false)
  const state = updateState || {}
  const status = state.status || 'idle'
  const isInstalling = Boolean(state.installing || installingLocal)
  const versionLabel = state.version ? `v${state.version}` : 'latest release'
  const currentLabel = `v${state.currentVersion || APP_VERSION}`
  const percent = Math.max(0, Math.min(100, Math.round(Number(state.percent) || 0)))
  const hasByteTotals = Number(state.total) > 0

  const handleInstall = async () => {
    setInstallingLocal(true)
    try {
      const res = await onInstall?.()
      if (res && res.ok === false) setInstallingLocal(false)
    } catch {
      setInstallingLocal(false)
    }
  }

  let title = 'Software Update'
  let icon = <Download size={16} style={{ color: 'var(--accent, #ff6b35)' }} />

  if (isInstalling) {
    title = 'Installing update'
    icon = <RefreshCw size={16} className="spin" style={{ color: 'var(--accent, #ff6b35)' }} />
  } else if (status === 'downloaded') {
    title = `Update ready (${versionLabel})`
    icon = <Sparkles size={16} style={{ color: 'var(--accent, #ff6b35)' }} />
  } else if (status === 'available' || status === 'downloading') {
    title = state.version ? `Downloading Yogatik ${versionLabel}` : 'Downloading update'
    icon = <Download size={16} style={{ color: 'var(--accent, #ff6b35)' }} />
  } else if (status === 'checking') {
    title = 'Checking for updates'
    icon = <RefreshCw size={16} className="spin" style={{ color: 'var(--accent, #ff6b35)' }} />
  } else if (status === 'up-to-date') {
    title = "You're up to date"
    icon = <CheckCircle2 size={16} style={{ color: '#22c55e' }} />
  } else if (status === 'error' || status === 'unavailable') {
    title = status === 'unavailable' ? 'Auto-update unavailable' : 'Update check failed'
    icon = <AlertCircle size={16} style={{ color: '#f59e0b' }} />
  }

  const showProgress = isInstalling || status === 'downloading' || status === 'available' || status === 'checking'
  const indeterminate = isInstalling || status === 'checking' || status === 'available' || (status === 'downloading' && percent <= 0)

  const footer = (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, width: '100%' }}>
      {(status === 'error' || status === 'unavailable') && (
        <a
          className="small-btn"
          href="https://yogatik.web.app/platforms"
          target="_blank"
          rel="noreferrer"
          style={{ marginRight: 'auto', display: 'inline-flex', alignItems: 'center', gap: 5, textDecoration: 'none' }}
        >
          <ExternalLink size={12} /> Download page
        </a>
      )}

      {!isInstalling && (
        <button className="small-btn" onClick={onClose}>
          {status === 'downloaded' ? 'Later' : (status === 'downloading' || status === 'available' ? 'Download in background' : 'Close')}
        </button>
      )}

      {!isInstalling && (status === 'up-to-date' || status === 'idle' || (status === 'error' && state.canAutoUpdate !== false)) && (
        <button className="small-btn btn-primary" onClick={() => onCheck?.()}>
          <RefreshCw size={12} /> {status === 'error' ? 'Try again' : 'Check again'}
        </button>
      )}

      {!isInstalling && status === 'available' && onDownload && (
        <button className="small-btn btn-primary" onClick={() => onDownload?.()}>
          <Download size={12} /> Download now
        </button>
      )}

      {(status === 'downloaded' || isInstalling) && (
        <button
          className="small-btn btn-primary"
          onClick={handleInstall}
          disabled={isInstalling}
        >
          <RefreshCw size={12} className={isInstalling ? 'spin' : ''} />
          {isInstalling ? 'Restarting…' : 'Restart to update'}
        </button>
      )}
    </div>
  )

  return (
    <Modal
      title={title}
      icon={icon}
      onClose={isInstalling ? () => {} : onClose}
      footer={footer}
      className="desktop-update-modal"
      labelledBy="desktop-update-title"
    >
      <div className="desktop-update-body">
        {isInstalling && (
          <p className="desktop-update-subtitle">
            Yogatik will restart when installation finishes.
          </p>
        )}

        {!isInstalling && status === 'checking' && (
          <p className="desktop-update-subtitle">
            Checking for the latest release newer than {currentLabel}…
          </p>
        )}

        {!isInstalling && (status === 'available' || status === 'downloading') && (
          <p className="desktop-update-subtitle">
            {state.version
              ? `Downloading Yogatik ${versionLabel} (current: ${currentLabel}). You can keep working while it downloads.`
              : 'Preparing update package…'}
          </p>
        )}

        {!isInstalling && status === 'downloaded' && (
          <p className="desktop-update-subtitle">
            Yogatik <strong>{versionLabel}</strong> is downloaded and ready. Click <strong>Restart to update</strong> to install it and relaunch automatically.
          </p>
        )}

        {status === 'up-to-date' && (
          <p className="desktop-update-subtitle">
            Yogatik <strong>{currentLabel}</strong> is already up to date.
          </p>
        )}

        {(status === 'error' || status === 'unavailable') && (
          <p className="desktop-update-subtitle">
            {state.error || 'Could not check for updates right now.'}
          </p>
        )}

        {showProgress && (
          <div className="desktop-update-progress-wrap" aria-live="polite">
            <div className="desktop-update-progress-track">
              <div
                className={`desktop-update-progress-fill ${indeterminate ? 'indeterminate' : ''}`}
                style={indeterminate ? undefined : { width: `${percent}%` }}
              />
            </div>
            <div className="desktop-update-progress-meta">
              <span>
                {isInstalling
                  ? 'Preparing installer…'
                  : status === 'checking'
                    ? 'Contacting release server…'
                    : hasByteTotals
                      ? `${formatUpdateBytes(state.transferred)} / ${formatUpdateBytes(state.total)}`
                      : 'Preparing…'}
              </span>
              {!isInstalling && status === 'downloading' && (
                <span>
                  {percent}%{Number(state.bytesPerSecond) > 0 ? ` · ${formatUpdateBytes(state.bytesPerSecond)}/s` : ''}
                </span>
              )}
            </div>
          </div>
        )}

        {state.releaseNotes && status === 'downloaded' && (
          <div className="desktop-update-notes">
            <div className="desktop-update-notes-label">Release notes</div>
            <pre>{state.releaseNotes}</pre>
          </div>
        )}
      </div>
    </Modal>
  )
}
