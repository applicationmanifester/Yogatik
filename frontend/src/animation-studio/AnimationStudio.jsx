import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Clapperboard, Download, FileDown, FilePlus2, FileUp, Layers3, Pause, Play, Plus, Redo2, Square, Undo2, X } from 'lucide-react'
import { createProject, createLayer, createAudioTrack, AnimationEngine, serializeProject, deserializeProject } from './AnimationEngine'
import { buildProductionRenderArgs } from './productionBrief'
import { listAnimationProjects, loadAnimationProject, loadLastAnimationProject, saveAnimationProject } from './projectStorage'
import Timeline from './Timeline'
import AudioRecorder from './AudioRecorder'
import { generateComfyAudio, muxComfyVideoAudio, generateComfyAnimation } from '../comfy'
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
  const [initialProject] = useState(() => makeStarterProject())
  const [project, setProject] = useState(initialProject)
  const [, setHistoryRevision] = useState(0)
  const [projectLibrary, setProjectLibrary] = useState([])
  const [storageReady, setStorageReady] = useState(false)
  const [selectedLayerId, setSelectedLayerId] = useState(initialProject.layers[0]?.id || null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [isExporting, setIsExporting] = useState(false)
  const [exportProgress, setExportProgress] = useState(0)
  const [error, setError] = useState('')
  const [saveState, setSaveState] = useState('Saved locally')
  const [productionBusy, setProductionBusy] = useState(false)
  const [productionProgress, setProductionProgress] = useState('')
  const [productionResults, setProductionResults] = useState([])
  const [productionError, setProductionError] = useState('')
  const [productionNote, setProductionNote] = useState('')
  const [musicPrompt, setMusicPrompt] = useState('')
  const [audioMode, setAudioMode] = useState('tts') // 'tts' | 'music'
  const [audioText, setAudioText] = useState('')
  const [audioPrompt, setAudioPrompt] = useState('')
  const [audioBusy, setAudioBusy] = useState(false)
  const [audioResult, setAudioResult] = useState(null)
  const [animationBusy, setAnimationBusy] = useState(false)
  const [animationResult, setAnimationResult] = useState(null)
  const [comfyReady, setComfyReady] = useState(null)
  const [comfyChecking, setComfyChecking] = useState(false)
  const [comfyActionBusy, setComfyActionBusy] = useState(false)
  const [shotBusyId, setShotBusyId] = useState(null)
  const [takePreviews, setTakePreviews] = useState({})
  const takePreviewUrlsRef = useRef(new Set())
  const activeRenderRef = useRef(null)
  const [animaticIndex, setAnimaticIndex] = useState(-1)
  const animaticShots = useMemo(() => [...project.story.shots].sort((a, b) => Number(a.startTime || 0) - Number(b.startTime || 0)), [project.story.shots])
  const canvasRef = useRef(null)
  const engineRef = useRef(null)
  const importRef = useRef(null)
  const historyPastRef = useRef([])
  const historyFutureRef = useRef([])
  const historyLastProjectRef = useRef(null)
  const historySeededRef = useRef(false)
  const historySkipNextRef = useRef(false)
  const historyEditAtRef = useRef(0)

  const resetProjectHistory = useCallback((nextProject) => {
    historyPastRef.current = []
    historyFutureRef.current = []
    historyLastProjectRef.current = JSON.stringify(nextProject)
    historySeededRef.current = true
    historySkipNextRef.current = true
    historyEditAtRef.current = 0
    setHistoryRevision(value => value + 1)
  }, [])

  const undoProject = useCallback(() => {
    const snapshot = historyPastRef.current.pop()
    if (!snapshot) return
    historyFutureRef.current.push(JSON.stringify(project))
    historySkipNextRef.current = true
    setProject(JSON.parse(snapshot))
    setHistoryRevision(value => value + 1)
  }, [project])

  const redoProject = useCallback(() => {
    const snapshot = historyFutureRef.current.pop()
    if (!snapshot) return
    historyPastRef.current.push(JSON.stringify(project))
    historySkipNextRef.current = true
    setProject(JSON.parse(snapshot))
    setHistoryRevision(value => value + 1)
  }, [project])

  const canUndo = historyPastRef.current.length > 0
  const canRedo = historyFutureRef.current.length > 0

  useEffect(() => {
    const snapshot = JSON.stringify(project)
    if (!historySeededRef.current) {
      historySeededRef.current = true
      historyLastProjectRef.current = snapshot
      return
    }
    if (historySkipNextRef.current) {
      historySkipNextRef.current = false
      historyLastProjectRef.current = snapshot
      historyEditAtRef.current = 0
      setHistoryRevision(value => value + 1)
      return
    }
    if (snapshot === historyLastProjectRef.current) return
    const now = Date.now()
    if (now - historyEditAtRef.current > 650) {
      historyPastRef.current.push(historyLastProjectRef.current)
      if (historyPastRef.current.length > 60) historyPastRef.current.shift()
    }
    historyFutureRef.current = []
    historyEditAtRef.current = now
    historyLastProjectRef.current = snapshot
    setHistoryRevision(value => value + 1)
  }, [project])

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

  const refreshComfyReadiness = useCallback(async () => {
    setComfyChecking(true)
    try {
      const { comfyStatusTool } = await import('../tools/localGen')
      setComfyReady(await comfyStatusTool.execute())
    } catch (statusError) {
      setComfyReady({ success: false, running: false, error: statusError?.message || 'ComfyUI status could not be read.' })
    } finally { setComfyChecking(false) }
  }, [])

  const connectOrStartComfy = useCallback(async () => {
    setComfyActionBusy(true)
    setError('')
    try {
      const { startComfy, setComfyRoot, isDesktopWithComfy } = await import('../comfy')
      if (!isDesktopWithComfy()) {
        setError('ComfyUI video rendering is available in the Yogatik desktop app. This browser can still edit and preview the project.')
        return
      }
      if (!comfyReady?.installed) {
        const dialog = window.__YOGATIK_DIALOG__
        if (!dialog?.pickFolder) {
          setError('Choose the ComfyUI installation folder from Settings → Providers & Keys → ComfyUI video connection.')
          return
        }
        const selected = await dialog.pickFolder({ title: 'Select your ComfyUI folder' })
        if (!selected?.success || !selected.path) return
        const configured = await setComfyRoot(selected.path)
        if (!configured.ok) throw new Error(configured.error || 'That folder does not contain a supported ComfyUI installation.')
      }
      const started = await startComfy()
      if (!started.ok) throw new Error(started.error || 'ComfyUI could not be started. Check the installation and try again.')
      await refreshComfyReadiness()
    } catch (comfyError) {
      setError(comfyError?.message || 'Could not connect to ComfyUI.')
    } finally {
      setComfyActionBusy(false)
    }
  }, [comfyReady?.installed, refreshComfyReadiness])

  useEffect(() => { refreshComfyReadiness() }, [refreshComfyReadiness])

  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    engine.project = project
    engine.setPhysics(project)
    engine.renderFrame(engine.currentTime)
  }, [project])

  useEffect(() => {
    let active = true
    Promise.all([loadLastAnimationProject().catch(() => null), listAnimationProjects().catch(() => [])])
      .then(([saved, library]) => {
        if (!active) return
        setProjectLibrary(library)
        if (saved) {
          resetProjectHistory(saved)
          setProject(saved)
          setSelectedLayerId(saved.layers[0]?.id || null)
        }
      })
      .finally(() => { if (active) setStorageReady(true) })
    return () => { active = false }
  }, [resetProjectHistory])

  // Keep an editable recovery copy on-device. A debounce avoids writing on
  // every keystroke while still protecting long sessions from an accidental close.
  useEffect(() => {
    if (!storageReady) return undefined
    setSaveState('Saving…')
    const timer = window.setTimeout(async () => {
      try {
        await saveAnimationProject(project)
        setProjectLibrary(await listAnimationProjects())
        setSaveState('Saved locally')
      } catch {
        setSaveState('Save failed')
      }
    }, 500)
    return () => window.clearTimeout(timer)
  }, [project, storageReady])

  useEffect(() => {
    if (!isPlaying) return undefined
    const timer = window.setInterval(() => {
      const engine = engineRef.current
      if (engine) setCurrentTime(engine.currentTime)
    }, 80)
    return () => window.clearInterval(timer)
  }, [isPlaying])

  useEffect(() => {
    if (animaticIndex < 0) return undefined
    const shot = animaticShots[animaticIndex]
    if (!shot) { setAnimaticIndex(-1); return undefined }
    const timer = window.setTimeout(() => setAnimaticIndex(index => index + 1), Math.max(0.25, Number(shot.duration) || 4) * 1000)
    return () => window.clearTimeout(timer)
  }, [animaticIndex, animaticShots])

  useEffect(() => () => {
    for (const result of productionResults) {
      if (result.src?.startsWith('blob:')) URL.revokeObjectURL(result.src)
    }
  }, [productionResults])

  useEffect(() => () => {
    for (const url of takePreviewUrlsRef.current) URL.revokeObjectURL(url)
    takePreviewUrlsRef.current.clear()
    activeRenderRef.current?.abort()
  }, [])

  useEffect(() => {
    const onKeyDown = (event) => {
      const target = event.target
      const isEditing = target instanceof HTMLElement && !!target.closest('input, textarea, select, [contenteditable="true"]')
      if (event.key === 'Escape' && !isEditing) { onClose?.(); return }
      if (isEditing) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) redoProject()
        else undoProject()
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault()
        redoProject()
        return
      }
      if (event.code === 'Space' && !event.repeat && !(target instanceof HTMLElement && target.closest('button, a'))) {
        event.preventDefault()
        if (isPlaying) { engineRef.current?.pause(); setIsPlaying(false) }
        else { engineRef.current?.play(); setIsPlaying(true) }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose, isPlaying, undoProject, redoProject])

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
    const track = createAudioTrack({ name: `Audio ${project.audioTracks.length + 1}`, src, role: 'music' })
    setProject((previous) => ({ ...previous, audioTracks: [...previous.audioTracks, track] }))
  }, [project.audioTracks.length])

  const updateAudioTrack = (trackId, updates) => setProject(previous => ({
    ...previous,
    audioTracks: previous.audioTracks.map(track => track.id === trackId ? { ...track, ...updates } : track),
    updatedAt: Date.now(),
  }))

  const removeAudioTrack = (trackId) => setProject(previous => ({
    ...previous,
    audioTracks: previous.audioTracks.filter(track => track.id !== trackId),
    updatedAt: Date.now(),
  }))

  const updateStory = (field, value) => setProject(previous => ({
    ...previous,
    story: { ...previous.story, [field]: value },
    updatedAt: Date.now(),
  }))

  const addShot = () => {
    const shot = {
      id: crypto.randomUUID(),
      title: `Shot ${String(project.story.shots.length + 1).padStart(2, '0')}`,
      description: '',
      duration: 4,
      status: 'draft',
      startTime: currentTime,
      camera: '',
      action: '',
      referenceImage: '',
    }
    setProject(previous => ({
      ...previous,
      story: { ...previous.story, shots: [...previous.story.shots, shot] },
      updatedAt: Date.now(),
    }))
  }

  const updateShot = (shotId, field, value) => setProject(previous => ({
    ...previous,
    story: {
      ...previous.story,
      shots: previous.story.shots.map(shot => shot.id === shotId ? { ...shot, [field]: value } : shot),
    },
    updatedAt: Date.now(),
  }))

  const removeShot = (shotId) => setProject(previous => ({
    ...previous,
    story: { ...previous.story, shots: previous.story.shots.filter(shot => shot.id !== shotId) },
    updatedAt: Date.now(),
  }))

  const addCharacter = () => {
    const character = {
      id: crypto.randomUUID(),
      name: `Character ${project.story.characters.length + 1}`,
      designLock: '',
      palette: '',
      costume: '',
      referenceImageUrl: '',
      referenceSource: '',
    }
    setProject(previous => ({ ...previous, story: { ...previous.story, characters: [...previous.story.characters, character] }, updatedAt: Date.now() }))
  }

  const updateCharacter = (characterId, field, value) => setProject(previous => ({
    ...previous,
    story: { ...previous.story, characters: previous.story.characters.map(character => character.id === characterId ? { ...character, [field]: value } : character) },
    updatedAt: Date.now(),
  }))

  const removeCharacter = (characterId) => setProject(previous => ({
    ...previous,
    story: { ...previous.story, characters: previous.story.characters.filter(character => character.id !== characterId) },
    updatedAt: Date.now(),
  }))

  const importReferenceImage = async (event, onLoaded) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) { setError('Reference images must be JPEG, PNG, or WebP.'); return }
    if (file.size > 1.5 * 1024 * 1024) { setError('Keep each embedded reference image under 1.5 MB so project files remain portable.'); return }
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result)
        reader.onerror = () => reject(new Error('Could not read the selected image.'))
        reader.readAsDataURL(file)
      })
      onLoaded(dataUrl)
      setError('')
    } catch (imageError) { setError(imageError?.message || 'Could not import that image.') }
  }

  const addDialogueLine = (shotId) => {
    if (!project.story.characters.length) { setError('Add a character to the design bible before assigning dialogue.'); return }
    const firstCharacterId = project.story.characters[0].id
    const shot = project.story.shots.find(item => item.id === shotId)
    updateShot(shotId, 'dialogue', [...(shot?.dialogue || []), { characterId: firstCharacterId, text: '' }])
  }

  const updateDialogueLine = (shotId, lineIndex, updates) => {
    const shot = project.story.shots.find(item => item.id === shotId)
    const dialogue = (shot?.dialogue || []).map((line, index) => index === lineIndex ? { ...line, ...updates } : line)
    updateShot(shotId, 'dialogue', dialogue)
  }

  const removeDialogueLine = (shotId, lineIndex) => {
    const shot = project.story.shots.find(item => item.id === shotId)
    updateShot(shotId, 'dialogue', (shot?.dialogue || []).filter((_, index) => index !== lineIndex))
  }

  const renderShotTake = async (shotId) => {
    if (activeRenderRef.current) return
    const shot = project.story.shots.find(item => item.id === shotId)
    if (!shot || shot.status !== 'approved') return
    const controller = new AbortController()
    activeRenderRef.current = controller
    setShotBusyId(shotId)
    setProductionError('')
    try {
      const args = buildProductionRenderArgs({ ...project, story: { ...project.story, shots: [shot] } })
      if (musicPrompt.trim()) args.music_prompt = musicPrompt.trim().slice(0, 2000)
      const { videoRenderTool } = await import('../tools/videoRender')
      const result = await videoRenderTool.execute(args, { signal: controller.signal, onProgress: message => setProductionProgress(String(message || `Rendering ${shot.title}…`)) })
      if (!result?.success) throw new Error(result?.error || `Could not render ${shot.title}.`)
      const row = result.long_form ? result.parts?.[0] : result
      if (!row?.media_id) throw new Error('The renderer returned no saved take. Try the full render action or check the render warning.')
      const manifestTake = row.shot_manifest?.[0]?.takes?.[0] || result.shot_manifest?.[0]?.takes?.[0]
      const take = {
        id: crypto.randomUUID(),
        mediaId: Number(row.media_id),
        createdAt: Date.now(),
        provider: manifestTake?.provider || row.provider || 'comfy-or-illustrated-fallback',
        model: manifestTake?.model || row.model || row.model_family || null,
        seed: Number.isFinite(manifestTake?.seed) ? manifestTake.seed : Number.isFinite(row.seed) ? row.seed : null,
        prompt: shot.motionPrompt || shot.action || shot.description || '',
        warning: [...(result.warnings || []), ...(result.visual_quality_note ? [result.visual_quality_note] : [])].join(' '),
      }
      setProject(previous => ({ ...previous, story: { ...previous.story, shots: previous.story.shots.map(item => item.id === shotId ? { ...item, takes: [...(item.takes || []), take] } : item) }, updatedAt: Date.now() }))
      const { getMedia } = await import('../db')
      const media = await getMedia(take.mediaId)
      if (media?.blob) {
        const src = URL.createObjectURL(media.blob)
        takePreviewUrlsRef.current.add(src)
        setTakePreviews(previous => ({ ...previous, [take.id]: src }))
      }
      setProductionProgress(`Saved take for ${shot.title}.`)
    } catch (renderError) {
      if (controller.signal.aborted || renderError?.name === 'AbortError' || renderError?.message === 'Stopped') setProductionProgress(`Render cancelled for ${shot.title}. Already saved takes remain available.`)
      else { setProductionError(renderError?.message || 'Shot render failed.'); setProductionProgress('') }
    } finally {
      if (activeRenderRef.current === controller) activeRenderRef.current = null
      setShotBusyId(null)
    }
  }

  const cancelAnimationRender = () => activeRenderRef.current?.abort()

  const previewTake = async (take) => {
    if (takePreviews[take.id]) return
    try {
      const { getMedia } = await import('../db')
      const media = await getMedia(take.mediaId)
      if (!media?.blob) throw new Error('This take’s video file is no longer in local media storage.')
      const src = URL.createObjectURL(media.blob)
      takePreviewUrlsRef.current.add(src)
      setTakePreviews(previous => ({ ...previous, [take.id]: src }))
    } catch (previewError) { setProductionError(previewError?.message || 'Could not open this take.') }
  }

  const toggleShotCharacter = (shotId, characterId) => {
    const shot = project.story.shots.find(item => item.id === shotId)
    const ids = new Set(shot?.characterIds || [])
    if (ids.has(characterId)) ids.delete(characterId)
    else ids.add(characterId)
    updateShot(shotId, 'characterIds', [...ids])
  }

  const switchProject = async (projectId) => {
    if (!projectId || projectId === project.id) return
    try {
      const next = await loadAnimationProject(projectId)
      if (!next) throw new Error('The saved project is missing from local storage.')
      resetProjectHistory(next)
      engineRef.current?.pause()
      setIsPlaying(false)
      setCurrentTime(0)
      setProject(next)
      setSelectedLayerId(next.layers[0]?.id || null)
      setError('')
    } catch (switchError) { setError(switchError?.message || 'Could not open the saved project.') }
  }

  const createNewProject = () => {
    const next = makeStarterProject()
    resetProjectHistory(next)
    engineRef.current?.pause()
    setIsPlaying(false)
    setCurrentTime(0)
    setProject(next)
    setSelectedLayerId(next.layers[0]?.id || null)
    setError('')
  }

  const renderApprovedShots = async () => {
    if (productionBusy || activeRenderRef.current) return
    const controller = new AbortController()
    activeRenderRef.current = controller
    setProductionBusy(true)
    setProductionError('')
    setProductionNote('')
    setProductionResults([])
    setProductionProgress('Preparing approved shots…')
    try {
      const args = buildProductionRenderArgs(project)
      if (musicPrompt.trim()) args.music_prompt = musicPrompt.trim().slice(0, 2000)
      const { videoRenderTool } = await import('../tools/videoRender')
      const result = await videoRenderTool.execute(args, { signal: controller.signal, onProgress: message => setProductionProgress(String(message || 'Rendering…')) })
      if (!result?.success) throw new Error(result?.error || 'The video renderer could not complete this shot plan.')
      const notes = [...(result.warnings || []), ...(result.partial && result.error ? [result.error] : []), ...(result.visual_quality_note ? [result.visual_quality_note] : [])]
      setProductionNote([...new Set(notes)].join(' '))
      const rows = result.long_form ? result.parts || [] : [result]
      const { getMedia } = await import('../db')
      const playable = []
      for (const [index, item] of rows.entries()) {
        let src = item.video_url
        if (!src && item.media_id) {
          const saved = await getMedia(item.media_id)
          if (saved?.blob) src = URL.createObjectURL(saved.blob)
        }
        if (src) playable.push({ title: `Rendered part ${index + 1}`, src })
      }
      if (!playable.length) throw new Error('The render completed, but no playable output was returned.')
      setProductionResults(playable)
      setProductionProgress(result.partial
        ? `Render stopped after saving ${playable.length} ${playable.length === 1 ? 'part' : 'parts'}; those outputs are available above.`
        : `Rendered ${playable.length} ${playable.length === 1 ? 'part' : 'parts'}.`)
    } catch (renderError) {
      if (controller.signal.aborted || renderError?.name === 'AbortError' || renderError?.message === 'Stopped') setProductionProgress('Render cancelled. Already completed parts remain saved locally.')
      else { setProductionError(renderError?.message || 'The approved shots could not be rendered.'); setProductionProgress('') }
    } finally {
      if (activeRenderRef.current === controller) activeRenderRef.current = null
      setProductionBusy(false)
    }
  }

  const exportProjectFile = () => {
    const payload = JSON.stringify(serializeProject(project), null, 2)
    if (payload.length > 10 * 1024 * 1024) { setError('Project export exceeds the 10 MB portable file limit. Remove or shorten embedded audio recordings first.'); return }
    const blob = new Blob([payload], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${project.name.trim().replace(/[^\w-]+/g, '_') || 'animation'}.yogatik-animation.json`
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const importProjectFile = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error('Project file exceeds the 10 MB import limit.')
      const next = deserializeProject(await file.text())
      if (!storageReady) throw new Error('Project storage is still loading. Wait a moment and import again.')
      resetProjectHistory(next)
      engineRef.current?.pause()
      setIsPlaying(false)
      setCurrentTime(0)
      setProject(next)
      setSelectedLayerId(next.layers[0]?.id || null)
      setError('')
    } catch (importError) {
      setError(importError?.message || 'Project file could not be imported.')
    }
  }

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
  const videoModelCaps = comfyReady?.text_video_models && typeof comfyReady.text_video_models === 'object' ? comfyReady.text_video_models : null
  const isModelFilename = (name) => typeof name === 'string' && !!name.trim() && !/^put[_ -]/i.test(name.trim())
  const videoDiffusionWeights = (videoModelCaps?.diffusionModels || []).filter(name => isModelFilename(name) && /wan|hunyuan/i.test(name))
  const svdWeights = (comfyReady?.svd_checkpoints || []).filter(isModelFilename)
  const imageCheckpoints = (comfyReady?.checkpoints || []).filter(isModelFilename)
  const videoModelNames = videoModelCaps
    ? [...(videoModelCaps.diffusionModels || []), ...(videoModelCaps.textEncoders1 || []), ...(videoModelCaps.textEncoders2 || [])].filter(isModelFilename)
    : []
  const comfyRuntime = comfyReady?.runtime
  const vramTotalGB = Number(comfyRuntime?.vramTotal) > 0 ? (Number(comfyRuntime.vramTotal) / 1024 ** 3).toFixed(1) : null
  const ramTotalGB = Number(comfyRuntime?.ramTotal) > 0 ? (Number(comfyRuntime.ramTotal) / 1024 ** 3).toFixed(1) : null
  const ramFreeGB = Number(comfyRuntime?.ramFree) > 0 ? (Number(comfyRuntime.ramFree) / 1024 ** 3).toFixed(1) : null

  const handleGenerateAudio = async () => {
    if (!audioText.trim() && !audioPrompt.trim()) {
      setError('Enter text for TTS or a prompt for music generation.')
      return
    }
    if (!comfyReady?.desktop && !comfyReady?.running) {
      setError('Audio generation requires the Yogatik desktop app with local TTS/music services.')
      return
    }
    setAudioBusy(true)
    setError('')
    try {
      const payload = {
        mode: audioMode,
        ...(audioMode === 'music' ? { prompt: audioPrompt, durationSeconds: project.duration } : { text: audioText }),
      }
      const result = await generateComfyAudio(payload)
      if (result.success) {
        setAudioResult(result)
        setError('')
      } else {
        setError(result.error || 'Audio generation failed.')
      }
    } catch (e) {
      setError(e?.message || 'Audio generation failed.')
    } finally {
      setAudioBusy(false)
    }
  }

  const handleGenerateAnimation = async () => {
    if (!comfyReady?.desktop || !comfyReady.running) {
      setError('Animation generation requires desktop ComfyUI running on this machine.')
      return
    }
    setAnimationBusy(true)
    setError('')
    try {
      const result = await generateComfyAnimation({
        videoPrompt: project.story.logline || project.story.styleGuide || 'A cinematic animation scene',
        videoMode: 'txt2vid',
        videoDuration: project.duration,
        videoFps: project.fps,
        videoWidth: project.width,
        videoHeight: project.height,
        audioMode: audioMode,
        audioText: audioMode === 'tts' ? audioText : '',
        audioPrompt: audioMode === 'music' ? audioPrompt : '',
        audioDurationSeconds: project.duration,
      })
      if (result.success) {
        setAnimationResult(result)
        setError('')
        if (result.animationPath) {
          addAudioTrack({
            id: `anim-${Date.now()}`,
            name: result.filename,
            src: result.animationPath,
            role: 'dialogue',
            startTime: 0,
            volume: 1,
          })
        }
      } else {
        setError(result.error || 'Animation generation failed.')
      }
    } catch (e) {
      setError(e?.message || 'Animation generation failed.')
    } finally {
      setAnimationBusy(false)
    }
  }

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
              {project.width} × {project.height} <span>·</span> {project.fps} fps <span>·</span> {project.duration}s <span>·</span> {saveState}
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
          <button className="animation-button animation-history-button" onClick={undoProject} disabled={!canUndo} title="Undo (Ctrl+Z)" aria-label="Undo last project edit"><Undo2 size={15} /><span>Undo</span></button>
          <button className="animation-button animation-history-button" onClick={redoProject} disabled={!canRedo} title="Redo (Ctrl+Shift+Z)" aria-label="Redo project edit"><Redo2 size={15} /><span>Redo</span></button>
          <span className="animation-studio__toolbar-divider" />
          <select className="animation-project-picker" value={project.id} onChange={event => switchProject(event.target.value)} aria-label="Open saved animation project">
            <option value={project.id}>{project.name || 'Untitled Animation'}</option>
            {projectLibrary.filter(item => item.id !== project.id).map(item => <option key={item.id} value={item.id}>{item.name || 'Untitled Animation'}</option>)}
          </select>
          <button className="animation-button" onClick={createNewProject} title="Start a separate animation project"><FilePlus2 size={15} /><span>New</span></button>
          <button className="animation-button" onClick={exportProjectFile} title="Export an editable Yogatik project file">
            <FileDown size={15} /><span>Project</span>
          </button>
          <button className="animation-button" onClick={() => importRef.current?.click()} title="Import an editable Yogatik project file">
            <FileUp size={15} /><span>Import</span>
          </button>
          <input ref={importRef} type="file" accept=".json,.yogatik-animation.json,application/json" onChange={importProjectFile} hidden aria-label="Import animation project file" />
          <span className="animation-studio__toolbar-divider" />
          <label className="animation-audio-label" style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: '12px', opacity: 0.85 }}>
            Audio:{' '}
            <select
              value={audioMode}
              onChange={(event) => setAudioMode(event.target.value)}
              className="animation-select"
              style={{ minWidth: '120px', padding: '4px 8px', fontSize: '12px' }}
            >
              <option value="tts">Text-to-Speech</option>
              <option value="music">Music</option>
            </select>
          </label>
          <div className="animation-audio-input" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            {audioMode === 'tts' ? (
              <input
                type="text"
                value={audioText}
                onChange={(event) => setAudioText(event.target.value)}
                placeholder="Narration / dialogue text…"
                className="animation-input"
                style={{ padding: '4px 8px', fontSize: '12px' }}
                disabled={audioBusy || animationBusy}
              />
            ) : (
              <input
                type="text"
                value={audioPrompt}
                onChange={(event) => setAudioPrompt(event.target.value)}
                placeholder="Music style / mood prompt…"
                className="animation-input"
                style={{ padding: '4px 8px', fontSize: '12px' }}
                disabled={audioBusy || animationBusy}
              />
            )}
            <button
              className={`animation-button ${audioBusy ? 'animation-button--busy' : ''}`}
              onClick={handleGenerateAudio}
              disabled={audioBusy || animationBusy}
              style={{ minWidth: '140px' }}
            >
              {audioBusy ? 'Generating audio…' : 'Generate Audio'}
            </button>
          </div>
          <button
            className={`animation-button animation-button--generate animation-button--export ${animationBusy ? 'animation-button--busy' : ''}`}
            onClick={handleGenerateAnimation}
            disabled={!comfyReady?.desktop || !comfyReady.running || animationBusy || audioBusy}
            style={{ minWidth: '170px' }}
          >
            {animationBusy ? 'Rendering Animation…' : 'Generate Video + Audio'}
          </button>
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
              <div><span className="animation-studio__eyebrow">{animaticIndex >= 0 ? `ANIMATIC · ${animaticIndex + 1}/${animaticShots.length}` : 'PREVIEW'}</span><span className="animation-studio__live-dot" /></div>
              {animaticIndex >= 0 && <button className="animation-shot__status" onClick={() => setAnimaticIndex(-1)}>Stop animatic</button>}
              <span className="animation-studio__timecode">{formatTime(currentTime)} <span>/</span> {formatTime(project.duration)}</span>
            </div>
            <div className="animation-studio__stage-wrap">
              <div className="animation-studio__stage" style={{ aspectRatio: `${project.width} / ${project.height}` }}>
                <canvas ref={canvasRef} width={project.width} height={project.height} aria-label="Animation canvas preview" />
                {animaticIndex >= 0 && animaticShots[animaticIndex] && <div className="animation-animatic-card" key={animaticShots[animaticIndex].id}>
                  {animaticShots[animaticIndex].referenceImage && <img src={animaticShots[animaticIndex].referenceImage} alt="Storyboard reference" />}
                  <div><small>SHOT {String(animaticIndex + 1).padStart(2, '0')} · {Number(animaticShots[animaticIndex].duration) || 4}s</small><h2>{animaticShots[animaticIndex].title || 'Untitled shot'}</h2><p>{animaticShots[animaticIndex].description || animaticShots[animaticIndex].action || 'Add a story beat or action note to this shot.'}</p>{animaticShots[animaticIndex].camera && <span>CAMERA · {animaticShots[animaticIndex].camera}</span>}</div>
                </div>}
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
          <section className="animation-panel animation-studio__story-panel">
            <div className="animation-panel__heading">
              <div><Clapperboard size={15} /><span>Story &amp; shot plan</span><span className="animation-count">{project.story.shots.length}</span></div>
              <button className="animation-icon-button" onClick={addShot} title="Add shot at the current playhead" aria-label="Add shot"><Plus size={17} /></button>
            </div>
            <div className="animation-story">
              <button className="animation-button animation-button--export animation-render-button" onClick={() => setAnimaticIndex(animaticShots.length ? 0 : -1)} disabled={!animaticShots.length || animaticIndex >= 0}>{animaticIndex >= 0 ? 'Animatic playing…' : 'Preview storyboard animatic'}</button>
              <p className="animation-production-status">Plays each shot card for its planned duration. This is a pacing review, not generated footage.</p>
              <section className={`animation-comfy-status${comfyReady?.running ? ' is-ready' : ''}`} aria-live="polite">
                <div className="animation-comfy-status__top"><strong>ComfyUI render engine</strong><button className="animation-shot__status" onClick={refreshComfyReadiness} disabled={comfyChecking}>{comfyChecking ? 'Checking…' : 'Refresh'}</button></div>
                {comfyReady?.desktop
                  ? <p>{comfyReady.running ? 'Connected and running on this desktop.' : comfyReady.installed ? 'Installed, but not currently running.' : 'Desktop ComfyUI is not installed or reachable.'}</p>
                  : <p>Video generation runs through the desktop ComfyUI bridge. This browser can edit, save, and preview projects.</p>}
                {comfyReady?.desktop && !comfyReady.running && <button type="button" className="animation-comfy-status__connect" onClick={connectOrStartComfy} disabled={comfyActionBusy || comfyChecking}>{comfyActionBusy ? 'Connecting…' : comfyReady.installed ? 'Start ComfyUI' : 'Choose ComfyUI folder'}</button>}
                {videoModelNames.length > 0 && <p>Installed video components: {videoModelNames.slice(0, 5).join(', ')}{videoModelNames.length > 5 ? ` +${videoModelNames.length - 5} more` : ''}</p>}
                {comfyReady?.desktop && comfyReady.running && <p>Image checkpoints: {imageCheckpoints.length ? imageCheckpoints.join(', ') : 'none detected'}.</p>}
                {comfyReady?.desktop && comfyReady.running && <p>Temporal video weights: {[...videoDiffusionWeights, ...svdWeights].length ? [...videoDiffusionWeights, ...svdWeights].join(', ') : 'none installed'}.</p>}
                {comfyRuntime?.gpu && <p>Hardware: {comfyRuntime.gpu}{vramTotalGB ? ` · ${vramTotalGB} GB VRAM` : ''}{ramTotalGB ? ` · ${ramFreeGB || 'unknown'} / ${ramTotalGB} GB system RAM free/total` : ''}.</p>}
                {comfyReady?.desktop && comfyReady.running && !videoDiffusionWeights.length && !svdWeights.length && <p className="animation-comfy-status__warning">ComfyUI’s video workflow nodes are available, but no temporal video model weights are installed. The installed image checkpoint only supports still-image plates and illustrated motion. The low-VRAM profile can reduce the working set after compatible video weights are installed.</p>}
                {comfyReady?.desktop && comfyReady.running && vramTotalGB && Number(vramTotalGB) < 8 && <p className="animation-comfy-status__warning">This GPU is below Wan 2.1 1.3B’s published 8.19 GB VRAM requirement. CPU text-encoder offload and smaller clips can help, but will be slower and do not guarantee a successful render.</p>}
                {videoModelCaps && <p>Workflow support: {[
                  videoModelCaps.hasHunyuanLatent && 'Hunyuan',
                  videoModelCaps.hasHunyuan15Latent && 'Hunyuan 1.5',
                  videoModelCaps.hasVideoSave && 'video output',
                  videoModelCaps.hasClipVisionEncode && 'reference-image conditioning',
                ].filter(Boolean).join(' · ') || 'No recognized text-to-video workflow nodes detected.'}</p>}
                {comfyReady?.runtime_error && <p className="animation-comfy-status__warning">{comfyReady.runtime_error}</p>}
                {comfyReady?.capabilities_error && <p className="animation-comfy-status__warning">Model check: {comfyReady.capabilities_error}</p>}
              </section>
              <label className="animation-field"><span>Logline</span><textarea value={project.story.logline} onChange={event => updateStory('logline', event.target.value)} placeholder="Who wants what, and what stands in their way?" maxLength={2000} rows={2} /></label>
              <label className="animation-field"><span>Visual direction</span><textarea value={project.story.styleGuide} onChange={event => updateStory('styleGuide', event.target.value)} placeholder="Palette, lighting, materials, camera language…" maxLength={4000} rows={2} /></label>
              <div className="animation-subheading"><span>Character design bible</span><button className="animation-shot__status" onClick={addCharacter}>Add character</button></div>
              <div className="animation-shot-list">
                {project.story.characters.map((character, index) => (
                  <article className="animation-shot" key={character.id}>
                    <div className="animation-shot__topline"><span className="animation-count">C{index + 1}</span><input aria-label={`Character ${index + 1} name`} value={character.name || ''} onChange={event => updateCharacter(character.id, 'name', event.target.value)} /><button className="animation-shot__remove" onClick={() => removeCharacter(character.id)} aria-label={`Remove character ${index + 1}`}>Remove</button></div>
                    <label className="animation-field"><span>Locked design</span><textarea value={character.designLock || ''} onChange={event => updateCharacter(character.id, 'designLock', event.target.value)} placeholder="Silhouette, face, proportions, defining details" rows={2} /></label>
                    <label className="animation-field"><span>Palette and costume</span><input value={character.palette || ''} onChange={event => updateCharacter(character.id, 'palette', event.target.value)} placeholder="Palette; garment shapes and materials" /></label>
                    <label className="animation-field"><span>Reference image URL or embedded image</span><input type="url" value={(character.referenceImageUrl || '').startsWith('data:') ? '' : character.referenceImageUrl || ''} onChange={event => updateCharacter(character.id, 'referenceImageUrl', event.target.value)} placeholder="https://…" /></label>
                    <label className="animation-field"><span>Import reference image (JPEG, PNG, WebP · max 1.5 MB)</span><input type="file" accept="image/jpeg,image/png,image/webp" onChange={event => importReferenceImage(event, dataUrl => updateCharacter(character.id, 'referenceImageUrl', dataUrl))} /></label>
                    {character.referenceImageUrl && <button className="animation-reference-clear" onClick={() => updateCharacter(character.id, 'referenceImageUrl', '')}>Clear character reference</button>}
                    {character.referenceImageUrl?.startsWith('data:image/') && <img className="animation-reference-thumb" src={character.referenceImageUrl} alt={`${character.name || 'Character'} reference`} />}
                    <label className="animation-field"><span>Reference source / rights note</span><input value={character.referenceSource || ''} onChange={event => updateCharacter(character.id, 'referenceSource', event.target.value)} placeholder="Creator, source link, license or permission" /></label>
                  </article>
                ))}
                {!project.story.characters.length && <p className="animation-empty">Lock the cast’s visual traits and record reference sources before generating shots.</p>}
              </div>
              <div className="animation-shot-list">
                {project.story.shots.map((shot, index) => (
                  <article className="animation-shot" key={shot.id}>
                    <div className="animation-shot__topline">
                      <span className="animation-count">{String(index + 1).padStart(2, '0')}</span>
                      <input aria-label={`Shot ${index + 1} title`} value={shot.title || ''} onChange={event => updateShot(shot.id, 'title', event.target.value)} />
                      <button className={`animation-shot__status is-${shot.status || 'draft'}`} onClick={() => updateShot(shot.id, 'status', shot.status === 'approved' ? 'draft' : 'approved')} title="Toggle shot approval">{shot.status === 'approved' ? 'Approved' : 'Draft'}</button>
                    </div>
                    <textarea aria-label={`Shot ${index + 1} description`} value={shot.description || ''} onChange={event => updateShot(shot.id, 'description', event.target.value)} placeholder="Beat, performance, and continuity notes" rows={2} />
                    <label className="animation-field"><span>Storyboard reference image URL or embedded image</span><input type="url" value={(shot.referenceImage || '').startsWith('data:') ? '' : shot.referenceImage || ''} onChange={event => updateShot(shot.id, 'referenceImage', event.target.value)} placeholder="Optional HTTPS image URL" /></label>
                    <label className="animation-field"><span>Import storyboard frame (JPEG, PNG, WebP · max 1.5 MB)</span><input type="file" accept="image/jpeg,image/png,image/webp" onChange={event => importReferenceImage(event, dataUrl => updateShot(shot.id, 'referenceImage', dataUrl))} /></label>
                    {shot.referenceImage && <button className="animation-reference-clear" onClick={() => updateShot(shot.id, 'referenceImage', '')}>Clear storyboard reference</button>}
                    <div className="animation-shot__controls">
                      <label title="Shots render in ascending order-key order, back to back.">Order key <input aria-label={`Shot ${index + 1} order key`} type="number" min="0" max="9999" step="0.25" value={shot.startTime ?? 0} onChange={event => updateShot(shot.id, 'startTime', Math.max(0, Number(event.target.value) || 0))} /></label>
                      <label>Length <input type="number" min="0.25" max="120" step="0.25" value={shot.duration ?? 4} onChange={event => updateShot(shot.id, 'duration', Math.max(0.25, Number(event.target.value) || 0.25))} /></label>
                      <button className="animation-shot__remove" onClick={() => removeShot(shot.id)} aria-label={`Remove shot ${index + 1}`}>Remove</button>
                    </div>
                    {project.story.characters.length > 0 && <div className="animation-shot__cast" aria-label="Characters in shot">
                      {project.story.characters.map(character => <label key={character.id}><input type="checkbox" checked={(shot.characterIds || []).includes(character.id)} onChange={() => toggleShotCharacter(shot.id, character.id)} />{character.name || 'Character'}</label>)}
                    </div>}
                    <label className="animation-field"><span>Camera / action</span><input value={shot.camera || ''} onChange={event => updateShot(shot.id, 'camera', event.target.value)} placeholder="Wide dolly in; hero turns toward the light" /></label>
                    <label className="animation-field"><span>Character action</span><input value={shot.action || ''} onChange={event => updateShot(shot.id, 'action', event.target.value)} placeholder="Hesitates, then steps into the garden" /></label>
                    <label className="animation-field"><span>Continuity handoff</span><input value={shot.continuityNotes || ''} onChange={event => updateShot(shot.id, 'continuityNotes', event.target.value)} placeholder="Same costume; enter from screen left" /></label>
                    <label className="animation-field"><span>Narration</span><textarea value={shot.narration || ''} onChange={event => updateShot(shot.id, 'narration', event.target.value)} placeholder="Optional voice-over for this shot" rows={2} /></label>
                    <div className="animation-subheading"><span>Character dialogue</span><button className="animation-shot__status" onClick={() => addDialogueLine(shot.id)}>Add line</button></div>
                    {(shot.dialogue || []).map((line, lineIndex) => <div className="animation-dialogue-line" key={`${shot.id}-dialogue-${lineIndex}`}>
                      <select aria-label={`Dialogue speaker ${lineIndex + 1}`} value={line.characterId || ''} onChange={event => updateDialogueLine(shot.id, lineIndex, { characterId: event.target.value })}>
                        {project.story.characters.map(character => <option key={character.id} value={character.id}>{character.name || 'Character'}</option>)}
                      </select>
                      <textarea aria-label={`Dialogue text ${lineIndex + 1}`} value={line.text || ''} onChange={event => updateDialogueLine(shot.id, lineIndex, { text: event.target.value })} placeholder="Spoken line…" rows={2} />
                      <button className="animation-shot__remove" onClick={() => removeDialogueLine(shot.id, lineIndex)} aria-label={`Remove dialogue line ${lineIndex + 1}`}>×</button>
                    </div>)}
                    <div className="animation-shot-takes">
                      <div className="animation-subheading"><span>Rendered takes · {(shot.takes || []).length}</span><button className="animation-shot__status" onClick={() => shotBusyId === shot.id ? cancelAnimationRender() : renderShotTake(shot.id)} disabled={shot.status !== 'approved' || !!activeRenderRef.current && shotBusyId !== shot.id || productionBusy}>{shotBusyId === shot.id ? 'Cancel render' : 'Render take'}</button></div>
                      {shot.status !== 'approved' && <small>Approve this shot to render a take.</small>}
                      {(shot.takes || []).map((take, takeIndex) => <div className="animation-shot-take" key={take.id || `${shot.id}-${takeIndex}`}>
                        <div><strong>Take {takeIndex + 1}</strong><small>{new Date(take.createdAt || Date.now()).toLocaleString()} · {take.provider || 'renderer'}{take.model ? ` · ${take.model}` : ''}{take.seed !== null && take.seed !== undefined ? ` · seed ${take.seed}` : ''}</small></div>
                        {takePreviews[take.id] ? <a className="animation-take-download" href={takePreviews[take.id]} download={`${(shot.title || 'shot').replace(/[^\w-]+/g, '_')}-take-${takeIndex + 1}.mp4`}>Download</a> : <button className="animation-take-download" onClick={() => previewTake(take)}>Load preview</button>}
                        {takePreviews[take.id] && <video controls preload="metadata" src={takePreviews[take.id]} />}
                        {take.warning && <small className="animation-comfy-status__warning">{take.warning}</small>}
                      </div>)}
                    </div>
                  </article>
                ))}
                {project.story.shots.length === 0 && <div className="animation-empty-state"><strong>Start with a shot</strong><p>Break the idea into short, editable scenes. Add a beat, camera move, and duration, then preview the sequence before rendering.</p><button type="button" className="animation-button animation-button--play" onClick={addShot}><Plus size={14} /> Add your first shot</button></div>}
              </div>
              <button className="animation-button animation-button--export animation-render-button" onClick={productionBusy ? cancelAnimationRender : renderApprovedShots} disabled={!productionBusy && (!!shotBusyId || !project.story.shots.some(shot => shot.status === 'approved'))}>
                <Clapperboard size={14} />{productionBusy ? 'Cancel render' : 'Render approved shots'}
              </button>
              {productionProgress && <p className="animation-production-status" role="status">{productionProgress}</p>}
              {productionNote && <p className="animation-production-note">{productionNote}</p>}
              {productionError && <p className="animation-studio__error" role="alert">{productionError}</p>}
              {productionResults.map(result => <div className="animation-production-result" key={result.src}><span>{result.title}</span><video controls preload="metadata" src={result.src} /></div>)}
            </div>
          </section>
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

          <AudioRecorder onAudioRecorded={addAudioTrack} onClear={() => removeAudioTrack(project.audioTracks.at(-1)?.id)} track={project.audioTracks.at(-1)} />
          {project.audioTracks.map((track, index) => (
            <section className="animation-track-editor" key={track.id} aria-label={`Audio track ${index + 1}`}>
              <div className="animation-track-editor__top"><input aria-label={`Audio track ${index + 1} name`} value={track.name || ''} onChange={event => updateAudioTrack(track.id, { name: event.target.value })} /><button className="animation-shot__remove" onClick={() => removeAudioTrack(track.id)}>Remove</button></div>
              {track.src && <audio controls preload="metadata" src={track.src} aria-label={`Preview ${track.name || `audio track ${index + 1}`}`} />}
              <label>Role <select value={track.role || 'music'} onChange={event => updateAudioTrack(track.id, { role: event.target.value })}><option value="music">Music (duck under dialogue)</option><option value="dialogue">Dialogue</option><option value="effects">Effects</option><option value="ambience">Ambience</option></select></label>
              <label>Start <input type="number" min="0" max={project.duration} step="0.25" value={track.startTime || 0} onChange={event => updateAudioTrack(track.id, { startTime: Math.max(0, Number(event.target.value) || 0) })} /></label>
              <label>Gain <b>{Math.round((track.volume ?? 1) * 100)}%</b><input type="range" min="0" max="2" step="0.05" value={track.volume ?? 1} onChange={event => updateAudioTrack(track.id, { volume: Number(event.target.value) })} /></label>
            </section>
          ))}
          <label className="animation-track-editor animation-music-prompt"><span>Generated soundtrack direction</span><textarea value={musicPrompt} onChange={event => setMusicPrompt(event.target.value)} placeholder="Optional local MusicGen prompt: orchestral wonder, warm strings, gentle percussion…" rows={3} maxLength={2000} /><small>Used by the desktop renderer when its local music service is configured.</small></label>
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
