import React, { useEffect, useRef, useState } from 'react'
import { Clapperboard, FolderOpen, Pause, Play, Video } from 'lucide-react'
import './longVideoCreator.css'

const statusText = {
  queued: 'Queued',
  running: 'Rendering',
  pausing: 'Pausing',
  paused: 'Paused',
  interrupted: 'Interrupted',
  failed: 'Render failed',
  completed: 'Video ready',
}

const BLENDER_USE_CASES = [
  { id: 'product_render', label: 'Product turntable', description: 'Build a 3D product shot with a rotating camera.' },
  { id: 'architectural_flythrough', label: 'Architecture fly-through', description: 'Animate a camera through a building or space.' },
  { id: 'exploded_explainer', label: 'Exploded-view explainer', description: 'Separate and animate product parts for an explainer.' },
  { id: 'game_cinematic', label: 'Game asset cinematic', description: 'Create and render a short 3D asset reveal.' },
]

export default function LongVideoCreator({ desktop, visible }) {
  const [prompt, setPrompt] = useState('')
  const [style, setStyle] = useState('normal')
  const [hours, setHours] = useState('3')
  const [source, setSource] = useState('')
  const [job, setJob] = useState(null)
  const [loading, setLoading] = useState(true)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [pollError, setPollError] = useState('')
  const [blenderPending, setBlenderPending] = useState(false)
  const [blenderStatus, setBlenderStatus] = useState('')
  const [blenderError, setBlenderError] = useState('')
  const requestVersion = useRef(0)

  useEffect(() => {
    if (!visible || pending) return
    let disposed = false
    let timer
    async function refresh() {
      const version = requestVersion.current
      try {
        const result = await desktop.getLongVideoStatus()
        if (!result?.ok) throw new Error(result?.error || 'Could not read the render status.')
        if (!disposed && version === requestVersion.current) {
          setJob(result.job)
          setPollError('')
        }
      } catch (err) {
        if (!disposed && version === requestVersion.current) setPollError(err.message)
      } finally {
        if (!disposed) {
          setLoading(false)
          timer = setTimeout(refresh, 2000)
        }
      }
    }
    refresh()
    return () => { disposed = true; clearTimeout(timer) }
  }, [desktop, visible, pending])

  async function runAction(invoke) {
    requestVersion.current += 1
    setPending(true)
    setError('')
    try {
      const result = await invoke()
      if (!result?.ok) throw new Error(result?.error || 'The desktop app could not complete this action.')
      if ('job' in result) setJob(result.job)
      if (result.path) setSource(result.path)
    } catch (err) {
      setError(err.message)
    } finally {
      setPending(false)
    }
  }

  const active = ['queued', 'running', 'pausing'].includes(job?.status)
  const resumable = ['paused', 'interrupted', 'failed'].includes(job?.status)
  const durationHours = Number(hours)
  const canStart = prompt.trim() && durationHours >= 3 && Number.isSafeInteger(Math.ceil(durationHours * 3600)) &&
    !loading && !pending && !active && !pollError

  function start(event) {
    event.preventDefault()
    if (!canStart) return
    const options = { prompt: prompt.trim(), style, durationHours }
    if (style === 'normal' && source) options.sourceVideo = source
    runAction(() => desktop.startLongVideo(options))
  }

  async function startBlenderWorkflow(useCase) {
    if (!prompt.trim() || blenderPending) return
    const request = [
      `Create a Blender-native 3D ${useCase.replace(/_/g, ' ')} video with the Rust Blender MCP connector.`,
      'Use editable Blender geometry, materials, camera staging, lighting, and animation. Render a playable MP4, then open the exact local output path in Video Studio with video_studio_open so I can preview and edit it.',
      `Brief: ${prompt.trim()}`,
    ].join('\n\n')

    setBlenderPending(true)
    setBlenderStatus('')
    setBlenderError('')
    try {
      const bridge = typeof window !== 'undefined' ? window.__YOGATIK_DESKTOP__ : null
      if (bridge?.sendPromptToMain) {
        const result = await bridge.sendPromptToMain(request)
        if (result?.success === false) throw new Error('The main chat window is unavailable.')
        setBlenderStatus('Sent to Yogatik AI in the main chat. The Rust Blender MCP connector is required for rendering.')
        return
      }

      if (!navigator.clipboard?.writeText) throw new Error('This browser cannot send or copy the Blender render request.')
      await navigator.clipboard.writeText(request)
      setBlenderStatus('Copied the Blender render request. Paste it into Yogatik AI chat after connecting Rust Blender MCP.')
    } catch (err) {
      setBlenderError(err?.message || 'Could not send the Blender render request.')
    } finally {
      setBlenderPending(false)
    }
  }

  return (
    <section className="long-video-creator" aria-label="Create a long video" hidden={!visible}>
      <div className="long-video-content">
        <form className="long-video-form" onSubmit={start}>
          <h2>Create a long video</h2>
          <p>Describe your video. Yogatik plans the scenes, creates a continuous soundtrack and exports one MP4. Normal videos use cinematic local scenery or your own footage. Animation creates moving, illustrated landscapes.</p>
          <label>
            Video brief
            <textarea required rows={4} maxLength={4000} value={prompt} onChange={e => setPrompt(e.target.value)}
              placeholder="A quiet journey through the mountains from sunrise to dusk" />
          </label>
          <fieldset className="long-video-styles">
            <legend>Video style</legend>
            <div>
              <label className={style === 'normal' ? 'selected' : ''}>
                <input type="radio" name="long-video-style" value="normal"
                  checked={style === 'normal'} onChange={e => setStyle(e.target.value)} />
                <Video size={16} aria-hidden="true" /> Normal
              </label>
              <label className={style === 'animation' ? 'selected' : ''}>
                <input type="radio" name="long-video-style" value="animation"
                  checked={style === 'animation'} onChange={e => setStyle(e.target.value)} />
                <Clapperboard size={16} aria-hidden="true" /> Animation
              </label>
            </div>
          </fieldset>
          {style === 'normal' ? (
            <div className="long-video-source">
              <p>Generate scenic chapters automatically or use footage from your computer.</p>
              <div className="long-video-actions">
                <button type="button" className="studio-header-pill-btn" disabled={pending}
                  onClick={() => runAction(() => desktop.chooseLongVideoSource())}>
                  <FolderOpen size={14} /> {source ? 'Change footage' : 'Choose footage'}
                </button>
                {source && <button type="button" className="studio-header-pill-btn" onClick={() => setSource('')}>Remove footage</button>}
              </div>
              {source && <p className="long-video-path" title={source}>{source}</p>}
            </div>
          ) : <p className="long-video-style-note">Build illustrated scenes with camera motion and ambient sound.</p>}
          <label className="long-video-hours">
            Duration in hours
            <input type="number" required min="3" step="any" value={hours} onChange={e => setHours(e.target.value)} />
          </label>
          <button type="submit" className="hero-btn primary" disabled={!canStart}>
            <Play size={15} /> Generate video
          </button>
        </form>
        <section className="blender-video-card" aria-label="Blender 3D video workflows">
          <div>
            <h3>Render a 3D video with Blender</h3>
            <p>Use real Blender geometry, materials, camera moves, and animation for product turntables, architecture, exploded-view explainers, and game cinematics. The request goes to Yogatik AI chat, then the rendered MP4 opens in Video Studio.</p>
            <p className="blender-video-requirements">Requires the Rust Blender MCP connector, Blender 4.2 or newer, and its one-time Blender add-on install.</p>
          </div>
          <div className="long-video-actions">
            {BLENDER_USE_CASES.map(useCase => (
              <button
                key={useCase.id}
                type="button"
                className="studio-header-pill-btn"
                title={useCase.description}
                disabled={!prompt.trim() || blenderPending}
                onClick={() => startBlenderWorkflow(useCase.id)}
              >
                <Video size={14} /> {useCase.label}
              </button>
            ))}
          </div>
          {blenderStatus && <p className="blender-video-status" role="status">{blenderStatus}</p>}
          {blenderError && <p className="blender-video-error" role="alert">{blenderError}</p>}
        </section>
        <section className="long-video-job" aria-label="Latest video render">
          <h3>Latest render</h3>
          {job ? (
            <>
              <strong className="long-video-status" role="status">{statusText[job.status] || job.status}</strong>
              <p className="long-video-brief">{job.prompt}</p>
              <p>{job.style === 'normal' ? 'Normal' : 'Animation'} · {job.durationHours} hours</p>
              <progress max={100} value={job.progress || 0} aria-label="Render progress" />
              <p>{Math.floor(job.progress || 0)}%{job.stage && ` · ${job.stage}`}</p>
              {job.error && <p role="alert">{job.error}</p>}
              {['queued', 'running'].includes(job.status) && (
                <button type="button" className="studio-header-pill-btn" disabled={pending}
                  onClick={() => runAction(() => desktop.pauseLongVideo())}><Pause size={14} /> Pause render</button>
              )}
              {resumable && (
                <button type="button" className="studio-header-pill-btn" disabled={pending}
                  onClick={() => runAction(() => desktop.resumeLongVideo())}><Play size={14} /> Resume render</button>
              )}
              {job.status === 'completed' && <>
                <p className="long-video-path">{job.output}</p>
                <button type="button" className="studio-header-pill-btn" disabled={pending}
                  onClick={() => runAction(() => desktop.revealLongVideo())}><FolderOpen size={14} /> Show in folder</button>
              </>}
            </>
          ) : <p>{loading ? 'Checking render status…' : 'Your video and its progress will appear here.'}</p>}
          {pollError && <p role="alert">{pollError}</p>}
          {error && <p role="alert">{error}</p>}
        </section>
      </div>
    </section>
  )
}
