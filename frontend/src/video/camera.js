/**
 * Virtual Camera System for Yogatik video rendering.
 *
 * Provides cinematic camera movement (pan, zoom, rotate) with keyframe
 * interpolation. Applied as a CSS-style transform matrix before each frame
 * is painted, so all scene content moves together under camera control.
 *
 * Usage:
 *   const cam = new Camera({ x: 0, y: 0, zoom: 1, rotation: 0 });
 *   cam.addKeyframe({ t: 0, x: 0, y: 0, zoom: 1 });
 *   cam.addKeyframe({ t: 1, x: 200, y: -100, zoom: 1.5 });
 *   cam.apply(ctx, W, H);   // call at start of each frame draw
 */

import { ease } from './timeline';

const lerp = (a, b, t) => a + (b - a) * t;

/** Ease function lookup matching timeline's ease object shape. */
const EASE_FNS = {
  linear: t => t,
  inOut: (t) => t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2,
  in: t => t * t,
  out: t => 1 - Math.pow(1 - t, 2),
  bounce: (t) => {
    const n1 = 7.5625;
    const d1 = 2.75;
    if (t < 1 / d1) return n1 * t * t;
    if (t < 2 / d1) return n1 * (t -= 1.5 / d1) * t + 0.75;
    if (t < 2.5 / d1) return n1 * (t -= 2.25 / d1) * t + 0.9375;
    return n1 * (t -= 2.625 / d1) * t + 0.984375;
  },
};

/** Clamp a value between lo and hi. */
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * Interpolate between two camera keyframe states.
 */
function interpCamState(a, b, u, easeName) {
  const easeFn = EASE_FNS[easeName] || EASE_FNS.inOut;
  const e = easeFn(u);
  return {
    x: lerp(a.x ?? 0, b.x ?? 0, e),
    y: lerp(a.y ?? 0, b.y ?? 0, e),
    zoom: lerp(a.zoom ?? 1, b.zoom ?? 1, e),
    rotation: lerp(a.rotation ?? 0, b.rotation ?? 0, e),
  };
}

/**
 * Virtual camera with keyframable position, zoom and rotation.
 */
export class Camera {
  constructor({ x = 0, y = 0, zoom = 1, rotation = 0 } = {}) {
    this.x = x;
    this.y = y;
    this.zoom = zoom;
    this.rotation = rotation;
    this.keyframes = [];
    this.enabled = true;
  }

  /** Add a camera keyframe at normalized time t (0..1). */
  addKeyframe({ t = 0, x = this.x, y = this.y, zoom = this.zoom,
                rotation = this.rotation, ease = 'inOut' } = {}) {
    this.keyframes.push({ t: clamp(t, 0, 1), x, y, zoom, rotation, ease });
    this.keyframes.sort((a, b) => a.t - b.t);
    return this;
  }

  /** Get interpolated camera state at normalized time t (0..1). */
  getState(t) {
    const kfs = this.keyframes;
    if (!kfs.length) return { x: this.x, y: this.y, zoom: this.zoom, rotation: this.rotation };
    const tc = clamp(t, 0, 1);

    // Before first keyframe
    if (tc <= kfs[0].t) {
      const k = kfs[0];
      return { x: k.x ?? this.x, y: k.y ?? this.y, zoom: k.zoom ?? this.zoom,
               rotation: k.rotation ?? this.rotation };
    }

    // After last keyframe
    if (tc >= kfs[kfs.length - 1].t) {
      const k = kfs[kfs.length - 1];
      return { x: k.x ?? this.x, y: k.y ?? this.y, zoom: k.zoom ?? this.zoom,
               rotation: k.rotation ?? this.rotation };
    }

    // Find segment
    let i = 0;
    while (i < kfs.length - 2 && tc > kfs[i + 1].t) i++;

    const a = kfs[i];
    const b = kfs[i + 1];
    const span = Math.max(1e-6, b.t - a.t);
    const u = clamp((tc - a.t) / span, 0, 1);

    return interpCamState(a, b, u, a.ease);
  }

  /** Apply camera transform to canvas context.
   * Camera orbits around the center of the canvas by default.
   */
  apply(ctx, W, H, state = null) {
    if (!this.enabled) return;
    const s = state ?? this.getState(0);
    const cx = W / 2;
    const cy = H / 2;

    // Translate to center, apply rotation & zoom around center,
    // then translate by camera position (inverted).
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(s.rotation);
    ctx.scale(s.zoom, s.zoom);
    ctx.translate(-(s.x ?? this.x) - cx, -(s.y ?? this.y) - cy);
  }

  /** Restore canvas state after camera.apply(). */
  restore(ctx) {
    ctx.restore();
  }
}

/**
 * Create a Camera from a scene spec's camera field.
 * @param {object} camSpec { enabled?, x?, y?, zoom?, rotation?, keyframes? }
 */
export function createCameraFromSpec(camSpec = {}) {
  const cam = new Camera({
    x: camSpec.x ?? 0,
    y: camSpec.y ?? 0,
    zoom: camSpec.zoom ?? 1,
    rotation: camSpec.rotation ?? 0,
    enabled: camSpec.enabled !== false,
  });
  if (Array.isArray(camSpec.keyframes)) {
    for (const kf of camSpec.keyframes) {
      cam.addKeyframe(kf);
    }
  }
  return cam;
}
export {};