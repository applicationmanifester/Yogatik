import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  Circle,
  Clapperboard,
  Copy,
  Cpu,
  Diamond,
  Download,
  Eye,
  EyeOff,
  FileDown,
  FilePlus2,
  FileUp,
  Film,
  ImagePlus,
  Keyboard,
  Layers3,
  Lock,
  Maximize,
  Minimize,
  Music,
  Pause,
  Play,
  Plus,
  Redo2,
  RefreshCw,
  Repeat,
  Shapes,
  SkipBack,
  SkipForward,
  Sparkles,
  Square,
  Trash2,
  Type,
  Undo2,
  Unlock,
  Users,
  Volume2,
  X,
} from 'lucide-react'
import {
  createProject,
  createLayer,
  createAudioTrack,
  AnimationEngine,
  sampleKeyframes,
  serializeProject,
  deserializeProject,
} from './AnimationEngine'
import { buildProductionRenderArgs } from './productionBrief'
import { listAnimationProjects, loadAnimationProject, loadLastAnimationProject, saveAnimationProject } from './projectStorage'
import { STUDIO_MODELS, getStoredStudioApiKey } from '../mediaStudioCatalog'
import Timeline from './Timeline'
import AudioRecorder from './AudioRecorder'
import './animation-studio.css'

function makeStarterProject() {
  const project = createProject()
  const layer = createLayer({ name: 'Shape 1', type: 'shape', color: '#ff6b35', duration: project.duration })
  layer.keyframes = [
    { time: 0, value: { x: project.width / 2, y: project.height / 2, scale: 1, rotation: 0 }, easing: 'easeInOut' },
    { time: 2, value: { x: project.width / 2 + 200, y: project.height / 2, scale: 1.5, rotation: 45 }, easing: 'easeInOut' },
    { time: 5, value: { x: project.width / 2 - 100, y: project.height / 2 + 100, scale: 1, rotation: -30 }, easing: 'easeInOut' },
  ]
  return { ...project, layers: [layer] }
}

const LAYER_PALETTE = ['#ff6b35', '#6366f1', '#10b981', '#f59e0b', '#ec4899', '#06b6d4']
const CANVAS_PRESETS = [
  { width: 1280, height: 720, label: '1280 × 720 · HD' },
  { width: 1920, height: 1080, label: '1920 × 1080 · Full HD' },
  { width: 1080, height: 1920, label: '1080 × 1920 · Vertical' },
  { width: 1080, height: 1080, label: '1080 × 1080 · Square' },
]

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error('Could not read generated audio.'))
    reader.readAsDataURL(blob)
  })
}

function getImageDimensions(src) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight })
    image.onerror = () => reject(new Error('That image could not be decoded. Choose a valid JPEG, PNG, or WebP file.'))
    image.src = src
  })
}

let toastId = 0
function showToast(setToasts, kind = 'info', title, detail, durationMs = 4000) {
  const id = ++toastId
  const toast = { id, kind, title, detail: detail || '' }
  setToasts(prev => [...prev, toast])
  const timer = window.setTimeout(() => {
    setToasts(prev => prev.filter(t => t.id !== id))
  }, durationMs)
  return () => {
    window.clearTimeout(timer)
    setToasts(prev => prev.filter(t => t.id !== id))
  }
}

const TOAST_ICONS = {
  success: <CheckCircle2 size={16} strokeWidth={2.5} />,
  error: <AlertCircle size={16} strokeWidth={2.5} />,
  info: <Cpu size={16} strokeWidth={2.5} />,
  warning: <AlertCircle size={16} strokeWidth={2.5} />,
}

function Toast({ toast, onDismiss }) {
  const Icon = TOAST_ICONS[toast.kind] || TOAST_ICONS.info
  const kindMap = { success: 'is-success', error: 'is-error', info: 'is-info', warning: 'is-warning' }
  return (
    <div className={`animation-toast ${kindMap[toast.kind] || 'is-info'}`} role="alert" aria-live="polite">
      <div className="animation-toast__icon">{Icon}</div>
      <div className="animation-toast__body">
        {toast.title && <div className="animation-toast__title">{toast.title}</div>}
        {toast.detail && <div className="animation-toast__detail">{toast.detail}</div>}
      </div>
      <button type="button" className="animation-toast__dismiss" onClick={onDismiss} aria-label="Dismiss notification">
        <X size={13} strokeWidth={2} />
      </button>
    </div>
  )
}

export default function AnimationStudio({ onClose, onExportComplete }) {
  const [initialProject] = useState(() => makeStarterProject())
  const [project, setProject] = useState(initialProject)
  const [, setHistoryRevision] = useState(0)
  const [projectLibrary, setProjectLibrary] = useState([])
  const [storageReady, setStorageReady] = useState(false)
  const [inspectorTab, setInspectorTab] = useState('story') // 'story' | 'scene' | 'audio' | 'render'
  const [isPlaying, setIsPlaying] = useState(false)
  const [loopPlayback, setLoopPlayback] = useState(true)
  const [currentTime, setCurrentTime] = useState(0)
  const [isExporting, setIsExporting] = useState(false)
  const [exportProgress, setExportProgress] = useState(0)
  const exportControllerRef = useRef(null)
  const [error, setError] = useState('')
  const [saveState, setSaveState] = useState('Saved locally')
  const [toasts, setToasts] = useState([])
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [isInspectorOpen, setIsInspectorOpen] = useState(true)
  const [showShortcuts, setShowShortcuts] = useState(false)
  const [draggedLayerId, setDraggedLayerId] = useState(null)
  const [dragOverIndex, setDragOverIndex] = useState(null)
  const [editingLayerId, setEditingLayerId] = useState(null)
  const [editingLayerName, setEditingLayerName] = useState('')
  const [selectedLayerIds, setSelectedLayerIds] = useState(initialProject.layers[0]?.id ? [initialProject.layers[0].id] : [])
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
  const [motionProvider, setMotionProvider] = useState('auto')
  const [cloudMotionModel, setCloudMotionModel] = useState('kling-3-pro')
  const [localMotionModel, setLocalMotionModel] = useState('')
  const [dialogueAudioBusy, setDialogueAudioBusy] = useState('')
  const [animationBusy, setAnimationBusy] = useState(false)
  const [animationResult, setAnimationResult] = useState(null)
  const [comfyReady, setComfyReady] = useState(null)
  const [comfyChecking, setComfyChecking] = useState(false)
  const [comfyActionBusy, setComfyActionBusy] = useState(false)
  const builtinDiffusion = comfyReady?.builtin_diffusion || null
  const comfyuiStatus = comfyReady?.comfyui || null
  const selectedMotionProvider = localMotionModel.match(/^(builtin|comfy)::/i)?.[1]?.toLowerCase() || motionProvider
  const [shotBusyId, setShotBusyId] = useState(null)
  const [takePreviews, setTakePreviews] = useState({})
  const takePreviewUrlsRef = useRef(new Set())
  const activeRenderRef = useRef(null)
  const [animaticIndex, setAnimaticIndex] = useState(-1)
  const animaticShots = useMemo(
    () => [...project.story.shots].sort((a, b) => Number(a.startTime || 0) - Number(b.startTime || 0)),
    [project.story.shots],
  )
  const canvasRef = useRef(null)
  const audioImportRef = useRef(null)
  const imageLayerImportRef = useRef(null)
  const imageLayerReplaceIdRef = useRef(null)
  const audioElementsRef = useRef(new Map())
  const audioStartTimersRef = useRef(new Set())
  const engineRef = useRef(null)
  const importRef = useRef(null)
  const historyPastRef = useRef([])
  const historyFutureRef = useRef([])
  const historyLastProjectRef = useRef(null)
  const historySeededRef = useRef(false)
  const historySkipNextRef = useRef(false)
  const historyEditAtRef = useRef(0)

  const requestImageLayerImport = (replaceLayerId = null) => {
    imageLayerReplaceIdRef.current = replaceLayerId
    imageLayerImportRef.current?.click()
  }

  const stopAudioTracks = useCallback(() => {
    for (const timer of audioStartTimersRef.current) window.clearTimeout(timer)
    audioStartTimersRef.current.clear()
    for (const audio of audioElementsRef.current.values()) {
      audio.pause()
      audio.currentTime = 0
    }
  }, [])

  const startAudioTracks = useCallback((atTime = 0) => {
    for (const timer of audioStartTimersRef.current) window.clearTimeout(timer)
    audioStartTimersRef.current.clear()
    for (const track of project.audioTracks) {
      const audio = audioElementsRef.current.get(track.id)
      if (!audio) continue
      audio.pause()
      audio.loop = !!track.loop
      audio.volume = Math.max(0, Math.min(1, Number(track.volume ?? 1)))
      const offset = atTime - Math.max(0, Number(track.startTime) || 0)
      const begin = () => {
        if (!engineRef.current?.isPlaying) return
        try { audio.currentTime = Math.max(0, offset) } catch { /* metadata may still be loading */ }
        audio.play().catch(() => {})
      }
      if (offset >= 0) begin()
      else {
        const timer = window.setTimeout(
          () => { audioStartTimersRef.current.delete(timer); begin() },
          Math.min(2_147_000_000, -offset * 1000),
        )
        audioStartTimersRef.current.add(timer)
      }
    }
  }, [project.audioTracks])

  const playProject = useCallback(() => {
    engineRef.current?.play()
    setIsPlaying(true)
    startAudioTracks(engineRef.current?.currentTime || 0)
  }, [startAudioTracks])

  const pauseProject = useCallback(() => {
    engineRef.current?.pause()
    setIsPlaying(false)
    stopAudioTracks()
  }, [stopAudioTracks])

  const stopProject = useCallback(() => {
    engineRef.current?.stop()
    stopAudioTracks()
    setCurrentTime(0)
    setIsPlaying(false)
  }, [stopAudioTracks])

  const seekProject = useCallback((time) => {
    engineRef.current?.seek(time)
    setCurrentTime(time)
    if (engineRef.current?.isPlaying) startAudioTracks(time)
  }, [startAudioTracks])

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
    showToast(setToasts, 'info', 'Undo', 'Previous project edit restored', 2500)
  }, [project])

  const redoProject = useCallback(() => {
    const snapshot = historyFutureRef.current.pop()
    if (!snapshot) return
    historyPastRef.current.push(JSON.stringify(project))
    historySkipNextRef.current = true
    setProject(JSON.parse(snapshot))
    setHistoryRevision(value => value + 1)
    showToast(setToasts, 'info', 'Redo', 'Edit reapplied', 2500)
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
    engine.loop = loopPlayback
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
    if (engineRef.current) engineRef.current.loop = loopPlayback
  }, [loopPlayback])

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
      if (!comfyReady?.comfyui_installed) {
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
      return true
    } catch (comfyError) {
      setError(comfyError?.message || 'Could not connect to ComfyUI.')
      return false
    } finally {
      setComfyActionBusy(false)
    }
  }, [comfyReady?.comfyui_installed, refreshComfyReadiness])

  const startBuiltinDiffusion = useCallback(async () => {
    setComfyActionBusy(true)
    setError('')
    try {
      const { startLocalDiffusion } = await import('../localDiffusion')
      const started = await startLocalDiffusion()
      if (!started?.ok) throw new Error(started?.error || 'Yogatik Local Diffusion could not start.')
      await refreshComfyReadiness()
      return true
    } catch (diffusionError) {
      setError(diffusionError?.message || 'Could not start Yogatik Local Diffusion.')
      return false
    } finally {
      setComfyActionBusy(false)
    }
  }, [refreshComfyReadiness])

  const ensureMotionEngineReady = useCallback(async () => {
    if (selectedMotionProvider === 'builtin') {
      if (builtinDiffusion?.running) return true
      if (builtinDiffusion?.runtimeReady) return startBuiltinDiffusion()
      setError('Yogatik Local Diffusion is not installed. Open Settings → Providers & Keys to install its runtime and a video model.')
      return false
    }
    if (selectedMotionProvider === 'comfy') {
      if (comfyuiStatus?.running) return true
      if (comfyuiStatus?.installed) return connectOrStartComfy()
      setError('ComfyUI is not connected. Start or configure it from the Render tab first.')
      return false
    }
    if (selectedMotionProvider === 'slki') {
      if (comfyuiStatus?.running) return true
      if (comfyuiStatus?.installed) return connectOrStartComfy()
      setError('SLKI requires ComfyUI to be running. Start ComfyUI from the Render tab first.')
      return false
    }

    if (builtinDiffusion?.running) return true
    if (builtinDiffusion?.runtimeReady) {
      if (await startBuiltinDiffusion()) return true
      if (comfyuiStatus?.running) { setError(''); return true }
    }
    if (comfyuiStatus?.running) return true
    if (comfyuiStatus?.installed) return connectOrStartComfy()
    setError('No local video engine is ready. Install Yogatik Local Diffusion or configure ComfyUI in the Render tab.')
    return false
  }, [selectedMotionProvider, builtinDiffusion?.running, builtinDiffusion?.runtimeReady, comfyuiStatus?.running, comfyuiStatus?.installed, startBuiltinDiffusion, connectOrStartComfy])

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
          setSelectedLayerIds(saved.layers[0]?.id ? [saved.layers[0].id] : [])
        }
      })
      .finally(() => { if (active) setStorageReady(true) })
    return () => { active = false }
  }, [resetProjectHistory])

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
        showToast(setToasts, 'error', 'Save failed', 'Project could not be saved to local storage.', 4000)
      }
    }, 500)
    return () => window.clearTimeout(timer)
  }, [project, storageReady])

  useEffect(() => {
    if (!isPlaying) return undefined
    const timer = window.setInterval(() => {
      const engine = engineRef.current
      if (engine) {
        setCurrentTime(engine.currentTime)
        if (!engine.isPlaying) { setIsPlaying(false); stopAudioTracks() }
      }
    }, 80)
    return () => window.clearInterval(timer)
  }, [isPlaying, stopAudioTracks])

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
    exportControllerRef.current?.abort()
    stopAudioTracks()
  }, [stopAudioTracks])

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
        if (isPlaying) pauseProject()
        else playProject()
      }
      if (!isEditing && event.key === 'ArrowLeft') {
        event.preventDefault()
        seekProject(Math.max(0, currentTime - 1 / project.fps))
      }
      if (!isEditing && event.key === 'ArrowRight') {
        event.preventDefault()
        seekProject(Math.min(project.duration, currentTime + 1 / project.fps))
      }
      if (!isEditing && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        setIsFullscreen(!isFullscreen)
      }
      if (!isEditing && (event.key === '?' || event.key === 'Slash')) {
        event.preventDefault()
        setShowShortcuts(!showShortcuts)
      }
      if (!isEditing && event.key.toLowerCase() === 's' && !(event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        stopProject()
      }
      if (!isEditing && event.key.toLowerCase() === 'l') {
        event.preventDefault()
        setLoopPlayback(v => !v)
      }
      if (!isEditing && event.key === 'Home') {
        event.preventDefault()
        seekProject(0)
      }
      if (!isEditing && event.key.toLowerCase() === 'k' && selectedLayerIds.length > 0) {
        event.preventDefault()
        upsertKeyframeAtTime(selectedLayerIds[0])
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'd' && selectedLayerIds.length > 0) {
        event.preventDefault()
        duplicateLayer(selectedLayerIds[0])
      }
      if (!isEditing && event.key === 'Delete' && selectedLayerIds.length > 0) {
        event.preventDefault()
        removeLayer(selectedLayerIds[0])
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose, isPlaying, undoProject, redoProject, pauseProject, playProject])

  const addLayer = useCallback((type = 'shape', options = {}) => {
    const color = LAYER_PALETTE[project.layers.length % LAYER_PALETTE.length]
    const fallbackName = type === 'text'
      ? `Title ${project.layers.length + 1}`
      : type === 'image'
        ? `Image ${project.layers.length + 1}`
        : `Shape ${project.layers.length + 1}`
    const layer = createLayer({
      name: options.name || fallbackName,
      type,
      duration: project.duration,
    })
    layer.color = color
    const initialTransform = { x: project.width / 2, y: project.height / 2, scale: 1, rotation: 0 }
    if (type === 'image') {
      layer.imageSrc = options.imageSrc || ''
      initialTransform.size = options.size || Math.round(Math.min(project.width, project.height) * 0.84)
    }
    if (type === 'text') layer.textContent = 'Yogatik Studio'
    layer.keyframes = [{ time: 0, value: initialTransform, easing: 'easeInOut' }]
    setProject((previous) => ({
      ...previous,
      layers: [...previous.layers, { ...layer, zIndex: previous.layers.length }],
      updatedAt: Date.now(),
    }))
    setSelectedLayerIds([layer.id])
    setInspectorTab('scene')
    showToast(setToasts, 'success', 'Layer added', `${layer.name} created`, 3000)
  }, [project.layers.length, project.width, project.height, project.duration])

  const removeLayer = useCallback((id) => {
    setProject((previous) => {
      const removed = previous.layers.find(l => l.id === id)
      const remaining = previous.layers.filter((layer) => layer.id !== id)
      setSelectedLayerIds(prev => {
        const next = prev.filter(lid => lid !== id)
        if (next.length === 0 && prev.length > 0) {
          return remaining.length > 0 ? [remaining[0].id] : []
        }
        return next
      })
      if (removed) showToast(setToasts, 'info', 'Layer removed', removed.name, 2500)
      return { ...previous, layers: remaining, updatedAt: Date.now() }
    })
  }, [])

  const duplicateLayer = useCallback((id) => {
    const source = project.layers.find(l => l.id === id)
    const newId = crypto.randomUUID()
    setProject((previous) => {
      const layer = previous.layers.find(l => l.id === id)
      if (!layer) return previous
      const dup = { ...layer, id: newId, name: `${layer.name} copy`, keyframes: [...layer.keyframes], zIndex: previous.layers.length }
      return { ...previous, layers: [...previous.layers, dup], updatedAt: Date.now() }
    })
    setSelectedLayerIds([newId])
    if (source) showToast(setToasts, 'success', 'Layer duplicated', `${source.name} copy`, 3000)
  }, [project.layers, setToasts])

  const beginLayerRename = (id) => {
    const layer = project.layers.find(l => l.id === id)
    if (!layer) return
    setEditingLayerId(id)
    setEditingLayerName(layer.name || '')
  }

  const commitLayerRename = () => {
    if (!editingLayerId) return
    const trimmed = editingLayerName.trim()
    if (trimmed && trimmed !== project.layers.find(l => l.id === editingLayerId)?.name) {
      updateLayer(editingLayerId, { name: trimmed })
      showToast(setToasts, 'success', 'Layer renamed', trimmed, 2500)
    }
    setEditingLayerId(null)
    setEditingLayerName('')
  }

  const cancelLayerRename = () => {
    setEditingLayerId(null)
    setEditingLayerName('')
  }

  const updateLayer = useCallback((id, updates) => {
    setProject((previous) => ({
      ...previous,
      layers: previous.layers.map((layer) => layer.id === id ? { ...layer, ...updates } : layer),
      updatedAt: Date.now(),
    }))
  }, [])

  const selectedLayer = project.layers.find((layer) => selectedLayerIds.includes(layer.id)) || null

  const activeLayerTransform = useMemo(() => {
    if (!selectedLayer) return null
    const relTime = Math.max(0, currentTime - (Number(selectedLayer.startTime) || 0))
    const sampled = sampleKeyframes(
      selectedLayer.keyframes,
      relTime,
      { x: project.width / 2, y: project.height / 2, scale: 1, rotation: 0 },
      'easeInOut',
    )
    const matchedKf = selectedLayer.keyframes.find(kf => Math.abs(kf.time - relTime) < 0.08)
    return {
      relTime,
      matchedKf,
      x: Math.round(sampled.x ?? project.width / 2),
      y: Math.round(sampled.y ?? project.height / 2),
      scale: Number((sampled.scale ?? 1).toFixed(2)),
      rotation: Math.round(sampled.rotation ?? 0),
      easing: matchedKf?.easing || 'easeInOut',
    }
  }, [currentTime, project.height, project.width, selectedLayer])

  const upsertKeyframeAtTime = useCallback((layerId, patch = {}) => {
    const target = project.layers.find(l => l.id === layerId)
    if (!target) return
    const relTime = Math.max(0, Number((currentTime - (Number(target.startTime) || 0)).toFixed(2)))
    const current = sampleKeyframes(
      target.keyframes,
      relTime,
      { x: project.width / 2, y: project.height / 2, scale: 1, rotation: 0 },
      'easeInOut',
    )
    const nextValue = {
      x: patch.x !== undefined ? Number(patch.x) : Math.round(current.x ?? project.width / 2),
      y: patch.y !== undefined ? Number(patch.y) : Math.round(current.y ?? project.height / 2),
      scale: patch.scale !== undefined ? Number(patch.scale) : Number((current.scale ?? 1).toFixed(2)),
      rotation: patch.rotation !== undefined ? Number(patch.rotation) : Math.round(current.rotation ?? 0),
    }
    const existingIdx = target.keyframes.findIndex(kf => Math.abs(kf.time - relTime) < 0.08)
    const easing = patch.easing || (existingIdx >= 0 ? target.keyframes[existingIdx].easing : 'easeInOut') || 'easeInOut'
    const nextKeyframes = existingIdx >= 0
      ? target.keyframes.map((kf, idx) => idx === existingIdx ? { ...kf, value: nextValue, easing } : kf)
      : [...target.keyframes, { time: relTime, value: nextValue, easing }].sort((a, b) => a.time - b.time)
    updateLayer(layerId, { keyframes: nextKeyframes })
  }, [currentTime, project.height, project.layers, project.width, updateLayer])

  const removeLayerKeyframe = useCallback((layerId, kfTime) => {
    const target = project.layers.find(l => l.id === layerId)
    if (!target) return
    updateLayer(layerId, { keyframes: target.keyframes.filter(kf => Math.abs(kf.time - kfTime) > 0.001) })
  }, [project.layers, updateLayer])

  const addAudioTrack = useCallback((src, options = {}) => {
    const track = createAudioTrack({ name: `Audio ${project.audioTracks.length + 1}`, src, role: 'music', startTime: currentTime, ...options })
    setProject((previous) => ({ ...previous, audioTracks: [...previous.audioTracks, track], updatedAt: Date.now() }))
    return track
  }, [project.audioTracks.length, currentTime])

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

  const readAudioFile = async (file) => new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error('Could not read the selected audio file.'))
    reader.readAsDataURL(file)
  })

  const importAudioFile = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (!file.type.startsWith('audio/')) { setError('Choose an audio file such as WAV, MP3, OGG, or M4A.'); return }
    if (file.size > 25 * 1024 * 1024) { setError('Audio imports are limited to 25 MB per source. Use a compressed source and loop it for long music beds.'); return }
    try {
      const src = await readAudioFile(file)
      addAudioTrack(src, { name: file.name.replace(/\.[^.]+$/, ''), role: 'effects', startTime: currentTime })
      setError('')
    } catch (fileError) { setError(fileError?.message || 'Audio import failed.') }
  }

  const generateDialogueAudio = async (shotId, lineIndex) => {
    const shot = project.story.shots.find(item => item.id === shotId)
    const line = shot?.dialogue?.[lineIndex]
    const character = project.story.characters.find(item => item.id === line?.characterId)
    if (!line?.text?.trim() || !character) { setError('Choose a character and enter their dialogue before generating voice audio.'); return }
    const busyId = `${shotId}:${lineIndex}`
    setDialogueAudioBusy(busyId)
    setError('')
    try {
      const { textToAudioTool } = await import('../tools/textToAudio')
      const result = await textToAudioTool.execute({ text: line.text.trim(), voice: character.voiceId || undefined, speed: Number(character.voiceSpeed) || 1, engine: 'kokoro' })
      if (!result.success || !result.audio_url) throw new Error(result.error || 'The on-device voice service returned no audio data.')
      const response = await fetch(result.audio_url)
      if (!response.ok) throw new Error(`Generated voice could not be read (${response.status}).`)
      const src = await blobToDataUrl(await response.blob())
      if (result.audio_url.startsWith('blob:')) URL.revokeObjectURL(result.audio_url)
      const id = line.audioTrackId || crypto.randomUUID()
      const shotIndex = animaticShots.findIndex(item => item.id === shotId)
      const shotStart = animaticShots.slice(0, Math.max(0, shotIndex)).reduce((sum, item) => sum + Math.max(0.25, Number(item.duration) || 4), 0)
      const track = createAudioTrack({
        id, name: `${character.name || 'Character'} · ${shot.title || 'Dialogue'}`, src, role: 'dialogue',
        startTime: Math.max(0, shotStart + Number(line.startOffset || 0)),
        characterId: character.id, shotId, dialogueLineId: `${shotId}:${lineIndex}`,
      })
      setProject(previous => ({
        ...previous,
        audioTracks: [...previous.audioTracks.filter(item => item.id !== id), track],
        story: { ...previous.story, shots: previous.story.shots.map(item => item.id === shotId ? { ...item, dialogue: (item.dialogue || []).map((entry, index) => index === lineIndex ? { ...entry, audioTrackId: id } : entry) } : item) },
        updatedAt: Date.now(),
      }))
    } catch (voiceError) { setError(voiceError?.message || 'Could not generate this character’s voice.') }
    finally { setDialogueAudioBusy('') }
  }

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
    setInspectorTab('story')
    showToast(setToasts, 'success', 'Shot added', shot.title, 3000)
  }

  const updateShot = (shotId, field, value) => setProject(previous => ({
    ...previous,
    story: {
      ...previous.story,
      shots: previous.story.shots.map(shot => shot.id === shotId ? { ...shot, [field]: value } : shot),
    },
    updatedAt: Date.now(),
  }))

  const removeShot = (shotId) => setProject(previous => {
    const removed = previous.story.shots.find(shot => shot.id === shotId)
    const result = {
      ...previous,
      story: { ...previous.story, shots: previous.story.shots.filter(shot => shot.id !== shotId) },
      updatedAt: Date.now(),
    }
    if (removed) showToast(setToasts, 'info', 'Shot removed', removed.title, 2500)
    return result
  })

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

  const importImageLayer = async (event) => {
    const replaceLayerId = imageLayerReplaceIdRef.current
    imageLayerReplaceIdRef.current = null
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setError('Animation images must be JPEG, PNG, or WebP.')
      return
    }
    if (file.size > 1.5 * 1024 * 1024) {
      setError('Keep embedded animation images under 1.5 MB so project files stay portable.')
      return
    }
    try {
      const imageSrc = await new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result)
        reader.onerror = () => reject(new Error('Could not read the selected image.'))
        reader.readAsDataURL(file)
      })
      const name = file.name.replace(/\.[^.]+$/, '').trim().slice(0, 80)
      const dimensions = await getImageDimensions(imageSrc)
      const fittedSize = Math.round(Math.max(dimensions.width, dimensions.height) * Math.min(
        (project.width * 0.84) / dimensions.width,
        (project.height * 0.84) / dimensions.height,
      ))
      if (replaceLayerId) {
        const target = project.layers.find(layer => layer.id === replaceLayerId)
        if (!target) throw new Error('The image layer no longer exists.')
        const keyframes = target.keyframes.length
          ? target.keyframes.map(keyframe => ({ ...keyframe, value: { ...keyframe.value, size: fittedSize } }))
          : [{ time: 0, value: { x: project.width / 2, y: project.height / 2, size: fittedSize, scale: 1, rotation: 0 }, easing: 'easeInOut' }]
        updateLayer(replaceLayerId, { imageSrc, keyframes })
        showToast(setToasts, 'success', 'Image replaced', name || 'Animation image', 3000)
      } else {
        addLayer('image', { imageSrc, name: name || undefined, size: fittedSize })
      }
      setError('')
    } catch (imageError) {
      setError(imageError?.message || 'Could not import that image.')
    }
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
    if (!(await ensureMotionEngineReady())) return
    const shot = project.story.shots.find(item => item.id === shotId)
    if (!shot || shot.status !== 'approved') return
    const controller = new AbortController()
    activeRenderRef.current = controller
    setShotBusyId(shotId)
    setProductionError('')
    try {
      const args = buildProductionRenderArgs({ ...project, story: { ...project.story, shots: [shot] } }, { motionProvider, localMotionModel })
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
      stopAudioTracks()
      setIsPlaying(false)
      setCurrentTime(0)
      setProject(next)
      setSelectedLayerIds(next.layers[0]?.id ? [next.layers[0].id] : [])
      setError('')
    } catch (switchError) { setError(switchError?.message || 'Could not open the saved project.') }
  }

  const createNewProject = () => {
    const next = makeStarterProject()
    resetProjectHistory(next)
    engineRef.current?.pause()
    stopAudioTracks()
    setIsPlaying(false)
    setCurrentTime(0)
    setProject(next)
    setSelectedLayerIds(next.layers[0]?.id ? [next.layers[0].id] : [])
    setError('')
  }

  const renderApprovedShots = async () => {
    if (productionBusy || activeRenderRef.current) return
    if (!(await ensureMotionEngineReady())) return
    const controller = new AbortController()
    activeRenderRef.current = controller
    setProductionBusy(true)
    setProductionError('')
    setProductionNote('')
    setProductionResults([])
    setProductionProgress('Preparing approved shots…')
    try {
      const args = buildProductionRenderArgs(project, { motionProvider, localMotionModel })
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

  const batchGenerateShots = async () => {
    if (productionBusy || activeRenderRef.current) return
    if (!(await ensureMotionEngineReady())) return

    const approvedShots = project.story.shots
      .filter(s => s.status === 'approved')
      .sort((a, b) => Number(a.startTime || 0) - Number(b.startTime || 0))

    if (!approvedShots.length) {
      setError('No approved shots to batch generate. Approve shots in the Story tab first.')
      return
    }

    const controller = new AbortController()
    activeRenderRef.current = controller
    setProductionBusy(true)
    setProductionError('')
    setProductionNote('')
    setProductionResults([])
    setProductionProgress('Preparing batch generation…')

    try {
      const { localTextVideoBatchTool } = await import('../tools/localGen')

      const prompts = approvedShots.map(s => s.motionPrompt || s.action || s.description || s.title || `Shot ${s.id}`)
      setProductionProgress(`Generating ${prompts.length} approved shots through ComfyUI…`)
      const result = await localTextVideoBatchTool.execute({ prompts, concurrency: 2 })

      if (!result?.success) throw new Error(result?.error || 'Batch generation failed.')

      // Link generated media_ids back to shots
      const mediaIds = result.media_ids || []
      const updatedShots = [...project.story.shots]
      let mediaIndex = 0
      for (const shot of updatedShots) {
        if (shot.status === 'approved' && mediaIndex < mediaIds.length) {
          shot.takes = shot.takes || []
          shot.takes.push({
            id: crypto.randomUUID(),
            mediaId: mediaIds[mediaIndex],
            createdAt: Date.now(),
            provider: 'comfyui-batch',
            model: 'batch',
            seed: null,
            prompt: shot.motionPrompt || shot.action || shot.description || '',
            warning: '',
          })
          mediaIndex++
        }
      }
      setProject(prev => ({ ...prev, story: { ...prev.story, shots: updatedShots }, updatedAt: Date.now() }))

      // Build playable results
      const { getMedia } = await import('../db')
      const playable = []
      for (const mediaId of mediaIds) {
        const saved = await getMedia(mediaId)
        if (saved?.blob) {
          playable.push({ title: `Batch clip ${playable.length + 1}`, src: URL.createObjectURL(saved.blob) })
        }
      }
      setProductionResults(playable)

      setProductionProgress(`Batch generated ${playable.length} clips. Linked to approved shots.`)
      setProductionNote(`${result.succeeded}/${result.total} clips succeeded. ${result.failed ? `${result.failed} failed.` : ''}`)

    } catch (err) {
      if (err.name === 'AbortError' || err.message === 'Stopped') {
        setProductionProgress('Batch generation cancelled.')
      } else {
        setProductionError(err?.message || 'Batch generation failed.')
        setProductionProgress('')
      }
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
      stopAudioTracks()
      setIsPlaying(false)
      setCurrentTime(0)
      setProject(next)
      setSelectedLayerIds(next.layers[0]?.id ? [next.layers[0].id] : [])
      setError('')
    } catch (importError) {
      setError(importError?.message || 'Project file could not be imported.')
    }
  }

  const handleExport = async () => {
    const engine = engineRef.current
    if (!engine || isExporting) return
    let fileHandle = null
    if (project.duration > 60 && typeof window.showSaveFilePicker === 'function') {
      try {
        fileHandle = await window.showSaveFilePicker({
          suggestedName: `${project.name.trim().replace(/[^\w-]+/g, '_') || 'animation'}.mp4`,
          types: [{ description: 'MP4 video', accept: { 'video/mp4': ['.mp4'] } }],
        })
      } catch (pickerError) {
        if (pickerError?.name === 'AbortError') return
        setError(pickerError?.message || 'Could not open the output file. Choose a writable location and try again.')
        return
      }
    }
    const controller = new AbortController()
    exportControllerRef.current = controller
    setIsExporting(true)
    setError('')
    try {
      const result = await engine.exportToMP4({ onProgress: setExportProgress, fileHandle, signal: controller.signal })
      if (result.savedToFile) {
        setSaveState('Saved locally')
        showToast(setToasts, 'success', 'Export complete', 'Animation saved to disk', 3500)
      } else if (result.blob) {
        const url = URL.createObjectURL(result.blob)
        const link = document.createElement('a')
        link.href = url
        link.download = `${project.name.trim().replace(/[^\w-]+/g, '_') || 'animation'}.mp4`
        document.body.appendChild(link)
        link.click()
        link.remove()
        window.setTimeout(() => URL.revokeObjectURL(url), 1000)
        onExportComplete?.(result.blob)
      }
    } catch (exportError) {
      if (exportError?.name === 'AbortError') return
      console.error('Animation export failed:', exportError)
      setError(exportError?.message || 'MP4 export could not be completed.')
    } finally {
      if (exportControllerRef.current === controller) exportControllerRef.current = null
      setIsExporting(false)
      setExportProgress(0)
    }
  }

  const formatTime = (seconds, showTenths = false) => {
    const safe = Math.max(0, Number(seconds) || 0)
    const total = Math.floor(safe)
    const hours = Math.floor(total / 3600)
    const minutes = Math.floor((total % 3600) / 60)
    const remainder = total % 60
    const tenths = Math.floor((safe % 1) * 10)
    const base = hours
      ? `${hours}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
      : `${minutes}:${String(remainder).padStart(2, '0')}`
    return showTenths ? `${base}.${tenths}` : base
  }

  const updateDuration = (rawValue) => {
    const duration = Math.max(1, Math.min(10_800, Number(rawValue) || 1))
    setProject(previous => ({
      ...previous,
      duration,
      layers: previous.layers.map(layer => ({
        ...layer,
        endTime: Math.min(duration, Number(layer.endTime) === Number(previous.duration) ? duration : Number(layer.endTime) || duration),
      })),
      updatedAt: Date.now(),
    }))
  }

  const resizeCanvasTo = (width, height) => {
    setProject(previous => {
      const scaleX = width / previous.width
      const scaleY = height / previous.height
      const objectScale = Math.min(scaleX, scaleY)
      return {
        ...previous,
        width,
        height,
        layers: previous.layers.map(layer => ({
          ...layer,
          keyframes: layer.keyframes.map(keyframe => {
            const value = { ...(keyframe.value || {}) }
            if (Number.isFinite(Number(value.x))) value.x = Number(value.x) * scaleX
            if (Number.isFinite(Number(value.y))) value.y = Number(value.y) * scaleY
            if (Number.isFinite(Number(value.scale))) value.scale = Number(value.scale) * objectScale
            return { ...keyframe, value }
          }),
        })),
        updatedAt: Date.now(),
      }
    })
  }

  const videoModelCaps = comfyReady?.text_video_models && typeof comfyReady.text_video_models === 'object' ? comfyReady.text_video_models : null
  const falVideoModels = STUDIO_MODELS.filter(model => model.kind === 'video')
  const isModelFilename = (name) => typeof name === 'string' && !!name.trim() && !/^put[_ -]/i.test(name.trim())
  const builtinVideoInventory = builtinDiffusion?.videoModelDetails?.length
    ? builtinDiffusion.videoModelDetails.filter(model => model.source === 'local_hf').map(model => model.name)
    : (builtinDiffusion?.videoModels || [])
  const builtinVideoModels = builtinVideoInventory.filter(name => isModelFilename(name) && /wan|animatediff|svd|stable.video/i.test(name))
  const comfyVideoModels = (comfyReady?.comfyui?.videoModels?.diffusionModels || videoModelCaps?.diffusionModels || []).filter(name => isModelFilename(name) && /wan|hunyuan/i.test(name))
  const videoDiffusionWeights = [...new Set([...builtinVideoModels, ...comfyVideoModels])]
  const svdWeights = [...new Set([
    ...(comfyReady?.svd_checkpoints || []).filter(isModelFilename),
    ...builtinVideoModels.filter(name => /svd|stable.video/i.test(name)),
  ])]
  const imageCheckpoints = (comfyReady?.checkpoints || []).filter(isModelFilename)
  const localMotionModelOptions = motionProvider === 'builtin'
    ? builtinVideoModels.map(name => ({ value: `builtin::${name}`, label: name }))
    : motionProvider === 'comfy'
      ? [...comfyVideoModels, ...(comfyReady?.svd_checkpoints || []).filter(isModelFilename)].map(name => ({ value: `comfy::${name}`, label: name }))
      : [
        ...builtinVideoModels.map(name => ({ value: `builtin::${name}`, label: `Yogatik · ${name}` })),
        ...[...comfyVideoModels, ...(comfyReady?.svd_checkpoints || []).filter(isModelFilename)].map(name => ({ value: `comfy::${name}`, label: `ComfyUI · ${name}` })),
      ]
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
    setAudioBusy(true)
    setError('')
    try {
      let src
      let filename
      if (audioMode === 'tts') {
        const { textToAudioTool } = await import('../tools/textToAudio')
        const result = await textToAudioTool.execute({ text: audioText.trim(), engine: 'kokoro' })
        if (!result.success || !result.audio_url) throw new Error(result.error || 'On-device voice returned no audio.')
        try {
          const response = await fetch(result.audio_url)
          if (!response.ok) throw new Error(`Generated narration could not be read (${response.status}).`)
          src = await blobToDataUrl(await response.blob())
        } finally {
          if (result.audio_url.startsWith('blob:')) URL.revokeObjectURL(result.audio_url)
        }
        filename = result.filename || `yogatik-narration-${Date.now()}.wav`
      } else {
        const mediaBridge = globalThis.window?.__YOGATIK_MEDIA__
        if (!mediaBridge?.musicGenerate) throw new Error('Standalone MusicGen is available in the desktop app. You can still render a video with Yogatik’s built-in soundtrack, or add an audio file on the Audio tab.')
        const result = await mediaBridge.musicGenerate({ prompt: audioPrompt.trim().slice(0, 2000), durationSeconds: Math.min(120, project.duration) })
        if (!result?.success || !result.bytes) throw new Error(result?.error || 'Music generation returned no audio.')
        src = `data:${result.mime || 'audio/wav'};base64,${result.bytes}`
        filename = result.filename || `yogatik-music-${Date.now()}.wav`
      }
      addAudioTrack(src, {
        name: filename,
        role: audioMode === 'music' ? 'music' : 'dialogue',
        loop: audioMode === 'music',
        startTime: currentTime,
      })
      setAudioResult({ filename })
    } catch (e) {
      setError(e?.message || 'Audio generation failed.')
    } finally {
      setAudioBusy(false)
    }
  }

  const handleGenerateAnimation = async () => {
    if (!(await ensureMotionEngineReady())) return
    setAnimationBusy(true)
    setError('')
    setProductionProgress('Preparing in-app video render…')
    setProductionNote('')
    try {
      const prompt = [project.story.logline, project.story.styleGuide].filter(Boolean).join('. ') || 'A cinematic animated scene with expressive characters and a richly detailed environment.'
      const characters = (project.story.characters || []).map(character => ({
        id: character.id,
        name: character.name,
        visual_description: [character.designLock, character.palette && `Palette: ${character.palette}`, character.costume && `Costume: ${character.costume}`].filter(Boolean).join('. '),
        voice: character.voiceId || undefined,
        voice_speed: Number(character.voiceSpeed) || undefined,
        reference_image_url: character.referenceImageUrl || undefined,
      }))

      // SLKI mode: sparse keyframe interpolation via ComfyUI — VRAM-friendly for GTX 1650 4 GB
      if (motionProvider === 'slki') {
        const { localSLKIVideoTool } = await import('../tools/localGen')
        const slkiResult = await localSLKIVideoTool.execute({
          prompt,
          totalFrames: Math.round(project.duration * (project.fps || 16)),
          fps: project.fps || 16,
          keyframeInterval: 8,
          width: project.width,
          height: project.height,
          steps: 20,
          diffusion_model: localMotionModel,
          negative_prompt: 'blurry, low quality, distorted, deformed, worst quality',
          seed: undefined,
          retain: true,
        })
        if (!slkiResult?.success) throw new Error(slkiResult?.error || 'SLKI video generation failed.')
        setAnimationResult({ ...slkiResult, video_url: slkiResult.video_url })
        setProductionProgress(`SLKI rendered ${slkiResult.keyframe_count} keyframes, interpolated to ${slkiResult.frames} frames.`)
        setProductionNote(slkiResult.note)
        return
      }

      const args = {
        motion_provider: motionProvider,
        local_motion_model: localMotionModel || undefined,
        width: project.width,
        height: project.height,
        fps: project.fps,
        style: 'anime',
        soundtrack: audioMode === 'music' ? 'upbeat' : 'ambient',
        sfx: true,
        characters,
        audio_tracks: (project.audioTracks || []).filter(track => typeof track.src === 'string' && track.src.startsWith('data:audio/')).map(track => ({
          data_url: track.src,
          name: track.name,
          role: ['music', 'dialogue', 'effects', 'ambience'].includes(track.role) ? track.role : 'music',
          gain: Math.max(0, Math.min(2, Number(track.volume) || 1)),
          start_seconds: Math.max(0, Number(track.startTime) || 0),
          loop: !!track.loop,
          fade_in: Math.max(0, Math.min(60, Number(track.fadeIn) || 0)),
          fade_out: Math.max(0, Math.min(60, Number(track.fadeOut) || 0)),
        })),
        scenes: [{
          type: 'animation',
          duration: project.duration,
          motion_prompt: prompt,
          visual_prompt: prompt,
          narration: audioMode === 'tts' ? audioText.trim() : '',
          actors: characters.map(character => ({ character_id: character.id, shape: 'character', action: 'perform the story beat naturally' })),
          story_beat: prompt,
          transition: 'cut',
        }],
      }
      if (audioMode === 'music' && audioPrompt.trim()) args.music_prompt = audioPrompt.trim().slice(0, 2000)
      const { videoRenderTool } = await import('../tools/videoRender')
      const result = await videoRenderTool.execute(args, {
        onProgress: message => setProductionProgress(String(message || 'Rendering video…')),
      })
      if (!result?.success) throw new Error(result?.error || 'The selected local video engine could not complete the animation.')
      const output = result.long_form ? result.parts?.[0] : result
      let videoUrl = output?.video_url || result.video_url
      if (!videoUrl && (output?.media_id || result.media_id)) {
        const { getMedia } = await import('../db')
        const media = await getMedia(output?.media_id || result.media_id)
        if (media?.blob) videoUrl = URL.createObjectURL(media.blob)
      }
      if (!videoUrl) throw new Error('The render finished but did not return a playable video.')
      setAnimationResult({ ...result, video_url: videoUrl })
      setProductionProgress(result.long_form ? `Rendered the first of ${result.parts?.length || 0} video parts.` : 'Video and audio rendered in Yogatik.')
      setProductionNote([...new Set([...(result.warnings || []), result.visual_quality_note].filter(Boolean))].join(' '))
    } catch (e) {
      setError(e?.message || 'Animation generation failed.')
    } finally {
      setAnimationBusy(false)
    }
  }

  const approvedShotsCount = project.story.shots.filter(shot => shot.status === 'approved').length
  const comfyBadgeState = comfyChecking ? 'checking' : 'ready'
  const comfyBadgeLabel = comfyChecking
    ? 'Checking optional engine…'
    : comfyReady?.running
      ? 'Local GPU Ready'
      : 'Built-in Ready'
  const canvasValue = `${project.width}x${project.height}`
  const hasCanvasPreset = CANVAS_PRESETS.some(preset => `${preset.width}x${preset.height}` === canvasValue)

  return (
    <section className={`animation-studio${isFullscreen ? ' is-fullscreen' : ''}`} role="dialog" aria-modal="true" aria-labelledby="animation-studio-title">
      <header className="animation-studio__header">
        <div className="animation-studio__identity">
          <div className="animation-studio__mark" aria-hidden="true"><Clapperboard size={18} /></div>
          <div className="animation-studio__title-group">
            <div className="animation-studio__title-row">
              <label className="animation-studio__project-label" htmlFor="animation-project-name">Project</label>
              <span className={`animation-save-pill is-${saveState === 'Save failed' ? 'error' : saveState === 'Saving…' ? 'saving' : 'saved'}`}>
                <span className="animation-save-pill__dot" />
                {saveState}
              </span>
            </div>
            <input
              id="animation-project-name"
              className="animation-studio__project-name"
              value={project.name}
              onChange={(event) => setProject((previous) => ({ ...previous, name: event.target.value }))}
              aria-labelledby="animation-studio-title"
            />
            <span id="animation-studio-title" className="animation-studio__project-meta">
              <label className="animation-meta-field animation-canvas-preset">
                Canvas
                <select
                  aria-label="Canvas size"
                  value={canvasValue}
                  onChange={event => {
                    const preset = CANVAS_PRESETS.find(item => `${item.width}x${item.height}` === event.target.value)
                    if (preset) resizeCanvasTo(preset.width, preset.height)
                  }}
                >
                  {!hasCanvasPreset && <option value={canvasValue}>Custom · {project.width} × {project.height}</option>}
                  {CANVAS_PRESETS.map(preset => <option key={preset.label} value={`${preset.width}x${preset.height}`}>{preset.label}</option>)}
                </select>
              </label>
              <label className="animation-meta-field">
                FPS
                <select
                  aria-label="Project frame rate"
                  value={project.fps}
                  onChange={event => setProject(previous => ({ ...previous, fps: Number(event.target.value), updatedAt: Date.now() }))}
                >
                  <option value="24">24</option>
                  <option value="25">25</option>
                  <option value="30">30</option>
                  <option value="48">48</option>
                  <option value="60">60</option>
                </select>
              </label>
              <label className="animation-meta-field">
                Duration
                <input
                  aria-label="Project duration in seconds"
                  type="number"
                  min="1"
                  max="10800"
                  step="1"
                  value={project.duration}
                  onChange={event => updateDuration(event.target.value)}
                />
                <em>s</em>
              </label>
            </span>
          </div>
        </div>

        <div className="animation-studio__toolbar" aria-label="Project and export controls">
          <div className="animation-toolbar-group" role="group" aria-label="History">
            <button type="button" className="animation-button animation-button--ghost" onClick={undoProject} disabled={!canUndo} title="Undo (Ctrl+Z)" aria-label="Undo last project edit">
              <Undo2 size={14} /><span>Undo</span>
            </button>
            <button type="button" className="animation-button animation-button--ghost" onClick={redoProject} disabled={!canRedo} title="Redo (Ctrl+Shift+Z)" aria-label="Redo project edit">
              <Redo2 size={14} /><span>Redo</span>
            </button>
          </div>

          <div className="animation-toolbar-group" role="group" aria-label="Project files">
            <select className="animation-project-picker" value={project.id} onChange={event => switchProject(event.target.value)} aria-label="Open saved animation project">
              <option value={project.id}>{project.name || 'Untitled Animation'}</option>
              {projectLibrary.filter(item => item.id !== project.id).map(item => <option key={item.id} value={item.id}>{item.name || 'Untitled Animation'}</option>)}
            </select>
            <button type="button" className="animation-button animation-button--ghost" onClick={createNewProject} title="Start a separate animation project">
              <FilePlus2 size={14} /><span>New</span>
            </button>
            <button type="button" className="animation-button animation-button--ghost" onClick={exportProjectFile} title="Export an editable Yogatik project file">
              <FileDown size={14} /><span>Project</span>
            </button>
            <button type="button" className="animation-button animation-button--ghost" onClick={() => importRef.current?.click()} title="Import an editable Yogatik project file">
              <FileUp size={14} /><span>Import</span>
            </button>
            <input ref={importRef} type="file" accept=".json,.yogatik-animation.json,application/json" onChange={importProjectFile} hidden aria-label="Import animation project file" />
            <input ref={imageLayerImportRef} type="file" accept="image/jpeg,image/png,image/webp" onChange={importImageLayer} hidden aria-label="Import image as animation layer" />
          </div>

          <button
            type="button"
            className={`animation-engine-pill is-${comfyBadgeState}`}
            onClick={() => setInspectorTab('render')}
            title="ComfyUI is required for all image/video generation"
            aria-label={`Renderer status: ${comfyBadgeLabel}`}
          >
            <span className="animation-engine-pill__dot" />
            <span>{comfyBadgeLabel}</span>
          </button>

          <button type="button" className="animation-button animation-button--export" onClick={handleExport} disabled={isExporting}>
            <Download size={14} />
            <span>{isExporting ? `Exporting ${Math.round(exportProgress * 100)}%` : 'Export MP4'}</span>
          </button>
          {isExporting && (
            <button type="button" className="animation-button" onClick={() => exportControllerRef.current?.abort()} title="Cancel export">
              <X size={14} /><span>Cancel</span>
            </button>
          )}
          <button type="button" className="animation-studio__close" onClick={onClose} title="Close animation tab (Esc)" aria-label="Close animation tab">
            <X size={17} />
          </button>
        </div>
      </header>

      <main className={`animation-studio__workspace${isInspectorOpen ? '' : ' is-inspector-collapsed'}`}>
        <div className="animation-studio__main-column">
          <section className="animation-studio__stage-panel" aria-label="Animation preview">
            <div className="animation-studio__panel-heading">
              <div className="animation-stage-heading-left">
                <span className="animation-studio__eyebrow">
                  {animaticIndex >= 0 ? `ANIMATIC · ${animaticIndex + 1}/${animaticShots.length}` : 'PREVIEW'}
                </span>
                <span className={`animation-studio__live-dot${isPlaying ? ' is-playing' : ''}`} />
                {animaticIndex >= 0 && (
                  <button type="button" className="animation-shot__status" onClick={() => setAnimaticIndex(-1)}>
                    Stop animatic
                  </button>
                )}
              </div>
              <div className="animation-stage-heading-right">
                <span className="animation-stage-badge">{project.width}×{project.height} · {project.fps}fps</span>
                <span className="animation-studio__timecode">
                  {formatTime(currentTime, true)} <span>/</span> {formatTime(project.duration, true)}
                </span>
                <button
                  type="button"
                  className="animation-view-toggle"
                  onClick={() => setIsInspectorOpen(open => !open)}
                  title={isInspectorOpen ? 'Hide the Story, Scene, Audio and Render inspector' : 'Show the Story, Scene, Audio and Render inspector'}
                  aria-label={isInspectorOpen ? 'Hide inspector' : 'Show inspector'}
                  aria-expanded={isInspectorOpen}
                  aria-controls="animation-studio-inspector"
                >
                  <Layers3 size={13} />
                  <span>{isInspectorOpen ? 'Hide inspector' : 'Show inspector'}</span>
                </button>
                <button
                  type="button"
                  className="animation-fullscreen-toggle"
                  onClick={() => setIsFullscreen(!isFullscreen)}
                  title={isFullscreen ? 'Exit fullscreen (F)' : 'Fullscreen canvas (F)'}
                  aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                  aria-pressed={isFullscreen}
                >
                  {isFullscreen ? <Minimize size={13} /> : <Maximize size={13} />}
                  <span>{isFullscreen ? 'Exit' : 'Fullscreen'}</span>
                </button>
                <button
                  type="button"
                  className="animation-heading-help"
                  onClick={() => setShowShortcuts(open => !open)}
                  title="Keyboard shortcuts (?)"
                  aria-label="Show keyboard shortcuts"
                  aria-expanded={showShortcuts}
                >
                  <Keyboard size={14} />
                </button>
              </div>
            </div>

            <div className="animation-studio__stage-wrap">
              <div className="animation-studio__stage" style={{ aspectRatio: `${project.width} / ${project.height}` }}>
                <canvas ref={canvasRef} width={project.width} height={project.height} aria-label="Animation canvas preview" />
                {animaticIndex >= 0 && animaticShots[animaticIndex] && (
                  <div className="animation-animatic-card" key={animaticShots[animaticIndex].id}>
                    {animaticShots[animaticIndex].referenceImage && (
                      <img src={animaticShots[animaticIndex].referenceImage} alt="Storyboard reference" />
                    )}
                    <div>
                      <small>SHOT {String(animaticIndex + 1).padStart(2, '0')} · {Number(animaticShots[animaticIndex].duration) || 4}s</small>
                      <h2>{animaticShots[animaticIndex].title || 'Untitled shot'}</h2>
                      <p>{animaticShots[animaticIndex].description || animaticShots[animaticIndex].action || 'Add a story beat or action note to this shot.'}</p>
                      {animaticShots[animaticIndex].camera && <span>CAMERA · {animaticShots[animaticIndex].camera}</span>}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="animation-transport-bar" aria-label="Playback and stage tools">
              <div className="animation-transport-bar__group">
                <button type="button" className="animation-transport-btn" onClick={() => seekProject(0)} title="Jump to start" aria-label="Jump to start">
                  <SkipBack size={14} />
                </button>
                <button type="button" className="animation-button animation-button--play" onClick={playProject} disabled={isPlaying}>
                  <Play size={14} fill="currentColor" /> <span>Play</span>
                </button>
                <button type="button" className="animation-button" onClick={pauseProject} disabled={!isPlaying}>
                  <Pause size={14} fill="currentColor" /> <span>Pause</span>
                </button>
                <button type="button" className="animation-button" onClick={stopProject}>
                  <Square size={13} fill="currentColor" /> <span>Stop</span>
                </button>
                <button
                  type="button"
                  className={`animation-transport-btn${loopPlayback ? ' is-active' : ''}`}
                  onClick={() => setLoopPlayback(v => !v)}
                  title="Toggle loop playback"
                  aria-pressed={loopPlayback}
                >
                  <Repeat size={14} />
                </button>
                <button type="button" className="animation-transport-btn" onClick={() => seekProject(Math.max(0, currentTime - 1 / project.fps))} title="Previous frame (Left)" aria-label="Previous frame">
                  <SkipBack size={12} />
                </button>
                <button type="button" className="animation-transport-btn" onClick={() => seekProject(Math.min(project.duration, currentTime + 1 / project.fps))} title="Next frame (Right)" aria-label="Next frame">
                  <SkipForward size={12} />
                </button>
              </div>

              <div className="animation-transport-bar__group">
                <button type="button" className="animation-button animation-button--subtle" onClick={() => addLayer('shape')} title="Add shape layer">
                  <Shapes size={14} /><span>+ Shape</span>
                </button>
                <button type="button" className="animation-button animation-button--subtle" onClick={() => addLayer('text')} title="Add text layer">
                  <Type size={14} /><span>+ Text</span>
                </button>
                <button type="button" className="animation-button animation-button--subtle" onClick={() => requestImageLayerImport()} title="Import an image as an animated layer">
                  <ImagePlus size={14} /><span>+ Image</span>
                </button>
                <button
                  type="button"
                  className="animation-button animation-button--subtle"
                  onClick={() => selectedLayerIds.length > 0 && upsertKeyframeAtTime(selectedLayerIds[0])}
                  disabled={selectedLayerIds.length === 0}
                  title="Add keyframe at playhead"
                >
                  <Diamond size={13} /><span>+ Keyframe</span>
                </button>
              </div>
            </div>
          </section>

          <Timeline
            project={project}
            selectedLayerIds={selectedLayerIds}
            onSelectLayer={(id, multi) => {
              if (multi) {
                setSelectedLayerIds(prev => (prev.includes(id) ? prev.filter(lid => lid !== id) : [...prev, id]))
              } else {
                setSelectedLayerIds([id])
              }
              setInspectorTab('scene')
            }}
            onUpdate={setProject}
            currentTime={currentTime}
            onSeek={seekProject}
            onAddKeyframeAtPlayhead={() => selectedLayerIds.length > 0 && upsertKeyframeAtTime(selectedLayerIds[0])}
          />
        </div>

        <aside id="animation-studio-inspector" className="animation-studio__sidebar" aria-label="Studio inspector" aria-hidden={!isInspectorOpen}>
          <nav className="animation-inspector__tabs" role="tablist" aria-label="Inspector sections">
            <button
              type="button"
              role="tab"
              aria-selected={inspectorTab === 'story'}
              className={`animation-inspector__tab${inspectorTab === 'story' ? ' is-active' : ''}`}
              onClick={() => setInspectorTab('story')}
            >
              <Clapperboard size={14} />
              <span>Story</span>
              <span className="animation-count">{project.story.shots.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={inspectorTab === 'scene'}
              className={`animation-inspector__tab${inspectorTab === 'scene' ? ' is-active' : ''}`}
              onClick={() => setInspectorTab('scene')}
            >
              <Layers3 size={14} />
              <span>Scene</span>
              <span className="animation-count">{project.layers.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={inspectorTab === 'audio'}
              className={`animation-inspector__tab${inspectorTab === 'audio' ? ' is-active' : ''}`}
              onClick={() => setInspectorTab('audio')}
            >
              <Volume2 size={14} />
              <span>Audio</span>
              <span className="animation-count">{project.audioTracks.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={inspectorTab === 'render'}
              className={`animation-inspector__tab${inspectorTab === 'render' ? ' is-active' : ''}`}
              onClick={() => setInspectorTab('render')}
            >
              <Sparkles size={14} />
              <span>Render</span>
              <span className={`animation-tab-dot is-${comfyBadgeState}`} />
            </button>
          </nav>

          <div className="animation-inspector__body">
            {inspectorTab === 'story' && (
              <div className="animation-inspector__pane">
                <section className="animation-card">
                  <div className="animation-card__head">
                    <span className="animation-card__title"><Film size={14} /> Storyboard &amp; Animatic</span>
                    <button type="button" className="animation-icon-button" onClick={addShot} title="Add shot at current playhead" aria-label="Add shot">
                      <Plus size={15} />
                    </button>
                  </div>
                  <button
                    type="button"
                    className="animation-button animation-button--primary-tonal animation-render-button"
                    onClick={() => setAnimaticIndex(animaticShots.length ? 0 : -1)}
                    disabled={!animaticShots.length || animaticIndex >= 0}
                  >
                    <Play size={13} fill="currentColor" />
                    <span>{animaticIndex >= 0 ? 'Animatic playing…' : 'Preview storyboard animatic'}</span>
                  </button>
                  <p className="animation-helper-copy">Plays each shot card for its planned duration. This is a pacing review, not generated footage.</p>
                </section>

                <section className="animation-card">
                  <div className="animation-card__head">
                    <span className="animation-card__title">Story Brief</span>
                  </div>
                  <label className="animation-field">
                    <span>Logline</span>
                    <textarea value={project.story.logline} onChange={event => updateStory('logline', event.target.value)} placeholder="Who wants what, and what stands in their way?" maxLength={2000} rows={2} />
                  </label>
                  <label className="animation-field">
                    <span>Visual direction</span>
                    <textarea value={project.story.styleGuide} onChange={event => updateStory('styleGuide', event.target.value)} placeholder="Palette, lighting, materials, camera language…" maxLength={4000} rows={2} />
                  </label>
                </section>

                <section className="animation-card">
                  <div className="animation-card__head">
                    <span className="animation-card__title"><Users size={14} /> Character design bible</span>
                    <button type="button" className="animation-shot__status" onClick={addCharacter}>+ Character</button>
                  </div>
                  <div className="animation-shot-list">
                    {project.story.characters.map((character, index) => (
                      <article className="animation-shot" key={character.id}>
                        <div className="animation-shot__topline">
                          <span className="animation-count">C{index + 1}</span>
                          <input aria-label={`Character ${index + 1} name`} value={character.name || ''} onChange={event => updateCharacter(character.id, 'name', event.target.value)} />
                          <button type="button" className="animation-shot__remove" onClick={() => removeCharacter(character.id)} aria-label={`Remove character ${index + 1}`}>Remove</button>
                        </div>
                        <label className="animation-field">
                          <span>Locked design</span>
                          <textarea value={character.designLock || ''} onChange={event => updateCharacter(character.id, 'designLock', event.target.value)} placeholder="Silhouette, face, proportions, defining details" rows={2} />
                        </label>
                        <label className="animation-field">
                          <span>Palette and costume</span>
                          <input value={character.palette || ''} onChange={event => updateCharacter(character.id, 'palette', event.target.value)} placeholder="Palette; garment shapes and materials" />
                        </label>
                        <label className="animation-field">
                          <span>Reference image URL</span>
                          <input type="url" value={(character.referenceImageUrl || '').startsWith('data:') ? '' : character.referenceImageUrl || ''} onChange={event => updateCharacter(character.id, 'referenceImageUrl', event.target.value)} placeholder="https://…" />
                        </label>
                        <div className="animation-upload-row">
                          <label className="animation-upload-btn">
                            <ImagePlus size={13} />
                            <span>Import reference (max 1.5 MB)</span>
                            <input type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={event => importReferenceImage(event, dataUrl => updateCharacter(character.id, 'referenceImageUrl', dataUrl))} />
                          </label>
                          {character.referenceImageUrl && (
                            <button type="button" className="animation-reference-clear" onClick={() => updateCharacter(character.id, 'referenceImageUrl', '')}>Clear</button>
                          )}
                        </div>
                        {character.referenceImageUrl?.startsWith('data:image/') && (
                          <img className="animation-reference-thumb" src={character.referenceImageUrl} alt={`${character.name || 'Character'} reference`} />
                        )}
                        <label className="animation-field">
                          <span>Reference source / rights note</span>
                          <input value={character.referenceSource || ''} onChange={event => updateCharacter(character.id, 'referenceSource', event.target.value)} placeholder="Creator, source link, license or permission" />
                        </label>
                        <label className="animation-field">
                          <span>Voice ID (installed TTS service)</span>
                          <input value={character.voiceId || ''} onChange={event => updateCharacter(character.id, 'voiceId', event.target.value)} placeholder="Optional provider voice ID" />
                        </label>
                        <div className="animation-shot__controls">
                          <label>Speed <input type="number" min="0.5" max="2" step="0.05" value={character.voiceSpeed ?? 1} onChange={event => updateCharacter(character.id, 'voiceSpeed', Math.max(0.5, Math.min(2, Number(event.target.value) || 1)))} /></label>
                          <label>Pitch <input type="number" min="0.5" max="2" step="0.05" value={character.voicePitch ?? 1} onChange={event => updateCharacter(character.id, 'voicePitch', Math.max(0.5, Math.min(2, Number(event.target.value) || 1)))} /></label>
                        </div>
                      </article>
                    ))}
                    {!project.story.characters.length && (
                      <p className="animation-empty">Lock the cast’s visual traits and record reference sources before generating shots.</p>
                    )}
                  </div>
                </section>

                <section className="animation-card">
                  <div className="animation-card__head">
                    <span className="animation-card__title">Shot Plan ({project.story.shots.length})</span>
                    <button type="button" className="animation-shot__status" onClick={addShot}>+ Shot</button>
                  </div>
                  <div className="animation-shot-list">
                    {project.story.shots.map((shot, index) => (
                      <article className="animation-shot" key={shot.id}>
                        <div className="animation-shot__topline">
                          <span className="animation-count">{String(index + 1).padStart(2, '0')}</span>
                          <input aria-label={`Shot ${index + 1} title`} value={shot.title || ''} onChange={event => updateShot(shot.id, 'title', event.target.value)} />
                          <button
                            type="button"
                            className={`animation-shot__status is-${shot.status || 'draft'}`}
                            onClick={() => updateShot(shot.id, 'status', shot.status === 'approved' ? 'draft' : 'approved')}
                            title="Toggle shot approval"
                          >
                            {shot.status === 'approved' ? <CheckCircle2 size={11} /> : <Circle size={11} />}
                            <span>{shot.status === 'approved' ? 'Approved' : 'Draft'}</span>
                          </button>
                        </div>
                        <textarea aria-label={`Shot ${index + 1} description`} value={shot.description || ''} onChange={event => updateShot(shot.id, 'description', event.target.value)} placeholder="Beat, performance, and continuity notes" rows={2} />
                        <label className="animation-field">
                          <span>Storyboard reference image URL</span>
                          <input type="url" value={(shot.referenceImage || '').startsWith('data:') ? '' : shot.referenceImage || ''} onChange={event => updateShot(shot.id, 'referenceImage', event.target.value)} placeholder="Optional HTTPS image URL" />
                        </label>
                        <div className="animation-upload-row">
                          <label className="animation-upload-btn">
                            <ImagePlus size={13} />
                            <span>Import storyboard frame</span>
                            <input type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={event => importReferenceImage(event, dataUrl => updateShot(shot.id, 'referenceImage', dataUrl))} />
                          </label>
                          {shot.referenceImage && (
                            <button type="button" className="animation-reference-clear" onClick={() => updateShot(shot.id, 'referenceImage', '')}>Clear</button>
                          )}
                        </div>
                        {shot.referenceImage?.startsWith('data:image/') && (
                          <img className="animation-reference-thumb" src={shot.referenceImage} alt={`${shot.title || 'Shot'} storyboard`} />
                        )}
                        <div className="animation-shot__controls">
                          <label title="Shots render in ascending order-key order, back to back.">Order key <input aria-label={`Shot ${index + 1} order key`} type="number" min="0" max="9999" step="0.25" value={shot.startTime ?? 0} onChange={event => updateShot(shot.id, 'startTime', Math.max(0, Number(event.target.value) || 0))} /></label>
                          <label>Length <input type="number" min="0.25" max="120" step="0.25" value={shot.duration ?? 4} onChange={event => updateShot(shot.id, 'duration', Math.max(0.25, Number(event.target.value) || 0.25))} /></label>
                          <button type="button" className="animation-shot__remove" onClick={() => removeShot(shot.id)} aria-label={`Remove shot ${index + 1}`}>Remove</button>
                        </div>
                        {project.story.characters.length > 0 && (
                          <div className="animation-shot__cast" aria-label="Characters in shot">
                            {project.story.characters.map(character => (
                              <label key={character.id}>
                                <input type="checkbox" checked={(shot.characterIds || []).includes(character.id)} onChange={() => toggleShotCharacter(shot.id, character.id)} />
                                {character.name || 'Character'}
                              </label>
                            ))}
                          </div>
                        )}
                        <label className="animation-field"><span>Camera / action</span><input value={shot.camera || ''} onChange={event => updateShot(shot.id, 'camera', event.target.value)} placeholder="Wide dolly in; hero turns toward the light" /></label>
                        <label className="animation-field"><span>Character action</span><input value={shot.action || ''} onChange={event => updateShot(shot.id, 'action', event.target.value)} placeholder="Hesitates, then steps into the garden" /></label>
                        <label className="animation-field"><span>Continuity handoff</span><input value={shot.continuityNotes || ''} onChange={event => updateShot(shot.id, 'continuityNotes', event.target.value)} placeholder="Same costume; enter from screen left" /></label>
                        <label className="animation-field"><span>Narration</span><textarea value={shot.narration || ''} onChange={event => updateShot(shot.id, 'narration', event.target.value)} placeholder="Optional voice-over for this shot" rows={2} /></label>
                        <div className="animation-subheading">
                          <span>Character dialogue</span>
                          <button type="button" className="animation-shot__status" onClick={() => addDialogueLine(shot.id)}>Add line</button>
                        </div>
                        {(shot.dialogue || []).map((line, lineIndex) => (
                          <div className="animation-dialogue-entry" key={`${shot.id}-dialogue-${lineIndex}`}>
                            <div className="animation-dialogue-line">
                              <select aria-label={`Dialogue speaker ${lineIndex + 1}`} value={line.characterId || ''} onChange={event => updateDialogueLine(shot.id, lineIndex, { characterId: event.target.value })}>
                                {project.story.characters.map(character => <option key={character.id} value={character.id}>{character.name || 'Character'}</option>)}
                              </select>
                              <textarea aria-label={`Dialogue text ${lineIndex + 1}`} value={line.text || ''} onChange={event => updateDialogueLine(shot.id, lineIndex, { text: event.target.value })} placeholder="Spoken line…" rows={2} />
                              <button type="button" className="animation-shot__remove" onClick={() => removeDialogueLine(shot.id, lineIndex)} aria-label={`Remove dialogue line ${lineIndex + 1}`}>×</button>
                            </div>
                            <div className="animation-dialogue-audio">
                              <label>Offset <input type="number" min="0" max="120" step="0.25" value={line.startOffset || 0} onChange={event => updateDialogueLine(shot.id, lineIndex, { startOffset: Math.max(0, Number(event.target.value) || 0) })} /> sec</label>
                              <button type="button" className="animation-shot__status" onClick={() => generateDialogueAudio(shot.id, lineIndex)} disabled={!!dialogueAudioBusy}>
                                {dialogueAudioBusy === `${shot.id}:${lineIndex}` ? 'Generating voice…' : line.audioTrackId ? 'Regenerate voice' : 'Generate character voice'}
                              </button>
                              {line.audioTrackId && <span>Audio linked</span>}
                            </div>
                          </div>
                        ))}
                        <div className="animation-shot-takes">
                          <div className="animation-subheading">
                            <span>Rendered takes · {(shot.takes || []).length}</span>
                            <button
                              type="button"
                              className="animation-shot__status"
                              onClick={() => shotBusyId === shot.id ? cancelAnimationRender() : renderShotTake(shot.id)}
                              disabled={shot.status !== 'approved' || (!!activeRenderRef.current && shotBusyId !== shot.id) || productionBusy}
                            >
                              {shotBusyId === shot.id ? 'Cancel render' : 'Render take'}
                            </button>
                          </div>
                          {shot.status !== 'approved' && <small>Approve this shot to render a take.</small>}
                          {(shot.takes || []).map((take, takeIndex) => (
                            <div className="animation-shot-take" key={take.id || `${shot.id}-${takeIndex}`}>
                              <div>
                                <strong>Take {takeIndex + 1}</strong>
                                <small>{new Date(take.createdAt || Date.now()).toLocaleString()} · {take.provider || 'renderer'}{take.model ? ` · ${take.model}` : ''}{take.seed !== null && take.seed !== undefined ? ` · seed ${take.seed}` : ''}</small>
                              </div>
                              {takePreviews[take.id]
                                ? <a className="animation-take-download" href={takePreviews[take.id]} download={`${(shot.title || 'shot').replace(/[^\w-]+/g, '_')}-take-${takeIndex + 1}.mp4`}>Download</a>
                                : <button type="button" className="animation-take-download" onClick={() => previewTake(take)}>Load preview</button>}
                              {takePreviews[take.id] && <video controls preload="metadata" src={takePreviews[take.id]} />}
                              {take.warning && <small className="animation-comfy-status__warning">{take.warning}</small>}
                            </div>
                          ))}
                        </div>
                      </article>
                    ))}
                    {project.story.shots.length === 0 && (
                      <div className="animation-empty-state">
                        <strong>Start with a shot</strong>
                        <p>Break the idea into short, editable scenes. Add a beat, camera move, and duration, then preview the sequence before rendering.</p>
                        <button type="button" className="animation-button animation-button--play" onClick={addShot}>
                          <Plus size={14} /> Add your first shot
                        </button>
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    className="animation-button animation-button--export animation-render-button"
                    onClick={productionBusy ? cancelAnimationRender : renderApprovedShots}
                    disabled={!productionBusy && (!!shotBusyId || approvedShotsCount === 0)}
                  >
                    <Clapperboard size={14} />
                    <span>{productionBusy ? 'Cancel render' : `Render approved shots (${approvedShotsCount})`}</span>
                  </button>
                  {productionProgress && <p className="animation-production-status" role="status">{productionProgress}</p>}
                  {productionNote && <p className="animation-production-note">{productionNote}</p>}
                  {productionError && <p className="animation-studio__error" role="alert">{productionError}</p>}
                  {productionResults.map(result => (
                    <div className="animation-production-result" key={result.src}>
                      <span>{result.title}</span>
                      <video controls preload="metadata" src={result.src} />
                    </div>
                  ))}
                </section>
              </div>
            )}

            {inspectorTab === 'scene' && (
              <div className="animation-inspector__pane">
                <section className="animation-card">
                  <div className="animation-card__head">
                    <span className="animation-card__title"><Layers3 size={14} /> Layers ({project.layers.length})</span>
                    <div className="animation-inline-actions">
                      <button type="button" className="animation-shot__status" onClick={() => addLayer('shape')} title="Add shape layer">+ Shape</button>
                      <button type="button" className="animation-shot__status" onClick={() => addLayer('text')} title="Add text layer">+ Text</button>
                      <button type="button" className="animation-shot__status" onClick={() => requestImageLayerImport()} title="Import an image as an animated layer">+ Image</button>
                    </div>
                  </div>
                  <div className="animation-layer-bulk">
                    <button type="button" className="animation-button animation-button--ghost" onClick={() => setSelectedLayerIds(project.layers.map(l => l.id))} disabled={selectedLayerIds.length === project.layers.length} title="Select all layers"><span>Select All</span></button>
                    <button type="button" className="animation-button animation-button--ghost" onClick={() => setSelectedLayerIds([])} disabled={selectedLayerIds.length === 0} title="Select no layers"><span>Select None</span></button>
                  </div>
                  <div className="animation-layer-list">
                    {project.layers.map((layer) => (
                      <div
                        className={`animation-layer${selectedLayerIds.includes(layer.id) ? ' is-selected' : ''}`}
                        key={layer.id}
                      >
                        <button
                          type="button"
                          className="animation-layer__select"
                          onClick={(event) => {
                            if (event.ctrlKey || event.metaKey) {
                              setSelectedLayerIds(prev =>
                                prev.includes(layer.id)
                                  ? prev.filter(lid => lid !== layer.id)
                                  : [...prev, layer.id]
                              )
                            } else {
                              setSelectedLayerIds([layer.id])
                            }
                            setInspectorTab('scene')
                          }}
                          onDragStart={(event) => {
                            setDraggedLayerId(layer.id)
                            event.dataTransfer.effectAllowed = 'move'
                            event.dataTransfer.setData('text/plain', layer.id)
                          }}
                          onDragOver={(event) => {
                            event.preventDefault()
                            event.dataTransfer.dropEffect = 'move'
                          }}
                          onDragEnter={(event) => {
                            event.preventDefault()
                            const index = project.layers.findIndex(l => l.id === layer.id)
                            setDragOverIndex(index)
                          }}
                          onDragLeave={() => setDragOverIndex(null)}
                          onDrop={(event) => {
                            event.preventDefault()
                            setDragOverIndex(null)
                            if (!draggedLayerId || draggedLayerId === layer.id) return
                            setProject(prev => {
                              const layers = [...prev.layers]
                              const fromIndex = layers.findIndex(l => l.id === draggedLayerId)
                              const toIndex = layers.findIndex(l => l.id === layer.id)
                              if (fromIndex === -1 || toIndex === -1) return prev
                              const [moved] = layers.splice(fromIndex, 1)
                              layers.splice(toIndex, 0, moved)
                              layers.forEach((l, i) => { l.zIndex = i })
                              return { ...prev, layers, updatedAt: Date.now() }
                            })
                            setDraggedLayerId(null)
                          }}
                        >
                          <span className="animation-layer__swatch" style={{ background: layer.color }} />
                          {editingLayerId === layer.id ? (
                            <input
                              className="animation-layer__name input"
                              autoFocus
                              value={editingLayerName}
                              onChange={event => setEditingLayerName(event.target.value)}
                              onBlur={commitLayerRename}
                              onKeyDown={event => {
                                if (event.key === 'Enter') commitLayerRename()
                                if (event.key === 'Escape') cancelLayerRename()
                              }}
                            />
                          ) : (
                            <span
                              className="animation-layer__name"
                              onDoubleClick={() => beginLayerRename(layer.id)}
                              title="Double-click to rename"
                            >
                              {layer.name}
                            </span>
                          )}
                          <span className="animation-layer__type">{layer.type}</span>
                        </button>
                        <div className="animation-layer__toggles">
                          <button
                            type="button"
                            className="animation-layer__mini-btn"
                            onClick={() => updateLayer(layer.id, { visible: !layer.visible })}
                            title={layer.visible ? 'Hide layer' : 'Show layer'}
                            aria-label={layer.visible ? `Hide ${layer.name}` : `Show ${layer.name}`}
                          >
                            {layer.visible ? <Eye size={13} /> : <EyeOff size={13} />}
                          </button>
                          <button
                            type="button"
                            className="animation-layer__mini-btn"
                            onClick={() => updateLayer(layer.id, { locked: !layer.locked })}
                            title={layer.locked ? 'Unlock layer' : 'Lock layer'}
                            aria-label={layer.locked ? `Unlock ${layer.name}` : `Lock ${layer.name}`}
                          >
                            {layer.locked ? <Lock size={13} /> : <Unlock size={13} />}
                          </button>
                          <button
                            type="button"
                            className="animation-layer__mini-btn animation-layer__mini-btn--danger"
                            onClick={() => duplicateLayer(layer.id)}
                            title={`Duplicate ${layer.name}`}
                            aria-label={`Duplicate ${layer.name}`}
                          >
                            <Copy size={13} />
                          </button>
                        </div>
                      </div>
                    ))}
                    {draggedLayerId && dragOverIndex !== null && (
                      <div className="animation-layer-drop-indicator" />
                    )}
                    {project.layers.length === 0 && <p className="animation-empty">Add a shape, text, or image layer to start building this scene.</p>}
                  </div>
                </section>

                <section className="animation-card">
                  <div className="animation-card__head">
                    <span className="animation-card__title">Properties</span>
                    {selectedLayer && (
                      <span className="animation-stage-badge">{selectedLayer.type}</span>
                    )}
                  </div>
                  {selectedLayer ? (
                    <div className="animation-properties">
                      <div className="animation-collapsible is-open">
                        <div className="animation-collapsible__head">
                          <span>Layer basics</span>
                          <span className="animation-collapsible__head__chevron">▼</span>
                        </div>
                        <div className="animation-collapsible__body">
                          <label className="animation-field">
                            <span>Name</span>
                            <input value={selectedLayer.name} onChange={(event) => updateLayer(selectedLayer.id, { name: event.target.value })} />
                          </label>

                          {selectedLayer.type === 'image' && (
                            <div className="animation-field">
                              <span>Image source</span>
                              <button type="button" className="animation-button animation-button--ghost" onClick={() => requestImageLayerImport(selectedLayer.id)}>
                                <ImagePlus size={13} /><span>Replace image</span>
                              </button>
                            </div>
                          )}

                          {selectedLayer.type === 'shape' && (
                            <div className="animation-field">
                              <span>Geometry</span>
                              <div className="animation-segmented">
                                {['rect', 'circle', 'triangle'].map(shape => (
                                  <button
                                    type="button"
                                    key={shape}
                                    className={selectedLayer.shapeType === shape || (!selectedLayer.shapeType && shape === 'rect') ? 'is-active' : ''}
                                    onClick={() => updateLayer(selectedLayer.id, { shapeType: shape })}
                                  >
                                    {shape === 'rect' ? 'Rect' : shape === 'circle' ? 'Circle' : 'Triangle'}
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}

                          {selectedLayer.type === 'text' && (
                            <div className="animation-grid-2">
                              <label className="animation-field">
                                <span>Text content</span>
                                <input value={selectedLayer.textContent || ''} onChange={(event) => updateLayer(selectedLayer.id, { textContent: event.target.value })} />
                              </label>
                              <label className="animation-field">
                                <span>Font size</span>
                                <input type="number" min="12" max="240" value={selectedLayer.fontSize || 48} onChange={(event) => updateLayer(selectedLayer.id, { fontSize: Math.max(12, Math.min(240, Number(event.target.value) || 48)) })} />
                              </label>
                            </div>
                          )}

                          <div className="animation-grid-2">
                            <label className="animation-field">
                              <span>Fill color <b>{selectedLayer.color || '#ff6b35'}</b></span>
                              <input className="animation-field__color" type="color" value={selectedLayer.color || '#ff6b35'} onChange={(event) => updateLayer(selectedLayer.id, { color: event.target.value })} />
                            </label>
                            <label className="animation-field">
                              <span>Opacity <b>{Math.round((selectedLayer.opacity ?? 1) * 100)}%</b></span>
                              <input type="range" min="0" max="1" step="0.05" value={selectedLayer.opacity ?? 1} onChange={(event) => updateLayer(selectedLayer.id, { opacity: Number(event.target.value) })} />
                            </label>
                          </div>

                          <div className="animation-grid-2">
                            <label className="animation-field">
                              <span>Start (s)</span>
                              <input type="number" min="0" max={project.duration} step="0.25" value={selectedLayer.startTime ?? 0} onChange={(event) => updateLayer(selectedLayer.id, { startTime: Math.max(0, Math.min(project.duration, Number(event.target.value) || 0)) })} />
                            </label>
                            <label className="animation-field">
                              <span>End (s)</span>
                              <input type="number" min="0.25" max={project.duration} step="0.25" value={selectedLayer.endTime ?? project.duration} onChange={(event) => updateLayer(selectedLayer.id, { endTime: Math.max(0.25, Math.min(project.duration, Number(event.target.value) || project.duration)) })} />
                            </label>
                          </div>
                        </div>
                      </div>

                      {activeLayerTransform && (
                        <div className="animation-collapsible is-open">
                          <div className="animation-collapsible__head">
                            <span>Transform @ {formatTime(currentTime, true)}</span>
                            <button
                              type="button"
                              className="animation-shot__status"
                              onClick={() => upsertKeyframeAtTime(selectedLayer.id)}
                            >
                              <Diamond size={11} />
                              <span>{activeLayerTransform.matchedKf ? 'Update KF' : 'Add KF'}</span>
                            </button>
                            <span className="animation-collapsible__head__chevron">▼</span>
                          </div>
                          <div className="animation-collapsible__body">
                          <div className="animation-grid-2">
                            <label className="animation-field">
                              <span>X (px)</span>
                              <input type="number" step="5" value={activeLayerTransform.x} onChange={e => upsertKeyframeAtTime(selectedLayer.id, { x: Number(e.target.value) || 0 })} />
                            </label>
                            <label className="animation-field">
                              <span>Y (px)</span>
                              <input type="number" step="5" value={activeLayerTransform.y} onChange={e => upsertKeyframeAtTime(selectedLayer.id, { y: Number(e.target.value) || 0 })} />
                            </label>
                            <label className="animation-field">
                              <span>Scale</span>
                              <input type="number" min="0.1" max="10" step="0.1" value={activeLayerTransform.scale} onChange={e => upsertKeyframeAtTime(selectedLayer.id, { scale: Math.max(0.1, Number(e.target.value) || 1) })} />
                            </label>
                            <label className="animation-field">
                              <span>Rotation (°)</span>
                              <input type="number" step="5" value={activeLayerTransform.rotation} onChange={e => upsertKeyframeAtTime(selectedLayer.id, { rotation: Number(e.target.value) || 0 })} />
                            </label>
                          </div>
                          <label className="animation-field">
                            <span>Easing</span>
                            <select value={activeLayerTransform.easing} onChange={e => upsertKeyframeAtTime(selectedLayer.id, { easing: e.target.value })}>
                              <option value="easeInOut">Ease In-Out</option>
                              <option value="easeIn">Ease In</option>
                              <option value="easeOut">Ease Out</option>
                              <option value="linear">Linear</option>
                              <option value="bounce">Bounce</option>
                            </select>
                          </label>

                          {selectedLayer.keyframes.length > 0 && (
                            <div className="animation-kf-chips">
                              {selectedLayer.keyframes.map((kf) => (
                                <span key={kf.time} className={`animation-kf-chip${Math.abs(kf.time - activeLayerTransform.relTime) < 0.08 ? ' is-active' : ''}`}>
                                  <button type="button" onClick={() => seekProject((Number(selectedLayer.startTime) || 0) + kf.time)}>
                                    {kf.time.toFixed(1)}s
                                  </button>
                                  {selectedLayer.keyframes.length > 1 && (
                                    <button type="button" className="animation-kf-chip__del" onClick={() => removeLayerKeyframe(selectedLayer.id, kf.time)} aria-label={`Remove keyframe at ${kf.time}s`}>×</button>
                                  )}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                        </div>
                      )}

                      <button type="button" className="animation-remove-layer" onClick={() => removeLayer(selectedLayer.id)}>
                        <Trash2 size={13} />
                        <span>Remove selected layer</span>
                      </button>
                    </div>
                  ) : (
                    <p className="animation-empty">Select a layer above to edit geometry, transform keyframes, color, and opacity.</p>
                  )}
                </section>

                <section className="animation-card">
                  <div className="animation-card__head">
                    <span className="animation-card__title">Stage Backdrop</span>
                  </div>
                  <label className="animation-field">
                    <span>Canvas background <b>{project.backgroundColor || '#0f172a'}</b></span>
                    <input
                      className="animation-field__color"
                      type="color"
                      value={project.backgroundColor || '#0f172a'}
                      onChange={(event) => setProject(previous => ({ ...previous, backgroundColor: event.target.value, updatedAt: Date.now() }))}
                    />
                  </label>
                </section>
              </div>
            )}

            {inspectorTab === 'audio' && (
              <div className="animation-inspector__pane">
                <section className="animation-card">
                  <div className="animation-card__head">
                    <span className="animation-card__title"><Sparkles size={14} /> AI Audio Generator</span>
                  </div>
                  <div className="animation-segmented">
                    <button type="button" className={audioMode === 'tts' ? 'is-active' : ''} onClick={() => setAudioMode('tts')}>
                      Text-to-Speech
                    </button>
                    <button type="button" className={audioMode === 'music' ? 'is-active' : ''} onClick={() => setAudioMode('music')}>
                      Music
                    </button>
                  </div>
                  <label className="animation-field">
                    <span>{audioMode === 'tts' ? 'Narration / dialogue script' : 'Music style / mood prompt'}</span>
                    {audioMode === 'tts' ? (
                      <textarea
                        value={audioText}
                        onChange={(event) => setAudioText(event.target.value)}
                        placeholder="Narration / dialogue text…"
                        rows={3}
                        disabled={audioBusy || animationBusy}
                      />
                    ) : (
                      <textarea
                        value={audioPrompt}
                        onChange={(event) => setAudioPrompt(event.target.value)}
                        placeholder="Music style / mood prompt…"
                        rows={3}
                        disabled={audioBusy || animationBusy}
                      />
                    )}
                  </label>
                  <button
                    type="button"
                    className={`animation-button animation-button--primary-tonal animation-render-button${audioBusy ? ' animation-button--busy' : ''}`}
                    onClick={handleGenerateAudio}
                    disabled={audioBusy || animationBusy}
                  >
                    <Music size={14} />
                    <span>{audioBusy ? 'Generating audio…' : 'Generate Audio'}</span>
                  </button>
                  {audioResult?.filename && (
                    <p className="animation-audio-generated">Added to tracks: {audioResult.filename}</p>
                  )}
                </section>

                <AudioRecorder
                  onAudioRecorded={src => addAudioTrack(src, { name: 'Voice recording', role: 'dialogue', startTime: currentTime })}
                  onClear={() => removeAudioTrack(project.audioTracks.at(-1)?.id)}
                  track={project.audioTracks.at(-1)}
                />

                <div className="animation-audio-import">
                  <button type="button" className="animation-button animation-render-button" onClick={() => audioImportRef.current?.click()}>
                    <FileUp size={14} /> <span>Import sound file (WAV, MP3, OGG, M4A)</span>
                  </button>
                  <input ref={audioImportRef} type="file" accept="audio/*,.wav,.mp3,.ogg,.m4a,.flac" onChange={importAudioFile} hidden />
                </div>

                {project.audioTracks.map((track, index) => (
                  <section className="animation-track-editor" key={track.id} aria-label={`Audio track ${index + 1}`}>
                    <div className="animation-track-editor__top">
                      <input aria-label={`Audio track ${index + 1} name`} value={track.name || ''} onChange={event => updateAudioTrack(track.id, { name: event.target.value })} />
                      <button type="button" className="animation-shot__remove" onClick={() => removeAudioTrack(track.id)}>Remove</button>
                    </div>
                    {track.src && (
                      <audio
                        ref={element => {
                          if (element) audioElementsRef.current.set(track.id, element)
                          else audioElementsRef.current.delete(track.id)
                        }}
                        controls
                        preload="metadata"
                        src={track.src}
                        aria-label={`Preview ${track.name || `audio track ${index + 1}`}`}
                      />
                    )}
                    {track.characterId && (
                      <small className="animation-audio-association">
                        Voice: {project.story.characters.find(character => character.id === track.characterId)?.name || 'Removed character'}
                        {track.shotId ? ` · ${project.story.shots.find(shot => shot.id === track.shotId)?.title || 'Shot'}` : ''}
                      </small>
                    )}
                    <label>
                      Role
                      <select value={track.role || 'music'} onChange={event => updateAudioTrack(track.id, { role: event.target.value })}>
                        <option value="music">Music (duck under dialogue)</option>
                        <option value="dialogue">Dialogue</option>
                        <option value="effects">Effects</option>
                        <option value="ambience">Ambience</option>
                      </select>
                    </label>
                    <label>
                      Start (s)
                      <input type="number" min="0" max={project.duration} step="0.25" value={track.startTime || 0} onChange={event => updateAudioTrack(track.id, { startTime: Math.max(0, Number(event.target.value) || 0) })} />
                    </label>
                    <label>
                      Gain <b>{Math.round((track.volume ?? 1) * 100)}%</b>
                      <input type="range" min="0" max="2" step="0.05" value={track.volume ?? 1} onChange={event => updateAudioTrack(track.id, { volume: Number(event.target.value) })} />
                    </label>
                    {(track.role === 'music' || track.role === 'ambience') && (
                      <label className="animation-audio-loop">
                        <span>Loop through full animation</span>
                        <input type="checkbox" checked={!!track.loop} onChange={event => updateAudioTrack(track.id, { loop: event.target.checked })} />
                      </label>
                    )}
                    <div className="animation-shot__controls">
                      <label>Fade in <input type="number" min="0" max="60" step="0.5" value={track.fadeIn || 0} onChange={event => updateAudioTrack(track.id, { fadeIn: Math.max(0, Number(event.target.value) || 0) })} /></label>
                      <label>Fade out <input type="number" min="0" max="60" step="0.5" value={track.fadeOut || 0} onChange={event => updateAudioTrack(track.id, { fadeOut: Math.max(0, Number(event.target.value) || 0) })} /></label>
                    </div>
                  </section>
                ))}

                <label className="animation-track-editor animation-music-prompt">
                  <span>Generated soundtrack direction</span>
                  <textarea value={musicPrompt} onChange={event => setMusicPrompt(event.target.value)} placeholder="Optional local MusicGen prompt: orchestral wonder, warm strings, gentle percussion…" rows={3} maxLength={2000} />
                  <small>Generated as a short cue and can loop across a long animation. Audio previews follow project playback.</small>
                </label>
              </div>
            )}

            {inspectorTab === 'render' && (
              <div className="animation-inspector__pane">
                <section className={`animation-comfy-status${builtinDiffusion?.running ? ' is-ready' : ''}`} aria-live="polite">
                  <div className="animation-comfy-status__top">
                    <strong><Cpu size={14} /> Yogatik Local Engine</strong>
                    <button type="button" className="animation-shot__status" onClick={refreshComfyReadiness} disabled={comfyChecking}>
                      <RefreshCw size={11} className={comfyChecking ? 'is-spinning' : ''} />
                      <span>{comfyChecking ? 'Checking…' : 'Refresh'}</span>
                    </button>
                  </div>
                  {comfyReady?.desktop
                    ? <p>{builtinDiffusion?.running
                      ? `Worker responding at 127.0.0.1:${builtinDiffusion.port || 7865}.`
                      : builtinDiffusion?.runtimeReady
                        ? 'Runtime installed; the local worker is stopped.'
                        : 'Built-in runtime is not installed on this desktop.'}</p>
                    : <p>Local rendering runs in Yogatik Desktop. This browser can edit and preview projects; use the desktop app for local video generation.</p>}
                  {comfyReady?.desktop && builtinDiffusion?.runtimeReady && !builtinDiffusion?.running && (
                    <button type="button" className="animation-comfy-status__connect" onClick={startBuiltinDiffusion} disabled={comfyActionBusy || comfyChecking}>
                      {comfyActionBusy ? 'Starting…' : 'Start Yogatik Local Engine'}
                    </button>
                  )}
                  {comfyReady?.desktop && !builtinDiffusion?.runtimeReady && (
                    <p>Install the built-in runtime and a temporal model from Settings → Providers &amp; Keys. ComfyUI remains an optional local backend.</p>
                  )}
                    {comfyReady?.desktop && comfyReady.running && !videoDiffusionWeights.length && !svdWeights.length && (
                      <p className="animation-comfy-status__warning">No temporal video model weights are installed. Install a compatible model (Wan, Hunyuan, SVD) in ComfyUI and refresh.</p>
                    )}
                  {comfyuiStatus?.running
                    ? <p>ComfyUI server is connected on port {comfyuiStatus.port || 8188}.</p>
                    : comfyuiStatus?.installed
                      ? <p>ComfyUI is installed but not running. Start it below.</p>
                    : <p>ComfyUI is not installed or reachable. Install ComfyUI, point Yogatik at it from Settings → Providers & Keys, then start it below.</p>}
                  {comfyReady?.desktop && !comfyuiStatus?.running && (
                    <button type="button" className="animation-comfy-status__connect" onClick={connectOrStartComfy} disabled={comfyActionBusy || comfyChecking}>
                      {comfyActionBusy ? 'Connecting…' : comfyuiStatus?.installed ? 'Start ComfyUI' : 'Choose ComfyUI folder'}
                    </button>
                  )}
                  {videoModelNames.length > 0 && (
                    <p>Installed video components: {videoModelNames.slice(0, 5).join(', ')}{videoModelNames.length > 5 ? ` +${videoModelNames.length - 5} more` : ''}</p>
                  )}
                  {comfyuiStatus?.running && (
                    <p>Image checkpoints: {imageCheckpoints.length ? imageCheckpoints.join(', ') : 'none detected'}.</p>
                  )}
                  {comfyuiStatus?.running && (
                    <p>Temporal video weights: {[...videoDiffusionWeights, ...svdWeights].length ? [...videoDiffusionWeights, ...svdWeights].join(', ') : 'none installed'}.</p>
                  )}
                  {comfyRuntime?.gpu && (
                    <p>Hardware: {comfyRuntime.gpu}{vramTotalGB ? ` · ${vramTotalGB} GB VRAM` : ''}{ramTotalGB ? ` · ${ramFreeGB || 'unknown'} / ${ramTotalGB} GB system RAM free/total` : ''}.</p>
                  )}
                  {comfyReady?.desktop && !builtinVideoModels.length && !comfyVideoModels.length && !svdWeights.length && (
                    <p className="animation-comfy-status__warning">No temporal model is detected. Install an AnimateDiff or SVD model for generated motion; without one, Yogatik can only animate a still with canvas movement.</p>
                  )}
                  {comfyReady?.desktop && comfyReady.running && vramTotalGB && Number(vramTotalGB) < 8 && (
                    <p className="animation-comfy-status__warning">This GPU is below Wan 2.1 1.3B’s published 8.19 GB VRAM requirement. CPU text-encoder offload and smaller clips can help, but will be slower.</p>
                  )}
                  {videoModelCaps && (
                    <p>Workflow support: {[
                      videoModelCaps.hasHunyuanLatent && 'Hunyuan',
                      videoModelCaps.hasHunyuan15Latent && 'Hunyuan 1.5',
                      videoModelCaps.hasVideoSave && 'video output',
                      videoModelCaps.hasClipVisionEncode && 'reference-image conditioning',
                    ].filter(Boolean).join(' · ') || 'No recognized text-to-video workflow nodes detected.'}</p>
                  )}
                  {comfyReady?.runtime_error && <p className="animation-comfy-status__warning">{comfyReady.runtime_error}</p>}
                  {comfyReady?.capabilities_error && <p className="animation-comfy-status__warning">Model check: {comfyReady.capabilities_error}</p>}
                </section>

                <section className="animation-card">
                  <div className="animation-card__head">
                    <span className="animation-card__title"><Sparkles size={14} /> Video + Audio</span>
                    <span className="animation-stage-badge">{audioMode === 'tts' ? 'TTS' : 'Music'}</span>
                  </div>
                  <label className="animation-field">
                    <span>Video provider for this render</span>
                    <select value={motionProvider} onChange={event => { setMotionProvider(event.target.value); setLocalMotionModel('') }} disabled={animationBusy || productionBusy}>
                      <option value="auto">Auto · Yogatik Local → ComfyUI</option>
                      <option value="builtin">Yogatik Local Diffusion only</option>
                      <option value="comfy">ComfyUI only · optional local engine</option>
                      <option value="slki">ComfyUI still-frame interpolation (low VRAM)</option>
                    </select>
                    <small>{motionProvider === 'builtin'
                      ? 'Use Yogatik’s built-in PyTorch engine for local AnimateDiff, Wan, and SVD models. Install the runtime and model in Settings → Providers & Keys.'
                      : motionProvider === 'comfy'
                        ? 'Use ComfyUI only. The selected workflow and model stay on your machine; start ComfyUI from this tab before rendering.'
                        : motionProvider === 'slki'
                          ? 'Uses ComfyUI image diffusion for sparse still frames, then interpolates with FFmpeg. Low VRAM use, but this is not temporal video generation and may cause morphing or flicker.'
                          : 'Auto prefers available Yogatik Local Diffusion temporal models, then ComfyUI. If no temporal model is ready, the result clearly reports any still-image fallback.'}</small>
                    <button type="button" className="animation-info-toggle" onClick={event => event.stopPropagation()} title="More about providers">
                      <span>ℹ</span>
                    </button>
                    <div className="animation-provider-help">
                      Yogatik Local Diffusion supports built-in AnimateDiff, Wan, and SVD pipelines. ComfyUI adds workflow, LoRA, and ControlNet support. Auto uses whichever compatible local engine is ready.
                    </div>
                  </label>
                  <label className="animation-field">
                    <span>Local video model</span>
                    <select value={localMotionModel} onChange={event => setLocalMotionModel(event.target.value)} disabled={animationBusy || productionBusy}>
                      <option value="">Auto-detect installed model</option>
                      {localMotionModelOptions.map(model => <option key={model.value} value={model.value}>{model.label}</option>)}
                    </select>
                    <small>Model choice applies to this render. Leave Auto-detect to let Yogatik choose a compatible installed model.</small>
                  </label>
                  <p className="animation-helper-copy">
                    Uses your story logline or visual direction ({project.width}×{project.height}, {project.fps} fps, {project.duration}s) together with the {audioMode === 'tts' ? 'TTS narration' : 'music'} prompt.
                  </p>
                  <button
                    type="button"
                    className={`animation-button animation-button--export animation-render-button${animationBusy ? ' animation-button--busy' : ''}`}
                    onClick={handleGenerateAnimation}
                    disabled={animationBusy || audioBusy}
                  >
                    <Sparkles size={14} />
                    <span>{animationBusy ? 'Rendering Animation…' : 'Generate Video + Audio'}</span>
                  </button>
                  {animationResult?.video_url && (
                    <div className="animation-production-result">
                      <span>Generated animation</span>
                      <video controls preload="metadata" src={animationResult.video_url} />
                    </div>
                  )}
                  {animationResult && productionProgress && <p className="animation-production-status" role="status">{productionProgress}</p>}
                  {animationResult && productionNote && <p className="animation-production-note">{productionNote}</p>}
                </section>

                <section className="animation-card">
                  <div className="animation-card__head">
                    <span className="animation-card__title"><Sparkles size={14} /> Batch Generate (ComfyUI)</span>
                    <span className="animation-count">{approvedShotsCount}/{project.story.shots.length}</span>
                  </div>
                  <p className="animation-helper-copy">
                    Generate motion clips for all approved shots in parallel via ComfyUI. Each clip uses the shot's motion prompt.
                  </p>
                  <button
                    type="button"
                    className="animation-button animation-button--primary-tonal animation-render-button"
                    onClick={productionBusy ? cancelAnimationRender : batchGenerateShots}
                    disabled={!productionBusy && (!!shotBusyId || approvedShotsCount === 0 || !comfyReady?.running)}
                  >
                    <Sparkles size={14} />
                    <span>{productionBusy ? 'Cancel batch' : `Batch generate ${approvedShotsCount} shots`}</span>
                  </button>
                  {productionProgress && <p className="animation-production-status" role="status">{productionProgress}</p>}
                  {productionNote && <p className="animation-production-note">{productionNote}</p>}
                  {productionError && <p className="animation-studio__error" role="alert">{productionError}</p>}
                  {productionResults.map(result => (
                    <div className="animation-production-result" key={result.src}>
                      <span>{result.title}</span>
                      <video controls preload="metadata" src={result.src} />
                    </div>
                  ))}
                </section>

                <section className="animation-card">
                  <div className="animation-card__head">
                    <span className="animation-card__title"><Clapperboard size={14} /> Batch Shot Render</span>
                    <span className="animation-count">{approvedShotsCount}/{project.story.shots.length}</span>
                  </div>
                  <p className="animation-helper-copy">
                    Approve shots in the Story tab, then render the full sequence with character continuity and soundtrack mixing.
                  </p>
                  <button
                    type="button"
                    className="animation-button animation-button--export animation-render-button"
                    onClick={productionBusy ? cancelAnimationRender : renderApprovedShots}
                    disabled={!productionBusy && (!!shotBusyId || approvedShotsCount === 0)}
                  >
                    <Clapperboard size={14} />
                    <span>{productionBusy ? 'Cancel render' : `Render approved shots (${approvedShotsCount})`}</span>
                  </button>
                  {productionProgress && <p className="animation-production-status" role="status">{productionProgress}</p>}
                  {productionNote && <p className="animation-production-note">{productionNote}</p>}
                  {productionError && <p className="animation-studio__error" role="alert">{productionError}</p>}
                  {productionResults.map(result => (
                    <div className="animation-production-result" key={result.src}>
                      <span>{result.title}</span>
                      <video controls preload="metadata" src={result.src} />
                    </div>
                  ))}
                </section>
              </div>
            )}
          </div>
        </aside>
      </main>

      <footer className="animation-studio__footer">
        <span className="animation-footer-selection">
          {selectedLayer
            ? `Editing ${selectedLayer.name} · ${selectedLayer.keyframes.length} keyframe${selectedLayer.keyframes.length === 1 ? '' : 's'}`
            : 'No layer selected'}
        </span>
        {error
          ? <span className="animation-studio__error" role="alert">{error}</span>
          : <span className="animation-footer-hints">Space Play/Pause · ← → Frame step · Shift+S Snap · Click timeline row for keyframes · Ctrl+Z Undo · Esc Close</span>}
      </footer>

      <section className="animation-toasts" aria-label="Notifications">
        {toasts.map(toast => (
          <Toast key={toast.id} toast={toast} onDismiss={() => setToasts(prev => prev.filter(t => t.id !== toast.id))} />
        ))}
      </section>

      {showShortcuts && (
        <section className="animation-shortcuts" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" onClick={(e) => e.stopPropagation()}>
          <div className="animation-shortcuts__header">
            <span className="animation-shortcuts__title">Keyboard Shortcuts</span>
            <button type="button" className="animation-shortcuts__close" onClick={() => setShowShortcuts(false)} aria-label="Close shortcuts panel">
              <X size={16} strokeWidth={2} />
            </button>
          </div>
          <div className="animation-shortcuts__body">
            <div className="animation-shortcuts__group">
              <div className="animation-shortcuts__group-title">Playback</div>
              <div className="animation-shortcut">
                <span className="animation-shortcut__label">Play / Pause</span>
                <span className="animation-shortcut__keys"><span className="animation-shortcut__key">Space</span></span>
              </div>
              <div className="animation-shortcut">
                <span className="animation-shortcut__label">Stop</span>
                <span className="animation-shortcut__keys"><span className="animation-shortcut__key">S</span></span>
              </div>
              <div className="animation-shortcut">
                <span className="animation-shortcut__label">Previous Frame</span>
                <span className="animation-shortcut__keys"><span className="animation-shortcut__key">←</span></span>
              </div>
              <div className="animation-shortcut">
                <span className="animation-shortcut__label">Next Frame</span>
                <span className="animation-shortcut__keys"><span className="animation-shortcut__key">→</span></span>
              </div>
              <div className="animation-shortcut">
                <span className="animation-shortcut__label">Jump to Start</span>
                <span className="animation-shortcut__keys"><span className="animation-shortcut__key">Home</span></span>
              </div>
              <div className="animation-shortcut">
                <span className="animation-shortcut__label">Toggle Loop</span>
                <span className="animation-shortcut__keys"><span className="animation-shortcut__key">L</span></span>
              </div>
            </div>

            <div className="animation-shortcuts__group">
              <div className="animation-shortcuts__group-title">Layers</div>
              <div className="animation-shortcut">
                <span className="animation-shortcut__label">Add Shape Layer</span>
                <span className="animation-shortcut__keys"><span className="animation-shortcut__key">+</span> <span className="animation-shortcut__key">S</span></span>
              </div>
              <div className="animation-shortcut">
                <span className="animation-shortcut__label">Add Text Layer</span>
                <span className="animation-shortcut__keys"><span className="animation-shortcut__key">+</span> <span className="animation-shortcut__key">T</span></span>
              </div>
              <div className="animation-shortcut">
                <span className="animation-shortcut__label">Add Keyframe at Playhead</span>
                <span className="animation-shortcut__keys"><span className="animation-shortcut__key">K</span></span>
              </div>
              <div className="animation-shortcut">
                <span className="animation-shortcut__label">Duplicate Layer</span>
                <span className="animation-shortcut__keys"><span className="animation-shortcut__key">Ctrl</span> <span className="animation-shortcut__key">D</span></span>
              </div>
              <div className="animation-shortcut">
                <span className="animation-shortcut__label">Remove Selected Layer</span>
                <span className="animation-shortcut__keys"><span className="animation-shortcut__key">Delete</span></span>
              </div>
              <div className="animation-shortcut">
                <span className="animation-shortcut__label">Multi-select Layer</span>
                <span className="animation-shortcut__keys"><span className="animation-shortcut__key">Ctrl</span> <span className="animation-shortcut__key">Click</span></span>
              </div>
            </div>

            <div className="animation-shortcuts__group">
              <div className="animation-shortcuts__group-title">View</div>
              <div className="animation-shortcut">
                <span className="animation-shortcut__label">Toggle Fullscreen Canvas</span>
                <span className="animation-shortcut__keys"><span className="animation-shortcut__key">F</span></span>
              </div>
              <div className="animation-shortcut">
                <span className="animation-shortcut__label">Show Shortcuts Panel</span>
                <span className="animation-shortcut__keys"><span className="animation-shortcut__key">?</span></span>
              </div>
              <div className="animation-shortcut">
                <span className="animation-shortcut__label">Close Animation Tab</span>
                <span className="animation-shortcut__keys"><span className="animation-shortcut__key">Esc</span></span>
              </div>
              <div className="animation-shortcut">
                <span className="animation-shortcut__label">Undo</span>
                <span className="animation-shortcut__keys"><span className="animation-shortcut__key">Ctrl</span> <span className="animation-shortcut__key">Z</span></span>
              </div>
              <div className="animation-shortcut">
                <span className="animation-shortcut__label">Redo</span>
                <span className="animation-shortcut__keys"><span className="animation-shortcut__key">Ctrl</span> <span className="animation-shortcut__key">Y</span></span>
              </div>
            </div>

            <div className="animation-shortcuts__group">
              <div className="animation-shortcuts__group-title">Timeline</div>
              <div className="animation-shortcut">
                <span className="animation-shortcut__label">Zoom In / Out</span>
                <span className="animation-shortcut__keys"><span className="animation-shortcut__key">+</span> / <span className="animation-shortcut__key">-</span></span>
              </div>
              <div className="animation-shortcut">
                <span className="animation-shortcut__label">Fit to Window</span>
                <span className="animation-shortcut__keys"><span className="animation-shortcut__key">0</span></span>
              </div>
              <div className="animation-shortcut">
                <span className="animation-shortcut__label">Toggle Snap</span>
                <span className="animation-shortcut__keys"><span className="animation-shortcut__key">Shift</span> <span className="animation-shortcut__key">S</span></span>
              </div>
            </div>
          </div>
          <div className="animation-shortcuts__footer">
            Hold <span className="animation-shortcut__key">Ctrl</span> / <span className="animation-shortcut__key">Cmd</span> + click layers to multi-select · Drag layers to reorder
          </div>
        </section>
      )}
    </section>
  )
}
