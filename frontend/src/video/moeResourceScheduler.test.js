import { describe, it, expect } from 'vitest'
import { DormantExpertPool, predictSceneAllocation, planVideoMoeSchedule } from './moeResourceScheduler'

describe('moeResourceScheduler', () => {
  it('keeps all experts dormant by default and parks unused experts after activation', () => {
    const pool = new DormantExpertPool()
    expect(pool.getActiveExperts()).toHaveLength(0)

    pool.activateForScene([
      { expert: 'text_encoder', device: 'CPU' },
      { expert: 'motion_high_noise', device: 'GPU1' },
    ])
    expect(pool.getActiveExperts().map(e => e.id)).toEqual(['text_encoder', 'motion_high_noise'])

    pool.activateForScene([{ expert: 'tts_cpu', device: 'CPU' }])
    expect(pool.getActiveExperts().map(e => e.id)).toEqual(['tts_cpu'])

    pool.parkAll()
    expect(pool.getActiveExperts()).toHaveLength(0)
  })

  it('scatters scenes across discrete GPUs and routes display/upscale to iGPU and TTS to CPU', () => {
    const hardware = {
      devices: [
        { id: 'GPU0', kind: 'gpu', isIntegrated: true, vramFreeMb: 2048 },
        { id: 'GPU1', kind: 'gpu', isIntegrated: false, vramFreeMb: 8192 },
        { id: 'GPU2', kind: 'gpu', isIntegrated: false, vramFreeMb: 8192 },
      ],
    }
    const scenes = [
      { type: 'animation', duration: 4, motion_prompt: 'cinematic drone shot', narration: 'Hello' },
      { type: 'animation', duration: 3, motion_prompt: 'hero walk', sfx_prompt: 'footsteps' },
    ]
    const plan = planVideoMoeSchedule(scenes, hardware)
    expect(plan[0].targetGpu).toBe('GPU1')
    expect(plan[1].targetGpu).toBe('GPU2')
    expect(plan[0].quantization).toBe('q4_k_m')
    expect(plan[0].assignments.some(a => a.expert === 'audio_expert')).toBe(false)
    expect(plan[1].assignments.some(a => a.expert === 'audio_expert')).toBe(true)
    expect(plan[0].assignments.find(a => a.expert === 'rife_upscaler')?.device).toBe('GPU0')
    expect(plan[0].assignments.find(a => a.expert === 'tts_cpu')?.device).toBe('CPU')
  })

  it('predicts lightning_4bit on 4 GB VRAM and skips GPU experts for static title cards', () => {
    const alloc = predictSceneAllocation({ type: 'title', text: 'Intro', narration: 'Welcome' }, { vramMb: 4096 }, 0)
    expect(alloc.quantization).toBe('lightning_4bit')
    expect(alloc.assignments).toEqual([{ expert: 'tts_cpu', device: 'CPU' }])
  })
})
