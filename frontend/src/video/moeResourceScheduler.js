/**
 * Predictive Dormant-First MoE Resource Scheduler for Yogatik Video Generation.
 *
 * Keeps all heavy video/audio experts dormant (0 VRAM / 0 CPU) until a scene
 * requires them, predicts minimal experts + quantization from scene complexity,
 * and scatters active workloads across CPU and GPU0..GPUn.
 */

export const EXPERT_CATALOG = {
  text_encoder: { id: 'text_encoder', preferredDevice: 'cpu', vramMb: 1200 },
  motion_high_noise: { id: 'motion_high_noise', preferredDevice: 'gpu', vramMb: 3200 },
  detail_low_noise: { id: 'detail_low_noise', preferredDevice: 'gpu', vramMb: 2800 },
  audio_expert: { id: 'audio_expert', preferredDevice: 'gpu', vramMb: 1800 },
  rife_upscaler: { id: 'rife_upscaler', preferredDevice: 'gpu', vramMb: 600 },
  tts_cpu: { id: 'tts_cpu', preferredDevice: 'cpu', vramMb: 0 },
}

export class DormantExpertPool {
  constructor() {
    this.states = new Map(
      Object.keys(EXPERT_CATALOG).map(id => [id, { id, status: 'dormant', device: null }])
    )
  }

  /** Wake only the experts required for the current scene and park all others. */
  activateForScene(assignments = []) {
    const needed = new Set(assignments.map(a => a.expert))
    for (const [id, entry] of this.states.entries()) {
      if (!needed.has(id) && entry.status !== 'dormant') {
        entry.status = 'dormant'
        entry.device = null
      }
    }
    for (const { expert, device } of assignments) {
      if (!this.states.has(expert)) continue
      this.states.set(expert, { id: expert, status: 'active', device })
    }
    return this.getActiveExperts()
  }

  /** Return all experts to dormant (0 VRAM / 0 CPU idle footprint). */
  parkAll() {
    for (const entry of this.states.values()) {
      entry.status = 'dormant'
      entry.device = null
    }
  }

  getActiveExperts() {
    return [...this.states.values()].filter(e => e.status === 'active')
  }
}

function selectQuantization(vramMb) {
  if (!Number.isFinite(vramMb) || vramMb <= 0) return 'lightning_4bit'
  if (vramMb >= 16000) return 'q8_0'
  if (vramMb >= 6000) return 'q4_k_m'
  return 'lightning_4bit'
}

/**
 * Predict minimal experts, quantization, and heterogeneous device placement
 * (CPU, GPU0, GPU1, ..., GPUn) for a single scene.
 */
export function predictSceneAllocation(scene = {}, hardware = {}, sceneIndex = 0) {
  const devices = Array.isArray(hardware.devices) ? hardware.devices : []
  const discreteGpus = devices.filter(d => d.kind === 'gpu' && !d.isIntegrated)
  const integratedGpus = devices.filter(d => d.kind === 'gpu' && d.isIntegrated)
  const computeGpus = discreteGpus.length ? discreteGpus : integratedGpus
  const targetGpu = computeGpus.length
    ? computeGpus[Math.abs(sceneIndex) % computeGpus.length]
    : { id: 'GPU0', kind: 'gpu', vramFreeMb: hardware.vramMb || 4096 }

  const vramMb = Number(targetGpu.vramFreeMb || hardware.vramMb || 4096)
  const quantization = selectQuantization(vramMb)

  const isStatic = scene.type && scene.type !== 'animation'
  const hasNarration = Boolean(scene.narration || (Array.isArray(scene.dialogue) && scene.dialogue.length))
  const hasSfx = Boolean(scene.sfx_prompt || scene.native_audio)
  const highComplexity = Boolean(
    !isStatic && (
      (Number(scene.duration) || 3) >= 4
      || scene.motion_priority === 'hero'
      || /\b(crowd|fight|explosion|water|rain|cinematic|camera|orbit|tracking)\b/i.test(scene.motion_prompt || '')
    )
  )

  const assignments = []
  if (!isStatic) {
    assignments.push({ expert: 'text_encoder', device: 'CPU' })
    assignments.push({ expert: 'motion_high_noise', device: targetGpu.id || 'GPU0' })
    if (highComplexity || vramMb >= 6000) {
      assignments.push({ expert: 'detail_low_noise', device: targetGpu.id || 'GPU0' })
    }
    if (hasSfx) {
      assignments.push({ expert: 'audio_expert', device: targetGpu.id || 'GPU0' })
    }
    assignments.push({
      expert: 'rife_upscaler',
      device: integratedGpus.length && discreteGpus.length ? integratedGpus[0].id : (targetGpu.id || 'GPU0'),
    })
  }
  if (hasNarration) {
    assignments.push({ expert: 'tts_cpu', device: 'CPU' })
  }

  return {
    sceneIndex,
    quantization,
    targetGpu: targetGpu.id || 'GPU0',
    dormantAfterStage: true,
    assignments,
  }
}

/** Build a predictive, dormant-first MoE execution plan across all scenes. */
export function planVideoMoeSchedule(scenes = [], hardware = {}) {
  return (scenes || []).map((scene, idx) => predictSceneAllocation(scene, hardware, idx))
}
