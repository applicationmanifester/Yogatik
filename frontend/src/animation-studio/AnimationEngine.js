// ============================================================================
// Yogatik Animation Studio — Core Animation Engine
// Canvas-based keyframe animation with audio sync and MP4 export
// ============================================================================

import { createBody, PhysicsEngine } from './PhysicsEngine.js';

const finiteOr = (value, fallback) => {
  if (value === null || value === undefined || value === '') return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
};

const EASING = {
  linear: (t) => t,
  easeIn: (t) => t * t,
  easeOut: (t) => 1 - (1 - t) * (1 - t),
  easeInOut: (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
  bounce: (t) => {
    const n1 = 7.5625;
    const d1 = 2.75;
    if (t < 1 / d1) return n1 * t * t;
    else if (t < 2 / d1) return n1 * (t -= 1.5 / d1) * t + 0.75;
    else if (t < 2.5 / d1) return n1 * (t -= 2.25 / d1) * t + 0.9375;
    else return n1 * (t -= 2.625 / d1) * t + 0.984375;
  },
};

async function pickAnimationCodec(config) {
  const codecs = ['avc1.42001f', 'avc1.4d002a', 'vp09.00.10.08', 'av01.0.04M.08'];
  for (const codec of codecs) {
    try {
      const result = await VideoEncoder.isConfigSupported({ ...config, codec });
      if (result.supported) return codec;
    } catch { /* probe the next widely supported profile */ }
  }
  return null;
}

export function interpolate(from, to, t, easing = 'linear') {
  const ease = EASING[easing] || EASING.linear;
  const et = ease(t);
  if (typeof from === 'number' && typeof to === 'number') {
    return from + (to - from) * et;
  }
  if (Array.isArray(from) && Array.isArray(to) && from.length === to.length) {
    // Pass already-eased `et` with 'linear' so nested values are not double-eased.
    return from.map((v, i) => interpolate(v, to[i], et, 'linear'));
  }
  if (from && to && typeof from === 'object' && typeof to === 'object') {
    const result = {};
    for (const key of Object.keys(to)) {
      if (key in from) result[key] = interpolate(from[key], to[key], et, 'linear');
      else result[key] = to[key];
    }
    return result;
  }
  return t < 0.5 ? from : to;
}

export function sampleKeyframes(keyframes, time, defaultValue, easing = 'linear') {
  if (!keyframes || keyframes.length === 0) return defaultValue;
  if (keyframes.length === 1) return keyframes[0].value;
  if (time <= keyframes[0].time) return keyframes[0].value;
  if (time >= keyframes[keyframes.length - 1].time) {
    return keyframes[keyframes.length - 1].value;
  }
  let left = keyframes[0];
  let right = keyframes[keyframes.length - 1];
  for (let i = 0; i < keyframes.length - 1; i++) {
    if (time >= keyframes[i].time && time <= keyframes[i + 1].time) {
      left = keyframes[i];
      right = keyframes[i + 1];
      break;
    }
  }
  const segmentDuration = right.time - left.time;
  const segmentT = segmentDuration === 0 ? 0 : (time - left.time) / segmentDuration;
  const segmentEasing = left.easing || easing;
  return interpolate(left.value, right.value, segmentT, segmentEasing);
}

export function createProject({ width = 1280, height = 720, fps = 30, duration = 10 } = {}) {
  const safeDimension = (value, fallback) => {
    if (value === null || value === undefined || value === '') return fallback;
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(16, Math.min(8192, Math.round(number))) : fallback;
  };
  const safeDuration = Math.max(1, Math.min(10_800, Number(duration) || 10));
  const safeFps = Math.max(1, Math.min(120, Number(fps) || 30));
  return {
    id: crypto.randomUUID(),
    name: 'Untitled Animation',
    width: safeDimension(width, 1280),
    height: safeDimension(height, 720),
    fps: safeFps,
    duration: safeDuration,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    layers: [],
    audioTracks: [],
    backgroundColor: '#0f172a',
    // Production notes travel with the project so imported/exported work can
    // retain its shot intent and character design decisions.
    story: { logline: '', styleGuide: '', characters: [], shots: [] },
    assets: [],
  };
}

/** Versioned, portable project envelope. Media remains external by URL. */
export function serializeProject(project) {
  return {
    format: 'yogatik-animation-project',
    version: 1,
    exportedAt: new Date().toISOString(),
    project: JSON.parse(JSON.stringify(project)),
  };
}

/** Validate and normalize a portable project before it reaches the editor. */
export function deserializeProject(input) {
  const envelope = typeof input === 'string' ? JSON.parse(input) : input;
  const project = envelope?.format === 'yogatik-animation-project' ? envelope.project : envelope;
  if (!project || typeof project !== 'object' || Array.isArray(project)) throw new Error('Project file must contain an animation project object.');
  if (!Array.isArray(project.layers) || !Array.isArray(project.audioTracks)) throw new Error('Project file is missing its layers or audio tracks.');
  const width = Number(project.width), height = Number(project.height), fps = Number(project.fps), duration = Number(project.duration);
  if (![width, height, fps, duration].every(Number.isFinite) || width < 16 || height < 16 || width > 8192 || height > 8192 || fps < 1 || fps > 120 || duration <= 0 || duration > 10_800) {
    throw new Error('Project dimensions, frame rate, or duration are outside supported limits.');
  }
  const ids = new Set();
  for (const layer of project.layers) {
    if (!layer || typeof layer !== 'object' || typeof layer.id !== 'string' || !layer.id || ids.has(layer.id)) throw new Error('Each layer must have a unique id.');
    ids.add(layer.id);
    if (!Array.isArray(layer.keyframes)) throw new Error(`Layer "${layer.name || layer.id}" has invalid keyframes.`);
  }
  const layers = project.layers.map((layer, index) => {
    const startTime = Math.max(0, Math.min(duration, finiteOr(layer.startTime, 0)));
    const endTime = Math.max(startTime, Math.min(duration, finiteOr(layer.endTime, duration)));
    const keyframes = layer.keyframes.map((frame, frameIndex) => {
      if (!frame || typeof frame !== 'object' || !Number.isFinite(Number(frame.time)) || !frame.value || typeof frame.value !== 'object' || Array.isArray(frame.value)) {
        throw new Error(`Layer "${layer.name || layer.id}" has an invalid keyframe at position ${frameIndex + 1}.`);
      }
      if (Object.values(frame.value).some(value => typeof value === 'number' && !Number.isFinite(value))) {
        throw new Error(`Layer "${layer.name || layer.id}" has a non-finite keyframe value.`);
      }
      return { ...frame, time: Math.max(0, Math.min(duration, Number(frame.time))) };
    }).sort((a, b) => a.time - b.time);
    return {
      ...layer,
      name: typeof layer.name === 'string' ? layer.name.slice(0, 120) : `Layer ${index + 1}`,
      type: ['shape', 'text', 'image'].includes(layer.type) ? layer.type : 'shape',
      visible: layer.visible !== false,
      locked: Boolean(layer.locked),
      opacity: Math.max(0, Math.min(1, finiteOr(layer.opacity, 1))),
      startTime,
      endTime,
      zIndex: finiteOr(layer.zIndex, index),
      keyframes,
    };
  });
  return {
    ...project,
    width, height, fps, duration,
    id: typeof project.id === 'string' ? project.id : crypto.randomUUID(),
    name: typeof project.name === 'string' && project.name.trim() ? project.name.trim().slice(0, 120) : 'Imported Animation',
    layers,
    audioTracks: project.audioTracks.filter(track => track && typeof track === 'object').map(track => ({ ...track, volume: Number.isFinite(Number(track.volume)) ? Math.max(0, Math.min(2, Number(track.volume))) : 1, startTime: Math.max(0, Number(track.startTime) || 0), role: ['music', 'dialogue', 'effects', 'ambience'].includes(track.role) ? track.role : 'music' })),
    story: project.story && typeof project.story === 'object' ? {
      logline: String(project.story.logline || '').slice(0, 2000),
      styleGuide: String(project.story.styleGuide || '').slice(0, 4000),
      characters: Array.isArray(project.story.characters) ? project.story.characters.slice(0, 100).filter(item => item && typeof item === 'object').map((item, index) => ({
        id: typeof item.id === 'string' && item.id ? item.id.slice(0, 120) : `character-${index + 1}`,
        name: String(item.name || `Character ${index + 1}`).slice(0, 120),
        designLock: String(item.designLock || item.design_lock || '').slice(0, 4000),
        palette: String(item.palette || '').slice(0, 1000),
        costume: String(item.costume || '').slice(0, 1000),
        referenceImageUrl: String(item.referenceImageUrl || item.reference_image_url || '').slice(0, 4 * 1024 * 1024),
        referenceSource: String(item.referenceSource || item.reference_source || '').slice(0, 2000),
        voiceId: String(item.voiceId || item.voice_id || '').slice(0, 160),
        voiceSpeed: Math.max(0.5, Math.min(2, Number(item.voiceSpeed ?? item.voice_speed) || 1)),
        voicePitch: Math.max(0.5, Math.min(2, Number(item.voicePitch ?? item.voice_pitch) || 1)),
      })) : [],
      shots: Array.isArray(project.story.shots) ? project.story.shots.slice(0, 1000).filter(item => item && typeof item === 'object').map((item, index) => ({
        ...item,
        id: typeof item.id === 'string' && item.id ? item.id.slice(0, 120) : `shot-${index + 1}`,
        title: String(item.title || `Shot ${String(index + 1).padStart(2, '0')}`).slice(0, 160),
        description: String(item.description || '').slice(0, 4000),
        duration: Math.max(0.25, Math.min(120, Number(item.duration) || 4)),
        startTime: Math.max(0, Math.min(duration, Number(item.startTime ?? item.start_time) || 0)),
        status: item.status === 'approved' ? 'approved' : 'draft',
        camera: String(item.camera || '').slice(0, 2000),
        action: String(item.action || '').slice(0, 2000),
        narration: String(item.narration || '').slice(0, 4000),
        dialogue: Array.isArray(item.dialogue) ? item.dialogue.slice(0, 100).filter(line => line && typeof line === 'object').map(line => ({
          characterId: String(line.characterId || line.character_id || '').slice(0, 120),
          text: String(line.text || '').slice(0, 2000),
          startOffset: Math.max(0, Math.min(120, Number(line.startOffset ?? line.start_offset) || 0)),
          audioTrackId: String(line.audioTrackId || line.audio_track_id || '').slice(0, 120),
        })) : [],
        continuityNotes: String(item.continuityNotes || item.continuity_notes || '').slice(0, 2000),
        characterIds: Array.isArray(item.characterIds) ? item.characterIds.filter(id => typeof id === 'string').slice(0, 100) : [],
        referenceImage: String(item.referenceImage || item.reference_image || '').slice(0, 4 * 1024 * 1024),
        motionClipMediaId: Number.isInteger(Number(item.motionClipMediaId ?? item.motion_clip_media_id)) ? Number(item.motionClipMediaId ?? item.motion_clip_media_id) : null,
        motionClipName: String(item.motionClipName || item.motion_clip_name || '').slice(0, 200),
        motionClipLoop: Boolean(item.motionClipLoop ?? item.motion_clip_loop),
        selectedTakeId: String(item.selectedTakeId || item.selected_take_id || '').slice(0, 120),
        takes: Array.isArray(item.takes) ? item.takes.slice(-30).filter(take => take && typeof take === 'object' && Number(take.mediaId ?? take.media_id) > 0).map(take => ({
          ...take,
          id: String(take.id || crypto.randomUUID()).slice(0, 120),
          mediaId: Number(take.mediaId ?? take.media_id),
          createdAt: Number(take.createdAt ?? take.created_at) || Date.now(),
          provider: String(take.provider || '').slice(0, 120),
          model: String(take.model || '').slice(0, 160),
          prompt: String(take.prompt || '').slice(0, 2000),
          warning: String(take.warning || '').slice(0, 2000),
          durationSeconds: Math.max(0, Number(take.durationSeconds ?? take.duration_sec) || 0),
        })) : [],
      })) : [],
    } : { logline: '', styleGuide: '', characters: [], shots: [] },
    updatedAt: Date.now(),
  };
}

export function createLayer({ name = 'Layer', type = 'shape', visible = true, locked = false, duration = 10 } = {}) {
  return {
    id: crypto.randomUUID(),
    name, type, visible, locked,
    opacity: 1,
    keyframes: [],
    startTime: 0,
    endTime: Math.max(1, Math.min(10_800, Number(duration) || 10)),
    zIndex: 0,
    color: '#ff6b35',
    shapeType: 'rect',
    textContent: '',
    imageSrc: '',
    fontSize: 48,
    fontFamily: 'Inter',
  };
}

export function createAudioTrack({ id = crypto.randomUUID(), name = 'Audio', src = '', volume = 1, startTime = 0, role = 'music', characterId = '', shotId = '', dialogueLineId = '', loop = false, fadeIn = 0, fadeOut = 0 } = {}) {
  return { id, name, src, volume, startTime, role, characterId, shotId, dialogueLineId, loop, fadeIn, fadeOut, waveform: [] };
}

export class AnimationEngine {
  constructor(project, canvasRef) {
    this.project = project;
    this.canvasRef = canvasRef;
    this.ctx = null;
    this.currentTime = 0;
    this.isPlaying = false;
    this.animationFrameId = null;
    this.lastTimestamp = null;
    this.onFrame = null;
    this.onExportProgress = null;
    this.speed = 1;
    this.loop = true;
    this.physicsEngine = null;
    this.physicsBodies = [];
    // Image layers are sampled repeatedly during playback and export. Keep one
    // decoded image per source instead of starting a network request per frame.
    this.imageCache = new Map();
  }

  init() {
    const canvas = this.canvasRef.current;
    if (!canvas) return;
    this.ctx = canvas.getContext('2d', { alpha: true });
    canvas.width = this.project.width;
    canvas.height = this.project.height;
  }

  /**
   * Wire rigid-body physics into the animation engine from an LLM-generated spec.
   * Creates a PhysicsEngine and spawns bodies (floor, walls, moving objects).
   */
  setPhysics(project) {
    this.physicsEngine = this.createPhysicsEngine(project);
    this.physicsBodies = this.physicsEngine?.getRenderables() || [];
  }

  createPhysicsEngine(project, { notifyCollisions = true } = {}) {
    if (!project || !Array.isArray(project.physicsBodies) || project.physicsBodies.length === 0) {
      return null;
    }
    const engine = new PhysicsEngine({
      gravity: finiteOr(project.physicsGravity, 0.5),
      wind: finiteOr(project.physicsWind, 0),
      floorY: project.height - 80,
      width: project.width,
      height: project.height,
    });

    // Collision callback: emit sparks when bodies hit during preview playback.
    if (notifyCollisions) {
      engine.onCollision = (b1, b2, normal, depth) => {
        if (this.onPhysicsCollision) this.onPhysicsCollision(b1, b2, normal, depth);
      };
    }

    // Physics mutates bodies each step; clone them so preview/export cannot
    // silently change the saved project or its undo history.
    for (const bodySpec of project.physicsBodies) {
      if (!bodySpec || typeof bodySpec !== 'object') continue;
      engine.addBody(createBody({
        ...bodySpec,
        isStatic: bodySpec.isStatic ?? bodySpec.static,
      }));
    }
    return engine;
  }

  simulatePhysicsTo(time) {
    if (!this.project?.physicsBodies?.length || !this.physicsEngine) return;
    const engine = this.createPhysicsEngine(this.project, { notifyCollisions: false });
    const frameStep = 1 / Math.max(1, finiteOr(this.project.fps, 30));
    let remaining = Math.max(0, finiteOr(time, 0));
    while (remaining > 0) {
      const step = Math.min(frameStep, remaining);
      engine.step(step);
      remaining -= step;
    }
    engine.onCollision = this.physicsEngine.onCollision;
    this.physicsEngine = engine;
    this.physicsBodies = engine.getRenderables();
  }

  renderFrame(time, options = {}) {
    if (!this.ctx) return;
    const { showPlayhead = true, physicsEngine = this.physicsEngine } = options;
    const { ctx, project } = this;
    ctx.clearRect(0, 0, project.width, project.height);
    if (Array.isArray(project.backgroundGradient) && project.backgroundGradient.length >= 2) {
      const grad = ctx.createLinearGradient(0, 0, 0, project.height);
      grad.addColorStop(0, project.backgroundGradient[0]);
      grad.addColorStop(1, project.backgroundGradient[1]);
      ctx.fillStyle = grad;
    } else {
      ctx.fillStyle = project.backgroundColor;
    }
    ctx.fillRect(0, 0, project.width, project.height);

    const sortedLayers = [...project.layers].sort((a, b) => a.zIndex - b.zIndex);
    for (const layer of sortedLayers) {
      // Locked layers remain visible; lock only restricts editor mutations.
      if (layer.visible === false) continue;
      const layerStart = finiteOr(layer.startTime, 0);
      const layerEnd = finiteOr(layer.endTime, project.duration);
      if (time < layerStart || time > layerEnd) continue;
      const layerT = time - layerStart;
      ctx.save();
      const layerOpacity = Math.max(0, Math.min(1, finiteOr(layer.opacity, 1)));

      const state = sampleKeyframes(
        layer.keyframes, layerT,
        { x: project.width / 2, y: project.height / 2, scale: 1, rotation: 0, opacity: 1 },
        'easeInOut'
      );
      const stateOpacity = Math.max(0, Math.min(1, finiteOr(state.opacity, 1)));
      ctx.globalAlpha *= layerOpacity * stateOpacity;

      ctx.translate(finiteOr(state.x, project.width / 2), finiteOr(state.y, project.height / 2));
      const rotation = finiteOr(state.rotation, 0);
      if (rotation !== 0) ctx.rotate((rotation * Math.PI) / 180);
      const scale = finiteOr(state.scale, 1);
      if (scale !== 1) ctx.scale(scale, scale);

      if (layer.type === 'shape') this.drawShape(ctx, layer, state);
      else if (layer.type === 'text') this.drawText(ctx, layer, state);
      else if (layer.type === 'image') this.drawImage(ctx, layer, state);

      ctx.restore();
    }

    // Render the requested simulation state. MP4 export passes a separate,
    // time-stepped physics engine so it doesn't disturb preview playback.
    if (physicsEngine && physicsEngine.bodies.length) {
      this.drawPhysicsBodies(ctx, physicsEngine.getRenderables());
    }

    if (showPlayhead) this.drawPlayhead(time);
    if (this.onFrame) this.onFrame(time, project.duration);
  }

  drawShape(ctx, layer, state) {
    const size = Math.max(0, finiteOr(state.size, 100));
    ctx.fillStyle = state.color || layer.color || '#ff6b35';
    if (layer.shadowBlur) {
      ctx.shadowColor = state.color || layer.color || '#ff6b35';
      ctx.shadowBlur = layer.shadowBlur;
    }
    ctx.beginPath();
    const shape = layer.shapeType || 'rect';
    const half = size / 2;
    if (shape === 'circle') ctx.arc(0, 0, half, 0, Math.PI * 2);
    else if (shape === 'ellipse') ctx.ellipse(0, 0, half, half * 0.6, 0, 0, Math.PI * 2);
    else if (shape === 'triangle') { ctx.moveTo(0, -half); ctx.lineTo(half, half); ctx.lineTo(-half, half); ctx.closePath(); }
    else if (shape === 'star') {
      const spikes = 5;
      const inner = half * 0.45;
      for (let i = 0; i < spikes * 2; i++) {
        const r = i % 2 === 0 ? half : inner;
        const angle = (i * Math.PI) / spikes - Math.PI / 2;
        if (i === 0) ctx.moveTo(Math.cos(angle) * r, Math.sin(angle) * r);
        else ctx.lineTo(Math.cos(angle) * r, Math.sin(angle) * r);
      }
      ctx.closePath();
    } else ctx.rect(-half, -half, size, size);
    ctx.fill();
    const strokeWidth = Math.max(0, finiteOr(state.strokeWidth, 4));
    if (state.strokeColor && strokeWidth > 0) { ctx.strokeStyle = state.strokeColor; ctx.lineWidth = strokeWidth; ctx.stroke(); }
  }

  drawText(ctx, layer, state) {
    ctx.font = `${Math.max(0, finiteOr(state.fontSize, 48))}px ${state.fontFamily || 'Inter'}`;
    ctx.fillStyle = state.color || layer.color || '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(layer.textContent || layer.name || 'Text', 0, 0);
  }

  drawImage(ctx, layer, state) {
    if (!layer.imageSrc) return;
    const img = this.getImage(layer.imageSrc);
    if (!img.complete || !img.naturalWidth) return;
    const size = Math.max(0, finiteOr(state.size, Math.min(img.naturalWidth, img.naturalHeight)));
    const fit = size / Math.max(img.naturalWidth, img.naturalHeight);
    const width = img.naturalWidth * fit;
    const height = img.naturalHeight * fit;
    ctx.drawImage(img, -width / 2, -height / 2, width, height);
  }

  getImage(src) {
    let image = this.imageCache.get(src);
    if (!image) {
      image = new Image();
      image.onload = () => this.renderFrame(this.currentTime);
      image.src = src;
      this.imageCache.set(src, image);
    }
    return image;
  }

  async preloadImages() {
    const sources = [...new Set(this.project.layers
      .filter(layer => layer.type === 'image' && layer.imageSrc)
      .map(layer => layer.imageSrc))];
    await Promise.all(sources.map(src => new Promise((resolve, reject) => {
      const image = this.getImage(src);
      if (image.complete) {
        if (image.naturalWidth) resolve();
        else reject(new Error(`Could not load animation image: ${src}`));
      } else {
        image.addEventListener('load', resolve, { once: true });
        image.addEventListener('error', () => reject(new Error(`Could not load animation image: ${src}`)), { once: true });
      }
    })));
  }

  drawPlayhead(time) {
    const { ctx, project } = this;
    const progress = time / project.duration;
    const x = progress * project.width;
    ctx.strokeStyle = '#ff6b35';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, project.height);
    ctx.stroke();
    ctx.fillStyle = '#ff6b35';
    ctx.beginPath();
    ctx.arc(x, project.height / 2, 6, 0, Math.PI * 2);
    ctx.fill();
  }

  /**
   * Render all rigid-body physics bodies as canvas shapes.
   * Colliding bodies flash briefly so impacts are visible.
   */
  drawPhysicsBodies(ctx, bodies = this.physicsEngine?.getRenderables() || []) {
    const now = Date.now();
    for (const body of bodies) {
      ctx.save();
      ctx.translate(body.x, body.y);

      // Flash white briefly on collision for visual feedback
      const colliding = body.collidingWith && body.collidingWith.length > 0;
      const flashing = colliding && now % 200 < 100;
      ctx.fillStyle = flashing ? '#ffffff' : body.color || '#3b82f6';
      ctx.strokeStyle = '#1e293b';
      ctx.lineWidth = 2;
      ctx.beginPath();

      if (body.type === 'circle') {
        ctx.arc(0, 0, Math.max(0, finiteOr(body.radius, 20)), 0, Math.PI * 2);
      } else {
        const width = Math.max(0, finiteOr(body.width, 40));
        const height = Math.max(0, finiteOr(body.height, 40));
        ctx.rect(-width / 2, -height / 2, width, height);
      }

      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }

  play() {
    if (this.isPlaying) return;
    this.isPlaying = true;
    this.lastTimestamp = performance.now();
    const loop = (timestamp) => {
      if (!this.isPlaying) return;
      const dt = Math.min(0.1, Math.max(0, (timestamp - this.lastTimestamp) / 1000));
      this.lastTimestamp = timestamp;
      this.currentTime += dt * this.speed;
      if (this.physicsEngine) {
        this.physicsEngine.step(dt * this.speed);
        this.physicsBodies = this.physicsEngine.getRenderables();
      }
      if (this.currentTime >= this.project.duration) {
        if (this.loop) {
          this.currentTime = 0;
          this.setPhysics(this.project);
        }
        else { this.currentTime = this.project.duration; this.isPlaying = false; }
      }
      this.renderFrame(this.currentTime);
      if (this.isPlaying) this.animationFrameId = requestAnimationFrame(loop);
    };
    this.animationFrameId = requestAnimationFrame(loop);
  }

  pause() {
    this.isPlaying = false;
    if (this.animationFrameId) { cancelAnimationFrame(this.animationFrameId); this.animationFrameId = null; }
  }

  seek(time) {
    const requestedTime = finiteOr(time, this.currentTime);
    this.currentTime = Math.max(0, Math.min(requestedTime, this.project.duration));
    this.simulatePhysicsTo(this.currentTime);
    this.renderFrame(this.currentTime);
  }

  stop() {
    this.pause();
    this.currentTime = 0;
    this.setPhysics(this.project);
    this.renderFrame(0);
  }

   async exportToMP4(options = {}) {
     const {
       fps = this.project.fps,
       width = this.project.width,
       height = this.project.height,
       duration = this.project.duration,
       audioTracks = this.project.audioTracks,
       onProgress = this.onExportProgress,
       fileHandle = null,
       signal,
     } = options;
     if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
       throw new Error('This app runtime does not provide offline video encoding. Use the latest Yogatik desktop app or Chromium-based browser.');
     }
     if (![fps, width, height, duration].every(Number.isFinite) || fps < 1 || fps > 120 || width < 16 || height < 16 || width > 8192 || height > 8192 || duration <= 0 || duration > 10_800) {
       throw new Error('Export dimensions, frame rate, or duration are outside supported limits.');
     }
     if (!fileHandle && duration > 60) {
       throw new Error('Long exports need direct-to-disk saving. Use a Chromium desktop runtime, where Yogatik can stream the MP4 to a file instead of consuming system memory.');
     }

     const canvas = this.canvasRef.current;
     if (!canvas || !this.ctx) throw new Error('The animation preview canvas is unavailable. Reopen the studio and try again.');
     const totalFrames = Math.ceil(duration * fps);
     const frameDurationUs = 1_000_000 / fps;
     let writable = null;
     let muxer = null;
     let encoder = null;
     let audioEncoder = null;
     let encodeError = null;
     let audioEncodeError = null;
     const previousTime = this.currentTime;
     try {
       await this.preloadImages();
       if (signal?.aborted) throw Object.assign(new Error('Export cancelled.'), { name: 'AbortError' });
       const mp4 = await import('mp4-muxer');
       const audioStems = [];
       const audioSampleRate = 44_100;
       let decodedAudioSamples = 0;
       for (const track of audioTracks || []) {
         if (!track.src) continue;
         const samples = await this.decodeAudioFromSrc(track.src);
         if (!samples?.length) continue;
         if (samples.length > audioSampleRate * 600) throw new Error(`Audio asset “${track.name || 'Audio'}” is longer than 10 minutes. Trim it to a shorter source and enable Loop for music/ambience.`);
         decodedAudioSamples += samples.length;
         if (decodedAudioSamples > audioSampleRate * 1800) throw new Error('The combined audio source clips exceed 30 minutes. Shorten or reuse loopable music/ambience clips to keep long-form rendering memory-safe.');
         audioStems.push({ track, samples, startSample: Math.max(0, Math.round((Number(track.startTime) || 0) * audioSampleRate)), gain: Math.max(0, Math.min(2, Number(track.volume) || 0)) });
       }
       if (audioStems.length && typeof AudioEncoder === 'undefined') throw new Error('This runtime cannot encode audio into MP4. Use a current Chromium desktop runtime with WebCodecs audio support.');
       if (fileHandle) writable = await fileHandle.createWritable();
       const target = fileHandle
         ? new mp4.FileSystemWritableFileStreamTarget(writable)
         : new mp4.ArrayBufferTarget();
       const codec = await pickAnimationCodec({ width, height, framerate: fps, bitrate: Math.min(24_000_000, Math.max(2_000_000, width * height * fps * 0.12)) });
       if (!codec) throw new Error('This device has no supported MP4 video encoder for the selected dimensions and frame rate.');
       const muxerCodec = /^avc/i.test(codec) ? 'avc' : /^vp09/i.test(codec) ? 'vp9' : /^av01/i.test(codec) ? 'av1' : 'avc';
       let audioCodec = null;
       if (audioStems.length) {
         try {
           const supported = await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: audioSampleRate, numberOfChannels: 1, bitrate: 128_000 });
           if (supported.supported) audioCodec = 'aac';
         } catch { /* report a useful error below */ }
         if (!audioCodec) throw new Error('This device cannot encode AAC audio for MP4. Try the latest Yogatik desktop build or export without audio.');
       }
       muxer = new mp4.Muxer({
         target,
         video: { codec: muxerCodec, width, height, frameRate: fps },
         ...(audioCodec ? { audio: { codec: audioCodec, numberOfChannels: 1, sampleRate: audioSampleRate } } : {}),
         fastStart: fileHandle ? 'fragmented' : 'in-memory',
       });
       encoder = new VideoEncoder({
         output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
         error: error => { encodeError = error; },
       });
       if (audioCodec) {
         audioEncoder = new AudioEncoder({
           output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
           error: error => { audioEncodeError = error; },
         });
         audioEncoder.configure({ codec: 'mp4a.40.2', sampleRate: audioSampleRate, numberOfChannels: 1, bitrate: 128_000 });
       }
       encoder.configure({ codec, width, height, framerate: fps, bitrate: Math.min(24_000_000, Math.max(2_000_000, width * height * fps * 0.12)), latencyMode: 'quality' });
       const keyFrameInterval = Math.max(1, Math.round(fps * 2));
       const audioTotalSamples = audioStems.length ? Math.ceil(duration * audioSampleRate) : 0;
       let frameIndex = 0;
       let physicsTime = 0;
       const exportPhysicsEngine = this.createPhysicsEngine(this.project, { notifyCollisions: false });
       let dialogueEnvelope = 0;
       const samplesPerBlock = audioSampleRate; // interleave tracks in bounded one-second windows
       for (let sampleStart = 0; sampleStart < Math.max(totalFrames ? duration : 0, audioStems.length ? duration : 0) * audioSampleRate; sampleStart += samplesPerBlock) {
         if (signal?.aborted) throw Object.assign(new Error('Export cancelled.'), { name: 'AbortError' });
         if (encodeError || audioEncodeError) throw encodeError || audioEncodeError;
         const timeEnd = (sampleStart + samplesPerBlock) / audioSampleRate;
         while (frameIndex < totalFrames && frameIndex / fps < timeEnd) {
           const frameTime = frameIndex / fps;
           if (exportPhysicsEngine && frameTime > physicsTime) {
             exportPhysicsEngine.step(frameTime - physicsTime);
             physicsTime = frameTime;
           }
           this.renderFrame(frameTime, { showPlayhead: false, physicsEngine: exportPhysicsEngine });
           const frame = new VideoFrame(canvas, { timestamp: Math.round(frameIndex * frameDurationUs), duration: Math.round(frameDurationUs) });
           try { encoder.encode(frame, { keyFrame: frameIndex % keyFrameInterval === 0 }); } finally { frame.close(); }
           frameIndex++;
           while (encoder.encodeQueueSize > 6) await new Promise(resolve => setTimeout(resolve, 0));
         }

         if (audioStems.length && sampleStart < audioTotalSamples) {
           const sampleEnd = Math.min(audioTotalSamples, sampleStart + samplesPerBlock);
           const count = sampleEnd - sampleStart;
           const dialogue = new Float32Array(count);
           const background = new Float32Array(count);
           const effects = new Float32Array(count);
           for (const stem of audioStems) {
             const isDialogue = stem.track.role === 'dialogue';
             const isMusicBed = stem.track.role === 'music' || stem.track.role === 'ambience';
             const loop = !!stem.track.loop && stem.samples.length > 0;
             const fadeInSamples = Math.max(0, Number(stem.track.fadeIn) || 0) * audioSampleRate;
             const fadeOutSamples = Math.max(0, Number(stem.track.fadeOut) || 0) * audioSampleRate;
             const blockSourceStart = sampleStart - stem.startSample;
             const firstActiveSample = Math.max(0, -blockSourceStart);
             const lastActiveSample = loop ? count : Math.min(count, stem.samples.length - blockSourceStart);
             for (let offset = firstActiveSample; offset < lastActiveSample; offset++) {
               const sourceOffset = blockSourceStart + offset;
               const local = loop ? sourceOffset % stem.samples.length : sourceOffset;
               let gain = stem.gain;
               // Fade only once when a looping bed begins, not at every loop boundary.
               if (fadeInSamples > 0) gain *= Math.min(1, sourceOffset / fadeInSamples);
               if (fadeOutSamples > 0) {
                 const sourceRemain = loop ? Infinity : stem.samples.length - local;
                 const projectRemain = audioTotalSamples - sampleStart - offset;
                 gain *= Math.min(1, sourceRemain / fadeOutSamples, projectRemain / fadeOutSamples);
               }
               const value = stem.samples[local] * gain;
               if (isDialogue) dialogue[offset] += value;
               else if (isMusicBed) background[offset] += value;
               else effects[offset] += value;
             }
           }
           const samplesPerDuckWindow = 441;
           const mixed = new Float32Array(count);
           for (let offset = 0; offset < count; offset += samplesPerDuckWindow) {
             const end = Math.min(count, offset + samplesPerDuckWindow);
             let energy = 0;
             for (let index = offset; index < end; index++) energy += dialogue[index] * dialogue[index];
             const rms = Math.sqrt(energy / Math.max(1, end - offset));
             const target = rms >= 0.018 ? 1 : 0;
             const coefficient = 1 / (target > dialogueEnvelope ? 0.08 : 0.35);
             dialogueEnvelope += (target - dialogueEnvelope) * Math.min(1, coefficient * ((end - offset) / samplesPerDuckWindow) * 0.01);
             const duck = 1 - dialogueEnvelope * 0.68;
             for (let index = offset; index < end; index++) {
               const raw = dialogue[index] + background[index] * duck + effects[index];
               mixed[index] = raw / (1 + Math.max(0, Math.abs(raw) - 0.85) * 0.45);
             }
           }
           for (let offset = 0; offset < mixed.length; offset += 4096) {
             if (audioEncodeError) throw audioEncodeError;
             const slice = mixed.subarray(offset, Math.min(mixed.length, offset + 4096));
             const audioData = new AudioData({
               format: 'f32-planar', sampleRate: audioSampleRate, numberOfFrames: slice.length, numberOfChannels: 1,
               timestamp: Math.round(((sampleStart + offset) / audioSampleRate) * 1e6), data: slice.slice(),
             });
             audioEncoder.encode(audioData);
             audioData.close();
             while (audioEncoder.encodeQueueSize > 12) await new Promise(resolve => setTimeout(resolve, 0));
           }
         }
         const completedFrames = Math.min(frameIndex, totalFrames);
         onProgress?.(Math.min(1, Math.max(completedFrames / Math.max(1, totalFrames), (sampleStart + samplesPerBlock) / Math.max(1, duration * audioSampleRate))));
       }
       await encoder.flush();
       if (audioEncoder) await audioEncoder.flush();
       if (encodeError) throw encodeError;
       if (audioEncodeError) throw audioEncodeError;
       muxer.finalize();
       if (writable) {
         await writable.close();
         writable = null;
         return { savedToFile: true, frames: totalFrames, mime: 'video/mp4' };
       }
       return { blob: new Blob([target.buffer], { type: 'video/mp4' }), frames: totalFrames, mime: 'video/mp4' };
     } catch (error) {
       if (writable) { await writable.abort().catch(() => {}); writable = null; }
       throw error;
     } finally {
       try { if (encoder && encoder.state !== 'closed') encoder.close(); } catch { /* encoder already closed */ }
       try { if (audioEncoder && audioEncoder.state !== 'closed') audioEncoder.close(); } catch { /* encoder already closed */ }
       this.renderFrame(previousTime);
     }
  }

  /**
   * Fallback export using MediaRecorder + canvas.captureStream() to produce a WebM video.
   * Used when mp4-muxer is not installed.
   */
  async exportToWebM(width, height, duration, fps, audioBuffer = null) {
    if (typeof MediaRecorder === 'undefined') throw new Error('This browser does not support WebM recording.');
    if (![fps, width, height, duration].every(Number.isFinite) || fps < 1 || fps > 120 || width < 16 || height < 16 || width > 8192 || height > 8192 || duration <= 0 || duration > 10_800) {
      throw new Error('Export dimensions, frame rate, or duration are outside supported limits.');
    }
    if (duration > 60) {
      throw new Error('WebM fallback exports are limited to 60 seconds because they must remain in memory. Use MP4 export with direct-to-disk saving for longer videos.');
    }
    const previewCanvas = this.canvasRef.current;
    if (!previewCanvas) throw new Error('The animation preview canvas is unavailable.');
    const previousTime = this.currentTime;
    // Create an offscreen canvas and capture its stream
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx || typeof canvas.captureStream !== 'function') throw new Error('This browser cannot capture a canvas for WebM export.');

    const stream = canvas.captureStream(fps);
    let audioContext = null;
    let audioSource = null;
    if (audioBuffer?.samples?.length) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (AudioContextClass && typeof stream.addTrack === 'function') {
        audioContext = new AudioContextClass();
        const decoded = audioContext.createBuffer(1, audioBuffer.samples.length, audioBuffer.sampleRate || 44100);
        const channel = decoded.getChannelData(0);
        for (let i = 0; i < audioBuffer.samples.length; i++) channel[i] = audioBuffer.samples[i] / 32768;
        audioSource = audioContext.createBufferSource();
        audioSource.buffer = decoded;
        const destination = audioContext.createMediaStreamDestination();
        audioSource.connect(destination);
        for (const track of destination.stream.getAudioTracks()) stream.addTrack(track);
      }
    }
    const mimeType = ['video/webm; codecs=vp9', 'video/webm; codecs=vp8', 'video/webm']
      .find(type => !MediaRecorder.isTypeSupported || MediaRecorder.isTypeSupported(type));
    if (!mimeType) {
      for (const track of stream.getTracks()) track.stop();
      throw new Error('This browser cannot record a supported WebM video format.');
    }
    const recorder = new MediaRecorder(stream, { mimeType });
    const chunks = [];
    const exportPhysicsEngine = this.createPhysicsEngine(this.project, { notifyCollisions: false });
    let physicsTime = 0;

    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };

    return new Promise((resolve, reject) => {
      const cleanup = async () => {
        for (const track of stream.getTracks()) track.stop();
        if (audioContext && audioContext.state !== 'closed') await audioContext.close().catch(() => {});
      };
      const restorePreview = () => {
        this.currentTime = previousTime;
        this.renderFrame(previousTime);
      };
      recorder.onstop = async () => { await cleanup(); restorePreview(); resolve(new Blob(chunks, { type: 'video/webm' })); };
      recorder.onerror = async (e) => { await cleanup(); restorePreview(); reject(e.error || new Error('WebM export failed.')); };

      recorder.start();
      if (audioSource) {
        audioContext.resume().then(() => audioSource.start()).catch(error => console.warn('Could not start WebM export audio:', error));
      }

      const totalFrames = Math.ceil(duration * fps);
      const frameDuration = 1000 / fps;
      let frame = 0;

      const nextFrame = () => {
        if (frame >= totalFrames) {
          recorder.stop();
          return;
        }
        const time = frame / fps;
        if (exportPhysicsEngine && time > physicsTime) {
          exportPhysicsEngine.step(time - physicsTime);
          physicsTime = time;
        }
        this.renderFrame(time, { showPlayhead: false, physicsEngine: exportPhysicsEngine });
        ctx.drawImage(previewCanvas, 0, 0, width, height);
        frame++;
        setTimeout(nextFrame, frameDuration);
      };

      nextFrame();
    });
  }

   async mixAudioTracks(tracks, duration) {
     const sampleRate = 44100;
     const totalSamples = Math.ceil(duration * sampleRate);
     const mixBuffer = new Float32Array(totalSamples);
     const stems = [];
     for (const track of tracks) {
       if (!track.src || track.src.length === 0) continue;
       try {
         const samples = await this.decodeAudioFromSrc(track.src);
         if (!samples?.length) continue;
         stems.push({
           track,
           samples,
           startSample: Math.max(0, Math.floor((Number(track.startTime) || 0) * sampleRate)),
           gain: Number.isFinite(Number(track.volume)) ? Math.max(0, Math.min(2, Number(track.volume))) : 1,
         });
       } catch (err) { console.warn(`Failed to mix track ${track.name}:`, err); }
     }

     // Use dialogue-track activity as a side-chain signal. Analyze short RMS
     // windows, then smooth the gain changes to avoid audible pumping/clicks.
     const dialogueActivity = new Float32Array(Math.ceil(totalSamples / 441)); // 10 ms buckets
     for (const stem of stems.filter(item => item.track.role === 'dialogue')) {
       for (let offset = 0; offset < stem.samples.length; offset += 441) {
         const outputStart = stem.startSample + offset;
         if (outputStart >= totalSamples) break;
         const end = Math.min(stem.samples.length, offset + 441, totalSamples - stem.startSample);
         let energy = 0;
         for (let index = offset; index < end; index++) energy += stem.samples[index] * stem.samples[index];
         const rms = end > offset ? Math.sqrt(energy / (end - offset)) : 0;
         const bucket = Math.floor(outputStart / 441);
         if (bucket < dialogueActivity.length) dialogueActivity[bucket] = Math.max(dialogueActivity[bucket], rms);
       }
     }
     const duckGain = new Float32Array(dialogueActivity.length);
     let envelope = 0;
     const attack = 0.08; // 80 ms
     const release = 0.35; // 350 ms
     for (let index = 0; index < dialogueActivity.length; index++) {
       const target = dialogueActivity[index] >= 0.018 ? 1 : 0;
       const coefficient = 1 / (target > envelope ? attack : release);
       envelope += (target - envelope) * Math.min(1, coefficient * 0.01);
       duckGain[index] = 1 - envelope * 0.68; // reduce music/ambience by about 10 dB
     }

     for (const stem of stems) {
       const shouldDuck = stem.track.role === 'music' || stem.track.role === 'ambience';
       for (let index = 0; index < stem.samples.length; index++) {
         const outputIndex = stem.startSample + index;
         if (outputIndex >= totalSamples) break;
         const sidechain = shouldDuck ? duckGain[Math.floor(outputIndex / 441)] || 1 : 1;
         mixBuffer[outputIndex] += stem.samples[index] * stem.gain * sidechain;
       }
     }

     let maxVal = 0;
     for (let i = 0; i < mixBuffer.length; i++) maxVal = Math.max(maxVal, Math.abs(mixBuffer[i]));
     if (maxVal > 1) {
       for (let i = 0; i < mixBuffer.length; i++) mixBuffer[i] /= maxVal;
     }

     const int16Buffer = new Int16Array(totalSamples);
     for (let i = 0; i < mixBuffer.length; i++) int16Buffer[i] = mixBuffer[i] * 32767;

     return { samples: int16Buffer, sampleRate: sampleRate, channelCount: 1, bitDepth: 16 };
   }

   async decodeAudioFromSrc(src) {
     try {
       const AudioContextClass = window.AudioContext || window.webkitAudioContext;
       if (!AudioContextClass) throw new Error('This browser does not support audio decoding.');
       const response = await fetch(src);
       if (!response.ok) throw new Error(`Audio file could not be loaded (${response.status}).`);
       const encoded = await response.arrayBuffer();
       const context = new AudioContextClass();
       try {
         // Browser decoding supports the actual recorder formats (WebM/Opus,
         // Ogg, MP3, and WAV) instead of assuming every source is MP3.
         const decoded = await context.decodeAudioData(encoded.slice(0));
         const mono = new Float32Array(decoded.length);
         for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
           const samples = decoded.getChannelData(channel);
           for (let index = 0; index < decoded.length; index++) mono[index] += samples[index] / decoded.numberOfChannels;
         }
         if (decoded.sampleRate === 44100) return mono;
         const targetLength = Math.ceil(mono.length * 44100 / decoded.sampleRate);
         const converted = new Float32Array(targetLength);
         for (let index = 0; index < targetLength; index++) {
           const sourcePosition = index * decoded.sampleRate / 44100;
           const before = Math.floor(sourcePosition);
           const after = Math.min(mono.length - 1, before + 1);
           const blend = sourcePosition - before;
           converted[index] = mono[before] * (1 - blend) + mono[after] * blend;
         }
         return converted;
       } finally {
         await context.close().catch(() => {});
       }
     } catch (err) { console.warn('decodeAudioFromSrc failed:', err); throw err; }
   }

}

export default {
  createProject,
  createLayer,
  createAudioTrack,
  sampleKeyframes,
  interpolate,
  AnimationEngine,
};
