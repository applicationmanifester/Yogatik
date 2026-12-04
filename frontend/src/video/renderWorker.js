/**
 * Web Worker entry point for off-main-thread video encoding.
 *
 * The main thread posts scene specs + audio PCM; this worker paints frames
 * onto an OffscreenCanvas and encodes via WebCodecs, reporting progress back.
 * This keeps the UI responsive during multi-minute renders.
 *
 * Communication protocol:
 *   postMessage({ type: 'START', payload: { ...renderArgs } })
 *   postMessage({ type: 'ABORT' })
 *   postMessage({ type: 'PROGRESS', payload: { frame, total, percent } })
 *   postMessage({ type: 'DONE', payload: { blob, mime, durationMs } })
 *   postMessage({ type: 'ERROR', payload: { message } })
 */

const { parentPort } = typeof self !== 'undefined' && self
  ? (typeof self.parentPort !== 'undefined' ? self.parentPort : null)
  : null;

let abort = false;

function post(type, payload) {
  if (parentPort) parentPort.postMessage({ type, payload });
  else if (typeof self !== 'undefined' && self.postMessage) {
    self.postMessage({ type, payload });
  }
}

// Lazily import the heavy modules inside the worker.
async function loadDeps() {
  const [timelineMod, animateMod, encodeMod, speechMod] = await Promise.all([
    import('./timeline.js'),
    import('./animate.js'),
    import('./encode.js'),
    import('./speech.js'),
  ]);
  return { timeline: timelineMod, animate: animateMod, encode: encodeMod, speech: speechMod };
}

/** Main render loop running in the worker. */
async function runRender(args) {
  abort = false;
  const { timeline, animate, encode, speech } = await loadDeps();

  const {
    scenes, fps = 30, width = 1280, height = 720,
    aspect_ratio = '16:9', theme = 'dark', narration = null,
    voice = 'af_heart', speed = 1, soundtrack = 'ambient',
    quality = 'high', camera: camSpec = null,
  } = args;

  const { normalizeSpec, LIMITS, THEMES } = timeline;

  // Normalize spec deterministically.
  let spec;
  try {
    spec = normalizeSpec({
      scenes, fps, width, height, aspect_ratio,
    });
  } catch (e) {
    post('ERROR', { message: `Invalid spec: ${e.message}` });
    return;
  }

  const themeObj = THEMES[theme] || THEMES.dark;
  const canvas = new OffscreenCanvas(spec.width, spec.height);
  const ctx = canvas.getContext('2d', { alpha: false });

  // Create camera from spec
  const { createCameraFromSpec } = await import('./camera.js');
  const camera = createCameraFromSpec(camSpec);

  // Synthesize narration if provided
  let audioPcm = null;
  let audioSampleRate = speech.SAMPLE_RATE;
  let lipSync = null;

  if (narration) {
    const sceneNarration = scenes.map((s) => ({
      text: s.narration || narration,
      seconds: s.seconds || 6,
    }));
    const plan = speech.planNarration ? speech.planNarration(sceneNarration) : null;

    // Synthesize each scene's narration
    const clips = [];
    for (let i = 0; i < scenes.length; i++) {
      if (abort) break;
      const res = await speech.synthesizeScene(scenes[i].narration || narration, {
        voice, speed,
      });
      clips.push(res);
    }

    if (clips.length) {
      const totalSamples = clips.reduce((sum, c) => sum + c.pcm.length, 0);
      audioPcm = new Float32Array(totalSamples);
      let offset = 0;
      for (const c of clips) {
        audioPcm.set(c.pcm, offset);
        offset += c.pcm.length;
      }
      audioSampleRate = clips[0].sampleRate;

      // Build lip-sync from cues (crude phoneme fallback)
      const allCues = clips.flatMap((c, ci) => c.cues.map(cue => ({
        ...cue,
        sceneIndex: ci,
      })));
      lipSync = new (await import('./lipSync.js')).LipSync();
      lipSync.setPhonemes(
        allCues.map(c => ({
          phoneme: 'AA',
          start: c.start,
          end: c.end,
        }))
      );
    }
  }

  // Compute per-scene frame offsets
  const sceneFrameOffsets = [];
  let cursor = 0;
  for (const s of spec.scenes) {
    sceneFrameOffsets.push(cursor);
    const sceneDur = s.duration || spec.durationSec / Math.max(1, spec.scenes.length);
    cursor += Math.round(sceneDur * spec.fps);
  }

  /** Draw a single actor with optional lip-sync mouth overlay. */
  function drawActorWithLipSync(actor, state, tc, sceneSec) {
    let mouthOverlay = null;
    if (lipSync && actor.cartoon) {
      mouthOverlay = lipSync.mouthStateAtProgress(tc, sceneSec);
    }
    animate.drawActorShape(ctx, actor, state, tc * sceneSec, {
      W: spec.width,
      H: spec.height,
      theme: themeObj,
      style: actor.style || 'flat',
    });

    // Draw mouth overlay for cartoon characters
    if (mouthOverlay) {
      const mx = state.x;
      const my = state.y - (actor.size || 60) * 0.35;
      const mW = (actor.size || 60) * 0.5 * mouthOverlay.openness;
      const mH = (actor.size || 60) * 0.25 * mouthOverlay.openness;
      ctx.save();
      ctx.translate(mx, my);
      ctx.fillStyle = '#000000'; // mouth interior
      ctx.beginPath();
      ctx.ellipse(0, 0, mW / 2, mH / 2, 0, 0, Math.PI * 2);
      ctx.fill();
      // Upper lip
      ctx.strokeStyle = '#333333';
      ctx.lineWidth = Math.max(2, mW * 0.15);
      ctx.beginPath();
      ctx.moveTo(-mW / 2, -mH / 4);
      ctx.quadraticCurveTo(0, -mH / 4 + mH * 0.25 * mouthOverlay.openness, mW / 2, -mH / 4);
      ctx.stroke();
      ctx.restore();
    }
  }

  /** Draw title/heading text pill. */
  function drawTextOverlay(scene, tc) {
    const title = scene.heading || scene.title || scene.text;
    if (!title) return;
    const S = Math.min(spec.width, spec.height);
    const size = Math.max(16, S * 0.045);
    ctx.save();
    ctx.font = `700 ${Math.round(size)}px ${themeObj.font}`;
    ctx.textAlign = 'left';
    ctx.fillStyle = themeObj.fg;
    ctx.globalAlpha = Math.min(1, tc * 4);
    ctx.fillText(String(title), spec.width * 0.05, spec.height * 0.09);
    ctx.restore();
  }

  function drawFrame(frameIndex) {
    if (abort) return;

    // Determine which scene this frame belongs to
    let sceneIdx = 0;
    for (let i = spec.scenes.length - 1; i >= 0; i--) {
      if (frameIndex >= sceneFrameOffsets[i]) { sceneIdx = i; break; }
    }

    const scene = spec.scenes[sceneIdx];
    const sceneSec = scene.duration || 6;
    const frameInScene = frameIndex - sceneFrameOffsets[sceneIdx];
    const totalFramesInScene = Math.max(1, Math.round(sceneSec * spec.fps));
    const t = frameInScene / totalFramesInScene;
    const tc = Math.min(1, Math.max(0, t));

    const W = spec.width;
    const H = spec.height;
    const S = Math.min(W, H);

    // Clear
    ctx.fillStyle = themeObj.bg;
    ctx.fillRect(0, 0, W, H);

    // Apply camera transform
    const camState = camera.getState(tc);
    camera.apply(ctx, W, H, camState);

    // Draw environment
    animate.drawEnvironment(ctx, scene.environment || 'stage', tc, { W, H, theme: themeObj });

    // Draw particles
    if (scene.particles) animate.drawParticles(ctx, scene.particles, tc, { W, H, theme: themeObj });

    // Draw actors
    const actors = Array.isArray(scene.actors) ? scene.actors : [];
    for (const actor of actors) {
      const state = animate.evalActorState(actor, tc, sceneSec, { W, H, theme: themeObj });
      drawActorWithLipSync(actor, state, tc, sceneSec);
    }

    // Draw title/heading overlay
    drawTextOverlay(scene, tc);

    // Restore camera
    camera.restore(ctx);
  }

  // ── Encode ──
  const started = performance.now();
  const result = await encode.encodeVideo({
    canvas,
    drawFrame,
    totalFrames: spec.totalFrames,
    fps: spec.fps,
    quality,
    audio: audioPcm ? { pcm: audioPcm, sampleRate: audioSampleRate } : null,
    onProgress: ({ frame, total }) => {
      if (abort) return;
      post('PROGRESS', { frame, total, percent: Math.round((frame / total) * 100) });
    },
  });

  if (abort) {
    post('ERROR', { message: 'Render aborted by user.' });
    return;
  }

  const durationMs = Math.round(performance.now() - started);
  post('DONE', {
    blob: result.blob,
    mime: result.mime,
    encoder: result.encoder,
    durationMs,
    totalFrames: spec.totalFrames,
    fps: spec.fps,
    width: spec.width,
    height: spec.height,
  });
}

// ── Message handling ──
async function onMessage(ev) {
  const { type, payload } = ev.data || {};
  if (type === 'START') {
    abort = false;
    try { await runRender(payload); } catch (e) {
      post('ERROR', { message: e.message || String(e) });
    }
  } else if (type === 'ABORT') {
    abort = true;
  }
}

if (parentPort) parentPort.onmessage = onMessage;
export {};