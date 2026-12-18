// ============================================================================
// Yogatik Animation Studio — Barrel Export
// ============================================================================

export { createProject, createLayer, createAudioTrack, interpolate, sampleKeyframes, serializeProject, deserializeProject } from './AnimationEngine.js';
export { default as AnimationEngine } from './AnimationEngine.js';
export { default as Timeline } from './Timeline.jsx';
export { default as AudioRecorder } from './AudioRecorder.jsx';
export { default as AnimationStudio } from './AnimationStudio.jsx';
export { default as PathAnimator } from './PathAnimator.js';
export {
  quadraticBezier,
  cubicBezier,
  catmullRom,
  parseSVGPath,
  samplePath,
  getPointOnPath,
  createPathKeyframes,
  PATH_PRESETS,
  pointsToSVGPath,
} from './PathAnimator.js';
export { default as ParticleSystem } from './ParticleSystem.js';
export { createParticle, PARTICLE_PRESETS } from './ParticleSystem.js';
export { Camera } from './CameraControls.js';
export { CAMERA_PRESETS } from './CameraControls.js';
export { default as LLMAnimator } from './LLMAnimator.js';
export { parseAnimationPrompt, generateAnimationFromLLM, normalizeLLMAnimationSpec, normalizeEasing } from './LLMAnimator.js';
export { default as PhysicsEngine } from './PhysicsEngine.js';
export { createBody } from './PhysicsEngine.js';
export { default } from './AnimationStudio.jsx';
