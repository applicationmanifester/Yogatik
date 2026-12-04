// ============================================================================
// Yogatik Animation Studio — Camera Controls
// Zoom, pan, shake, and viewport transforms for cinematic animation
// ============================================================================

/**
 * Camera represents a virtual viewport over the animation canvas.
 * Supports zoom, pan, shake, and smooth transitions via keyframes.
 */
export class Camera {
  constructor({ width = 1280, height = 720 } = {}) {
    this.width = width;
    this.height = height;
    this.x = 0;
    this.y = 0;
    this.scale = 1;
    this.rotation = 0;
    this.shakeIntensity = 0;
    this.shakeDuration = 0;
    this.shakeElapsed = 0;

    // Keyframe-based animation
    this.keyframes = []; // [{ time, value: {x, y, scale, rotation} }]
    this.isAnimated = false;
  }

  /**
   * Set keyframes for camera movement.
   */
  setKeyframes(keyframes) {
    this.keyframes = [...keyframes].sort((a, b) => a.time - b.time);
    this.isAnimated = this.keyframes.length > 0;
  }

  /**
   * Add a camera keyframe at a specific time.
   */
  addKeyframe(time, { x, y, scale, rotation } = {}) {
    this.keyframes.push({
      time,
      value: {
        x: x ?? this.x,
        y: y ?? this.y,
        scale: scale ?? this.scale,
        rotation: rotation ?? this.rotation,
      },
    });
    this.keyframes.sort((a, b) => a.time - b.time);
    this.isAnimated = true;
  }

  /**
   * Sample camera state at a given time (linear interpolation between keyframes).
   */
  sample(time) {
    let cx = this.x;
    let cy = this.y;
    let cs = this.scale;
    let cr = this.rotation;

    if (this.isAnimated && this.keyframes.length > 0) {
      if (time <= this.keyframes[0].time) {
        const first = this.keyframes[0];
        cx = first.value.x;
        cy = first.value.y;
        cs = first.value.scale ?? cs;
        cr = first.value.rotation ?? cr;
      } else if (time >= this.keyframes[this.keyframes.length - 1].time) {
        const last = this.keyframes[this.keyframes.length - 1];
        cx = last.value.x;
        cy = last.value.y;
        cs = last.value.scale ?? cs;
        cr = last.value.rotation ?? cr;
      } else {
        for (let i = 0; i < this.keyframes.length - 1; i++) {
          const k0 = this.keyframes[i];
          const k1 = this.keyframes[i + 1];
          if (time >= k0.time && time <= k1.time) {
            const segDur = k1.time - k0.time;
            const segT = segDur === 0 ? 0 : (time - k0.time) / segDur;
            cx = k0.value.x + (k1.value.x - k0.value.x) * segT;
            cy = k0.value.y + (k1.value.y - k0.value.y) * segT;
            cs =
              (k0.value.scale ?? cs) +
              ((k1.value.scale ?? cs) - (k0.value.scale ?? cs)) * segT;
            cr =
              (k0.value.rotation ?? cr) +
              ((k1.value.rotation ?? cr) - (k0.value.rotation ?? cr)) * segT;
            break;
          }
        }
      }
    }

    return { x: cx, y: cy, scale: cs, rotation: cr };
  }

  /**
   * Apply camera transform to a canvas context.
   * Returns the sampled camera state for the caller to use in rendering.
   */
  apply(ctx, time) {
    const state = this.sample(time);
    const centerX = this.width / 2;
    const centerY = this.height / 2;

    ctx.save();
    ctx.translate(centerX, centerY);
    ctx.rotate((state.rotation * Math.PI) / 180);
    ctx.scale(state.scale, state.scale);
    ctx.translate(-centerX - state.x, -centerY - state.y);

    // Apply shake offset
    if (this.shakeIntensity > 0 && this.shakeElapsed < this.shakeDuration) {
      const shakeX = (Math.random() - 0.5) * this.shakeIntensity * 2;
      const shakeY = (Math.random() - 0.5) * this.shakeIntensity * 2;
      ctx.translate(shakeX, shakeY);
    }

    return state;
  }

  /**
   * Restore context after camera transform.
   */
  restore(ctx) {
    ctx.restore();
  }

  /**
   * Trigger camera shake.
   */
  shake(intensity, duration) {
    this.shakeIntensity = intensity;
    this.shakeDuration = duration;
    this.shakeElapsed = 0;
  }

  /**
   * Reset camera to identity.
   */
  reset() {
    this.x = 0;
    this.y = 0;
    this.scale = 1;
    this.rotation = 0;
    this.shakeIntensity = 0;
    this.shakeDuration = 0;
    this.shakeElapsed = 0;
    this.keyframes = [];
    this.isAnimated = false;
  }
}

/**
 * Camera preset animations for common cinematic moves.
 * Each returns a keyframe array: [{ time, value: {x, y, scale, rotation} }]
 */
export const CAMERA_PRESETS = {
  zoomIn: (duration = 3, targetScale = 2) => [
    { time: 0, value: { x: 0, y: 0, scale: 1, rotation: 0 } },
    { time: duration, value: { x: 0, y: 0, scale: targetScale, rotation: 0 } },
  ],
};
