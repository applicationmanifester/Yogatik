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
  History,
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
import { getActiveModel, getActiveProvider, getModels as getProviderCatalog } from '../api'
import { getSetting } from '../db'
import { buildProductionRenderArgs } from './productionBrief'
import { generateAnimationFromLLM } from './LLMAnimator'
import { generateStoryboardFromLLM, STORY_REVIEW_ROLES } from './storyDirector'
import { getProviders } from '../llm'
import { listAnimationProjects, listAnimationProjectVersions, loadAnimationProject, loadAnimationProjectVersion, loadLastAnimationProject, saveAnimationProject, saveAnimationProjectVersion } from './projectStorage'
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
    reader.onerror = () => reject(new Error('Could not read this media file.'))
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

export default function AnimationStudio({ onClose, onExportComplete, onOpenVideoStudio, onManageProviders, initialProvider = '', initialModel = '', providerCatalog = null }) {
  const [initialProject] = useState(() => makeStarterProject())
  const [project, setProject] = useState(initialProject)
  const [, setHistoryRevision] = useState(0)
  const [projectLibrary, setProjectLibrary] = useState([])
  const [projectVersions, setProjectVersions] = useState([])
  const [selectedVersionId, setSelectedVersionId] = useState('')
  const [versionBusy, setVersionBusy] = useState(false)
  const [bundleBusy, setBundleBusy] = useState(false)
  const [storageReady, setStorageReady] = useState(false)
  const [inspectorTab, setInspectorTab] = useState('story') // 'story' | 'scene' | 'audio' | 'render' | 'assets'
  const [workflowStep, setWorkflowStep] = useState('plan')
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
  const [storyboardBusy, setStoryboardBusy] = useState(false)
  const [imageBusyId, setImageBusyId] = useState('')
  const [storyFootagePreviews, setStoryFootagePreviews] = useState({})
  const storyFootageUrlsRef = useRef(new Set())
  const [assetPreviews, setAssetPreviews] = useState({})
  const assetPreviewUrlsRef = useRef(new Set())
  const [musicPrompt, setMusicPrompt] = useState('')
  const [audioMode, setAudioMode] = useState('tts') // 'tts' | 'music'
  const [audioText, setAudioText] = useState('')
  const [audioPrompt, setAudioPrompt] = useState('')
  const [audioBusy, setAudioBusy] = useState(false)
  const [audioResult, setAudioResult] = useState(null)
  const [motionProvider, setMotionProvider] = useState('online-llm')
  const [onlineProviderCatalog, setOnlineProviderCatalog] = useState(providerCatalog || {})
  const [onlineLlmProvider, setOnlineLlmProvider] = useState(initialProvider || 'nvidia')
  const [onlineLlmModel, setOnlineLlmModel] = useState(initialModel || '')
  const [providerSelectionReady, setProviderSelectionReady] = useState(Boolean(initialProvider))
  const [providerCatalogBusy, setProviderCatalogBusy] = useState(false)
  const [storyReviewers, setStoryReviewers] = useState([])
  const [storyReviewerCandidate, setStoryReviewerCandidate] = useState('')
  const [cloudMotionModel, setCloudMotionModel] = useState('kling-3-pro')
  const [nvidiaVideoModel, setNvidiaVideoModel] = useState('nvidia/cosmos3-nano')
  const [cloudImageModel] = useState('flux-1.1-pro')
  const [falKeyReady, setFalKeyReady] = useState(false)
  const [nvidiaVideoKeyReady, setNvidiaVideoKeyReady] = useState(false)
  const onlineProviders = useMemo(() => {
    const all = getProviders()
    return Object.entries(all)
      .filter(([id, prov]) => id !== 'local' && id !== 'ollama' && id !== 'chromeai' && !prov?.isLocal && !prov?.isOllama)
      .map(([id, prov]) => ({
        id,
        name: prov.name || id,
        models: [...new Set([...(onlineProviderCatalog[id]?.models || []), ...(prov.preferred || []), ...(prov.models || []), prov.default, onlineProviderCatalog[id]?.default_model].filter(Boolean))],
        defaultModel: onlineProviderCatalog[id]?.default_model || prov.default || prov.preferred?.find(model => (onlineProviderCatalog[id]?.models || []).includes(model)) || prov.preferred?.[0] || prov.models?.[0] || onlineProviderCatalog[id]?.models?.[0] || '',
        available: onlineProviderCatalog[id]?.available ?? Boolean(prov.noKey),
        needsKey: onlineProviderCatalog[id]?.needs_key ?? !prov.noKey,
        noKey: Boolean(prov.noKey),
      }))
  }, [onlineProviderCatalog])
  const selectedOnlineProvider = onlineProviders.find(provider => provider.id === onlineLlmProvider)
  const resolvedOnlineModel = onlineLlmModel.trim() || selectedOnlineProvider?.defaultModel || ''

  const refreshProviderCatalog = useCallback(async () => {
    setProviderCatalogBusy(true)
    try {
      const catalog = await getProviderCatalog()
      setOnlineProviderCatalog(catalog || {})
      return catalog || {}
    } catch {
      return onlineProviderCatalog
    } finally {
      setProviderCatalogBusy(false)
    }
  }, [onlineProviderCatalog])

  useEffect(() => {
    let active = true
    if (providerCatalog !== null) {
      setOnlineProviderCatalog(providerCatalog || {})
      setProviderCatalogBusy(false)
      return () => { active = false }
    }
    setProviderCatalogBusy(true)
    getProviderCatalog().then(catalog => {
      if (active) setOnlineProviderCatalog(catalog || {})
    }).catch(() => {}).finally(() => {
      if (active) setProviderCatalogBusy(false)
    })
    return () => { active = false }
  }, [providerCatalog])

  useEffect(() => {
    if (initialProvider) {
      setOnlineLlmProvider(initialProvider)
      setOnlineLlmModel(initialModel || '')
      setProviderSelectionReady(true)
      return
    }
    let active = true
    getActiveProvider().then(async (storedProvider) => {
      if (!active) return
      const storedModel = storedProvider ? await getActiveModel(storedProvider) : ''
      if (!active) return
      const config = getProviders()[storedProvider]
      if (storedProvider && config && !config.isLocal && !config.isOllama) {
        setOnlineLlmProvider(storedProvider)
        setOnlineLlmModel(storedModel || '')
      }
      setProviderSelectionReady(true)
    }).catch(() => { if (active) setProviderSelectionReady(true) })
    return () => { active = false }
  }, [initialProvider, initialModel])

  useEffect(() => {
    if (!providerSelectionReady || onlineProviders.some(provider => provider.id === onlineLlmProvider)) return
    const fallback = onlineProviders.find(provider => provider.id === 'nvidia') || onlineProviders[0]
    if (fallback) {
      setOnlineLlmProvider(fallback.id)
      setOnlineLlmModel(fallback.defaultModel || '')
    }
  }, [onlineProviders, onlineLlmProvider, providerSelectionReady])
  const storyReviewerOptions = useMemo(() => onlineProviders.flatMap(provider =>
    provider.models.map(model => ({ provider: provider.id, providerName: provider.name, model, value: JSON.stringify([provider.id, model]) }))
  ), [onlineProviders])
  const addStoryReviewer = () => {
    if (!storyReviewerCandidate || storyReviewers.length >= 3) return
    let candidate
    try { candidate = JSON.parse(storyReviewerCandidate) } catch { return }
    const [reviewProvider, reviewModel] = candidate
    if (!reviewProvider || !reviewModel || storyReviewers.some(item => item.provider === reviewProvider && item.model === reviewModel)) return
    setStoryReviewers(current => [...current, {
      id: `${reviewProvider}:${reviewModel}:${Date.now()}`,
      provider: reviewProvider,
      model: reviewModel,
      role: STORY_REVIEW_ROLES[current.length % STORY_REVIEW_ROLES.length].id,
    }])
    setStoryReviewerCandidate('')
  }
  const [dialogueAudioBusy, setDialogueAudioBusy] = useState('')
  const [animationBusy, setAnimationBusy] = useState(false)
  const [animationResult, setAnimationResult] = useState(null)
  const [shotBusyId, setShotBusyId] = useState(null)
  const [takePreviews, setTakePreviews] = useState({})
  const takePreviewUrlsRef = useRef(new Set())
  const activeRenderRef = useRef(null)
  const keyboardActionsRef = useRef(null)
  const [animaticIndex, setAnimaticIndex] = useState(-1)
  const animaticShots = useMemo(
    () => [...project.story.shots].sort((a, b) => Number(a.startTime || 0) - Number(b.startTime || 0)),
    [project.story.shots],
  )
  const projectAssetItems = useMemo(() => {
    const items = [
    ...(project.story.characters || []).filter(character => character.referenceImageUrl).map(character => ({
      id: `character-ref-${character.id}`, kind: 'image', name: `${character.name || 'Character'} · design reference`, src: character.referenceImageUrl, source: 'reference',
    })),
    ...(project.story.shots || []).flatMap(shot => [
      ...(shot.referenceImage ? [{ id: `shot-ref-${shot.id}`, kind: 'image', name: `${shot.title || 'Shot'} · storyboard`, src: shot.referenceImage, source: 'reference' }] : []),
      ...(shot.motionClipMediaId ? [{ id: `shot-source-${shot.id}`, kind: 'video', name: shot.motionClipName || `${shot.title || 'Shot'} · source footage`, mediaId: shot.motionClipMediaId, source: 'source', shotId: shot.id }] : []),
      ...(shot.takes || []).map((take, index) => ({ id: `take-${take.id}`, kind: 'video', name: `${shot.title || 'Shot'} · Take ${index + 1}`, mediaId: take.mediaId, provider: take.provider, model: take.model, source: 'take', takeId: take.id, shotId: shot.id, selected: shot.selectedTakeId === take.id })),
    ]),
    ...(project.assets || []),
    ]
    const seenMediaIds = new Set()
    return items.filter(item => {
      const mediaId = Number(item.mediaId)
      if (!mediaId) return true
      if (seenMediaIds.has(mediaId)) return false
      seenMediaIds.add(mediaId)
      return true
    })
  }, [project.assets, project.story.characters, project.story.shots])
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

  const ensureMotionEngineReady = useCallback(async () => {
    if (motionProvider === 'online-llm') {
      if (!onlineLlmProvider) {
        setError('Choose an online LLM provider (such as NVIDIA, Gemini, or OpenAI) to generate animation.')
        return false
      }
      const providerConfig = getProviders()[onlineLlmProvider]
      if (!providerConfig) {
        setError('This provider is no longer available. Refresh Providers & Keys and choose another provider.')
        return false
      }
      if (!providerConfig.noKey) {
        const key = await getSetting(`apikey_${onlineLlmProvider}`, '')
        if (!key) {
          setError(`${providerConfig.name || onlineLlmProvider} has no saved API key. Open Providers & Keys to connect it.`)
          return false
        }
      }
      return true
    }
    if (motionProvider !== 'fal') {
      if (motionProvider === 'nvidia') {
        const key = await getSetting('apikey_nvidia', '')
        const ready = Boolean(String(key || '').trim())
        setNvidiaVideoKeyReady(ready)
        if (!ready) {
          setError('Add an NVIDIA API key in Providers & Keys. Animation Studio shares the same key as main chat.')
          return false
        }
        return true
      }
      setError('Choose Editable 2D, Fal Cloud, or NVIDIA Cosmos3 Nano as the generation engine.')
      return false
    }
    const falKey = await getStoredStudioApiKey()
    const keyReady = Boolean(falKey?.includes(':'))
    setFalKeyReady(keyReady)
    if (!keyReady) {
      setError('Add a Fal API key in Creative Media Studio before generating video.');
      return false;
    }
    return true;
  }, [motionProvider, onlineLlmProvider])

  const refreshFalKeyStatus = async () => {
    try {
      const key = await getStoredStudioApiKey({ reload: true })
      const ready = Boolean(key?.includes(':'))
      setFalKeyReady(ready)
      showToast(setToasts, ready ? 'success' : 'warning', ready ? 'Fal key connected' : 'Fal key not found', ready ? 'Cloud video generation is ready.' : 'Add a Fal key in Creative Media Studio, then check again.', 3500)
    } catch (keyError) {
      setFalKeyReady(false)
      setError(keyError?.message || 'Could not check the Fal API key.')
    }
  }

  const refreshNvidiaVideoKeyStatus = async () => {
    try {
      const key = await getSetting('apikey_nvidia', '')
      const ready = Boolean(String(key || '').trim())
      setNvidiaVideoKeyReady(ready)
      showToast(setToasts, ready ? 'success' : 'warning', ready ? 'NVIDIA key connected' : 'NVIDIA key not found', ready ? 'The saved NVIDIA key is shared with main chat.' : 'Add an NVIDIA API key in Providers & Keys, then check again.', 3500)
    } catch (keyError) {
      setNvidiaVideoKeyReady(false)
      setError(keyError?.message || 'Could not check the NVIDIA API key.')
    }
  }

  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    engine.project = project
    engine.setPhysics(project)
    engine.seek(engine.currentTime)
  }, [project])

  useEffect(() => {
    let active = true
    getStoredStudioApiKey().then(key => { if (active) setFalKeyReady(Boolean(key?.includes(':'))) }).catch(() => { if (active) setFalKeyReady(false) })
    getSetting('apikey_nvidia', '').then(key => { if (active) setNvidiaVideoKeyReady(Boolean(String(key || '').trim())) }).catch(() => { if (active) setNvidiaVideoKeyReady(false) })
    return () => { active = false }
  }, [])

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
    let active = true
    setSelectedVersionId('')
    listAnimationProjectVersions(project.id).then(versions => { if (active) setProjectVersions(versions) }).catch(() => { if (active) setProjectVersions([]) })
    return () => { active = false }
  }, [project.id])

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
    for (const url of storyFootageUrlsRef.current) URL.revokeObjectURL(url)
    storyFootageUrlsRef.current.clear()
    for (const url of assetPreviewUrlsRef.current) URL.revokeObjectURL(url)
    assetPreviewUrlsRef.current.clear()
    activeRenderRef.current?.abort()
    exportControllerRef.current?.abort()
    stopAudioTracks()
  }, [stopAudioTracks])

  useEffect(() => {
    const onKeyDown = (event) => {
      const actions = keyboardActionsRef.current || {}
      const target = event.target
      const isEditing = target instanceof HTMLElement && !!target.closest('input, textarea, select, [contenteditable="true"]')
      if (event.key === 'Escape' && !isEditing) { actions.onClose?.(); return }
      if (isEditing) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) actions.redoProject?.()
        else actions.undoProject?.()
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault()
        actions.redoProject?.()
        return
      }
      if (event.code === 'Space' && !event.repeat && !(target instanceof HTMLElement && target.closest('button, a'))) {
        event.preventDefault()
        if (actions.isPlaying) actions.pauseProject?.()
        else actions.playProject?.()
      }
      const frameRate = Math.max(1, Number(actions.project?.fps) || 30)
      const currentFrame = Math.round((Number(actions.currentTime) || 0) * frameRate)
      if (!isEditing && event.key === 'ArrowLeft') {
        event.preventDefault()
        actions.seekProject?.(Math.max(0, currentFrame - 1) / frameRate)
      }
      if (!isEditing && event.key === 'ArrowRight') {
        event.preventDefault()
        actions.seekProject?.(Math.min(actions.project?.duration || 0, currentFrame + 1) / frameRate)
      }
      if (!isEditing && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        actions.setIsFullscreen?.(!actions.isFullscreen)
      }
      if (!isEditing && (event.key === '?' || event.key === 'Slash')) {
        event.preventDefault()
        actions.setShowShortcuts?.(!actions.showShortcuts)
      }
      if (!isEditing && event.key.toLowerCase() === 's' && !(event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        actions.stopProject?.()
      }
      if (!isEditing && event.key.toLowerCase() === 'l') {
        event.preventDefault()
        setLoopPlayback(v => !v)
      }
      if (!isEditing && event.key === 'Home') {
        event.preventDefault()
        actions.seekProject?.(0)
      }
      if (!isEditing && event.key.toLowerCase() === 'k' && actions.selectedLayerIds?.length > 0) {
        event.preventDefault()
        actions.upsertKeyframeAtTime?.(actions.selectedLayerIds[0])
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'd' && actions.selectedLayerIds?.length > 0) {
        event.preventDefault()
        actions.duplicateLayer?.(actions.selectedLayerIds[0])
      }
      if (!isEditing && event.key === 'Delete' && actions.selectedLayerIds?.length > 0) {
        event.preventDefault()
        actions.removeLayer?.(actions.selectedLayerIds[0])
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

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

  const handleGenerateStoryboard = async () => {
    if (storyboardBusy) return
    if (!project.story.logline.trim()) {
      setError('Add an idea or logline before generating a storyboard.')
      return
    }
    setStoryboardBusy(true)
    setError('')
    setProductionProgress('Planning story…')
    try {
      const generated = await generateStoryboardFromLLM({
        provider: onlineLlmProvider,
        model: resolvedOnlineModel,
        reviewers: storyReviewers,
        prompt: project.story.logline,
        styleGuide: project.story.styleGuide,
        duration: project.duration,
        aspectRatio: project.width === project.height ? '1:1' : project.width > project.height ? '16:9' : '9:16',
        existingCharacters: project.story.characters,
        videoTarget: selectedFalVideoModel,
        onProgress: setProductionProgress,
      })
      const currentCharacters = (project.story.characters || []).map(character => ({ ...character }))
      const byName = new Map(currentCharacters.map(character => [String(character.name || '').trim().toLowerCase(), character]))
      const idMap = new Map()
      const mergedCharacters = [...currentCharacters]
      for (const character of generated.characters) {
        const key = character.name.trim().toLowerCase()
        const existing = byName.get(key)
        if (existing) {
          idMap.set(character.id, existing.id)
          if (!existing.designLock && character.designLock) existing.designLock = character.designLock
          if (!existing.palette && character.palette) existing.palette = character.palette
          if (!existing.costume && character.costume) existing.costume = character.costume
        } else {
          byName.set(key, character)
          idMap.set(character.id, character.id)
          mergedCharacters.push(character)
        }
      }
      const existingShots = project.story.shots || []
      const startAt = existingShots.reduce((end, shot) => Math.max(end, (Number(shot.startTime) || 0) + (Number(shot.duration) || 4)), 0)
      let cursor = startAt
      const newShots = generated.shots.map(shot => {
        const next = { ...shot, startTime: cursor, characterIds: (shot.characterIds || []).map(id => idMap.get(id)).filter(Boolean) }
        cursor += next.duration
        return next
      })
      setProject(previous => ({
        ...previous,
        duration: Math.max(previous.duration, Math.ceil(cursor)),
        story: {
          ...previous.story,
          logline: previous.story.logline || generated.logline,
          styleGuide: previous.story.styleGuide || generated.styleGuide,
          characters: mergedCharacters,
          shots: [...previous.story.shots, ...newShots],
        },
        updatedAt: Date.now(),
      }))
      setInspectorTab('story')
      setWorkflowStep('storyboard')
      const teamSummary = generated.reviewersUsed ? ` · ${generated.reviewersUsed} creative review${generated.reviewersUsed === 1 ? '' : 's'}` : ''
      showToast(setToasts, 'success', 'Storyboard created', `${newShots.length} editable shots added · ${generated.provider}${teamSummary}`, 4000)
      setProductionProgress(generated.reviewersUsed
        ? `Storyboard reviewed by ${generated.reviewersUsed} specialist LLM${generated.reviewersUsed === 1 ? '' : 's'}. Review the draft shots, then approve the ones you want to render.`
        : 'Storyboard added. Review the draft shots, then approve the ones you want to render.')
      if (generated.synthesisWarning) showToast(setToasts, 'info', 'Review notes kept separate', generated.synthesisWarning, 6000)
      else if (generated.reviewersFailed) showToast(setToasts, 'info', 'Some creative reviews were unavailable', `${generated.reviewersFailed} reviewer${generated.reviewersFailed === 1 ? '' : 's'} could not respond. The completed reviews were included.`, 6000)
    } catch (storyError) {
      setError(storyError?.message || 'Could not generate a storyboard.')
      setProductionProgress('')
    } finally {
      setStoryboardBusy(false)
    }
  }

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
      motionPrompt: '',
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

  const compressReferenceImage = async (blob) => {
    const bitmap = await createImageBitmap(blob)
    const scale = Math.min(1, 1440 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close?.()
    let quality = 0.86
    let encoded = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality))
    while (encoded && encoded.size > 1.4 * 1024 * 1024 && quality > 0.5) {
      quality -= 0.1
      encoded = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality))
    }
    if (!encoded) throw new Error('The generated reference image could not be compressed.')
    if (encoded.size > 1.5 * 1024 * 1024) throw new Error('The generated image is too large to embed in this project.')
    return blobToDataUrl(encoded)
  }

  const generateReferenceImage = async (targetType, targetId) => {
    const busyId = `${targetType}:${targetId}`
    if (imageBusyId) return
    if (!falKeyReady) {
      setError('Connect a Fal API key in Creative Media Studio before generating reference images.')
      return
    }
    const character = targetType === 'character' ? project.story.characters.find(item => item.id === targetId) : null
    const shot = targetType === 'shot' ? project.story.shots.find(item => item.id === targetId) : null
    const prompt = targetType === 'character'
      ? [
          'Character design sheet, single original character, full body, neutral pose, clear silhouette, clean uncluttered background.',
          `Name: ${character?.name || 'Character'}.`, character?.designLock, character?.palette && `Palette: ${character.palette}.`, character?.costume && `Costume: ${character.costume}.`,
          `Art direction: ${project.story.styleGuide || 'cinematic animation concept art'}.`,
        ].filter(Boolean).join(' ')
      : [
          'Cinematic storyboard frame, one clear composition, no lettering or captions.',
          shot?.description, shot?.action && `Action: ${shot.action}.`, shot?.camera && `Camera: ${shot.camera}.`,
          `Art direction: ${project.story.styleGuide || 'cinematic animation concept art'}.`,
        ].filter(Boolean).join(' ')
    setImageBusyId(busyId)
    setError('')
    try {
      const { studioMediaGenTool } = await import('../tools/mediaStudio')
      const result = await studioMediaGenTool.execute({
        prompt: prompt.slice(0, 4000),
        model: cloudImageModel,
        kind: 'image',
        aspect_ratio: project.width === project.height ? '1:1' : project.width > project.height ? '16:9' : '9:16',
        resolution: '1080p',
      })
      if (!result?.success || !result.media_url) throw new Error(result?.error || 'The image provider returned no reference frame.')
      const response = await fetch(result.media_url)
      if (!response.ok) throw new Error(`Generated reference could not be downloaded (${response.status}).`)
      const dataUrl = await compressReferenceImage(await response.blob())
      if (targetType === 'character') {
        updateCharacter(targetId, 'referenceImageUrl', dataUrl)
      } else {
        updateShot(targetId, 'referenceImage', dataUrl)
      }
      showToast(setToasts, 'success', 'Reference generated', targetType === 'character' ? character?.name || 'Character design' : shot?.title || 'Storyboard frame', 3500)
    } catch (generationError) {
      setError(generationError?.message || 'Could not generate that reference image.')
    } finally {
      setImageBusyId('')
    }
  }

  const attachShotFootage = async (shotId, event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (!file.type.startsWith('video/')) { setError('Choose a supported video file for this shot.'); return }
    if (file.size > 500 * 1024 * 1024) { setError('Source footage is limited to 500 MB per file.'); return }
    try {
      const { saveMedia } = await import('../db')
      const mediaId = await saveMedia({
        blob: file,
        mime: file.type || 'video/mp4',
        filename: file.name,
        meta: { retained: true, kind: 'animation-shot-source', projectId: project.id, shotId },
      })
      const asset = { id: crypto.randomUUID(), kind: 'video', name: file.name, mediaId, source: 'imported', createdAt: Date.now() }
      setProject(previous => ({
        ...previous,
        assets: [...(previous.assets || []).filter(item => item.id !== asset.id), asset],
        story: { ...previous.story, shots: previous.story.shots.map(item => item.id === shotId ? { ...item, motionClipMediaId: mediaId, motionClipName: file.name } : item) },
        updatedAt: Date.now(),
      }))
      const previewUrl = URL.createObjectURL(file)
      storyFootageUrlsRef.current.add(previewUrl)
      setStoryFootagePreviews(previous => ({ ...previous, [shotId]: previewUrl }))
      setError('')
      showToast(setToasts, 'success', 'Footage added', `${file.name} is attached to this shot.`, 3500)
    } catch (importError) { setError(importError?.message || 'Could not save the source footage.') }
  }

  const loadShotFootagePreview = async (shot) => {
    if (!shot?.motionClipMediaId || storyFootagePreviews[shot.id]) return
    try {
      const { getMedia } = await import('../db')
      const media = await getMedia(shot.motionClipMediaId)
      if (!media?.blob) throw new Error('This source clip is no longer in local media storage.')
      const src = URL.createObjectURL(media.blob)
      storyFootageUrlsRef.current.add(src)
      setStoryFootagePreviews(previous => ({ ...previous, [shot.id]: src }))
    } catch (previewError) { setError(previewError?.message || 'Could not load source footage.') }
  }

  const addMediaToProject = async ({ blob, mediaId, fallbackUrl, name, provider, model, source = 'generated', durationSeconds } = {}) => {
    const { getMedia, saveMedia } = await import('../db')
    let resolvedMediaId = Number(mediaId) || 0
    let media = resolvedMediaId ? await getMedia(resolvedMediaId) : null
    if (resolvedMediaId && !media?.blob) resolvedMediaId = 0
    let sourceBlob = blob || media?.blob || null
    if (!sourceBlob && fallbackUrl) {
      const response = await fetch(fallbackUrl)
      if (!response.ok) throw new Error(`Generated media could not be saved (${response.status}).`)
      sourceBlob = await response.blob()
    }
    if (!resolvedMediaId && sourceBlob) {
      resolvedMediaId = await saveMedia({
        blob: sourceBlob,
        mime: sourceBlob.type || 'video/mp4',
        filename: name || `yogatik-animation-${Date.now()}.mp4`,
        meta: { retained: true, kind: 'animation-output', projectId: project.id },
      })
      media = await getMedia(resolvedMediaId)
    }
    if (!media?.blob && !sourceBlob) throw new Error('The generated media could not be added to this project.')
    const asset = {
      id: crypto.randomUUID(),
      kind: 'video',
      name: String(name || `Animation ${new Date().toLocaleString()}`).slice(0, 180),
      mediaId: resolvedMediaId || null,
      provider: provider || '',
      model: model || '',
      source,
      durationSeconds: Math.max(0, Number(durationSeconds) || 0),
      createdAt: Date.now(),
    }
    const src = URL.createObjectURL(media?.blob || sourceBlob)
    assetPreviewUrlsRef.current.add(src)
    setProject(previous => ({ ...previous, assets: [asset, ...(previous.assets || [])], updatedAt: Date.now() }))
    setAssetPreviews(previous => ({ ...previous, [asset.id]: src }))
    return { asset, src }
  }

  const downloadProjectMedia = async ({ mediaId, assetId, src, name } = {}) => {
    try {
      let objectUrl = src || assetPreviews[assetId]
      if (!objectUrl && mediaId) {
        const { getMedia } = await import('../db')
        const media = await getMedia(mediaId)
        if (media?.blob) objectUrl = URL.createObjectURL(media.blob)
      }
      if (!objectUrl) throw new Error('This output is no longer available in local media storage.')
      const link = document.createElement('a')
      link.href = objectUrl
      link.download = `${String(name || 'yogatik-animation').replace(/[^\w-]+/g, '_')}.mp4`
      document.body.appendChild(link)
      link.click()
      link.remove()
      if (objectUrl !== src && objectUrl !== assetPreviews[assetId]) window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
    } catch (downloadError) { setError(downloadError?.message || 'Could not download this output.') }
  }

  const editProjectMedia = async ({ mediaId, assetId, src } = {}) => {
    try {
      let objectUrl = src || assetPreviews[assetId]
      let filePath = ''
      let mediaName = ''
      if (mediaId) {
        const { getMedia } = await import('../db')
        const media = await getMedia(mediaId)
        filePath = String(media?.meta?.storagePath || '')
        mediaName = String(media?.filename || '')
        if (!objectUrl && media?.blob) objectUrl = URL.createObjectURL(media.blob)
      }
      if (!objectUrl) throw new Error('This output is no longer available in local media storage.')
      if (!onOpenVideoStudio) throw new Error('The video editor is not available from this Animation Studio window.')
      if (storageReady) {
        await saveAnimationProject(project)
        setSaveState('Saved locally')
      }
      onOpenVideoStudio(objectUrl, filePath, mediaName)
    } catch (editError) { setError(editError?.message || 'Could not open the video editor.') }
  }

  const loadProjectAssetPreview = async (asset) => {
    if (!asset) return
    if (asset.src) {
      setAssetPreviews(previous => ({ ...previous, [asset.id]: asset.src }))
      return
    }
    if (assetPreviews[asset.id] || !asset.mediaId) return
    try {
      const { getMedia } = await import('../db')
      const media = await getMedia(asset.mediaId)
      if (!media?.blob) throw new Error('This asset is no longer in local media storage.')
      const src = URL.createObjectURL(media.blob)
      assetPreviewUrlsRef.current.add(src)
      setAssetPreviews(previous => ({ ...previous, [asset.id]: src }))
    } catch (previewError) { setError(previewError?.message || 'Could not load this project asset.') }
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
      const args = buildProductionRenderArgs({ ...project, story: { ...project.story, shots: [shot] } }, { motionProvider, cloudMotionModel, nvidiaVideoModel })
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
        provider: manifestTake?.provider || row.provider || result.motion_provider || motionProvider || 'unknown',
        model: manifestTake?.model || row.model || row.model_family || null,
        seed: Number.isFinite(manifestTake?.seed) ? manifestTake.seed : Number.isFinite(row.seed) ? row.seed : null,
        durationSeconds: Number(row.duration_sec || result.duration_sec) || Number(shot.duration) || 0,
        prompt: shot.motionPrompt || shot.action || shot.description || '',
        warning: [...(result.warnings || []), ...(result.visual_quality_note ? [result.visual_quality_note] : [])].join(' '),
      }
      setProject(previous => ({ ...previous, story: { ...previous.story, shots: previous.story.shots.map(item => item.id === shotId ? { ...item, selectedTakeId: take.id, takes: [...(item.takes || []), take] } : item) }, updatedAt: Date.now() }))
      const { getMedia } = await import('../db')
      const media = await getMedia(take.mediaId)
      if (media?.blob) {
        const src = URL.createObjectURL(media.blob)
        takePreviewUrlsRef.current.add(src)
        setTakePreviews(previous => ({ ...previous, [take.id]: src }))
      }
      setProductionProgress(`Saved take for ${shot.title}.` )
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
      const args = buildProductionRenderArgs(project, { motionProvider, cloudMotionModel, nvidiaVideoModel })
      if (musicPrompt.trim()) args.music_prompt = musicPrompt.trim().slice(0, 2000)
      const { videoRenderTool } = await import('../tools/videoRender')
      const result = await videoRenderTool.execute(args, { signal: controller.signal, onProgress: message => setProductionProgress(String(message || 'Rendering…')) })
      if (!result?.success) throw new Error(result?.error || 'The video renderer could not complete this shot plan.')
      const notes = [...(result.warnings || []), ...(result.partial && result.error ? [result.error] : []), ...(result.visual_quality_note ? [result.visual_quality_note] : [])]
      setProductionNote([...new Set(notes)].join(' '))
      const rows = result.long_form ? result.parts || [] : [result]
      const playable = []
      for (const [index, item] of rows.entries()) {
        const { asset, src } = await addMediaToProject({
          mediaId: item.media_id,
          fallbackUrl: item.video_url,
          name: `${project.name || 'Animation'} · ${result.long_form ? `Part ${index + 1}` : 'Final render'}`,
          provider: motionProvider,
          model: motionProvider === 'fal' ? cloudMotionModel : motionProvider === 'nvidia' ? nvidiaVideoModel : resolvedOnlineModel || onlineLlmProvider,
          durationSeconds: item.duration_sec || item.duration_seconds,
        })
        if (src) playable.push({ title: asset.name, src, assetId: asset.id, mediaId: asset.mediaId })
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

  const createProjectVersion = async () => {
    if (versionBusy) return
    setVersionBusy(true)
    try {
      const version = await saveAnimationProjectVersion(project, `Checkpoint · ${new Date().toLocaleString()}`)
      setProjectVersions(await listAnimationProjectVersions(project.id))
      setSelectedVersionId(version.id)
      showToast(setToasts, 'success', 'Version saved', new Date(version.createdAt).toLocaleString(), 3500)
    } catch (versionError) { setError(versionError?.message || 'Could not save a project version.') }
    finally { setVersionBusy(false) }
  }

  const restoreProjectVersion = async () => {
    if (!selectedVersionId || versionBusy) return
    setVersionBusy(true)
    try {
      await saveAnimationProjectVersion(project, 'Automatic checkpoint before restore')
      const restored = await loadAnimationProjectVersion(selectedVersionId)
      if (!restored) throw new Error('That project version is no longer available.')
      resetProjectHistory(restored)
      stopAudioTracks()
      setIsPlaying(false)
      setCurrentTime(0)
      setProject(restored)
      setSelectedLayerIds(restored.layers[0]?.id ? [restored.layers[0].id] : [])
      setProjectVersions(await listAnimationProjectVersions(project.id))
      showToast(setToasts, 'success', 'Version restored', restored.name, 3500)
    } catch (versionError) { setError(versionError?.message || 'Could not restore that project version.') }
    finally { setVersionBusy(false) }
  }

  const exportCaptions = () => {
    const approved = [...project.story.shots]
      .filter(shot => shot.status === 'approved')
      .sort((a, b) => Number(a.startTime || 0) - Number(b.startTime || 0))
    if (!approved.length) {
      setError('Approve at least one storyboard shot before exporting captions.')
      return
    }
    const characters = new Map((project.story.characters || []).map(character => [character.id, character.name]))
    const entries = []
    let cursor = 0
    for (const shot of approved) {
      const duration = Math.max(0.5, Math.min(30, Number(shot.duration) || 4))
      const narration = String(shot.narration || '').trim()
      if (narration) {
        const captionDuration = Math.min(duration, Math.max(1.2, narration.split(/\s+/).length / 2.8))
        entries.push({ start: cursor, end: cursor + captionDuration, text: narration })
      }
      for (const line of shot.dialogue || []) {
        const text = String(line.text || '').trim()
        if (!text) continue
        const offset = Math.max(0, Math.min(duration, Number(line.startOffset) || 0))
        if (offset >= duration) continue
        const captionDuration = Math.min(duration - offset, Math.max(0.8, text.split(/\s+/).length / 2.8))
        const speaker = characters.get(line.characterId)
        entries.push({ start: cursor + offset, end: cursor + offset + captionDuration, text: speaker ? `${speaker}: ${text}` : text })
      }
      cursor += duration
    }
    if (!entries.length) {
      setError('Add narration or dialogue to approved shots before exporting captions.')
      return
    }
    const stamp = seconds => {
      const ms = Math.max(0, Math.round(seconds * 1000))
      const hours = Math.floor(ms / 3_600_000)
      const minutes = Math.floor((ms % 3_600_000) / 60_000)
      const wholeSeconds = Math.floor((ms % 60_000) / 1000)
      const remainder = ms % 1000
      return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(wholeSeconds).padStart(2, '0')},${String(remainder).padStart(3, '0')}`
    }
    const srt = entries.sort((a, b) => a.start - b.start).map((entry, index) => `${index + 1}\n${stamp(entry.start)} --> ${stamp(entry.end)}\n${entry.text.replace(/\r?\n/g, ' ')}\n`).join('\n')
    const url = URL.createObjectURL(new Blob([srt], { type: 'text/plain;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `${project.name.trim().replace(/[^\w-]+/g, '_') || 'animation'}.srt`
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    showToast(setToasts, 'success', 'Captions exported', `${entries.length} captions for approved shots`, 3500)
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

  const projectMediaIds = (sourceProject = project) => [...new Set([
    ...(sourceProject.assets || []).map(asset => Number(asset.mediaId)).filter(Boolean),
    ...(sourceProject.story?.shots || []).flatMap(shot => [
      Number(shot.motionClipMediaId),
      ...(shot.takes || []).map(take => Number(take.mediaId)),
    ]).filter(Boolean),
  ])]

  const exportProjectBundle = async () => {
    if (bundleBusy) return
    setBundleBusy(true)
    try {
      const { default: JSZip } = await import('jszip')
      const { getMedia } = await import('../db')
      const zip = new JSZip()
      const manifest = []
      let totalMediaBytes = 0
      zip.file('project.json', JSON.stringify(serializeProject(project), null, 2))
      for (const mediaId of projectMediaIds()) {
        const media = await getMedia(mediaId)
        if (!media?.blob) continue
        totalMediaBytes += media.blob.size
        if (totalMediaBytes > 450 * 1024 * 1024) throw new Error('Project media exceeds the 450 MB portable bundle limit. Remove unused clips or export them separately.')
        const path = `media/${mediaId}`
        zip.file(path, media.blob)
        manifest.push({ mediaId, path, bytes: media.blob.size, mime: media.mime || media.blob.type || 'application/octet-stream', filename: media.filename || `media-${mediaId}` })
      }
      zip.file('media-manifest.json', JSON.stringify(manifest, null, 2))
      const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 1 } })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `${project.name.trim().replace(/[^\w-]+/g, '_') || 'animation'}.yogatik-bundle.zip`
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      showToast(setToasts, 'success', 'Project bundle exported', `${manifest.length} media assets included`, 4000)
    } catch (bundleError) { setError(bundleError?.message || 'Could not export the project bundle.') }
    finally { setBundleBusy(false) }
  }

  const importProjectBundle = async (file) => {
    if (file.size > 500 * 1024 * 1024) throw new Error('Project bundle imports are limited to 500 MB.')
    const { default: JSZip } = await import('jszip')
    const { saveMedia } = await import('../db')
    if (!storageReady) throw new Error('Project storage is still loading. Wait a moment and import again.')
    const zip = await JSZip.loadAsync(file)
    const projectFile = zip.file('project.json')
    if (!projectFile) throw new Error('This bundle is missing project.json.')
    const envelope = JSON.parse(await projectFile.async('text'))
    const rawProject = deserializeProject(envelope)
    rawProject.id = crypto.randomUUID()
    rawProject.name = `Imported · ${String(rawProject.name || 'Animation').slice(0, 100)}`
    const manifestFile = zip.file('media-manifest.json')
    const manifest = manifestFile ? JSON.parse(await manifestFile.async('text')) : []
    if (!Array.isArray(manifest) || manifest.length > 30_000) throw new Error('This bundle has an invalid or oversized media manifest.')
    const remapped = new Map()
    const importedMediaIds = []
    let totalMediaBytes = 0
    try {
      for (const item of manifest) {
        if (!item || typeof item.path !== 'string' || !item.path.startsWith('media/')) continue
        const sourceMediaId = Number(item.mediaId)
        if (!Number.isInteger(sourceMediaId) || sourceMediaId <= 0 || remapped.has(sourceMediaId)) throw new Error('This bundle has an invalid or duplicated media reference.')
        const mediaFile = zip.file(item.path)
        if (!mediaFile) continue
        const declaredBytes = Number(item.bytes) || Number(mediaFile._data?.uncompressedSize) || 0
        totalMediaBytes += declaredBytes
        if (totalMediaBytes > 450 * 1024 * 1024) throw new Error('The media declared in this project bundle exceeds 450 MB.')
        const blob = await mediaFile.async('blob')
        if (blob.size !== declaredBytes && declaredBytes > 0) throw new Error(`Media entry "${item.filename || item.path}" has an invalid size.`)
        if (!declaredBytes) totalMediaBytes += blob.size
        if (totalMediaBytes > 450 * 1024 * 1024) throw new Error('The uncompressed media in this project bundle exceeds 450 MB.')
        const id = await saveMedia({ blob, mime: item.mime || blob.type, filename: item.filename, meta: { retained: true, kind: 'animation-bundle-import', projectId: rawProject.id } })
        importedMediaIds.push(id)
        remapped.set(sourceMediaId, id)
      }
    } catch (bundleError) {
      const { deleteMedia } = await import('../db')
      await Promise.allSettled(importedMediaIds.map(id => deleteMedia(id)))
      throw bundleError
    }
    const mapMediaId = value => remapped.get(Number(value)) || null
    rawProject.assets = (rawProject.assets || []).flatMap(asset => {
      const sourceId = Number(asset.mediaId)
      const mediaId = mapMediaId(sourceId)
      if (sourceId && !mediaId && !asset.src) return []
      return [{ ...asset, mediaId }]
    })
    rawProject.story = rawProject.story || { logline: '', styleGuide: '', characters: [], shots: [] }
    rawProject.story.shots = (rawProject.story.shots || []).map(shot => ({
      ...shot,
      motionClipMediaId: mapMediaId(shot.motionClipMediaId ?? shot.motion_clip_media_id),
      takes: (shot.takes || []).map(take => ({ ...take, mediaId: mapMediaId(take.mediaId ?? take.media_id) })).filter(take => take.mediaId),
    }))
    const next = deserializeProject(rawProject)
    resetProjectHistory(next)
    engineRef.current?.pause()
    stopAudioTracks()
    setIsPlaying(false)
    setCurrentTime(0)
    setProject(next)
    setSelectedLayerIds(next.layers[0]?.id ? [next.layers[0].id] : [])
    setProjectVersions([])
    setError('')
    showToast(setToasts, 'success', 'Project bundle imported', `${remapped.size} media entries restored`, 4000)
  }

  const importProjectFile = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      if (file.name.toLowerCase().endsWith('.zip')) {
        await importProjectBundle(file)
        return
      }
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

  const falVideoModels = STUDIO_MODELS.filter(model => model.kind === 'video')
  const nvidiaVideoModels = [{ id: 'nvidia/cosmos3-nano', name: 'Cosmos3 Nano · text/image to video' }]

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
    if (animationBusy || activeRenderRef.current) return
    if (!(await ensureMotionEngineReady())) return
    const controller = new AbortController()
    activeRenderRef.current = controller
    setAnimationBusy(true)
    setError('')
    setProductionProgress('Preparing in-app video render…')
    setProductionNote('')
    try {
      const prompt = [project.story.logline, project.story.styleGuide].filter(Boolean).join('. ') || 'A cinematic animated scene with expressive characters and a richly detailed environment.'
      if (motionProvider === 'online-llm') {
        const llmRes = await generateAnimationFromLLM(prompt, {
          provider: onlineLlmProvider,
          model: resolvedOnlineModel,
          width: project.width,
          height: project.height,
          duration: project.duration,
          story: project.story,
          onProgress: message => setProductionProgress(String(message || 'Directing animation with online LLM…')),
        })
        const nextProject = {
          ...project,
          duration: llmRes.spec.duration || project.duration,
          backgroundColor: llmRes.spec.background || project.backgroundColor,
          backgroundGradient: llmRes.spec.backgroundGradient || null,
          layers: llmRes.spec.layers || project.layers,
        }
        setProject(nextProject)
        const engine = engineRef.current
        if (engine) {
          engine.project = nextProject
          engine.setPhysics(nextProject)
          engine.renderFrame(0)
        }
        if (engine && nextProject.duration <= 60 && typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined') {
          setProductionProgress('Encoding animated video (MP4)…')
          const exportResult = await engine.exportToMP4({
            width: nextProject.width,
            height: nextProject.height,
            fps: nextProject.fps,
            duration: nextProject.duration,
            audioTracks: nextProject.audioTracks,
            onProgress: p => setProductionProgress(`Encoding MP4… ${Math.round((Number(p) || 0) * 100)}%`),
          })
          if (!exportResult?.blob) throw new Error('The animation was directed, but this runtime did not return an exportable MP4. Use Export MP4 to save it directly to disk.')
          const { asset, src: videoUrl } = await addMediaToProject({
            blob: exportResult.blob,
            name: `${project.name || 'Animation'} · LLM animation`,
            provider: llmRes.provider,
            model: llmRes.model,
          })
          setAnimationResult({
            success: true,
            video_url: videoUrl,
            media_id: asset.mediaId,
            assetId: asset.id,
            provider: llmRes.provider,
            model: llmRes.model,
          })
          setProductionProgress(`Animated video created via ${llmRes.provider}${llmRes.model ? ` (${llmRes.model})` : ''}.`)
        } else {
          setAnimationResult({
            success: true,
            provider: llmRes.provider,
            model: llmRes.model,
          })
          setProductionProgress(`Animation timeline populated via ${llmRes.provider}. Use Export MP4 to save the finished video.`)
        }
        if (llmRes.usedFallback) {
          setProductionNote('Used structured motion fallback because the LLM response did not include a full layer JSON.')
        }
        return
      }
      const characters = (project.story.characters || []).map(character => ({
        id: character.id,
        name: character.name,
        visual_description: [character.designLock, character.palette && `Palette: ${character.palette}`, character.costume && `Costume: ${character.costume}`].filter(Boolean).join('. '),
        voice: character.voiceId || undefined,
        voice_speed: Number(character.voiceSpeed) || undefined,
        reference_image_url: character.referenceImageUrl || undefined,
      }))

      const args = {
        motion_provider: motionProvider,
        motion_model: motionProvider === 'fal' ? cloudMotionModel : motionProvider === 'nvidia' ? nvidiaVideoModel : undefined,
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
          gain: Math.max(0, Math.min(2, Number.isFinite(Number(track.volume)) ? Number(track.volume) : 1)),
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
          actors: characters.map(character => ({ character_id: character.id, action: 'perform the story beat naturally' })),
          story_beat: prompt,
          transition: 'cut',
        }],
      }
      if (audioMode === 'music' && audioPrompt.trim()) args.music_prompt = audioPrompt.trim().slice(0, 2000)
      const { videoRenderTool } = await import('../tools/videoRender')
      const result = await videoRenderTool.execute(args, {
        signal: controller.signal,
        onProgress: message => setProductionProgress(String(message || 'Rendering video…')),
      })
      if (!result?.success) throw new Error(result?.error || 'The selected cloud video model could not complete the animation.')
      const outputRows = result.long_form ? result.parts || [] : [result]
      const savedOutputs = []
      for (const [index, output] of outputRows.entries()) {
        const saved = await addMediaToProject({
          mediaId: output.media_id || result.media_id,
          fallbackUrl: output.video_url || result.video_url,
          name: `${project.name || 'Animation'} · ${result.long_form ? `Part ${index + 1}` : 'Generated animation'}`,
          provider: motionProvider,
          model: motionProvider === 'nvidia' ? nvidiaVideoModel : cloudMotionModel,
          durationSeconds: output.duration_sec || output.duration_seconds,
        })
        savedOutputs.push({ title: saved.asset.name, src: saved.src, assetId: saved.asset.id, mediaId: saved.asset.mediaId })
      }
      const primaryOutput = savedOutputs[0]
      if (!primaryOutput?.src) throw new Error('The render finished but did not return a playable video.')
      setProductionResults(result.long_form ? savedOutputs : [])
      setAnimationResult({ ...result, video_url: primaryOutput.src, media_id: primaryOutput.mediaId, assetId: primaryOutput.assetId })
      setProductionProgress(result.long_form ? `Saved ${savedOutputs.length} recoverable video parts to the project.` : 'Video and audio saved to project assets.')
      setProductionNote([...new Set([...(result.warnings || []), result.visual_quality_note].filter(Boolean))].join(' '))
    } catch (e) {
      if (controller.signal.aborted || e?.name === 'AbortError' || e?.message === 'Stopped') {
        setProductionProgress('Video render cancelled.')
      } else {
        setError(e?.message || 'Animation generation failed.')
      }
    } finally {
      if (activeRenderRef.current === controller) activeRenderRef.current = null
      setAnimationBusy(false)
    }
  }

  const approvedShotsCount = project.story.shots.filter(shot => shot.status === 'approved').length
  const selectedFalVideoModel = STUDIO_MODELS.find(model => model.id === cloudMotionModel && model.kind === 'video')
  const falMaxClipSeconds = Math.max(5, ...(selectedFalVideoModel?.durations || []).map(value => Number.parseFloat(value) || 0))
  const selectedClipReuseCount = project.story.shots.filter(shot => shot.status === 'approved' && (shot.motionClipMediaId || (shot.takes || []).some(take => take.id === shot.selectedTakeId && take.mediaId))).length
  const falGenerationDurations = project.story.shots.filter(shot => shot.status === 'approved' && !shot.motionClipMediaId && !(shot.takes || []).some(take => take.id === shot.selectedTakeId && take.mediaId)).map(shot => Math.max(0.5, Number(shot.duration) || 4))
  const isTemporalVideoProvider = motionProvider === 'fal' || motionProvider === 'nvidia'
  const nvidiaEstimatedClipCount = motionProvider === 'nvidia'
    ? falGenerationDurations.length
      ? falGenerationDurations.reduce((count, seconds) => count + Math.ceil(seconds / 5), 0)
      : approvedShotsCount ? 0 : Math.ceil(Math.max(0.5, Number(project.duration) || 10) / 5)
    : 0
  const nvidiaEstimatedSeconds = motionProvider !== 'nvidia' ? 0 : falGenerationDurations.length
    ? falGenerationDurations.reduce((sum, seconds) => sum + seconds, 0)
    : approvedShotsCount ? 0 : Math.max(0.5, Number(project.duration) || 10)
  const estimatedFalClipCount = motionProvider !== 'fal' ? 0 : falGenerationDurations.length
    ? falGenerationDurations.reduce((count, seconds) => count + Math.ceil(seconds / falMaxClipSeconds), 0)
    : approvedShotsCount ? 0 : Math.ceil(Math.max(0.5, Number(project.duration) || 10) / falMaxClipSeconds)
  const estimatedFalSeconds = motionProvider !== 'fal' ? 0 : falGenerationDurations.length
    ? falGenerationDurations.reduce((sum, seconds) => sum + seconds, 0)
    : approvedShotsCount ? 0 : Math.max(0.5, Number(project.duration) || 10)
  const builtinBadgeState = motionProvider === 'fal' && falKeyReady ? 'ready' : 'checking'
  const builtinBadgeLabel = builtinBadgeState === 'ready' ? 'Fal Cloud Ready' : 'Select video provider'
  const canvasValue = `${project.width}x${project.height}`
  const hasCanvasPreset = CANVAS_PRESETS.some(preset => `${preset.width}x${preset.height}` === canvasValue)
  const activeWorkflowStep = workflowStep
  const navigateWorkflow = (step) => {
    setWorkflowStep(step)
    if (step === 'plan') {
      setInspectorTab('story')
      setIsInspectorOpen(true)
      window.setTimeout(() => document.getElementById('animation-story-brief')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 40)
    } else if (step === 'storyboard') {
      setInspectorTab('story')
      setIsInspectorOpen(true)
      window.setTimeout(() => document.getElementById('animation-shot-plan')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 40)
    } else if (step === 'generate') {
      setInspectorTab('render')
      setIsInspectorOpen(true)
    } else if (step === 'review') {
      setInspectorTab('assets')
      setIsInspectorOpen(true)
    } else {
      const latest = project.assets?.find(asset => asset.kind === 'video')
      if (latest) editProjectMedia({ mediaId: latest.mediaId, assetId: latest.id })
      else {
        setInspectorTab('assets')
        setIsInspectorOpen(true)
      }
    }
  }

  keyboardActionsRef.current = {
    onClose, isPlaying, undoProject, redoProject, pauseProject, playProject,
    currentTime, project, seekProject, isFullscreen, setIsFullscreen,
    showShortcuts, setShowShortcuts, stopProject, selectedLayerIds,
    upsertKeyframeAtTime, duplicateLayer, removeLayer,
  }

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
            <button type="button" className="animation-button animation-button--ghost" onClick={exportProjectBundle} disabled={bundleBusy} title="Export this project with its source clips and generated media">
              <FileDown size={14} /><span>{bundleBusy ? 'Bundling…' : 'Bundle'}</span>
            </button>
            <button type="button" className="animation-button animation-button--ghost" onClick={() => importRef.current?.click()} title="Import an editable Yogatik project file">
              <FileUp size={14} /><span>Import</span>
            </button>
            <input ref={importRef} type="file" accept=".json,.yogatik-animation.json,.zip,application/json,application/zip" onChange={importProjectFile} hidden aria-label="Import animation project or media bundle" />
            <input ref={imageLayerImportRef} type="file" accept="image/jpeg,image/png,image/webp" onChange={importImageLayer} hidden aria-label="Import image as animation layer" />
          </div>

          <div className="animation-toolbar-group" role="group" aria-label="Project versions">
            <button type="button" className="animation-button animation-button--ghost" onClick={createProjectVersion} disabled={versionBusy} title="Save a named point-in-time project version">
              <History size={14} /><span>{versionBusy ? 'Saving…' : 'Save version'}</span>
            </button>
            <select className="animation-version-picker" value={selectedVersionId} onChange={event => setSelectedVersionId(event.target.value)} aria-label="Choose a saved project version">
              <option value="">Versions ({projectVersions.length})</option>
              {projectVersions.map(version => <option key={version.id} value={version.id}>{new Date(version.createdAt).toLocaleString()} · {version.note || 'Saved version'}</option>)}
            </select>
            <button type="button" className="animation-button animation-button--ghost" onClick={restoreProjectVersion} disabled={!selectedVersionId || versionBusy} title="Restore the selected saved version">
              <History size={14} /><span>Restore</span>
            </button>
          </div>

          <button
            type="button"
            className={`animation-engine-pill is-${builtinBadgeState}`}
            onClick={() => setInspectorTab('render')}
            title="Video generation uses the selected cloud model; local video models are not supported."
            aria-label={`Renderer status: ${builtinBadgeLabel}`}
          >
            <span className="animation-engine-pill__dot" />
            <span>{builtinBadgeLabel}</span>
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

      <nav className="animation-workflow" aria-label="Creation workflow">
        {[
          { id: 'plan', number: '1', label: 'Brief', done: Boolean(project.story.logline.trim()) },
          { id: 'storyboard', number: '2', label: 'Storyboard', done: project.story.shots.length > 0 },
          { id: 'generate', number: '3', label: 'Generate', done: project.story.shots.some(shot => (shot.takes || []).length > 0) || Boolean(project.assets?.length) },
          { id: 'review', number: '4', label: 'Assets', done: Boolean(project.assets?.length) },
          { id: 'finish', number: '5', label: 'Edit & export', done: false },
        ].map(step => (
          <button
            type="button"
            key={step.id}
            className={`animation-workflow__step${activeWorkflowStep === step.id ? ' is-active' : ''}${step.done ? ' is-done' : ''}`}
            aria-current={activeWorkflowStep === step.id ? 'step' : undefined}
            onClick={() => navigateWorkflow(step.id)}
          >
            <span className="animation-workflow__number">{step.done ? <CheckCircle2 size={14} /> : step.number}</span>
            <span>{step.label}</span>
          </button>
        ))}
        <span className="animation-workflow__hint">Draft → approve → render → choose a take → finish</span>
      </nav>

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
              onClick={() => { setInspectorTab('story'); setWorkflowStep('plan') }}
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
              onClick={() => { setInspectorTab('scene'); setWorkflowStep('review') }}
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
              onClick={() => { setInspectorTab('audio'); setWorkflowStep('review') }}
            >
              <Volume2 size={14} />
              <span>Audio</span>
              <span className="animation-count">{project.audioTracks.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={inspectorTab === 'assets'}
              className={`animation-inspector__tab${inspectorTab === 'assets' ? ' is-active' : ''}`}
              onClick={() => { setInspectorTab('assets'); setWorkflowStep('review') }}
            >
              <Film size={14} />
              <span>Assets</span>
              <span className="animation-count">{projectAssetItems.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={inspectorTab === 'render'}
              className={`animation-inspector__tab${inspectorTab === 'render' ? ' is-active' : ''}`}
              onClick={() => { setInspectorTab('render'); setWorkflowStep('generate') }}
            >
              <Sparkles size={14} />
              <span>Render</span>
              <span className={`animation-tab-dot is-${builtinBadgeState}`} />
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

                <section className="animation-card" id="animation-story-brief">
                  <div className="animation-card__head">
                    <span className="animation-card__title">Story Brief</span>
                    <span className="animation-stage-badge">Director · {onlineProviders.find(provider => provider.id === onlineLlmProvider)?.name || onlineLlmProvider}</span>
                  </div>
                  <div className="animation-grid-2 animation-director-model">
                    <label className="animation-field">
                      <span>Story director provider</span>
                      <select
                        value={onlineLlmProvider}
                        onChange={event => { setOnlineLlmProvider(event.target.value); setOnlineLlmModel('') }}
                        disabled={!providerSelectionReady || storyboardBusy || animationBusy || productionBusy}
                      >
                        {onlineProviders.map(provider => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
                      </select>
                    </label>
                    <label className="animation-field">
                      <span>Director model</span>
                      <select value={onlineLlmModel} onChange={event => setOnlineLlmModel(event.target.value)} disabled={!providerSelectionReady || storyboardBusy || animationBusy || productionBusy}>
                        <option value="">Provider default ({onlineProviders.find(provider => provider.id === onlineLlmProvider)?.defaultModel || 'auto'})</option>
                        {resolvedOnlineModel && !onlineProviders.find(provider => provider.id === onlineLlmProvider)?.models.includes(resolvedOnlineModel) && <option value={resolvedOnlineModel}>{resolvedOnlineModel} · current chat model</option>}
                        {(onlineProviders.find(provider => provider.id === onlineLlmProvider)?.models || []).map(model => <option key={model} value={model}>{model}</option>)}
                      </select>
                    </label>
                  </div>
                  <label className="animation-field">
                    <span>Logline</span>
                    <textarea value={project.story.logline} onChange={event => updateStory('logline', event.target.value)} placeholder="Who wants what, and what stands in their way?" maxLength={2000} rows={2} />
                  </label>
                  <label className="animation-field">
                    <span>Visual direction</span>
                    <textarea value={project.story.styleGuide} onChange={event => updateStory('styleGuide', event.target.value)} placeholder="Palette, lighting, materials, camera language…" maxLength={4000} rows={2} />
                  </label>
                  <div className="animation-llm-team" aria-label="Creative LLM review team">
                    <div className="animation-llm-team__head">
                      <div>
                        <strong><Users size={13} /> Creative LLM team</strong>
                        <small>Specialist reviews run in parallel. Each adds a provider call; the Director makes one consolidation call.</small>
                      </div>
                      <span className="animation-stage-badge">{storyReviewers.length}/3 reviewers</span>
                    </div>
                    <div className="animation-llm-team__add">
                      <select aria-label="Choose a reviewer model" value={storyReviewerCandidate} onChange={event => setStoryReviewerCandidate(event.target.value)} disabled={storyboardBusy || storyReviewers.length >= 3}>
                        <option value="">Choose a model to add…</option>
                        {storyReviewerOptions.map(option => <option key={option.value} value={option.value}>{option.providerName} · {option.model}</option>)}
                      </select>
                      <button type="button" className="animation-button animation-button--ghost" onClick={addStoryReviewer} disabled={storyboardBusy || !storyReviewerCandidate || storyReviewers.length >= 3}>Add reviewer</button>
                    </div>
                    {storyReviewers.length > 0 && (
                      <div className="animation-llm-team__list">
                        {storyReviewers.map((reviewer, index) => (
                          <div className="animation-llm-team__reviewer" key={reviewer.id}>
                            <span title={`${reviewer.provider} · ${reviewer.model}`}>{onlineProviders.find(provider => provider.id === reviewer.provider)?.name || reviewer.provider} · {reviewer.model}</span>
                            <select aria-label={`Reviewer ${index + 1} role`} value={reviewer.role} onChange={event => setStoryReviewers(current => current.map(item => item.id === reviewer.id ? { ...item, role: event.target.value } : item))} disabled={storyboardBusy}>
                              {STORY_REVIEW_ROLES.map(role => <option key={role.id} value={role.id}>{role.label}</option>)}
                            </select>
                            <button type="button" className="animation-shot__remove" aria-label={`Remove reviewer ${index + 1}`} onClick={() => setStoryReviewers(current => current.filter(item => item.id !== reviewer.id))} disabled={storyboardBusy}>Remove</button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="animation-video-target">
                    <div>
                      <strong><Film size={13} /> Video generation target</strong>
                      <span>{selectedFalVideoModel ? `${selectedFalVideoModel.name} · ${selectedFalVideoModel.provider} via Fal` : 'Choose a video model'}</span>
                    </div>
                    <button type="button" className="animation-button animation-button--ghost" onClick={() => { setMotionProvider('fal'); setInspectorTab('render') }}>Configure</button>
                    <small>The director writes each shot for this target. Approved shots become generated footage in Render.</small>
                  </div>
                  <div className="animation-story-actions">
                    <button type="button" className="animation-button animation-button--primary-tonal" onClick={handleGenerateStoryboard} disabled={storyboardBusy || !project.story.logline.trim()}>
                      <Sparkles size={14} /><span>{storyboardBusy ? 'Coordinating LLM team…' : storyReviewers.length ? 'Generate coordinated shot plan' : 'Generate shot plan'}</span>
                    </button>
                    <small>Creates editable shots, character locks, continuity notes, and per-shot video prompts. Optional reviewers check story, continuity, and cinematography before the Director finalizes the plan.</small>
                  </div>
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
                          <button type="button" className="animation-shot__status" onClick={() => generateReferenceImage('character', character.id)} disabled={imageBusyId === `character:${character.id}`}>
                            <Sparkles size={12} /> {imageBusyId === `character:${character.id}` ? 'Generating…' : 'Generate look'}
                          </button>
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

                <section className="animation-card" id="animation-shot-plan">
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
                          <span>Video generation prompt</span>
                          <textarea aria-label={`Shot ${index + 1} video generation prompt`} value={shot.motionPrompt || ''} onChange={event => updateShot(shot.id, 'motionPrompt', event.target.value)} placeholder="Subject, continuous action, composition, lighting, camera move, and visual style" rows={3} />
                          <small>Sent to the selected video model when this shot is rendered. Edit it before approving for precise control.</small>
                        </label>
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
                          <button type="button" className="animation-shot__status" onClick={() => generateReferenceImage('shot', shot.id)} disabled={imageBusyId === `shot:${shot.id}`}>
                            <Sparkles size={12} /> {imageBusyId === `shot:${shot.id}` ? 'Generating…' : 'Generate frame'}
                          </button>
                          {shot.referenceImage && (
                            <button type="button" className="animation-reference-clear" onClick={() => updateShot(shot.id, 'referenceImage', '')}>Clear</button>
                          )}
                        </div>
                        {shot.referenceImage?.startsWith('data:image/') && (
                          <img className="animation-reference-thumb" src={shot.referenceImage} alt={`${shot.title || 'Shot'} storyboard`} />
                        )}
                        <div className="animation-upload-row animation-footage-row">
                          <label className="animation-upload-btn">
                            <Film size={13} />
                            <span>{shot.motionClipName ? 'Replace source footage' : 'Attach source footage'}</span>
                            <input type="file" accept="video/*" hidden onChange={event => attachShotFootage(shot.id, event)} />
                          </label>
                          {shot.motionClipMediaId && (
                            <>
                              <button type="button" className="animation-shot__status" onClick={() => loadShotFootagePreview(shot)}>{storyFootagePreviews[shot.id] ? 'Source loaded' : 'Preview source'}</button>
                              <button type="button" className="animation-shot__status" onClick={() => updateShot(shot.id, 'selectedTakeId', '')}>Use source in final cut</button>
                              <button type="button" className="animation-reference-clear" onClick={() => { updateShot(shot.id, 'motionClipMediaId', null); updateShot(shot.id, 'motionClipName', '') }}>Use generated motion</button>
                            </>
                          )}
                        </div>
                        {shot.motionClipMediaId && <small className="animation-footage-name">Source clip: {shot.motionClipName || `Media ${shot.motionClipMediaId}`}. Rendering this shot will use the attached footage.</small>}
                        {storyFootagePreviews[shot.id] && <video className="animation-footage-preview" controls preload="metadata" src={storyFootagePreviews[shot.id]} />}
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
                                <small>{new Date(take.createdAt || Date.now()).toLocaleString()} · {take.provider || 'renderer'}{take.model ? ` · ${take.model}` : ''}{take.durationSeconds ? ` · ${take.durationSeconds.toFixed(1)}s` : ''}{take.seed !== null && take.seed !== undefined ? ` · seed ${take.seed}` : ''}</small>
                              </div>
                              <button type="button" className={`animation-shot__status${shot.selectedTakeId === take.id ? ' is-approved' : ''}`} onClick={() => updateShot(shot.id, 'selectedTakeId', take.id)}>
                                {shot.selectedTakeId === take.id ? 'Selected for final cut' : 'Use in final cut'}
                              </button>
                              {takePreviews[take.id]
                                ? <a className="animation-take-download" href={takePreviews[take.id]} download={`${(shot.title || 'shot').replace(/[^\w-]+/g, '_')}-take-${takeIndex + 1}.mp4`}>Download</a>
                                : <button type="button" className="animation-take-download" onClick={() => previewTake(take)}>Load preview</button>}
                              {takePreviews[take.id] && <video controls preload="metadata" src={takePreviews[take.id]} />}
                              {take.warning && <small className="animation-engine-status__warning">{take.warning}</small>}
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
                      <div className="animation-output-actions">
                        <button type="button" className="animation-shot__status" onClick={() => downloadProjectMedia({ mediaId: result.mediaId, assetId: result.assetId, src: result.src, name: result.title })}>Download MP4</button>
                        <button type="button" className="animation-shot__status" onClick={() => editProjectMedia({ mediaId: result.mediaId, assetId: result.assetId, src: result.src })}>Edit in Video Studio</button>
                      </div>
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

            {inspectorTab === 'assets' && (
              <div className="animation-inspector__pane">
                <section className="animation-card">
                  <div className="animation-card__head">
                    <span className="animation-card__title"><Film size={14} /> Project media library</span>
                    <div className="animation-card__actions">
                      <button type="button" className="animation-button animation-button--ghost" onClick={exportCaptions} title="Export captions for approved shots as an SRT file">
                        <FileDown size={13} /><span>Captions (.srt)</span>
                      </button>
                      <span className="animation-count">{projectAssetItems.length}</span>
                    </div>
                  </div>
                  <p className="animation-helper-copy">Reference art, attached footage, rendered takes and final outputs stay linked to this local project.</p>
                  {projectAssetItems.length === 0 ? (
                    <div className="animation-empty-state">
                      <strong>No project assets yet</strong>
                      <p>Generate or import a storyboard reference, attach source footage, or render a take to build your media library.</p>
                    </div>
                  ) : (
                    <div className="animation-assets-grid">
                      {projectAssetItems.map(asset => {
                        const preview = asset.src || assetPreviews[asset.id]
                        return (
                          <article className="animation-asset-card" key={asset.id}>
                            <div className="animation-asset-card__preview">
                              {asset.kind === 'image'
                                ? preview ? <img src={preview} alt={asset.name} /> : <ImagePlus size={24} />
                                : preview ? <video controls preload="metadata" src={preview} /> : <Film size={24} />}
                            </div>
                            <strong title={asset.name}>{asset.name}</strong>
                            <small>{asset.source || 'project asset'}{asset.model ? ` · ${asset.model}` : ''}{asset.selected ? ' · selected take' : ''}</small>
                            <div className="animation-output-actions">
                              {!preview && <button type="button" className="animation-shot__status" onClick={() => loadProjectAssetPreview(asset)}>Load preview</button>}
                              {asset.kind === 'video' && <button type="button" className="animation-shot__status" onClick={() => downloadProjectMedia({ mediaId: asset.mediaId, assetId: asset.id, src: preview, name: asset.name })}>Download</button>}
                              {asset.kind === 'video' && <button type="button" className="animation-shot__status" onClick={() => editProjectMedia({ mediaId: asset.mediaId, assetId: asset.id, src: preview })}>Edit</button>}
                              {asset.source === 'take' && asset.shotId && <button type="button" className="animation-shot__status" onClick={() => updateShot(asset.shotId, 'selectedTakeId', asset.takeId)}>{asset.selected ? 'Selected' : 'Use take'}</button>}
                            </div>
                          </article>
                        )
                      })}
                    </div>
                  )}
                </section>
              </div>
            )}

            {inspectorTab === 'render' && (
              <div className="animation-inspector__pane">
                <section className="animation-engine-status" aria-live="polite">
                  <strong><Cpu size={14} /> Creation engines</strong>
                  <p>Choose the Director LLM and video generator separately. NVIDIA is available for shot planning and Cosmos3 Nano video generation; Fal provides its own video model catalog.</p>
                </section>

                <section className="animation-card">
                  <div className="animation-card__head">
                    <span className="animation-card__title"><Sparkles size={14} /> Video + Audio</span>
                    <div className="animation-card__actions">
                      <button type="button" className="animation-button animation-button--ghost" onClick={exportCaptions} title="Export captions for approved shots as an SRT file">
                        <FileDown size={13} /><span>Captions (.srt)</span>
                      </button>
                      <span className="animation-stage-badge">{audioMode === 'tts' ? 'TTS' : 'Music'}</span>
                    </div>
                  </div>
                  <label className="animation-field">
                    <span>Video generator</span>
                    <select aria-label="Video generator" value={motionProvider} onChange={event => setMotionProvider(event.target.value)} disabled={animationBusy || productionBusy}>
                      <option value="online-llm">Editable 2D animation · text LLM</option>
                      <option value="fal">Fal Cloud · generative video (paid)</option>
                      <option value="nvidia">NVIDIA · Cosmos3 Nano video</option>
                    </select>
                    <small>
                      {motionProvider === 'online-llm'
                        ? 'Uses the selected Director LLM and shared key to create editable canvas motion. Choose a video provider here to generate footage.'
                        : motionProvider === 'nvidia'
                          ? 'Generates short text-to-video or storyboard-image-to-video clips with NVIDIA Cosmos3 Nano, using the NVIDIA key shared with main chat.'
                          : 'Generates motion footage for each unfilled storyboard shot with the selected Fal video model. Add a Fal key in Creative Media Studio; provider usage is billed.'}
                    </small>
                  </label>
                  <>
                      <div className="animation-grid-2 animation-director-model">
                        <label className="animation-field">
                          <span>Video director provider</span>
                          <select
                            aria-label="Video director provider"
                            value={onlineLlmProvider}
                            onChange={event => { setOnlineLlmProvider(event.target.value); setOnlineLlmModel('') }}
                            disabled={!providerSelectionReady || storyboardBusy || animationBusy || productionBusy}
                          >
                            {onlineProviders.map(provider => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
                          </select>
                        </label>
                        <label className="animation-field">
                          <span>Video director model</span>
                          <select
                            aria-label="Video director model"
                            value={onlineLlmModel}
                            onChange={event => setOnlineLlmModel(event.target.value)}
                            disabled={!providerSelectionReady || storyboardBusy || animationBusy || productionBusy || !selectedOnlineProvider}
                          >
                            <option value="">Provider default ({selectedOnlineProvider?.defaultModel || 'auto'})</option>
                            {resolvedOnlineModel && !selectedOnlineProvider?.models.includes(resolvedOnlineModel) && <option value={resolvedOnlineModel}>{resolvedOnlineModel} · current chat model</option>}
                            {(selectedOnlineProvider?.models || []).map(model => <option key={model} value={model}>{model}</option>)}
                          </select>
                        </label>
                      </div>
                      <div className="animation-engine-provider-tools">
                        <span className={selectedOnlineProvider?.available ? 'is-ready' : 'is-missing'} role="status" aria-live="polite">
                          {selectedOnlineProvider?.noKey
                            ? 'No API key required'
                            : onlineProviderCatalog[onlineLlmProvider]
                              ? selectedOnlineProvider?.available ? 'Saved key shared with main chat' : 'No saved key for this provider'
                              : providerCatalogBusy ? 'Checking saved key…' : 'Provider status not loaded'}
                        </span>
                        <div className="animation-engine-provider-tools__actions">
                          <button type="button" className="animation-button animation-button--ghost" onClick={refreshProviderCatalog} disabled={providerCatalogBusy}>
                            {providerCatalogBusy ? 'Checking…' : 'Refresh status'}
                          </button>
                          <button
                            type="button"
                            className="animation-button animation-button--ghost"
                            onClick={() => onManageProviders
                              ? onManageProviders()
                              : showToast(setToasts, 'info', 'Manage shared providers', 'Open Providers & Keys in the main Yogatik window. Saved provider keys are shared with Animation Studio.')}
                          >Manage Providers &amp; Keys</button>
                        </div>
                      </div>
                      <p className="animation-helper-copy">These provider/model fields select the Director LLM for storyboards and shot prompts. The Video generator and Video model selectors control rendered footage. You can use NVIDIA in both roles.</p>
                  </>
                  {motionProvider === 'fal' && (
                    <>
                      <p className="animation-engine-credential">
                        <span className={falKeyReady ? 'is-ready' : 'is-missing'}>{falKeyReady ? 'Fal key connected' : 'Fal key not connected'}</span>
                        <button type="button" className="animation-button animation-button--ghost" onClick={refreshFalKeyStatus}>Check status</button>
                      </p>
                      <label className="animation-field">
                        <span>Fal video model</span>
                        <select value={cloudMotionModel} onChange={event => setCloudMotionModel(event.target.value)} disabled={animationBusy || productionBusy}>
                          {falVideoModels.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}
                        </select>
                      </label>
                      {selectedFalVideoModel && <p className="animation-model-capabilities"><strong>{selectedFalVideoModel.name}</strong> · {selectedFalVideoModel.description} Supported lengths: {(selectedFalVideoModel.durations || []).join(', ')}. Ratios: {(selectedFalVideoModel.aspectRatios || []).join(', ')}. {selectedFalVideoModel.supportsStartFrame ? 'Accepts a storyboard/character start frame.' : 'Text-to-video only in this workflow.'}</p>}
                      <p className="animation-render-estimate"><strong>Render estimate:</strong> up to {estimatedFalClipCount} generated clip{estimatedFalClipCount === 1 ? '' : 's'} / {estimatedFalSeconds.toFixed(1)}s of model output; {selectedClipReuseCount} approved shot{selectedClipReuseCount === 1 ? '' : 's'} reuse attached footage or a selected take. Fal USD pricing is model-specific and isn’t available from this endpoint, so check the current rate before a large batch.</p>
                    </>
                  )}
                  {motionProvider === 'nvidia' && (
                    <>
                      <p className="animation-engine-credential">
                        <span className={nvidiaVideoKeyReady ? 'is-ready' : 'is-missing'}>{nvidiaVideoKeyReady ? 'NVIDIA key shared with main chat' : 'NVIDIA key not connected'}</span>
                        <button type="button" className="animation-button animation-button--ghost" onClick={refreshNvidiaVideoKeyStatus}>Check status</button>
                      </p>
                      <label className="animation-field">
                        <span>NVIDIA video model</span>
                        <select value={nvidiaVideoModel} onChange={event => setNvidiaVideoModel(event.target.value)} disabled={animationBusy || productionBusy}>
                          {nvidiaVideoModels.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}
                        </select>
                      </label>
                      <p className="animation-model-capabilities"><strong>Cosmos3 Nano</strong> · text-to-video and storyboard/character start-frame video generation. The current renderer generates clips up to 5 seconds and chains them to cover longer shots. NVIDIA must enable the Cosmos3 Nano endpoint for your saved key.</p>
                      <p className="animation-render-estimate"><strong>Render estimate:</strong> up to {nvidiaEstimatedClipCount} NVIDIA-generated clip{nvidiaEstimatedClipCount === 1 ? '' : 's'} / {nvidiaEstimatedSeconds.toFixed(1)}s; {selectedClipReuseCount} approved shot{selectedClipReuseCount === 1 ? '' : 's'} reuse attached footage or a selected take.</p>
                      <div className="animation-engine-provider-tools__actions">
                        <button type="button" className="animation-button animation-button--ghost" onClick={() => onManageProviders
                          ? onManageProviders()
                          : showToast(setToasts, 'info', 'Manage shared providers', 'Open Providers & Keys in the main Yogatik window. Animation Studio uses the saved NVIDIA key from main chat.')}
                        >Manage Providers &amp; Keys</button>
                      </div>
                    </>
                  )}
                  <p className="animation-helper-copy">
                    {isTemporalVideoProvider
                      ? `Renders ${approvedShotsCount ? `${approvedShotsCount} approved storyboard shots` : 'one preview from your brief'} at ${project.width}×${project.height} and ${project.fps} fps.`
                      : `Uses the brief for an editable ${project.width}×${project.height} canvas animation at ${project.fps} fps.`}
                  </p>
                  <button
                    type="button"
                    className={`animation-button animation-button--export animation-render-button${animationBusy ? ' animation-button--busy' : ''}`}
                    onClick={productionBusy || (isTemporalVideoProvider && animationBusy)
                      ? cancelAnimationRender
                      : isTemporalVideoProvider && approvedShotsCount > 0 ? renderApprovedShots : handleGenerateAnimation}
                    disabled={audioBusy || (animationBusy && !isTemporalVideoProvider)}
                  >
                    <Sparkles size={14} />
                    <span>{productionBusy ? 'Cancel render' : animationBusy ? isTemporalVideoProvider ? 'Cancel video render' : 'Creating…' : isTemporalVideoProvider ? approvedShotsCount ? `Render approved sequence (${approvedShotsCount})` : 'Generate one-shot preview' : 'Create editable 2D animation'}</span>
                  </button>
                  {animationResult?.video_url && (
                    <div className="animation-production-result">
                      <span>Generated animation</span>
                      <video controls preload="metadata" src={animationResult.video_url} />
                      <div className="animation-output-actions">
                        <button type="button" className="animation-shot__status" onClick={() => downloadProjectMedia({ mediaId: animationResult.media_id, assetId: animationResult.assetId, src: animationResult.video_url, name: project.name })}>Download MP4</button>
                        <button type="button" className="animation-shot__status" onClick={() => editProjectMedia({ mediaId: animationResult.media_id, assetId: animationResult.assetId, src: animationResult.video_url })}>Edit in Video Studio</button>
                      </div>
                    </div>
                  )}
                  {animationResult && productionProgress && <p className="animation-production-status" role="status">{productionProgress}</p>}
                  {animationResult && productionNote && <p className="animation-production-note">{productionNote}</p>}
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
                      <div className="animation-output-actions">
                        <button type="button" className="animation-shot__status" onClick={() => downloadProjectMedia({ mediaId: result.mediaId, assetId: result.assetId, src: result.src, name: result.title })}>Download MP4</button>
                        <button type="button" className="animation-shot__status" onClick={() => editProjectMedia({ mediaId: result.mediaId, assetId: result.assetId, src: result.src })}>Edit in Video Studio</button>
                      </div>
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
