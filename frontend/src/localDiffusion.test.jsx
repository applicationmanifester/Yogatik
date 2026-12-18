import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import core from '../electron/localDiffusionCore.cjs'
import {
  WORKFLOW_PRESETS,
  LOCAL_DIFFUSION_PRESETS,
  mergeLocalDiffusionPresets,
  canvasToLocalGraph,
  stepWorkflowSeeds,
  executeNodeWorkflow,
  getSavedNodeWorkflows,
  saveCustomNodeWorkflow,
  deleteCustomNodeWorkflow,
} from './localDiffusion'
import { NodeWorkflowStudio } from './components/NodeWorkflowStudio'
import { LocalDiffusionPanel } from './components/LocalDiffusionPanel'

describe('localDiffusionCore (local graph compiler & VRAM planner)', () => {
  it('merges image presets into an older Electron catalog without duplicates', () => {
    const presets = mergeLocalDiffusionPresets([
      { id: 'sdxl-turbo', name: 'Old packaged preset' },
      { id: 'legacy-electron-only', name: 'Legacy preset' },
    ])
    const ids = presets.map(preset => preset.id)

    expect(ids).toContain('sd-1.5-dreamshaper')
    expect(ids).toContain('legacy-electron-only')
    expect(presets.find(preset => preset.id === 'sdxl-turbo').name)
      .toBe(LOCAL_DIFFUSION_PRESETS.find(preset => preset.id === 'sdxl-turbo').name)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('exposes image presets and excludes removed local video models', () => {
    const presetIds = core.LOCAL_DIFFUSION_PRESETS.map(preset => preset.id)
    expect(presetIds).toEqual(expect.arrayContaining([
      'sd-1.5-dreamshaper',
      'sdxl-turbo',
      'animagine-xl-3.1',
      'flux-1-schnell',
    ]))
    expect(presetIds.some(id => /wan|video|animatediff|ltx|skyreel/i.test(id))).toBe(false)
  })

  it('selects CPU offload and VAE tiling for image generation on 4 GB GPUs', () => {
    const prof = core.resolveVramProfile(4 * 1024 ** 3, 'image')
    expect(prof.profile).toBe('low-vram')
    expect(prof.cpuOffload).toBe(true)
    expect(prof.sequentialOffload).toBe(false)
    expect(prof.vaeTiling).toBe(true)
    expect(prof.maxWidth).toBeLessThanOrEqual(768)
  })

  it('compiles all built-in visual presets into local execution graphs', () => {
    for (const key of ['txt2img', 'img2img', 'txt2img_hires', 'inpaint']) {
      const preset = core.WORKFLOW_PRESETS[key]
      const graph = core.canvasToLocalGraph(preset)
      expect(Object.keys(graph).length).toBe(preset.nodes.length)
    }
  })

  it('wires InpaintMask image and mask ports into VAEEncode cleanly', () => {
    const graph = canvasToLocalGraph(WORKFLOW_PRESETS.inpaint)
    expect(graph['13'].class_type).toBe('InpaintMask')
    expect(graph['9'].class_type).toBe('VAEEncode')
    expect(graph['9'].inputs.pixels).toEqual(['13', 0])
    expect(graph['9'].inputs.mask).toEqual(['13', 1])
  })

  it('steps sampler seeds accurately according to control_after_generate', () => {
    const fixed = stepWorkflowSeeds({
      nodes: [{ id: '5', values: { seed: 100, control_after_generate: 'fixed' } }],
    }, 1)
    expect(fixed.nodes[0].values.seed).toBe(100)

    const inc = stepWorkflowSeeds({
      nodes: [{ id: '5', values: { seed: 100, control_after_generate: 'increment' } }],
    }, 3)
    expect(inc.nodes[0].values.seed).toBe(103)
  })

  it('saves, lists, and deletes custom user node workflows in storage', () => {
    const saved = saveCustomNodeWorkflow('My Anime Pipeline', WORKFLOW_PRESETS.txt2img_hires)
    expect(saved?.id).toBe('custom_my_anime_pipeline')
    expect(getSavedNodeWorkflows()[saved.id]?.name).toBe('My Anime Pipeline')
    deleteCustomNodeWorkflow(saved.id)
    expect(getSavedNodeWorkflows()[saved.id]).toBeUndefined()
  })

  it('wires KSampler inputs cleanly from checkpoint, prompts, and empty latent', () => {
    const graph = canvasToLocalGraph(WORKFLOW_PRESETS.txt2img)
    expect(graph['5'].class_type).toBe('KSampler')
    expect(graph['5'].inputs.model).toEqual(['1', 0])
    expect(graph['5'].inputs.positive).toEqual(['2', 0])
    expect(graph['5'].inputs.negative).toEqual(['3', 0])
    expect(graph['5'].inputs.latent_image).toEqual(['4', 0])
  })
})

describe('Node Workflow Execution (built-in local GPU bridge + Web fallback)', () => {
  afterEach(() => {
    delete window.__YOGATIK_DIFFUSION__
    vi.restoreAllMocks()
  })

  it('routes directly to __YOGATIK_DIFFUSION__ when local PyTorch/Diffusers runtime is ready', async () => {
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    const executeWorkflow = vi.fn().mockResolvedValue({
      success: true,
      prompt_id: 'yogatik_1',
      outputs: [{ nodeId: '7', type: 'image', data: pngBase64, mime: 'image/png', filename: 'out.png', seed: 42 }],
    })
    window.__YOGATIK_DIFFUSION__ = {
      status: vi.fn().mockResolvedValue({ runtimeReady: true, running: true }),
      executeWorkflow,
      onProgress: vi.fn(() => () => {}),
    }
    if (!URL.createObjectURL) URL.createObjectURL = () => 'blob:test-img'

    const res = await executeNodeWorkflow({ canvas: WORKFLOW_PRESETS.txt2img, engine: 'auto' })
    expect(res.success).toBe(true)
    expect(res.engine).toBe('yogatik-local-diffusers')
    expect(executeWorkflow).toHaveBeenCalledTimes(1)
    expect(res.outputs).toHaveLength(1)
    expect(res.outputs[0].type).toBe('image')
  })
})

describe('NodeWorkflowStudio & LocalDiffusionPanel UI', () => {
  let host, root

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it('renders NodeWorkflowStudio with nodes, presets, and Queue Prompt button', async () => {
    await act(async () => {
      root.render(<NodeWorkflowStudio isOpen={true} onClose={() => {}} />)
    })
    expect(host.textContent).toContain('Node Workflow Studio')
    expect(host.textContent).toContain('Queue Prompt')
    expect(host.querySelectorAll('.wf-node').length).toBe(WORKFLOW_PRESETS.txt2img.nodes.length)

    const presetSelect = host.querySelector('select[aria-label="Workflow Preset"]')
    expect(presetSelect).toBeTruthy()
  })

  it('renders built-in local diffusion setup card inside LocalDiffusionPanel', async () => {
    await act(async () => {
      root.render(<LocalDiffusionPanel onOpenNodeStudio={() => {}} />)
    })
    expect(host.textContent).toContain('Yogatik Local Diffusion')
    expect(host.textContent).toContain('Open Node Workflow Studio')
  })
})
