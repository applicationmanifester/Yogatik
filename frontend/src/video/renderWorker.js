/**
 * Web Worker entry point for off-main-thread video encoding.
 *
 * The main thread posts a fully-prepared render spec (normalized timeline +
 * ImageBitmap scene stills + narration PCM) and this worker paints frames onto
 * an OffscreenCanvas and encodes via WebCodecs, reporting progress back. The
 * UI thread is never blocked by the encode loop.
 *
 * Communication protocol:
 *   postMessage({ type: 'START', payload: { ...renderArgs } }, transferList)
 *   postMessage({ type: 'ABORT' })
 *   postMessage({ type: 'PROGRESS', payload: { frame, total, percent } })
 *   postMessage({ type: 'DONE', payload: { blob, mime, encoder, durationMs } }, [blob])
 *   postMessage({ type: 'ERROR', payload: { message } })
 */

const { parentPort } = typeof self !== 'undefined' && self
  ? (typeof self.parentPort !== 'undefined' ? self.parentPort : null)
  : null;

let abort = false;

function post(type, payload, transfer) {
  if (parentPort) parentPort.postMessage({ type, payload }, transfer);
  else if (typeof self !== 'undefined' && self.postMessage) {
    self.postMessage({ type, payload }, transfer);
  }
}

// Lazily import the heavy modules inside the worker so nothing rides the
// initial bundle.
async function loadDeps() {
  const [timelineMod, drawMod, encodeMod, physicsMod, spritesMod] =
    await Promise.all([
      import('./timeline.js'),
      import('./draw.js'),
      import('./encode.js'),
      import('./physics.js'),
      import('./sprites.js'),
    ]);
  return {
    timeline: timelineMod,
    draw: drawMod,
    encode: encodeMod,
    physics: physicsMod,
    sprites: spritesMod,
  };
}

/** Main render loop running in the worker. */
async function runRender(args) {
  abort = false;
  const {
    timeline, draw, encode, physics, sprites,
  } = await loadDeps();

  const { normalizeSpec, frameAt } = timeline;

  const {
    spec: rawSpec,
    images = [],                  // [{ sceneIndex, bitmap }] transferred ImageBitmaps
    audio = null,                 // { pcm: Float32Array, sampleRate } (pcm transferred)
    quality,
  } = args;

  // Normalize spec deterministically (same as the main-thread path).
  let spec;
  try {
    spec = normalizeSpec(rawSpec);
  } catch (e) {
    post('ERROR', { message: `Invalid spec: ${e.message}` });
    return;
  }

  // Attach transferred ImageBitmap stills to their scenes so paintFrame can
  // drawImage them on the OffscreenCanvas.
  for (const { sceneIndex, bitmap } of images) {
    const scene = spec.scenes[sceneIndex];
    if (scene) scene._image = bitmap;
  }

  const canvas = new OffscreenCanvas(spec.width, spec.height);
  const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
  if (!ctx) {
    post('ERROR', { message: 'OffscreenCanvas 2D is unavailable in this worker.' });
    return;
  }

  // ── Physics / sprite groups (mirrors the main-thread setup) ──
  const sceneGroups = new Map();
  spec.scenes.forEach((scene, i) => {
    const bodies = scene.bodies || scene.objects || [];
    const spritesList = scene.sprites || [];
    if (!bodies.length && !spritesList.length) return;
    const world = new physics.World({
      boundsW: spec.width, boundsH: spec.height,
      gravityX: scene.gravityX ?? 0, gravityY: scene.gravityY ?? 980,
    });
    const group = new sprites.WorldSpriteGroup(world);
    world.subSteps = scene.subSteps ?? 8;
    ;(scene.events || []).forEach(rule => group.on(rule));
    group.onSpawn = (action, ev) => {
      if (!action.spriteId && !action.bodyId) return null;
      const body = action.bodyId ? world.get(action.bodyId) : null;
      const spriteBody = body ?? new physics.Body(action.spriteId ?? `spawn-${i}-${group.frame}`, {
        x: action.x ?? (ev?.bodyA ? world.get(ev.bodyA)?.pos.x : spec.width / 2),
        y: action.y ?? (ev?.bodyA ? world.get(ev.bodyA)?.pos.y : spec.height / 2),
        vx: action.vx ?? 0, vy: action.vy ?? 0,
        radius: action.radius ?? 12, color: action.color ?? '#ff6b35',
        static: action.static ?? false,
      });
      if (!world.get(spriteBody.id)) world.add(spriteBody);
      return new sprites.Sprite(action.spriteId ?? spriteBody.id, spriteBody,
        sprites.makeSpriteDrawFn(action.draw ?? 'circle', action.label ?? spriteBody.id, action.color ?? '#ff6b35', action.fontSize), {
          alpha: action.alpha ?? 1, scale: action.scale ?? 1, ttl: action.ttl ?? Infinity,
        });
    };
    bodies.forEach(bdef => {
      world.add(new physics.Body(bdef.id, {
        type: bdef.type, x: bdef.x, y: bdef.y, vx: bdef.vx, vy: bdef.vy,
        mass: bdef.mass, gravityScale: bdef.gravityScale, friction: bdef.friction,
        bounciness: bdef.bounciness, static: bdef.static, collidable: bdef.collidable,
        radius: bdef.radius, width: bdef.width, height: bdef.height, color: bdef.color,
      }));
    });
    spritesList.forEach(sdef => {
      const body = world.get(sdef.body) || new physics.Body(sdef.body, { x: spec.width / 2, y: spec.height / 2 });
      if (!world.get(sdef.body)) world.add(body);
      group.add(new sprites.Sprite(sdef.id, body, sprites.makeSpriteDrawFn(sdef.draw, sdef.label, sdef.color, sdef.fontSize), {
        alpha: sdef.alpha, scale: sdef.scale, zIndex: sdef.zIndex ?? 0, ttl: sdef.ttl,
      }));
    });
    sceneGroups.set(i, group);
  });

  // ── Encode ──
  const started = performance.now();
  let result;
  let lastProgressPercent = -10;
  try {
    const initialScene = spec.scenes.find(s => s.type !== 'title' && s.type !== 'outro') || spec.scenes[0];
    result = await encode.encodeVideo({
      canvas,
      totalFrames: spec.totalFrames,
      fps: spec.fps,
      quality,
      audio,
      signal: { get aborted() { return abort } },  // live boolean, not a function
      scene: initialScene,
      onProgress: ({ frame, total }) => {
        if (abort) return;
        const percent = total ? Math.floor((frame / total) * 10) * 10 : 100;
        if (percent > lastProgressPercent) {
          lastProgressPercent = percent;
          post('PROGRESS', { frame, total, percent });
        }
      },
      drawFrame: async (i) => {
        if (abort) return;
        const sceneIdx = spec.scenes.findIndex(s => i >= s.startFrame && i < s.endFrame);
        const group = sceneIdx >= 0 ? sceneGroups.get(sceneIdx) : null;
        const frameTime = frameAt(spec, i);
        if (group) {
          const scene = spec.scenes[sceneIdx];
          const localTime = frameTime.t * scene.seconds;
          const targetSteps = Math.floor(localTime * 60);
          if ((group._renderedSteps || 0) > targetSteps) {
            group.world.bodies = [];
            group.sprites = [];
            // Rebuild bodies/sprites from the (already-normalized) spec scene.
            ;(scene.bodies || scene.objects || []).forEach((bdef) => {
              group.world.add(new physics.Body(bdef.id, {
                type: bdef.type, x: bdef.x, y: bdef.y, vx: bdef.vx, vy: bdef.vy,
                mass: bdef.mass, gravityScale: bdef.gravityScale, friction: bdef.friction,
                bounciness: bdef.bounciness, static: bdef.static, collidable: bdef.collidable,
                radius: bdef.radius, width: bdef.width, height: bdef.height, color: bdef.color,
              }));
            });
            ;(scene.sprites || []).forEach((sdef) => {
              const body = group.world.get(sdef.body) || new physics.Body(sdef.body, { x: spec.width / 2, y: spec.height / 2 });
              if (!group.world.get(sdef.body)) group.world.add(body);
              group.add(new sprites.Sprite(sdef.id, body, sprites.makeSpriteDrawFn(sdef.draw, sdef.label, sdef.color, sdef.fontSize), {
                alpha: sdef.alpha, scale: sdef.scale, zIndex: sdef.zIndex ?? 0, ttl: sdef.ttl,
              }));
            });
            group.frame = 0;
          }
          const steps = Math.max(0, targetSteps - (group._renderedSteps || 0));
          for (let step = 0; step < steps; step++) group.step(1 / 60);
          group._renderedSteps = targetSteps;
          ;(spec.scenes[sceneIdx].events || []).filter(e => e.on === 'frame' && e.atFrame == null).forEach(rule => {
            group.runActions(rule.then, { type: 'frame', frame: group.frame });
          });
        }
        const scene = spec.scenes[sceneIdx];
        const sceneTime = frameTime.t * scene.seconds;
        const mouth = scene?._lipsyncBySpeaker
          ? { bySpeaker: Object.fromEntries(Object.entries(scene._lipsyncBySpeaker).map(([speakerId, track]) => [speakerId, track.mouthStateAt(sceneTime)])) }
          : scene?._lipsync ? scene._lipsync.mouthStateAt(sceneTime) : null;
        await draw.paintFrame(ctx, spec, frameTime, mouth, group);
      },
    });
  } catch (e) {
    post('ERROR', { message: e?.name === 'AbortError' ? 'Stopped' : `Video encoding failed: ${e?.message || e}` });
    return;
  }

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
  }, result.blob ? [result.blob] : undefined);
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
