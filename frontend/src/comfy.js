/**
 * comfy.js — Renderer-side ComfyUI manager.
 *
 * Wraps window.__YOGATIK_COMFY__ (Electron only) with a clean async API, the
 * same shape as ollama.js. In the browser build, and before a folder has been
 * pointed at, every call is a safe no-op that reports unavailability rather
 * than throwing.
 */

const bridge = () => (typeof window !== 'undefined' ? window.__YOGATIK_COMFY__ : null)

/** True only when running inside the Electron desktop app. */
export function isDesktopWithComfy() {
  return !!bridge()
}

/**
 * Probe ComfyUI's install/run state.
 * @returns {{ installed: boolean, running: boolean, root: string|null, port: number,
 *             checkpoints: string[], svdCheckpoints: string[], samplers: string[], schedulers: string[],
 *             videoModels: object|null (diffusion models, Hunyuan dual encoders, CLIPLoader encoders, VAEs and video node capabilities), runtime: object|null }}
 */
export async function comfyStatus() {
  const b = bridge()
  const empty = { installed: false, running: false, root: null, port: 8188, checkpoints: [], svdCheckpoints: [], samplers: [], schedulers: [], videoModels: null, runtime: null }
  if (!b) return empty
  try { return await b.status() } catch { return empty }
}

/** Point Yogatik at an existing ComfyUI folder. Validates before saving. */
export async function setComfyRoot(root) {
  const b = bridge()
  if (!b) return { ok: false, error: 'Not running in the desktop app.' }
  try { return await b.setRoot(root) } catch (e) { return { ok: false, error: e?.message || String(e) } }
}

/** Start the managed ComfyUI process if a root is configured and nothing answers. */
export async function startComfy() {
  const b = bridge()
  if (!b) return { ok: false, error: 'Not running in the desktop app.' }
  try { return await b.start() } catch (e) { return { ok: false, error: e?.message || String(e) } }
}

/**
 * txt2img. Returns { success, bytes (base64 PNG), mime, filename, seed, width, height, error? }.
 */
export async function generateComfyImage(args) {
  const b = bridge()
  if (!b) return { success: false, error: 'Local image generation runs only in the Yogatik desktop app, with ComfyUI installed.' }
  try { return await b.generateImage(args) } catch (e) { return { success: false, error: e?.message || String(e) } }
}

/** Anime-tuned txt2img via ComfyUI. Falls back to generateImage if preload lacks generateImageAnime. */
export async function generateComfyAnimeImage(args) {
  const b = bridge()
  if (!b) return { success: false, error: 'Local anime image generation runs only in the Yogatik desktop app, with ComfyUI installed.' }
  try {
    const fn = typeof b.generateImageAnime === 'function' ? b.generateImageAnime : b.generateImage
    return await fn(args)
  } catch (e) { return { success: false, error: e?.message || String(e) } }
}

/**
 * img2vid (Stable Video Diffusion). Returns { success, bytes (base64 WEBP), mime,
 * filename, seed, fps, frames, error? }.
 */
export async function generateComfyVideo(args) {
  const b = bridge()
  if (!b) return { success: false, error: 'Local video generation runs only in the Yogatik desktop app, with ComfyUI installed.' }
  try { return await b.generateVideo(args) } catch (e) { return { success: false, error: e?.message || String(e) } }
}

/** Native Wan/Hunyuan text-to-video. Returns an MP4 clip and its exact duration. */
export async function generateComfyTextVideo(args) {
  const b = bridge()
  if (!b) return { success: false, error: 'Local text-to-video generation runs only in the Yogatik desktop app with ComfyUI installed.' }
  try { return await b.generateVideoFromText(args) } catch (e) { return { success: false, error: e?.message || String(e) } }
}

/** Best-effort interrupt of whatever ComfyUI is currently generating. */
export async function cancelComfy() {
  const b = bridge()
  if (!b) return
  try { await b.cancel() } catch { /* best effort */ }
}

/** Subscribe to coarse progress phases ('queued' | 'uploading' | 'fetching'). */
export function onComfyProgress(cb) {
  const b = bridge()
  if (!b) return () => {}
  return b.onProgress(cb)
}

/** Generate an audio track via TTS or Music daemon. Returns { success, audioPath, filename, mime, bytes?, error? }. */
export async function generateComfyAudio(args) {
  const b = bridge()
  if (!b) return { success: false, error: 'Audio generation runs only in the Yogatik desktop app.' }
  try { return await b.generateAudio(args) } catch (e) { return { success: false, error: e?.message || String(e) } }
}

/** Mux a video file and an audio file into a final animation MP4. Returns { success, animationPath, filename, error? }. */
export async function muxComfyVideoAudio(args) {
  const b = bridge()
  if (!b) return { success: false, error: 'Video+Audio muxing runs only in the Yogatik desktop app.' }
  try { return await b.muxVideoAudio(args) } catch (e) { return { success: false, error: e?.message || String(e) } }
}

/** Full animation pipeline: generate video → generate audio → mux into final MP4. */
export async function generateComfyAnimation(args) {
  const b = bridge()
  if (!b) return { success: false, error: 'Animation pipeline runs only in the Yogatik desktop app.' }
  try { return await b.generateAnimation(args) } catch (e) { return { success: false, error: e?.message || String(e) } }
}

/**
 * Execute an arbitrary ComfyUI workflow JSON (raw /prompt format).
 * @param {object} workflow - Full ComfyUI prompt JSON
 * @param {object} inputs - Optional node ID -> input overrides
 * @param {string} client_id - Optional client ID for tracking
 * @returns {Promise<{success: boolean, outputs: Array, prompt_id: string, error?: string}>}
 */
export async function executeComfyWorkflow({ workflow, inputs, client_id }) {
  const b = bridge()
  if (!b) return { success: false, error: 'Local workflow execution runs only in the Yogatik desktop app, with ComfyUI installed.' }
  try {
    if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow)) {
      return { success: false, error: 'workflow must be a ComfyUI API-format JSON object.' }
    }
    if (Array.isArray(workflow.nodes) || Array.isArray(workflow.links)) {
      return { success: false, error: 'This is a ComfyUI canvas workflow. In ComfyUI, use Save → Export API Format, then pass that JSON to Yogatik.' }
    }
    const nodes = Object.values(workflow)
    if (!nodes.length || nodes.some(node => !node || typeof node.class_type !== 'string' || !node.inputs || typeof node.inputs !== 'object')) {
      return { success: false, error: 'Invalid ComfyUI API workflow: expected each node to contain class_type and inputs.' }
    }
    // Apply input overrides to the workflow before sending
    const finalWorkflow = inputs ? applyWorkflowInputs(workflow, inputs) : workflow
    return await b.executeWorkflow({ workflow: finalWorkflow, client_id })
  } catch (e) {
    return { success: false, error: e?.message || String(e) }
  }
}

/** Deep-merge input overrides into workflow nodes. */
function applyWorkflowInputs(workflow, inputs) {
  const cloned = JSON.parse(JSON.stringify(workflow))
  for (const [nodeId, nodeInputs] of Object.entries(inputs)) {
    const node = cloned[nodeId]
    if (!node || !node.inputs) throw new Error(`Workflow override references missing input node ${nodeId}.`)
    if (!nodeInputs || typeof nodeInputs !== 'object' || Array.isArray(nodeInputs)) throw new Error(`Workflow overrides for node ${nodeId} must be an object.`)
    Object.assign(node.inputs, nodeInputs)
  }
  return cloned
}
