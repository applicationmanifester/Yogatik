import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import AnimationStudio from './AnimationStudio'

vi.mock('./projectStorage', () => ({
  listAnimationProjects: vi.fn().mockResolvedValue([]),
  loadAnimationProject: vi.fn().mockResolvedValue(null),
  loadLastAnimationProject: vi.fn().mockResolvedValue(null),
  saveAnimationProject: vi.fn().mockResolvedValue(true),
}))

vi.mock('../tools/localGen', () => ({
  comfyStatusTool: {
    execute: vi.fn().mockResolvedValue({ success: true, desktop: false, running: false, installed: false }),
  },
}))

vi.mock('../comfy', () => ({
  generateComfyAudio: vi.fn().mockResolvedValue({ success: false, error: 'Offline' }),
  generateComfyAnimation: vi.fn().mockResolvedValue({ success: false, error: 'Offline' }),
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
      expect(screen.getByText('Built-in Ready')).toBeDefined()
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
    expect(screen.getByText('Video provider for this render')).toBeDefined()
    expect(screen.getByRole('option', { name: /Yogatik Local Diffusion only/i })).toBeDefined()
    expect(screen.getByRole('option', { name: /ComfyUI only · optional local engine/i })).toBeDefined()
    expect(screen.getByRole('button', { name: /Generate Video \+ Audio/i })).toBeDefined()

    fireEvent.click(screen.getByRole('tab', { name: /Story/i }))
    expect(screen.getByText('Story Brief')).toBeDefined()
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

  it('adds a shot in Story tab and supports close action', () => {
    const onClose = vi.fn()
    render(<AnimationStudio onClose={onClose} />)

    fireEvent.click(screen.getByRole('button', { name: /Add your first shot/i }))
    expect(screen.getByDisplayValue('Shot 01')).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: /Close animation tab/i }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
