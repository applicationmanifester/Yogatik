// ============================================================================
// Yogatik Animation Studio — Path Animator
// Motion along SVG paths, Bézier curves, and custom trajectories
// ============================================================================

/**
 * Compute a point on a quadratic Bézier curve at parameter t (0..1)
 * P0 = start, P1 = control, P2 = end
 */
export function quadraticBezier(p0, p1, p2, t) {
  const cx = 3 * (p1.x - p0.x);
  const bx = 3 * (p2.x - p1.x) - cx;
  const ax = p2.x - p0.x - cx - bx;

  const cy = 3 * (p1.y - p0.y);
  const by = 3 * (p2.y - p1.y) - cy;
  const ay = p2.y - p0.y - cy - by;

  const t2 = t * t;
  const t3 = t2 * t;

  return {
    x: ax * t3 + bx * t2 + cx * t + p0.x,
    y: ay * t3 + by * t2 + cy * t + p0.y,
  };
}

/**
 * Compute a point on a cubic Bézier curve at parameter t (0..1)
 * P0 = start, P1 = control1, P2 = control2, P3 = end
 */
export function cubicBezier(p0, p1, p2, p3, t) {
  const cx = 3 * (p1.x - p0.x);
  const bx = 3 * (p2.x - p1.x) - cx;
  const ax = p3.x - p0.x - cx - bx;

  const cy = 3 * (p1.y - p0.y);
  const by = 3 * (p2.y - p1.y) - cy;
  const ay = p3.y - p0.y - cy - by;

  const t2 = t * t;
  const t3 = t2 * t;

  return {
    x: ax * t3 + bx * t2 + cx * t + p0.x,
    y: ay * t3 + by * t2 + cy * t + p0.y,
  };
}

/**
 * Compute a point on a Catmull-Rom spline at parameter t (0..1)
 * Passes through all control points (unlike Bézier).
 */
export function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;

  const x =
    0.5 *
    ((2 * p1.x) +
      (-p0.x + p2.x) * t +
      (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
      (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);

  const y =
    0.5 *
    ((2 * p1.y) +
      (-p0.y + p2.y) * t +
      (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
      (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3);

  return { x, y };
}

/**
 * Parse a simplified SVG path string into an array of command objects.
 * Supports: M, L, C, Q, Z commands.
 * Returns [{ type: 'M'|'L'|'C'|'Q'|'Z', points: [{x,y}, ...] }]
 */
export function parseSVGPath(pathString) {
  const commands = [];
  const tokenRegex = /([MLCQZ])([^MLCQZ]*)/gi;
  let match;

  while ((match = tokenRegex.exec(pathString)) !== null) {
    const type = match[1].toUpperCase();
    const args = match[2]
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(Number);

    if (type === 'M') {
      commands.push({ type: 'M', points: [{ x: args[0], y: args[1] }] });
    } else if (type === 'L') {
      commands.push({ type: 'L', points: [{ x: args[0], y: args[1] }] });
    } else if (type === 'C') {
      commands.push({
        type: 'C',
        points: [
          { x: args[0], y: args[1] },
          { x: args[2], y: args[3] },
          { x: args[4], y: args[5] },
        ],
      });
    } else if (type === 'Q') {
      commands.push({
        type: 'Q',
        points: [
          { x: args[0], y: args[1] },
          { x: args[2], y: args[3] },
        ],
      });
    } else if (type === 'Z') {
      commands.push({ type: 'Z', points: [] });
    }
  }

  return commands;
}

/**
 * Sample points along a parsed SVG path at uniform intervals.
 * Returns an array of {x, y} points representing the full path.
 */
export function samplePath(commands, samplesPerSegment = 50) {
  const points = [];
  let currentPoint = { x: 0, y: 0 };

  for (const cmd of commands) {
    if (cmd.type === 'M') {
      currentPoint = { ...cmd.points[0] };
      points.push({ ...currentPoint });
    } else if (cmd.type === 'L') {
      const end = cmd.points[0];
      for (let i = 1; i <= samplesPerSegment; i++) {
        const t = i / samplesPerSegment;
        points.push({
          x: currentPoint.x + (end.x - currentPoint.x) * t,
          y: currentPoint.y + (end.y - currentPoint.y) * t,
        });
      }
      currentPoint = { ...end };
    } else if (cmd.type === 'Q') {
      const [cp, end] = cmd.points;
      for (let i = 1; i <= samplesPerSegment; i++) {
        const pt = quadraticBezier(currentPoint, cp, end, i / samplesPerSegment);
        points.push(pt);
      }
      currentPoint = { ...end };
    } else if (cmd.type === 'C') {
      const [cp1, cp2, end] = cmd.points;
      for (let i = 1; i <= samplesPerSegment; i++) {
        const pt = cubicBezier(currentPoint, cp1, cp2, end, i / samplesPerSegment);
        points.push(pt);
      }
      currentPoint = { ...end };
    } else if (cmd.type === 'Z') {
      // Close path — already handled by caller if needed
    }
  }

  return points;
}

/**
 * Get a point on a sampled path at normalized time t (0..1).
 * Uses linear interpolation between nearest sampled points.
 */
export function getPointOnPath(pathPoints, t) {
  if (!pathPoints || pathPoints.length === 0) return { x: 0, y: 0 };
  if (t <= 0) return { ...pathPoints[0] };
  if (t >= 1) return { ...pathPoints[pathPoints.length - 1] };

  const index = t * (pathPoints.length - 1);
  const lower = Math.floor(index);
  const upper = Math.min(lower + 1, pathPoints.length - 1);
  const segmentT = index - lower;

  return {
    x:
      pathPoints[lower].x +
      (pathPoints[upper].x - pathPoints[lower].x) * segmentT,
    y:
      pathPoints[lower].y +
      (pathPoints[upper].y - pathPoints[lower].y) * segmentT,
  };
}

/**
 * Create a path animation keyframe sequence from an SVG path string.
 * Returns keyframes [{ time, value: {x, y} }] spread across duration.
 */
export function createPathKeyframes(
  pathString,
  { duration = 10, startTime = 0, easing = 'linear', samples = 60 }
) {
  const commands = parseSVGPath(pathString);
  const points = samplePath(commands, samples);
  const keyframes = [];

  for (let i = 0; i < points.length; i++) {
    const time = startTime + (i / (points.length - 1)) * duration;
    keyframes.push({
      time,
      value: { x: points[i].x, y: points[i].y },
      easing,
    });
  }

  return keyframes;
}

/**
 * Common animation path presets.
 */
export const PATH_PRESETS = {
  circle: (cx, cy, r) => {
    const points = [];
    const segments = 64;
    for (let i = 0; i <= segments; i++) {
      const angle = (i / segments) * Math.PI * 2;
      points.push({ x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r });
    }
    return points;
  },
  ellipse: (cx, cy, rx, ry) => {
    const points = [];
    const segments = 64;
    for (let i = 0; i <= segments; i++) {
      const angle = (i / segments) * Math.PI * 2;
      points.push({ x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry });
    }
    return points;
  },
  figureEight: (cx, cy, r) => {
    const points = [];
    const segments = 64;
    for (let i = 0; i <= segments; i++) {
      const angle = (i / segments) * Math.PI * 2;
      points.push({ x: cx + Math.sin(angle) * r, y: cy + Math.sin(angle) * Math.cos(angle) * r });
    }
    return points;
  },
  spiral: (cx, cy, startR, endR, turns) => {
    const points = [];
    const segments = 64;
    for (let i = 0; i <= segments; i++) {
      const angle = (i / segments) * Math.PI * 2 * turns;
      const r = startR + (endR - startR) * (i / segments);
      points.push({ x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r });
    }
    return points;
  },
};

/**
 * Convert sampled points to an SVG path string.
 */
export function pointsToSVGPath(points) {
  if (!points || points.length === 0) return '';
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length; i++) {
    d += ` L ${points[i].x} ${points[i].y}`;
  }
  return d;
}

export default {
  quadraticBezier,
  cubicBezier,
  catmullRom,
  parseSVGPath,
  samplePath,
  getPointOnPath,
  createPathKeyframes,
  PATH_PRESETS,
  pointsToSVGPath,
};