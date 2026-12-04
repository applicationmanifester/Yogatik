// ============================================================================
// Yogatik Animation Studio — Physics Engine
// Rigid-body dynamics for real-world interactions:
//   • Gravity & wind
//   • Collision detection & resolution (circle-circle, rect-rect, mixed)
//   • Restitution (bounciness) & friction
//   • Floor/wall/ceiling bounds
//   • Static (immovable) vs dynamic bodies
//   • Momentum exchange on impact
// ============================================================================

/**
 * Create a single physics body.
 */
export function createBody({
  id = crypto.randomUUID(),
  x = 0,
  y = 0,
  vx = 0,
  vy = 0,
  mass = 1,
  radius = 20,
  width = 40,
  height = 40,
  type = 'circle',
  restitution = 0.6,
  friction = 0.1,
  isStatic = false,
  color = '#3b82f6',
  name = 'Body',
} = {}) {
  return {
    id,
    x,
    y,
    vx,
    vy,
    ax: 0,
    ay: 0,
    mass,
    radius,
    width,
    height,
    type,
    restitution,
    friction,
    static: !!isStatic,
    color,
    name,
    active: true,
    grounded: false,
    collidingWith: [],
  };
}

/**
 * PhysicsEngine steps bodies forward in time and resolves collisions.
 */
export class PhysicsEngine {
  constructor({
    gravity = 0.5,
    wind = 0,
    floorY = null,
    width = 1280,
    height = 720,
  } = {}) {
    this.gravity = gravity;
    this.wind = wind;
    this.floorY = floorY;
    this.width = width;
    this.height = height;
    this.bodies = [];
    this.subSteps = 8;
    this.onCollision = null; // callback(b1, b2, normal, depth)
  }

  addBody(body) {
    this.bodies.push(body);
    return body.id;
  }

  removeBody(id) {
    this.bodies = this.bodies.filter((b) => b.id !== id);
  }

  getBody(id) {
    return this.bodies.find((b) => b.id === id);
  }

  applyForce(body, fx, fy) {
    if (!body || body.static) return;
    body.ax += fx / body.mass;
    body.ay += fy / body.mass;
  }

  applyImpulse(body, jx, jy) {
    if (!body || body.static) return;
    body.vx += jx / body.mass;
    body.vy += jy / body.mass;
  }

  step(dt) {
    const subDt = dt / this.subSteps;
    for (let s = 0; s < this.subSteps; s++) {
      this.integrate(subDt);
      this.resolveCollisions();
      this.enforceBounds();
      this.clearCollisionFlags();
    }
  }

  integrate(dt) {
    for (const body of this.bodies) {
      if (body.static || !body.active) continue;

      body.ay += this.gravity;
      body.ax += this.wind;

      body.vx += body.ax * dt;
      body.vy += body.ay * dt;
      body.x += body.vx * dt;
      body.y += body.vy * dt;

      body.ax = 0;
      body.ay = 0;

      body.vx *= 0.999;
      body.vy *= 0.999;

      if (Math.abs(body.vx) > 0.01 || Math.abs(body.vy) > 0.01) {
        body.grounded = false;
      }
    }
  }

  resolveCollisions() {
    for (let i = 0; i < this.bodies.length; i++) {
      for (let j = i + 1; j < this.bodies.length; j++) {
        const b1 = this.bodies[i];
        const b2 = this.bodies[j];
        if ((!b1.active || !b2.active) || (b1.static && b2.static)) continue;
        this.resolvePair(b1, b2);
      }
    }
  }

  resolvePair(b1, b2) {
    let collided = false;
    let nx = 0;
    let ny = 0;
    let depth = 0;

    if (b1.type === 'circle' && b2.type === 'circle') {
      const dx = b2.x - b1.x;
      const dy = b2.y - b1.y;
      const distSq = dx * dx + dy * dy;
      const minDist = b1.radius + b2.radius;
      if (distSq < minDist * minDist && distSq > 0) {
        const dist = Math.sqrt(distSq);
        collided = true;
        nx = dx / dist;
        ny = dy / dist;
        depth = minDist - dist;
      }
    } else if (b1.type === 'rect' && b2.type === 'rect') {
      const hw1 = b1.width / 2;
      const hh1 = b1.height / 2;
      const hw2 = b2.width / 2;
      const hh2 = b2.height / 2;
      const dx = (b2.x + hw2) - (b1.x + hw1);
      const dy = (b2.y + hh2) - (b1.y + hh1);
      const overlapX = hw1 + hw2 - Math.abs(dx);
      const overlapY = hh1 + hh2 - Math.abs(dy);
      if (overlapX > 0 && overlapY > 0) {
        collided = true;
        if (overlapX < overlapY) {
          nx = dx > 0 ? 1 : -1;
          ny = 0;
          depth = overlapX;
        } else {
          nx = 0;
          ny = dy > 0 ? 1 : -1;
          depth = overlapY;
        }
      }
    } else {
      // Mixed circle/rect: approximate both as circles using bounding radius
      const r1 =
        b1.type === 'circle' ? b1.radius : Math.max(b1.width, b1.height) / 2;
      const r2 =
        b2.type === 'circle' ? b2.radius : Math.max(b2.width, b2.height) / 2;
      const dx = b2.x - b1.x;
      const dy = b2.y - b1.y;
      const distSq = dx * dx + dy * dy;
      const minDistSq = (r1 + r2) ** 2;
      if (distSq < minDistSq && distSq > 0) {
        const dist = Math.sqrt(distSq);
        collided = true;
        nx = dx / dist;
        ny = dy / dist;
        depth = r1 + r2 - dist;
      }
    }

    if (!collided) return;

    // Positional correction (de-penetration)
    const invM1 = b1.static ? 0 : 1 / b1.mass;
    const invM2 = b2.static ? 0 : 1 / b2.mass;
    const totalInvMass = invM1 + invM2;
    if (totalInvMass === 0) return;

    const percent = (0.8 * depth) / totalInvMass;
    if (!b1.static) {
      b1.x -= nx * percent;
      b1.y -= ny * percent;
    }
    if (!b2.static) {
      b2.x += nx * percent;
      b2.y += ny * percent;
    }

    // Impulse resolution
    const rvx = b2.vx - b1.vx;
    const rvy = b2.vy - b1.vy;
    const velAlongNormal = rvx * nx + rvy * ny;

    if (velAlongNormal > 0) return;

    const e = Math.min(b1.restitution, b2.restitution);
    let j = -(1 + e) * velAlongNormal;
    j /= totalInvMass;

    const jx = j * nx;
    const jy = j * ny;

    if (!b1.static) {
      b1.vx -= jx * invM1;
      b1.vy -= jy * invM1;
    }
    if (!b2.static) {
      b2.vx += jx * invM2;
      b2.vy += jy * invM2;
    }

    // Friction (tangential impulse)
    const tx = -ny;
    const ty = nx;
    const velAlongTangent = rvx * tx + rvy * ty;
    let jtTangent = -velAlongTangent / totalInvMass;
    const mu = Math.sqrt(b1.friction * b2.friction);
    if (Math.abs(jtTangent) < j * mu) {
      if (!b1.static) {
        b1.vx += jtTangent * tx * invM1;
        b1.vy += jtTangent * ty * invM1;
      }
      if (!b2.static) {
        b2.vx -= jtTangent * tx * invM2;
        b2.vy -= jtTangent * ty * invM2;
      }
    } else {
      if (!b1.static) {
        b1.vx += jtTangent * tx * mu * invM1;
        b1.vy += jtTangent * ty * mu * invM1;
      }
      if (!b2.static) {
        b2.vx -= jtTangent * tx * mu * invM2;
        b2.vy -= jtTangent * ty * mu * invM2;
      }
    }

    // Track collision contacts
    if (!b1.static) b1.collidingWith.push(b2.id);
    if (!b2.static) b2.collidingWith.push(b1.id);

    if (typeof this.onCollision === 'function') {
      this.onCollision(b1, b2, { x: nx, y: ny }, depth);
    }
  }

  clearCollisionFlags() {
    for (const body of this.bodies) {
      body.collidingWith = [];
    }
  }

  enforceBounds() {
    for (const body of this.bodies) {
      if (body.static || !body.active) continue;

      // Floor
      const bottom =
        body.type === 'circle' ? body.y + body.radius : body.y + body.height / 2;
      if (this.floorY !== null && bottom > this.floorY) {
        const overlap = bottom - this.floorY;
        body.y -= overlap;
        if (Math.abs(body.vy) > 0.5) {
          body.vy *= -body.restitution;
        } else {
          body.vy = 0;
          body.grounded = true;
        }
        body.vx *= 1 - body.friction;
      } else {
        body.grounded = false;
      }

      // Left wall
      const left =
        body.type === 'circle' ? body.x - body.radius : body.x - body.width / 2;
      if (left < 0) {
        body.x += -left;
        body.vx *= -body.restitution;
      }

      // Right wall
      const right =
        body.type === 'circle'
          ? body.x + body.radius
          : body.x + body.width / 2;
      if (right > this.width) {
        body.x -= right - this.width;
        body.vx *= -body.restitution;
      }

      // Top wall
      const top =
        body.type === 'circle' ? body.y - body.radius : body.y - body.height / 2;
      if (top < 0) {
        body.y += -top;
        body.vy *= -body.restitution;
      }
    }
  }

  getRenderables() {
    return this.bodies.filter((b) => b.active);
  }
}

export default { createBody, PhysicsEngine };
