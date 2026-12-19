import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import AnimationStudio from './AnimationStudio'

vi.mock('./projectStorage', () => ({
  listAnimationProjects: vi.fn().mockResolvedValue([]),
  listAnimationProjectVersions: vi.fn().mockResolvedValue([]),
  loadAnimationProjectVersion: vi.fn().mockResolvedValue(null),
  saveAnimationProjectVersion: vi.fn().mockResolvedValue(true),
  loadAnimationProject: vi.fn().mockResolvedValue(null),
  loadLastAnimationProject: vi.fn().mockResolvedValue(null),
  saveAnimationProject: vi.fn().mockResolvedValue(true),
}))

vi.mock('../localDiffusion', () => ({
  localDiffusionStatus: vi.fn().mockResolvedValue({ success: true, desktop: true, running: false, runtimeReady: false }),
  startLocalDiffusion: vi.fn().mockResolvedValue({ ok: true }),
}))

vi.mock('../api', () => ({
  getActiveModel: vi.fn().mockResolvedValue(''),
  getActiveProvider: vi.fn().mockResolvedValue('nvidia'),
  getModels: vi.fn().mockResolvedValue({
    nvidia: { available: true, needs_key: false, default_model: 'nvidia/default', models: ['nvidia/default'] },
  }),
}))

describe('AnimationStudio UI', () => {
  beforeEach(() => {
    cleanup()
    vi.clearAllMocks()
    const mockCtx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      closePath: vi.fn(),
      arc: vi.fn(),
      rect: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillText: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      scale: vi.fn(),
      drawImage: vi.fn(),
    }
    if (window.HTMLCanvasElement) window.HTMLCanvasElement.prototype.getContext = vi.fn(() => mockCtx)
    if (globalThis.HTMLCanvasElement) globalThis.HTMLCanvasElement.prototype.getContext = vi.fn(() => mockCtx)
  })

  afterEach(() => {
    cleanup()
  })

  it('renders header, stage preview, timeline, and 4 inspector tabs', async () => {
    render(<AnimationStudio onClose={() => {}} />)

    expect(screen.getAllByDisplayValue('Untitled Animation').length).toBe(2)
    expect(screen.getByRole('button', { name: /Export MP4/i })).toBeDefined()
    expect(screen.getByText('PREVIEW')).toBeDefined()
    expect(screen.getByText('TIMELINE')).toBeDefined()

    expect(screen.getByRole('tab', { name: /Story/i })).toBeDefined()
    expect(screen.getByRole('tab', { name: /Scene/i })).toBeDefined()
    expect(screen.getByRole('tab', { name: /Audio/i })).toBeDefined()
    expect(screen.getByRole('tab', { name: /Render/i })).toBeDefined()

    await waitFor(() => {
      expect(screen.getByText('Story Brief')).toBeDefined()
    })
  })

  it('switches across Story, Scene, Audio, and Render inspector tabs', () => {
    render(<AnimationStudio onClose={() => {}} />)

    fireEvent.click(screen.getByRole('tab', { name: /Scene/i }))
    expect(screen.getByText(/Layers \(1\)/i)).toBeDefined()
    expect(screen.getByText('Stage Backdrop')).toBeDefined()

    fireEvent.click(screen.getByRole('tab', { name: /Audio/i }))
    expect(screen.getByText('AI Audio Generator')).toBeDefined()
    expect(screen.getByText('Voice Recorder')).toBeDefined()

    fireEvent.click(screen.getByRole('tab', { name: /Render/i }))
    expect(screen.getByText('Creation engines')).toBeDefined()
    expect(screen.getByRole('option', { name: /Editable 2D animation · text LLM/i })).toBeDefined()
    expect(screen.getByRole('option', { name: /NVIDIA · Cosmos3 Nano video/i })).toBeDefined()
    expect(screen.getByLabelText('Video director provider')).toBeDefined()
    expect(screen.getByLabelText('Video director model')).toBeDefined()
    expect(screen.getByRole('option', { name: /^NVIDIA$/i })).toBeDefined()
    expect(screen.getByRole('button', { name: /Create editable 2D animation/i })).toBeDefined()

    fireEvent.click(screen.getByRole('tab', { name: /Story/i }))
    expect(screen.getByText('Story Brief')).toBeDefined()
    expect(screen.getByLabelText('Story director provider')).toBeDefined()
    expect(screen.getByLabelText('Director model')).toBeDefined()
    expect(screen.getByLabelText('Creative LLM review team')).toBeDefined()
  })

  it('shares the main chat provider/model selection with Render and links to Providers & Keys', () => {
    const onManageProviders = vi.fn()
    render(<AnimationStudio
      onClose={() => {}}
      initialProvider="nvidia"
      initialModel="nvidia/custom-chat-model"
      providerCatalog={{
        nvidia: { available: true, needs_key: false, default_model: 'nvidia/default', models: ['nvidia/default', 'nvidia/custom-chat-model'] },
      }}
      onManageProviders={onManageProviders}
    />)

    fireEvent.click(screen.getByRole('tab', { name: /Render/i }))
    expect(screen.getByLabelText('Video director provider').value).toBe('nvidia')
    expect(screen.getByLabelText('Video director model').value).toBe('nvidia/custom-chat-model')
    expect(screen.getByText('Saved key shared with main chat')).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: /Manage Providers & Keys/i }))
    expect(onManageProviders).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('tab', { name: /Story/i }))
    expect(screen.getByLabelText('Story director provider').value).toBe('nvidia')
    expect(screen.getByLabelText('Director model').value).toBe('nvidia/custom-chat-model')
  })

  it('loads the NVIDIA video model catalog separately from director LLM models', () => {
    render(<AnimationStudio
      onClose={() => {}}
      initialProvider="nvidia"
      initialModel="nvidia/custom-chat-model"
      providerCatalog={{
        nvidia: { available: true, needs_key: false, default_model: 'nvidia/default', models: ['nvidia/default', 'nvidia/custom-chat-model'] },
      }}
    />)

    fireEvent.click(screen.getByRole('tab', { name: /Render/i }))
    expect(screen.getByLabelText('Video director model').value).toBe('nvidia/custom-chat-model')

    fireEvent.change(screen.getByLabelText('Video generator'), { target: { value: 'nvidia' } })
    expect(screen.getByLabelText('NVIDIA video model').value).toBe('nvidia/cosmos3-nano')
    expect(screen.getByRole('option', { name: /Cosmos3 Nano · text\/image to video/i })).toBeDefined()
    expect(screen.getByLabelText('Video director model').value).toBe('nvidia/custom-chat-model')
  })

  it('adds shape and text layers from stage transport bar and supports undo', () => {
    render(<AnimationStudio onClose={() => {}} />)

    fireEvent.click(screen.getByRole('button', { name: /\+ Text/i }))
    expect(screen.getByText(/Layers \(2\)/i)).toBeDefined()
    expect(screen.getByDisplayValue('Title 2')).toBeDefined()
    expect(screen.getByDisplayValue('Yogatik Studio')).toBeDefined()

    const undoBtn = screen.getByRole('button', { name: /Undo last project edit/i })
    expect(undoBtn.disabled).toBe(false)
    fireEvent.click(undoBtn)
    expect(screen.getByText(/Layers \(1\)/i)).toBeDefined()
  })

  it('uses the latest playhead time for frame-step keyboard shortcuts', () => {
    const { container } = render(<AnimationStudio onClose={() => {}} />)

    for (let frame = 0; frame < 4; frame += 1) {
      fireEvent.keyDown(window, { key: 'ArrowRight' })
    }

    expect(container.querySelector('.animation-studio__timecode')?.textContent).toContain('0:00.1')
  })

  it('adds a shot in Story tab and supports close action', () => {
    const onClose = vi.fn()
    render(<AnimationStudio onClose={onClose} />)

    fireEvent.click(screen.getByRole('button', { name: /Add your first shot/i }))
    expect(screen.getByDisplayValue('Shot 01')).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: /Close animation tab/i }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('normalizes online LLM JSON specs into AnimationEngine layers and falls back safely', async () => {
    const { normalizeLLMAnimationSpec } = await import('./LLMAnimator')
    const spec = normalizeLLMAnimationSpec({
      duration: 6,
      backgroundGradient: ['#020617', '#1e293b'],
      layers: [
        {
          id: 'sun',
          name: 'Dawn Sun',
          type: 'shape',
          shapeType: 'circle',
          color: '#fbbf24',
          shadowBlur: 24,
          keyframes: [
            { time: 0, value: { x: 200, y: 500, size: 120, opacity: 0.7 }, easing: 'easeOut' },
            { time: 6, value: { x: 640, y: 180, size: 160, opacity: 1 }, easing: 'easeInOut' },
          ],
        },
      ],
      particles: [{ preset: 'sparkles', x: 640, y: 360 }],
    }, { width: 1280, height: 720, duration: 6 })

    expect(spec.duration).toBe(6)
    expect(spec.backgroundGradient).toEqual(['#020617', '#1e293b'])
    expect(spec.layers).toHaveLength(1)
    expect(spec.layers[0].shapeType).toBe('circle')
    expect(spec.layers[0].keyframes).toHaveLength(2)
    expect(spec.particles[0].preset).toBe('sparkles')

    const fallback = normalizeLLMAnimationSpec(null, { width: 1280, height: 720, duration: 5, fallbackPrompt: 'A red star' })
    expect(fallback.layers.length).toBeGreaterThan(0)
  })
})
