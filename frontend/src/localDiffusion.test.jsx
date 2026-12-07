import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import core from '../electron/localDiffusionCore.cjs'
import {
  WORKFLOW_PRESETS,
  canvasToApiWorkflow,
  stepWorkflowSeeds,
  executeNodeWorkflow,
  getSavedNodeWorkflows,
  saveCustomNodeWorkflow,
  deleteCustomNodeWorkflow,
} from './localDiffusion'
import { NodeWorkflowStudio } from './components/NodeWorkflowStudio'
import { ComfyPanel } from './components/ComfyPanel'

describe('localDiffusionCore (pure workflow compiler & VRAM planner)', () => {
  it('selects CPU offload and VAE tiling for 4 GB GPUs like GTX 1650', () => {
    const prof = core.resolveVramProfile(4 * 1024 ** 3, 'video')
    expect(prof.profile).toBe('low-vram')
    expect(prof.cpuOffload).toBe(true)
    expect(prof.sequentialOffload).toBe(true)
    expect(prof.vaeTiling).toBe(true)
    expect(prof.maxFrames).toBeLessThanOrEqual(16)
  })

  it('compiles all built-in visual presets cleanly and round-trips API -> Canvas', () => {
    for (const key of ['txt2img', 'img2img', 'txt2vid', 'img2vid', 'txt2img_hires', 'inpaint']) {
      const preset = core.WORKFLOW_PRESETS[key]
      const api = core.canvasToApiWorkflow(preset)
      expect(Object.keys(api).length).toBe(preset.nodes.length)
      const roundTripped = core.apiToCanvasWorkflow(api)
      expect(roundTripped.nodes.length).toBe(preset.nodes.length)
      expect(roundTripped.links.length).toBe(preset.links.length)
    }
  })

  it('wires InpaintMask image and mask ports into VAEEncode cleanly', () => {
    const api = canvasToApiWorkflow(WORKFLOW_PRESETS.inpaint)
    expect(api['13'].class_type).toBe('InpaintMask')
    expect(api['9'].class_type).toBe('VAEEncode')
    expect(api['9'].inputs.pixels).toEqual(['13', 0])
    expect(api['9'].inputs.mask).toEqual(['13', 1])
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
    const api = canvasToApiWorkflow(WORKFLOW_PRESETS.txt2img)
    expect(api['5'].class_type).toBe('KSampler')
    expect(api['5'].inputs.model).toEqual(['1', 0])
    expect(api['5'].inputs.positive).toEqual(['2', 0])
    expect(api['5'].inputs.negative).toEqual(['3', 0])
    expect(api['5'].inputs.latent_image).toEqual(['4', 0])
  })
})

describe('Node Workflow Execution (built-in local GPU bridge + Web fallback)', () => {
  afterEach(() => {
    delete window.__YOGATIK_DIFFUSION__
    delete window.__YOGATIK_COMFY__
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

describe('NodeWorkflowStudio & ComfyPanel UI', () => {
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

  it('renders built-in local diffusion setup card inside ComfyPanel', async () => {
    await act(async () => {
      root.render(<ComfyPanel onOpenNodeStudio={() => {}} />)
    })
    expect(host.textContent).toContain('Yogatik Built-in Diffusion Engine')
    expect(host.textContent).toContain('Open Node Workflow Studio')
  })
})
