import React from 'react'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { VideoStudioModal } from './VideoStudioModal'

describe('VideoStudioModal Component', () => {
  beforeEach(() => {
    cleanup()
    vi.clearAllMocks()
    window.__YOGATIK_DESKTOP__ = {
      openVlc: vi.fn().mockResolvedValue({ success: true, player: 'vlc' }),
      openPath: vi.fn().mockResolvedValue(true),
    }
  })

  afterEach(() => {
    cleanup()
  })

  it('does not render when isOpen is false', () => {
    const { container } = render(<VideoStudioModal isOpen={false} onClose={() => {}} />)
    expect(container.firstChild).toBeNull()
  })

  it('renders modal dialog and empty state when opened with no source', () => {
    render(<VideoStudioModal isOpen={true} onClose={() => {}} />)
    expect(screen.getByText('Video Studio & Precision Trimmer')).toBeDefined()
    expect(screen.getByText('No video loaded')).toBeDefined()
    expect(screen.getByText('Load Demo Video')).toBeDefined()
  })

  it('calls onClose when close button is clicked', () => {
    const handleClose = vi.fn()
    render(<VideoStudioModal isOpen={true} onClose={handleClose} />)
    const closeBtn = screen.getByLabelText('Close')
    fireEvent.click(closeBtn)
    expect(handleClose).toHaveBeenCalled()
  })

  it('loads demo video when Load Demo Video button is clicked', () => {
    render(<VideoStudioModal isOpen={true} onClose={() => {}} />)
    const demoBtn = screen.getByText('Load Demo Video')
    fireEvent.click(demoBtn)
    expect(screen.getByText('Demo Sample (Blazes 1080p)')).toBeDefined()
  })

  it('allows switching aspect ratio display chips', () => {
    render(<VideoStudioModal isOpen={true} onClose={() => {}} />)
    const chip916 = screen.getByText('9:16 (Shorts/Reels)')
    fireEvent.click(chip916)
    expect(chip916.className).toContain('active')
  })

  it('triggers VLC launch when Open in VLC button is clicked with active video', async () => {
    render(<VideoStudioModal isOpen={true} onClose={() => {}} initialVideoUrl="https://example.com/test.mp4" />)
    const vlcBtn = screen.getByRole('button', { name: /Open in VLC/i })
    expect(vlcBtn.disabled).toBe(false)
    fireEvent.click(vlcBtn)
    expect(window.__YOGATIK_DESKTOP__.openVlc).toHaveBeenCalledWith('https://example.com/test.mp4')
  })

  it('triggers dedicated window pop-out when Dedicated Window button is clicked', async () => {
    window.__YOGATIK_DESKTOP__.openVideoStudio = vi.fn().mockResolvedValue({ success: true, isOpened: true })
    const handleClose = vi.fn()
    render(<VideoStudioModal isOpen={true} onClose={handleClose} initialVideoUrl="https://example.com/test.mp4" />)
    const popoutBtn = screen.getByTitle(/Pop out into a dedicated, resizable desktop window/i)
    fireEvent.click(popoutBtn)
    expect(window.__YOGATIK_DESKTOP__.openVideoStudio).toHaveBeenCalledWith(
      expect.objectContaining({ videoUrl: 'https://example.com/test.mp4' })
    )
    await vi.waitFor(() => {
      expect(handleClose).toHaveBeenCalled()
    })
  })

  it('switches to Color FX tab and renders filter presets', () => {
    render(<VideoStudioModal isOpen={true} onClose={() => {}} />)
    const colorFxTab = screen.getByText('Color FX')
    fireEvent.click(colorFxTab)
    expect(screen.getByText('Live Color Grading')).toBeDefined()
    expect(screen.getByText('Cinematic Warm')).toBeDefined()
    expect(screen.getByText('Cyberpunk Neon')).toBeDefined()
  })

  it('switches to Titles tab and toggles title overlay', () => {
    render(<VideoStudioModal isOpen={true} onClose={() => {}} />)
    const titlesTab = screen.getByText('Titles')
    fireEvent.click(titlesTab)
    expect(screen.getByText('Enable Title Overlay')).toBeDefined()
    const checkbox = screen.getByRole('checkbox')
    fireEvent.click(checkbox)
    expect(checkbox.checked).toBe(true)
    expect(screen.getByText('Lower Third')).toBeDefined()
  })

  it('starts an animated long video from the desktop studio and shows its progress', async () => {
    const job = { id: 'j1', status: 'running', progress: 10, stage: 'Rendering chapter 2', prompt: 'Orbiting Saturn', durationHours: 3.5, style: 'animation' }
    const desktop = window.__YOGATIK_DESKTOP__
    desktop.getLongVideoStatus = vi.fn().mockResolvedValue({ ok: true, job: null })
    desktop.startLongVideo = vi.fn().mockImplementation(async () => {
      desktop.getLongVideoStatus.mockResolvedValue({ ok: true, job })
      return { ok: true, job }
    })
    render(<VideoStudioModal isOpen={true} onClose={() => {}} />)
    const generate = screen.getByRole('button', { name: 'Generate video' })
    expect(generate.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Video brief'), { target: { value: 'Orbiting Saturn' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Animation' }))
    const hours = screen.getByRole('spinbutton', { name: 'Duration in hours' })
    fireEvent.change(hours, { target: { value: '2.5' } })
    expect(generate.disabled).toBe(true)
    fireEvent.change(hours, { target: { value: '3.5' } })
    await vi.waitFor(() => expect(generate.disabled).toBe(false))
    fireEvent.click(generate)
    expect(desktop.startLongVideo).toHaveBeenCalledWith({ prompt: 'Orbiting Saturn', style: 'animation', durationHours: 3.5 })
    expect(await screen.findByText('Rendering')).toBeDefined()
    expect(screen.getByRole('progressbar').value).toBe(10)
    expect(generate.disabled).toBe(true)
  })

  it('passes chosen footage when starting a normal video', async () => {
    const desktop = window.__YOGATIK_DESKTOP__
    desktop.getLongVideoStatus = vi.fn().mockResolvedValue({ ok: true, job: null })
    desktop.startLongVideo = vi.fn().mockResolvedValue({ ok: true, job: null })
    desktop.chooseLongVideoSource = vi.fn().mockResolvedValue({ ok: true, path: 'C:/Videos/hills.mp4' })
    render(<VideoStudioModal isOpen={true} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Choose footage' }))
    expect(await screen.findByText('C:/Videos/hills.mp4')).toBeDefined()
    fireEvent.change(screen.getByLabelText('Video brief'), { target: { value: 'Misty hills' } })
    fireEvent.click(screen.getByRole('button', { name: 'Generate video' }))
    expect(desktop.startLongVideo).toHaveBeenCalledWith({ prompt: 'Misty hills', style: 'normal', durationHours: 3, sourceVideo: 'C:/Videos/hills.mp4' })
  })

  it('restores the completed render and reveals its output folder', async () => {
    const desktop = window.__YOGATIK_DESKTOP__
    desktop.startLongVideo = vi.fn()
    desktop.revealLongVideo = vi.fn().mockResolvedValue({ ok: true })
    desktop.getLongVideoStatus = vi.fn().mockResolvedValue({
      ok: true, job: { status: 'completed', progress: 100, prompt: 'Clouds', style: 'normal', durationHours: 3, output: 'C:/Videos/clouds.mp4' },
    })
    render(<VideoStudioModal isOpen={true} onClose={() => {}} />)
    expect(await screen.findByText('Video ready')).toBeDefined()
    expect(screen.getByText('C:/Videos/clouds.mp4')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Show in folder' }))
    expect(desktop.revealLongVideo).toHaveBeenCalledTimes(1)
  })
})
