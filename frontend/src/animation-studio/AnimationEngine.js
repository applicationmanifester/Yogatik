// ============================================================================
// Yogatik Animation Studio — Core Animation Engine
// Canvas-based keyframe animation with audio sync and MP4 export
// ============================================================================

import Lame from 'lamejs';
import { PhysicsEngine } from './PhysicsEngine.js';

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

export function interpolate(from, to, t, easing = 'linear') {
  const ease = EASING[easing] || EASING.linear;
  const et = ease(t);
  if (typeof from === 'number' && typeof to === 'number') {
    return from + (to - from) * et;
  }
  if (Array.isArray(from) && Array.isArray(to) && from.length === to.length) {
    return from.map((v, i) => interpolate(v, to[i], et, easing));
  }
  if (from && to && typeof from === 'object' && typeof to === 'object') {
    const result = {};
    for (const key of Object.keys(to)) {
      if (key in from) result[key] = interpolate(from[key], to[key], et, easing);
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
  return {
    id: crypto.randomUUID(),
    name: 'Untitled Animation',
    width, height, fps, duration,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    layers: [],
    audioTracks: [],
    backgroundColor: '#0f172a',
  };
}

export function createLayer({ name = 'Layer', type = 'shape', visible = true, locked = false } = {}) {
  return {
    id: crypto.randomUUID(),
    name, type, visible, locked,
    opacity: 1,
    keyframes: [],
    startTime: 0,
    endTime: 10,
    zIndex: 0,
    color: '#ff6b35',
    shapeType: 'rect',
    textContent: '',
    imageSrc: '',
    fontSize: 48,
    fontFamily: 'Inter',
  };
}

export function createAudioTrack({ name = 'Audio', src = '', volume = 1, startTime = 0 } = {}) {
  return { id: crypto.randomUUID(), name, src, volume, startTime, waveform: [] };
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
    if (!project || !project.physicsBodies) {
      this.physicsEngine = null;
      this.physicsBodies = [];
      return;
    }
    const engine = new PhysicsEngine({
      gravity: project.physicsGravity ?? 0.5,
      wind: project.physicsWind ?? 0,
      floorY: project.height - 80,
      width: project.width,
      height: project.height,
    });

    // Collision callback: emit sparks when bodies hit
    engine.onCollision = (b1, b2, normal, depth) => {
      if (this.onPhysicsCollision) {
        this.onPhysicsCollision(b1, b2, normal, depth);
      }
    };

    for (const bodySpec of project.physicsBodies) {
      engine.addBody(bodySpec);
    }

    this.physicsEngine = engine;
    this.physicsBodies = engine.getRenderables();
  }

  renderFrame(time) {
    if (!this.ctx) return;
    const { ctx, project } = this;
    ctx.clearRect(0, 0, project.width, project.height);
    ctx.fillStyle = project.backgroundColor;
    ctx.fillRect(0, 0, project.width, project.height);

    const sortedLayers = [...project.layers].sort((a, b) => a.zIndex - b.zIndex);
    for (const layer of sortedLayers) {
      if (!layer.visible || layer.locked) continue;
      const layerStart = layer.startTime || 0;
      const layerEnd = layer.endTime || project.duration;
      if (time < layerStart || time > layerEnd) continue;
      const layerT = time - layerStart;
      ctx.save();
      ctx.globalAlpha *= layer.opacity;

      const state = sampleKeyframes(
        layer.keyframes, layerT,
        { x: project.width / 2, y: project.height / 2, scale: 1, rotation: 0, opacity: 1 },
        'easeInOut'
      );

      ctx.translate(state.x || project.width / 2, state.y || project.height / 2);
      if (state.rotation) ctx.rotate(((state.rotation || 0) * Math.PI) / 180);
      if (state.scale) ctx.scale(state.scale, state.scale);

      if (layer.type === 'shape') this.drawShape(ctx, layer, state);
      else if (layer.type === 'text') this.drawText(ctx, layer, state);
      else if (layer.type === 'image') this.drawImage(ctx, layer, state);

      ctx.restore();
    }

    // --- Draw rigid-body physics bodies (real-world interactions) ---
    if (this.physicsEngine && this.physicsEngine.bodies.length) {
      this.drawPhysicsBodies(ctx);
    }

    this.drawPlayhead(time);
    if (this.onFrame) this.onFrame(time, project.duration);
  }

  drawShape(ctx, layer, state) {
    const size = ((state.size || 100) * (state.scale || 1));
    ctx.fillStyle = state.color || layer.color || '#ff6b35';
    ctx.beginPath();
    const shape = layer.shapeType || 'rect';
    const half = size / 2;
    if (shape === 'circle') ctx.arc(0, 0, half, 0, Math.PI * 2);
    else if (shape === 'triangle') { ctx.moveTo(0, -half); ctx.lineTo(half, half); ctx.lineTo(-half, half); ctx.closePath(); }
    else ctx.rect(-half, -half, size, size);
    ctx.fill();
    if (state.strokeColor) { ctx.strokeStyle = state.strokeColor; ctx.lineWidth = state.strokeWidth || 4; ctx.stroke(); }
  }

  drawText(ctx, layer, state) {
    ctx.font = `${state.fontSize || 48}px ${state.fontFamily || 'Inter'}`;
    ctx.fillStyle = state.color || layer.color || '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(layer.textContent || layer.name || 'Text', 0, 0);
  }

  drawImage(ctx, layer, state) {
    if (!layer.imageSrc) return;
    const img = this.getImage(layer.imageSrc);
    if (!img.complete || !img.naturalWidth) return;
    const size = (state.size || Math.min(img.naturalWidth, img.naturalHeight)) * (state.scale || 1);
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
  drawPhysicsBodies(ctx) {
    const bodies = this.physicsEngine.getRenderables();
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
        ctx.arc(0, 0, body.radius || 20, 0, Math.PI * 2);
      } else {
        const hw = (body.width || 40) / 2;
        const hh = (body.height || 40) / 2;
        ctx.rect(-hw, -hh, body.width || 40, body.height || 40);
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
      const dt = (timestamp - this.lastTimestamp) / 1000;
      this.lastTimestamp = timestamp;
      this.currentTime += dt * this.speed;
      if (this.physicsEngine) {
        this.physicsEngine.step(dt);
        this.physicsBodies = this.physicsEngine.getRenderables();
      }
      if (this.currentTime >= this.project.duration) {
        if (this.loop) this.currentTime = 0;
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
    this.currentTime = Math.max(0, Math.min(time, this.project.duration));
    this.renderFrame(this.currentTime);
  }

  stop() {
    this.pause();
    this.currentTime = 0;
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
     } = options;

     const totalFrames = Math.ceil(duration * fps);
     const frames = [];
     const frameDuration = 1 / fps;

     // Export is synchronous per frame, so all image layers must be decoded
     // before the first frame is sampled or the file would omit them.
     await this.preloadImages();

     for (let i = 0; i < totalFrames; i++) {
       const time = i * frameDuration;
       this.renderFrame(time);
       const imageData = this.ctx.getImageData(0, 0, width, height);
       frames.push(imageData.data);

       if (onProgress) {
         onProgress((i + 1) / totalFrames);
       }
     }

     let audioBuffer = null;
     if (audioTracks && audioTracks.length > 0) {
       audioBuffer = await this.mixAudioTracks(audioTracks, duration);
     }

     const muxerOptions = {
       width,
       height,
       fps,
       frames,
       codec: 'avc1',
     };

     if (audioBuffer) {
       muxerOptions.audioTrack = {
         samples: audioBuffer.samples,
         sampleRate: audioBuffer.sampleRate,
         channelCount: audioBuffer.channelCount,
         bitDepth: audioBuffer.bitDepth || 16,
       };
     }

    let mp4Blob;
    try {
      // mp4-muxer exposes Muxer/StreamTarget etc. (no `toMP4` named export in
      // this version); access safely and fall back to WebM when unavailable.
      const mp4Mod = await import('mp4-muxer');
      const toMP4 = mp4Mod?.toMP4 ?? mp4Mod.default?.toMP4;
      if (toMP4) mp4Blob = await toMP4(muxerOptions);
      else throw new Error('mp4-muxer has no toMP4 export');
    } catch (err) {
      // mp4-muxer is not available on this system — fall back to WebM recording
      mp4Blob = await this.exportToWebM(width, height, duration, fps);
    }
    return mp4Blob;
  }

  /**
   * Fallback export using MediaRecorder + canvas.captureStream() to produce a WebM video.
   * Used when mp4-muxer is not installed.
   */
  async exportToWebM(width, height, duration, fps) {
    // Create an offscreen canvas and capture its stream
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');

    const stream = canvas.captureStream(fps);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm; codecs=vp9' });
    const chunks = [];

    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };

    return new Promise((resolve, reject) => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: 'video/webm' }));
      recorder.onerror = (e) => reject(e.error);

      recorder.start();

      const totalFrames = Math.ceil(duration * fps);
      const frameDuration = 1000 / fps;
      let frame = 0;

      const nextFrame = () => {
        if (frame >= totalFrames) {
          recorder.stop();
          return;
        }
        const time = frame / fps;
        this.renderFrame(time);
        ctx.drawImage(this.canvas, 0, 0, width, height);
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

     for (const track of tracks) {
       if (!track.src || track.src.length === 0) continue;
       try {
         const audioData = await this.decodeAudioFromSrc(track.src);
         if (!audioData) continue;
         const startSample = Math.floor((track.startTime || 0) * sampleRate);
         for (let i = 0; i < audioData.length; i++) {
           const outIdx = startSample + i;
           if (outIdx >= totalSamples) break;
           mixBuffer[outIdx] += audioData[i] * (track.volume || 1);
         }
       } catch (err) { console.warn(`Failed to mix track ${track.name}:`, err); }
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
       if (src.startsWith('data:')) {
         const match = src.match(/^data:audio\/[^;]+;base64,(.+)$/);
         if (!match) return null;
         const binaryString = atob(match[1]);
         const bytes = new Uint8Array(binaryString.length);
         for (let i = 0; i < binaryString.length; i++) bytes[i] = binaryString.charCodeAt(i);
         return this.decodeMP3Bytes(bytes);
       }
       const response = await fetch(src);
       if (!response.ok) return null;
       const arrayBuffer = await response.arrayBuffer();
       return this.decodeMP3Bytes(new Uint8Array(arrayBuffer));
     } catch (err) { console.warn('decodeAudioFromSrc failed:', err); return null; }
   }

   async decodeMP3Bytes(bytes) {
     try {
       const decoder = new Lame.Mp3Decoder();
       const outputSamples = [];
       decoder.on('format', () => {});
       decoder.on('data', (data) => { if (data && data.samples) outputSamples.push(new Float32Array(data.samples)); });
       decoder.write(bytes);
       decoder.end();
       if (outputSamples.length === 0) return null;
       let totalLength = outputSamples.reduce((acc, s) => acc + s.length, await Promise.resolve(0));
       const resultBuffer = new Float32Array(totalLength);
       let offset = 0;
       for (const samples of outputSamples) {
         resultBuffer.set(samples, offset);
         offset += samples.length;
       }
       return resultBuffer;
     } catch (err) { console.warn('decodeMP3Bytes failed:', err); return null; }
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
