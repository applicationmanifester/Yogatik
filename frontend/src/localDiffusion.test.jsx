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
  it('merges newer renderer presets into an older Electron catalog without duplicates', () => {
    const presets = mergeLocalDiffusionPresets([
      { id: 'animatediff-sd15', name: 'Old packaged preset' },
      { id: 'legacy-electron-only', name: 'Legacy preset' },
    ])
    const ids = presets.map(preset => preset.id)

    expect(ids).toContain('animatediff-lightning')
    expect(ids).toContain('ltx-video')
    expect(ids).toContain('legacy-electron-only')
    expect(presets.find(preset => preset.id === 'animatediff-sd15').name)
      .toBe(LOCAL_DIFFUSION_PRESETS.find(preset => preset.id === 'animatediff-sd15').name)
    expect(new Set(ids).size).toBe(ids.length)
    const ltx2Presets = presets.filter(preset => preset.repo?.toLowerCase() === 'lightricks/ltx-2')
    expect(ltx2Presets).toHaveLength(1)
    expect(ltx2Presets[0].id).toBe('ltx-2')
  })

  it('exposes the current Electron-only video presets and workflow', () => {
    const presetIds = core.LOCAL_DIFFUSION_PRESETS.map(preset => preset.id)
    expect(presetIds).toEqual(expect.arrayContaining([
      'animatediff-lightning',
      'yogatik-ltx2-moe',
      'ltx-video',
      'framepack-i2v',
      'skyreels-v2-df',
    ]))
    expect(core.WORKFLOW_PRESETS.yogatik_ltx2_moe.nodes.length).toBeGreaterThan(0)
  })

  it('selects CPU offload and VAE tiling for 4 GB GPUs like GTX 1650', () => {
    const prof = core.resolveVramProfile(4 * 1024 ** 3, 'video')
    expect(prof.profile).toBe('low-vram')
    expect(prof.cpuOffload).toBe(true)
    expect(prof.sequentialOffload).toBe(true)
    expect(prof.vaeTiling).toBe(true)
    expect(prof.maxFrames).toBeLessThanOrEqual(16)
  })

  it('compiles all built-in visual presets into local execution graphs', () => {
    for (const key of ['txt2img', 'img2img', 'txt2vid', 'img2vid', 'txt2img_hires', 'inpaint']) {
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
