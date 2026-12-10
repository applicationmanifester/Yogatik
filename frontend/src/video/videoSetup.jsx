/**
 * First-run video stack setup wizard.
 *
 * Auto-detects a fresh install (no models dir, no venv, no TTS cache) and
 * walks the user through a single consented install of everything needed to
 * generate video locally:
 *
 *   1. PyTorch + Diffusers runtime (~2 GB)
 *   2. AnimateDiff v1.5 motion model (~1.8 GB)
 *   3. Kokoro narrator voice (~90 MB)
 *   4. Local diffusion daemon startup
 *
 * Once complete, the result is cached in localStorage under
 * `yogatik.videoSetupComplete` and survives app reinstalls (userData
 * persists). Subsequent launches load the existing stack automatically.
 *
 * Desktop-only — web builds skip this entirely.
 *
 * Progress steps are persisted per-step in `yogatik.videoSetupSteps`, so if
 * the user closes the app mid-install or a step fails, the next launch
 * resumes from the last completed step instead of starting over.
 */

import React, { useState, useEffect, useCallback } from 'react'
import { Film } from 'lucide-react'
import {
  installLocalDiffusionRuntime,
  downloadLocalDiffusionModel,
  startLocalDiffusion,
  localDiffusionStatus,
  isDesktopWithLocalDiffusion,
  onLocalDiffusionProgress,
} from '../localDiffusion'
import { loadNarrator, narratorCached } from './speech'
import { grantConsent, hasConsent } from '../downloadConsent'
import {
  assertVideoSetupStepSucceeded,
  getVideoSetupProgressRatio,
} from './videoSetupHelpers'

const SETUP_KEY = 'yogatik.videoSetupComplete'
const STEPS_KEY = 'yogatik.videoSetupSteps'

// PyTorch runtime ~2 GB + AnimateDiff adapter ~1.8 GB + Kokoro ~90 MB
const VIDEO_STACK_SIZE_MB = 3000

// VRAM thresholds for model selection
const MODEL_PRESETS = [
  { id: 'wan2.1-t2v-1.3b', name: 'Wan 2.1 T2V 1.3B', minVramGb: 8, sizeHint: '~6.5 GB', repo: 'Wan-AI/Wan2.1-T2V-1.3B-Diffusers' },
  { id: 'svd-xt-img2vid', name: 'Stable Video Diffusion XT', minVramGb: 6, sizeHint: '~9.5 GB', repo: 'stabilityai/stable-video-diffusion-img2vid-xt' },
  { id: 'animatediff-sd15', name: 'AnimateDiff v1.5', minVramGb: 4, sizeHint: '~1.8 GB', repo: 'guoyww/animatediff-motion-adapter-v1-5-3' },
]

const STEPS = [
  { id: 'consent', label: 'Consent' },
  { id: 'runtime', label: 'Runtime' },
  { id: 'model', label: 'Model' },
  { id: 'daemon', label: 'Daemon' },
  { id: 'voice', label: 'Voice' },
  { id: 'done', label: 'Done' },
]

const STEP_TITLES = {
  consent: 'Install local video stack?',
  runtime: 'Installing PyTorch + Diffusers runtime…',
  model: 'Downloading video model…',
  daemon: 'Starting local diffusion server…',
  voice: 'Pre-warming Kokoro narrator…',
  done: 'Video stack ready',
}

function readSteps() {
  try {
    const raw = localStorage.getItem(STEPS_KEY)
    return raw ? JSON.parse(raw) : {}
  } catch { return {} }
}
function writeSteps(map) {
  try { localStorage.setItem(STEPS_KEY, JSON.stringify(map)) } catch { /* private mode */ }
}
function stepDone(stepId) {
  return readSteps()[stepId] === true
}
function markStepDone(stepId) {
  writeSteps({ ...readSteps(), [stepId]: true })
}

export function VideoSetup({ onComplete, onReset }) {
  const [stepIndex, setStepIndex] = useState(0)
  const [stepProgress, setStepProgress] = useState(0)
  const [stepText, setStepText] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [skipped, setSkipped] = useState(false)
  const [status, setStatus] = useState(null)
  const [selectedModel, setSelectedModel] = useState(null)

  const currentStep = STEPS[stepIndex]

  // ── Detect first run ──
  useEffect(() => {
    const check = async () => {
      const done = localStorage.getItem(SETUP_KEY) === 'true'
      if (done && !onReset) {
        onComplete()
        return
      }
      if (!isDesktopWithLocalDiffusion()) {
        // Web build — nothing to install
        onComplete()
        return
      }
      try {
        const st = await localDiffusionStatus()
        setStatus(st)

        // Pick the best model for detected VRAM
        const vramGb = Number((st?.vramTotal || 0) / (1024 ** 3)).toFixed(1)
        const best = MODEL_PRESETS.find(m => Number(vramGb) >= m.minVramGb) || MODEL_PRESETS[MODEL_PRESETS.length - 1]
        setSelectedModel(best)

        // If runtime + model already present, skip ahead
        if (st?.runtimeReady && st?.models?.video_models?.some(m => m?.name?.includes(selectedModel.id))) {
          markStepDone('runtime')
          markStepDone('model')
        } else if (st?.runtimeReady) {
          markStepDone('runtime')
        }
      } catch { /* status probe is best-effort */ }
    }
    check()
  }, [onComplete, onReset, selectedModel?.id])

  // ── Advance through steps ──
  const nextStep = useCallback(async () => {
    if (stepIndex >= STEPS.length - 1) {
      localStorage.setItem(SETUP_KEY, 'true')
      setBusy(false)
      onComplete()
      return
    }

    setBusy(true)
    setError(null)

    try {
      const next = STEPS[stepIndex + 1]

      switch (next.id) {
        case 'consent': {
          const alreadyConsented = hasConsent('video_stack')
          if (!alreadyConsented) {
            const granted = await window.confirm(
              `Local video stack needs a one-time on-device model download (~${VIDEO_STACK_SIZE_MB} MB). ` +
              `This may use significant data on metered connections. Download now?`
            )
            if (!granted) {
              setSkipped(true)
              setBusy(false)
              onComplete()
              return
            }
            grantConsent('video_stack')
          }
          setStepIndex(stepIndex + 1)
          break
        }

        case 'runtime': {
          if (stepDone('runtime')) {
            setStepIndex(stepIndex + 1)
            break
          }
          setStepText('Installing PyTorch + Diffusers runtime…')
          const unsubscribe = onLocalDiffusionProgress((p) => {
            const ratio = getVideoSetupProgressRatio(p)
            if (ratio !== null) setStepProgress(ratio)
            if (p?.text) setStepText(p.text)
          })
          try {
            const res = await installLocalDiffusionRuntime()
            assertVideoSetupStepSucceeded(res, 'Runtime install failed')
            markStepDone('runtime')
            setStepIndex(stepIndex + 1)
          } finally {
            unsubscribe()
          }
          break
        }

        case 'model': {
          if (stepDone('model')) {
            setStepIndex(stepIndex + 1)
            break
          }
          const model = selectedModel || MODEL_PRESETS[MODEL_PRESETS.length - 1]
          setStepText(`Downloading ${model.name} (${model.sizeHint})…`)
          const unsubscribe = onLocalDiffusionProgress((p) => {
            const ratio = getVideoSetupProgressRatio(p)
            if (ratio !== null) setStepProgress(ratio)
            if (p?.text) setStepText(p.text)
          })
          try {
            const res = await downloadLocalDiffusionModel(model.repo)
            assertVideoSetupStepSucceeded(res, 'Model download failed')
            markStepDone('model')
            setStepIndex(stepIndex + 1)
          } finally {
            unsubscribe()
          }
          break
        }

        case 'daemon': {
          setStepText('Starting local diffusion daemon…')
          const res = await startLocalDiffusion()
          assertVideoSetupStepSucceeded(res, 'Daemon start failed')
          setStepIndex(stepIndex + 1)
          break
        }

        case 'voice': {
          if (narratorCached()) {
            setStepIndex(stepIndex + 1)
            break
          }
          setStepText('Pre-warming Kokoro narrator (~90 MB)…')
          await loadNarrator((p) => setStepProgress(p))
          setStepIndex(stepIndex + 1)
          break
        }

        case 'done': {
          localStorage.setItem(SETUP_KEY, 'true')
          setBusy(false)
          onComplete()
          return
        }
      }

      setBusy(false)
    } catch (e) {
      setError(e.message)
      setBusy(false)
    }
  }, [stepIndex, onComplete, selectedModel])

  // Auto-advance non-consent steps
  useEffect(() => {
    if (busy || error || skipped) return
    if (currentStep.id !== 'consent' && currentStep.id !== 'done') {
      const t = setTimeout(() => nextStep(), 300)
      return () => clearTimeout(t)
    }
  }, [currentStep, busy, error, skipped, nextStep])

  // ── Re-run setup ──
  const resetSetup = useCallback(() => {
    localStorage.removeItem(SETUP_KEY)
    localStorage.removeItem(STEPS_KEY)
    setStepIndex(0)
    setStepProgress(0)
    setStepText('')
    setError(null)
    setBusy(false)
    setSkipped(false)
    onReset?.()
  }, [onReset])

  if (skipped) {
    onComplete?.()
    return null
  }

  if (currentStep.id === 'done') {
    localStorage.setItem(SETUP_KEY, 'true')
    onComplete?.()
    return null
  }

  const isConsent = currentStep.id === 'consent'
  const canRetry = error && !busy

  return (
    <div className="video-setup-overlay" style={{
      position: 'fixed', inset: 0, zIndex: 9999,
      background: 'rgba(8, 10, 15, 0.8)', color: '#fff',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      backdropFilter: 'blur(4px)',
    }}>
      <div style={{
        background: '#0b1120', border: '1px solid #1e293b', borderRadius: 16,
        padding: 40, maxWidth: 560, width: '92%', maxHeight: '90vh',
        overflowY: 'auto',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 24 }}>
          <Film size={22} style={{ color: '#f59e0b' }} />
          <h2 style={{ margin: 0, fontSize: 20, letterSpacing: -0.5 }}>Local Video Stack</h2>
          {onReset && (
            <button onClick={resetSetup} style={{
              background: 'transparent', color: '#64748b', border: '1px solid #334155',
              padding: '4px 10px', borderRadius: 6, cursor: 'pointer', fontSize: 12, marginLeft: 'auto',
            }}>Re-run</button>
          )}
        </div>

        {isConsent ? (
          <>
            <p style={{ marginBottom: 20, lineHeight: 1.55, color: '#cbd5e1', fontSize: 14 }}>
              Yogatik can generate video entirely on this device — no API key, no cloud, nothing
              sent anywhere. This one-time setup installs:
            </p>
            <ul style={{ marginBottom: 20, color: '#94a3b8', lineHeight: 1.7, fontSize: 13, paddingLeft: 20 }}>
              <li style={{ marginBottom: 6 }}>PyTorch + Diffusers runtime (~2 GB)</li>
              {selectedModel && (
                <li style={{ marginBottom: 6 }}>
                  {selectedModel.name} video model ({selectedModel.sizeHint})
                </li>
              )}
              <li style={{ marginBottom: 6 }}>Kokoro narrator voice (~90 MB)</li>
              <li><strong>Total: ~{VIDEO_STACK_SIZE_MB / 1000} GB</strong> (one-time download)</li>
            </ul>
            {selectedModel && (
              <p style={{ fontSize: 12, color: '#94a3b8', marginBottom: 24 }}>
                Selected for your GPU: {selectedModel.name}{selectedModel.minVramGb > 0 ? ` (needs ${selectedModel.minVramGb} GB VRAM)` : ''}.
              </p>
            )}
            <p style={{ fontSize: 12, color: '#64748b', marginBottom: 24 }}>
              Models are cached in your app data folder and survive reinstalls — you only do this once.
            </p>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button onClick={() => { setSkipped(true); onComplete?.() }} style={{
                background: 'transparent', color: '#64748b', border: '1px solid #334155',
                padding: '8px 16px', borderRadius: 8, cursor: 'pointer', fontSize: 13,
              }}>
                Skip
              </button>
              <button onClick={nextStep} style={{
                background: '#f59e0b', color: '#000', border: 'none',
                padding: '8px 18px', borderRadius: 8, cursor: 'pointer', fontSize: 13, fontWeight: 600,
              }}>
                Install
              </button>
            </div>
          </>
        ) : (
          <>
            {status && (
              <div style={{ marginBottom: 16, fontSize: 12, color: '#64748b' }}>
                {status.running ? 'Daemon already running' : status.runtimeReady ? 'Runtime ready, daemon stopped' : 'Not yet installed'}
                {status.vramTotal && ` · ${(status.vramTotal / (1024 ** 3)).toFixed(1)} GB VRAM`}
              </div>
            )}
            <div style={{ marginBottom: 20 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, fontSize: 11, color: '#64748b' }}>
                <span>{currentStep.label}</span>
                <span>{stepIndex + 1} of {STEPS.length - 1}</span>
              </div>
              <div style={{
                height: 6, background: '#1e293b', borderRadius: 3, overflow: 'hidden',
              }}>
                <div style={{
                  height: '100%', width: `${Math.round(stepProgress * 100)}%`,
                  background: '#f59e0b', transition: 'width 0.3s ease',
                }} />
              </div>
            </div>
            <p style={{ marginBottom: 24, fontSize: 13, color: '#94a3b8', lineHeight: 1.4 }}>{stepText || STEP_TITLES[currentStep.id]}</p>

            {error && (
              <div style={{
                background: '#2d1216', border: '1px solid #7f1d1d', color: '#fca5a5',
                padding: 12, borderRadius: 8, fontSize: 13, marginBottom: 16, lineHeight: 1.4,
              }}>
                {error}
                <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
                  {canRetry && (
                    <button onClick={() => { setError(null); setBusy(false); nextStep() }} style={{
                      background: '#f59e0b', color: '#000', border: 'none',
                      padding: '4px 12px', borderRadius: 4, cursor: 'pointer', fontSize: 12,
                    }}>Retry</button>
                  )}
                  <button onClick={() => { setError(null); setBusy(false) }} style={{
                    background: 'transparent', color: '#fca5a5',
                    border: '1px solid #fca5a5', padding: '4px 10px', borderRadius: 4,
                    cursor: 'pointer', fontSize: 12,
                  }}>Dismiss</button>
                </div>
              </div>
            )}

            <div style={{ display: 'flex', gap: 10 }}>
              {busy ? (
                <button onClick={() => setBusy(false)} style={{
                  background: '#1e293b', color: '#94a3b8', border: '1px solid #334155',
                  padding: '8px 18px', borderRadius: 8, cursor: 'pointer', fontSize: 13,
                }}>Cancel</button>
              ) : (
                <button onClick={nextStep} style={{
                  background: '#f59e0b', color: '#000', border: 'none',
                  padding: '8px 18px', borderRadius: 8, cursor: 'pointer', fontSize: 13, fontWeight: 600,
                  disabled: stepIndex === 0,
                }}>{stepIndex === 0 ? 'Install' : 'Next'}</button>
              )}
              <button onClick={() => { setSkipped(true); onComplete?.() }} style={{
                background: 'transparent', color: '#64748b', border: '1px solid #334155',
                padding: '8px 18px', borderRadius: 8, cursor: 'pointer', fontSize: 13,
              }}>Skip</button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
