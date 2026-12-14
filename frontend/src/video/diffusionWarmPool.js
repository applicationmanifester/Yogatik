/**
 * Warm pool for Yogatik's built-in local diffusion backend (AnimateDiff/Wan/LTX-2/SVD).
 *
 * Problem: every video_render call re-probed the local engine
 * (localDiffusionStatus), which reloads model inventory and can take
 * 2–10 s even when nothing changed. On a GTX 1650 Max-Q with 4 GB VRAM,
 * repeated probing also risks thrashing.
 *
 * Solution: probe once per session, cache the result, and reuse it
 * across renders.
 *
 * TTL: the cached backend is considered stale after
 * WARM_POOL_TTL_MS (default 5 minutes) and is re-probed on next use.
 * A render can explicitly invalidate (e.g. after installing a new model).
 */

import {
  isDesktopWithLocalDiffusion,
  localDiffusionStatus,
  startLocalDiffusion,
} from '../localDiffusion'

const WARM_POOL_TTL_MS = 5 * 60 * 1000 // 5 minutes

let _warm = null // { backend, probedAt, ttlMs }

/** Backend shape returned to callers. */
export class DiffusionBackend {
  constructor({ kind, ready, model, status }) {
    this.kind = kind // 'builtin' | null
    this.ready = ready // boolean
    this.model = model // string | null
    this.status = status // raw probe result
  }
}

/** Probe the built-in local backend and return it if ready. */
async function probeBestBackend() {
  const hasBuiltin = isDesktopWithLocalDiffusion()

  let builtinStatus = null
  if (hasBuiltin) {
    try { builtinStatus = await localDiffusionStatus() } catch { builtinStatus = null }
    if (builtinStatus && !builtinStatus.running && builtinStatus.runtimeReady) {
      try {
        await startLocalDiffusion()
        builtinStatus = await localDiffusionStatus()
      } catch { /* ignore auto-start failure; caller will handle */ }
    }
  }

  // Prefer builtin (Yogatik Local Diffusion / AnimateDiff) because it
  // ships with the app and needs no separate install.
  if (hasBuiltin && builtinStatus && (builtinStatus.runtimeReady || builtinStatus.running)) {
    const model = (builtinStatus.diffusersModels || []).find(m =>
      /animate|svd|wan|ltx/i.test(m)
    ) || (builtinStatus.videoModels || []).find(Boolean) || null
    return new DiffusionBackend({
      kind: 'builtin',
      ready: true,
      model,
      status: builtinStatus,
    })
  }

  // Neither is ready. Return what we probed so the caller can report why.
  return new DiffusionBackend({
    kind: null,
    ready: false,
    model: null,
    status: { builtin: builtinStatus },
  })
}

/**
 * Acquire a warm diffusion backend. Probes at most once per TTL window.
 * Returns { backend, wasWarmed } where wasWarmed is true if a fresh
 * probe was performed (first call or TTL expired).
 */
export async function acquireDiffusionBackend() {
  const now = Date.now()
  if (_warm && _warm.backend?.ready && now - _warm.probedAt < _warm.ttlMs) {
    return { backend: _warm.backend, wasWarmed: false }
  }

  const backend = await probeBestBackend()
  if (backend.ready) {
    _warm = { backend, probedAt: now, ttlMs: WARM_POOL_TTL_MS }
  } else {
    _warm = null
  }
  return { backend, wasWarmed: true }
}

/** Invalidate the warm pool so the next acquire re-probes. Call this
 * after installing/starting a new model or changing provider config. */
export function invalidateDiffusionBackend() {
  _warm = null
}

/** Get the currently cached backend without probing. Returns null if
 * the pool is cold or expired. */
export function getCachedDiffusionBackend() {
  if (!_warm) return null
  const now = Date.now()
  if (now - _warm.probedAt >= _warm.ttlMs) return null
  return _warm.backend
}

/** Mark the warm backend as ready and optionally start the builtin
 * runtime if it isn't already. Returns the (possibly updated) backend. */
export async function ensureDiffusionReady(backend) {
  if (!backend || !backend.ready) return backend

  if (backend.kind === 'builtin') {
    const status = backend.status || {}
    if (!status.running && status.runtimeReady) {
      try { await startLocalDiffusion() } catch { /* best effort */ }
    }
  }

  return backend
}

/** Reset the pool entirely (testing or config change). */
export function resetDiffusionWarmPool() {
  _warm = null
}

export { WARM_POOL_TTL_MS }
