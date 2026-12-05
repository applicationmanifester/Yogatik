import React, { useState, useEffect, useCallback } from 'react'
import { Cpu, FolderOpen, Play, CheckCircle2, AlertTriangle, RefreshCw, ExternalLink } from 'lucide-react'
import { comfyStatus, setComfyRoot, startComfy, isDesktopWithComfy } from '../comfy'

/**
 * Local generation status card. Desktop-only — renders nothing on web. Mirrors LocalModelPanel's
 * consent-first, probe-only-on-mount shape (no auto-download, no auto-spawn
 * without a folder the user picked).
 */
export function ComfyPanel() {
  const [status, setStatus] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    const s = await comfyStatus()
    setStatus(s)
    return s
  }, [])

  useEffect(() => {
    if (!isDesktopWithComfy()) return
    refresh()
  }, [refresh])

  if (!isDesktopWithComfy()) return null

  const pickFolder = async () => {
    const d = window.__YOGATIK_DIALOG__
    if (!d) return
    setBusy(true); setError('')
    try {
      const picked = await d.pickFolder({ title: 'Select your ComfyUI folder' })
      if (!picked?.success) return
      const r = await setComfyRoot(picked.path)
      if (!r.ok) { setError(r.error || 'That folder does not look like a ComfyUI install.'); return }
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const start = async () => {
    setBusy(true); setError('')
    try {
      const r = await startComfy()
      if (!r.ok) { setError(r.error || 'Could not start ComfyUI.'); return }
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const openComfy = async () => {
    try { await window.__YOGATIK_DESKTOP__?.openExternal(`http://127.0.0.1:${status?.port || 8188}`) }
    catch (e) { setError(e?.message || 'Could not open the ComfyUI page.') }
  }

  const s = status
  const checkpointCount = (s?.checkpoints?.length || 0) + (s?.svdCheckpoints?.length || 0)
  const videoModels = s?.videoModels || {}
  const diffusionModels = videoModels.diffusionModels || []
  const hasWanModel = diffusionModels.some(name => /wan.*t2v|t2v.*wan/i.test(name))
  const hasWanEncoder = (videoModels.clipModels || []).some(name => /umt5.*(?:fp8|scaled)/i.test(name))
  const hasWanVae = (videoModels.vaes || []).some(name => /wan.*vae/i.test(name))
  const hasHunyuanTextModel = diffusionModels.some(name => /hunyuan.*(?:1[._]?5|15).*t2v|hunyuan.*t2v|t2v.*hunyuan/i.test(name))
  const hasHunyuanAssets = (videoModels.textEncoders1 || []).length && (videoModels.textEncoders2 || []).length && (videoModels.vaes || []).some(name => /hunyuan.*video.*vae|hunyuanvideo15.*vae/i.test(name))
  const hasAnyVideoModel = diffusionModels.length > 0
  const hasSvdVideoModel = (s?.svdCheckpoints || []).length > 0
  const hasReferenceVideoModel = videoModels.hasHunyuan15ImageToVideo &&
    videoModels.hasClipVisionEncode && videoModels.clipVisionModels?.length &&
    diffusionModels.some(name => /hunyuan.*(?:1[._]?5|15).*i2v/i.test(name))
  const textVideoReady = !!s?.running &&
    (videoModels.hasHunyuanLatent || videoModels.hasHunyuan15Latent) &&
    videoModels.hasVideoSave && videoModels.hasCreateVideo &&
    ((hasWanModel && hasWanEncoder && hasWanVae) || (hasHunyuanTextModel && hasHunyuanAssets) || hasReferenceVideoModel)
  const activeVideoModel = diffusionModels.find(name => /wan.*t2v|t2v.*wan/i.test(name)) || diffusionModels.find(name => /hunyuan.*(?:t2v|i2v)|(?:t2v|i2v).*hunyuan/i.test(name))
  const hasRecognizedVideoModel = hasWanModel || hasHunyuanTextModel || hasReferenceVideoModel
  const lowVram = Number.isFinite(s?.runtime?.vramTotal) && s.runtime.vramTotal > 0 && s.runtime.vramTotal < 8 * 1024 ** 3

  return (
    <div className="local-panel">
      <div className="local-head">
        <Cpu size={13} /> ComfyUI video connection
        {s?.running && <span className="local-badge ready"><CheckCircle2 size={11} /> connected</span>}
        {!s?.running && s?.root && <span className="local-badge">configured</span>}
        {!s?.running && !s?.root && <span className="local-badge">not connected</span>}
      </div>

      <p className="local-note">
        Yogatik connects to the ComfyUI API at <code>127.0.0.1:{s?.port || 8188}</code> from the desktop app.
        Start Comfy Desktop and keep its server running. No API key is needed.
        {!s?.running && !s?.root && <> The server is not responding yet; open Comfy Desktop, wait for it to finish starting, then re-check.</>}
      </p>

      {s?.root && (
        <p className="local-note" style={{ opacity: 0.8, wordBreak: 'break-all' }}>
          Folder: <code>{s.root}</code>
        </p>
      )}

      {s?.running && (
        <p className="local-note">
          {s.runtime?.version ? `ComfyUI ${s.runtime.version}. ` : ''}
          {s.runtime?.gpu ? `${s.runtime.gpu}${s.runtime.vramTotal ? ` · ${(s.runtime.vramTotal / 1024 ** 3).toFixed(1)} GB VRAM` : ''}. ` : ''}
          {s.capabilitiesError
            ? `Connected, but Yogatik could not inspect ComfyUI's available nodes and model files: ${s.capabilitiesError}`
            : textVideoReady
            ? `Prompt-to-video ready with ${activeVideoModel}.`
            : hasRecognizedVideoModel
              ? `A supported model family is present, but one or more required weights are missing.${hasWanModel ? ` Wan requires a UMT5 encoder and Wan VAE${!hasWanEncoder ? ' (UMT5 not found)' : ''}${!hasWanVae ? ' (Wan VAE not found)' : ''}.` : ' Check the matching text encoders and Hunyuan VAE.'}`
              : hasAnyVideoModel
                ? 'Video model files are present, but Yogatik’s built-in prompt-to-video graph does not recognize this model family. Use an API-format workflow with the comfy_workflow tool.'
                : hasSvdVideoModel
                  ? `Image-to-video is available with an input image using ${s.svdCheckpoints[0]}; no prompt-to-video diffusion model is installed.`
                  : 'Connected, but no video diffusion model files are installed. Core video nodes alone cannot generate video.'}{' '}
          {checkpointCount
            ? `${s.checkpoints.length} image checkpoint${s.checkpoints.length === 1 ? '' : 's'}, ${s.svdCheckpoints.length} image-to-video checkpoint${s.svdCheckpoints.length === 1 ? '' : 's'}.`
            : 'No image checkpoints detected.'}
          {!s.capabilitiesError && lowVram && ` This GPU has under 8 GB VRAM; native video may require quantized/offloaded weights and can be very slow. ${hasWanModel && s.runtime?.vramTotal < 8 * 1024 ** 3 ? 'The official Wan 2.1 1.3B workflow recommends about 8 GB VRAM.' : ''}`}
        </p>
      )}

      {s?.running && !hasWanModel && !hasHunyuanTextModel && !hasReferenceVideoModel && !hasSvdVideoModel && !s.capabilitiesError && (
        <div className="local-note" style={{ marginTop: 8, padding: 9, borderRadius: 8, background: 'var(--surface-subtle, rgba(120,130,150,.08))' }}>
          <strong>Built-in Wan video model setup</strong>
          <div style={{ marginTop: 5 }}>For the built-in Wan 2.1 text-to-video workflow, place:</div>
          <div><code>wan2.1_t2v_1.3B_fp16.safetensors</code> in <code>ComfyUI/models/diffusion_models</code></div>
          <div><code>umt5_xxl_fp8_e4m3fn_scaled.safetensors</code> in <code>ComfyUI/models/text_encoders</code></div>
          <div><code>wan_2.1_vae.safetensors</code> in <code>ComfyUI/models/vae</code></div>
          <div style={{ marginTop: 5 }}>Then refresh this status card. The currently detected GPU has {s.runtime?.vramTotal ? `${(s.runtime.vramTotal / 1024 ** 3).toFixed(1)} GB VRAM` : 'limited VRAM'}; the full precision model may need a quantized or offloaded setup.</div>
        </div>
      )}

      <div className="local-actions">
        <button className="small-btn" onClick={pickFolder} disabled={busy} title="For a standalone ComfyUI checkout; Comfy Desktop does not need a folder configured here.">
          <FolderOpen size={12} /> {s?.root ? 'Change folder' : 'Configure manual install'}
        </button>
        {s?.root && !s?.running && (
          <button className="small-btn btn-primary" onClick={start} disabled={busy}>
            <Play size={12} /> Start ComfyUI
          </button>
        )}
        {s?.running && (
          <button className="small-btn" onClick={openComfy} title="Open ComfyUI in your browser">
            <ExternalLink size={12} /> Open ComfyUI
          </button>
        )}
        <button className="small-btn" onClick={refresh} disabled={busy} title="Re-check status">
          <RefreshCw size={12} />
        </button>
      </div>

      {error && <div className="local-error"><AlertTriangle size={11} /> {error}</div>}
    </div>
  )
}
