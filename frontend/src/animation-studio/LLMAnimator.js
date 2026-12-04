// ============================================================================
// Yogatik Animation Studio — LLM Animator
// Converts natural language descriptions into animation project specifications
// consumable by AnimationEngine, PathAnimator, ParticleSystem, and Camera.
// ============================================================================

import { PATH_PRESETS } from './PathAnimator.js';
import { PARTICLE_PRESETS } from './ParticleSystem.js';
import { CAMERA_PRESETS } from './CameraControls.js';
import { createBody } from './PhysicsEngine.js';

/**
 * Normalize an easing string accepted by the engine.
 */
export function normalizeEasing(easing) {
  const map = {
    linear: 'linear',
    easein: 'easeIn',
    easeout: 'easeOut',
    easeinout: 'easeInOut',
    bounce: 'bounce',
  };
  const key = String(easing || 'linear').toLowerCase().replace(/\s+/g, '');
  return map[key] ?? 'linear';
}

/**
 * Clamp a number between min and max.
 */
function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/**
 * Extract a number from text matching a regex, returning fallback if not found.
 */
function extractNumber(text, pattern, fallback) {
  const match = text.match(pattern);
  return match ? parseFloat(match[1]) : fallback;
}

/**
 * Detect color names/hex codes in text.
 */
function extractColor(text, fallback) {
  const colorMap = {
    red: '#ef4444',
    blue: '#3b82f6',
    green: '#22c55e',
    yellow: '#facc15',
    orange: '#fb923c',
    purple: '#a855f7',
    pink: '#ec4899',
    white: '#ffffff',
    black: '#000000',
    gold: '#fbbf24',
    silver: '#e5e7eb',
  };
  const lower = text.toLowerCase();
  for (const [name, hex] of Object.entries(colorMap)) {
    if (lower.includes(name)) return hex;
  }
  const hexMatch = text.match(/#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})/);
  return hexMatch ? hexMatch[0] : fallback;
}

/**
 * Detect shape keywords in text.
 */
function extractShape(text, fallback) {
  const lower = text.toLowerCase();
  if (lower.includes('circle') || lower.includes('round')) return 'circle';
  if (lower.includes('square') || lower.includes('rect')) return 'square';
  if (lower.includes('star')) return 'star';
  if (lower.includes('triangle')) return 'triangle';
  return fallback;
}

/** Extract restitution (bounciness) from text hints. */
function extractRestitution(text) {
  const lower = text.toLowerCase();
  if (/super.?ball|rubber|bouncy|trampoline/.test(lower)) return 0.9;
  if (/bounce|rebound/.test(lower)) return 0.7;
  if (/stone|rock|heavy|metal|lead/.test(lower)) return 0.2;
  if (/clay|dough|sand|mud/.test(lower)) return 0.1;
  return 0.6;
}

/** Extract mass from text hints ("heavy" = more mass, "light" = less). */
function extractMass(text) {
  const lower = text.toLowerCase();
  if (/heavy|huge|giant|massive|big rock/.test(lower)) return 5;
  if (/light|tiny|small|feather|foam/.test(lower)) return 0.5;
  return 1;
}

/** Detect whether the prompt implies a floor/ground surface. */
function detectFloor(text) {
  const lower = text.toLowerCase();
  return /\bfloor\b|\bground\b|lands on|rests on|hits the floor/.test(lower);
}

/** Detect whether the prompt implies walls / a box / enclosure. */
function detectWalls(text) {
  const lower = text.toLowerCase();
  return /\bwall\b|\bbox\b|\bcontainer\b|\benclose\b|\bin a box/.test(lower);
}

/** Build rigid-body physics objects from the parsed prompt spec. */
function buildPhysicsBodies(spec, { width = 1280, height = 720 } = {}) {
  const bodies = [];
  const color = spec.color || '#3b82f6';
  const shape = spec.shape || 'circle';
  const mass = extractMass(spec.rawText || '');
  const restitution = extractRestitution(spec.rawText || '');
  const hasFloor = detectFloor(spec.rawText || '');
  const hasWalls = detectWalls(spec.rawText || '');
  const size = spec.size || (shape === 'circle' ? 24 : 40);

  const startX = spec.startX ?? width * 0.25;
  const startY = spec.startY ?? height * 0.2;

  // Main object body
  bodies.push(
    createBody({
      id: 'main-body',
      x: startX,
      y: startY,
      vx: spec.vx ?? (spec.movement === 'path' ? 80 : 0),
      vy:
        spec.vy ??
        (spec.movement === 'float'
          ? -40
          : spec.movement === 'fall'
          ? 120
          : 0),
      mass,
      type: shape === 'circle' ? 'circle' : 'rect',
      radius: shape === 'circle' ? size : undefined,
      width: shape !== 'circle' ? size : undefined,
      height: shape !== 'circle' ? size : undefined,
      restitution,
      friction: spec.friction ?? (hasFloor ? 0.3 : 0.1),
      color,
      name: spec.name || 'Object',
    })
  );

  // Static floor
  if (hasFloor) {
    bodies.push(
      createBody({
        id: 'floor',
        x: width / 2,
        y: height - 40,
        width,
        height: 80,
        type: 'rect',
        restitution: 0.5,
        friction: 0.5,
        static: true,
        color: '#94a3b8',
        name: 'Floor',
      })
    );
  }

  // Static walls (box/container)
  if (hasWalls) {
    bodies.push(
      createBody({
        id: 'wall-left',
        x: -20,
        y: height / 2,
        width: 40,
        height,
        type: 'rect',
        restitution: 0.6,
        static: true,
        color: '#64748b',
        name: 'Left Wall',
      })
    );
    bodies.push(
      createBody({
        id: 'wall-right',
        x: width + 20,
        y: height / 2,
        width: 40,
        height,
        type: 'rect',
        restitution: 0.6,
        static: true,
        color: '#64748b',
        name: 'Right Wall',
      })
    );
    bodies.push(
      createBody({
        id: 'wall-top',
        x: width / 2,
        y: -20,
        width,
        height: 40,
        type: 'rect',
        restitution: 0.6,
        static: true,
        color: '#64748b',
        name: 'Top Wall',
      })
    );
    if (!hasFloor) {
      bodies.push(
        createBody({
          id: 'wall-bottom',
          x: width / 2,
          y: height + 20,
          width,
          height: 40,
          type: 'rect',
          restitution: 0.6,
          static: true,
          color: '#64748b',
          name: 'Bottom Wall',
        })
      );
    }
  }

  // Second colliding object when prompt mentions collision/hit/crash/bump
  if (/collid(e|es|ing)?|hit|crash|bump/.test(spec.rawText || '')) {
    bodies.push(
      createBody({
        id: 'target-body',
        x: width * 0.75,
        y: height * 0.5,
        vx: -100,
        vy: 0,
        mass: mass * 0.8,
        type: 'circle',
        radius: size * 0.8,
        restitution,
        friction: 0.2,
        color: '#ef4444',
        name: 'Target',
      })
    );
  }

  return bodies;
}

/**
 * Parse a natural language animation description and produce a project spec.
 *
 * Input examples:
 *   "Make a red circle bounce across the screen for 5 seconds with a particle explosion at the end"
 *   "A blue square moving in a circle path while camera zooms in"
 *   "Fireworks exploding over a golden star with shaking camera"
 *
 * Output:
 *   {
 *     duration: number,
 *     background: string,
 *     layers: [{ id, name, type, color, shape, x, y, scale, rotation, opacity }],
 *     particles: [{ id, preset, x, y, ... }],
 *     camera: { keyframes: [...] } | null,
 *     audio: { trackName, startTime } | null,
 *   }
 */
export function parseAnimationPrompt(prompt) {
  const lower = prompt.toLowerCase();
  const duration = extractNumber(lower, /(\d+(?:\.\d+)?)\s*(?:second|sec|s)\b/, 5);

  const background = extractColor(lower, '#111827');
  const objectColor = extractColor(lower, '#3b82f6');
  const objectShape = extractShape(lower, 'circle');

  let movementType = 'linear';
  let pathPresetName = null;

  if (
    lower.includes('circle') &&
    (lower.includes('path') || lower.includes('orbit') || lower.includes('around'))
  ) {
    movementType = 'path';
    pathPresetName = 'circle';
  } else if (lower.includes('spiral')) {
    movementType = 'path';
    pathPresetName = 'spiral';
  } else if (lower.includes('figure eight') || lower.includes('figure-eight')) {
    movementType = 'path';
    pathPresetName = 'figureEight';
  } else if (lower.includes('bounce')) {
    movementType = 'bounce';
  } else if (lower.includes('float') || lower.includes('drift')) {
    movementType = 'float';
  }

  const cx = 640;
  const cy = 360;

  // Build main layer keyframes based on movement type
  const layerKeyframes = [];

  if (movementType === 'path' && pathPresetName) {
    const presetFn = PATH_PRESETS[pathPresetName];
    let pathPoints;
    if (pathPresetName === 'circle') {
      pathPoints = presetFn(cx, cy, 150);
    } else if (pathPresetName === 'ellipse') {
      pathPoints = presetFn(cx, cy, 200, 120);
    } else if (pathPresetName === 'figureEight') {
      pathPoints = presetFn(cx, cy, 120);
    } else if (pathPresetName === 'spiral') {
      pathPoints = presetFn(cx, cy, 20, 200, 3);
    } else {
      pathPoints = presetFn(cx, cy, 150);
    }

    const samples = Math.min(pathPoints.length, 40);
    for (let i = 0; i < samples; i++) {
      const t = i / (samples - 1);
      const time = t * duration;
      layerKeyframes.push({
        time,
        value: { x: pathPoints[i].x, y: pathPoints[i].y },
        easing: normalizeEasing('linear'),
      });
    }
  } else if (movementType === 'bounce') {
    const bounceCount = Math.floor(duration / 1.5) + 1;
    for (let i = 0; i <= bounceCount; i++) {
      const t = i / bounceCount;
      const time = t * duration;
      const yOffset = Math.sin(t * Math.PI * bounceCount) * -100;
      layerKeyframes.push({
        time,
        value: { x: cx + (t - 0.5) * 800, y: cy + yOffset },
        easing: normalizeEasing('bounce'),
      });
    }
  } else if (movementType === 'float') {
    for (let i = 0; i <= 8; i++) {
      const t = i / 8;
      const time = t * duration;
      layerKeyframes.push({
        time,
        value: {
          x: cx + Math.sin(t * Math.PI * 4) * 60,
          y: cy + Math.cos(t * Math.PI * 2) * 40,
        },
        easing: normalizeEasing('easeInOut'),
      });
    }
  } else {
    layerKeyframes.push({
      time: 0,
      value: { x: 100, y: cy },
      easing: normalizeEasing('linear'),
    });
    layerKeyframes.push({
      time: duration,
      value: { x: cx + cx * (duration / 5), y: cy },
      easing: normalizeEasing('linear'),
    });
  }

  // Build particle effects based on keywords
  const particles = [];
  let particleIndex = 0;

  if (lower.includes('firework') || lower.includes('fireworks') || lower.includes('explosion')) {
    particles.push({
      id: `emitter-${particleIndex++}`,
      preset: 'fireworks',
      x: cx,
      y: cy - 100,
      burstCount: 50,
    });
  }
  if (lower.includes('confetti')) {
    particles.push({
      id: `emitter-${particleIndex++}`,
      preset: 'confetti',
      x: cx,
      y: cy - 50,
    });
  }
  if (lower.includes('snow')) {
    particles.push({
      id: `emitter-${particleIndex++}`,
      preset: 'snow',
      x: cx,
      y: -20,
      width: 1280,
    });
  }
  if (lower.includes('sparkle') || lower.includes('sparkles')) {
    particles.push({
      id: `emitter-${particleIndex++}`,
      preset: 'sparkles',
      x: cx,
      y: cy,
    });
  }

  // Camera effects based on keywords
  let cameraKeyframes = null;
  if (lower.includes('zoom in') || lower.includes('zoomin')) {
    cameraKeyframes = CAMERA_PRESETS.zoomIn(duration, 2);
  } else if (lower.includes('zoom out') || lower.includes('zoomout')) {
    cameraKeyframes = CAMERA_PRESETS.zoomOut(duration, 2);
  } else if (lower.includes('pan right')) {
    cameraKeyframes = CAMERA_PRESETS.panRight(duration, -200);
  } else if (lower.includes('pan left')) {
    cameraKeyframes = CAMERA_PRESETS.panLeft(duration, -200);
  } else if (lower.includes('rotate') || lower.includes('spinning') || lower.includes('spin')) {
    cameraKeyframes = CAMERA_PRESETS.rotateIn(duration, 360);
  } else if (lower.includes('shake')) {
    cameraKeyframes = CAMERA_PRESETS.zoomIn(duration, 1.1);
  }

  // Audio cues based on keywords
  let audioCue = null;
  if (lower.includes('music') || lower.includes('song') || lower.includes('audio')) {
    audioCue = { trackName: 'background', startTime: 0 };
  }
  if (lower.includes('boom') || lower.includes('bang') || lower.includes('explosion')) {
    audioCue = { trackName: 'boom', startTime: duration - 0.5 };
  }

  const rawSpec = {
    duration,
    background,
    layers: [
      {
        id: 'layer-main',
        name: 'Main Object',
        type: 'shape',
        color: objectColor,
        shape: objectShape,
        x: cx,
        y: cy,
        scale: 1,
        rotation: layerKeyframes.length > 0 ? layerKeyframes[0].value.rotation ?? 0 : 0,
        opacity: layerKeyframes.length > 0 ? layerKeyframes[0].value.opacity ?? 1 : 1,
        keyframes: layerKeyframes,
      },
    ],
    particles,
    camera: cameraKeyframes ? { keyframes: cameraKeyframes } : null,
    audio: audioCue,
  };

  // Attach rigid-body physics bodies when the prompt implies real-world interaction
  const physicsSpec = {
    ...rawSpec,
    rawText: prompt,
    movement:
      movementType === 'fall'
        ? 'fall'
        : movementType === 'float'
        ? 'float'
        : movementType === 'path'
        ? 'path'
        : 'linear',
    color: objectColor,
    shape: objectShape,
    size: null,
    startX: cx,
    startY: cy,
  };

  const physicsBodies = buildPhysicsBodies(physicsSpec);

  return {
    ...rawSpec,
    physicsBodies,
    hasPhysics: physicsBodies.length > 1, // more than just the main body means floor/walls/etc.
  };
}

export default {
  parseAnimationPrompt,
  normalizeEasing,
  extractRestitution,
  extractMass,
  detectFloor,
  detectWalls,
  buildPhysicsBodies,
};