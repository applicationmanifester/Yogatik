import React, { useState, useEffect, useCallback } from 'react'
import {
  Cpu, FolderOpen, Play, CheckCircle2, AlertTriangle, RefreshCw,
  Download, Workflow, Loader2, Plus,
} from 'lucide-react'
import {
  isDesktopWithLocalDiffusion,
  localDiffusionStatus,
  installLocalDiffusionRuntime,
  startLocalDiffusion,
  downloadLocalDiffusionModel,
  addLocalModelsDir,
  removeLocalModelsDir,
  onLocalDiffusionProgress,
  LOCAL_DIFFUSION_PRESETS,
  mergeLocalDiffusionPresets,
} from '../localDiffusion'

/**
 * Built-in Local Diffusion controls for Yogatik Desktop.
 * Lets users install PyTorch + Diffusers, download image models, and
 * open the Visual Node Studio.
 */
export function LocalDiffusionPanel({ onOpenNodeStudio }) {
  const [diffStatus, setDiffStatus] = useState(null)
  const [busy, setBusy] = useState(false)
  const [downloadingRepo, setDownloadingRepo] = useState('')
  const [customRepo, setCustomRepo] = useState('')
  const [installLog, setInstallLog] = useState('')
  const [error, setError] = useState('')

  const hasDiff = isDesktopWithLocalDiffusion()

  const refresh = useCallback(async () => {
    const d = hasDiff ? await localDiffusionStatus() : null
    setDiffStatus(d)
    return d
  }, [hasDiff])

  useEffect(() => {
    refresh()
  }, [refresh])

  useEffect(() => {
    if (!hasDiff) return undefined
    return onLocalDiffusionProgress((p) => {
      if (p?.type === 'install' && typeof p.log === 'string') {
        setInstallLog(p.log)
        if (!p.installing) refresh()
      }
      if (p?.download?.status === 'completed') {
        setDownloadingRepo('')
        refresh()
      }
    })
  }, [hasDiff, refresh])

  const handleInstallRuntime = async () => {
    setBusy(true); setError('')
    try {
      const r = await installLocalDiffusionRuntime()
      if (!r?.ok) setError(r?.error || 'Could not install PyTorch/Diffusers runtime.')
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const handleStartLocal = async () => {
    setBusy(true); setError('')
    try {
      const r = await startLocalDiffusion()
      if (!r?.ok) setError(r?.error || 'Could not start built-in diffusion engine.')
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const handleDownloadModel = async (repo) => {
    if (!repo?.trim()) return
    setDownloadingRepo(repo.trim()); setError('')
    try {
      const r = await downloadLocalDiffusionModel(repo.trim())
      if (!r?.success) setError(r?.error || `Failed to download ${repo}.`)
      await refresh()
    } finally {
      setDownloadingRepo('')
    }
  }

  const handleAttachModelsDir = async () => {
    const d = window.__YOGATIK_DIALOG__
    if (!d) return
    setBusy(true); setError('')
    try {
      const picked = await d.pickFolder({ title: 'Select a folder with .safetensors or Diffusers models' })
      if (!picked?.success) return
      const r = await addLocalModelsDir(picked.path)
      if (!r?.ok) setError(r?.error || 'Could not add folder.')
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const d = diffStatus
  const vramGb = d?.vramTotal ? (d.vramTotal / 1024 ** 3).toFixed(1) : null
  const installedCount = (d?.checkpoints?.length || 0) + (d?.diffusersModels?.length || 0)
  const presets = (d?.presets?.length ? d.presets : LOCAL_DIFFUSION_PRESETS).filter(p => p.kind === 'image')

  return (
    <div className="local-panel">
      <div className="local-head">
        <Cpu size={13} /> Yogatik Local Diffusion
        {d?.running && <span className="local-badge ready"><CheckCircle2 size={11} /> running</span>}
        {!d?.running && d?.runtimeReady && <span className="local-badge ready">runtime ready</span>}
        {hasDiff && !d?.runtimeReady && <span className="local-badge">setup needed</span>}
        {!hasDiff && <span className="local-badge">online mode</span>}
      </div>

      <p className="local-note">
        {hasDiff ? (
          <>
            Yogatik runs <strong>PyTorch + Diffusers</strong> locally inside the desktop app for text-to-image,
            img2img, and LoRAs in one managed local engine.
            {d?.gpu ? <> GPU: <code>{d.gpu}</code>{vramGb ? ` (${vramGb} GB VRAM · ${d?.vramProfile?.profile || 'auto'} profile)` : ''}.</> : ''}
            {d?.vramTotal > 0 && d.vramTotal < 6 * 1024 ** 3 && ' Low-VRAM CPU offloading & VAE tiling are automatically enabled for 4 GB GPUs.'}
          </>
        ) : (
          <>
            On the web build, Visual Node Studio runs workflows through Yogatik’s online Flux image service and WebCodecs video compositor.
            Install the Yogatik desktop app for local GPU PyTorch/Diffusers generation.
          </>
        )}
      </p>

      {hasDiff && d?.modelsDir && (
        <div className="local-note" style={{ opacity: 0.9, wordBreak: 'break-all' }}>
          <div>
            Models folder: <code>{d.modelsDir}</code> ({installedCount} local model{installedCount === 1 ? '' : 's'} detected{d?.pythonVersion ? ` · ${d.pythonVersion}` : ''})
          </div>
          {(d?.extraDirs || []).map(dir => (
            <div key={dir} style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
              <span>Extra: <code>{dir}</code></span>
              <button
                type="button"
                className="small-btn"
                style={{ padding: '1px 6px', fontSize: 10 }}
                onClick={async () => { await removeLocalModelsDir(dir); refresh() }}
              >
                Detach
              </button>
            </div>
          ))}
        </div>
      )}

      {hasDiff && (
        <div className="local-actions" style={{ flexWrap: 'wrap' }}>
          {!d?.runtimeReady && (
            <button className="small-btn btn-primary" onClick={handleInstallRuntime} disabled={busy || d?.installing}>
              {(busy || d?.installing) ? <Loader2 size={12} className="spin" /> : <Download size={12} />}
              {d?.installing ? 'Installing PyTorch & Diffusers…' : 'Install Built-in Runtime'}
            </button>
          )}
          {d?.runtimeReady && !d?.running && (
            <button className="small-btn btn-primary" onClick={handleStartLocal} disabled={busy}>
              <Play size={12} /> Start Built-in Engine
            </button>
          )}
          <button className="small-btn" onClick={handleAttachModelsDir} disabled={busy} title="Attach any folder already containing .safetensors checkpoints">
            <FolderOpen size={12} /> Attach .safetensors Folder
          </button>
          {onOpenNodeStudio && (
            <button className="small-btn" onClick={onOpenNodeStudio}>
              <Workflow size={12} /> Open Node Workflow Studio
            </button>
          )}
          <button className="small-btn" onClick={refresh} disabled={busy} title="Re-check status">
            <RefreshCw size={12} />
          </button>
        </div>
      )}

      {!hasDiff && onOpenNodeStudio && (
        <div className="local-actions">
          <button className="small-btn btn-primary" onClick={onOpenNodeStudio}>
            <Workflow size={12} /> Open Node Workflow Studio
          </button>
        </div>
      )}

      {installLog && (
        <pre className="local-note" style={{ maxHeight: 140, overflowY: 'auto', padding: 8, background: 'var(--bg-input)', borderRadius: 6, marginTop: 8, fontSize: 10.5, whiteSpace: 'pre-wrap' }}>
          {installLog}
        </pre>
      )}

      {hasDiff && (d?.runtimeReady || d?.running) && (
        <div className="local-note" style={{ marginTop: 10, padding: 9, borderRadius: 8, background: 'var(--surface-subtle, rgba(120,130,150,.08))' }}>
          <strong>1-Click Model Downloads (HuggingFace Hub)</strong>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 6 }}>
            {presets.map(p => {
              const isInstalled = (d?.diffusersModels || []).includes(p.repo)
              const isDl = downloadingRepo === p.repo
              return (
                <div key={p.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 11.5 }}>
                  <div style={{ minWidth: 0 }}>
                    <strong>{p.name}</strong> <span style={{ opacity: 0.7 }}>({p.kind} · {p.sizeHint})</span>
                    <div style={{ opacity: 0.75, fontSize: 10.5 }}>{p.description}</div>
                  </div>
                  {isInstalled ? (
                    <span className="local-badge ready"><CheckCircle2 size={10} /> installed</span>
                  ) : (
                    <button
                      type="button"
                      className="small-btn"
                      disabled={!!downloadingRepo}
                      onClick={() => handleDownloadModel(p.repo)}
                    >
                      {isDl ? <Loader2 size={11} className="spin" /> : <Download size={11} />}
                      {isDl ? 'Downloading…' : 'Download'}
                    </button>
                  )}
                </div>
              )
            })}
          </div>
          <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
            <input
              type="text"
              placeholder="Or enter HuggingFace repo (e.g. runwayml/stable-diffusion-v1-5)"
              value={customRepo}
              onChange={(e) => setCustomRepo(e.target.value)}
              style={{ flex: 1, minWidth: 0, padding: '4px 8px', fontSize: 11.5, borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-input)', color: 'var(--text-primary)' }}
            />
            <button type="button" className="small-btn" disabled={!customRepo.trim() || !!downloadingRepo} onClick={() => handleDownloadModel(customRepo)}>
              <Plus size={11} /> Pull
            </button>
          </div>
        </div>
      )}

      {error && <div className="local-error"><AlertTriangle size={11} /> {error}</div>}
    </div>
  )
}

export default LocalDiffusionPanel
