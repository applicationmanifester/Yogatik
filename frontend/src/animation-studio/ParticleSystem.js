// ============================================================================
// Yogatik Animation Studio — Particle System
// Physics-based particle effects: fireworks, sparks, dust, snow, confetti
// ============================================================================

/**
 * Create a single particle with physics properties.
 */
export function createParticle({
  x = 0,
  y = 0,
  vx = 0,
  vy = 0,
  life = 1,
  maxLife = 1,
  size = 4,
  color = '#ff6b35',
  gravity = 0.1,
  friction = 0.98,
  type = 'circle', // 'circle', 'square', 'star'
  rotation = 0,
  rotationSpeed = 0,
} = {}) {
  return {
    id: crypto.randomUUID(),
    x,
    y,
    vx,
    vy,
    ax: 0,
    ay: 0,
    life,
    maxLife,
    size,
    color,
    gravity,
    friction,
    type,
    rotation,
    rotationSpeed,
    alpha: 1,
    active: true,
  };
}

/**
 * ParticleSystem manages a pool of particles and updates/render them.
 */
export class ParticleSystem {
  constructor({ maxParticles = 500 } = {}) {
    this.maxParticles = maxParticles;
    this.particles = [];
    this.emitters = [];
    this.globalGravity = 0.1;
    this.globalWind = 0;
  }

  /**
   * Add an emitter that continuously spawns particles.
   */
  addEmitter({
    x = 0,
    y = 0,
    rate = 10, // particles per second
    particleLife = 1,
    particleSize = 4,
    particleColor = '#ff6b35',
    velocityMin = -2,
    velocityMax = 2,
    angleMin = 0,
    angleMax = Math.PI * 2,
    gravity = 0.1,
    type = 'circle',
    burst = false,
    burstCount = 20,
  } = {}) {
    const emitter = {
      id: crypto.randomUUID(),
      x,
      y,
      rate,
      particleLife,
      particleSize,
      particleColor,
      velocityMin,
      velocityMax,
      angleMin,
      angleMax,
      gravity,
      type,
      burst,
      burstCount,
      lastEmit: 0,
      active: true,
    };
    this.emitters.push(emitter);
    return emitter.id;
  }

  /**
   * Remove an emitter by ID.
   */
  removeEmitter(emitterId) {
    this.emitters = this.emitters.filter((e) => e.id !== emitterId);
  }

  /**
   * Emit a burst of particles from an emitter immediately.
   */
  burst(emitterId, count) {
    const emitter = this.emitters.find((e) => e.id === emitterId);
    if (!emitter) return;
    for (let i = 0; i < count; i++) {
      this.spawnFromEmitter(emitter);
    }
  }

  /**
   * Spawn a single particle from an emitter.
   */
  spawnFromEmitter(emitter) {
    const angle =
      emitter.angleMin +
      Math.random() * (emitter.angleMax - emitter.angleMin);
    const speed =
      emitter.velocityMin +
      Math.random() * (emitter.velocityMax - emitter.velocityMin);

    const p = createParticle({
      x: emitter.x,
      y: emitter.y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      life: emitter.particleLife * (0.7 + Math.random() * 0.6),
      maxLife: emitter.particleLife,
      size: emitter.particleSize * (0.7 + Math.random() * 0.6),
      color: emitter.particleColor,
      gravity: emitter.gravity,
      type: emitter.type,
      rotationSpeed: (Math.random() - 0.5) * 0.2,
    });
    this.particles.push(p);
  }

  /**
   * Update all particles and emitters for a time delta (in seconds).
   */
  update(dt) {
    // Handle emitters
    for (const emitter of this.emitters) {
      if (!emitter.active) continue;

      if (emitter.burst) {
        // Burst emitters fire all at once then deactivate
        if (!emitter.bursted) {
          this.burst(emitter.id, emitter.burstCount);
          emitter.bursted = true;
          emitter.active = false;
        }
        continue;
      }

      // Continuous emission based on rate
      const interval = 1 / emitter.rate;
      const now = performance.now();
      if (!emitter.lastEmit) emitter.lastEmit = now;
      while (now - emitter.lastEmit >= interval * 1000) {
        this.spawnFromEmitter(emitter);
        emitter.lastEmit += interval * 1000;
      }
    }

    // Update particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      if (!p.active) {
        this.particles.splice(i, 1);
        continue;
      }

      // Apply forces
      p.vx += this.globalWind + p.ax;
      p.vy += this.globalGravity + p.gravity + p.ay;

      // Apply friction
      p.vx *= p.friction;
      p.vy *= p.friction;

      // Update position
      p.x += p.vx * dt;
      p.y += p.vy * dt;

      // Update rotation
      p.rotation += p.rotationSpeed * dt;

      // Update life and alpha
      p.life -= dt;
      p.alpha = Math.max(0, p.life / p.maxLife);

      if (p.life <= 0) {
        p.active = false;
        this.particles.splice(i, 1);
      }
    }

    // Cap particle count
    if (this.particles.length > this.maxParticles) {
      this.particles.splice(0, this.particles.length - this.maxParticles);
    }
  }

  /**
   * Render all particles to a CanvasRenderingContext2D.
   */
  render(ctx) {
    for (const p of this.particles) {
      if (!p.active || p.alpha <= 0) continue;

      ctx.save();
      ctx.globalAlpha = p.alpha;
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rotation);
      ctx.fillStyle = p.color;

      if (p.type === 'star') {
        this._drawStar(ctx, p.size, p.alpha);
      } else if (p.type === 'square') {
        ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size);
      } else {
        // circle (default)
        ctx.beginPath();
        ctx.arc(0, 0, p.size / 2, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    }
  }

  _drawStar(ctx, size, alpha) {
    const spikes = 5;
    const outerRadius = size / 2;
    const innerRadius = size / 4;
    const rot = Math.PI / 2 * 3;
    const cx = 0;
    const cy = 0;

    ctx.beginPath();
    for (let i = 0; i < spikes; i++) {
      const outerAngle = rot + (i * Math.PI * 2) / spikes;
      const ox = cx + Math.cos(outerAngle) * outerRadius;
      const oy = cy + Math.sin(outerAngle) * outerRadius;
      if (i === 0) ctx.moveTo(ox, oy);
      else ctx.lineTo(ox, oy);

      const innerAngle = rot + ((i + 0.5) * Math.PI * 2) / spikes;
      const ix = cx + Math.cos(innerAngle) * innerRadius;
      const iy = cy + Math.sin(innerAngle) * innerRadius;
      ctx.lineTo(ix, iy);
    }
    ctx.closePath();
    ctx.fill();
  }

  /**
   * Clear all particles.
   */
  clear() {
    this.particles = [];
  }

  /**
   * Get particle count for debugging/display.
   */
  getParticleCount() {
    return this.particles.length;
  }
}

/**
 * Particle effect presets for common use cases.
 */
export const PARTICLE_PRESETS = {
  fireworks: (x, y) => ({
    x, y,
    rate: 0,
    particleLife: 1.5,
    particleSize: 3,
    particleColor: '#ff6b35',
    velocityMin: -8,
    velocityMax: -3,
    angleMin: Math.PI * 1.5,
    angleMax: Math.PI * 2.5,
    gravity: 0.15,
    type: 'circle',
    burst: true,
    burstCount: 40,
  }),
  confetti: (x, y) => ({
    x, y,
    rate: 30,
    particleLife: 3,
    particleSize: 6,
    particleColor: '#f59e0b',
    velocityMin: -3,
    velocityMax: -1,
    angleMin: Math.PI * 1.75,
    angleMax: Math.PI * 2.25,
    gravity: 0.2,
    type: 'square',
    burst: false,
  }),
  snow: (x, y, width) => ({
    x: x + width / 2,
    y: -10,
    rate: 20,
    particleLife: 8,
    particleSize: 3,
    particleColor: '#ffffff',
    velocityMin: -0.5,
    velocityMax: -1.5,
    angleMin: Math.PI * 1.8,
    angleMax: Math.PI * 2.2,
    gravity: 0.05,
    type: 'circle',
    burst: false,
  }),
  sparkles: (x, y) => ({
    x, y,
    rate: 15,
    particleLife: 0.8,
    particleSize: 4,
    particleColor: '#fbbf24',
    velocityMin: -2,
    velocityMax: -1,
    angleMin: Math.PI * 1.75,
    angleMax: Math.PI * 2.25,
    gravity: -0.1, // float upward
    type: 'star',
    burst: false,
  }),
};

export default {
  createParticle,
  ParticleSystem,
  PARTICLE_PRESETS,
};