import { describe, expect, it } from 'vitest'
import { buildProductionRenderArgs } from './productionBrief'

describe('buildProductionRenderArgs video prompts', () => {
  it('sends the authored motion prompt to both renderer prompt fields', () => {
    const result = buildProductionRenderArgs({
      id: 'project-1',
      width: 1280,
      height: 720,
      fps: 30,
      story: {
        logline: 'A courier delivers hope.',
        shots: [{
          id: 'shot-1',
          title: 'The delivery',
          status: 'approved',
          duration: 6,
          description: 'She reaches the station.',
          action: 'Runs inside',
          camera: 'Tracking shot',
          motionPrompt: 'A courier races into the station in one continuous side-tracking shot.',
        }],
      },
    }, { motionProvider: 'fal', cloudMotionModel: 'kling-3-pro' })

    expect(result.scenes[0].visual_prompt).toBe('A courier races into the station in one continuous side-tracking shot.')
    expect(result.scenes[0].motion_prompt).toBe(result.scenes[0].visual_prompt)
    expect(result.motion_model).toBe('kling-3-pro')
  })

  it('uses legacy shot fields when no motion prompt exists', () => {
    const result = buildProductionRenderArgs({
      id: 'project-1',
      width: 1280,
      height: 720,
      fps: 30,
      story: { shots: [{ id: 'shot-1', status: 'approved', description: 'A girl finds a key.', action: 'Lifts it', camera: 'Slow push in' }] },
    }, { motionProvider: 'fal' })

    expect(result.scenes[0].visual_prompt).toContain('A girl finds a key.')
    expect(result.scenes[0].visual_prompt).toContain('Camera: Slow push in')
  })

  it('passes the selected NVIDIA video model to the production renderer', () => {
    const result = buildProductionRenderArgs({
      id: 'project-1',
      width: 1280,
      height: 720,
      fps: 30,
      story: { shots: [{ id: 'shot-1', status: 'approved', motionPrompt: 'A train moves through a snowy station.' }] },
    }, { motionProvider: 'nvidia', nvidiaVideoModel: 'nvidia/cosmos3-nano' })

    expect(result.motion_provider).toBe('nvidia')
    expect(result.motion_model).toBe('nvidia/cosmos3-nano')
  })
})
