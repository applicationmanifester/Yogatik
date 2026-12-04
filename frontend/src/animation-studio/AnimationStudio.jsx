import { useCallback, useEffect, useRef, useState } from 'react'
import { Clapperboard, Download, Layers3, Pause, Play, Plus, Square, X } from 'lucide-react'
import { createProject, createLayer, createAudioTrack, AnimationEngine } from './AnimationEngine'
import Timeline from './Timeline'
import AudioRecorder from './AudioRecorder'
import './animation-studio.css'

function makeStarterProject() {
  const project = createProject()
  const layer = createLayer({ name: 'Shape 1', type: 'shape', color: '#ff6b35' })
  layer.keyframes = [
    { time: 0, value: { x: project.width / 2, y: project.height / 2, scale: 1, rotation: 0 } },
    { time: 2, value: { x: project.width / 2 + 200, y: project.height / 2, scale: 1.5, rotation: 45 } },
    { time: 5, value: { x: project.width / 2 - 100, y: project.height / 2 + 100, scale: 1, rotation: -30 } },
  ]
  return { ...project, layers: [layer] }
}

export default function AnimationStudio({ onClose, onExportComplete }) {
  const [initialProject] = useState(makeStarterProject)
  const [project, setProject] = useState(initialProject)
  const [selectedLayerId, setSelectedLayerId] = useState(initialProject.layers[0]?.id || null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [isExporting, setIsExporting] = useState(false)
  const [exportProgress, setExportProgress] = useState(0)
  const [error, setError] = useState('')
  const canvasRef = useRef(null)
  const engineRef = useRef(null)

  useEffect(() => {
    const engine = new AnimationEngine(project, canvasRef)
    engineRef.current = engine
    engine.init()
    engine.setPhysics(project)
    engine.renderFrame(0)
    return () => {
      engine.pause()
      if (engineRef.current === engine) engineRef.current = null
    }
  // Mount the renderer once; project edits update its data in the next effect.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    engine.project = project
    engine.setPhysics(project)
    engine.renderFrame(engine.currentTime)
  }, [project])

  useEffect(() => {
    if (!isPlaying) return undefined
    const timer = window.setInterval(() => {
      const engine = engineRef.current
      if (engine) setCurrentTime(engine.currentTime)
    }, 80)
    return () => window.clearInterval(timer)
  }, [isPlaying])

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape') onClose?.()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const addLayer = useCallback(() => {
    const layer = createLayer({
      name: `Layer ${project.layers.length + 1}`,
      type: 'shape',
      color: ['#ff6b35', '#6366f1', '#10b981', '#f59e0b', '#ec4899'][project.layers.length % 5],
    })
    layer.keyframes = [{ time: 0, value: { x: project.width / 2, y: project.height / 2, scale: 1, rotation: 0 } }]
    setProject((previous) => ({
      ...previous,
      layers: [...previous.layers, { ...layer, zIndex: previous.layers.length }],
      updatedAt: Date.now(),
    }))
    setSelectedLayerId(layer.id)
  }, [project.layers.length, project.width, project.height])

  const removeLayer = useCallback((id) => {
    setProject((previous) => ({
      ...previous,
      layers: previous.layers.filter((layer) => layer.id !== id),
      updatedAt: Date.now(),
    }))
    setSelectedLayerId(null)
  }, [])

  const updateLayer = useCallback((id, updates) => {
    setProject((previous) => ({
      ...previous,
      layers: previous.layers.map((layer) => layer.id === id ? { ...layer, ...updates } : layer),
      updatedAt: Date.now(),
    }))
  }, [])

  const addAudioTrack = useCallback((src) => {
    const track = createAudioTrack({ name: `Audio ${project.audioTracks.length + 1}`, src })
    setProject((previous) => ({ ...previous, audioTracks: [...previous.audioTracks, track] }))
  }, [project.audioTracks.length])

  const handleExport = async () => {
    const engine = engineRef.current
    if (!engine || isExporting) return
    setIsExporting(true)
    setError('')
    try {
      const blob = await engine.exportToMP4({ onProgress: setExportProgress })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `${project.name.trim().replace(/[^\w-]+/g, '_') || 'animation'}.mp4`
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      onExportComplete?.(blob)
    } catch (exportError) {
      console.error('Animation export failed:', exportError)
      setError(exportError?.message || 'MP4 export could not be completed.')
    } finally {
      setIsExporting(false)
      setExportProgress(0)
    }
  }

  const selectedLayer = project.layers.find((layer) => layer.id === selectedLayerId)
  const formatTime = (seconds) => `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60).toString().padStart(2, '0')}`

  return (
    <section className="animation-studio" role="dialog" aria-modal="true" aria-labelledby="animation-studio-title">
      <header className="animation-studio__header">
        <div className="animation-studio__identity">
          <div className="animation-studio__mark" aria-hidden="true"><Clapperboard size={19} /></div>
          <div className="animation-studio__title-group">
            <label className="animation-studio__project-label" htmlFor="animation-project-name">Project</label>
            <input
              id="animation-project-name"
              className="animation-studio__project-name"
              value={project.name}
              onChange={(event) => setProject((previous) => ({ ...previous, name: event.target.value }))}
              aria-labelledby="animation-studio-title"
            />
            <span id="animation-studio-title" className="animation-studio__project-meta">
              {project.width} × {project.height} <span>·</span> {project.fps} fps <span>·</span> {project.duration}s
            </span>
          </div>
        </div>

        <div className="animation-studio__toolbar" aria-label="Playback and export controls">
          <button className="animation-button animation-button--play" onClick={() => { engineRef.current?.play(); setIsPlaying(true) }} disabled={isPlaying}>
            <Play size={15} fill="currentColor" /> <span>Play</span>
          </button>
          <button className="animation-button" onClick={() => { engineRef.current?.pause(); setIsPlaying(false) }} disabled={!isPlaying}>
            <Pause size={15} fill="currentColor" /> <span>Pause</span>
          </button>
          <button className="animation-button" onClick={() => { engineRef.current?.stop(); setCurrentTime(0); setIsPlaying(false) }}>
            <Square size={14} fill="currentColor" /> <span>Stop</span>
          </button>
          <span className="animation-studio__toolbar-divider" />
          <button className="animation-button animation-button--export" onClick={handleExport} disabled={isExporting}>
            <Download size={15} /> <span>{isExporting ? `Exporting ${Math.round(exportProgress * 100)}%` : 'Export MP4'}</span>
          </button>
          <button className="animation-studio__close" onClick={onClose} title="Close animation tab" aria-label="Close animation tab">
            <X size={19} />
          </button>
        </div>
      </header>

      <main className="animation-studio__workspace">
        <div className="animation-studio__main-column">
          <section className="animation-studio__stage-panel" aria-label="Animation preview">
            <div className="animation-studio__panel-heading">
              <div><span className="animation-studio__eyebrow">PREVIEW</span><span className="animation-studio__live-dot" /></div>
              <span className="animation-studio__timecode">{formatTime(currentTime)} <span>/</span> {formatTime(project.duration)}</span>
            </div>
            <div className="animation-studio__stage-wrap">
              <div className="animation-studio__stage" style={{ aspectRatio: `${project.width} / ${project.height}` }}>
                <canvas ref={canvasRef} width={project.width} height={project.height} aria-label="Animation canvas preview" />
              </div>
            </div>
          </section>

          <Timeline
            project={project}
            selectedLayerId={selectedLayerId}
            onSelectLayer={setSelectedLayerId}
            onUpdate={setProject}
            currentTime={currentTime}
            onSeek={(time) => { engineRef.current?.seek(time); setCurrentTime(time) }}
          />
        </div>

        <aside className="animation-studio__sidebar" aria-label="Animation properties">
          <section className="animation-panel animation-studio__layers-panel">
            <div className="animation-panel__heading">
              <div><Layers3 size={15} /><span>Layers</span><span className="animation-count">{project.layers.length}</span></div>
              <button className="animation-icon-button" onClick={addLayer} title="Add layer" aria-label="Add layer"><Plus size={17} /></button>
            </div>
            <div className="animation-layer-list">
              {project.layers.map((layer) => (
                <button
                  className={`animation-layer${selectedLayerId === layer.id ? ' is-selected' : ''}`}
                  key={layer.id}
                  onClick={() => setSelectedLayerId(layer.id)}
                >
                  <span className="animation-layer__swatch" style={{ background: layer.color }} />
                  <span className="animation-layer__name">{layer.name}</span>
                  <span className="animation-layer__type">{layer.type}</span>
                </button>
              ))}
              {project.layers.length === 0 && <p className="animation-empty">Add a layer to start building this scene.</p>}
            </div>
          </section>

          <section className="animation-panel animation-studio__properties-panel">
            <div className="animation-panel__heading"><div><span>Properties</span></div></div>
            {selectedLayer ? (
              <div className="animation-properties">
                <label className="animation-field"><span>Name</span><input value={selectedLayer.name} onChange={(event) => updateLayer(selectedLayer.id, { name: event.target.value })} /></label>
                <label className="animation-field"><span>Color</span><input className="animation-field__color" type="color" value={selectedLayer.color || '#ff6b35'} onChange={(event) => updateLayer(selectedLayer.id, { color: event.target.value })} /></label>
                <label className="animation-field"><span>Opacity <b>{Math.round((selectedLayer.opacity ?? 1) * 100)}%</b></span><input type="range" min="0" max="1" step="0.05" value={selectedLayer.opacity ?? 1} onChange={(event) => updateLayer(selectedLayer.id, { opacity: Number(event.target.value) })} /></label>
                <button className="animation-remove-layer" onClick={() => removeLayer(selectedLayer.id)}>Remove selected layer</button>
              </div>
            ) : <p className="animation-empty">Select a layer to edit its properties.</p>}
          </section>

          <AudioRecorder onAudioRecorded={addAudioTrack} track={project.audioTracks.at(-1)} />
        </aside>
      </main>

      <footer className="animation-studio__footer">
        <span>{selectedLayer ? `Editing ${selectedLayer.name}` : 'No layer selected'}</span>
        <span>Click a timeline row to add a keyframe · Drag the playhead to preview motion</span>
        {error && <span className="animation-studio__error" role="alert">{error}</span>}
      </footer>
    </section>
  )
}
