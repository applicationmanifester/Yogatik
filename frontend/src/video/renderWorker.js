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
  const [timelineMod, drawMod, encodeMod] =
    await Promise.all([
      import('./timeline.js'),
      import('./draw.js'),
      import('./encode.js'),
    ]);
  return {
    timeline: timelineMod,
    draw: drawMod,
    encode: encodeMod,
  };
}

/** Main render loop running in the worker. */
async function runRender(args) {
  abort = false;
  const {
    timeline, draw, encode,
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
        const frameTime = frameAt(spec, i);
        await draw.paintFrame(ctx, spec, frameTime);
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
