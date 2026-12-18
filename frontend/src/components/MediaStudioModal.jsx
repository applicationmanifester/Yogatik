import React, { useState, useEffect, useMemo, useRef } from 'react'
import {
  X, Sparkles, Film, Image as ImageIcon, Play, Download, Trash2,
  Heart, RefreshCw, Key, Sliders, Check, Copy, AlertCircle,
  ExternalLink, ChevronDown, Wand2, Shield, Eye
} from 'lucide-react'
import {
  STUDIO_MODELS, STUDIO_CATEGORIES, getStudioModel, toPlatformPayload,
  getStoredStudioApiKey, saveStoredStudioApiKey, getStoredStudioRuns,
  saveStoredStudioRun, deleteStoredStudioRun, toggleFavoriteStudioRun,
  getStoredStudioJobs, deleteStoredStudioJob
} from '../mediaStudioCatalog'
import { runFalQueue, resumeFalQueue, toFalImageInput, extractFalMediaUrl } from '../tools/falQueue'

export function MediaStudioModal({ isOpen, onClose, onOpenVideoStudio, isStandalone = false }) {
  const [category, setCategory] = useState('all')
  const [selectedModelId, setSelectedModelId] = useState('kling-3-pro')
  const [searchQuery, setSearchQuery] = useState('')
  const [modelDropdownOpen, setModelDropdownOpen] = useState(false)
  
  // Generation parameters
  const selectedModel = useMemo(() => getStudioModel(selectedModelId), [selectedModelId])
  const [prompt, setPrompt] = useState('')
  const [settings, setSettings] = useState(() => selectedModel.defaultSettings || {})
  const [startFrameUrl, setStartFrameUrl] = useState('')
  const [isGenerating, setIsGenerating] = useState(false)
  const [generatingProgress, setGeneratingProgress] = useState(0)
  const [generatingStage, setGeneratingStage] = useState('')
  const [generationError, setGenerationError] = useState('')
  const generationControllerRef = useRef(null)

  // API Key modal
  const [apiKey, setApiKey] = useState('')
  const [showKeyModal, setShowKeyModal] = useState(false)
  const [tempApiKey, setTempApiKey] = useState('')
  const [keySavedToast, setKeySavedToast] = useState(false)

  // Gallery
  const [runs, setRuns] = useState(getStoredStudioRuns)
  const [pendingJobs, setPendingJobs] = useState(getStoredStudioJobs)
  const [galleryFilter, setGalleryFilter] = useState('all') // 'all' | 'video' | 'image' | 'favorites'
  const [activeViewerRun, setActiveViewerRun] = useState(null)
  const [mediaError, setMediaError] = useState(false)
  const [copiedPrompt, setCopiedPrompt] = useState(false)

  // Reset media error when viewer run changes
  useEffect(() => {
    setMediaError(false)
  }, [activeViewerRun])

  useEffect(() => {
    let active = true
    getStoredStudioApiKey().then(key => {
      if (!active) return
      setApiKey(key)
      setTempApiKey(key)
    }).catch(() => {})
    return () => { active = false }
  }, [])

  // Sync settings when model changes
  useEffect(() => {
    if (!selectedModel.supportsStartFrame) setStartFrameUrl('')
    setSettings(prev => ({
      ...selectedModel.defaultSettings,
      ...prev,
      // Reset incompatible values
      aspectRatio: selectedModel.aspectRatios.includes(prev.aspectRatio)
        ? prev.aspectRatio
        : selectedModel.defaultSettings.aspectRatio,
      duration: selectedModel.durations?.includes(prev.duration)
        ? prev.duration
        : selectedModel.defaultSettings.duration,
      resolution: selectedModel.resolutions?.includes(prev.resolution)
        ? prev.resolution
        : selectedModel.defaultSettings.resolution,
    }))
  }, [selectedModelId])

  // Filter models
  const filteredModels = useMemo(() => {
    return STUDIO_MODELS.filter(m => {
      const matchCat = category === 'all' || m.kind === category
      const matchQuery = !searchQuery.trim() ||
        m.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        m.provider.toLowerCase().includes(searchQuery.toLowerCase()) ||
        m.description.toLowerCase().includes(searchQuery.toLowerCase())
      return matchCat && matchQuery
    })
  }, [category, searchQuery])

  // Filter gallery runs
  const visibleRuns = useMemo(() => {
    return runs.filter(r => {
      if (galleryFilter === 'favorites') return r.favorite
      if (galleryFilter === 'video') return r.kind === 'video'
      if (galleryFilter === 'image') return r.kind === 'image'
      return true
    })
  }, [runs, galleryFilter])

  // Handle generation submission
  const handleGenerate = async () => {
    if (!prompt.trim() || isGenerating) return
    setGenerationError('')
    if (!apiKey || !apiKey.includes(':')) {
      setGenerationError('Connect a valid Fal API key before generating. Cloud runs are billed by Fal.')
      setShowKeyModal(true)
      return
    }
    if (startFrameUrl && !selectedModel.supportsStartFrame) {
      setGenerationError(`${selectedModel.name} does not support a starting image.`)
      return
    }

    setIsGenerating(true)
    setGeneratingProgress(10)
    setGeneratingStage('Preparing request…')
    const controller = new AbortController()
    generationControllerRef.current = controller
    const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`

    try {
      const cleanPrompt = prompt.trim()
      const startImage = await toFalImageInput(startFrameUrl)
      const payload = toPlatformPayload(selectedModelId, cleanPrompt, settings, { startFrameUrl: startImage })
      setGeneratingStage('Waiting for Fal…')
      const result = await runFalQueue({
        endpoint: payload.path,
        payload: payload.body,
        apiKey: apiKey.trim(),
        signal: controller.signal,
        jobMetadata: {
          source: 'Creative Media Studio',
          kind: selectedModel.kind,
          modelId: selectedModel.id,
          modelName: selectedModel.name,
          prompt: cleanPrompt.slice(0, 500),
        },
        onProgress: ({ progress, message }) => {
          setGeneratingProgress(progress)
          setGeneratingStage(`${message} ${progress}%`)
        },
      })
      const generatedMediaUrl = extractFalMediaUrl(result, selectedModel.kind)
      if (!generatedMediaUrl) throw new Error('Fal completed the job without returning media. Nothing was added to your gallery.')

      setGeneratingProgress(100)
      setGeneratingStage('Saving result…')

      const newRun = {
        id: runId,
        modelId: selectedModel.id,
        modelName: selectedModel.name,
        kind: selectedModel.kind,
        prompt: cleanPrompt,
        settings: { ...settings },
        mediaUrl: generatedMediaUrl,
        posterUrl: selectedModel.kind === 'video' ? (startFrameUrl || '') : generatedMediaUrl,
        timestamp: Date.now(),
        favorite: false,
        aspectRatio: settings.aspectRatio || '16:9',
        isLiveKey: true,
      }

      const updatedRuns = saveStoredStudioRun(newRun)
      setRuns(updatedRuns)
      setPendingJobs(getStoredStudioJobs())
      setIsGenerating(false)
      setGeneratingProgress(0)
      setGeneratingStage('')
    } catch (err) {
      setPendingJobs(getStoredStudioJobs())
      setIsGenerating(false)
      setGeneratingProgress(0)
      setGeneratingStage('')
      if (err?.name !== 'AbortError') setGenerationError(err?.message || 'Generation failed.')
    }
    if (generationControllerRef.current === controller) generationControllerRef.current = null
  }

  const resumePendingJob = async (job) => {
    if (!job || isGenerating) return
    let connectedKey = apiKey
    try { if (!connectedKey) connectedKey = await getStoredStudioApiKey() } catch { /* handled as an unconfigured key below */ }
    if (!connectedKey || !connectedKey.includes(':')) {
      setGenerationError('Connect a valid Fal API key before resuming this job.')
      setShowKeyModal(true)
      return
    }
    setGenerationError('')
    setIsGenerating(true)
    setGeneratingProgress(10)
    setGeneratingStage('Reconnecting to Fal…')
    const controller = new AbortController()
    generationControllerRef.current = controller
    try {
      const result = await resumeFalQueue({
        job,
        apiKey: connectedKey.trim(),
        signal: controller.signal,
        onProgress: ({ progress, message }) => {
          setGeneratingProgress(progress)
          setGeneratingStage(`${message} ${progress}%`)
        },
      })
      const metadata = job.metadata || {}
      const kind = metadata.kind === 'image' ? 'image' : 'video'
      const fallbackModelId = kind === 'image' ? 'flux-1.1-pro' : 'kling-3-pro'
      const model = getStudioModel(metadata.modelId || fallbackModelId)
      const mediaUrl = extractFalMediaUrl(result, kind)
      if (!mediaUrl) throw new Error('Fal completed the recovered job without returning media.')
      let recoveredMediaId = null
      let attachedToAnimationShot = false
      try {
        const response = await fetch(mediaUrl)
        if (response.ok) {
          const blob = await response.blob()
          const { saveMedia } = await import('../db')
          recoveredMediaId = await saveMedia({
            blob,
            mime: blob.type || (kind === 'video' ? 'video/mp4' : 'image/jpeg'),
            filename: `${String(metadata.shotTitle || metadata.modelName || 'recovered-media').replace(/[^\w-]+/g, '_')}.${kind === 'video' ? 'mp4' : 'jpg'}`,
            meta: { retained: true, kind: 'fal-recovered-output', projectId: metadata.projectId || '', shotId: metadata.shotId || '', queueJobId: job.id },
          })
          if (metadata.source === 'Animation Studio' && metadata.projectId && metadata.shotId && kind === 'video') {
            try {
              const { loadAnimationProject, saveAnimationProject } = await import('../animation-studio/projectStorage')
              const project = await loadAnimationProject(metadata.projectId)
              const shot = project?.story?.shots?.find(item => item.id === metadata.shotId)
              if (project && shot) {
                const take = {
                  id: crypto.randomUUID(),
                  mediaId: recoveredMediaId,
                  createdAt: Date.now(),
                  provider: 'fal',
                  model: metadata.modelId || model.id,
                  durationSeconds: Number(metadata.durationSeconds || result.duration || result.duration_sec) || 0,
                  prompt: String(metadata.prompt || '').slice(0, 500),
                  warning: 'Recovered from a saved Fal queue job.',
                }
                const shortClipNeedsLoop = take.durationSeconds > 0 && take.durationSeconds < Number(shot.duration || 0)
                const nextProject = {
                  ...project,
                  assets: [{ id: crypto.randomUUID(), kind: 'video', name: `${shot.title || 'Shot'} · Recovered take`, mediaId: recoveredMediaId, provider: 'fal', model: take.model, source: 'recovered', createdAt: Date.now() }, ...(project.assets || [])],
                  story: {
                    ...project.story,
                    shots: project.story.shots.map(item => item.id === shot.id
                      ? { ...item, selectedTakeId: take.id, takes: [...(item.takes || []), take], motionClipLoop: shortClipNeedsLoop || item.motionClipLoop }
                      : item),
                  },
                  updatedAt: Date.now(),
                }
                await saveAnimationProject(nextProject)
                attachedToAnimationShot = true
              }
            } catch { /* keep the recovered clip in the media gallery if project linking fails */ }
          }
        }
      } catch { /* the provider URL remains available in the media gallery */ }
      const recoveredRun = {
        id: `recovered_${job.id}`,
        modelId: model.id,
        modelName: metadata.modelName || model.name,
        kind,
        prompt: metadata.prompt || `Recovered ${kind} generation`,
        settings: {},
        mediaUrl,
        url: mediaUrl,
        mediaId: recoveredMediaId,
        animationShotRecovered: attachedToAnimationShot,
        posterUrl: kind === 'video' ? mediaUrl : '',
        timestamp: Date.now(),
        favorite: false,
        recovered: true,
        isLiveKey: true,
      }
      setRuns(saveStoredStudioRun(recoveredRun))
      setPendingJobs(getStoredStudioJobs())
      setActiveViewerRun(recoveredRun)
      setGeneratingProgress(100)
      setGeneratingStage('Recovered media is ready')
    } catch (resumeError) {
      setPendingJobs(getStoredStudioJobs())
      if (resumeError?.name !== 'AbortError') setGenerationError(resumeError?.message || 'Could not resume the Fal job.')
    } finally {
      setIsGenerating(false)
      setGeneratingProgress(0)
      setGeneratingStage('')
      if (generationControllerRef.current === controller) generationControllerRef.current = null
    }
  }

  const handleStartFrame = (event) => {
    const file = event.target.files?.[0]
    if (!file) return
    if (!file.type.startsWith('image/')) {
      setGenerationError('Choose an image file for the starting frame.')
      event.target.value = ''
      return
    }
    if (file.size > 25 * 1024 * 1024) {
      setGenerationError('The starting image must be 25 MB or smaller.')
      event.target.value = ''
      return
    }
    setGenerationError('')
    const reader = new FileReader()
    reader.onload = () => setStartFrameUrl(String(reader.result || ''))
    reader.onerror = () => setGenerationError('Could not read the starting image.')
    reader.readAsDataURL(file)
  }

  const handleSaveKey = async () => {
    await saveStoredStudioApiKey(tempApiKey)
    setApiKey(tempApiKey)
    setShowKeyModal(false)
    setKeySavedToast(true)
    setTimeout(() => setKeySavedToast(false), 3000)
  }

  const handleCopyPrompt = (text) => {
    navigator.clipboard?.writeText(text)
    setCopiedPrompt(true)
    setTimeout(() => setCopiedPrompt(false), 2000)
  }

  const handleReuse = (run) => {
    setSelectedModelId(getStudioModel(run.modelId).id)
    setPrompt(run.prompt)
    if (run.settings) {
      setSettings(run.settings)
    }
    setActiveViewerRun(null)
  }

  const handlePopOut = () => {
    if (typeof window !== 'undefined' && window.__YOGATIK_DESKTOP__?.openMediaStudio) {
      window.__YOGATIK_DESKTOP__.openMediaStudio()
      onClose?.()
    } else {
      const popupUrl = `${window.location.origin}${window.location.pathname}?media_studio=1`
      window.open(popupUrl, 'YogatikMediaStudio', 'width=1300,height=860')
      onClose?.()
    }
  }

  if (!isOpen) return null

  return (
    <div className="modal-backdrop studio-backdrop" onClick={onClose}>
      <div className="modal-dialog studio-modal-container" onClick={e => e.stopPropagation()}>
        {/* Header */}
        <div className="studio-header">
          <div className="studio-brand">
            <div className="studio-brand-icon">
              <Sparkles size={18} color="#ec4899" />
            </div>
            <div>
              <div className="studio-title-row">
                <h3 className="studio-title">Creative Media Studio</h3>
                <span className="studio-model-count">{STUDIO_MODELS.length} Verified Models</span>
                <span className="studio-open-badge">Kling &middot; Seedance &middot; Wan &middot; Flux</span>
              </div>
              <p className="studio-subtitle">Unified image and video synthesis studio for creators</p>
            </div>
          </div>

          <div className="studio-header-actions">
            <button
              className={`small-btn studio-key-btn${apiKey ? ' configured' : ''}`}
              onClick={() => setShowKeyModal(true)}
              title="Platform API Key (id:secret)"
            >
              <Key size={13} />
              {apiKey ? 'API Key Configured' : 'Connect Key'}
            </button>
            {!isStandalone && (
              <button
                className="icon-btn popout-btn"
                onClick={handlePopOut}
                title="Pop out to dedicated window"
                aria-label="Pop out to dedicated window"
              >
                <ExternalLink size={16} />
              </button>
            )}
            <button className="icon-btn" onClick={onClose} title="Close Studio" aria-label="Close Studio">
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Main Content: Split Studio Workspace */}
        <div className="studio-body">
          {/* Top Section: Model Bar & Parameter Composer */}
          <div className="studio-composer-section">
            <div className="studio-model-selector-row">
              {/* Category Pills */}
              <div className="studio-cat-pills">
                {STUDIO_CATEGORIES.map(c => (
                  <button
                    key={c}
                    className={`studio-cat-btn${category === c ? ' active' : ''}`}
                    onClick={() => setCategory(c)}
                  >
                    {c === 'video' ? <Film size={12} /> : c === 'image' ? <ImageIcon size={12} /> : <Sliders size={12} />}
                    {c.toUpperCase()}
                  </button>
                ))}
              </div>

              {/* Model Dropdown Trigger */}
              <div className="studio-model-dropdown-wrap">
                <button
                  type="button"
                  className="studio-model-picker-btn"
                  onClick={() => setModelDropdownOpen(o => !o)}
                >
                  <div className="studio-model-picker-info">
                    <span className="studio-model-kind-tag">
                      {selectedModel.kind === 'video' ? '🎬 VIDEO' : '🖼️ IMAGE'}
                    </span>
                    <span className="studio-model-picker-name">{selectedModel.name}</span>
                    <span className="studio-model-picker-badge">{selectedModel.badge}</span>
                  </div>
                  <ChevronDown size={14} />
                </button>
                {modelDropdownOpen && (
                  <div className="studio-models-menu">
                    <div className="studio-models-search-bar">
                      <input
                        type="text"
                        placeholder={`Search ${STUDIO_MODELS.length} verified models (Kling, Seedance, Wan, Flux)...`}
                        value={searchQuery}
                        onChange={e => setSearchQuery(e.target.value)}
                        autoFocus
                      />
                    </div>
                    <div className="studio-models-list">
                      {filteredModels.map(m => (
                        <div
                          key={m.id}
                          className={`studio-model-option${m.id === selectedModelId ? ' selected' : ''}`}
                          onClick={() => {
                            setSelectedModelId(m.id)
                            setModelDropdownOpen(false)
                          }}
                        >
                          <div className="studio-model-option-top">
                            <span className="studio-model-option-name">{m.name}</span>
                            <span className="studio-model-option-provider">{m.provider}</span>
                          </div>
                          <p className="studio-model-option-desc">{m.description}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Prompt Composer & Controls */}
            <div className="studio-prompt-box">
              <textarea
                className="studio-prompt-textarea"
                rows={3}
                placeholder={`Describe your ${selectedModel.kind === 'video' ? 'video scene and camera dynamics' : 'image concept in detail'} (e.g. "A 35mm anamorphic shot of an astronaut floating through a neon-lit cybernetic nebula, cinematic lighting, photorealistic...")`}
                value={prompt}
                onChange={e => setPrompt(e.target.value)}
                onKeyDown={e => {
                  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                    handleGenerate()
                  }
                }}
              />

              {selectedModel.kind === 'video' && selectedModel.supportsStartFrame && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10, flexWrap: 'wrap' }}>
                  <label className="small-btn" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <ImageIcon size={13} />
                    {startFrameUrl ? 'Replace starting image' : 'Add starting image'}
                    <input type="file" accept="image/*" onChange={handleStartFrame} hidden />
                  </label>
                  {startFrameUrl && (
                    <>
                      <img src={startFrameUrl} alt="Video starting frame" style={{ width: 44, height: 34, objectFit: 'cover', borderRadius: 5 }} />
                      <button type="button" className="small-btn" onClick={() => setStartFrameUrl('')}>Remove</button>
                    </>
                  )}
                  <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Image-to-video uses your image as the opening frame.</span>
                </div>
              )}

              {/* Dynamic Parameter Pills Row */}
              <div className="studio-params-row">
                <div className="studio-params-group">
                  {/* Aspect Ratio */}
                  {selectedModel.aspectRatios?.length > 0 && (
                    <div className="studio-param-item">
                      <span className="studio-param-label">Aspect</span>
                      <select
                        className="studio-select"
                        value={settings.aspectRatio || selectedModel.defaultSettings.aspectRatio}
                        onChange={e => setSettings(s => ({ ...s, aspectRatio: e.target.value }))}
                      >
                        {selectedModel.aspectRatios.map(ar => (
                          <option key={ar} value={ar}>{ar}</option>
                        ))}
                      </select>
                    </div>
                  )}

                  {/* Duration (Video only) */}
                  {selectedModel.kind === 'video' && selectedModel.durations?.length > 0 && (
                    <div className="studio-param-item">
                      <span className="studio-param-label">Duration</span>
                      <select
                        className="studio-select"
                        value={settings.duration || selectedModel.defaultSettings.duration}
                        onChange={e => setSettings(s => ({ ...s, duration: e.target.value }))}
                      >
                        {selectedModel.durations.map(d => (
                          <option key={d} value={d}>{d}</option>
                        ))}
                      </select>
                    </div>
                  )}

                  {/* Resolution */}
                  {selectedModel.resolutions?.length > 0 && (
                    <div className="studio-param-item">
                      <span className="studio-param-label">Quality</span>
                      <select
                        className="studio-select"
                        value={settings.resolution || selectedModel.defaultSettings.resolution}
                        onChange={e => setSettings(s => ({ ...s, resolution: e.target.value }))}
                      >
                        {selectedModel.resolutions.map(r => (
                          <option key={r} value={r}>{r.toUpperCase()}</option>
                        ))}
                      </select>
                    </div>
                  )}

                  {/* Motion Bucket (Kling / Seedance / Wan) */}
                  {selectedModel.supportsMotion && (
                    <div className="studio-param-item">
                      <span className="studio-param-label">Motion: {settings.motion || 5}</span>
                      <input
                        type="range"
                        min={1}
                        max={10}
                        value={settings.motion || 5}
                        onChange={e => setSettings(s => ({ ...s, motion: Number(e.target.value) }))}
                        className="studio-range"
                      />
                    </div>
                  )}
                </div>

                {/* Generate Button */}
                <button
                  className="hero-btn primary studio-submit-btn"
                  onClick={handleGenerate}
                  disabled={!prompt.trim() || isGenerating}
                >
                  {isGenerating ? (
                    <>
                      <RefreshCw size={15} className="spin-icon" />
                          {generatingStage || `Generating ${generatingProgress}%`}
                    </>
                  ) : (
                    <>
                      <Wand2 size={15} />
                      Render {selectedModel.kind === 'video' ? 'Video' : 'Image'}
                    </>
                  )}
                </button>
                {isGenerating && (
                  <button type="button" className="small-btn" onClick={() => generationControllerRef.current?.abort()}>
                    Cancel generation
                  </button>
                )}
              </div>
              {generationError && (
                <div role="alert" style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginTop: 10, padding: '9px 11px', borderRadius: 8, color: '#fecaca', background: 'rgba(127,29,29,.28)', border: '1px solid rgba(248,113,113,.35)', fontSize: 12 }}>
                  <AlertCircle size={15} style={{ flexShrink: 0 }} />
                  <span>{generationError}</span>
                </div>
              )}
            </div>
          </div>

          {pendingJobs.length > 0 && (
            <section className="studio-pending-jobs" aria-label="Recover pending Fal jobs">
              <div className="studio-pending-jobs__header">
                <div>
                  <strong><RefreshCw size={14} /> Pending cloud jobs ({pendingJobs.length})</strong>
                  <p>Closing the studio leaves Fal processing in the background. If Yogatik stops, reconnect here to check the existing request; resuming does not submit a second generation.</p>
                </div>
              </div>
              {pendingJobs.map(job => (
                <div className="studio-pending-job" key={job.id}>
                  <div className="studio-pending-job__details">
                    <strong>{job.metadata?.modelName || job.endpoint || 'Fal media job'}</strong>
                    <span>{job.metadata?.source || 'Cloud generation'} · {job.status || 'IN_QUEUE'} · {new Date(job.createdAt).toLocaleString()}</span>
                    {job.lastError && <small>{job.lastError}</small>}
                  </div>
                  <button type="button" className="small-btn" onClick={() => resumePendingJob(job)} disabled={isGenerating}>
                    {isGenerating ? 'Checking…' : 'Resume'}
                  </button>
                  <button type="button" className="small-btn" onClick={() => setPendingJobs(deleteStoredStudioJob(job.id))} disabled={isGenerating} title="Forget the saved recovery link; the cloud job may continue.">Forget</button>
                </div>
              ))}
            </section>
          )}

          {/* Bottom Section: Media Gallery & History */}
          <div className="studio-gallery-section">
            <div className="studio-gallery-header">
              <div className="studio-gallery-tabs">
                <button
                  className={`studio-gtab${galleryFilter === 'all' ? ' active' : ''}`}
                  onClick={() => setGalleryFilter('all')}
                >
                  All Media ({runs.length})
                </button>
                <button
                  className={`studio-gtab${galleryFilter === 'video' ? ' active' : ''}`}
                  onClick={() => setGalleryFilter('video')}
                >
                  <Film size={12} /> Videos ({runs.filter(r => r.kind === 'video').length})
                </button>
                <button
                  className={`studio-gtab${galleryFilter === 'image' ? ' active' : ''}`}
                  onClick={() => setGalleryFilter('image')}
                >
                  <ImageIcon size={12} /> Images ({runs.filter(r => r.kind === 'image').length})
                </button>
                <button
                  className={`studio-gtab${galleryFilter === 'favorites' ? ' active' : ''}`}
                  onClick={() => setGalleryFilter('favorites')}
                >
                  <Heart size={12} /> Favorites ({runs.filter(r => r.favorite).length})
                </button>
              </div>
            </div>

            {/* Gallery Grid */}
            <div className="studio-masonry-grid">
              {visibleRuns.length === 0 ? (
                <div className="studio-empty-gallery">
                  <Film size={32} color="var(--text-secondary)" />
                  <h4>No creations yet</h4>
                  <p>Select a model above, write a prompt, and hit Render to generate your first scene.</p>
                </div>
              ) : (
                visibleRuns.map(run => (
                  <div
                    key={run.id}
                    className="studio-media-card"
                    onClick={() => setActiveViewerRun(run)}
                  >
                    <div className="studio-media-thumb-wrap">
                      {run.kind === 'video' ? (
                        <div className="studio-video-thumb">
                          <video
                            src={run.mediaUrl}
                            poster={run.posterUrl || run.mediaUrl}
                            muted
                            loop
                            playsInline
                            onMouseEnter={e => e.target.play().catch(() => {})}
                            onMouseLeave={e => e.target.pause()}
                          />
                          <div className="studio-video-play-indicator">
                            <Play size={14} />
                          </div>
                        </div>
                      ) : (
                        <img src={run.mediaUrl} alt={run.prompt} loading="lazy" />
                      )}

                      <div className="studio-card-overlay">
                        <button
                          className="studio-card-action-btn"
                          onClick={(e) => {
                            e.stopPropagation()
                            setRuns(toggleFavoriteStudioRun(run.id))
                          }}
                          title="Favorite"
                        >
                          <Heart size={13} fill={run.favorite ? '#ec4899' : 'none'} color={run.favorite ? '#ec4899' : '#fff'} />
                        </button>
                        <button
                          className="studio-card-action-btn"
                          onClick={(e) => {
                            e.stopPropagation()
                            setRuns(deleteStoredStudioRun(run.id))
                          }}
                          title="Delete"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>

                    <div className="studio-card-details">
                      <div className="studio-card-meta">
                        <span className="studio-card-model">{run.modelName}</span>
                        <span className="studio-card-kind">{run.kind.toUpperCase()}</span>
                        {!(run.isLiveKey === true || run.live === true) && (
                          <span style={{ fontSize: 9, letterSpacing: '.04em', color: '#fbbf24' }}>LEGACY PREVIEW</span>
                        )}
                      </div>
                      <p className="studio-card-prompt" title={run.prompt}>{run.prompt}</p>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Media Viewer Modal */}
        {activeViewerRun && (
          <div className="studio-viewer-overlay" onClick={() => setActiveViewerRun(null)}>
            <div className="studio-viewer-box" onClick={e => e.stopPropagation()}>
              <div className="studio-viewer-media-container">
                {activeViewerRun.kind === 'video' && !mediaError ? (
                  <video
                    src={activeViewerRun.mediaUrl}
                    poster={activeViewerRun.posterUrl || activeViewerRun.mediaUrl}
                    controls
                    autoPlay
                    loop
                    playsInline
                    crossOrigin="anonymous"
                    onError={() => setMediaError(true)}
                  />
                ) : activeViewerRun.kind === 'video' && mediaError ? (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: '100%' }}>
                    {activeViewerRun.posterUrl && (
                      <img
                        src={activeViewerRun.posterUrl}
                        alt={activeViewerRun.prompt}
                        style={{ width: '100%', maxHeight: '55vh', objectFit: 'contain', borderRadius: 8 }}
                      />
                    )}
                    <div style={{ marginTop: 12, padding: '10px 14px', background: 'rgba(236,72,153,0.1)', border: '1px solid rgba(236,72,153,0.25)', borderRadius: 10, display: 'flex', alignItems: 'center', gap: 12, width: '100%', boxSizing: 'border-box' }}>
                      <AlertCircle size={18} color="#ec4899" style={{ flexShrink: 0 }} />
                      <div style={{ fontSize: 13, color: '#f3f4f6', flexGrow: 1 }}>
                        <strong>Video preview could not be played here</strong>
                        <div style={{ color: '#9ca3af', fontSize: 12, marginTop: 2 }}>
                          The generated file is still available from Fal. Open it in your browser or download it below.
                        </div>
                      </div>
                      <a className="hero-btn primary small-btn" href={activeViewerRun.mediaUrl} target="_blank" rel="noreferrer">
                        <ExternalLink size={12} /> Open video
                      </a>
                    </div>
                  </div>
                ) : (
                  <img
                    src={activeViewerRun.mediaUrl}
                    alt={activeViewerRun.prompt}
                    onError={(e) => {
                      if (activeViewerRun.posterUrl && e.target.src !== activeViewerRun.posterUrl) {
                        e.target.src = activeViewerRun.posterUrl
                      } else {
                        setMediaError(true)
                      }
                    }}
                  />
                )}
              </div>

              <div className="studio-viewer-info-panel">
                <div className="studio-viewer-top">
                  <div className="studio-viewer-model-badge">
                    <Sparkles size={14} color="#ec4899" />
                    <span>{activeViewerRun.modelName}</span>
                  </div>
                  <button className="icon-btn" onClick={() => setActiveViewerRun(null)}>
                    <X size={16} />
                  </button>
                </div>

                {!(activeViewerRun.isLiveKey === true || activeViewerRun.live === true) && (
                  <p style={{ color: '#fbbf24', fontSize: 11, margin: '8px 0 0' }}>
                    This saved item is a legacy preview and was not returned by the selected Fal model.
                  </p>
                )}

                <div className="studio-viewer-prompt-card">
                  <div className="studio-viewer-prompt-header">
                    <span>PROMPT</span>
                    <button
                      className="small-btn"
                      onClick={() => handleCopyPrompt(activeViewerRun.prompt)}
                    >
                      {copiedPrompt ? <Check size={12} /> : <Copy size={12} />}
                      {copiedPrompt ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <p className="studio-viewer-prompt-text">{activeViewerRun.prompt}</p>
                </div>

                <div className="studio-viewer-settings-summary">
                  <span className="studio-setting-chip">Aspect: {activeViewerRun.settings?.aspectRatio || '16:9'}</span>
                  {activeViewerRun.settings?.duration && (
                    <span className="studio-setting-chip">Duration: {activeViewerRun.settings.duration}</span>
                  )}
                  {activeViewerRun.settings?.resolution && (
                    <span className="studio-setting-chip">Res: {activeViewerRun.settings.resolution}</span>
                  )}
                </div>

                <div className="studio-viewer-actions-row">
                  <button
                    className="hero-btn primary studio-viewer-reuse-btn"
                    onClick={() => handleReuse(activeViewerRun)}
                  >
                    <RefreshCw size={14} /> Reuse & Edit Settings
                  </button>
                  {activeViewerRun.kind === 'video' && onOpenVideoStudio && (
                    <button
                      className="hero-btn secondary"
                      onClick={() => {
                        onOpenVideoStudio(activeViewerRun.mediaUrl)
                        onClose()
                      }}
                      title="Open in Video Studio to trim, edit, or launch in VLC"
                    >
                      <Film size={14} color="#06b6d4" /> Edit in Video Studio
                    </button>
                  )}
                  <a
                    href={activeViewerRun.mediaUrl}
                    download={`studio_${activeViewerRun.id}.${activeViewerRun.kind === 'video' ? 'mp4' : 'jpg'}`}
                    target="_blank"
                    rel="noreferrer"
                    className="hero-btn secondary"
                  >
                    <Download size={14} /> Download
                  </a>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* API Key Modal */}
        {showKeyModal && (
          <div className="studio-viewer-overlay" onClick={() => setShowKeyModal(false)}>
            <div className="studio-key-modal" onClick={e => e.stopPropagation()}>
              <div className="studio-key-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Key size={18} color="#ec4899" />
                  <h4>Fal API Key</h4>
                </div>
                <button className="icon-btn" onClick={() => setShowKeyModal(false)}>
                  <X size={16} />
                </button>
              </div>
              <p className="studio-key-desc">
                Enter your Fal API key formatted as <code>id:secret</code>. Yogatik sends your prompt to Fal’s verified model endpoints; Fal bills cloud generation to your account. The key is saved in this app’s local storage.
              </p>
              <input
                type="password"
                className="studio-key-input"
                placeholder="key_id:key_secret"
                value={tempApiKey}
                onChange={e => setTempApiKey(e.target.value)}
              />
              <div className="studio-key-actions">
                <button className="small-btn" onClick={() => setShowKeyModal(false)}>Cancel</button>
                <button className="hero-btn primary" onClick={handleSaveKey}>Save Key</button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
