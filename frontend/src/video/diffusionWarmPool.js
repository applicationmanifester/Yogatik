/**
 * Warm pool for local diffusion backends (Yogatik built-in AnimateDiff/SVD,
 * or user-installed ComfyUI).
 *
 * Problem: every video_render call re-probed the local engine
 * (comfyStatus + localDiffusionStatus), which reloads model inventory
 * and can take 2–10 s even when nothing changed. On a GTX 1650 Max-Q
 * with 4 GB VRAM, repeated probing also risks thrashing.
 *
 * Solution: probe once per session, cache the result, and reuse it
 * across renders. The pool holds a single "warm" backend because a
 * 4 GB card cannot hold two diffusion models simultaneously.
 *
 * TTL: the cached backend is considered stale after
 * WARM_POOL_TTL_MS (default 5 minutes) and is re-probed on next use.
 * A render can explicitly invalidate (e.g. after installing a new model).
 */

import { comfyStatus, isDesktopWithComfy } from '../comfy'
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
    this.kind = kind // 'builtin' | 'comfy' | null
    this.ready = ready // boolean
    this.model = model // string | null
    this.status = status // raw probe result
  }
}

/** Probe both local backends and pick the best available one. */
async function probeBestBackend() {
  const hasBuiltin = isDesktopWithLocalDiffusion()
  const hasComfy = isDesktopWithComfy()

  let builtinStatus = null
  if (hasBuiltin) {
    try { builtinStatus = await localDiffusionStatus() } catch { builtinStatus = null }
  }

  let comfyStatusResult = null
  if (hasComfy) {
    try { comfyStatusResult = await comfyStatus() } catch { comfyStatusResult = null }
  }

  // Prefer builtin (Yogatik Local Diffusion / AnimateDiff) because it
  // ships with the app and needs no separate install.
  if (hasBuiltin && builtinStatus && (builtinStatus.runtimeReady || builtinStatus.running)) {
    const model = (builtinStatus.diffusersModels || []).find(m =>
      /animate|svd|wan/i.test(m)
    ) || (builtinStatus.videoModels || []).find(Boolean) || null
    return new DiffusionBackend({
      kind: 'builtin',
      ready: true,
      model,
      status: builtinStatus,
    })
  }

  // Fall back to ComfyUI if it has video models.
  if (hasComfy && comfyStatusResult && comfyStatusResult.running) {
    const model = (comfyStatusResult.videoModels || []).find(m =>
      /wan|hunyuan|animate|svd/i.test(m)
    ) || (comfyStatusResult.svdCheckpoints || []).find(Boolean) || null
    return new DiffusionBackend({
      kind: 'comfy',
      ready: true,
      model,
      status: comfyStatusResult,
    })
  }

  // Neither is ready. Return what we probed so the caller can report why.
  return new DiffusionBackend({
    kind: null,
    ready: false,
    model: null,
    status: { builtin: builtinStatus, comfy: comfyStatusResult },
  })
}

/**
 * Acquire a warm diffusion backend. Probes at most once per TTL window.
 * Returns { backend, wasWarmed } where wasWarmed is true if a fresh
 * probe was performed (first call or TTL expired).
 */
export async function acquireDiffusionBackend() {
  const now = Date.now()
  if (_warm && now - _warm.probedAt < _warm.ttlMs) {
    return { backend: _warm.backend, wasWarmed: false }
  }

  const backend = await probeBestBackend()
  _warm = { backend, probedAt: now, ttlMs: WARM_POOL_TTL_MS }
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
