import React, { useState, useRef, useEffect, useCallback, useMemo, useDeferredValue, startTransition } from 'react'
import ReactDOM from 'react-dom'
import { ErrorBoundary } from './components/ErrorBoundary'
import { Send, Plus, Sun, Moon, Upload, Menu, X, Trash2, Plug, LogIn, LogOut, User, UserRoundPlus, Square, Download, DownloadCloud, Share2, Sparkles, Mic, Wrench, Smartphone, AlertTriangle, Globe, FileText, Film, Search, Pencil, RefreshCw, ChevronDown, ChevronUp, Key, Cloud, Zap, GitCompare, Radio, Sliders, Cpu, Folder, Star, Tag, Clock, Monitor, Activity, Bot, ListPlus, Edit2, PanelLeft, TerminalSquare, Compass, CheckCircle2, PlayCircle, ShieldCheck, Shield, ShieldAlert, ShieldOff, Play, ExternalLink, TrendingUp, Package, Lock, Archive, GitBranch, Workflow } from 'lucide-react'
import { streamMessage, stopGeneration, stopGenerationMatching, enhancePromptText, uploadDocument, getModels, removeProvider, testProvider, saveProviderApiKey, logout, getMe, getConversations, getConversation, deleteConversation, getTemplates, requestTTS, stopTTS, listDocuments, removeDocument, createConversation, saveMessage, renameConversation, updateConversationFolder, updateConversationTags, updateConversationModel, trimConversationFrom, getActiveProvider, setActiveProvider, getActiveModel, setActiveModel, getAllProviderStatus, ensureTested, autoPickModel, getTools, setToolEnabled, setToolsEnabledBulk, getPrefs, setPref, getTodayUsage, getProjects, createProject, deleteProject, getActiveProject, setActiveProject, hasAcceptedTerms, acceptTerms, downloadBackup, restoreBackup, getMeasuredModels, isRetiredModelError, pruneRetiredModel, getAllKeyInfo, forgetApiKey, getLiveConfig, checkGoogleRedirect, authRedirectPending, hasAnyProviderKey, getStoredProvider, getVisionStatus, syncCloudKeys, createTemplate, updateTemplate, deleteTemplate, addCustomModelToProvider } from './api'
import { isDesktop, addRoot, listRoots, listRootsByConversation, removeRoot, setPrimaryRoot, rebindChatRoots, unbindChatRoots, setWorkspaceContext } from './tools/localFs'
import { getFavoriteLocations, removeFavoriteLocation, isFavoriteLocation, toggleFavoriteLocation, getRecentLocations, recordRecentLocation } from './tools/favoriteLocations'
import { setUserQuestionHandler } from './tools/askUser'
import { setSecretRequestHandler } from './tools/requestSecret'
import {
  detectProviderSwitch,
  buildPortableHandoff,
  listPromptStashes,
  stashPrompt,
  popPromptStash,
  normalizeContextChip,
  formatContextChipsBlock,
} from './portableHandoff'
import { useToast } from './hooks/useToast'
import { useKeyboard, useKeyboardBodyClass } from './hooks/useKeyboard.jsx'
import { rebindChatScope } from './chatScope'
import { playCue, configureSoundCues } from './soundCues'
import { runMultiAgentDebate } from './multiAgent'
import { startActivityTurn, publishStream, publishStep, endActivityTurn, setActivityConversation } from './activityStream'
import { summariseToolResults } from './toolSummary'
import { YogatikLogo } from './components/YogatikLogo'
import { ToolResultCard, TOOL_ICONS } from './components/ToolResultCard'
import { ToolCatalog } from './components/ToolCatalog'
import { LocalDiffusionPanel } from './components/LocalDiffusionPanel'
import { ContextMeter } from './components/ContextMeter'
import { isReasoningModelId, normalizeEffortLevel } from './effort'
import { forceSettleAll } from './toolStatus'
import { announce, announceAssertive } from './components/A11yAnnouncer'
import { SkipLink } from './a11y/A11yComponents'
import { SafeBranch } from './safeRender'
import { trackConversation, trackSlashCommand, trackLiveSession, getExpertiseLevelSync, subscribeExpertise } from './expertiseTracker'
import CrisisCard from './components/CrisisCard'
import { getProactiveCheckin, markCheckinShown } from './proactive'
import { recordTurn } from './adaptation'
import { startTurn } from './telemetry'
import { downloadChat } from './chatExport'
import { MessageBubble } from './components/MessageBubble'
import { StreamingMessage } from './components/StreamingMessage'
import { ArtifactCanvas } from './components/ArtifactCanvas'
import { VoiceDictationButton } from './components/VoiceDictationButton'
// [tv-voice] 10-foot hands-free input overlay (self-gates on data-device="tv" + the tvVoice toggle)
import { TvVoiceOverlay } from './components/TvVoiceOverlay'
import { Modal } from './components/Modal'
import { Button } from './design-system/components/Button'
import { TERMS_VERSION, CONTACT_EMAIL } from './components/TermsModal'
import { ModelPicker } from './components/ModelPicker'
import { ThinkingEffortPicker } from './components/ThinkingEffortPicker'
import { ProviderPicker } from './components/ProviderPicker'
import { PersonaPicker } from './components/PersonaPicker'
import { StylePicker } from './components/StylePicker'
import { getWorkflows } from './workflows' // ── [proactive-scheduler] ── scheduled runs resolve their workflow through here (manual runs go via runWorkflowCore below)
import { FloatingCompanion } from './components/FloatingCompanion'
import { ActiveTimerIndicator } from './components/ActiveTimerIndicator'
import { openDocumentPip, closeDocumentPip, isDocumentPipSupported, getPipMount } from './pipCompanion'
import { getDiagnosticsReport, diagnoseError, logWatchdogEvent } from './errorLog'
import { assessResponse, isRetryableError, retryDelay, continuationPrompt } from './responseWatchdog'
import { isDbClosedError } from './db'
import { resolveFeatures, isEnabled } from './features.jsx'
import { registerPrefsApplier } from './prefsSync'
// New chat UI components
import { setLocalVLMConsent } from './vision/localVLM'
import { setSegmentConsent } from './vision/sam'
import { setDetectorConsent } from './vision/detect'
import { setSemanticConsent } from './semantic'
import { looksVisionCapable } from './vision/capability'
import { getProviders as getLLMProviders, normalizeModelName, preconnectProvider, classifyQueryIntent, getSuggestedRoute } from './llm'
import { DASHBOARD_KEYS, DASHBOARD_TITLES, dashboardPath, dashboardKeyFromPath, isValidRoute } from './dashboardRoutes'
import { prepareImage, isImageFile, imageFromClipboard, imageFromDrop } from './vision/attach'
import { registerServiceWorker } from './pwa'
import { enqueueOutbox, flushOutbox } from './offlineQueue'
import { requestPersistence, storageReport } from './storage'
import { DEFAULT_LOCAL_MODEL, webGpuDetails, loadLocalModel, LOCAL_MODELS, isLocalReady, isLocalModelCached } from './localLLM'
import { isDirectTimeQuery } from './timeQuery'
import { isInstalledApp, shareYogatik, nativeShareAvailable } from './share'
import { conversationPlacementForGroup, groupConversationsByProject } from './convGroups'
import { shouldNotifyTurn, notificationBody, notificationTitle, cleanReply } from './desktopNotify'
// ── [proactive-scheduler] ── runtime for user-approved scheduled workflows.
// Creation is UI-only (ScheduledPanel); this module wires the drain ticker +
// completion notifications in ONE delimited effect below.
import { backgroundWorkers } from './backgroundWorkers'
import { executeWorkflowAgainstAgent, createAgentPromptRunner } from './runWorkflowCore'
import { setPermissionPrompt } from './permissions'
import { setLocaleOverrides, overridesFromPrefs, applyDocumentLocale } from './locale'
import {
  entitlement, loadEntitlement, refreshEntitlement, signOutEntitlement,
  pollForUpgrade, isPro,
  onEntitlementChange, isPersonalEdition,
} from './entitlement'
import * as terminalStore from './terminal/terminalStore'
import { startTerminalStream } from './terminal/useTerminal'
import PermissionPrompt from './components/PermissionPrompt'
import { APP_VERSION, hasSeenCurrentVersion } from './version'
import { AdSenseBanner } from './components/AdSenseBanner'
import { TagModal } from './components/TagModal'
import { FolderModal } from './components/FolderModal'
import MultiLlmPicker from './components/MultiLlmPicker'
import { DEFAULT_MAX_CANDIDATE_MODELS, DEFAULT_MAX_PARALLEL_MODELS, DEFAULT_ORCHESTRATION_MODE, orchestrateMultiLlm, stopMultiLlm } from './multiLlmOrchestrator'
import { getImpeccableSystemPrompt } from './impeccableContext'
import { safeLazy } from './utils/safeLazy'
import { prewarmToolsFromInput } from './tools/toolPrewarm'
import { initDeviceClass } from './deviceClass'
import { formatLatency, getStatusIcon, formatDirectTimeAnswer, WINDOW_STEP, SUGGESTIONS } from './appHelpers'

// Code-split heavy modals and auxiliary views on demand with auto-retry and cache-bust on new deploys
const BrowserPanel = safeLazy(() => import('./components/BrowserPanel').then(m => ({ default: m.BrowserPanel })))
const ActivityPanel = safeLazy(() => import('./components/ActivityPanel').then(m => ({ default: m.ActivityPanel })))
const DataDashboard = safeLazy(() => import('./components/DataDashboard'))
const TorrentManagerModal = safeLazy(() => import('./components/TorrentManagerModal'))
const OnboardingModal = safeLazy(() => import('./components/OnboardingModal'))
const AuthModal = safeLazy(() => import('./components/AuthModal').then(m => ({ default: m.AuthModal })))
const ProviderModal = safeLazy(() => import('./components/ProviderModal').then(m => ({ default: m.ProviderModal })))
const SettingsModal = safeLazy(() => import('./components/SettingsModal').then(m => ({ default: m.SettingsModal })))
const TermsModal = safeLazy(() => import('./components/TermsModal').then(m => ({ default: m.TermsModal })))
// LocalModelPanel is no longer lazy-loaded from here: it sat imported and
// COMPLETELY UNREFERENCED (not even a JSX usage anywhere in this file) —
// the exact "written, reached by nothing" class this codebase keeps hitting,
// except here it also meant picking WebLLM's `local` provider from the quick
// switcher activated a 350MB-1.7GB download with zero consent UI in front of
// it. SettingsModal now imports the real component directly and renders it
// in the provider's own card.
const CommandPalette = safeLazy(() => import('./components/CommandPalette').then(m => ({ default: m.CommandPalette })))
const ArenaView = safeLazy(() => import('./components/ArenaView').then(m => ({ default: m.ArenaView })))
const LiveEntryPoint = safeLazy(() => import('./components/LiveEntryPoint').then(m => ({ default: m.LiveEntryPoint })))
const PersonalisePanel = safeLazy(() => import('./components/PersonalisePanel').then(m => ({ default: m.PersonalisePanel })))
const SkillsPanel = safeLazy(() => import('./components/SkillsPanel').then(m => ({ default: m.SkillsPanel })))
const AgentsPanel = safeLazy(() => import('./components/AgentsPanel').then(m => ({ default: m.AgentsPanel })))
// The shared terminal timeline: agent commands AND yours, in one bottom
// drawer. Supersedes the old floating TerminalPanel, whose session was private
// to the panel and was killed when it closed.
const TerminalDrawer = safeLazy(() => import('./components/TerminalDrawer'))
const SchedulerPanel = safeLazy(() => import('./components/SchedulerPanel').then(m => ({ default: m.SchedulerPanel })))
const MacroAutomationPanel = safeLazy(() => import('./components/MacroAutomationPanel'))
const DeepResearch = safeLazy(() => import('./components/DeepResearch'))
const ReasoningMode = safeLazy(() => import('./components/ReasoningMode'))
const CustomBotBuilder = safeLazy(() => import('./components/CustomBotBuilder'))
const CollaborativeCanvas = safeLazy(() => import('./components/CollaborativeCanvas'))
const ComputerUseAgent = safeLazy(() => import('./components/ComputerUseAgentNew'))
const FineTuning = safeLazy(() => import('./components/FineTuning'))
const SSOAdmin = safeLazy(() => import('./components/SSOAdmin'))
const SubAgentRunnerPanel = safeLazy(() => import('./components/SubAgentRunnerPanel').then(m => ({ default: m.SubAgentRunnerPanel })))
const AutoSkillsPanel = safeLazy(() => import('./components/AutoSkillsPanel').then(m => ({ default: m.AutoSkillsPanel })))
const FileEditorModal = safeLazy(() => import('./components/FileEditorModal').then(m => ({ default: m.FileEditorModal })))
// The docked workspace (explorer / search / source control / editor). Lazy and
// gated at the RENDER SITE below, not self-gated: rendering a React.lazy
// component downloads its chunk immediately, and this one pulls CodeMirror.
const WorkspaceDock = safeLazy(() => import('./components/WorkspacePanel').then(m => ({ default: m.WorkspaceDock })))
// Lazy and gated at the render site: most sessions never open it, and the
// pricing tables are dead weight in the first paint if they are not.
const UpgradeModal = safeLazy(() => import('./components/UpgradeModal'))
const DemoModal = safeLazy(() => import('./components/DemoModal').then(m => ({ default: m.DemoModal })))
const Tour = safeLazy(() => import('./components/Tour').then(m => ({ default: m.Tour })))
const AppOverviewModal = safeLazy(() => import('./components/AppOverviewModal').then(m => ({ default: m.AppOverviewModal })))
const DownloadModal = safeLazy(() => import('./components/DownloadModal').then(m => ({ default: m.DownloadModal })))
const DiagnosticsModal = safeLazy(() => import('./components/DiagnosticsModal').then(m => ({ default: m.DiagnosticsModal })))
const BillingPanel = safeLazy(() => import('./components/BillingPanel'))
// The seven settings-family panels above (Personalise, Skills, Agents,
// Diagnostics, Billing) now share one full-page DashboardShell instead of
// each floating as its own modal. McpServers/PluginsManager were already
// "bare" content components (McpServers was only ever reached through the
// thin McpModal wrapper, or embedded directly inside PersonalisePanel) — the
// shell hosts them directly now, so McpModal itself is retired: nothing in
// this file imports it any more.
const DashboardShell = safeLazy(() => import('./components/DashboardShell').then(m => ({ default: m.DashboardShell })))
const AccountPage = safeLazy(() => import('./components/AccountPage').then(m => ({ default: m.AccountPage })))
const McpServersPage = safeLazy(() => import('./components/McpServers').then(m => ({ default: m.McpServers })))
const PluginsManagerPage = safeLazy(() => import('./components/PluginsManager').then(m => ({ default: m.PluginsManager })))
const DomainHubModal = safeLazy(() => import('./components/DomainHubModal').then(m => ({ default: m.DomainHubModal })))
const WhatsNewModal = safeLazy(() => import('./components/WhatsNewModal').then(m => ({ default: m.WhatsNewModal })))
const DesktopUpdateModal = safeLazy(() => import('./components/DesktopUpdateModal').then(m => ({ default: m.DesktopUpdateModal })))
const ShareSheet = safeLazy(() => import('./components/ShareSheet').then(m => ({ default: m.ShareSheet })))
const ShortcutsModal = safeLazy(() => import('./components/ShortcutsModal').then(m => ({ default: m.ShortcutsModal })))
const SlashCommandsMenu = safeLazy(() => import('./components/SlashCommandsMenu').then(m => ({ default: m.SlashCommandsMenu })))
const ContextMentionMenu = safeLazy(() => import('./components/ContextMentionMenu').then(m => ({ default: m.ContextMentionMenu })))
const StarterCards = safeLazy(() => import('./components/StarterCards').then(m => ({ default: m.StarterCards })))
const CitationGraphModal = safeLazy(() => import('./components/CitationGraphModal').then(m => ({ default: m.CitationGraphModal })))
const EvalDashboard = safeLazy(() => import('./components/EvalDashboard').then(m => ({ default: m.EvalDashboard })))
const TradingModal = safeLazy(() => import('./components/TradingModal').then(m => ({ default: m.TradingModal })))
const MediaStudioModal = safeLazy(() => import('./components/MediaStudioModal').then(m => ({ default: m.MediaStudioModal })))
const VideoStudioModal = safeLazy(() => import('./components/VideoStudioModal').then(m => ({ default: m.VideoStudioModal })))
const AnimationStudioModal = safeLazy(() => import('./animation-studio/index'))
const NodeWorkflowStudioModal = safeLazy(() => import('./components/NodeWorkflowStudio'))
const RagDocumentsModal = safeLazy(() => import('./components/RagDocumentsModal').then(m => ({ default: m.RagDocumentsModal })))
const FeatureCenter = safeLazy(() => import('./components/FeatureCenter'))
const ContextUsageModal = safeLazy(() => import('./components/ContextUsageModal').then(m => ({ default: m.ContextUsageModal })))
const SessionReplayModal = safeLazy(() => import('./components/SessionReplayModal').then(m => ({ default: m.SessionReplayModal })))
const PluginManagerModal = safeLazy(() => import('./components/PluginManagerModal').then(m => ({ default: m.PluginManagerModal })))
const CostTrackingModal = safeLazy(() => import('./components/CostTrackingPanel').then(m => ({ default: m.CostTrackingPanel })))


// ─── Main App ───
function fileChangeRecords(toolName, args = {}, result = {}) {
  const hasPartialBatchWrites = toolName === 'fs_batch_write' && Array.isArray(result?.written)
  if ((result?.success === false && !hasPartialBatchWrites) || (result?.error && !hasPartialBatchWrites) || result?.dry_run || args?.dry_run || args?.dryRun) return []

  const make = (path, operation, added, removed, journalId) => {
    if (typeof path !== 'string' || !path.trim()) return null
    if (operation !== 'Created' && added === 0 && removed === 0) return null
    return {
      path: path.trim(),
      operation,
      addedLines: Number.isFinite(added) ? Math.max(0, added) : null,
      removedLines: Number.isFinite(removed) ? Math.max(0, removed) : null,
      journalIds: journalId != null ? [journalId] : [],
    }
  }

  if (toolName === 'fs_batch_replace') {
    const rows = Array.isArray(result.results) ? result.results : []
    return rows.filter(row => row?.success !== false && !row?.error).map(row => make(
      row.path,
      'Edited',
      row.added_lines,
      row.removed_lines,
      row.journal_id,
    )).filter(Boolean)
  }

  if (toolName === 'fs_batch_write') {
    const rows = Array.isArray(result.written) ? result.written : []
    return rows.map(row => make(row.path, row.created ? 'Created' : 'Updated', row.added_lines, row.removed_lines, row.journal_id)).filter(Boolean)
  }

  const path = result.path || args.path || args.file || args.filepath || args.target_file
  if (!path) return []
  const operation = ['fs_write', 'fs_write_append', 'fs_atomic_write'].includes(toolName) && result.created ? 'Created'
    : toolName === 'fs_write' || toolName === 'fs_write_append' || toolName === 'fs_atomic_write' ? 'Updated'
      : 'Edited'
  const record = make(path, operation, result.added_lines, result.removed_lines, result.journal_id)
  return record ? [record] : []
}

function mergeFileChangeRecords(current = [], incoming = []) {
  const rows = [...current]
  const index = new Map(rows.map((row, i) => [row.path.replace(/\\/g, '/'), i]))
  for (const change of incoming) {
    const key = change.path.replace(/\\/g, '/')
    const existingIndex = index.get(key)
    if (existingIndex == null) {
      index.set(key, rows.length)
      rows.push(change)
      continue
    }
    const existing = rows[existingIndex]
    rows[existingIndex] = {
      ...existing,
      operation: existing.operation === 'Created' ? 'Created' : change.operation,
      addedLines: Number.isFinite(existing.addedLines) && Number.isFinite(change.addedLines) ? existing.addedLines + change.addedLines : null,
      removedLines: Number.isFinite(existing.removedLines) && Number.isFinite(change.removedLines) ? existing.removedLines + change.removedLines : null,
      journalIds: [...(existing.journalIds || []), ...(change.journalIds || [])],
    }
  }
  return rows
}

export default function App() {
  const [conversations, setConversations] = useState([{
    clientId: `c_def_${Date.now()}`,
    id: null,
    title: 'New Chat',
    messages: [],
    provider: 'nvidia',
    model: '',
    systemPrompt: '',
    persona: 'default',
    temperature: 1.0,
    webSearch: true,
    tools: true,
  }])
  const [activeArtifact, setActiveArtifact] = useState(null)
  const [activeIdx, setActiveIdx] = useState(0)
  const [input, setInput] = useState('')
  const [loadingMap, setLoadingMap] = useState({})
  // Streaming text is deliberately NOT React state. One setState per token
  // re-rendered the whole shell — sidebar, composer and every MessageBubble,
  // each re-running ReactMarkdown — for text that only appears in one div.
  // The text lives in a ref and is pushed imperatively into <StreamingMessage/>;
  // App state holds only "does this chat have text yet" (flips once per turn).
  const streamTextRef = useRef({})
  const streamViewRef = useRef(null)
  const [hasStreamMap, setHasStreamMap] = useState({})
  // Companion mode replaces the entire shell, so there is no shell to protect:
  // that surface takes the text as a plain prop.
  const [companionStreamText, setCompanionStreamText] = useState('')
  const [statusMap, setStatusMap] = useState({})
  const [streamIdMap, setStreamIdMap] = useState({})
  const [queuedMessagesMap, setQueuedMessagesMap] = useState({})
  const queuedMessagesRef = useRef({})
  queuedMessagesRef.current = queuedMessagesMap
  const [theme, setTheme] = useState(() => {
    try {
      const old = localStorage.getItem('bgkai_theme')
      const cur = localStorage.getItem('yogatik_theme')
      if (old && !cur) { localStorage.setItem('yogatik_theme', old); localStorage.removeItem('bgkai_theme') }
      const saved = localStorage.getItem('yogatik_theme')
      if (saved === 'dark' || saved === 'light' || saved === 'contrast') {
        return saved
      }
      if (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
        return 'dark'
      }
    } catch {}
    return 'light'
  })

  const handleToggleTheme = useCallback(() => {
    setTheme(t => {
      const next = t === 'dark' ? 'light' : 'dark'
      try {
        localStorage.setItem('yogatik_theme', next)
        localStorage.setItem('yogatik_theme_explicit', 'true')
      } catch {}
      return next
    })
  }, [])

  const handleSetTheme = useCallback((newTheme) => {
    try {
      localStorage.setItem('yogatik_theme', newTheme)
      localStorage.setItem('yogatik_theme_explicit', 'true')
    } catch {}
    setTheme(newTheme)
  }, [])

  const [sidebarOpen, setSidebarOpen] = useState(window.innerWidth > 768)
  const [sidebarWidth, setSidebarWidth] = useState(256)
  const [provider, setProviderState] = useState('nvidia')
  const [model, setModel] = useState('')
  const [webSearch, setWebSearchState] = useState(true)
  const [tools, setToolsEnabledState] = useState(true)
  const [temperature, setTemperatureState] = useState(1.0)
  const [models, setModels] = useState({})
  // Restored as real state: 26+ call sites and the modal render bindings still
  // use these directly — the parallel migration commented the declarations but
  // never migrated the callers, which crashed the app at mount.
  const [showProviderModal, setShowProviderModal] = useState(false)
  const [showAuthModal, setShowAuthModal] = useState(false)
  // Centralized modal state - will replace individual modal states above
  const [modalState, setModalState] = useState({
    provider: false,
    auth: false,
    terms: false,
    palette: false,
    ragDocs: false,
    context: false,
    shortcuts: false,
    trading: false,
      mediaStudio: false,
      videoStudio: false,
      animationStudio: false,
      featureCenter: false,
    upgrade: false,
    onboarding: false,
    settings: false,
    settingsTab: 'providers',
    diagnostics: false,
    overview: false,
    mcp: false,
    torrent: false,
    sessionReplay: false,
    pluginManager: false,
    costTracking: false,
    billing: false,
    autoSkills: false,
    fileEditor: false,
    workspace: false,
    citationGraph: false,
    evalDashboard: false,
    // Confirmation and prompt modals (keep separate as they have different structures)
    confirmModal: null,
    projectNameModal: null,
    restoreModal: null,
    folderModalConv: null,
    tagModalConv: null,
    userQuestionPrompt: null,
    userQuestionAnswer: '',
    apiKeyInput: {},
    savingApiKey: null,
    errorModalMsg: null
  });
  // These will be moved to centralized modal state
  const [showTerms, setShowTerms] = useState(false)
  const [showPalette, setShowPalette] = useState(false)

  // Global Ctrl+K / Cmd+K shortcut
  useEffect(() => {
    const handlePaletteKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && !e.shiftKey && !e.altKey) {
        e.preventDefault()
        setShowPalette(prev => !prev)
      }
    }
    window.addEventListener("keydown", handlePaletteKeyDown)
    return () => window.removeEventListener("keydown", handlePaletteKeyDown)
  }, [])

  const [user, setUser] = useState(null)
  const [promptTemplates, setPromptTemplates] = useState([])
  const [activeTemplate, setActiveTemplate] = useState('yogatik')
  const [activeToolsMap, setActiveToolsMap] = useState({})
  const [pendingToolResultsMap, setPendingToolResultsMap] = useState({})
  const [ttsPlaying, setTtsPlaying] = useState(false)
  const [attachedFile, setAttachedFile] = useState(null)
  // Real OS path for a file DROPPED on the desktop window. The browser only
  // hands over an opaque blob; webUtils.getPathForFile recovers where it
  // actually lives, so the agent can fs_read/fs_write the real file instead of
  // only seeing a copy of its text.
  const [attachedFilePath, setAttachedFilePath] = useState(null)
  const [attachedImage, setAttachedImage] = useState(null)   // { dataUrl, thumb, name, width, height }
  const [dragOver, setDragOver] = useState(false)
  const [modelSees, setModelSees] = useState(null)   // null = unknown yet
  const [updateReady, setUpdateReady] = useState(null)   // () => apply
  const [desktopUpdate, setDesktopUpdate] = useState(null)
  const [showDesktopUpdateModal, setShowDesktopUpdateModal] = useState(false)
  const [desktopBannerDismissed, setDesktopBannerDismissed] = useState(false)
  const desktopUpdateRef = useRef(null)
  const dismissedDesktopUpdateRef = useRef(null)
  const [storage, setStorage] = useState(null)
  const [docs, setDocs] = useState([])
  const [autoRoute, setAutoRouteState] = useState(false)
  // These will be moved to centralized modal state
  const [showRagDocsModal, setShowRagDocsModal] = useState(false)
  const [showContextModal, setShowContextModal] = useState(false)
  const [convQuery, setConvQuery] = useState('')
  const [activeFolder, setActiveFolder] = useState(null)
  const [activeTag, setActiveTag] = useState(null)
  const [showAllTools, setShowAllTools] = useState(false)
  const [providerStatus, setProviderStatus] = useState({})
  const [verifying, setVerifying] = useState(false)
  const [usage, setUsage] = useState({})
  const [keyInfo, setKeyInfo] = useState({})
  const [measuredModels, setMeasuredModels] = useState({})
  const [arena, setArena] = useState(null)
  const [comparing, setComparing] = useState(false)
  const [compareMode, setCompareMode] = useState(false)
  const [liveConfig, setLiveConfig] = useState(null)   // non-null = call in progress
  const liveConvRef = useRef(null)                     // transcript's own conversation
  const [compareModels, setCompareModels] = useState(['', ''])
  const [projects, setProjects] = useState([])
  const [activeProject, setActiveProjectState] = useState(null)
  const [syncing, setSyncing] = useState(false)
  const [autoPicking, setAutoPicking] = useState(false)
  const [autoPickMsg, setAutoPickMsg] = useState('')
  const [fallback, setFallbackState] = useState(true)
  const [prefs, setPrefsState] = useState({})
  const [permissionMode, setPermissionModeState] = useState('review')
  const [thinkingEffort, setThinkingEffortState] = useState('medium')
  const [showPermModeMenu, setShowPermModeMenu] = useState(false)
  const chatDefaultsRef = useRef({ provider: 'nvidia', model: '', persona: 'default', temperature: 1, webSearch: true, tools: true })
  const chatSwitchRequestRef = useRef(0)
  const permModeRef = useRef(null)
  const [showPersonalise, setShowPersonalise] = useState(false)
  // Account/Providers/Privacy split off the one catch-all "Settings" page —
  // see the comment on DASHBOARD_SECTIONS in DashboardShell.jsx.
  const [showAccount, setShowAccount] = useState(false)
  const [showProviders, setShowProviders] = useState(false)
  const [showPrivacy, setShowPrivacy] = useState(false)
  const [showSkills, setShowSkills] = useState(false)
  const [showAgents, setShowAgents] = useState(false)
  // Plugins previously had no dedicated toggle at all — it only ever
  // rendered as a fixed subsection inside PersonalisePanel's modal. It is
  // one of the seven DashboardShell sections now, so it needs one.
  const [showPlugins, setShowPlugins] = useState(false)
  const [showTerminal, setShowTerminal] = useState(false)
const [showFeatureCenter, setShowFeatureCenter] = useState(false)
  // A BOOLEAN, deliberately: the terminal store notifies on every output chunk,
  // and subscribing App to that would re-render the whole shell per chunk —
  // exactly the regression StreamingMessage exists to prevent.
  const [agentTerminalBusy, setAgentTerminalBusy] = useState(false)
  const [showScheduler, setShowScheduler] = useState(false)
  const [showMacroAutomation, setShowMacroAutomation] = useState(false)
  const [showSubAgents, setShowSubAgents] = useState(false)
  const [showAutoSkills, setShowAutoSkills] = useState(false)
  const [showFileEditor, setShowFileEditor] = useState(false)
  const [fileEditorProps, setFileEditorProps] = useState({ filePath: '', initialContent: '' })
  // The workspace is a DOCK, not a modal: it is deliberately absent from
  // isAnyModalOpen so Escape and the global shortcuts keep working while it is
  // open — you are meant to chat and watch files at the same time. It IS in
  // browserOccluded, because it occupies the same pixels as the docked browser.
  const [showWorkspace, setShowWorkspace] = useState(false)
  const [workspaceChangesRequest, setWorkspaceChangesRequest] = useState(null)
  // These will be moved to centralized modal state
  const [showShortcutsModal, setShowShortcutsModal] = useState(false)
  const [showCitationGraph, setShowCitationGraph] = useState(false)
  const [showEvalDashboard, setShowEvalDashboard] = useState(false)
  // These will be moved to centralized modal state
  const [showTradingModal, setShowTradingModal] = useState(false)
  const [showMediaStudio, setShowMediaStudio] = useState(false)
  const [showVideoStudio, setShowVideoStudio] = useState(false)
   const [showAnimationStudio, setShowAnimationStudio] = useState(false)
   const [showNodeStudio, setShowNodeStudio] = useState(false)
   const [videoStudioInitialUrl, setVideoStudioInitialUrl] = useState(null)
  const [videoStudioInitialFilePath, setVideoStudioInitialFilePath] = useState('')
  const [videoStudioInitialName, setVideoStudioInitialName] = useState('')
  const [showSlashMenu, setShowSlashMenu] = useState(false)
  const [slashMenuIndex, setSlashMenuIndex] = useState(0)
  const [showMentionMenu, setShowMentionMenu] = useState(false)
  const [mentionQuery, setMentionQuery] = useState('')
  // Entitlement. The GATE is in the main process; this is only what the UI says.
  const [showUpgrade, setShowUpgrade] = useState(false)
  const [ent, setEnt] = useState(() => entitlement())
  const [showWhatsNew, setShowWhatsNew] = useState(false)
  const [chatRoots, setChatRoots] = useState([])
  const [rootsOpen, setRootsOpen] = useState(false)
  const rootsWrapRef = useRef(null)
  const [headerActionsCollapsed, setHeaderActionsCollapsed] = useState(false)
  const [extensionsOpen, setExtensionsOpen] = useState(false)
  const extensionsWrapRef = useRef(null)

  // Phase 3: Progressive Disclosure & Expertise Level
  const [expertiseLevel, setExpertiseLevel] = useState(getExpertiseLevelSync)
  useEffect(() => subscribeExpertise(setExpertiseLevel), [])

  // Global Keyboard Shortcuts (Ctrl+/, ?, Ctrl+N, Ctrl+B, Ctrl+`, Ctrl+Shift+D)
  // Sprint 3: "?" (Shift+/) toggles the shortcut map when focus is NOT in a
  // text field — see SHORTCUT_MAP in ShortcutsModal.jsx (single source of
  // truth). Ctrl+/ always works, even while typing.
  useEffect(() => {
    const handleGlobalKey = (e) => {
      // Don't intercept when user is typing in form inputs/modals unless it's Ctrl+/ or Escape
      if ((e.ctrlKey || e.metaKey) && e.key === '/') {
        e.preventDefault()
        setShowShortcutsModal(prev => !prev)
        return
      }
      const tag = (e.target?.tagName || '').toLowerCase()
      const typing = tag === 'input' || tag === 'textarea' || e.target?.isContentEditable
      if (e.key === '?' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault()
        setShowShortcutsModal(prev => !prev)
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n' && !e.shiftKey) {
        e.preventDefault()
        createConversation()
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        setSidebarOpen(prev => !prev)
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault()
        setShowDiagnosticsModal(prev => !prev)
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !e.shiftKey && !e.altKey) {
        e.preventDefault()
        setShowPalette(prev => !prev)
      }
    }
    window.addEventListener('keydown', handleGlobalKey)
    return () => window.removeEventListener('keydown', handleGlobalKey)
  }, [])

  // The folders popover is a role="dialog": Escape and a click outside must
  // dismiss it, not just a second click on the chip that opened it.
  useEffect(() => {
    if (!rootsOpen) return
    setFavLocations(getFavoriteLocations())
    setRecentLocations(getRecentLocations())
    const onKey = (e) => { if (e.key === 'Escape') setRootsOpen(false) }
    const onDown = (e) => {
      if (rootsWrapRef.current && !rootsWrapRef.current.contains(e.target)) setRootsOpen(false)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDown)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onDown)
    }
  }, [rootsOpen])

  useEffect(() => {
    if (!extensionsOpen) return
    const onKey = (e) => { if (e.key === 'Escape') setExtensionsOpen(false) }
    const onDown = (e) => {
      if (extensionsWrapRef.current && !extensionsWrapRef.current.contains(e.target)) setExtensionsOpen(false)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDown)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onDown)
    }
  }, [extensionsOpen])

  // Speculative runtime & tool pre-warming as user types (debounced 300ms)
  useEffect(() => {
    if (!input || input.length < 3) return
    const timer = setTimeout(() => {
      prewarmToolsFromInput(input)
    }, 300)
    return () => clearTimeout(timer)
  }, [input])

  // Sidebar resize — drag the handle to widen/narrow the sidebar and give
  // the chat area more (or less) space. Minimum 224px keeps navigation labels readable.
  // toggle and key icons stay usable.
  const isResizingRef = useRef(false)
  const startXRef = useRef(0)
  const startWidthRef = useRef(256)

  const onResizeMouseDown = (e) => {
    e.preventDefault()
    isResizingRef.current = true
    startXRef.current = e.clientX
    startWidthRef.current = sidebarWidth
    document.addEventListener('mousemove', onResizeMouseMove)
    document.addEventListener('mouseup', onResizeMouseUp)
  }

  const onResizeTouchStart = (e) => {
    e.preventDefault()
    isResizingRef.current = true
    startXRef.current = e.touches[0].clientX
    startWidthRef.current = sidebarWidth
    document.addEventListener('touchmove', onResizeTouchMove, { passive: false })
    document.addEventListener('touchend', onResizeTouchEnd)
  }

  const onResizeMouseMove = (e) => {
    if (!isResizingRef.current) return
    const dx = e.clientX - startXRef.current
    let newWidth = Math.max(224, Math.min(400, startWidthRef.current + dx))
    setSidebarWidth(newWidth)
  }

  const onResizeMouseUp = () => {
    isResizingRef.current = false
    document.removeEventListener('mousemove', onResizeMouseMove)
    document.removeEventListener('mouseup', onResizeMouseUp)
  }

  const onResizeTouchMove = (e) => {
    if (!isResizingRef.current) return
    e.preventDefault()
    const dx = e.touches[0].clientX - startXRef.current
    let newWidth = Math.max(224, Math.min(400, startWidthRef.current + dx))
    setSidebarWidth(newWidth)
  }

  const onResizeTouchEnd = () => {
    isResizingRef.current = false
    document.removeEventListener('touchmove', onResizeTouchMove)
    document.removeEventListener('touchend', onResizeTouchEnd)
  }

  // Toasts live in the ToastProvider (hooks/useToast.jsx), which main.jsx
  // already wraps this component in. App used to keep its own single-slot
  // toast state and a `.toast` div with `pointer-events: none` — so only one
  // message could show at a time and no toast could ever carry a button.
  const { show: pushToast, update: updateToast, dismiss: dismissToast } = useToast()
  // Same signature as before, so every existing call site is unchanged; the
  // second argument is what unlocks actions and progress at new ones.
  const showToast = useCallback((msg, options) => pushToast(msg, options), [pushToast])

  // Mobile keyboard detection for composer positioning
  useKeyboardBodyClass()
  const { isOpen: isKeyboardOpen, height: keyboardHeight } = useKeyboard()
  const showConfirm = useCallback((msg, onOk, { okLabel = 'OK', cancelLabel = 'Cancel', onCancel } = {}) => {
    setConfirmModal({ msg, okLabel, cancelLabel, onOk, onCancel })
  }, [])
  // Once the app IS installed, prompting to install it is noise — offer to
  // pass it on instead. Covers Electron, Tauri and an installed PWA.
  const installed = useMemo(() => isInstalledApp(), [])
  const handleShare = useCallback(async () => {
    // Prefer the platform's own sheet — on a phone or in Edge it lists every
    // installed app, which nothing we build can match. Electron has no
    // navigator.share and Windows exposes no Share charm to it, so there the
    // old code fell through to a silent clipboard copy and Share looked broken.
    if (!nativeShareAvailable()) { setShowShareSheet(true); return }
    const outcome = await shareYogatik()
    if (outcome === 'copied') showToast('Link copied — share it anywhere')
    else if (outcome === 'failed') setShowShareSheet(true)
  }, [showToast])

  const features = useMemo(() => resolveFeatures(prefs.features), [prefs.features])

  // Push the sound preference into the (non-React) cue module whenever it
  // changes. playCue is called from a streaming callback that has no access to
  // React state, so the module has to hold the setting itself — the same shape
  // as locale.js's overrides, and for the same reason.
  useEffect(() => {
    configureSoundCues({ enabled: features.soundCues === true })
  }, [features.soundCues])
  // The vision fallback lives outside React; it needs the toggle, not a prop.
  // Segmentation rides on the SAME on-device-vision consent as the VLM and the
  // detectors: it is another model download, and asking twice for the same
  // decision trains people to click through both.
  useEffect(() => {
    setLocalVLMConsent(features.localVision)
    setSegmentConsent(features.localVision)
  }, [features.localVision])
  // The zero-shot classifier and the object detector are downloads too, so
  // they answer to the same switch as the VLM rather than pulling weights on
  // the first blind-model image.
  useEffect(() => { setDetectorConsent(features.localVision) }, [features.localVision])
  useEffect(() => { setSemanticConsent(features.semanticSearch) }, [features.semanticSearch])
  // Discover tools from any configured MCP servers once at startup.
  useEffect(() => { import('./mcp').then(m => m.refreshMcpTools()).catch(() => {}) }, [])
  // Start the Paperclip agent heartbeat scheduler for agents with a non-zero cadence.
  useEffect(() => {
    let stop = null
    let cancelled = false
    import('./paperclipControlPlane').then(m => {
      if (!cancelled) stop = m.startHeartbeatScheduler()
    }).catch(() => {})
    return () => { cancelled = true; stop?.() }
  }, [])
  const [localBoot, setLocalBoot] = useState(null)

  /**
   * Zero-key start. Someone who has never seen an API key should be able to
   * type a question and get an answer. Preferred order: Chrome's built-in
   * Gemini Nano when it is ALREADY ready on this device (zero bytes fetched
   * by this app), else WebGPU + the smallest WebLLM pull. It only ever runs
   * when the user has nothing else: any stored key, or any provider they
   * picked themselves, wins over both.
   */
  useEffect(() => {
    let cancelled = false
    const run = async () => {
      const storedProv = await getStoredProvider()
      const hasAnyKey = await hasAnyProviderKey()

      // User chose another provider or has API keys configured: leave them alone.
      if (hasAnyKey || (storedProv && storedProv !== 'local')) return

      if (cancelled) return

      const gpu = await webGpuDetails()
      if (cancelled || !gpu?.available) return

      const id = (await getActiveModel('local')) || DEFAULT_LOCAL_MODEL
      setProviderState('local')
      setModel(id)
      await Promise.all([setActiveProvider('local'), setActiveModel('local', id)]).catch(() => {})
      const isCached = await isLocalModelCached()
      setLocalBoot({ progress: 0, text: isCached ? 'Loading cached model to WebGPU…' : 'Preparing on-device AI…' })
      try {
        await loadLocalModel(id, p => { if (!cancelled) setLocalBoot(p) })
        if (!cancelled) { setLocalBoot({ ready: true }); refreshModels() }
      } catch (e) {
        if (!cancelled) setLocalBoot({ error: e.message })
      }
    }
    run().catch(() => {})
    return () => { cancelled = true }
  }, [])

  const backupInput = useRef(null)
  const [toolPrefs, setToolPrefs] = useState([])
  const [showToolPicker, setShowToolPicker] = useState(false)
  // (settingsOpen used to gate a classic inline settings drawer here. That
  // drawer no longer renders anywhere — the provider/key/model controls it
  // held moved to the "Providers & Keys" dashboard page — so every one of its
  // dozen "open settings" call sites now calls navigateDashboard('providers')
  // directly instead.)
  const [renamingIdx, setRenamingIdx] = useState(null)
  const [renameText, setRenameText] = useState('')
  const [visibleCount, setVisibleCount] = useState(WINDOW_STEP)
  const [editingProvider, setEditingProvider] = useState(null)
  const [pwaPrompt, setPwaPrompt] = useState(null)
  const [showPwaInstall, setShowPwaInstall] = useState(false)
  // Docked agent browser: { url } while panel mode is showing one.
  const [browserPanel, setBrowserPanel] = useState(null)
  const [showActivity, setShowActivity] = useState(false)
  const [showShareSheet, setShowShareSheet] = useState(false)
  const [online, setOnline] = useState(() => navigator.onLine)
  const toolRunMapRef = useRef({}) // per-chat tool results: { [clientId]: { results: {}, used: [] } }
  const traceMapRef = useRef({})   // per-chat activity steps: { [clientId]: [...] }
  const checkpointMapRef = useRef({}) // per-chat checkpoint state: { [clientId]: checkpoint }
  const textareaRef = useRef(null)
  const promptHistoryRef = useRef({})
  const historyIndexRef = useRef(-1)
  const draftInputRef = useRef('')
  const [isEnhancing, setIsEnhancing] = useState(false)
  const recognitionRef = useRef(null)
  // These will be moved to centralized modal state
  const [showDemoModal, setShowDemoModal] = useState(false)
  const [showTour, setShowTour] = useState(false)
  const [showDownloadModal, setShowDownloadModal] = useState(false)
  const [showStorageDetails, setShowStorageDetails] = useState(false)
  const [crisisCard, setCrisisCard] = useState(null)
  const [checkin, setCheckin] = useState(null)
  const [showDataDashboard, setShowDataDashboard] = useState(false)
  const [showOnboarding, setShowOnboarding] = useState(() => {
    try { return !localStorage.getItem('yogatik_onboarded') } catch { return false }
  })
  const [showPersonaModal, setShowPersonaModal] = useState(false)
  const [editingPersona, setEditingPersona] = useState(null)

  // Migration: If provider is ever set to legacy/removed chromeai, immediately switch to local
  useEffect(() => {
    if (provider === 'chromeai') {
      setActiveProvider('local').catch(() => {})
      setProviderState('local')
      refreshModels()
    }
  }, [provider])
  const [notFoundRoute, setNotFoundRoute] = useState(null)
  // These will be moved to centralized modal state
  const [showSettingsModal, setShowSettingsModal] = useState(false)
  const [settingsModalTab, setSettingsModalTab] = useState('providers')
  const [showDiagnosticsModal, setShowDiagnosticsModal] = useState(false)
  const [showBilling, setShowBilling] = useState(false)
  const [showDomainHub, setShowDomainHub] = useState(false)
  const [showOverviewModal, setShowOverviewModal] = useState(false)
  const [showMcpModal, setShowMcpModal] = useState(false)
  const [showTorrentModal, setShowTorrentModal] = useState(false)
  const [showSessionReplayModal, setShowSessionReplayModal] = useState(false)
  const [showPluginManagerModal, setShowPluginManagerModal] = useState(false)
  const [showCostTrackingModal, setShowCostTrackingModal] = useState(false)
  const [companionMode, setCompanionMode] = useState(false)
  const [pipWindow, setPipWindow] = useState(null)
  const [showDeepResearch, setShowDeepResearch] = useState(false)
  const [showReasoningMode, setShowReasoningMode] = useState(false)
  const [showCustomBotBuilder, setShowCustomBotBuilder] = useState(false)
  const [showCollaborativeCanvas, setShowCollaborativeCanvas] = useState(false)
  const [showComputerUseAgent, setShowComputerUseAgent] = useState(false)
  const [showFineTuning, setShowFineTuning] = useState(false)
  const [showSSOAdmin, setShowSSOAdmin] = useState(false)

  const handlePopOutPip = useCallback(async () => {
    if (!isDocumentPipSupported()) {
      showToast('Document Picture-in-Picture is not supported in this browser. Use Chrome/Edge 116+ or the Desktop app.')
      return
    }
    try {
      const win = await openDocumentPip({
        width: 380,
        height: 620,
        onClosed: () => {
          setPipWindow(null)
          setCompanionMode(false)
        },
      })
      setPipWindow(win)
      setCompanionMode(false)
    } catch (e) {
      showToast(`Could not open Picture-in-Picture: ${e.message}`)
    }
  }, [])

  const toggleCompanion = useCallback(async () => {
    // On the desktop the companion is a REAL separate always-on-top window that
    // follows the user into their other apps. Shrinking the main window into an
    // in-app panel instead keeps them inside Yogatik, which is the opposite of
    // what this button is for. The in-app panel stays as the web fallback.
    const winBridge = typeof window !== 'undefined' && window.__YOGATIK_COMPANION_WIN__
    if (winBridge?.toggle) {
      try {
        await winBridge.toggle()
        return
      } catch (e) {
        showToast(`Could not open the floating companion: ${e.message}`)
      }
    }
    const next = !companionMode
    setCompanionMode(next)
    if (typeof window !== 'undefined' && window.__YOGATIK_COMPANION__?.setCompanionMode) {
      await window.__YOGATIK_COMPANION__.setCompanionMode(next)
    }
  }, [companionMode, showToast])

  useEffect(() => {
    if (typeof window !== 'undefined' && window.__YOGATIK_COMPANION__) {
      const unbindHotkey = window.__YOGATIK_COMPANION__.onToggleHotkey?.(() => {
        setCompanionMode(c => {
          const next = !c
          window.__YOGATIK_COMPANION__.setCompanionMode(next)
          return next
        })
      })
      const unbindMode = window.__YOGATIK_COMPANION__.onModeChanged?.((active) => {
        setCompanionMode(active)
      })
      return () => {
        unbindHotkey?.()
        unbindMode?.()
      }
    }
  }, [])
  // Generic confirm modal — replaces native confirm() throughout the app
  const [confirmModal, setConfirmModal] = useState(null) // { msg, okLabel?, cancelLabel?, onOk, onCancel? }
  // One pending tool-permission request at a time: { request, resolve }
  const [permRequest, setPermRequest] = useState(null)
  // Project-name prompt modal — replaces native prompt() in addProject
  const [projectNameModal, setProjectNameModal] = useState(null) // { onSubmit }
  // Restore-mode modal — replaces confirm() in handleRestore
  const [restoreModal, setRestoreModal] = useState(null) // { file }
  // Folder & Tag assignment modals — interactive UI replacing prompt()
  const [folderModalConv, setFolderModalConv] = useState(null) // { idx, conv, folder }
  const [tagModalConv, setTagModalConv] = useState(null) // { idx, conv, tags }
  // Interactive human-in-the-loop question prompt (ask_user tool)
  const [userQuestionPrompt, setUserQuestionPrompt] = useState(null) // { question, options, placeholder, allow_custom, resolve, reject }
  const [userQuestionAnswer, setUserQuestionAnswer] = useState('')
  const [userQuestionAttachments, setUserQuestionAttachments] = useState([])
  const userQuestionAttachmentsRef = useRef([])
  userQuestionAttachmentsRef.current = userQuestionAttachments

  // Private request_secret card modal (never writes raw secret into chat history)
  const [secretPrompt, setSecretPrompt] = useState(null) // { keyName, reason, allowReference, resolve, reject }
  const [secretValue, setSecretValue] = useState('')

  // Follow-up mode while streaming ('queue' | 'steer'), Composer context chips, & Prompt Stash
  const [followUpMode, setFollowUpMode] = useState('queue')
  const [contextChips, setContextChips] = useState([])
  const contextChipsRef = useRef([])
  contextChipsRef.current = contextChips
  const [, setPromptStashes] = useState(() => listPromptStashes('__default__'))

  const [apiKeyInput, setApiKeyInput] = useState({})
  const [savingApiKey, setSavingApiKey] = useState(null)
  const [errorModalMsg, setErrorModalMsg] = useState(null)

  // Wire interactive question & secret handlers so AI models can request inputs cleanly
  useEffect(() => {
    setUserQuestionHandler((args) => {
      return new Promise((resolve, reject) => {
        setUserQuestionAnswer('')
        setUserQuestionAttachments([])
        setUserQuestionPrompt({
          ...args,
          resolve: (ans) => {
            const files = userQuestionAttachmentsRef.current || []
            setUserQuestionPrompt(null)
            setUserQuestionAttachments([])
            if (files.length > 0 && typeof ans === 'string') {
              resolve({ text: ans, attachments: files })
            } else {
              resolve(ans)
            }
          },
          reject: (err) => {
            setUserQuestionPrompt(null)
            setUserQuestionAttachments([])
            reject(err)
          },
        })
      })
    })
    setSecretRequestHandler((args) => {
      return new Promise((resolve, reject) => {
        setSecretValue('')
        setSecretPrompt({
          ...args,
          resolve: (res) => { setSecretPrompt(null); setSecretValue(''); resolve(res) },
          reject: (err) => { setSecretPrompt(null); setSecretValue(''); reject(err) },
        })
      })
    })
    return () => {
      setUserQuestionHandler(null)
      setSecretRequestHandler(null)
    }
  }, [])

  // Listen for Composer Context Chips, Worktree threads, Browser Previews, Window SnapShots, & Triage
  useEffect(() => {
    const onChip = (e) => {
      const chip = normalizeContextChip(e?.detail)
      if (!chip) return
      setContextChips(prev => [...prev.slice(-11), chip])
      if (chip.imageDataUrl && !attachedImageRef.current) {
        setAttachedImage({
          name: chip.label || 'snapshot.jpg',
          dataUrl: chip.imageDataUrl,
          thumb: chip.imageDataUrl,
          width: 0,
          height: 0,
        })
      }
      showToast(`Attached context chip: ${chip.label}`)
      setTimeout(() => textareaRef.current?.focus(), 30)
    }
    const onWorktreeChat = async (e) => {
      const detail = e?.detail || {}
      newChatRef.current?.()
      if (detail.path && isDesktop()) {
        setTimeout(() => {
          const cur = conversationsRef.current[activeIdxRef.current]
          if (cur?.clientId) {
            window.__TAURI__?.core?.invoke?.('roots_add', { path: detail.path, ctx: { conversationId: cur.clientId } }).catch(() => {})
          }
        }, 120)
      }
      if (detail.branch) {
        setInput(`Working in isolated worktree branch \`${detail.branch}\` (${detail.path || ''}). `)
        setTimeout(() => textareaRef.current?.focus(), 140)
      }
      showToast(`Worktree thread ready on branch ${detail.branch || 'isolated'}`)
    }
    const onBrowserPreview = (e) => {
      if (e?.detail?.url) setBrowserPanel({ url: e.detail.url })
    }
    const onStartTriage = (e) => {
      const report = e?.detail?.report || getDiagnosticsReport()
      newChatRef.current?.()
      setInput(
        'Triage an issue in this Yogatik workspace using the attached diagnostics snapshot. Ask before applying fixes.\n\n```json\n'
        + String(report || '').slice(0, 6000)
        + '\n```'
      )
      setTimeout(() => {
        if (textareaRef.current) {
          textareaRef.current.style.height = 'auto'
          textareaRef.current.style.height = Math.min(textareaRef.current.scrollHeight, 200) + 'px'
        }
        textareaRef.current?.focus()
      }, 100)
    }
    window.addEventListener('yogatik:add-context-chip', onChip)
    window.addEventListener('yogatik:open-worktree-chat', onWorktreeChat)
    window.addEventListener('yogatik:open-browser-preview', onBrowserPreview)
    window.addEventListener('yogatik:start-triage', onStartTriage)
    const unsubSnap = window.__YOGATIK_COMPANION__?.onWindowSnapshot?.((snap) => {
      if (!snap?.success) return
      window.dispatchEvent(new CustomEvent('yogatik:add-context-chip', {
        detail: {
          type: 'window-snapshot',
          label: `${snap.appName || 'Window'}: ${String(snap.windowTitle || '').slice(0, 32)}`,
          appName: snap.appName,
          windowTitle: snap.windowTitle,
          snippet: `Captured active desktop window "${snap.windowTitle}" (${snap.appName})`,
          imageDataUrl: snap.dataUrl || null,
        },
      }))
    })
    return () => {
      window.removeEventListener('yogatik:add-context-chip', onChip)
      window.removeEventListener('yogatik:open-worktree-chat', onWorktreeChat)
      window.removeEventListener('yogatik:open-browser-preview', onBrowserPreview)
      window.removeEventListener('yogatik:start-triage', onStartTriage)
      unsubSnap?.()
    }
  }, [])

  // Memory-based proactive check-in (once/day, opt-out via proactiveAgent).
  useEffect(() => {
    if (features?.proactiveAgent === false) return
    getProactiveCheckin().then(c => { if (c) setCheckin(c) }).catch(() => {})
  }, [features])

  // Service worker updates, desktop auto-updater, and durable storage.
  useEffect(() => {
    registerServiceWorker((apply) => setUpdateReady(() => apply))
    requestPersistence()
      .then(() => storageReport())
      .then(setStorage)
      .catch(() => {})

    const desktopUpdater = typeof window !== 'undefined' ? window.__YOGATIK_UPDATER__ : null
    if (!desktopUpdater) return
    let active = true
    const applyUpdaterState = (next) => {
      if (!active || !next) return
      const prev = desktopUpdateRef.current
      desktopUpdateRef.current = next
      setDesktopUpdate(next)
      if (next.status === 'downloaded' && prev?.status !== 'downloaded') {
        setDesktopBannerDismissed(false)
        const key = next.version || '__downloaded__'
        if (dismissedDesktopUpdateRef.current !== key) {
          setShowDesktopUpdateModal(true)
        }
      } else if (next.manual && prev?.status !== next.status && (
        next.status === 'checking' ||
        next.status === 'available' ||
        next.status === 'up-to-date' ||
        next.status === 'error' ||
        next.status === 'unavailable'
      )) {
        setShowDesktopUpdateModal(true)
      }
    }
    desktopUpdater.getState?.().then(applyUpdaterState).catch(() => {})
    const unsub = desktopUpdater.onStatus?.(applyUpdaterState)
    return () => {
      active = false
      if (typeof unsub === 'function') unsub()
    }
  }, [])

  // Finish a Google sign-in redirect. A silent catch here is why a failed
  // mobile sign-in looked like nothing happening at all.
  useEffect(() => {
    const wasPending = authRedirectPending()
    checkGoogleRedirect()
      .then(u => {
        if (u) {
          setUser(u)
          loadConversations()
        } else if (wasPending) {
          showToast('Sign-in redirect could not be restored by your browser. Please tap Sign In to try popup sign-in.', { duration: 6000 })
        }
      })
      .catch(err => {
        if (isDbClosedError(err)) return
        setErrorModalMsg(`Sign-in did not complete.\n\n${err.message || err}`)
      })
  }, [showToast])

  // Auto-show demo modal ONLY for brand new first-time users (0 messages & 0 API keys)
  useEffect(() => {
    const seen = localStorage.getItem('yogatik_demo_seen')
    if (!seen && conversations.length > 0) {
      const hasHistory = conversations.some(c => c.messages?.length > 0)
      const hasKeys = Object.values(keyInfo || {}).some(k => k.configured)

      if (hasHistory || hasKeys) {
        // Returning user — mark as seen so demo never pops up
        localStorage.setItem('yogatik_demo_seen', 'true')
      } else if (conversations.length === 1 && conversations[0]?.messages?.length === 0) {
        // Truly first-time new user
        setShowDemoModal(true)
        localStorage.setItem('yogatik_demo_seen', 'true')
      }
    }
  }, [conversations, keyInfo])

  const conv = conversations[activeIdx]
  const selectedLlms = conv?.selectedLlms || []
  const orchestrationMode = conv?.orchestrationMode || DEFAULT_ORCHESTRATION_MODE
  const scopeId = conv?.id || conv?.clientId || null

  // Workspace context for the fs_* tools. Ref-backed and assigned during render
  // (not in an effect) so a tool call fired on the first prompt of a brand-new
  // chat still sees the right conversation — same fix as sendRef.
  const wsCtxRef = useRef({ conversationId: null, projectId: null })
  wsCtxRef.current = {
    conversationId: conv?.id ?? conv?.clientId ?? null,
    projectId: activeProject ?? null,
  }

  const [favLocations, setFavLocations] = useState(() => getFavoriteLocations())
  const [recentLocations, setRecentLocations] = useState(() => getRecentLocations())

  const syncConversationWorkingFolder = useCallback((chatId, roots) => {
    if (chatId == null) return
    const primary = (Array.isArray(roots) ? roots : []).find(root => root?.primary) || roots?.[0]
    const workingFolder = primary?.label || (primary?.path ? String(primary.path).split(/[/\\]/).filter(Boolean).pop() : '') || null
    const key = String(chatId)
    setConversations(prev => {
      let changed = false
      const next = prev.map(chat => {
        if (![chat.id, chat.clientId].some(id => id != null && String(id) === key) || chat.workingFolder === workingFolder) return chat
        changed = true
        return { ...chat, workingFolder }
      })
      if (!changed) return prev
      conversationsRef.current = next
      return next
    })
  }, [])

  const handleAddFolder = useCallback(async (directPath) => {
    try {
      const ctx = { conversationId: scopeId, projectId: activeProject }
      const added = await addRoot(ctx, typeof directPath === 'string' ? directPath : undefined)
      if (added) {
        if (added.path) recordRecentLocation(added.path, added.label)
        const roots = await listRoots(ctx)
        setChatRoots(roots)
        syncConversationWorkingFolder(scopeId, roots)
        setFavLocations(getFavoriteLocations())
        setRecentLocations(getRecentLocations())
      }
      return added
    } catch (error) {
      showToast(error?.message || 'Could not open the folder picker.')
      return null
    }
  }, [scopeId, activeProject, syncConversationWorkingFolder, showToast])
  const handleRemoveFolder = useCallback(async (rootId) => {
    const ctx = { conversationId: scopeId, projectId: activeProject }
    const updated = await removeRoot(rootId, ctx)
    setChatRoots(updated || [])
    syncConversationWorkingFolder(scopeId, updated || [])
  }, [scopeId, activeProject, syncConversationWorkingFolder])
  const handleMakePrimary = useCallback(async (rootId) => {
    const ctx = { conversationId: scopeId, projectId: activeProject }
    const updated = await setPrimaryRoot(rootId, ctx)
    setChatRoots(updated || [])
    syncConversationWorkingFolder(scopeId, updated || [])
  }, [scopeId, activeProject, syncConversationWorkingFolder])

  const handleToggleFavorite = useCallback((p, label) => {
    const updated = toggleFavoriteLocation(p, label)
    setFavLocations(updated)
    showToast(isFavoriteLocation(p) ? 'Pinned to Favorite Locations ⭐' : 'Removed from Favorites')
  }, [showToast])


  // A browsing session carries logged-in state. It must not follow the user into
  // an unrelated chat, so switching conversations ends it.
  const browserConvId = conv?.id ?? conv?.clientId ?? null
  useEffect(() => {
    const b = typeof window !== 'undefined' && window.__YOGATIK_BROWSER__
    if (!b) return
    setBrowserPanel(null)
    return () => { try { b.close({ conversationId: browserConvId }) } catch { /* ignore */ } }
  }, [browserConvId])

  // Anything that should visually cover the docked browser must detach it first:
  // a WebContentsView composites above the DOM, so an overlay would be painted
  // UNDER it.
  const browserOccluded = !!(
     modalState.personalise || modalState.skills || modalState.toolPicker ||
     modalState.palette || modalState.provider || modalState.auth || modalState.dataDashboard ||
     modalState.diagnostics || modalState.domainHub || modalState.downloadModal || activeArtifact ||
     modalState.terminal || modalState.scheduler || modalState.subAgents || modalState.autoSkills || modalState.fileEditor ||
     modalState.workspace || modalState.tour || modalState.billing ||
     modalState.agents || modalState.mcp || modalState.plugins ||
     modalState.account || modalState.providers || modalState.privacy
   )

  const webDockOccluded = browserOccluded

  const handleOpenBrowser = useCallback(async (url) => {
    const b = typeof window !== 'undefined' ? window.__YOGATIK_BROWSER__ : null
    if (b?.navigate) {
      try {
        await b.navigate({ url: url || '', display: 'window' })
        showToast('Opened Yogatik Browser')

      } catch (err) {
        showToast(err?.message || 'Could not open browser')
      }
    } else if (window.__YOGATIK_DESKTOP__?.openExternal && url) {
      window.__YOGATIK_DESKTOP__.openExternal(url)
    } else {
      if (url && (url.startsWith('http://') || url.startsWith('https://'))) {
        window.open(url, '_blank', 'noopener,noreferrer')
      } else {
        window.open('/browser', '_blank', 'noopener,noreferrer')
      }
      showToast('Opening Yogatik Browser in new tab')
    }
  }, [showToast])

  const handleOpenVideoStudio = useCallback(async (url = null, filePath = '', videoName = '') => {
    const openEmbeddedStudio = () => {
      setVideoStudioInitialUrl(url)
      setVideoStudioInitialFilePath(filePath || '')
      setVideoStudioInitialName(videoName || '')
      setShowVideoStudio(true)
    }
    if (isDesktop() && window.__YOGATIK_DESKTOP__?.openVideoStudio) {
      try {
        const res = await window.__YOGATIK_DESKTOP__.openVideoStudio({ videoUrl: filePath ? '' : (url || ''), filePath: filePath || '', videoName: videoName || '' })
        if (!res || res.success === false || res.isOpened === false) {
          openEmbeddedStudio()
        }
      } catch {
        openEmbeddedStudio()
      }
    } else {
      openEmbeddedStudio()
    }
  }, [])

  const handleOpenMediaStudio = useCallback(async (params = {}) => {
    if (isDesktop() && window.__YOGATIK_DESKTOP__?.openMediaStudio) {
      try {
        const res = await window.__YOGATIK_DESKTOP__.openMediaStudio(params)
        if (!res || res.success === false || res.isOpened === false) {
          setShowMediaStudio(true)
        }
      } catch {
        setShowMediaStudio(true)
      }
    } else {
      setShowMediaStudio(true)
    }
  }, [])

  const handleOpenTradingTerminal = useCallback(async (params = {}) => {
    if (isDesktop() && window.__YOGATIK_DESKTOP__?.openTradingTerminal) {
      try {
        const res = await window.__YOGATIK_DESKTOP__.openTradingTerminal(params)
        if (!res || res.success === false || res.isOpened === false) {
          setShowTradingModal(true)
        }
      } catch {
        setShowTradingModal(true)
      }
    } else {
      setShowTradingModal(true)
    }
  }, [])

  const handleOpenTorrentDownloader = useCallback(async (params = {}) => {
    if (params?.inApp) {
      setShowTorrentModal(true)
      return
    }
    if (isDesktop() && window.__YOGATIK_DESKTOP__?.openTorrentDownloader) {
      try {
        const res = await window.__YOGATIK_DESKTOP__.openTorrentDownloader(params)
        if (!res || res.success === false || res.isOpened === false) {
          setShowTorrentModal(true)
        }
      } catch (err) {
        console.warn('[Yogatik] openTorrentDownloader fallback to modal:', err)
        setShowTorrentModal(true)
      }
    } else {
      setShowTorrentModal(true)
    }
  }, [])

  const handleOpenDomainHub = useCallback(async (params = {}) => {
    if (isDesktop() && window.__YOGATIK_DESKTOP__?.openDomainHub) {
      try {
        const res = await window.__YOGATIK_DESKTOP__.openDomainHub(params)
        if (!res || res.success === false || res.isOpened === false) {
          setShowDomainHub(true)
        }
      } catch {
        setShowDomainHub(true)
      }
    } else {
      setShowDomainHub(true)
    }
  }, [])

  const handleOpenAnimationStudio = useCallback(async () => {
    if (isDesktop() && window.__YOGATIK_DESKTOP__?.openToolWindow) {
      try {
        const result = await window.__YOGATIK_DESKTOP__.openToolWindow('animation_studio')
        if (result?.success && result?.isOpened !== false) return
      } catch (openError) {
        console.warn('[Yogatik] Animation Studio pop-out failed; opening in-app:', openError)
      }
      setShowAnimationStudio(true)
      return
    }
    const url = new URL(window.location.href)
    url.searchParams.set('animation_studio', '1')
    const popup = window.open(url.toString(), 'yogatik-animation-studio', 'popup=yes,width=1680,height=1050,resizable=yes,scrollbars=no')
    if (!popup) setShowAnimationStudio(true)
  }, [])

  const handleOpenNodeWorkflowStudio = useCallback(async () => {
    if (isDesktop() && window.__YOGATIK_DESKTOP__?.openToolWindow) {
      try {
        const result = await window.__YOGATIK_DESKTOP__.openToolWindow('node_workflow_studio')
        if (result?.success && result?.isOpened !== false) return
      } catch (e) { console.warn('[Yogatik] Node Workflow Studio pop-out failed:', e) }
    }
    const url = new URL(window.location.href)
    url.searchParams.set('node_workflow_studio', '1')
    const popup = window.open(url.toString(), 'yogatik-node-workflow-studio', 'popup=yes,width=1500,height=960,resizable=yes,scrollbars=no')
    if (!popup) setShowNodeStudio(true)
  }, [])

  const handleOpenTerminal = useCallback(async () => {
    if (isDesktop() && window.__YOGATIK_DESKTOP__?.openToolWindow) {
      try {
        const result = await window.__YOGATIK_DESKTOP__.openToolWindow('terminal', {
          conversationId: wsCtxRef.current.conversationId,
        })
        if (result?.success && result?.isOpened !== false) {
          setShowTerminal(false)
          return
        }
      } catch (error) {
        console.warn('[Yogatik] Terminal pop-out failed; opening the in-app terminal:', error)
      }
    }
    setShowTerminal(true)
  }, [])

  const handleOpenFeatureCenter = useCallback(async () => {
    if (isDesktop() && window.__YOGATIK_DESKTOP__?.openToolWindow) {
      try {
        const result = await window.__YOGATIK_DESKTOP__.openToolWindow('feature_center')
        if (result?.success && result?.isOpened !== false) return
      } catch (e) {
        console.warn('[Yogatik] Feature Center pop-out failed; opening in-app:', e)
      }
    }
    setShowFeatureCenter(true)
  }, [])

  useEffect(() => { setWorkspaceContext(() => wsCtxRef.current) }, [])

  // Load portable config (.yogatik/config.json) on startup
  useEffect(() => {
    if (!isDesktop()) return
    const loadConfig = async () => {
      try {
        const config = await window.__YOGATIK_CONFIG__?.load()
          if (config) {
            // Apply config to app state
            if (config.model && window.__YOGATIK_DESKTOP__) {
              // Model will be applied when conversation starts
            }
          }
      } catch (err) {
        console.warn('[yogatik] Failed to load portable config:', err)
      }
    }
    loadConfig()
  }, [])

  // Handle headless mode: if launched with --headless, capture streaming and exit
  useEffect(() => {
    if (!isDesktop() || !window.__YOGATIK_HEADLESS__) return
    
    // Check URL for headless params
    const params = new URLSearchParams(window.location.search)
    const isHeadless = params.get('headless') === 'true'
    if (!isHeadless) return
    
    // Headless mode detected (silent)
    
    // Override send to capture result
    const originalSend = sendRef.current
    let capturedContent = ''
    let isDone = false
    
    // Listen for streaming tokens
    const handleToken = (e) => {
      const token = e.detail
      if (token) {
        capturedContent += token
      }
    }
    
    // Listen for stream done
    const handleDone = (e) => {
      const { content, meta } = e.detail || {}
      if (content) {
        capturedContent = content
      }
      isDone = true
      // Send result back to main process
      window.__YOGATIK_HEADLESS__.sendResult(capturedContent)
      // Give time for IPC to send
      setTimeout(() => window.close(), 100)
    }
    
    const handleError = (e) => {
      const error = e.detail
      window.__YOGATIK_HEADLESS__.sendError(error?.message || 'Unknown error')
      setTimeout(() => window.close(), 100)
    }
    
    window.addEventListener('yogatik:stream-token', handleToken)
    window.addEventListener('yogatik:stream-done', handleDone)
    window.addEventListener('yogatik:stream-error', handleError)
    
    return () => {
      window.removeEventListener('yogatik:stream-token', handleToken)
      window.removeEventListener('yogatik:stream-done', handleDone)
      window.removeEventListener('yogatik:stream-error', handleError)
    }
  }, [])

  // Install the approval UI. permissions.js FAILS CLOSED without this, so a
  // build where the UI never mounts refuses destructive calls rather than
  // silently running them.
  useEffect(() => {
    setPermissionPrompt((request) => new Promise((resolve) => {
      setPermRequest({ request, resolve })
    }))
    return () => setPermissionPrompt(null)
  }, [])

  const resolvePermission = useCallback((answer) => {
    setPermRequest(prev => { prev?.resolve(answer); return null })
  }, [])

  // ── Permission Mode selector ──────────────────────────────────────────────
  const setPermissionMode = useCallback((mode) => {
    setPermissionModeState(mode)
    setShowPermModeMenu(false)
    // Persist into prefs.features.permissionMode
    setPrefsState(p => {
      const next = { ...p, features: { ...(p.features || {}), permissionMode: mode } }
      setPref('features', next.features).catch(() => {})
      return next
    })
  }, [])

  const setThinkingEffort = useCallback((effort) => {
    setThinkingEffortState(effort)
    setPrefsState(p => {
      const next = { ...p, features: { ...(p.features || {}), thinkingEffort: effort } }
      setPref('features', next.features).catch(() => {})
      return next
    })
  }, [])

  // Close perm-mode popover when clicking outside
  useEffect(() => {
    if (!showPermModeMenu) return
    const handler = (e) => {
      if (permModeRef.current && !permModeRef.current.contains(e.target)) {
        setShowPermModeMenu(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [showPermModeMenu])

  // This chat's folders. Reloads when the chat or project changes, which is what
  // makes switching chats switch the working folder.
  useEffect(() => {
    if (!isDesktop()) return
    listRoots({ conversationId: scopeId, projectId: activeProject })
      .then(roots => {
        setChatRoots(roots)
        syncConversationWorkingFolder(scopeId, roots)
      })
      .catch(() => setChatRoots([]))
  }, [scopeId, activeProject, syncConversationWorkingFolder])

  // clientId, NOT id. A turn publishes its reasoning and tool steps under
  // targetClientId, and every other per-chat map here (loadingMap, streamingMap,
  // traceMapRef) is keyed the same way. Keying the activity stream on `id`
  // instead meant that the moment a chat was saved and had a database id, the
  // panel subscribed to one bucket while the turn wrote to another — so it sat
  // empty for every chat except a brand-new unsaved one.
  useEffect(() => {
    setActivityConversation(conv?.clientId || 'default')
  }, [conv?.clientId])

  const activeClientId = conv?.clientId
  const isStreamingHere = !!(activeClientId && loadingMap[activeClientId])
  const hasStreamHere = !!(activeClientId && hasStreamMap[activeClientId])
  const statusText = (activeClientId && statusMap[activeClientId]) || ''
  const currentStreamId = (activeClientId && streamIdMap[activeClientId]) || null
  // Derive per-active-chat tool state from maps
  const activeTools = (activeClientId && activeToolsMap[activeClientId]) || []
  const pendingToolResults = (activeClientId && pendingToolResultsMap[activeClientId]) || {}

  const activeClientIdRef = useRef(activeClientId)
  activeClientIdRef.current = activeClientId
  const companionActiveRef = useRef(false)
  companionActiveRef.current = companionMode || !!pipWindow

  /**
   * The single choke point for in-flight assistant text. `txt` is the full text
   * so far, not a delta; '' clears the chat's stream.
   */
  const setStreamText = useCallback((clientId, txt) => {
    if (!clientId) return
    if (txt) streamTextRef.current[clientId] = txt
    else delete streamTextRef.current[clientId]
    if (clientId === activeClientIdRef.current) {
      if (txt) streamViewRef.current?.push(txt)
      else streamViewRef.current?.clear()
      if (companionActiveRef.current) setCompanionStreamText(txt || '')
    }
    // Only the ''<->non-empty transition is state; every token in between is
    // pushed straight into the streaming view.
    setHasStreamMap(prev => (!!prev[clientId] === !!txt ? prev : { ...prev, [clientId]: !!txt }))
  }, [])

  const loadingMapRef = useRef(loadingMap)
  loadingMapRef.current = loadingMap  // always current — no useEffect lag
  const isStreamingHereRef = useRef(isStreamingHere)
  isStreamingHereRef.current = isStreamingHere
  const isAnyModalOpen = !!(
    showPalette || showAuthModal || showTerms || showProviderModal ||
    showPersonalise || showSkills || showPersonaModal || showDomainHub ||
    showDemoModal || showDiagnosticsModal || confirmModal || projectNameModal ||
    restoreModal || showDownloadModal || errorModalMsg || arena ||
    showScheduler || showMacroAutomation || showSubAgents || showAutoSkills || showFileEditor || showWhatsNew || showDesktopUpdateModal ||
    showTour || showUpgrade || showBilling ||
    // showAgents/showMcpModal/showPlugins/showDataDashboard/showToolPicker were
    // missing here before the DashboardShell migration folded all nine
    // sections onto one mechanism — same gap as browserOccluded above.
    // showAccount/showProviders/showPrivacy are the three that split off
    // "Settings" — see DASHBOARD_SECTIONS in DashboardShell.jsx.
    showAgents || showMcpModal || showPlugins || showDataDashboard || showToolPicker ||
    showAccount || showProviders || showPrivacy
  )
  const isAnyModalOpenRef = useRef(isAnyModalOpen)
  isAnyModalOpenRef.current = isAnyModalOpen

  // One DashboardShell, nine sections (Settings/Billing/Usage/Diagnostics/
  // Capabilities/Agents/Skills/MCP/Plugins) sharing it instead of nine
  // independent floating modals. dashActive picks whichever underlying flag
  // is on; navigateDashboard flips exactly one on and the rest off, so a
  // rail click inside the shell (or any external trigger button/command)
  // can never leave two sections "open" underneath at once.
  const dashActive = showAccount ? 'account'
    : showProviders ? 'providers'
    : showPersonalise ? 'settings'
    : showPrivacy ? 'privacy'
    : showBilling ? 'billing'
    : showDataDashboard ? 'usage'
    : showDiagnosticsModal ? 'diagnostics'
    : showToolPicker ? 'capabilities'
    : showAgents ? 'agents'
    : showSkills ? 'skills'
    : showMcpModal ? 'mcp'
    : showPlugins ? 'plugins'
    : null
  const dashActiveRef = useRef(dashActive)
  dashActiveRef.current = dashActive

  // Real per-page URL behaviour, not just a cosmetic query string: opening the
  // dashboard from chat is ONE browser-history back-stop — the Back button,
  // the rail's own "Back to Chat", and Escape all return you to the chat in a
  // single step. Switching between sections while the dashboard stays open
  // does NOT pile up nine more entries (replaceState, not pushState) — the
  // same way tabs inside any other app's settings screen don't each cost a
  // separate Back press. dashOwnedEntryRef tracks whether the CURRENT history
  // entry is one we (or a popstate that landed back on one of ours) actually
  // control, which is what makes calling history.back() on close safe rather
  // than a guess: a bare deep link's very first paint never sets it, so
  // closing from a fresh /app/billing link cleanly replaceStates to "/"
  // instead of risking a back() that leaves the site entirely.
  const dashOwnedEntryRef = useRef(false)
  const dashSyncingFromPopRef = useRef(false)

  const closeDashboard = useCallback(() => {
    setShowPersonalise(false); setShowBilling(false); setShowDiagnosticsModal(false)
    setShowAgents(false); setShowSkills(false); setShowMcpModal(false); setShowPlugins(false)
    setShowDataDashboard(false); setShowToolPicker(false)
    setShowAccount(false); setShowProviders(false); setShowPrivacy(false)
    try { document.title = 'Yogatik' } catch {}
    if (dashSyncingFromPopRef.current) return // the browser already moved; just sync state
    if (dashOwnedEntryRef.current) {
      dashOwnedEntryRef.current = false
      try { window.history.back(); return } catch {}
    }
    try {
      if (window.location.protocol === 'file:') {
        const url = new URL(window.location.href)
        url.hash = ''
        window.history.replaceState(null, '', url.pathname + url.search)
      } else {
        const url = new URL(window.location.href)
        url.pathname = '/'
        url.search = ''
        window.history.replaceState(null, '', url.pathname + url.hash)
      }
    } catch {}
  }, [])

  const navigateDashboard = useCallback((key) => {
    if (key === 'searchengine' || key === 'search') {
      setSettingsModalTab('searchengine')
      setShowSettingsModal(true)
      return
    }
    const wasOpen = !!dashActiveRef.current
    setShowPersonalise(key === 'settings')
    setShowBilling(key === 'billing')
    setShowDiagnosticsModal(key === 'diagnostics')
    setShowAgents(key === 'agents')
    setShowSkills(key === 'skills')
    setShowMcpModal(key === 'mcp')
    setShowPlugins(key === 'plugins')
    setShowDataDashboard(key === 'usage')
    setShowToolPicker(key === 'capabilities')
    setShowAccount(key === 'account')
    setShowProviders(key === 'providers')
    setShowPrivacy(key === 'privacy')
    if (!key || !DASHBOARD_KEYS.includes(key)) return
    try { document.title = `${DASHBOARD_TITLES[key] || key} — Yogatik` } catch {}
    if (dashSyncingFromPopRef.current) return // URL already correct; only the state needed syncing
    try {
      if (window.location.protocol === 'file:') {
        const target = `${window.location.pathname}#${dashboardPath(key)}`
        if (!wasOpen) {
          window.history.pushState({ dash: key }, '', target)
          dashOwnedEntryRef.current = true
        } else {
          window.history.replaceState({ dash: key }, '', target)
        }
      } else {
        const url = new URL(window.location.href)
        url.pathname = dashboardPath(key)
        url.search = ''
        const target = url.pathname + url.hash
        if (!wasOpen) {
          window.history.pushState({ dash: key }, '', target)
          dashOwnedEntryRef.current = true
        } else {
          window.history.replaceState({ dash: key }, '', target)
        }
      }
    } catch {}
  }, [])

  // Deep links + the browser's own Back/Forward. Legacy flat paths
  // (/billing, /agents, ...) and the old ?tab=/?modal=/?section= query forms
  // are still recognised on READ so nothing that ever linked to one breaks —
  // see the mount-time parse further down — but every write from here on
  // (and from navigateDashboard above) uses the canonical /app/<key> shape.
  useEffect(() => {
    const onPopState = () => {
      dashSyncingFromPopRef.current = true
      const raw = (window.location.pathname || '').toLowerCase().replace(/\/+$/, '')
      if (!isValidRoute(raw)) {
        setNotFoundRoute(raw)
      } else {
        setNotFoundRoute(null)
        const key = dashboardKeyFromPath(window.location.pathname) || dashboardKeyFromPath(window.location.hash)
        dashOwnedEntryRef.current = !!key
        if (key) navigateDashboard(key)
        else closeDashboard()
      }
      dashSyncingFromPopRef.current = false
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [navigateDashboard, closeDashboard])

  useEffect(() => {
    if (notFoundRoute) {
      document.title = '404 — Page Not Found | Yogatik'
    } else {
      document.title = 'Yogatik'
    }
  }, [notFoundRoute])

  // send() reads these refs so it always sees the latest state, even when
  // called from a closure captured during a previous render (e.g. right after
  // newChat() updates conversations but before the next React paint).
  const conversationsRef = useRef(conversations)
  conversationsRef.current = conversations
  const activeIdxRef = useRef(activeIdx)
  activeIdxRef.current = activeIdx

  // Fast in-memory cache for conversation messages and settings to make chat switching instantaneous
  const convCacheRef = useRef(new Map())

  const preloadConversation = useCallback(async (convId) => {
    if (!convId || convCacheRef.current.has(convId)) return
    try {
      const full = await getConversation(convId)
      if (full) {
        convCacheRef.current.set(convId, {
          ...full,
          hydratedMessages: (full.messages || []).map(hydrate),
        })
      }
    } catch {}
  }, [])

  // Provider/model must be persisted: the agent reads them from IndexedDB, so
  // React-only state meant every message silently went to the stored default.
  const setProvider = useCallback((id) => {
    preconnectProvider(id)
    const provDef = getLLMProviders()[id]
    const defModel = provDef?.default_model || provDef?.preferred?.[0] || provDef?.models?.[0] || ''
    // Keep the user's current choice as the default for the next chat, including
    // when the active conversation is still a new, unsaved draft.
    chatDefaultsRef.current = { ...chatDefaultsRef.current, provider: id, model: defModel }
    Promise.all([setActiveProvider(id), setActiveModel(id, defModel)]).catch(() => {})
    setProviderState(id)
    setModel(defModel)

    if (id === 'local') {
      const localTargetModel = defModel || DEFAULT_LOCAL_MODEL
      if (!isLocalReady(localTargetModel)) {
        setLocalBoot({ progress: 0, text: 'Preparing on-device model…' })
        loadLocalModel(localTargetModel, p => setLocalBoot(p))
          .then(() => { setLocalBoot({ ready: true }); refreshModels() })
          .catch(e => { setLocalBoot({ error: e.message }) })
      }
    }

    setConversations(prev => {
      const curIdx = activeIdxRef.current
      const targetClientId = prev[curIdx]?.clientId
      const next = prev.map((c, i) => {
        if (c.clientId !== targetClientId) return c
        const updated = { ...c, provider: id, model: defModel }
        if (updated.id) {
          updateConversationModel(updated.id, id, defModel, {
            systemPrompt: updated.systemPrompt,
            persona: updated.persona,
            temperature: updated.temperature,
            webSearch: updated.webSearch,
            tools: updated.tools,
          }).catch(() => {})
        }
        return updated
      })
      conversationsRef.current = next
      return next
    })
  }, [])

  // Warm DNS / TCP / TLS connection to active provider
  useEffect(() => {
    if (provider) preconnectProvider(provider)
  }, [provider])

  const chooseModel = useCallback((m, providerId = null) => {
    const cleanModel = normalizeModelName(m)
    setModel(cleanModel)
    const curIdx = activeIdxRef.current
    const targetClientId = conversationsRef.current[curIdx]?.clientId
    const activeConv = conversationsRef.current[curIdx]
    const pid = providerId || activeConv?.provider || provider
    chatDefaultsRef.current = { ...chatDefaultsRef.current, provider: pid, model: cleanModel }
    Promise.all([setActiveProvider(pid), setActiveModel(pid, cleanModel)]).catch(() => {})
    if (cleanModel) {
      addCustomModelToProvider(pid, cleanModel, { activate: false }).catch(() => {})
      setModels(prev => {
        const prov = prev[pid]
        if (!prov) return prev
        const existing = prov.models || []
        if (existing.includes(cleanModel)) return prev
        return {
          ...prev,
          [pid]: {
            ...prov,
            models: [cleanModel, ...existing],
          },
        }
      })
    }
    setConversations(prev => {
      const next = prev.map((c, i) => {
        if (c.clientId !== targetClientId) return c
        const updated = { ...c, provider: pid, model: cleanModel, lockModel: true }
        if (updated.id) {
          updateConversationModel(updated.id, pid, cleanModel, {
            lockModel: true,
            systemPrompt: updated.systemPrompt,
            persona: updated.persona,
            temperature: updated.temperature,
            webSearch: updated.webSearch,
            tools: updated.tools,
          }).catch(() => {})
        }
        return updated
      })
      conversationsRef.current = next
      return next
    })
  }, [provider])

  // Chat preferences persist across reloads like provider and model do.
  const setTemperature = useCallback((v) => {
    setTemperatureState(v)
    setConversations(prev => {
      const curIdx = activeIdxRef.current
      const targetClientId = prev[curIdx]?.clientId
      const next = prev.map((c, i) => {
        if (c.clientId !== targetClientId) return c
        const updated = { ...c, temperature: v }
        if (updated.id) {
          updateConversationModel(updated.id, updated.provider, updated.model, {
            systemPrompt: updated.systemPrompt,
            persona: updated.persona,
            temperature: v,
            webSearch: updated.webSearch,
            tools: updated.tools,
          }).catch(() => {})
        }
        return updated
      })
      conversationsRef.current = next
      return next
    })
  }, [])

  const setWebSearch = useCallback((v) => {
    setWebSearchState(v)
    setConversations(prev => {
      const curIdx = activeIdxRef.current
      const targetClientId = prev[curIdx]?.clientId
      const next = prev.map((c, i) => {
        if (c.clientId !== targetClientId) return c
        const updated = { ...c, webSearch: v }
        if (updated.id) {
          updateConversationModel(updated.id, updated.provider, updated.model, {
            systemPrompt: updated.systemPrompt,
            persona: updated.persona,
            temperature: updated.temperature,
            webSearch: v,
            tools: updated.tools,
          }).catch(() => {})
        }
        return updated
      })
      conversationsRef.current = next
      return next
    })
  }, [])

  const setAutoRoute = useCallback((v) => {
    setAutoRouteState(v)
    setPref('auto_route', v).catch(() => {})
  }, [])

  const setFallback = useCallback((v) => {
    setFallbackState(v)
    setPref('fallback', v).catch(() => {})
  }, [])

  const setToolsEnabled = useCallback((v) => {
    setToolsEnabledState(v)
    setConversations(prev => {
      const curIdx = activeIdxRef.current
      const targetClientId = prev[curIdx]?.clientId
      const next = prev.map((c, i) => {
        if (c.clientId !== targetClientId) return c
        const updated = { ...c, tools: v }
        if (updated.id) {
          updateConversationModel(updated.id, updated.provider, updated.model, {
            systemPrompt: updated.systemPrompt,
            persona: updated.persona,
            temperature: updated.temperature,
            webSearch: updated.webSearch,
            tools: v,
          }).catch(() => {})
        }
        return updated
      })
      conversationsRef.current = next
      return next
    })
  }, [])

  const setPersona = useCallback((personaId) => {
    setActiveTemplate(personaId)
    setConversations(prev => {
      const curIdx = activeIdxRef.current
      const targetClientId = prev[curIdx]?.clientId
      const next = prev.map((c, i) => {
        if (c.clientId !== targetClientId) return c
        const updated = { ...c, persona: personaId }
        if (updated.id) {
          updateConversationModel(updated.id, updated.provider, updated.model, {
            systemPrompt: updated.systemPrompt,
            persona: personaId,
            temperature: updated.temperature,
            webSearch: updated.webSearch,
            tools: updated.tools,
          }).catch(() => {})
        }
        return updated
      })
      conversationsRef.current = next
      return next
    })
  }, [])
  const updateChatOrchestration = useCallback((clientId, patch) => {
    if (!clientId) return
    const current = conversationsRef.current.find(chat => chat.clientId === clientId)
    if (!current) return
    const next = conversationsRef.current.map(chat => chat.clientId === clientId ? { ...chat, ...patch } : chat)
    conversationsRef.current = next
    setConversations(previous => previous.map(chat => chat.clientId === clientId ? { ...chat, ...patch } : chat))
    if (current.id) updateConversationModel(current.id, undefined, undefined, patch).catch(() => {})
  }, [])
  /** One updater for every small preference the Personalise panel owns. */
  const updatePref = useCallback((key, value) => {
    if (typeof key === 'object' && key !== null) {
      const entries = Object.entries(key)
      if (key.temperature !== undefined) {
        setTemperature(key.temperature)
      }
      setPrefsState(p => {
        const next = { ...p, ...key }
        for (const [k] of entries) {
          if (typeof k === 'string' && k.endsWith('_override')) {
            setLocaleOverrides(overridesFromPrefs(next))
            applyDocumentLocale()
            break
          }
        }
        return next
      })
      for (const [k, v] of entries) {
        setPref(k, v).catch(() => {})
      }
      return
    }

    if (key === 'temperature') {
      setTemperature(value)
    }

    setPrefsState(p => {
      const next = { ...p, [key]: value }
      if (typeof key === 'string' && key.endsWith('_override')) {
        setLocaleOverrides(overridesFromPrefs(next))
        applyDocumentLocale()
      }
      return next
    })
    const prefWrite = setPref(key, value)
    prefWrite.catch(() => {})
    if (key === 'cloudSync' && value === true) {
      return prefWrite.then(async () => {
        if (!user) {
          showToast('Automatic key backup is on. Sign in to sync existing keys across devices.')
          return { pulled: 0, pushed: 0, reason: 'signed-out' }
        }
        const result = await syncCloudKeys({ force: true })
        setKeyInfo(await getAllKeyInfo())
        setModels(await getModels())
        if (result?.reason) showToast(`Key backup could not finish: ${result.reason}`)
        else showToast(`Key sync complete: ${result?.pulled || 0} restored, ${result?.pushed || 0} backed up.`)
        return result
      }).catch(err => {
        const reason = err?.message || 'try again.'
        showToast(`Key backup could not finish: ${reason}`)
        return { pulled: 0, pushed: 0, reason }
      })
    }
    return prefWrite.catch(() => {})
  }, [setTemperature, user, showToast])

  // Only the tail of a long conversation is mounted; older turns stay in state
  // (and IndexedDB) but are not rendered until asked for. Keeps a 500-message
  // chat as cheap to paint as a fresh one.
  const allMessages = conv?.messages || []
  const shownMessages = useMemo(() =>
    allMessages.length > visibleCount
      ? allMessages.slice(-visibleCount)
      : allMessages,
    [allMessages, visibleCount]
  )
  const hiddenCount = allMessages.length - shownMessages.length

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
    document.body.setAttribute('data-theme', theme)
    try {
      localStorage.setItem('yogatik_theme', theme)
      localStorage.setItem('yogatik_theme_explicit', 'true')
    } catch {}
  }, [theme])

  // Cross-tab and system-preference theme synchronization
  useEffect(() => {
    const onStorage = (e) => {
      if (e.key === 'yogatik_theme' && e.newValue && (e.newValue === 'dark' || e.newValue === 'light' || e.newValue === 'contrast')) {
        setTheme(e.newValue)
      }
    }
    window.addEventListener('storage', onStorage)

    const mql = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null
    const onSchemeChange = (e) => {
      try {
        const explicit = localStorage.getItem('yogatik_theme_explicit')
        if (!explicit) {
          setTheme(e.matches ? 'dark' : 'light')
        }
      } catch {}
    }
    mql?.addEventListener?.('change', onSchemeChange)

    return () => {
      window.removeEventListener('storage', onStorage)
      mql?.removeEventListener?.('change', onSchemeChange)
    }
  }, [])

  // Device-class adaptive UI: data-device / data-density on <html>, the
  // --sat/--sab/--sal/--sar safe-area vars, and the viewport-meta repair
  // (ios input-focus jitter / notch / user zoom). One init per mount with
  // dispose on unmount, exactly like the theme effect above — StrictMode
  // and HMR remounts must not stack resize listeners.
  useEffect(() => {
    const controller = initDeviceClass()
    return controller.dispose
  }, [])
  // Follow the stream only while the user is already at the bottom. Yanking
  // someone back mid-read is the most annoying thing a chat UI can do.
  const scrollerRef = useRef(null)
  const messagesEnd = useRef(null)
  const [atBottom, setAtBottom] = useState(true)
  const scrollTicking = useRef(false)

  const onScroll = useCallback(() => {
    const el = scrollerRef.current
    if (!el) return
    atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120
    if (!scrollTicking.current) {
      scrollTicking.current = true
      requestAnimationFrame(() => {
        setAtBottom(atBottomRef.current)
        scrollTicking.current = false
      })
    }
  }, [])

  const scrollToBottom = useCallback((behavior = 'smooth') => {
    const el = scrollerRef.current
    if (el) {
      el.scrollTo({ top: el.scrollHeight, behavior })
    }
    setAtBottom(true)
  }, [])

  const getSystemPrompt = useCallback((query = '', customSystemPrompt = '', convPersona = null, roots = chatRoots) => {
    const personaToUse = convPersona || activeTemplate
    const t = promptTemplates.find(tpl => tpl.id === personaToUse)
    const basePrompt = customSystemPrompt || t?.system_prompt || 'You are Yogatik, an intelligent AI assistant.'

    let queryContext = ''
    const q = (query || '').toLowerCase()

    if (q.includes('ppt') || q.includes('presentation') || q.includes('slides') || q.includes('deck')) {
      queryContext = '\n\nQUERY-SPECIFIC FORMATTING (PRESENTATION SLIDES):\n' +
        '- Format content into clear slide blocks starting with `# Slide 1: [Title]`, `# Slide 2: [Title]`.\n' +
        '- Keep text concise, bullet-pointed, and executive-ready for 1-click PowerPoint (.ppt) export.'
    } else if (q.includes('prd') || q.includes('product requirement') || q.includes('spec') || q.includes('architecture')) {
      queryContext = '\n\nQUERY-SPECIFIC FORMATTING (EXECUTIVE PRD / SPEC):\n' +
        '- Include: 1. Executive Summary 2. Problem Statement 3. User Stories (Table) 4. Technical Architecture (Diagram) 5. Milestones & KPI Metrics.'
    } else if (q.includes('table') || q.includes('csv') || q.includes('compare') || q.includes('data')) {
      queryContext = '\n\nQUERY-SPECIFIC FORMATTING (DATA TABLE / SPREADSHEET):\n' +
        '- Present comparative data in structured Markdown tables (| Header 1 | Header 2 |) ready for 1-click CSV export.'
    }

    const isPro = ent?.state === 'pro' || (ent?.daysLeft && ent.daysLeft > 0)
    const desktopMode = isDesktop()

    const desktopProCtx = desktopMode
      ? `\n\nDESKTOP MODE & WORKSPACE FILE ACCESS (CRITICAL — ${isPro ? 'PRO SUBSCRIBED' : 'DESKTOP APP'}):\n` +
        `You are running inside the Yogatik DESKTOP APPLICATION${isPro ? ' with an active PRO SUBSCRIPTION' : ''}.\n` +
        `You have direct, unrestricted native access to this computer's local filesystem and the active workspace folders:\n` +
        (roots.length ? roots.map(r => `- ${r.path}${r.primary ? '  (primary)' : ''}`).join('\n') : '- Current workspace directory\n') +
        `\nYOU HAVE REAL, WORKING TOOLS FOR FULL FILE ACCESS:\n` +
        `- fs_list        → list files and directory tree\n` +
        `- fs_file_tree   → compact recursive project structure and file tree\n` +
        `- fs_find_files  → search and locate files by name or pattern (*.js, *.py, etc.)\n` +
        `- fs_search      → grep search across files and directories\n` +
        `- fs_read        → read file contents or specific line ranges\n` +
        `- fs_write       → create or write files\n` +
        `- fs_edit        → patch files with exact string replacement\n` +
        `- code_review_scan → deep defect, security, and performance analysis of code\n` +
        `- terminal_run   → run terminal commands, builds, tests, and CLI scripts\n` +
        `\nSTRICT INSTRUCTIONS ON FILE ACCESS & WORKSPACE AWARENESS:\n` +
        `1. NEVER tell the user that you "do not have access to files", "cannot read local files", "lack file access", or that "as an AI you cannot access files on this computer". You HAVE full file access.\n` +
        `2. NEVER ask the user to paste code or paste files if they are in the workspace or if the user asks to review code/files.\n` +
        `3. When the user asks to review code, identify bottlenecks, fix bugs, inspect files, or work with their project (even if they did not paste a snippet or specify a path), DO NOT claim you lack the code. Immediately call fs_file_tree, fs_list, or fs_find_files to discover the workspace files, and fs_read to inspect and analyze them directly!\n` +
        `4. Proactively inspect the project structure rather than telling the user to provide code manually.`
      : `\n\nWEB-SESSION FALLBACK RULES (CRITICAL — read before every response):\n` +
        `- You are running in a WEB SESSION (browser). Local fs_* tools are unavailable in web mode.\n` +
        `- For code tasks without file access → write the code directly in the chat as a code block.\n` +
        `- For file reading tasks in web mode → ask the user to paste the content or upload the file.\n` +
        `- The correct fallback chain for blocked tasks is: web_search → web_extract → js_execute → answer from reasoning.\n`

    return (
      basePrompt +
      desktopProCtx +
      queryContext +
      '\n\nTOOL-USE PRIORITY (CRITICAL — always follow these rules):\n' +
      '- ALWAYS call tools before answering from memory when real-time or external data is needed.\n' +
      '- For any question about current events, news, prices, weather, stock data, GitHub repos, trending, or anything after 2023: call `web_search` FIRST — never claim you cannot do it.\n' +
      '- For any translation request ("translate X to Y", "how do you say X in Y"): call the `translate` tool IMMEDIATELY.\n' +
      '- For any code execution, math computation, or data processing: call `js_execute` or `code_execute` instead of guessing.\n' +
      '- For any image generation, photorealistic art, or visual scenes: call `image_generate` or `sticker_generate`.\n' +
      '- For PDF document creation / PDF export: call `md_to_pdf` (it automatically renders an instant 1-click download button in the chat UI; do NOT output raw base64 or write local files manually).\n' +
      '- For Word (.doc), PowerPoint (.pptx), or CSV file creation: call `doc_export` or `doc_enhance`.\n' +
      '- For research/deep analysis: call `deep_research` or `web_search` to gather facts before responding.\n' +
      '- Accuracy over speed: if you are uncertain about a fact, use a tool to verify it. Do NOT guess or hallucinate.\n' +
      '- When tools are enabled, prefer multi-step tool chains to build complete, accurate answers.\n' +
      '\nPRESENTATION, DOCUMENT & SLIDE ENHANCEMENT GUIDELINES:\n' +
      '- Present answers with high visual clarity: use clear headers (#, ##), formatted bullet points, bold key terms, and structured Markdown tables.\n' +
      '- When creating PowerPoint presentations (.pptx), structure slides cleanly using horizontal rules (`---`) between slides, `# Slide Title` or `## Slide Title`, formatted bullets with `* **Key Term**: Detailed explanation`, KPI stat callouts (e.g. `+45% Growth`, `$2.5M Revenue`, `99.9% Uptime`), and comparison tables (`| Feature | Value |`).\n' +
      '- When creating or editing PowerPoint presentations, Word documents, CSV spreadsheets, or reports, call `doc_export` or `doc_enhance` to generate high-quality files with slide graphics, calculated totals, and executive styling.\n' +
      '- When asked to generate visual aids, graphics, icons, or stickers, call the `sticker_generate` or `image_generate` tools.\n' +
      '- When explaining processes or workflows, include Mermaid flowcharts using `diagram` or ```mermaid code blocks so diagrams are razor-sharp vector graphics with readable text.\n' +
      '- Keep document exports (Word .doc, PowerPoint .pptx, CSV) structured into clean sections and slides.'
    )
  }, [promptTemplates, activeTemplate, chatRoots, ent])

  // Context meter: the system prompt is the dominant STATIC cost per
  // conversation. getSystemPrompt's identity changes exactly when the pieces
  // that build it change (templates/persona/roots/entitlement), so this memo
  // recomputes only then — a keystroke costs a string length in ContextMeter,
  // never a full prompt rebuild.
  const activeSystemPrompt = useMemo(
    () => getSystemPrompt('', '', null),
    [getSystemPrompt],
  )

  const ensureLiveConversation = useCallback(async (session = {}) => {
    if (liveConvRef.current) return liveConvRef.current

    const current = conversationsRef.current[activeIdxRef.current]
    if (current?.id) {
      liveConvRef.current = current.id
      return current.id
    }

    const now = new Date()
    const title = current?.title && current.title !== 'New Chat'
      ? current.title
      : `Live — ${now.toLocaleString()}`
    const providerId = session.provider || current?.provider || provider || 'local'
    const modelId = session.model ?? current?.model ?? model ?? ''
    const settings = {
      systemPrompt: current?.systemPrompt || '',
      persona: current?.persona || 'default',
      temperature: current?.temperature ?? temperature,
      webSearch: current?.webSearch ?? webSearch,
      tools: current?.tools ?? tools,
    }
    const id = await createConversation(
      title,
      current?.projectId ?? activeProject ?? null,
      providerId,
      modelId,
      settings,
    )
    if (!id) throw new Error('Could not create a conversation for the Live session.')
    if (current?.folder) await updateConversationFolder(id, current.folder).catch(() => {})

    liveConvRef.current = id
    if (current?.clientId) {
      await Promise.allSettled([
        rebindChatRoots(current.clientId, id),
        rebindChatScope(current.clientId, id),
      ])
    }

    const liveConversation = {
      ...(current || {}),
      id,
      title,
      messages: current?.messages || [],
      provider: providerId,
      model: modelId,
      systemPrompt: settings.systemPrompt,
      persona: settings.persona,
      temperature: settings.temperature,
      webSearch: settings.webSearch,
      tools: settings.tools,
    }
    setConversations(prev => {
      const next = current?.clientId
        ? prev.map(c => c.clientId === current.clientId ? liveConversation : c)
        : prev.some(c => c.id === id) ? prev : [...prev, liveConversation]
      conversationsRef.current = next
      return next
    })
    return id
  }, [activeProject?.id, model, provider, temperature, tools, webSearch])

  const [showLive, setShowLive] = useState(false)

  /** Start Live with the active chat's provider and model. */
  const startLive = useCallback(async () => {
    const current = conversationsRef.current[activeIdxRef.current]
    const cfg = await getLiveConfig({
      provider: current?.provider || provider,
      model: current?.model || model,
    }).catch(() => ({ available: false }))
    if (!cfg.available) {
      setErrorModalMsg('Live needs a model provider to talk to.\n\nAdd an API key for a hosted provider, or configure a local model in Settings. Then choose a provider and model for this chat and try again.')
      return
    }
    let conversationId = null
    try {
      conversationId = await ensureLiveConversation(cfg)
    } catch (error) {
      console.error('Could not prepare a conversation for Live', error)
      showToast('Live can start, but this session may not be saved to chat.')
    }
    if (typeof window !== 'undefined' && window.location.pathname !== '/live' && window.location.hash !== '#live') {
      try {
        if (window.location.protocol === 'file:') {
          window.history.pushState({ live: true }, '', `${window.location.pathname}#live`)
        } else {
          window.history.pushState({ live: true }, '', '/live')
        }
      } catch {}
    }
    setLiveConfig({ ...cfg, conversationId, projectId: activeProject?.id || null, persona: getSystemPrompt() })
  }, [activeProject?.id, ensureLiveConversation, getSystemPrompt, showToast, provider, model])

  /** Write each completed spoken turn into the current conversation. */
  const saveLiveTurn = useCallback(async (role, text) => {
    const msg = { role, content: text, sources: [], createdAt: Date.now(), live: true }
    try {
      const id = liveConvRef.current || await ensureLiveConversation(liveConfig || {})
      if (!id) return
      await saveMessage(id, msg)
      setConversations(prev => {
        const next = prev.map(c => c.id === id
          ? { ...c, messages: [...(c.messages || []), msg] }
          : c)
        conversationsRef.current = next
        return next
      })
    } catch (e) { console.error('Failed to persist live turn', e) }
  }, [ensureLiveConversation, liveConfig])

  // When a chat is opened, loaded, or switched, always show the latest prompt and response at the bottom
  const activeChatKey = conv?.id || conv?.clientId || String(activeIdx)
  useEffect(() => {
    if (!conv?.messages || conv.messages.length === 0) return
    const el = scrollerRef.current
    if (el) {
      el.scrollTop = el.scrollHeight
    } else {
      scrollToBottom('auto')
    }

    // Second pass after Markdown / Math / Code highlights calculate heights
    const timer = setTimeout(() => {
      const el2 = scrollerRef.current
      if (el2) {
        el2.scrollTop = el2.scrollHeight
      } else {
        scrollToBottom('auto')
      }
    }, 60)
    return () => clearTimeout(timer)
  }, [activeChatKey, conv?.messages?.length, scrollToBottom])

  useEffect(() => {
    if (!isStreamingHere) return
    if (atBottom) scrollToBottom(hasStreamHere ? 'auto' : 'smooth')
  }, [conv?.messages, hasStreamHere, isStreamingHere, atBottom, scrollToBottom])

  // Following the growing stream is imperative for the same reason the text is:
  // keying it on the text would restore the per-token re-render.
  const atBottomRef = useRef(atBottom)
  atBottomRef.current = atBottom
  const followStream = useCallback(() => {
    if (atBottomRef.current) {
      const el = scrollerRef.current
      if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'auto' })
    }
  }, [])

  // A chat switch (or opening the companion) must show whatever that chat has
  // already streamed — the ref kept it, but this surface reads it as a prop.
  useEffect(() => {
    setCompanionStreamText(streamTextRef.current[activeClientId] || '')
  }, [activeClientId, companionMode, pipWindow])

  useEffect(() => {
    const on = async () => {
      setOnline(true)
      try {
        const sent = await flushOutbox(async (text, item) => {
          const chat = conversationsRef.current.find(c => item.chatId != null ? c.id === item.chatId : item.clientId && c.clientId === item.clientId)
          if (!chat || !sendRef.current) return false
          return sendRef.current(text, null, null, { targetClientId: chat.clientId, composer: {} })
        })
        if (sent > 0) {
          showToast(`Reconnected — sent ${sent} queued message${sent === 1 ? '' : 's'}`)
        }
      } catch {}
    }
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off) }
  }, [showToast])

  // PWA install prompt
  useEffect(() => {
    const handler = (e) => { e.preventDefault(); setPwaPrompt(e); setShowPwaInstall(true) }
    window.addEventListener('beforeinstallprompt', handler)
    return () => window.removeEventListener('beforeinstallprompt', handler)
  }, [])

  // What's New Version Check: automatically show release updates on new version
  useEffect(() => {
    try {
      if (!hasSeenCurrentVersion()) {
        setShowWhatsNew(true)
      }
    } catch {}
  }, [])

  const [listening, setListening] = useState(false)

  const toggleVoiceInput = useCallback(() => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!SR) {
      setErrorModalMsg('Voice dictation is not supported by your browser.')
      return
    }
    if (listening) {
      setListening(false)
      return
    }
    try {
      const rec = new SR()
      rec.continuous = false
      rec.interimResults = true
      rec.lang = navigator.language || 'en-US'
      rec.onstart = () => setListening(true)
      rec.onend = () => setListening(false)
      rec.onerror = () => setListening(false)
      rec.onresult = (e) => {
        const text = Array.from(e.results).map(r => r[0].transcript).join('')
        setInput(text)
      }
      rec.start()
    } catch {
      setListening(false)
    }
}, [listening])

  // Global Keyboard Shortcuts (Alt+L: Live, Alt+V: Vision, Alt+K: Command Palette)
  useEffect(() => {
    const handleGlobalShortcuts = (e) => {
      if (!e.altKey) return
      const k = e.key.toLowerCase()
      if (k === 'l') {
        e.preventDefault()
        if (liveConfig) setLiveConfig(null)
        else startLive()
      } else if (k === 'k') {
        e.preventDefault()
        setShowPalette(prev => !prev)
      } else if (k === 'v') {
        e.preventDefault()
        if (!liveConfig) startLive()
      }
    }
    window.addEventListener('keydown', handleGlobalShortcuts)
    return () => window.removeEventListener('keydown', handleGlobalShortcuts)
  }, [liveConfig, startLive])

  // URL routing synchronization for /live page
  useEffect(() => {
    const handlePopState = () => {
      const path = (window.location.pathname || '').toLowerCase().replace(/\/+$/, '')
      const hash = (window.location.hash || '').toLowerCase()
      if (path === '/live' || hash === '#live' || hash === '#/live') {
        if (!liveConfig) startLive()
      } else {
        if (liveConfig) setLiveConfig(null)
      }
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [liveConfig, startLive])



  const installPwa = async () => {
    if (!pwaPrompt) return
    pwaPrompt.prompt()
    const result = await pwaPrompt.userChoice
    if (result.outcome === 'accepted') setShowPwaInstall(false)
    setPwaPrompt(null)
  }

  useEffect(() => {
    refreshModels()
  }, [provider])

  // Ollama's daemon can take several seconds to come up after autoStartOllama
  // fires at boot (see ollama.js) — the app's own first model fetch races it
  // and usually loses. If the active provider was already 'ollama' (the
  // desktop default), the effect above never refires because `provider`
  // never changes, so the stale empty model list stuck around for the whole
  // session. This picks up the readiness event ollama.js broadcasts once the
  // daemon has actually answered, and re-fetches for real.
  useEffect(() => {
    const onOllamaReady = () => {
      refreshModels()
      getAllProviderStatus().then(setProviderStatus).catch(() => {})
    }
    window.addEventListener('yogatik:ollama-ready', onOllamaReady)
    return () => window.removeEventListener('yogatik:ollama-ready', onOllamaReady)
  }, [])

  // Handle AI and external requests to open modals or update settings dynamically
  useEffect(() => {
    const handleOpenModal = (e) => {
      const { modal, props = {} } = e.detail || {}
      if (modal === 'settings') {
        if (props.tab) setSettingsModalTab(props.tab)
        setShowSettingsModal(true)
      } else if (modal === 'file_editor') {
        setFileEditorProps({ filePath: props.filePath || '', initialContent: props.initialContent || props.content || '' })
        setShowFileEditor(true)
      } else if (modal === 'domain_hub') {
        setShowDomainHub(true)
      } else if (modal === 'diagnostics') {
        setShowDiagnosticsModal(true)
      } else if (modal === 'torrent_manager') {
        handleOpenTorrentDownloader(props)
      } else if (modal === 'mcp') {
        setShowMcpModal(true)
      } else if (modal === 'app_overview') {
        setShowOverviewModal(true)
      } else if (modal === 'shortcuts') {
        setShowShortcutsModal(true)
      } else if (modal === 'vision' || modal === 'live') {
        startLive()
      } else if (modal === 'auto_skills') {
        setShowAutoSkills(true)
      }
    }

    const handleSettingsChanged = (e) => {
      const { key, value } = e.detail || {}
      if (key === 'theme') {
        handleSetTheme(value === 'light' ? 'light' : 'dark')
      } else if (key === 'temperature') {
        setTemperature(Number(value))
      } else if (key === 'active_provider' || key === 'provider') {
        setProvider(value)
      } else if (key === 'active_model' || key === 'model') {
        chooseModel(value)
      } else if (key === 'webSearch') {
        setWebSearch(Boolean(value))
      } else if (key === 'autoRoute') {
        setAutoRoute(Boolean(value))
      } else if (key === 'fallback') {
        setFallback(Boolean(value))
      } else if (key === 'toolsEnabled') {
        setToolsEnabled(Boolean(value))
      } else if (key === 'active_project') {
        setActiveProject(value)
      }
    }

    window.addEventListener('yogatik:open-modal', handleOpenModal)
    window.addEventListener('yogatik:settings-changed', handleSettingsChanged)
    return () => {
      window.removeEventListener('yogatik:open-modal', handleOpenModal)
      window.removeEventListener('yogatik:settings-changed', handleSettingsChanged)
    }
  }, [chooseModel, setTemperature, startLive])

  // Cheap: cached probe result, else the name heuristic. Tells the user BEFORE
  // they send whether the image goes to the model or gets read on-device.
  useEffect(() => {
    let live = true
    getVisionStatus(provider, model)
      .then(v => { if (live) setModelSees(v.cached ?? v.guessed) })
      .catch(() => { if (live) setModelSees(null) })
    return () => { live = false }
  }, [provider, model])

  // Verify the *selected* model automatically. Asking the user to remember a
  // Test button meant a green badge could describe a model they had since
  // changed away from.
  useEffect(() => {
    if (!models[provider]?.available) return
    const target = model || models[provider]?.default_model
    if (!target) return

    let cancelled = false
    const t = setTimeout(async () => {
      setVerifying(true)
      try {
        await ensureTested(provider, target)   // cached for 30 min per model
        if (!cancelled) {
          setProviderStatus(await getAllProviderStatus())
          setMeasuredModels(await getMeasuredModels(provider))
        }
      } finally {
        if (!cancelled) setVerifying(false)
      }
    }, 500)   // debounce: typing in the model box shouldn't fire a test per keystroke

    return () => { cancelled = true; clearTimeout(t); setVerifying(false) }
  }, [provider, model, models[provider]?.available, models[provider]?.default_model])

  useEffect(() => {
    refreshModels()
    refreshTemplates()
    refreshDocs()
    // Conversations live in IndexedDB and belong to this device, not to an
    // account — load them whether or not the user has signed in.
    getActiveProject().then(pid => { setActiveProjectState(pid); loadConversations(pid) })
    getMe().then(u => {
      if (u) {
        setUser(u)
        loadEntitlement().then(setEnt).catch(() => {})
        syncCloudKeys().then((res) => {
          if (res?.pulled > 0 || res?.pushed > 0) {
            refreshKeys()
            refreshModels()
          }
        }).catch(() => {})
      }
    }).catch(() => {})
    // Entitlement: fast synchronous cache initialized, plus async validation
    loadEntitlement().then(setEnt).catch(() => {})
    getActiveProvider().then(async (p) => {
      let activeP = p
      if (activeP === 'chromeai') {
        activeP = 'local'
        await setActiveProvider('local').catch(() => {})
      }
      setProviderState(activeP)
      setModel(await getActiveModel(activeP) || '')
      setProviderStatus(await getAllProviderStatus())
    }).catch(() => {})
    getPrefs().then(pref => {
      if (pref.temperature !== null && pref.temperature !== undefined) setTemperatureState(pref.temperature)
      if (pref.web_search !== null && pref.web_search !== undefined) setWebSearchState(pref.web_search)
      if (pref.tools_enabled !== null && pref.tools_enabled !== undefined) setToolsEnabledState(pref.tools_enabled)
      if (pref.persona) setActiveTemplate(pref.persona)
      if (pref.auto_route !== null && pref.auto_route !== undefined) setAutoRouteState(pref.auto_route)
      if (pref.fallback !== null && pref.fallback !== undefined) setFallbackState(pref.fallback)
      setLocaleOverrides(overridesFromPrefs(pref))
      applyDocumentLocale()
      setPrefsState(pref)
      // Restore saved permission mode & thinking effort
      if (pref?.features?.permissionMode) setPermissionModeState(pref.features.permissionMode)
      if (pref?.features?.thinkingEffort) setThinkingEffortState(pref.features.thinkingEffort)
    }).catch(() => {})
    refreshToolPrefs()
    refreshKeys()
    getTodayUsage().then(setUsage).catch(() => {})

    // Android share sheet / app shortcuts / direct URL routing.
    // /app/<key> (dashboardKeyFromPath) is the CURRENT canonical shape and is
    // checked first. The flat paths below it predate the /app/ namespace and
    // are kept read-only for anything that already linked to one — note
    // /settings specifically is dead in production (firebase.json rewrites it
    // server-side to the static settings.html marketing page before index.html
    // is ever served), left here only because it's harmless and matches local
    // dev, where that rewrite doesn't run.
    const params = new URLSearchParams(location.search)
    const rawPath = (location.pathname || '').toLowerCase().replace(/\/+$/, '')
    if (!isValidRoute(rawPath)) {
      setNotFoundRoute(rawPath)
    } else {
      setNotFoundRoute(null)
      const tabFromPath = dashboardKeyFromPath(rawPath)
        || dashboardKeyFromPath(location.hash)
        || (rawPath === '/settings' ? 'settings'
        : rawPath === '/billing' ? 'billing'
        : rawPath === '/agents' ? 'agents'
        : rawPath === '/skills' ? 'skills'
        : rawPath === '/mcp' ? 'mcp'
        : rawPath === '/plugins' ? 'plugins'
        : rawPath === '/diagnostics' ? 'diagnostics'
        : rawPath === '/usage' ? 'usage'
        : rawPath === '/capabilities' || rawPath === '/tools-picker' ? 'capabilities'
        : null)

      const tabFromQuery = params.get('tab') || params.get('modal') || params.get('section')
      const activeDashboardTab = tabFromPath || tabFromQuery

      if (activeDashboardTab) {
        // Silent: the state should reflect whatever URL the user actually
        // arrived on, but this first paint must not itself count as a history
        // entry we own — see dashOwnedEntryRef above. A legacy flat path or a
        // ?tab= link is intentionally left as-is rather than rewritten to
        // /app/<key> here, so refreshing or resharing the exact link a user
        // already has keeps working identically.
        dashSyncingFromPopRef.current = true
        navigateDashboard(activeDashboardTab)
        dashSyncingFromPopRef.current = false
      }
    }

    const shared = [params.get('title'), params.get('text'), params.get('url')]
      .filter(Boolean).join('\n').trim()
    if (shared) {
      setInput(params.get('intent') === 'research' ? `Research this:\n${shared}` : shared)
      setTimeout(() => textareaRef.current?.focus(), 0)
    }
    if (params.get('intent') === 'research' && !shared) setInput('Research ')
    // Live is a standalone mode: launched from a PWA shortcut or /live route
    if (params.get('live') || rawPath === '/live') startLive()
    // Deep link from the marketing pages (/platforms, /pricing) straight to the
    // paywall. One upgrade surface and one sign-in surface: the static pages
    // describe the plans and hand off here, rather than growing a second
    // checkout and a second auth flow that can drift from these.
    if (params.get('upgrade') || rawPath === '/upgrade') setShowUpgrade(true)
    if (params.get('signin') || rawPath === '/signin' || rawPath === '/login') requestSignIn()

    // Redirect back from the /checkout page after a successful payment.
    // Poll for the webhook to land (up to ~2 minutes) and refresh UI when Pro unlocks.
    if (params.get('paid') === '1') {
      // Clean the URL immediately — don't re-poll on a hard refresh.
      try { history.replaceState(null, '', location.pathname) } catch {}
      // Show an interim toast
      showToast('🎉 Payment received! Activating Pro — this takes a few seconds…')
      const doPoll = async () => {
        try {
          const me = await getMe()
          const idToken = me?.idToken || null
          const uid = me?.uid || me?.id || null
          // Give the webhook a head start before the first tick.
          await new Promise(r => setTimeout(r, 2000))
          const stopPoll = pollForUpgrade({
            idToken, uid,
            attempts: 40,       // up to ~2 minutes at 3s intervals
            intervalMs: 3000,
            onUnlocked: (st) => {
              setEnt(st)
              showToast('✅ You\'re now on Yogatik Pro! Enjoy unlimited access.')
              stopPoll?.()
            },
          })
        } catch {}
      }
      doPoll()
    }

    if (shared || params.get('new') || params.get('intent') || (params.get('live') && rawPath !== '/live') || params.get('upgrade') || params.get('signin')) {
      history.replaceState(null, '', location.pathname)   // don't re-fire on reload
    }
    // Note: Speech Recognition is initialised on-demand in toggleVoiceInput;
    // no duplicate init is needed here.
    // Global Keyboard Shortcuts
    const handleGlobalKeyDown = (e) => {
      // Ctrl/Cmd+K -> command palette
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault()
        setShowPalette(v => !v)
      }
      // Ctrl+Shift+O or Cmd+Shift+O -> New Chat
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'O' || e.key === 'o')) {
        e.preventDefault()
        newChatRef.current?.()
      }
      // Ctrl+B / Cmd+B -> toggle the workspace dock (explorer, search, changes).
      // Not guarded by isAnyModalOpen: the dock is not a modal, and being able
      // to open the file tree while a panel is up is the normal case.
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'b' || e.key === 'B')) {
        e.preventDefault()
        setShowWorkspace(v => !v)
      }
      // Ctrl+` -> toggle the terminal drawer. The universal IDE binding, and
      // like the dock it is deliberately NOT guarded by isAnyModalOpen: seeing
      // what the agent is running is exactly what you want while something else
      // is open.
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && !e.repeat && (e.key === '`' || e.key === '~' || (e.code === 'Backquote' && e.key === '`'))) {
        e.preventDefault()
        handleOpenTerminal()
      }
      // Alt+D -> Social Media & Domain Intelligence Hub
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'd' || e.key === 'D')) {
        e.preventDefault()
        if (isDesktop() && window.__YOGATIK_DESKTOP__?.openDomainHub) {
          window.__YOGATIK_DESKTOP__.openDomainHub()
        } else {
          setShowDomainHub(v => !v)
        }
      }
      // Ctrl+Shift+F -> Feature Center
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'f' || e.key === 'F')) {
        e.preventDefault()
        handleOpenFeatureCenter()
      }
      // Escape -> Stop generation (only if THIS chat is generating AND no modal is open)
      if (e.key === 'Escape') {
        if (isAnyModalOpenRef.current) return
        if (isStreamingHereRef.current) {
          e.preventDefault()
          handleStopRef.current?.()
        }
      }
    }
    window.addEventListener('keydown', handleGlobalKeyDown)
    return () => window.removeEventListener('keydown', handleGlobalKeyDown)
  }, [])


  // One fetch, not two: getProviders() is an alias of getModels() and the
  // second call only fed state nothing ever read.
  const refreshModels = useCallback(() => {
    getModels().then(setModels).catch(() => {})
  }, [])

  const refreshProviderCatalog = useCallback(async providerId => {
    const catalog = await getModels({ providerId, force: true })
    if (catalog[providerId]) setModels(previous => ({ ...previous, ...catalog }))
    setMeasuredModels(await getMeasuredModels(providerId).catch(() => ({})))
  }, [])

  const refreshTemplates = useCallback(() => {
    getTemplates().then(setPromptTemplates).catch(() => {})
  }, [])

  const refreshDocs = useCallback(() => {
    getActiveProject().then(pid => listDocuments(pid)).then(setDocs).catch(() => {})
  }, [])

  const refreshProjects = useCallback(() => {
    getProjects().then(setProjects).catch(() => {})
  }, [])

  const chooseProject = async (pid) => {
    setActiveProjectState(pid)
    await setActiveProject(pid)
    await loadConversations(pid)
    refreshDocs()
  }

  const addProject = () => {
    setProjectNameModal({
      onSubmit: async (name) => {
        setProjectNameModal(null)
        if (!name?.trim()) return
        const proj = await createProject(name.trim())
        refreshProjects()
        chooseProject(proj?.id ?? proj)
      }
    })
  }

  const removeProject = async (pid) => {
    showConfirm(
      'Delete this project? Its chats and documents are kept and moved out of the project.',
      async () => { await deleteProject(pid); refreshProjects(); chooseProject(null) },
      { okLabel: 'Delete Project' }
    )
  }

  const refreshKeys = useCallback(() => {
    getAllKeyInfo().then(setKeyInfo).catch(() => {})
  }, [])

  const forgetKey = async (pid) => {
    await forgetApiKey(pid)
    refreshKeys()
    refreshModels()
    setProviderStatus(await getAllProviderStatus())
  }

  const showInfoModal = (title, msg) => {
    setErrorModalMsg({ title, msg, isError: false })
  }

  /** Manual nudge — sync already runs on sign-in and on every key save. */
  const handleSyncNow = async () => {
    setSyncing(true)
    try {
      const { pulled = 0, pushed = 0 } = await syncCloudKeys()
      refreshKeys()
      refreshModels()
      showInfoModal('Cloud Sync', pulled || pushed
        ? `Synced: ${pulled} key${pulled === 1 ? '' : 's'} brought to this device, ${pushed} uploaded.`
        : 'Everything is already up to date on this device.')
    } catch (e) {
      setErrorModalMsg(e.message)
    } finally {
      setSyncing(false)
    }
  }

  // Tool enablement is per chat, inheriting the global default. clientId is the
  // conversation identity everywhere else in this file (channel, loadingMap,
  // aborters, streaming), so it is the identity here too — using conv.id would
  // silently change key the moment a chat is first saved to the database.
  // MUST match what runAgent resolves (`conversationId: convId || clientId`),
  // or the panel writes one key and the agent reads another — and the per-chat
  // choice silently stops applying the moment the chat is saved.
  // (scopeId itself is declared once, further up, right after `conv` — this
  // used to redeclare it a second time here, which is a SyntaxError esbuild/
  // Vite reject outright: `const` cannot be declared twice in the same scope.
  // That meant the app could not be built at all until this was found.)

  const refreshToolPrefs = useCallback(() => {
    getTools(scopeId).then(setToolPrefs).catch(() => {})
  }, [scopeId])

  useEffect(() => {
    if (dashActive === 'capabilities') refreshToolPrefs()
  }, [dashActive, refreshToolPrefs])

  const toggleTool = async (name, enabled) => {
    await setToolEnabled(name, enabled, scopeId)
    refreshToolPrefs()
  }

  const toggleToolGroup = async (group, enabled, visibleNames) => {
    const names = Array.isArray(visibleNames)
      ? visibleNames
      : toolPrefs.filter(t => t.group === group).map(t => t.name)
    await setToolsEnabledBulk(names, enabled, scopeId)
    refreshToolPrefs()
  }

  const hydrate = (m) => ({
    role: m.role, content: typeof m.content === 'string' ? m.content : (Array.isArray(m.content) ? m.content.filter(p => p.type === 'text').map(p => p.text).join('\n') : String(m.content ?? '')),
    sources: m.sources || [],
    toolResults: m.toolResults || undefined,
    toolsUsed: m.toolsUsed || undefined,
    trace: m.trace || undefined,
    fileChanges: m.fileChanges || undefined,
    provider: m.provider || undefined,
    model: m.model || undefined,
    createdAt: m.createdAt,
  })

  const loadConversations = useCallback(async (projectId = activeProject) => {
    const [convs, storedProvider, pref] = await Promise.all([
      getConversations(projectId ?? undefined), getActiveProvider().catch(() => null), getPrefs().catch(() => ({})),
    ])
    const activeP = storedProvider || "local"
    const activeM = (await getActiveModel(activeP).catch(() => "")) || ""
    chatDefaultsRef.current = {
      provider: activeP, model: activeM, persona: pref?.persona || "default",
      temperature: pref?.temperature ?? 1, webSearch: pref?.web_search ?? true, tools: pref?.tools_enabled ?? true,
    }
    if (!convs.length) {
      const defConv = {
        clientId: `c_def_${Date.now()}`,
        id: null,
        projectId: projectId ?? null,
        title: 'New Chat',
        messages: [],
        provider: activeP,
        model: activeM,
        systemPrompt: '',
        persona: pref?.persona || 'default',
        temperature: pref?.temperature ?? 1.0,
        webSearch: pref?.web_search ?? true,
        tools: pref?.tools_enabled ?? true,
      }
      if (isDesktop()) {
        const roots = await listRoots({ conversationId: defConv.clientId, projectId: defConv.projectId }).catch(() => [])
        const primary = roots.find(root => root?.primary) || roots[0]
        defConv.workingFolder = primary?.label || null
      }
      setConversations([defConv])
      conversationsRef.current = [defConv]
      setActiveIdx(0)
      activeIdxRef.current = 0
      setProviderState(activeP)
      setModel(activeM)
      if (pref?.temperature !== null && pref?.temperature !== undefined) setTemperatureState(pref.temperature)
      if (pref?.web_search !== null && pref?.web_search !== undefined) setWebSearchState(pref.web_search)
      if (pref?.tools_enabled !== null && pref?.tools_enabled !== undefined) setToolsEnabledState(pref.tools_enabled)
      if (pref?.persona) setActiveTemplate(pref.persona)
      return
    }
    const [first, rootsByConversation] = await Promise.all([
      getConversation(convs[0].id),
      listRootsByConversation(convs).catch(() => ({})),
    ])
    if (first && first.id) {
      convCacheRef.current.set(first.id, {
        ...first,
        hydratedMessages: (first.messages || []).map(hydrate),
      })
    }
    const mapped = convs.map((c, i) => {
      const roots = rootsByConversation[String(c.id)] || []
      const primaryRoot = roots.find(root => root?.primary) || roots[0]
      return {
        clientId: `c_${c.id}`,
        id: c.id,
        projectId: c.projectId ?? null,
        title: c.title,
        folder: c.folder || null,
        workingFolder: primaryRoot?.label || null,
        tags: c.tags || [],
        provider: c.provider || activeP,
        model: c.model ?? (c.provider && c.provider !== activeP ? '' : activeM),
        systemPrompt: c.settings?.systemPrompt ?? c.systemPrompt ?? '',
        persona: c.settings?.persona ?? c.persona ?? 'default',
        temperature: c.settings?.temperature ?? c.temperature ?? chatDefaultsRef.current.temperature,
        webSearch: c.settings?.webSearch ?? c.webSearch ?? chatDefaultsRef.current.webSearch,
        tools: c.settings?.tools ?? c.tools ?? chatDefaultsRef.current.tools,
        lockModel: Boolean(c.settings?.lockModel),
        selectedLlms: Array.isArray(c.settings?.selectedLlms) ? c.settings.selectedLlms : [],
        orchestrationMode: c.settings?.orchestrationMode || DEFAULT_ORCHESTRATION_MODE,
        maxCandidates: c.settings?.maxCandidates ?? c.maxCandidates ?? DEFAULT_MAX_CANDIDATE_MODELS,
        adaptiveSimplePrompts: Boolean(c.settings?.adaptiveSimplePrompts ?? c.adaptiveSimplePrompts),
        maxParallelModels: c.settings?.maxParallelModels ?? c.maxParallelModels ?? DEFAULT_MAX_PARALLEL_MODELS,
        messages: i === 0 && first ? (first.messages || []).map(hydrate) : [],
      }
    })
    const filtered = mapped.filter(c => c.title || (c.messages && c.messages.length))
    setConversations(filtered)
    conversationsRef.current = filtered
    if (!filtered.length) {
      setActiveIdx(0)
      activeIdxRef.current = 0
    } else {
      const top = filtered[0]
      // Start a fresh chat from the newest conversation's model choice rather
      // than an older app-wide provider default.
      chatDefaultsRef.current = {
        ...chatDefaultsRef.current,
        provider: top.provider ?? activeP,
        model: top.model ?? (top.provider && top.provider !== activeP ? '' : activeM),
      }
      if (top.provider) setProviderState(top.provider)
      if (top.model !== undefined) setModel(top.model)
      if (top.temperature !== undefined) setTemperatureState(top.temperature)
      if (top.webSearch !== undefined) setWebSearchState(top.webSearch)
      if (top.tools !== undefined) setToolsEnabledState(top.tools)
      if (top.persona) setActiveTemplate(top.persona)

      // Warm up the top recent conversations in background idle time so switching is instant
      const idleFn = typeof requestIdleCallback === 'function' ? requestIdleCallback : (cb) => setTimeout(cb, 300)
      idleFn(() => {
        filtered.slice(1, 6).forEach(c => {
          if (c.id && !convCacheRef.current.has(c.id)) {
            getConversation(c.id).then(full => {
              if (full) {
                convCacheRef.current.set(c.id, {
                  ...full,
                  hydratedMessages: (full.messages || []).map(hydrate),
                })
              }
            }).catch(() => {})
          }
        })
      })
    }
  }, [activeProject, provider, model, temperature, webSearch, tools])

  // ─── Cross-device prefs sync (prefsSync.js) ───
  // pullPrefs() writes the account's prefs straight into this device's stores
  // and then fires this applier so the running UI follows (theme, toggles,
  // chat prefs, active project, provider) without a reload. Registered once;
  // the ref is refreshed every render so the listener can never act on a
  // stale conversation loader or stale setters.
  const applyPrefsRef = useRef(null)
  applyPrefsRef.current = (applied) => {
    if (!applied) return
    try {
      if (applied.theme) setTheme(applied.theme)
      if (applied.models?.active_provider) chatDefaultsRef.current.provider = applied.models.active_provider
      if (applied.activeProjectId !== undefined) {
        setActiveProjectState(applied.activeProjectId ?? null)
        loadConversations(applied.activeProjectId ?? null)
        refreshDocs()
      }
      const p = applied.prefs || {}
      // Raw state setters only: autoApply has already written the values to
      // Dexie, and the startup loader (getPrefs() below) mirrors rows into
      // state the same way — no echoing setPref writes, no conversation
      // rewrites, just show what the account sent.
      if (p.temperature !== undefined) chatDefaultsRef.current.temperature = p.temperature
      if (p.web_search !== undefined) chatDefaultsRef.current.webSearch = p.web_search
      if (p.tools_enabled !== undefined) chatDefaultsRef.current.tools = p.tools_enabled
      if (p.auto_route !== undefined) setAutoRouteState(p.auto_route)
      if (p.fallback !== undefined) setFallbackState(p.fallback)
      if (p.persona) chatDefaultsRef.current.persona = p.persona
      const prefKeys = Object.keys(p)
      if (applied.features || prefKeys.length) {
        setPrefsState(prev => {
          const next = { ...prev, ...p }
          if (applied.features) next.features = { ...(prev.features || {}), ...applied.features }
          if (prefKeys.some(k => k.endsWith('_override'))) {
            setLocaleOverrides(overridesFromPrefs(next))
            applyDocumentLocale()
          }
          return next
        })
      }
    } catch { /* a pref that cannot apply live must never break the chat */ }
  }
  useEffect(
    () => registerPrefsApplier((applied) => applyPrefsRef.current?.(applied)),
    []
  )

  // Set when sign-in was started FROM the paywall, so the user lands back on it
  // instead of on the chat screen wondering whether the purchase happened.
  const resumeUpgradeRef = useRef(false)

  const handleAuth = (userData) => {
    setUser(userData)
    try {
      if (userData) localStorage.setItem('yogatik_user', JSON.stringify(userData))
      else localStorage.removeItem('yogatik_user')
    } catch {}
    loadConversations()
    if (resumeUpgradeRef.current) {
      resumeUpgradeRef.current = false
      setShowUpgrade(true)
    }
    // Sign-in is what starts the trial and fetches the licence. The ID token is
    // handed to main here and held only in memory — it is short-lived, and
    // persisting it would be storing a credential for no benefit.
    refreshEntitlement({ idToken: userData?.idToken || null, uid: userData?.uid || userData?.id || null })
      .then(setEnt).catch(() => {})
  }

  // One subscription so every surface (header chip, workspace dock, system
  // prompt) reads the same state. Without it the dock could show unlocked while
  // the prompt still told the model everything was locked.
  useEffect(() => onEntitlementChange(setEnt), [])

  // The terminal's live dot. Subscribing here — not inside the drawer — is what
  // makes an agent command visible while the drawer is CLOSED, which was the
  // whole complaint: terminal_run ran for minutes with nothing on screen.
  useEffect(() => {
    if (!isDesktop()) return undefined
    let alive = true
    const id = conv?.clientId || conv?.id || null
    const tick = () => {
      if (!alive) return
      const busy = terminalStore.agentIsBusy(String(id ?? ''))
      // setState with the same boolean is a no-op in React, so this is cheap
      // even though the store notifies on every chunk.
      setAgentTerminalBusy(busy)
    }
    // Start the IPC stream here, not in the drawer's hook: a command that runs
    // while the drawer is CLOSED is precisely the case this indicator is for.
    startTerminalStream()
    tick()
    const off = terminalStore.subscribe(tick)
    return () => { alive = false; off() }
  }, [conv?.clientId, conv?.id])

  // Re-check on focus: the purchase completes in ANOTHER window or tab, and
  // coming back to a still-locked app after paying is the worst moment in the
  // funnel. Both surfaces — checkout opens a browser window from the desktop
  // app and a second tab from the website, so neither can see its own result.
  //
  // It also runs once whenever `user` changes, which is what catches a returning
  // visitor: Firebase restores the session asynchronously, so the mount-time
  // read reports "free" for a signed-in Pro customer and nothing else would
  // ever correct it — they would sit there looking at ads they had paid to
  // remove.
  useEffect(() => {
    if (!user) return undefined
    const recheck = () => {
      // No explicit idToken here on purpose: `user.idToken` is a snapshot from
      // the moment of sign-in and Firebase ID tokens expire in ~1 hour, so any
      // focus event after that sent an already-expired token and the licence
      // server 401'd it every time — refreshEntitlement's own fallback
      // (getIdToken()) fetches a CURRENT token from the live Firebase session
      // instead. uid is still worth passing: it costs nothing and lets main
      // notice an account switch even if the token fetch itself fails.
      refreshEntitlement({ uid: user?.uid || user?.id || null })
        .then(setEnt).catch(() => {})
    }
    recheck()
    window.addEventListener('focus', recheck)
    return () => window.removeEventListener('focus', recheck)
  }, [user])

  /**
   * Sign-in is gated on accepting the current terms. Acceptance is recorded
   * per version, so a material update asks again.
   */
  const requestSignIn = async () => {
    if (window.innerWidth <= 768) setSidebarOpen(false)
    if (await hasAcceptedTerms(TERMS_VERSION)) setShowAuthModal(true)
    else setShowTerms(true)
  }

  const handleAcceptTerms = async (version) => {
    if (window.innerWidth <= 768) setSidebarOpen(false)
    await acceptTerms(version)
    setShowTerms(false)
    setShowAuthModal(true)
  }

  const resizeRafRef = useRef(0)
  const autoResize = useCallback(() => {
    if (resizeRafRef.current) cancelAnimationFrame(resizeRafRef.current)
    resizeRafRef.current = requestAnimationFrame(() => {
      resizeRafRef.current = 0
      const ta = textareaRef.current
      if (ta) {
        // Let CSS control the compact empty state. Keeping an inline height
        // after a draft was cleared otherwise leaves a tall blank composer.
        if (!ta.value) {
          ta.style.height = ''
        } else {
          ta.style.height = 'auto'
          ta.style.height = Math.min(ta.scrollHeight, 200) + 'px'
        }
      }
    })
  }, [])

  // Global Ctrl+Alt+C copies whatever is selected in ANY application and relays
  // it here. main.cjs has always sent this event; nothing in the renderer
  // listened, so the hotkey fired into the void and the feature did not exist.
  //
  // It lands in the composer rather than sending: capture must be reversible,
  // and the user usually wants to add an instruction ("summarise this") before
  // it goes anywhere.
  useEffect(() => {
    const bridge = typeof window !== 'undefined' && window.__YOGATIK_CLIPBOARD__
    if (!bridge || typeof bridge.onSelectionHotkey !== 'function') return
    return bridge.onSelectionHotkey((payload) => {
      const captured = String(payload?.text || '').trim()
      if (!captured) return
      setInput((prev) => {
        const base = prev.replace(/\s+$/, '')
        return base ? base + '\n\n' + captured : captured
      })
      // After the value lands, put the caret at the end so typing continues
      // naturally, and grow the box to fit what was just pasted in.
      setTimeout(() => {
        const ta = textareaRef.current
        if (!ta) return
        ta.focus()
        ta.selectionStart = ta.selectionEnd = ta.value.length
        autoResize()
      }, 0)
      try { announce('Captured selection') } catch { /* announcer optional */ }
    })
  }, [autoResize])

  // Live File Watcher: Show transient notifications when files are modified in granted directories
  useEffect(() => {
    const watcherBridge = typeof window !== 'undefined' && window.__YOGATIK_WATCHER__
    if (!watcherBridge || typeof watcherBridge.onChange !== 'function') return
    return watcherBridge.onChange((payload) => {
      if (!payload?.path) return
      try {
        announce(`File modified: ${payload.path}`)
      } catch {}
    })
  }, [])

  // Mobile sidebar: prevent body scroll when open
  useEffect(() => {
    if (window.innerWidth <= 768) {
      document.body.classList.toggle('sidebar-open', sidebarOpen)
    }
    return () => document.body.classList.remove('sidebar-open')
  }, [sidebarOpen])

  // Per-conversation composer drafts & enhancement toasts
  const chatDraftsRef = useRef(() => {
    try {
      const raw = sessionStorage.getItem('yogatik_chat_drafts')
      return raw ? JSON.parse(raw) : {}
    } catch {
      return {}
    }
  })
  if (typeof chatDraftsRef.current === 'function') {
    chatDraftsRef.current = chatDraftsRef.current()
  }
  const enhanceToastIdRef = useRef(null)
  const inputRef = useRef(input)
  inputRef.current = input
  const attachedFileRef = useRef(attachedFile)
  attachedFileRef.current = attachedFile
  const attachedFilePathRef = useRef(attachedFilePath)
  attachedFilePathRef.current = attachedFilePath
  const attachedImageRef = useRef(attachedImage)
  attachedImageRef.current = attachedImage

  const saveComposerDraft = useCallback((explicitConv = null) => {
    const targetConv = explicitConv || conversationsRef.current[activeIdxRef.current]
    const key = targetConv?.clientId || targetConv?.id
    if (!key) return
    const curInput = inputRef.current || ''
    const curFile = attachedFileRef.current || null
    const curPath = attachedFilePathRef.current || null
    const curImg = attachedImageRef.current || null
    const curChips = contextChipsRef.current || []

    if (curInput.trim() || curFile || curPath || curImg || curChips.length) {
      chatDraftsRef.current[key] = {
        input: curInput,
        attachedFile: curFile,
        attachedFilePath: curPath,
        attachedImage: curImg,
        contextChips: curChips,
      }
    } else {
      delete chatDraftsRef.current[key]
    }

    try {
      const serializable = {}
      for (const [k, v] of Object.entries(chatDraftsRef.current)) {
        if (v && v.input) serializable[k] = { input: v.input }
      }
      if (typeof queueMicrotask === 'function') {
        queueMicrotask(() => {
          try { sessionStorage.setItem('yogatik_chat_drafts', JSON.stringify(serializable)) } catch {}
        })
      } else {
        setTimeout(() => {
          try { sessionStorage.setItem('yogatik_chat_drafts', JSON.stringify(serializable)) } catch {}
        }, 0)
      }
    } catch {}
  }, [])

  const restoreComposerDraft = useCallback((targetConv) => {
    const key = targetConv?.clientId || targetConv?.id
    const draft = key ? chatDraftsRef.current[key] : null
    const restoredText = draft?.input || ''
    setInput(restoredText)
    inputRef.current = restoredText
    setAttachedFile(draft?.attachedFile || null)
    attachedFileRef.current = draft?.attachedFile || null
    setAttachedFilePath(draft?.attachedFilePath || null)
    attachedFilePathRef.current = draft?.attachedFilePath || null
    setAttachedImage(draft?.attachedImage || null)
    attachedImageRef.current = draft?.attachedImage || null
    setContextChips(draft?.contextChips || [])
    contextChipsRef.current = draft?.contextChips || []
    setTimeout(() => {
      autoResize()
    }, 40)
  }, [autoResize])

  // Keep active chat's unsubmitted draft synchronized in memory
  useEffect(() => {
    const curConv = conversationsRef.current[activeIdxRef.current]
    const key = curConv?.clientId || curConv?.id
    if (!key) return
    if (input.trim() || attachedFile || attachedFilePath || attachedImage || contextChips.length) {
      chatDraftsRef.current[key] = {
        input,
        attachedFile,
        attachedFilePath,
        attachedImage,
        contextChips,
      }
    } else {
      delete chatDraftsRef.current[key]
    }
  }, [input, attachedFile, attachedFilePath, attachedImage, contextChips])

  const newChat = useCallback((placementInput = {}) => {
    const placement = typeof placementInput === 'string' ? { folder: placementInput } : (placementInput || {})
    const targetProjectId = Object.prototype.hasOwnProperty.call(placement, 'projectId')
      ? placement.projectId
      : (activeProject ?? null)
    chatSwitchRequestRef.current++
    try { trackConversation() } catch {}

    // Save draft for outgoing chat before resetting
    saveComposerDraft()
    setContextChips([])
    contextChipsRef.current = []

    // Dismiss any prompt enhancement toast from previous chat so it does not linger
    if (enhanceToastIdRef.current) {
      dismissToast(enhanceToastIdRef.current)
      enhanceToastIdRef.current = null
    }

    // Don't stop other chats — let them keep streaming in background
    setConvQuery('')
    setInput('')
    inputRef.current = ''
    setActiveArtifact(null)
    setAttachedFile(null)
    attachedFileRef.current = null
    setAttachedFilePath(null)
    attachedFilePathRef.current = null
    setAttachedImage(null)
    attachedImageRef.current = null
    if (textareaRef.current) textareaRef.current.style.height = 'auto'
    setVisibleCount(WINDOW_STEP)
    setShowSkills(false)
    setShowPersonalise(false)
    setShowToolPicker(false)
    setShowPalette(false)
    setShowProviderModal(false)
    setShowPersonaModal(false)
    setShowDemoModal(false)
    setShowDiagnosticsModal(false)

    // chatDefaultsRef tracks the current conversation's selection, so a new
    // chat keeps the last provider/model until the user changes it.
    const newConv = {
      ...chatDefaultsRef.current,
      clientId: "c_new_" + crypto.randomUUID(),
      id: null,
      projectId: targetProjectId,
      folder: placement.folder || null,
      title: 'New Chat',
      messages: [],
      systemPrompt: '',
      selectedLlms: [],
      orchestrationMode: DEFAULT_ORCHESTRATION_MODE,
      maxCandidates: DEFAULT_MAX_CANDIDATE_MODELS,
      adaptiveSimplePrompts: false,
      maxParallelModels: DEFAULT_MAX_PARALLEL_MODELS,
    }

    setConversations(prev => {
      const next = [newConv, ...prev]
      conversationsRef.current = next
      return next
    })

    setActiveIdx(0)
    activeIdxRef.current = 0
    historyIndexRef.current = -1
    draftInputRef.current = ''
    setProviderState(newConv.provider)
    setModel(newConv.model)
    setTemperatureState(newConv.temperature)
    setWebSearchState(newConv.webSearch)
    setToolsEnabledState(newConv.tools)
    setActiveTemplate(newConv.persona)

    if (window.innerWidth <= 768) setSidebarOpen(false)
    setTimeout(() => textareaRef.current?.focus(), 50)
  }, [provider, model, temperature, webSearch, tools, activeTemplate, activeProject, saveComposerDraft, dismissToast])

  const newChatInGroup = useCallback((group) => {
    newChat(conversationPlacementForGroup(group))
  }, [newChat])

  const newChatRef = useRef(newChat)
  newChatRef.current = newChat  // always current — no useEffect lag

  // Desktop native menu listener (New Chat, Settings, Palette, Arena, Live, Diagnostics, Grant Folder)
  useEffect(() => {
    if (typeof window === 'undefined' || !window.__YOGATIK_MENU__?.on) return
    const unlisten = window.__YOGATIK_MENU__.on((action) => {
      if (typeof action === 'string') {
        if (action === 'new-chat') newChatRef.current?.()
        else if (action === 'open-settings') { setSidebarOpen(true); navigateDashboard('providers') }
        else if (action === 'open-palette') setShowPalette(true)
        else if (action === 'open-arena') setCompareMode(true)
        else if (action === 'open-live') startLive()
        else if (action === 'open-diagnostics') navigateDashboard('diagnostics')
        else if (action === 'grant-folder') handleAddFolder()
        else if (action === 'update-ready') setShowDesktopUpdateModal(true)
      }
    })
    return () => { if (typeof unlisten === 'function') unlisten() }
  }, [handleAddFolder])

  /** Jump to a conversation by its stored id — the palette searches messages,
   *  which know their conversation but not its position in the sidebar. */
  const openChatById = useCallback(async (convId) => {
    setShowPalette(false)
    setShowSkills(false)
    setShowPersonalise(false)
    setShowToolPicker(false)
    setShowProviderModal(false)
    setShowPersonaModal(false)
    setShowDemoModal(false)
    const idx = conversationsRef.current.findIndex(c => c.id === convId)
    if (idx >= 0) { switchChat(idx); return }

    saveComposerDraft()
    if (enhanceToastIdRef.current) {
      dismissToast(enhanceToastIdRef.current)
      enhanceToastIdRef.current = null
    }

    const request = ++chatSwitchRequestRef.current
    const full = await getConversation(convId)
    if (!full || request !== chatSwitchRequestRef.current) return
    const formatted = {
      ...full,
      clientId: `c_${full.id}`,
      provider: full.provider || provider || 'local',
      model: full.model !== undefined ? full.model : (model || ''),
      systemPrompt: full.settings?.systemPrompt ?? full.systemPrompt ?? '',
      persona: full.settings?.persona ?? full.persona ?? 'default',
      temperature: full.settings?.temperature ?? full.temperature ?? (temperature ?? 1.0),
      webSearch: full.settings?.webSearch ?? full.webSearch ?? (webSearch ?? true),
      tools: full.settings?.tools ?? full.tools ?? chatDefaultsRef.current.tools,
      lockModel: Boolean(full.settings?.lockModel),
      selectedLlms: Array.isArray(full.settings?.selectedLlms) ? full.settings.selectedLlms : [],
      orchestrationMode: full.settings?.orchestrationMode || DEFAULT_ORCHESTRATION_MODE,
      maxCandidates: full.settings?.maxCandidates ?? full.maxCandidates ?? DEFAULT_MAX_CANDIDATE_MODELS,
      adaptiveSimplePrompts: Boolean(full.settings?.adaptiveSimplePrompts ?? full.adaptiveSimplePrompts),
      maxParallelModels: full.settings?.maxParallelModels ?? full.maxParallelModels ?? DEFAULT_MAX_PARALLEL_MODELS,
      messages: (full.messages || []).map(hydrate),
    }
    setConversations(prev => {
      const next = [formatted, ...prev]
      conversationsRef.current = next
      return next
    })
    setActiveIdx(0)
    activeIdxRef.current = 0
    setVisibleCount(WINDOW_STEP)
    if (window.innerWidth <= 768) setSidebarOpen(false)
    restoreComposerDraft(formatted)
    setProviderState(formatted.provider)
    setModel(formatted.model)
    chatDefaultsRef.current = {
      ...chatDefaultsRef.current,
      provider: formatted.provider,
      model: formatted.model,
    }
    setActiveTemplate(formatted.persona)
    setTemperatureState(formatted.temperature)
    setWebSearchState(formatted.webSearch)
    setToolsEnabledState(formatted.tools)
  }, [provider, model, temperature, webSearch, tools, saveComposerDraft, restoreComposerDraft, dismissToast])

  /**
   * yogatik:// deep links.
   *
   * `ready()` is what makes a COLD start work: on Windows and Linux the URL is
   * in the process argv long before React mounts, so main parks it and hands it
   * over the moment the renderer says it can listen. Without that handshake the
   * very first link a user ever follows is silently dropped — the app just
   * opens on the default chat and nothing reports why.
   */
  useEffect(() => {
    const links = typeof window !== 'undefined' ? window.__YOGATIK_LINKS__ : null
    if (!links?.on) return

    const handle = (link) => {
      if (!link?.action) return
      const p = link.params || {}
      if (link.action === 'open' && p.chat) {
        openChatById(p.chat)
      } else if (link.action === 'new') {
        newChatRef.current?.()
        if (p.text) setInput(String(p.text))
      } else if (link.action === 'settings') {
        setSidebarOpen(true); navigateDashboard('providers')
      } else if (link.action === 'live') {
        startLive()
      } else if (link.action === 'hireco') {
        newChatRef.current?.()
        const jobId = String(p.jobId || p.job_id || p.id || '').trim()
        const intent = String(p.intent || p.mode || 'tailor').trim().toLowerCase()
        const query = String(p.query || p.q || '').trim()
        const prompt = jobId
          ? `Use hireco_jobs (action: "get", job_id: "${jobId}") to inspect this Hireco role and help me ${intent === 'apply' ? 'prepare and submit the application (and update my tracker)' : 'evaluate my fit, tailor my resume, and draft a cover letter'}.`
          : `Use hireco_jobs to search Hireco for matching roles${query ? ` for "${query}"` : ''}.`
        setInput(prompt)
      } else {
        // Naming the action beats doing nothing: a mistyped link should say so.
        showToast(`Unknown link action: ${link.action}`)
      }
    }

    const unlisten = links.on(handle)
    links.ready?.().then(pendingLink => { if (pendingLink) handle(pendingLink) }).catch(() => {})
    return () => { if (typeof unlisten === 'function') unlisten() }
  }, [showToast, openChatById, startLive])

  const switchChat = useCallback(async (idx) => {
    const request = ++chatSwitchRequestRef.current
    if (idx === activeIdxRef.current) return

    // 1. Save outgoing conversation's composer draft
    saveComposerDraft()

    // 2. Dismiss prompt enhancement toast from previous chat so it does not linger
    if (enhanceToastIdRef.current) {
      dismissToast(enhanceToastIdRef.current)
      enhanceToastIdRef.current = null
    }

    const c = conversationsRef.current[idx] || conversations[idx]
    if (!c) return

    if (c.id && !c.messages?.length) {
      try {
        const full = await getConversation(c.id)
        if (request !== chatSwitchRequestRef.current) return
        const messages = (full?.messages || []).map(hydrate)
        const hydrateChat = chat => chat.clientId === c.clientId && !chat.messages?.length ? { ...chat, messages } : chat
        conversationsRef.current = conversationsRef.current.map(hydrateChat)
        setConversations(previous => previous.map(hydrateChat))
      } catch {}
    }

    const resolvedIdx = conversationsRef.current.findIndex(chat => chat.clientId === c.clientId)
    if (request !== chatSwitchRequestRef.current || resolvedIdx < 0) return
    const incoming = conversationsRef.current[resolvedIdx]
    chatDefaultsRef.current = {
      ...chatDefaultsRef.current,
      provider: incoming.provider ?? chatDefaultsRef.current.provider,
      model: incoming.model ?? chatDefaultsRef.current.model,
    }
    startTransition(() => {
      setActiveIdx(resolvedIdx)
      activeIdxRef.current = resolvedIdx
      historyIndexRef.current = -1
      draftInputRef.current = ''
      setVisibleCount(WINDOW_STEP)
      if (window.innerWidth <= 768) setSidebarOpen(false)

      // Restore draft for incoming chat
      restoreComposerDraft(incoming)
      setProviderState(incoming.provider ?? chatDefaultsRef.current.provider)
      setModel(incoming.model ?? chatDefaultsRef.current.model)
      setTemperatureState(incoming.temperature ?? chatDefaultsRef.current.temperature)
      setWebSearchState(incoming.webSearch ?? chatDefaultsRef.current.webSearch)
      setToolsEnabledState(incoming.tools ?? chatDefaultsRef.current.tools)
      setActiveTemplate(incoming.persona ?? chatDefaultsRef.current.persona)
    })
  }, [provider, model, temperature, webSearch, tools, activeTemplate, saveComposerDraft, restoreComposerDraft, dismissToast])

  const deleteChat = async (idx) => {
    const c = conversationsRef.current[idx] || conversations[idx]
    const cClientId = c?.clientId
    const cId = c?.id
    if (cId) convCacheRef.current.delete(cId)
    if (cClientId) delete chatDraftsRef.current[cClientId]
    if (cId) delete chatDraftsRef.current[cId]
    if (enhanceToastIdRef.current) {
      dismissToast(enhanceToastIdRef.current)
      enhanceToastIdRef.current = null
    }
    const doDelete = async () => {
      if (cId) { try { await deleteConversation(cId) } catch {} }
      if (isDesktop()) {
        if (cClientId) unbindChatRoots(cClientId).catch(() => {})
        if (cId) unbindChatRoots(cId).catch(() => {})
      }
      setVisibleCount(WINDOW_STEP)
      let fallbackList = []
      setConversations(prev => {
        const next = prev.filter((item, i) => (cClientId ? item.clientId !== cClientId : i !== idx))
        fallbackList = next.length ? next : [{
          clientId: `c_def_${Date.now()}`,
          id: null,
          title: 'New Chat',
          messages: [],
          ...chatDefaultsRef.current,
        }]
        conversationsRef.current = fallbackList
        return fallbackList
      })
      setActiveIdx(prev => {
        const nextIdx = Math.max(0, prev >= idx ? prev - 1 : prev)
        activeIdxRef.current = nextIdx
        const nextTargetConv = fallbackList[nextIdx]
        restoreComposerDraft(nextTargetConv)
        return nextIdx
      })
    }
    if (cClientId && loadingMap[cClientId]) {
      showConfirm(
        'This chat is currently generating a response. Stop generation and delete?',
        async () => {
          await stopGeneration(cClientId).catch(() => {})
          stopMultiLlm(cClientId)
          stopGenerationMatching(`orchestrate:${cClientId}:`)
          forceSettleAll('Stopped by user.')
          endActivityTurn(cClientId)
          setLoadingMap(prev => { const n = { ...prev }; delete n[cClientId]; return n })
          setStreamText(cClientId, '')
          setStatusMap(prev => ({ ...prev, [cClientId]: '' }))
          doDelete()
        },
        { okLabel: 'Stop & Delete' }
      )
      return
    }
    showConfirm(
      `Delete “${c?.title || 'New Chat'}”? This conversation can’t be recovered.`,
      doDelete,
      { okLabel: 'Delete Chat' }
    )
  }

  /**
   * Export the open chat as md | html | pdf.
   *
   * This used to hand-roll markdown in two places and then set
   * `a.download = data.filename` — a field api.exportConversation has never
   * returned (it returns { content, format }), so every saved chat with an id
   * came down as an extension-less file called "download". chatExport.js has
   * done this properly since v3.8 (real block markdown, self-contained HTML,
   * PDF via html2pdf, safe filenames) and nothing in the app imported it.
   *
   * conv already carries .messages in memory, which is the shape
   * conversationToMarkdown/Html want, so there is no reason to round-trip
   * through the database for the saved case either.
   */
  const handleExport = async (format = 'md') => {
    try {
      await downloadChat(conv, format)
      showToast(`Chat exported as ${format.toUpperCase()}`)
    } catch { showToast('Export failed') }
  }

  const handleStop = async () => {
    const activeClientId = conv?.clientId
    if (activeClientId) {
      await stopGeneration(activeClientId).catch(() => {})
      stopMultiLlm(activeClientId)
      stopGenerationMatching(`orchestrate:${activeClientId}:`)
      forceSettleAll('Stopped by user.')
      endActivityTurn(activeClientId)
      setLoadingMap(prev => { const n = { ...prev }; delete n[activeClientId]; return n })
      setStreamText(activeClientId, '')
      setStatusMap(prev => ({ ...prev, [activeClientId]: '' }))
    }
  }

  const setConvFolder = useCallback(async (idx, newFolder) => {
    const c = conversationsRef.current[idx] || conversations[idx]
    if (!c) return
    const folderVal = (newFolder || '').trim() || null
    setConversations(prev => {
      const copy = [...prev]
      if (copy[idx]) copy[idx] = { ...copy[idx], folder: folderVal }
      conversationsRef.current = copy
      return copy
    })
    if (c.id) {
      await updateConversationFolder(c.id, folderVal).catch(() => {})
    }
  }, [conversations])

  const setConvTags = useCallback(async (idx, newTags) => {
    const c = conversationsRef.current[idx] || conversations[idx]
    if (!c) return
    const tagsArr = Array.isArray(newTags) ? newTags : (newTags || '').split(',').map(t => t.trim()).filter(Boolean)
    setConversations(prev => {
      const copy = [...prev]
      if (copy[idx]) copy[idx] = { ...copy[idx], tags: tagsArr }
      conversationsRef.current = copy
      return copy
    })
    if (c.id) {
      await updateConversationTags(c.id, tagsArr).catch(() => {})
    }
  }, [conversations])

  const handleStopRef = useRef(handleStop)
  handleStopRef.current = handleStop

  const handleAddApiKey = async (pid) => {
    const keyToSave = apiKeyInput[pid]
    if (!keyToSave || !keyToSave.trim()) {
      setErrorModalMsg(`Please enter a valid API Key for ${models[pid]?.name || pid}.`)
      return
    }
    setSavingApiKey(pid)
    try {
      await saveProviderApiKey(pid, keyToSave.trim())
      const testRes = await testProvider(pid)
      setSavingApiKey(null)
      setProviderStatus(await getAllProviderStatus())
      refreshKeys()
      if (testRes.success) {
        await refreshModels()
        setApiKeyInput(prev => ({ ...prev, [pid]: '' }))
        // If no model is selected, auto pick or select first model
        if (!(await getActiveModel(pid))) await handleAutoPick(pid)
      } else {
        // The key itself may be perfectly valid — testProvider only pinged ONE
        // model, and a provider with a large/messy catalog (NVIDIA's 80+) can
        // hand a fresh key a retired or otherwise dead model as its first
        // guess. Before concluding the KEY doesn't work, give autoPickModel a
        // real chance: it probes several known-good candidates in parallel
        // and only fails if none of them answer either. Call the api.js
        // function directly (not handleAutoPick) — that one swallows its own
        // errors into a toast/modal and never reports success back to a
        // caller, which would make this recovery attempt look like it always
        // failed even when it picked a working model.
        let recovered = null
        try { recovered = await autoPickModel(pid, { onProgress: setAutoPickMsg }) } catch { /* handled below */ }
        setAutoPickMsg('')
        if (recovered?.model) {
          setModel(recovered.model)
          setProviderStatus(await getAllProviderStatus())
          setMeasuredModels(await getMeasuredModels(pid))
          await refreshModels()
          setApiKeyInput(prev => ({ ...prev, [pid]: '' }))
          showToast(`Selected ${recovered.model} (${formatLatency(recovered.latencyMs)})`)
        } else {
          // Wiping the key here would mean a single bad model pick costs the
          // user their key and forces re-pasting it. Leave it saved — the
          // Remove button is right there if it truly is invalid — and let
          // them see the real error and try Test again or pick a model.
          refreshKeys()
          setErrorModalMsg(`Could not connect to ${models[pid]?.name || pid}:\n\n${testRes.error || 'Connection failed'}\n\nThe key was kept — check it, or pick a different model and try Test again.`)
        }
      }
    } catch (err) {
      setSavingApiKey(null)
      setErrorModalMsg(`Failed to save API Key for ${models[pid]?.name || pid}:\n${err.message}`)
    }
  }

  const handleAutoPick = useCallback(async (pid = provider) => {
    setAutoPicking(true)
    try {
      const res = await autoPickModel(pid, { onProgress: setAutoPickMsg })
      chooseModel(res.model, pid)
      setProviderStatus(await getAllProviderStatus())
      setMeasuredModels(await getMeasuredModels(pid))
      showToast(`Selected ${res.model} (${formatLatency(res.latencyMs)})`)
    } catch (e) {
      setErrorModalMsg(e.message)
    } finally {
      setAutoPicking(false)
      setAutoPickMsg('')
    }
  }, [provider, showToast, chooseModel])

  const handleOpenArtifact = useCallback((art) => setActiveArtifact(art), [])
  const handleOpenSettings = useCallback(() => { setSidebarOpen(true); navigateDashboard('providers') }, [navigateDashboard])

  const retestProvider = async (pid) => {
    setSavingApiKey(pid)
    // The Test button now lives on every provider row, not just the one the
    // user is actively editing — so it must test THAT provider's own
    // selected model, never the globally active `model` state. Passing the
    // active model through for a row that isn't the active provider used to
    // silently test, e.g., an NVIDIA model id against DeepSeek's endpoint.
    const modelForTest = pid === (conv?.provider || provider) ? (model || undefined) : undefined
    await testProvider(pid, modelForTest).catch(() => {})
    setProviderStatus(await getAllProviderStatus())
    setSavingApiKey(null)
    refreshModels()
  }

  const handlePickProviderModel = async (pid, val) => {
    await setActiveModel(pid, val)
    if (pid === chatDefaultsRef.current.provider) chatDefaultsRef.current = { ...chatDefaultsRef.current, model: val }
    setProviderStatus(await getAllProviderStatus())
  }

  const handleRemoveProvider = async (pid) => {
    showConfirm(`Remove "${pid}"?`, async () => {
      try {
        await removeProvider(pid)
        refreshModels()
        if (provider === pid) {
          const fallback = models.groq?.available ? 'groq'
            : models.openrouter?.available ? 'openrouter'
            : models.openai?.available ? 'openai'
            : models.gemini?.available ? 'gemini'
            : 'local'
          setProvider(fallback)
        }
      } catch (e) {
        setErrorModalMsg(e.message)
      }
    }, { okLabel: 'Remove' })
  }

  const handleTTS = useCallback(async (text) => {
    // Web Speech API speaks directly — there is no audio file to fetch.
    if (ttsPlaying) { stopTTS(); setTtsPlaying(false); return }
    try {
      setTtsPlaying(true)
      const result = await requestTTS(text.slice(0, 5000), { onEnd: () => setTtsPlaying(false) })
      if (!result?.success) setTtsPlaying(false)
    } catch { setTtsPlaying(false); console.error('TTS failed') }
  }, [ttsPlaying, stopTTS, requestTTS])



  const loadingRef = useRef(null)
  useEffect(() => { loadingRef.current = !!(conv?.clientId && loadingMap[conv.clientId]) }, [loadingMap, conv?.clientId])

  // ── [proactive-scheduler] ── Run a workflow: send each (variable-filled) step
  // in order, waiting for the previous turn to finish. Steps chain through the
  // conversation history. The step plumbing (send + settle probe) now lives in
  // runWorkflowCore.js so the SCHEDULED run path (effect near sendRef below)
  // fires through exactly the same machinery instead of a second copy of it.
  const runWorkflowNow = async (wf, values) => {
    await executeWorkflowAgainstAgent(wf, values, createAgentPromptRunner({
      send: (p) => sendRef.current?.(p),
      isBusy: () => loadingRef.current,
    }))
  }

  const triggerNextQueued = useCallback((clientId) => {
    if (!clientId) return
    const queue = queuedMessagesRef.current[clientId] || []
    if (!queue.length) return
    const [nextItem, ...remaining] = queue
    const updatedMap = {
      ...queuedMessagesRef.current,
      [clientId]: remaining,
    }
    queuedMessagesRef.current = updatedMap
    setQueuedMessagesMap(updatedMap)

    setTimeout(() => {
      const idx = conversationsRef.current.findIndex(c => c.clientId === clientId)
      if (idx >= 0) {
        sendRef.current?.(nextItem.text, null, null, {
          targetClientId: clientId, composer: nextItem, onStreamStart: nextItem.onStreamStart,
        })
      }
    }, 150)
  }, [])

  const handleRemoveQueued = useCallback((idx = 0) => {
    const targetClientId = conv?.clientId
    if (!targetClientId) return
    setQueuedMessagesMap(prev => {
      const q = [...(prev[targetClientId] || [])]
      q.splice(idx, 1)
      const next = { ...prev, [targetClientId]: q }
      queuedMessagesRef.current = next
      return next
    })
  }, [conv?.clientId])

  const handleRestoreQueued = useCallback((idx = 0) => {
    const targetClientId = conv?.clientId
    if (!targetClientId) return
    const q = [...(queuedMessagesRef.current[targetClientId] || [])]
    const item = q[idx]
    if (!item) return
    q.splice(idx, 1)
    setQueuedMessagesMap(prev => {
      const next = { ...prev, [targetClientId]: q }
      queuedMessagesRef.current = next
      return next
    })
    setInput(item.text || '')
    if (item.attachedFile) setAttachedFile(item.attachedFile)
    if (item.attachedFilePath) setAttachedFilePath(item.attachedFilePath)
    if (item.attachedImage) setAttachedImage(item.attachedImage)
    setTimeout(() => {
      textareaRef.current?.focus()
      autoResize()
    }, 0)
  }, [conv?.clientId, autoResize])

  const smartRouteSuggestion = useMemo(() => {
    if (!isEnabled(features, 'smartRouter') || isStreamingHere || !input.trim() || input.trim().length < 12) {
      return null
    }
    const intent = classifyQueryIntent(input, attachedImage ? [attachedImage] : [])
    if (intent === 'general') return null

    const readyMap = {}
    if (models) {
      for (const [k, v] of Object.entries(models)) {
        if (v?.available || v?.isLocal || v?.is_local || v?.is_ollama) readyMap[k] = true
      }
    }
    const route = getSuggestedRoute(intent, readyMap, provider, model)
    if (route && route.shouldSwitch && route.recommended) {
      return route
    }
    return null
  }, [features, isStreamingHere, input, attachedImage, models, provider, model])

  const applySmartRoute = useCallback((route) => {
    if (!route?.recommended) return
    const { provider: newProv, model: newMod } = route.recommended
    setProvider(newProv)
    setModel(newMod)
    chooseModel(newMod, newProv)
    showToast(`⚡ Switched to ${route.recommended.label}`)
  }, [chooseModel, showToast])

  const send = async (text = input, overrideImage = null, explicitIdx = null, turnOptions = {}) => {
    const { resumeCheckpoint = null, onStreamStart = null, followUpMode: modeOverride = null, targetClientId: requestedChat, composer } = turnOptions || {}
    if (compareMode && !requestedChat && explicitIdx == null) {
      runCompare(text)
      return
    }
    // Always read from refs so we get the freshest state, even if this closure
    // was captured before a newChat() state update was committed.
    const targetIdx = requestedChat
      ? conversationsRef.current.findIndex(chat => chat.clientId === requestedChat)
      : explicitIdx ?? activeIdxRef.current
    const targetConv = conversationsRef.current[targetIdx]
    if (!targetConv) return
    const targetClientId = targetConv.clientId
    const turnLlms = Array.isArray(targetConv.selectedLlms) ? targetConv.selectedLlms : []
    const turnOrchestrationMode = targetConv.orchestrationMode || DEFAULT_ORCHESTRATION_MODE
    if (resumeCheckpoint) {
      checkpointMapRef.current[targetClientId] = resumeCheckpoint
    }

    const isForeground = () => conversationsRef.current[activeIdxRef.current]?.clientId === targetClientId
    const focusedComposer = !composer && isForeground()
    const attachedFile = focusedComposer ? attachedFileRef.current : composer?.attachedFile
    const attachedFilePath = focusedComposer ? attachedFilePathRef.current : composer?.attachedFilePath
    const attachedImage = focusedComposer ? attachedImageRef.current : composer?.attachedImage
    const activeChips = (focusedComposer ? contextChipsRef.current : composer?.contextChips) || []
    if (!text.trim() && !attachedFile && !attachedImage && !overrideImage && !activeChips.length) return

    // If this conversation is currently generating, either Steer (interrupt & immediately apply) or Queue
    if (loadingMapRef.current[targetClientId]) {
      const effectiveFollowUp = modeOverride || followUpMode
      if (effectiveFollowUp === 'steer' && focusedComposer) {
        await handleStopRef.current?.()
        setTimeout(() => {
          sendRef.current?.(text, overrideImage, null, {
            ...turnOptions, targetClientId, followUpMode: 'queue',
            composer: { attachedFile, attachedFilePath, attachedImage, contextChips: activeChips },
          })
        }, 60)
        showToast('⚡ Steering current thread immediately…')
        return
      }
      const queueItem = {
        text: text.trim(),
        attachedFile,
        attachedFilePath,
        attachedImage: overrideImage || attachedImage,
        contextChips: activeChips,
        timestamp: Date.now(),
        onStreamStart, // Pass callback through queue
      }
      setQueuedMessagesMap(prev => {
        const next = {
          ...prev,
          [targetClientId]: [...(prev[targetClientId] || []), queueItem],
        }
        queuedMessagesRef.current = next
        return next
      })
      if (text.trim()) {
        const history = promptHistoryRef.current[targetClientId] || []
        promptHistoryRef.current[targetClientId] = [...history.filter(p => p !== text.trim()), text.trim()]
      }
      historyIndexRef.current = -1
      draftInputRef.current = ''
      if (focusedComposer && isForeground()) {
        delete chatDraftsRef.current[targetClientId]
        if (targetConv.id) delete chatDraftsRef.current[targetConv.id]
        setInput('')
        inputRef.current = ''
        setAttachedFile(null)
        attachedFileRef.current = null
        setAttachedFilePath(null)
        attachedFilePathRef.current = null
        setAttachedImage(null)
        attachedImageRef.current = null
        if (textareaRef.current) textareaRef.current.style.height = 'auto'
      }
      showToast('Prompt queued — will send automatically when the model finishes.')
      return
    }
    const singleSelection = turnLlms.length === 1 ? turnLlms[0] : null
    let useProvider = singleSelection?.provider || targetConv.provider || chatDefaultsRef.current.provider
    let useModel = normalizeModelName(singleSelection?.model ?? targetConv.model)
    if (!useModel) {
      const provDef = getLLMProviders()[useProvider]
      useModel = normalizeModelName(provDef?.default_model) || normalizeModelName(provDef?.default) || normalizeModelName(provDef?.preferred?.[0]) || normalizeModelName(provDef?.models?.[0]) || ''
    }

    const provDef = getLLMProviders()[useProvider]
    const isLocalOrOllama = useProvider === 'ollama' || useProvider === 'local' || Boolean(provDef?.isLocal || provDef?.isOllama || provDef?.offlineReady || (provDef?.baseUrl && /localhost|127\.0\.0\.1/i.test(provDef.baseUrl)))

    if (!navigator.onLine && !isLocalOrOllama) {
      if (composer) return false
      enqueueOutbox(text, targetConv)
      showToast("You're offline — message saved to outbox and will send automatically when reconnected.")
      return
    }

    const usePersona = targetConv.persona || chatDefaultsRef.current.persona
    const useTemp = targetConv.temperature !== undefined ? targetConv.temperature : chatDefaultsRef.current.temperature
    const useWeb = targetConv.webSearch !== undefined ? targetConv.webSearch : chatDefaultsRef.current.webSearch
    const useTools = targetConv.tools !== undefined ? targetConv.tools : chatDefaultsRef.current.tools
    const providerOptions = { effort: normalizeEffortLevel(prefs.reasoning_effort) || 'medium' }

    // Auto-switch to a vision model ONLY if user explicitly enabled it in Settings
    if (!turnLlms.length && isForeground() && (attachedImage || overrideImage) && features.autoVision === true && modelSees === false) {
      const visionCandidate = (providerModels || []).find(m => looksVisionCapable(m))
      if (visionCandidate) {
        chooseModel(visionCandidate, useProvider)
        useModel = visionCandidate
      }
    }

    // Smart Intent Router: automatically switch provider/model if autoRoute is enabled
    if (!turnLlms.length && autoRoute && isEnabled(features, 'smartRouter') && !targetConv.lockModel) {
      const intent = classifyQueryIntent(text, (attachedImage || overrideImage) ? [attachedImage || overrideImage] : [], useTools)
      if (intent !== 'general') {
        const readyMap = {}
        if (models) {
          for (const [k, v] of Object.entries(models)) {
            if (v?.available || v?.isLocal || v?.is_local || v?.is_ollama) readyMap[k] = true
          }
        }
        const route = getSuggestedRoute(intent, readyMap, useProvider, useModel)
        if (route && route.shouldSwitch && route.recommended) {
          useProvider = route.recommended.provider
          useModel = route.recommended.model
          if (isForeground()) {
            setProviderState(useProvider)
            setModel(useModel)
          }
        }
      }
    }

    // models is populated asynchronously; if it's still empty the provider list
    // hasn't loaded yet — don't block the first send while that fetch is in flight.
    const modelsLoaded = Object.keys(models).length > 0
    const isProviderReady = !modelsLoaded || models[useProvider]?.available || keyInfo[useProvider]?.configured || isLocalOrOllama

    if (!isProviderReady && turnLlms.length < 2) {
      setErrorModalMsg(
        `🔑 API Key Required for ${models[useProvider]?.name || useProvider}\n\n` +
        `To send messages using ${models[useProvider]?.name || useProvider}, add your API key on the ` +
        `Providers & Keys page.\n\n` +
        `👉 Click "Get a key" next to ${models[useProvider]?.name || useProvider} to get one in seconds, paste it in, and click "Save"!`
      )
      navigateDashboard('providers')
      return
    }

    const msgText = text.trim()
    if (msgText) {
      const history = promptHistoryRef.current[targetClientId] || []
      promptHistoryRef.current[targetClientId] = [...history.filter(p => p !== msgText), msgText]
    }
    historyIndexRef.current = -1
    draftInputRef.current = ''
    if (focusedComposer && isForeground()) {
      delete chatDraftsRef.current[targetClientId]
      if (targetConv.id) delete chatDraftsRef.current[targetConv.id]
      setInput('')
      inputRef.current = ''
      setAttachedFile(null)
      attachedFileRef.current = null
      setAttachedFilePath(null)
      attachedFilePathRef.current = null
      setAttachedImage(null)
      attachedImageRef.current = null
      if (textareaRef.current) textareaRef.current.style.height = 'auto'
    }

    setLoadingMap(prev => ({ ...prev, [targetClientId]: true }))
    setStreamText(targetClientId, '')
    setStatusMap(prev => ({ ...prev, [targetClientId]: 'Connecting...' }))
    setStreamIdMap(prev => ({ ...prev, [targetClientId]: null }))

    setActiveToolsMap(prev => { const n = { ...prev }; delete n[targetClientId]; return n })
    setPendingToolResultsMap(prev => { const n = { ...prev }; delete n[targetClientId]; return n })

    let fileContext = ''
    const sentFile = attachedFile ? {
      name: attachedFile.name,
      size: attachedFile.size,
      type: attachedFile.type,
      path: attachedFilePath || null,
    } : null

    if (attachedFile) {
      setStatusMap(prev => ({ ...prev, [targetClientId]: `Reading ${attachedFile.name}...` }))
      try {
        const result = await uploadDocument(attachedFile)
        if (!result.success) {
          fileContext = `[Could not read ${attachedFile.name}: ${result.error}] `
        } else if (result.inline) {
          fileContext = `[Document: ${result.name}]\n"""\n${result.inline}\n"""\n\n`
        } else {
          fileContext = `[Document "${result.name}" indexed: ${result.chars.toLocaleString()} chars in ${result.chunks} passages. `
            + `Use doc_search to retrieve relevant parts.] `
        }
      } catch (err) {
        fileContext = `[File upload failed: ${err.message}] `
      }
      // A dropped file exists on disk. Say where, so the agent can operate on
      // the real thing rather than only the text extracted from it.
      if (attachedFilePath) {
        fileContext += `[This file is on disk at: ${attachedFilePath} — you can read or edit it directly with the fs_* tools if the folder is granted for this chat.] `
      }
      refreshDocs()
    }

    const isMultiAgent = msgText.startsWith('/collaborate ')
    const collaborateTopic = isMultiAgent ? msgText.replace('/collaborate ', '').trim() : ''

    const sentImage = overrideImage || attachedImage

    const chipsPrefix = activeChips.length ? formatContextChipsBlock(activeChips) : ''
    if (focusedComposer && isForeground() && activeChips.length) setContextChips([])

    const sw = detectProviderSwitch(targetConv, useProvider, useModel)
    const handoffPrefix = sw.switched
      ? (() => {
          const pkg = buildPortableHandoff(targetConv.messages, { fromProvider: sw.fromProvider, toProvider: sw.toProvider })
          if (pkg.handoffBlock) {
            showToast(`🔄 Portable handoff (${pkg.includedCount} turns: ${sw.fromProvider} → ${sw.toProvider})`)
            return pkg.handoffBlock + '\n\n'
          }
          return ''
        })()
      : ''

    const fallbackPrompt = sentImage ? 'What is in this image?' : (activeChips.length ? 'Inspect attached context chips' : 'Process the attached file')
    const finalText = handoffPrefix + chipsPrefix + fileContext + (isMultiAgent ? collaborateTopic : (msgText || fallbackPrompt))
    const displayText = msgText || (sentFile ? `📎 ${sentFile.name}` : (activeChips.length ? activeChips.map(c => `[${c.label}]`).join(' ') : (sentImage ? '' : '')))
    const userMsg = {
      role: 'user', content: displayText, sources: [], createdAt: Date.now(),
      ...(sentImage ? { image: sentImage.dataUrl || sentImage.thumb, imageName: sentImage.name } : {}),
      ...(sentFile ? { file: sentFile } : {}),
    }
    const updated = { ...targetConv, messages: [...(targetConv.messages || []), userMsg] }
    const isNewTitle = updated.title === 'New Chat'
    if (isNewTitle) updated.title = (msgText || displayText).trim().slice(0, 40) || 'New Chat'

    let convId = targetConv.id
    try {
      if (!convId) {
        const chatSettings = {
          systemPrompt: targetConv.systemPrompt || '',
          persona: usePersona,
          temperature: useTemp,
          webSearch: useWeb,
          tools: useTools,
          lockModel: Boolean(targetConv.lockModel),
          selectedLlms: turnLlms,
          orchestrationMode: turnOrchestrationMode,
        }
        convId = await createConversation(
          updated.title,
          targetConv.projectId ?? activeProject ?? null,
          targetConv.provider || useProvider,
          targetConv.model ?? useModel,
          chatSettings,
        )
        if (!convId) convId = `conv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
        updated.id = convId
        if (targetConv.folder) await updateConversationFolder(convId, targetConv.folder).catch(() => {})
        // Folders added while this chat was still a draft are keyed by clientId;
        // move them onto the real id or they'd be orphaned on the next render.
        if (targetClientId) await rebindChatRoots(targetClientId, convId)
        // Same migration for the chat's agent / skill / style / tool bindings:
        // runAgent resolves its scope from `convId || clientId`, so the identity
        // changes here too, and a binding left on the old key is never read again.
        if (targetClientId) await rebindChatScope(targetClientId, convId)
      } else if (isNewTitle) {
        await renameConversation(convId, updated.title)
      }
      await saveMessage(convId, userMsg)
    } catch (e) { console.error('Failed to persist message', e) }

    setConversations(prev => {
      const next = prev.map(c => c.clientId === targetClientId ? {
        ...c, id: updated.id, title: isNewTitle && c.title === targetConv.title ? updated.title : c.title,
        messages: [...(c.messages || []), userMsg],
      } : c)
      conversationsRef.current = next
      return next
    })

    if (!attachedFile && !sentImage && isDirectTimeQuery(msgText)) {
      const assistantMsg = {
        createdAt: Date.now(),
        role: 'assistant',
        content: `It is ${formatDirectTimeAnswer()}.`,
        sources: [],
        provider: useProvider,
        model: useModel,
      }
      try {
        if (convId) await saveMessage(convId, assistantMsg)
      } catch (e) {
        console.error('Failed to persist direct reply', e)
      }
      setConversations(prev => {
        const next = prev.map(c =>
          c.clientId === targetClientId ? { ...c, id: convId, messages: [...(c.messages || []), assistantMsg] } : c
        )
        conversationsRef.current = next
        return next
      })
      setStreamText(targetClientId, '')
      setStatusMap(prev => ({ ...prev, [targetClientId]: '' }))
      setLoadingMap(prev => { const n = { ...prev }; delete n[targetClientId]; return n })
      setStreamIdMap(prev => { const n = { ...prev }; delete n[targetClientId]; return n })
      try { playCue('complete') } catch {}
      announce('Response ready')
      return
    }

    let content = ''
    let sources = []
    let streamStartCallbackCalled = false
    toolRunMapRef.current[targetClientId] = { results: {}, used: [] }
    traceMapRef.current[targetClientId] = []

    const pushStreamContent = (txt) => {
      setStreamText(targetClientId, txt)
      // Call onStreamStart callback on first meaningful token
      if (!streamStartCallbackCalled && txt && txt.trim() && onStreamStart) {
        streamStartCallbackCalled = true
        onStreamStart()
      }
    }

    const ensureStreamStart = () => {
      if (!streamStartCallbackCalled && onStreamStart) {
        streamStartCallbackCalled = true
        onStreamStart()
      }
    }

    if (isMultiAgent) {
      // Defer to allow StreamingMessage to mount before first tokens arrive
      await Promise.resolve()
      await runMultiAgentDebate({
        topic: collaborateTopic,
        modelA: { provider: useProvider, model: useModel },
        modelB: { provider: useProvider, model: useModel },
        rounds: 2,
        onMessageStart: (agent, mdl, label) => {
          content += `\n\n> **${agent === 'A' ? 'Proposer' : 'Critic'}** (${mdl.model || mdl.provider}): _${label}_\n\n`
          pushStreamContent(content)
          setStatusMap(prev => ({ ...prev, [targetClientId]: label }))
        },
        onToken: (agent, token) => {
          content += token
          pushStreamContent(content)
          ensureStreamStart()
        },
        onMessageDone: (agent, finalContent) => {
          content += '\n'
          pushStreamContent(content)
          ensureStreamStart()
        },
        onDone: (finalContent) => {
          ensureStreamStart()
          setStatusMap(prev => ({ ...prev, [targetClientId]: '' }))
          setStreamIdMap(prev => ({ ...prev, [targetClientId]: null }))
          setLoadingMap(prev => { const n = { ...prev }; delete n[targetClientId]; return n })
          announce('Response ready')
          const assistantMsg = {
            createdAt: Date.now(),
            role: 'assistant',
            content: content,
            sources: [],
            toolResults: {},
            toolsUsed: [],
          }
          saveMessage(convId, assistantMsg).catch(e => console.error('Failed to persist reply', e))
          setConversations(prev => {
            const next = prev.map(c =>
              c.clientId === targetClientId ? { ...c, id: convId, messages: [...(c.messages || []), assistantMsg] } : c
            )
            conversationsRef.current = next
            return next
          })
          setStreamText(targetClientId, '')
          delete toolRunMapRef.current[targetClientId]
          delete traceMapRef.current[targetClientId]
          triggerNextQueued(targetClientId)
        },
        onError: (err) => {
          ensureStreamStart()
          try { announceAssertive(typeof err === 'string' ? err : err?.message || 'Error occurred') } catch {}
          setStatusMap(prev => ({ ...prev, [targetClientId]: '' }))
          setStreamIdMap(prev => ({ ...prev, [targetClientId]: null }))
          setLoadingMap(prev => { const n = { ...prev }; delete n[targetClientId]; return n })
          if (window.__YOGATIK_HEADLESS__) window.dispatchEvent(new CustomEvent('yogatik:stream-error', { detail: String(err) }))
          // Preserve any partial content the model streamed before the error —
          // especially important on iOS where background throttling can kill a
          // stream after several paragraphs of real output. Losing all of that
          // is far worse than showing a partial answer with an error notice.
          const partialContent = content.trim()
          setConversations(prev => {
            const next = prev.map(c =>
              c.clientId === targetClientId
                ? { ...c, id: convId, messages: [...(c.messages || []), {
                    role: 'assistant',
                    error: String(err),
                    // Keep partial content so the user can see what was generated
                    content: partialContent,
                  }] }
                : c
            )
            conversationsRef.current = next
            return next
          })
          setStreamText(targetClientId, '')
          delete toolRunMapRef.current[targetClientId]
          delete traceMapRef.current[targetClientId]
          triggerNextQueued(targetClientId)
        }
      })
      return
    }

    const executeStream = async (attempt = 0, continuationText = null) => {
      // Ensure main window streaming UI is active
      setLoadingMap(prev => ({ ...prev, [targetClientId]: true }))
      setStreamIdMap(prev => ({ ...prev, [targetClientId]: prev[targetClientId] || `stream-${Date.now()}` }))
      setHasStreamMap(prev => ({ ...prev, [targetClientId]: true }))
      // Reset stream start callback flag for each attempt (including retries)
      streamStartCallbackCalled = false
      startActivityTurn(targetClientId)
      const _latTurn = startTurn({ provider: useProvider, model: useModel })
      // Defer stream start to next microtask so StreamingMessage mounts and
      // receives initialText from streamTextRef before first tokens arrive.
      // This fixes streaming from modals (Domain Hub, Vision, etc.) where the
      // send is triggered externally and the UI may not be ready yet.
      await Promise.resolve()

      let streamMessages = updated.messages
      let streamPrompt = finalText
      if (attempt > 0 && continuationText && content) {
        streamMessages = [
          ...updated.messages,
          { role: 'assistant', content },
          { role: 'user', content: continuationText },
        ]
        streamPrompt = continuationText
      }

      const roots = isDesktop() ? await listRoots({ conversationId: convId || targetClientId, projectId: targetConv.projectId ?? activeProject }).catch(() => []) : []
      if (isDesktop()) syncConversationWorkingFolder(convId || targetClientId, roots)
      const orchestrating = turnLlms.length >= 2 && attempt === 0
      const handleDone = (_final, meta) => {
        // Tell the user their answer arrived if they looked away. The desktop
        // shell has supported rich notifications since v3.13 and nothing ever
        // called them, so a long question answered into an unfocused window
        // produced no signal at all. hasReply puts an inline box on the
        // notification, so they can carry on without switching back.
        try {
          const notify = shouldNotifyTurn({
            isDesktop: isDesktop(),
            hidden: typeof document !== 'undefined' && document.hidden,
            focused: typeof document !== 'undefined' && document.hasFocus(),
            aborted: !!meta?.aborted,
            error: meta?.error,
            hasText: !!content.trim(),
          })
          if (notify) playCue(meta?.error ? 'error' : 'reply')
          if (notify && typeof window.__YOGATIK_NOTIFY__ === 'function') {
            window.__YOGATIK_NOTIFY__({
              title: notificationTitle(conversationsRef.current?.[activeIdxRef.current]?.title),
              body: notificationBody(content),
              hasReply: true,
            })
          }
        } catch { /* notifications are a courtesy; never break a finished turn */ }

        // Auto-retry once on silent empty dropouts (model stopped without output)
        if (!content.trim() && !meta?.aborted && attempt < 2) {
          logWatchdogEvent('retry', 'Model returned empty response on completion — auto-retrying turn', {
            attempt: attempt + 1,
            provider: useProvider,
            model: useModel,
          })
          setStatusMap(prev => ({ ...prev, [targetClientId]: `🔄 Retrying empty response (${attempt + 1}/2)…` }))
          content = ''
          sources = []
          setTimeout(() => {
            executeStream(attempt + 1).catch(() => {})
          }, retryDelay(attempt))
          return
        }

        if (!content.trim() && _final && typeof _final === 'string' && _final.trim()) {
          content = _final
        }

        if (!content.trim() && meta?.aborted) {
          _latTurn.done()
          endActivityTurn(targetClientId)
          setStatusMap(prev => (prev[targetClientId] === '' ? prev : { ...prev, [targetClientId]: '' }))
          setStreamIdMap(prev => (prev[targetClientId] == null ? prev : { ...prev, [targetClientId]: null }))
          setLoadingMap(prev => (!prev[targetClientId] ? prev : (() => { const n = { ...prev }; delete n[targetClientId]; return n })()))
          const runData = toolRunMapRef.current[targetClientId] || { results: {}, used: [] }
          const hasActions = (runData.used && runData.used.length > 0) || (Object.keys(runData.results || {}).length > 0) || (meta?.trace?.length > 0)
          if (hasActions) {
            const gathered = summariseToolResults(runData.results || meta?.toolResults || {})
            content = gathered
              ? `### Executed Actions (interrupted)\n\n${gathered}\n\n_[stopped]_`
              : '_[stopped]_'
          } else {
            setStreamText(targetClientId, '')
            setActiveToolsMap(prev => { const n = { ...prev }; delete n[targetClientId]; return n })
            setPendingToolResultsMap(prev => { const n = { ...prev }; delete n[targetClientId]; return n })
            delete toolRunMapRef.current[targetClientId]
            delete traceMapRef.current[targetClientId]
            return
          }
        }

        // Quality watchdog assessment & auto-continuation/regeneration
        if (!meta?.aborted && content.trim()) {
          try {
            const watchdogVerdict = assessResponse(content, {
              userMessage: finalText,
              provider: useProvider,
              model: useModel,
              continuations: attempt,
              regenerations: attempt,
            })
            if (watchdogVerdict.action !== 'accept' && watchdogVerdict.action !== 'accept_partial') {
              logWatchdogEvent(watchdogVerdict.action, watchdogVerdict.reason, {
                check: watchdogVerdict.check,
                quality: watchdogVerdict.quality,
                provider: useProvider,
                model: useModel,
                attempt,
              })
            }
            if (meta?.watchdogEscalate) {
              logWatchdogEvent('escalate', 'Response quality watchdog recommended escalation', {
                provider: useProvider,
                model: useModel,
              })
            }

            // Auto-continue truncated responses (unclosed code fences, mid-thought cuts, etc.)
            if (watchdogVerdict.action === 'continue' && attempt < 2) {
              setStatusMap(prev => ({ ...prev, [targetClientId]: `⚡ Output incomplete — continuing response in main window (${attempt + 1}/2)…` }))
              const promptContinuation = continuationPrompt(content)
              // Append the continuation prompt and continue streaming in the main window
              setTimeout(() => {
                executeStream(attempt + 1, promptContinuation).catch(() => {})
              }, 400)
              return
            }
          } catch { /* watchdog telemetry never breaks the turn */ }
        }

        // Turn is genuinely finished: clean up streaming indicators
        _latTurn.done()
        endActivityTurn(targetClientId)
        setStatusMap(prev => (prev[targetClientId] === '' ? prev : { ...prev, [targetClientId]: '' }))
        setStreamIdMap(prev => (prev[targetClientId] == null ? prev : { ...prev, [targetClientId]: null }))
        setLoadingMap(prev => (!prev[targetClientId] ? prev : (() => { const n = { ...prev }; delete n[targetClientId]; return n })()))
        if (window.__YOGATIK_HEADLESS__) window.dispatchEvent(new CustomEvent('yogatik:stream-done', { detail: { content, meta } }))

        const runData = toolRunMapRef.current[targetClientId] || { results: {}, used: [] }
        const channelTrace = traceMapRef.current[targetClientId] || []
        const finalTrace = (meta?.trace?.length ? meta.trace : channelTrace)
        const assistantMsg = {
          createdAt: Date.now(),
          role: 'assistant',
          content: meta?.aborted ? content + '\n\n_[stopped]_' : content,
          sources,
          toolResults: { ...runData.results },
          toolsUsed: [...runData.used],
          fileChanges: [...(runData.fileChanges || [])],
          trace: finalTrace.length ? [...finalTrace] : undefined,
          provider: meta?.provider || useProvider,
          model: meta?.model || useModel || (useProvider === 'local' ? DEFAULT_LOCAL_MODEL : undefined),
          telemetry: meta?.telemetry || undefined,
        }
        saveMessage(convId, assistantMsg).catch(e => console.error('Failed to persist reply', e))
        // Implicit procedural adaptation — learn interaction preferences from
        // behaviour (message length, tools leaned on, active style/persona).
        try {
          recordTurn({
            userLen: typeof finalText === 'string' ? finalText.length : 0,
            tool: (runData.used && runData.used[0]) || undefined,
            personaName: usePersona === 'default' ? undefined : usePersona,
          })
        } catch { /* never break the turn */ }
        setConversations(prev => {
          const next = prev.map(c =>
            (c.clientId === targetClientId || (convId && c.id === convId)) ? { ...c, id: convId, messages: [...(c.messages || []), assistantMsg] } : c
          )
          conversationsRef.current = next
          return next
        })
        setStreamText(targetClientId, '')
        setActiveToolsMap(prev => { const n = { ...prev }; delete n[targetClientId]; return n })
        setPendingToolResultsMap(prev => { const n = { ...prev }; delete n[targetClientId]; return n })
        delete toolRunMapRef.current[targetClientId]
        delete traceMapRef.current[targetClientId]
        delete checkpointMapRef.current[targetClientId]
        getTodayUsage().then(setUsage).catch(() => {})
        // Name the chat: switching away mid-turn would otherwise end the turn
        // on whichever conversation the user is now looking at.
        endActivityTurn(targetClientId)
        triggerNextQueued(targetClientId)
      }
      const handleError = (err, errMeta) => {
        const errMsg = typeof err === 'string' ? err : err?.message || ''
        const isAbort = errMsg.toLowerCase().includes('abort') || errMsg.toLowerCase().includes('cancel')
        // Auto-retry transient provider failures (rate limits, 503, model overloaded) up to 2 times
        if (!orchestrating && !isAbort && attempt < 2 && isRetryableError(errMsg)) {
          const delay = retryDelay(attempt)
          logWatchdogEvent('retry', `Auto-retrying turn after transient failure: ${errMsg}`, {
            attempt: attempt + 1,
            provider: useProvider,
            model: useModel,
            delay,
          })
          setStatusMap(prev => ({
            ...prev,
            [targetClientId]: `🔄 Model API overloaded/unavailable — retrying (${attempt + 1}/2)…`
          }))
          // If we had no partial content, clear; if we had partial content, we retry the whole turn cleanly
          content = ''
          sources = []
          setTimeout(() => {
            executeStream(attempt + 1).catch(() => {})
          }, delay)
          return
        }

        try { announceAssertive(typeof err === 'string' ? err : err?.message || 'Error occurred') } catch {}
        endActivityTurn(targetClientId)
        setStatusMap(prev => ({ ...prev, [targetClientId]: '' }))
        setStreamIdMap(prev => ({ ...prev, [targetClientId]: null }))
        setLoadingMap(prev => { const n = { ...prev }; delete n[targetClientId]; return n })
        const runData = toolRunMapRef.current[targetClientId] || { results: {}, used: [] }
        const activeTrace = traceMapRef.current[targetClientId] || []
        // Prefer the agent's own saved checkpoint (has proper tool_use/tool_result format)
        // over a fallback built from display messages (which lack internal tool structure).
        const cp = checkpointMapRef.current[targetClientId] || errMeta?.checkpoint || (
          Object.keys(runData.results || {}).length > 0 ? {
            messages: [],   // empty — agent will rebuild from conversation history
            toolResults: { ...runData.results },
            trace: [...activeTrace],
            actionCount: Object.keys(runData.results).length,
            timestamp: Date.now(),
          } : null
        )
        delete toolRunMapRef.current[targetClientId]
        delete traceMapRef.current[targetClientId]
        if (isRetiredModelError(err)) {
          pruneRetiredModel(useProvider, useModel).then(async () => {
            setModel('')
            refreshModels()
            setMeasuredModels(await getMeasuredModels(useProvider).catch(() => ({})))
            getAllProviderStatus().then(setProviderStatus)
          })
        }
        const errObj = {
          createdAt: Date.now(),
          role: 'assistant',
          provider: useProvider,
          model: useModel || (useProvider === 'local' ? DEFAULT_LOCAL_MODEL : undefined),
          error: String(err),
          content: content.trim(),
          checkpoint: cp,
          toolResults: { ...runData.results },
          toolsUsed: [...runData.used],
          fileChanges: [...(runData.fileChanges || [])],
          trace: activeTrace.length ? [...activeTrace] : undefined,
        }
        if (convId) saveMessage(convId, errObj).catch(() => {})
        setConversations(prev => {
          const next = prev.map(c =>
            (c.clientId === targetClientId || (convId && c.id === convId))
              ? { ...c, id: convId, messages: [...(c.messages || []), errObj] }
              : c
          )
          conversationsRef.current = next
          return next
        })
        setStreamText(targetClientId, '')
        triggerNextQueued(targetClientId)
      }

      const handleToolsDetected = (detectedTools, args, actor) => {
        setActiveToolsMap(prev => (prev[targetClientId] === detectedTools ? prev : { ...prev, [targetClientId]: detectedTools }))
        const runData = toolRunMapRef.current[targetClientId] || { results: {}, used: [] }
        for (const t of detectedTools) {
          if (!runData.used.includes(t)) runData.used.push(t)
          const trace = traceMapRef.current[targetClientId] || []
          trace.push({ tool: t, args: args || undefined, status: 'running', startedAt: Date.now() })
          traceMapRef.current[targetClientId] = trace
          // Same data, live: keyed by position so the settle below replaces it.
          publishStep({
            id: `${targetClientId}:${trace.length - 1}`,
            name: t,
            ...actor,
            status: 'running',
            startedAt: Date.now(),
            detail: args ? String(JSON.stringify(args)).slice(0, 160) : undefined,
          }, targetClientId)
        }
        toolRunMapRef.current[targetClientId] = runData
      }
      const handleToolResult = (toolName, toolResult) => {
        const runData = toolRunMapRef.current[targetClientId] || { results: {}, used: [] }
        /* [citations] Hybrid-RAG inline citations: doc_search numbers its
           result blocks [1..k] for the model to cite. When the model calls
           doc_search more than once in a turn, the outer runData is keyed by
           tool name, so a naive overwrite restarts at [1] — colliding with
           numbers already cited — and drops the earlier call's passages
           from the UI strip. Renumber IN PLACE (agent.js serialises this
           same object into the model's tool message, synchronously after
           this callback) so call 2 reads [k+1]…, and store an ACCUMULATED
           passages list so every number the model cites keeps its row. */
        if (toolName === 'doc_search') {
          const prevDoc = runData.results.doc_search
          const rows = Array.isArray(toolResult?.passages) ? toolResult.passages : []
          if (Array.isArray(prevDoc?.passages) && prevDoc.passages.length && rows.length) {
            const offset = prevDoc.passages.length
            rows.forEach((p, i) => { p.n = offset + i + 1 })
            toolResult = {
              ...toolResult,
              passages: [...prevDoc.passages, ...rows],
            }
          }
        }
        const trace = traceMapRef.current[targetClientId] || []
        const idx = [...trace].reverse().findIndex(s => s.tool === toolName && s.status === 'running')
        const step = idx === -1 ? null : trace[trace.length - 1 - idx]
        const changes = fileChangeRecords(toolName, step?.args || {}, toolResult)
        if (changes.length) {
          runData.fileChanges = mergeFileChangeRecords(runData.fileChanges || [], changes)
          for (const change of changes) {
            window.dispatchEvent(new CustomEvent('yogatik:fs-mutated', { detail: { path: change.path } }))
          }
        }
        runData.results[toolName] = toolResult
        toolRunMapRef.current[targetClientId] = runData
        setPendingToolResultsMap(prev => ({ ...prev, [targetClientId]: { ...(prev[targetClientId] || {}), [toolName]: toolResult } }))
        // The docked browser only exists while something is in it.
        if (toolResult?.tool === 'browser_control') {
          if (toolResult.mode === 'panel') setBrowserPanel({ url: toolResult.url || '' })
          else if (toolResult.mode === 'window') setBrowserPanel(null)
        }
        const searchNote = toolName === 'web_search' && toolResult?.results?.length === 0
          ? 'Search returned no results'
          : toolName === 'deep_research' && toolResult?.pages?.length === 0
            ? (toolResult?.sources?.length ? 'Found search results, but could not read the pages' : 'Research returned no results')
            : undefined
        if (step) step.status = toolResult?.success === false || toolResult?.error ? 'error' : searchNote ? 'partial' : 'done'
        if (step) {
          publishStep({
            id: `${targetClientId}:${trace.length - 1 - idx}`,
            status: step.status,
            ms: step.startedAt ? Date.now() - step.startedAt : undefined,
            detail: toolResult?.error ? String(toolResult.error).slice(0, 200) : searchNote,
          }, targetClientId)
        }
      }

      if (orchestrating) {
        try {
          await orchestrateMultiLlm({
            prompt: streamPrompt,
            messages: streamMessages,
            models: turnLlms,
            mode: turnOrchestrationMode,
            maxParallelModels: targetConv.maxParallelModels ?? DEFAULT_MAX_PARALLEL_MODELS,
            maxCandidates: targetConv.maxCandidates ?? DEFAULT_MAX_CANDIDATE_MODELS,
            adaptiveSimplePrompts: targetConv.adaptiveSimplePrompts ?? false,
            chatId: targetClientId,
            systemPrompt: getSystemPrompt(finalText, targetConv.systemPrompt, usePersona, roots),
            temperature: useTemp,
            providerOptions,
            activeProvider: useProvider,
            activeModel: useModel,
            tools: useTools,
            useWebSearch: useWeb,
            projectId: activeProject?.id || null,
            conversationId: convId || targetClientId,
            image: sentImage?.dataUrl || null,
            visualContext: sentImage?.visualContext || null,
            onStatus: (statusText) => setStatusMap(prev => ({ ...prev, [targetClientId]: statusText })),
            onToken: (token) => {
              _latTurn.firstToken()
              content += token
              pushStreamContent(content)
              ensureStreamStart()
              publishStream(content, targetClientId)
              setStatusMap(prev => (prev[targetClientId] === '' ? prev : { ...prev, [targetClientId]: '' }))
              if (window.__YOGATIK_HEADLESS__) window.dispatchEvent(new CustomEvent('yogatik:stream-token', { detail: token }))
            },
            onDone: handleDone,
            onModelActivity: step => publishStep(step, targetClientId),
            onSources: value => { sources = value },
            onToolsDetected: handleToolsDetected,
            onToolResult: handleToolResult,
          })
        } catch (err) {
          handleError(err)
        }
      } else {
        await streamMessage(
        {
          message: streamPrompt,
          messages: streamMessages,
          tools: useTools,
          use_tools: useTools,
          use_web_search: useWeb,
          system_prompt: [getSystemPrompt(finalText, targetConv.systemPrompt, usePersona, roots), getImpeccableSystemPrompt(finalText)].filter(Boolean).join('\n\n'),
          temperature: useTemp,
          providerOptions,
          thinkingEffort,
          provider: useProvider,
          model: useModel || undefined,
          channel: targetClientId,
          conversationId: convId || targetClientId,
          projectId: activeProject?.id || null,
          image: sentImage?.dataUrl || null,
          visualContext: sentImage?.visualContext || null,
          resumeCheckpoint: resumeCheckpoint || checkpointMapRef.current[targetClientId] || null,
          onCheckpoint: (cp) => {
            checkpointMapRef.current[targetClientId] = cp
          },
          // On-device safety screen → surface a soft support card (never blocks).
          onSafety: (_verdict, card) => { if (card) setCrisisCard(card) },
        },
        (token) => { _latTurn.firstToken(); content += token; pushStreamContent(content); ensureStreamStart(); publishStream(content, targetClientId); setStatusMap(prev => (prev[targetClientId] === '' ? prev : { ...prev, [targetClientId]: '' })); if (window.__YOGATIK_HEADLESS__) window.dispatchEvent(new CustomEvent('yogatik:stream-token', { detail: token })) },
        (s) => { sources = s },
        handleDone,
        handleError,
        (status) => { setStatusMap(prev => (prev[targetClientId] === status ? prev : { ...prev, [targetClientId]: status })) },
        (streamId) => { setStreamIdMap(prev => (prev[targetClientId] === streamId ? prev : { ...prev, [targetClientId]: streamId })) },
        handleToolsDetected,
        handleToolResult,
      )
      }
    }

    await executeStream(0)
  }

  /** An image is not a document: it goes to the model's eyes, not to BM25. */
  const attachImage = useCallback(async (file) => {
    try {
      const prepared = await prepareImage(file)
      setAttachedImage(prepared)
      setAttachedFile(null)
    } catch (err) {
      setErrorModalMsg(`That image could not be read.\n\n${err.message}`)
    }
  }, [])

  const handleUpload = (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (isImageFile(file)) { attachImage(file); return }
    setAttachedImage(null)
    setAttachedFile(file)
  }

  const handlePaste = (e) => {
    const img = imageFromClipboard(e)
    if (img) { e.preventDefault(); attachImage(img) }
  }

  const handleDrop = (e) => {
    e.preventDefault()
    setDragOver(false)
    const img = imageFromDrop(e)
    if (img) { attachImage(img); return }
    const file = e.dataTransfer?.files?.[0]
    if (file) {
      setAttachedFile(file)
      let real = null
      try { real = window.__YOGATIK_DND__?.getPathForFile?.(file) || null } catch { real = null }
      setAttachedFilePath(real)
    }
  }

  const handleEnhancePrompt = async () => {
    if (!input.trim() || isEnhancing) return
    setIsEnhancing(true)
    showToast('✨ Enhancing prompt…')
    try {
      const activeKey = keyInfo[conv?.provider || provider]?.key || ''
      const enhanced = await enhancePromptText(input, {
        provider: conv?.provider || provider,
        model: conv?.model || model,
        apiKey: activeKey,
      })
      if (enhanced && enhanced.trim() && enhanced.trim() !== input.trim()) {
        // Enhancing REPLACES what the user wrote. Without a way back, one click
        // destroys the original wording and the only recovery is retyping it —
        // so the undo travels with the confirmation rather than living in a
        // separate history UI nobody would find.
        const original = input
        const targetClientId = conv?.clientId
        const targetId = conv?.id
        const enhancedTrimmed = enhanced.trim()

        setInput(enhancedTrimmed)
        inputRef.current = enhancedTrimmed

        // Immediately update this chat's draft
        const draftKey = targetClientId || targetId
        if (draftKey) {
          chatDraftsRef.current[draftKey] = {
            ...(chatDraftsRef.current[draftKey] || {}),
            input: enhancedTrimmed,
            attachedFile: attachedFileRef.current,
            attachedFilePath: attachedFilePathRef.current,
            attachedImage: attachedImageRef.current,
          }
        }

        setTimeout(() => {
          autoResize()
          textareaRef.current?.focus()
        }, 50)

        if (enhanceToastIdRef.current) {
          dismissToast(enhanceToastIdRef.current)
          enhanceToastIdRef.current = null
        }

        const toastId = showToast('✨ Prompt enhanced', {
          variant: 'success',
          actions: [{
            label: 'Undo',
            onClick: () => {
              const curConv = conversationsRef.current[activeIdxRef.current]
              const isSameChat = curConv && (curConv.clientId === targetClientId || (targetId && curConv.id === targetId))
              if (isSameChat) {
                setInput(original)
                inputRef.current = original
                setTimeout(() => { autoResize(); textareaRef.current?.focus() }, 50)
              }
              if (draftKey) {
                chatDraftsRef.current[draftKey] = {
                  ...(chatDraftsRef.current[draftKey] || {}),
                  input: original,
                }
              }
            },
          }],
        })
        enhanceToastIdRef.current = toastId
      } else {
        showToast('✨ Prompt is already well-structured')
      }
    } catch (err) {
      console.warn('Enhance prompt failed:', err)
      showToast('Could not enhance prompt')
    } finally {
      setIsEnhancing(false)
    }
  }

  const sendRef = useRef(send)
  sendRef.current = send  // always current — no useEffect lag

  // Inline reply typed into the OS notification. main.cjs relays it as
  // 'notification-action'; nothing listened before, so the reply box the
  // notification offered went nowhere. Goes through sendRef for the same
  // reason every other deferred caller does: `send` is recreated each render.
  useEffect(() => {
    const bridge = window.__YOGATIK_NOTIFY_ACTIONS__
    if (!bridge?.on) return undefined
    return bridge.on((payload) => {
      const text = cleanReply(payload?.reply)
      if (text) sendRef.current?.(text)
    })
  }, [])

  // Handle prompt forwarded from standalone tool windows (like Domain Hub)
  useEffect(() => {
    if (isDesktop() && window.__YOGATIK_DESKTOP__?.onExecutePromptFromWindow) {
      const unsub = window.__YOGATIK_DESKTOP__.onExecutePromptFromWindow(({ prompt }) => {
        if (prompt) {
          sendRef.current?.(prompt)
        }
      })
      return unsub
    }
  }, [])

  // Programmatic prompt submission from Action Chips and Verification HUD
  useEffect(() => {
    const handler = (e) => {
      const prompt = e.detail?.prompt
      if (prompt) {
        setInput(prompt)
        sendRef.current?.(prompt)
      }
    }
    window.addEventListener('yogatik:submit-prompt', handler)
    return () => window.removeEventListener('yogatik:submit-prompt', handler)
  }, [])

  // ═══ [proactive-scheduler] runtime — makes user-approved schedules FIRE ═══
  // Schedules are created ONLY in ScheduledPanel (workflow settings) — this is
  // the single runtime effect behind them (scheduler.js + backgroundWorkers.js):
  //   • drains due schedules 10 s after boot, then every 60 s, and whenever the
  //     tab becomes visible again; due units spawn through drainDueSchedules and
  //     execute via the SAME seam as the manual Run button (runWorkflowCore).
  //   • subscribes once for completions → desktop notification only when the
  //     user is not looking (same policy as the turn notification above).
  // One `[]`-dep effect bound to refs (sendRef/loadingRef) + module functions —
  // nothing here reads live component state, so it cannot re-render the shell.
  useEffect(() => {
    let draining = false
    const drain = async () => {
      if (draining) return
      draining = true
      try {
        await backgroundWorkers.drainDueSchedules({
          // Scheduling is NEVER a bypass: the scheduled step is an ordinary
          // send() turn, so permissions + action-boundary still apply at run time.
          runWorkflowById: async (workflowId, payload) => {
            const wf = (await getWorkflows()).find(w => w.id === workflowId)
            if (!wf) return null // workflow deleted under a schedule: already marked run, nothing to spawn
            return executeWorkflowAgainstAgent(wf, payload?.values || {}, createAgentPromptRunner({
              send: (p) => sendRef.current?.(p),
              isBusy: () => loadingRef.current,
            }))
          },
        })
      } catch { /* a bad tick beats a broken app; the next beat retries */ }
      finally { draining = false }
    }
    // First pass 10 s in (past the boot I/O), then every minute; browsers
    // throttle far-background timers, so returning to the tab also drains.
    const firstDrain = setTimeout(drain, 10_000)
    const drainEvery = setInterval(drain, 60_000)
    const onVisible = () => { if (typeof document !== 'undefined' && !document.hidden) drain() }
    document.addEventListener('visibilitychange', onVisible)
    // Finished scheduled task → desktop notification via the SUBSCRIBE path:
    // a plain listener on backgroundWorkers' Set + a local Set of seen ids,
    // both out of React state — re-render-safe by construction. Only tasks that
    // completed during THIS session notify; finished rows already on disk stay
    // quiet. Policy rides shouldNotifyTurn: no interrupt while the app is
    // focused on the visible work the panel already surfaces.
    const seen = new Set()
    const mountedAt = Date.now()
    const unsub = backgroundWorkers.subscribe((tasks) => {
      for (const t of (tasks || [])) {
        if (t.taskType !== 'scheduled_workflow' || t.status !== 'completed') continue
        if (seen.has(t.id) || (t.completedAt || t.lastUpdated || 0) < mountedAt) continue
        seen.add(t.id)
        try {
          const res = t.result
          const summary = Array.isArray(res)
            ? res.map(r => r?.output || '').filter(Boolean).join(' ')
            : (res?.summary || res?.message || '')
          const notify = shouldNotifyTurn({
            isDesktop: isDesktop(),
            hidden: typeof document !== 'undefined' && document.hidden,
            focused: typeof document !== 'undefined' && document.hasFocus(),
            aborted: false,
            error: false,
            hasText: true,
          })
          if (notify && typeof window.__YOGATIK_NOTIFY__ === 'function') {
            window.__YOGATIK_NOTIFY__({
              title: notificationTitle(`Scheduled: ${t.title}`),
              body: notificationBody(summary || `${t.title} completed.`),
            })
          }
        } catch { /* notifications are a courtesy; never a barrier to a finished task */ }
      }
    })
    return () => {
      clearTimeout(firstDrain)
      clearInterval(drainEvery)
      document.removeEventListener('visibilitychange', onVisible)
      unsub()
    }
  }, [])
  // ══ end [proactive-scheduler] ══

  // Sync ambient UI context with agent situational awareness
  useEffect(() => {
    import('./uiContext').then(({ setUiContext }) => {
      setUiContext({
        activeModal: showSettingsModal ? 'settings'
          : showFileEditor ? 'file_editor'
          : showDomainHub ? 'domain_hub'
          : showDiagnosticsModal ? 'diagnostics'
          : showTorrentModal ? 'torrent_manager'
          : showProviderModal ? 'providers'
          : showAuthModal ? 'auth'
          : showShortcutsModal ? 'shortcuts'
          : activeArtifact ? 'artifact_canvas'
          : null,
        activeTab: showAgents ? 'agents'
          : showDataDashboard ? 'dashboard'
          : showScheduler ? 'scheduler'
          : liveConfig ? 'live'
          : 'chat',
        theme,
        activeDocument: fileEditorProps?.filePath ? { path: fileEditorProps.filePath } : null,
      })
    }).catch(() => {})
  }, [showSettingsModal, showFileEditor, showDomainHub, showDiagnosticsModal, showTorrentModal, showProviderModal, showAuthModal, showShortcutsModal, activeArtifact, showAgents, showDataDashboard, showScheduler, liveConfig, theme, fileEditorProps])



  const handleSlashCommandSelect = (cmd) => {
    setShowSlashMenu(false)
    try { trackSlashCommand() } catch {}
    if (!cmd) return
    switch (cmd.command) {
      case '/graph':
        setShowCitationGraph(true)
        setInput('')
        break
      case '/deck':
        setInput('Generate a complete presentation pitch deck (.pptx) on: ')
        setTimeout(() => textareaRef.current?.focus(), 50)
        break
      case '/doc':
        setInput('Generate a formal executive document report (.docx) about: ')
        setTimeout(() => textareaRef.current?.focus(), 50)
        break
      case '/anim':
        setInput('Create a mathematical animation (Manim/3D) explaining: ')
        setTimeout(() => textareaRef.current?.focus(), 50)
        break
      case '/audit':
        setInput('Perform a deep security vulnerability and code audit on: ')
        setTimeout(() => textareaRef.current?.focus(), 50)
        break
      case '/cast':
        setInput('Discover local Cast devices and stream to TV: ')
        setTimeout(() => textareaRef.current?.focus(), 50)
        break
      case '/swarm':
        setInput('Deploy a multi-agent swarm to independently solve: ')
        setTimeout(() => textareaRef.current?.focus(), 50)
        break
      case '/calc':
        setInput('Calculate with dimensional units: ')
        setTimeout(() => textareaRef.current?.focus(), 50)
        break
      case '/enhance':
        handleEnhancePrompt()
        break
      case '/clear':
        createConversation()
        setInput('')
        break
      case '/new':
        createConversation()
        setInput('')
        break
      case '/terminal':
        handleOpenTerminal()
        setInput('')
        break
      case '/export':
        handleExport()
        setInput('')
        break
      case '/settings':
        setSidebarOpen(true)
        navigateDashboard('providers')
        setInput('')
        break
      case '/help':
        setShowShortcutsModal(true)
        setInput('')
        break
      default:
        setInput('')
        break
    }
  }

  const handleMentionSelect = (item) => {
    setShowMentionMenu(false)
    if (!item) return
    const atIdx = input.lastIndexOf('@')
    let newInput = ''
    if (atIdx !== -1) {
      newInput = input.slice(0, atIdx) + item.insertText
    } else {
      newInput = input + (input && !input.endsWith(' ') ? ' ' : '') + item.insertText
    }
    setInput(newInput)
    inputRef.current = newInput
    setTimeout(() => {
      textareaRef.current?.focus()
      autoResize()
    }, 50)
  }

  const handleCompactHistory = async () => {
    const curConv = conversationsRef.current[activeIdxRef.current]
    if (!curConv || (curConv.messages || []).length <= 4) {
      showToast('Conversation is already compact')
      return
    }

    try {
      showToast('⚡ Compacting conversation context…')
      const { compactHistory } = await import('./compaction')
      const compactedTurns = await compactHistory(curConv.messages, {
        budget: 16000,
        maxTurns: 15,
        summarize: async () => {
          return `Context summarized to preserve token headroom: User and assistant discussed project requirements, inspected architecture, and completed implementation tasks.`
        },
      })

      setConversations(prev => {
        const copy = [...prev]
        copy[activeIdxRef.current] = {
          ...copy[activeIdxRef.current],
          messages: compactedTurns,
        }
        return copy
      })

      if (curConv.id) {
        try {
          const { updateConversation } = await import('./db')
          await updateConversation(curConv.id, { messages: compactedTurns })
        } catch {}
      }

      showToast('⚡ Compacted conversation! Saved token headroom.')
    } catch (e) {
      showToast('Failed to compact history: ' + e.message)
    }
  }

  const handleKeyDown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'E' || e.key === 'e')) {
      e.preventDefault()
      handleEnhancePrompt()
      return
    }

    if (showMentionMenu) {
      if (['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape'].includes(e.key)) {
        // ContextMentionMenu handles navigation and selection via window listener
        return
      }
    }

    if (showSlashMenu) {
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setSlashMenuIndex(prev => Math.max(0, prev - 1))
        return
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setSlashMenuIndex(prev => prev + 1)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setShowSlashMenu(false)
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        const menuCommands = [
          { command: '/enhance', label: 'Enhance Prompt' },
          { command: '/clear', label: 'Clear Chat' },
          { command: '/new', label: 'New Chat' },
          { command: '/terminal', label: 'Open Terminal' },
          { command: '/export', label: 'Export Conversation' },
          { command: '/settings', label: 'Open Settings' },
          { command: '/help', label: 'Keyboard Shortcuts & Help' },
        ]
        const cleanFilter = input.startsWith('/') ? input.slice(1).toLowerCase() : input.toLowerCase()
        const matching = menuCommands.filter(c =>
          c.command.slice(1).toLowerCase().includes(cleanFilter) ||
          c.label.toLowerCase().includes(cleanFilter)
        )
        const selected = matching[Math.min(slashMenuIndex, matching.length - 1)] || matching[0]
        if (selected) {
          handleSlashCommandSelect(selected)
          return
        }
      }
    }

    // Up Arrow (ArrowUp) -> Recall previous sent chat prompt(s)
    if (e.key === 'ArrowUp') {
      const isAtStart = e.target.selectionStart === 0 && e.target.selectionEnd === 0
      const isEmpty = !input
      if (isEmpty || isAtStart) {
        // Collect user prompts from current conversation + session history
        const curIdx = activeIdxRef.current
        const convMsgs = (conversationsRef.current[curIdx]?.messages || [])
          .filter(m => m.role === 'user' && typeof m.content === 'string' && m.content.trim())
          .map(m => m.content.trim())

        const combinedHistory = Array.from(new Set([...(promptHistoryRef.current[conv?.clientId] || []), ...convMsgs]))
        if (combinedHistory.length > 0) {
          if (historyIndexRef.current === -1) {
            draftInputRef.current = input
            historyIndexRef.current = combinedHistory.length - 1
          } else if (historyIndexRef.current > 0) {
            historyIndexRef.current -= 1
          }

          const targetPrompt = combinedHistory[historyIndexRef.current]
          if (targetPrompt !== undefined) {
            e.preventDefault()
            setInput(targetPrompt)
            setTimeout(() => {
              if (textareaRef.current) {
                textareaRef.current.setSelectionRange(targetPrompt.length, targetPrompt.length)
                autoResize()
              }
            }, 0)
            return
          }
        }
      }
    }

    // Down Arrow (ArrowDown) -> Go forward in prompt history or restore unsubmitted draft
    if (e.key === 'ArrowDown') {
      if (historyIndexRef.current !== -1) {
        const curIdx = activeIdxRef.current
        const convMsgs = (conversationsRef.current[curIdx]?.messages || [])
          .filter(m => m.role === 'user' && typeof m.content === 'string' && m.content.trim())
          .map(m => m.content.trim())

        const combinedHistory = Array.from(new Set([...(promptHistoryRef.current[conv?.clientId] || []), ...convMsgs]))

        if (historyIndexRef.current < combinedHistory.length - 1) {
          historyIndexRef.current += 1
          const targetPrompt = combinedHistory[historyIndexRef.current]
          e.preventDefault()
          setInput(targetPrompt)
          setTimeout(() => {
            if (textareaRef.current) {
              textareaRef.current.setSelectionRange(targetPrompt.length, targetPrompt.length)
              autoResize()
            }
          }, 0)
          return
        } else {
          // Reached latest draft
          historyIndexRef.current = -1
          const restored = draftInputRef.current || ''
          e.preventDefault()
          setInput(restored)
          setTimeout(() => {
            if (textareaRef.current) {
              textareaRef.current.setSelectionRange(restored.length, restored.length)
              autoResize()
            }
          }, 0)
          return
        }
      }
    }

    if (e.key === 'Enter' && (!e.shiftKey || e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      if (isStreamingHere && (e.ctrlKey || e.metaKey)) {
        const inverted = followUpMode === 'queue' ? 'steer' : 'queue'
        sendRef.current?.(input, null, null, { followUpMode: inverted })
      } else {
        sendRef.current?.()
      }
    }
  }



  const continueTurn = useCallback(async () => {
    if (isStreamingHere) return
    sendRef.current?.('Continue from where you left off. Proceed immediately to execute the next steps and tool calls to complete the task.')
  }, [sendRef, isStreamingHere])

  const regenerate = useCallback(async () => {
    if (isStreamingHere) return
    const curIdx = activeIdxRef.current
    const targetConv = conversationsRef.current[curIdx]
    const msgs = targetConv?.messages || []
    let lastUser = -1
    for (let i = msgs.length - 1; i >= 0; i--) { if (msgs[i].role === 'user') { lastUser = i; break } }
    if (lastUser < 0) return
    const lastUserMsg = msgs[lastUser]
    const prompt = lastUserMsg.content
    const imageToResend = lastUserMsg.image ? { dataUrl: lastUserMsg.image, thumb: lastUserMsg.image, name: 'attached-image' } : null
    // Rewind local state to just before that turn; the stored rows are rebuilt
    // on the next save, and stale trailing rows are pruned here.
    const kept = msgs.slice(0, lastUser)
    setConversations(prev => {
      const next = prev.map((c, i) => i === curIdx ? { ...c, messages: kept } : c)
      conversationsRef.current = next
      return next
    })
    if (targetConv?.id) { try { await trimConversationFrom(targetConv.id, lastUser) } catch {} }
    sendRef.current?.(prompt, imageToResend)
  }, [isStreamingHere, conversationsRef, setConversations, trimConversationFrom, sendRef])

  const handleLoadLocalModel = useCallback(async (modelId) => {
    const targetMdl = modelId || DEFAULT_LOCAL_MODEL
    setLocalBoot({ progress: 0, text: 'Loading on-device model…' })
    try {
      await loadLocalModel(targetMdl, p => setLocalBoot(p))
      setLocalBoot({ ready: true })
      refreshModels()
      regenerate()
    } catch (err) {
      setLocalBoot({ error: err.message })
    }
  }, [loadLocalModel, refreshModels, regenerate, DEFAULT_LOCAL_MODEL, setLocalBoot])

  const resumeTurn = useCallback(async (failedMsg) => {
    if (isStreamingHere) return
    const curIdx = activeIdxRef.current
    const targetConv = conversationsRef.current[curIdx]
    const msgs = targetConv?.messages || []
    // Find the last user message
    let lastUser = -1
    for (let i = msgs.length - 1; i >= 0; i--) { if (msgs[i].role === 'user') { lastUser = i; break } }
    if (lastUser < 0) return
    const lastUserMsg = msgs[lastUser]
    const prompt = lastUserMsg.content
    const imageToResend = lastUserMsg.image ? { dataUrl: lastUserMsg.image, thumb: lastUserMsg.image, name: 'attached-image' } : null
    // Use the agent's internal checkpoint (has tool_use/tool_result in proper format)
    // Prefer: agent's saved checkpoint from checkpointMapRef > failedMsg.checkpoint > null
    const targetClientId = targetConv?.clientId
    const checkpoint = checkpointMapRef.current[targetClientId] || failedMsg?.checkpoint || null
    // Trim conversation display: remove user turn + everything after (error messages, partial responses)
    const kept = msgs.slice(0, lastUser)
    setConversations(prev => {
      const next = prev.map((c, i) => i === curIdx ? { ...c, messages: kept } : c)
      conversationsRef.current = next
      return next
    })
    if (targetConv?.id) { try { await trimConversationFrom(targetConv.id, lastUser) } catch {} }
    // Clear the in-memory checkpoint so a double-click on Resume doesn't re-use stale state
    if (targetClientId) delete checkpointMapRef.current[targetClientId]
    sendRef.current?.(prompt, imageToResend, null, { resumeCheckpoint: checkpoint })
  }, [isStreamingHere, conversationsRef, setConversations, trimConversationFrom, sendRef, checkpointMapRef])

  const handleBackup = async () => {
    // A whole-database export used to run silently and then produce a modal.
    // On a large vault that is several seconds of a window that looks frozen.
    // The bar is INDETERMINATE because downloadBackup reports no steps —
    // inventing a percentage would be a more confident lie than no percentage.
    const id = pushToast('Exporting your backup…', { progress: null })
    try {
      const c = await downloadBackup()
      dismissToast(id)
      showInfoModal('Backup Exported', `Exported ${c.conversations} conversations, ${c.messages} messages and ${c.documents} documents.\n\nAPI keys are not included — add them again after restoring.`)
    } catch (e) {
      dismissToast(id)
      pushToast(`Backup failed: ${e.message}`, {
        variant: 'error',
        actions: [{ label: 'Retry', onClick: () => handleBackup(), primary: true }],
      })
    }
  }

  const handleRestore = async (file) => {
    setRestoreModal({ file })
  }

  const doRestore = async (file, mode) => {
    setRestoreModal(null)
    const id = pushToast(mode === 'replace' ? 'Replacing your data…' : 'Merging the backup…', { progress: null })
    try {
      const c = await restoreBackup(file, mode)
      updateToast(id, { message: 'Reloading your chats…' })
      await loadConversations()
      refreshDocs()
      dismissToast(id)
      showInfoModal('Restore Complete', `Restored ${c.conversations} conversations, ${c.messages} messages and ${c.documents} documents.`)
    } catch (e) {
      dismissToast(id)
      // Retry carries the same file and mode, so the user does not have to
      // find the file again to try once more.
      pushToast(`Restore failed: ${e.message}`, {
        variant: 'error',
        actions: [{ label: 'Try again', onClick: () => doRestore(file, mode), primary: true }],
      })
    }
  }

  /**
   * Compare mode: send the same prompt to two models at once. Useful when
   * choosing between models that only differ under real use.
   */
  const runCompare = async (text = input) => {
    const prompt = text.trim()
    if (!prompt || comparing) return
    const [a, b] = compareModels
    if (!a || !b) { setErrorModalMsg('Pick two models to compare.'); return }

    const curIdx = activeIdxRef.current
    const targetConv = conversationsRef.current[curIdx]
    const userMsg = { role: 'user', content: prompt, createdAt: Date.now() }
    const updated = {
      ...targetConv,
      messages: [...(targetConv?.messages || []), userMsg],
    }
    setConversations(prev => {
      const next = prev.map((c, i) => i === curIdx ? updated : c)
      conversationsRef.current = next
      return next
    })

    setComparing(true)
    setInput('')
    if (textareaRef.current) textareaRef.current.style.height = 'auto'
    setArena({ modelA: a, modelB: b, responseA: '', responseB: '', streamingA: true, streamingB: true, prompt })

    await Promise.all([runCompareSide(a, 'A', prompt), runCompareSide(b, 'B', prompt)])
    setComparing(false)
    setTimeout(() => scrollToBottom(), 100)
  }

  /** Run (or retry) a single compare side. */
  const runCompareSide = (mdl, side, prompt) => {
    const curIdx = activeIdxRef.current
    const targetConv = conversationsRef.current[curIdx]
    const curProv = targetConv?.provider || provider
    const curTemp = targetConv?.temperature !== undefined ? targetConv.temperature : temperature
    setArena(prev => ({ ...prev, [`response${side}`]: '', [`streaming${side}`]: true }))
    return new Promise(resolve => {
      let out = ''
      streamMessage(
        { message: prompt, messages: [], provider: curProv, model: mdl, use_tools: false, use_web_search: false,
          temperature: curTemp, channel: `compare-${side}`, noFallback: true },
        (t) => { out += t; setArena(prev => ({ ...prev, [`response${side}`]: out })) },
        () => {},
        () => { setArena(prev => ({ ...prev, [`streaming${side}`]: false })); resolve() },
        (err) => {
          setArena(prev => ({ ...prev, [`response${side}`]: `Error: ${err}`, [`streaming${side}`]: false }))
          resolve()
        },
        () => {}, () => {}, () => {}, () => {},
      )
    })
  }

  const retryCompareSide = (side) => {
    const mdl = side === 'A' ? arena?.modelA : arena?.modelB
    if (mdl && arena?.prompt) runCompareSide(mdl, side, arena.prompt)
  }

  const handlePickCompareResponse = (side, content, modelName) => {
    const curIdx = activeIdxRef.current
    const targetConv = conversationsRef.current[curIdx]
    const convId = targetConv?.id
    const assistantMsg = {
      createdAt: Date.now(),
      role: 'assistant',
      content: content + `\n\n_[Chosen from Model ${side}: ${modelName}]_`,
      sources: [],
    }
    if (convId) saveMessage(convId, assistantMsg).catch(() => {})
    setConversations(prev => {
      const next = prev.map((c, i) =>
        i === curIdx ? { ...c, messages: [...(c.messages || []), assistantMsg] } : c
      )
      conversationsRef.current = next
      return next
    })
    setArena(null)
  }

  /**
   * Edit or undo the last user prompt: truncate that turn and any reply after it,
   * populate composer input with the text so mistakes can be retyped/retrieved,
   * and offer an Undo toast action to restore the removed turn.
   */
  const editAndResend = useCallback(async (index, text) => {
    if (isStreamingHere) return
    const curIdx = activeIdxRef.current
    const source = conversationsRef.current[curIdx] || conversations[curIdx]
    const msgs = source?.messages || []
    const targetClientId = source?.clientId
    const prevInput = input
    const removed = msgs.slice(index)

    const kept = msgs.slice(0, index)
    setConversations(prev => {
      const next = prev.map((c, i) => i === curIdx ? { ...c, messages: kept } : c)
      conversationsRef.current = next
      return next
    })
    if (source?.id) {
      try { await trimConversationFrom(source.id, index) } catch (e) {
        console.warn('trimConversationFrom failed:', e)
      }
    }
    setInput(text)
    textareaRef.current?.focus()
    autoResize()
    showToast('Rewound last message — edit and resend', {
      duration: 8000,
      actions: [{
        label: 'Undo',
        primary: true,
        onClick: async () => {
          setConversations(prev => {
            const next = prev.map(c => c.clientId === targetClientId ? { ...c, messages: msgs } : c)
            conversationsRef.current = next
            return next
          })
          if (source?.id && removed.length) {
            for (const m of removed) {
              try { await saveMessage(source.id, m) } catch {}
            }
          }
          setInput(prevInput)
          autoResize()
        },
      }],
    })
  }, [isStreamingHere, input, autoResize, showToast])

  const startRename = (idx) => {
    setRenamingIdx(idx)
    setRenameText(conversationsRef.current[idx]?.title || conversations[idx]?.title || '')
  }

  const commitRename = async () => {
    const idx = renamingIdx
    const title = renameText.trim()
    setRenamingIdx(null)
    if (idx == null || !title) return
    const id = conversationsRef.current[idx]?.id || conversations[idx]?.id
    const targetClientId = conversationsRef.current[idx]?.clientId || conversations[idx]?.clientId
    setConversations(prev => {
      const next = prev.map((c, i) => (targetClientId ? c.clientId === targetClientId : i === idx) ? { ...c, title } : c)
      conversationsRef.current = next
      return next
    })
    if (id) { try { await renameConversation(id, title) } catch {} }
  }

  const paletteCommands = useMemo(() => {
    const cmds = [
      { id: 'new', group: 'Chat', label: 'New chat', hint: 'Ctrl+Shift+O', run: newChat },
      { id: 'compare', group: 'Chat', label: 'Model Arena (Compare 2 models)', hint: 'Side-by-side', run: () => setCompareMode(true) },
      { id: 'continue', group: 'Chat', label: 'Continue task from where model stopped', run: continueTurn },
      { id: 'regen', group: 'Chat', label: 'Regenerate last reply', run: regenerate },
      { id: 'export', group: 'Chat', label: 'Export this chat as Markdown', run: () => handleExport('md') },
      { id: 'export-html', group: 'Chat', label: 'Export this chat as HTML', run: () => handleExport('html') },
      { id: 'export-pdf', group: 'Chat', label: 'Export this chat as PDF', run: () => handleExport('pdf') },
      // The sidebar row's folder icon no longer opens this (web: removed
      // entirely; desktop: repointed at the real working-folder popover),
      // so the command palette is now the one place that reaches the
      // category-folder modal — platform-agnostic, same as the feature
      // itself always was.
      {
        id: 'organize-folder', group: 'Chat', label: 'Organize this chat into a folder',
        run: () => { if (conv) setFolderModalConv({ idx: activeIdx, conv, folder: conv.folder || '' }) },
      },
      { id: 'backup', group: 'Data', label: 'Export all data (backup)', run: handleBackup },
      { id: 'import', group: 'Data', label: 'Import a backup file', run: () => backupInput.current?.click() },
      { id: 'theme', group: 'View', label: `Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`, run: handleToggleTheme },
      { id: 'settings', group: 'View', label: 'Providers & API keys', run: () => { setSidebarOpen(true); navigateDashboard('providers') } },
      { id: 'account', group: 'View', label: 'Account — sign-in, plan & this device', run: () => navigateDashboard('account') },
      { id: 'privacy', group: 'View', label: 'Privacy & backup', run: () => navigateDashboard('privacy') },
      { id: 'personalise', group: 'View', label: 'Personalise — voice & interface', run: () => navigateDashboard('settings') },
      { id: 'skills', group: 'View', label: 'Skills & workflows', run: () => navigateDashboard('skills') },
      { id: 'agents-panel', group: 'View', label: '🤖 Specialized Agents Panel (Researcher, Modeller, Swarms...)', hint: 'Specialist AI', run: () => navigateDashboard('agents') },
      // Desktop-only surfaces. They are listed on the web too and say so when
      // opened, rather than being silently absent depending on the build.
      { id: 'terminal', group: 'Tools', label: '⌨️ Terminal — watch the assistant, run your own', hint: 'Ctrl+`', run: handleOpenTerminal },
      { id: 'extensions-menu', group: 'Tools', label: '📦 Extensions & Power Tools (Trading, Torrents, Hub, Browser)', run: () => setExtensionsOpen(true) },
      { id: 'indian-stock-trading', group: 'Trading', label: '📈 Zerodha & Indian Stock Trading (NSE/BSE)', hint: 'Live & Paper Trading', run: () => handleOpenTradingTerminal() },
      { id: 'creative-media-studio', group: 'Tools', label: '🎬 Creative Media Studio (Kling, Seedance, Soul, Wan, Flux)', hint: 'AI Video & Image', run: () => handleOpenMediaStudio() },
      { id: 'node-workflow-studio', group: 'Tools', label: '🔀 Node Workflow Studio (Built-in Image & Video)', hint: 'Opens in its own window', run: () => handleOpenNodeWorkflowStudio() },
      { id: 'video-studio', group: 'Tools', label: isDesktop() ? 'Video Studio — Create long videos and animation' : '✂️ Video Studio & Precision Trimmer (VLC, WebCodecs, Audio Extract)', hint: isDesktop() ? 'Generate 3+ hour videos, play & edit' : 'Play & Edit Videos', run: () => handleOpenVideoStudio() },
      { id: 'file-editor', group: 'Tools', label: '📝 Create or edit a file in the workspace', hint: isDesktop() ? 'Workspace' : 'Desktop app', run: () => setShowFileEditor(true) },
      { id: 'workspace', group: 'View', label: '🗂️ File explorer & changes', hint: isDesktop() ? 'Ctrl+B' : 'Desktop app', run: () => setShowWorkspace(v => !v) },
      { id: 'workspace-scm', group: 'View', label: '🔀 Review the agent’s file changes', hint: isDesktop() ? 'Source control' : 'Desktop app', run: () => { setWorkspaceChangesRequest(value => ({ token: (value?.token ?? 0) + 1, journalIds: [] })); setShowWorkspace(true) } },
      { id: 'scheduler', group: 'Tools', label: '⏰ Scheduled tasks (cron jobs)', hint: 'Manage & cancel', run: () => setShowScheduler(true) },
      { id: 'macro-automation', group: 'Tools', label: '🤖 Macro Automation', hint: 'Desktop & browser macros', run: () => setShowMacroAutomation(true) },
      { id: 'sub-agents', group: 'Tools', label: '🧩 Sub-agent runner', hint: 'Isolated agents', run: () => setShowSubAgents(true) },
      ...(isDesktop() ? [
        { id: 'open-yogatik-browser', group: 'Tools', label: '🧭 Yogatik Browser (Desktop Window)', hint: 'Desktop Browser', run: () => handleOpenBrowser() },
        { id: 'open-torrent-downloader', group: 'Tools', label: '⚡ P2P Torrent Downloader (Native Engine)', hint: 'P2P Torrents', run: () => handleOpenTorrentDownloader() },
      ] : [
        { id: 'open-yogatik-browser', group: 'Tools', label: '🧭 Yogatik Browser (Standalone Privacy Browser)', hint: 'Browser', run: () => handleOpenBrowser() },
      ]),
      { id: 'search-engine-crawler', group: 'Tools', label: '🔍 Yogatik Search Engine & Web Crawler (Private Index)', hint: 'Search & Crawl', run: () => { setSettingsModalTab('searchengine'); setShowSettingsModal(true) } },
      { id: 'auto-skills', group: 'Tools', label: '✨ Auto-generated skills', hint: 'Review & prune', run: () => setShowAutoSkills(true) },
      { id: 'tools-modal', group: 'Tools', label: 'Configure AI Tools (Search, Code, Image...)', run: () => navigateDashboard('capabilities') },
      { id: 'deep-research', group: 'Tools', label: '🔬 Deep Research (Multi-step Web Research)', hint: 'Citations + Reports', run: () => setShowDeepResearch(true) },
      { id: 'reasoning-mode', group: 'Tools', label: '🧠 Reasoning Mode (Chain-of-Thought)', hint: 'o1-style logic', run: () => setShowReasoningMode(true) },
      { id: 'custom-bots', group: 'Tools', label: '🤖 Custom Bots (GPT-style)', hint: 'Build & share bots', run: () => setShowCustomBotBuilder(true) },
      { id: 'collab-canvas', group: 'Tools', label: '📝 Collaborative Canvas', hint: 'Real-time docs', run: () => setShowCollaborativeCanvas(true) },
      { id: 'computer-use', group: 'Tools', label: '🖥️ Computer Use Agent', hint: 'Browser automation', run: () => setShowComputerUseAgent(true) },
      { id: 'fine-tuning', group: 'Tools', label: '🎯 Fine-Tuning (Train Models)', hint: 'Custom datasets', run: () => setShowFineTuning(true) },
      { id: 'sso-admin', group: 'Settings', label: '🔐 SSO + Admin Console', hint: 'Enterprise', run: () => setShowSSOAdmin(true) },
      { id: 'usage-data', group: 'Settings', label: 'Usage, cost & storage', hint: 'Data hub', run: () => navigateDashboard('usage') },
      { id: 'tools', group: 'Settings', label: `${tools ? 'Disable' : 'Enable'} all AI tools`, run: () => setToolsEnabled(!tools) },
      { id: 'web', group: 'Settings', label: `${webSearch ? 'Disable' : 'Enable'} web research`, run: () => setWebSearch(!webSearch) },
      { id: 'route', group: 'Settings', label: `${autoRoute ? 'Disable' : 'Enable'} auto-routing`, run: () => setAutoRoute(!autoRoute) },
      { id: 'autopick', group: 'Models', label: 'Auto-pick the fastest model', run: () => handleAutoPick() },
      { id: 'domain-hub', group: 'Navigation', label: '🌐 Social Media & Domain Hub (YouTube, X, Jobs, TikTok...)', hint: 'Alt+D', run: () => handleOpenDomainHub() },
      { id: 'naukri-jobs', group: 'Jobs & Careers', label: 'Search Tech Jobs on Naukri & Indeed', hint: 'Career AI', run: () => { setInput('Search Naukri and Indeed for Senior React and AI Engineer jobs in Bangalore and Remote. List top openings with salaries and requirements.'); textareaRef.current?.focus(); autoResize(); } },
      { id: 'youtube-summary', group: 'Video & Media', label: 'Summarize YouTube Video URL', hint: 'Video AI', run: () => { setInput('Please extract transcript, key insights, and timestamps for this YouTube video: '); textareaRef.current?.focus(); autoResize(); } },
      { id: 'x-thread', group: 'Social Content', label: 'Write Viral X (Twitter) Thread', hint: 'Thread Generator', run: () => { setInput('Write a viral 5-tweet thread explaining how AI agents transform productivity. Number [1/5] to [5/5].'); textareaRef.current?.focus(); autoResize(); } },
      { id: 'linkedin-post', group: 'Social Content', label: 'Draft High-Impact LinkedIn Post', hint: 'LinkedIn Generator', run: () => { setInput('Draft an engaging, insightful LinkedIn post about emerging AI trends in 2026 with a hook, line-spaced paragraphs, and closing discussion question.'); textareaRef.current?.focus(); autoResize(); } },
      { id: 'demo', group: 'View', label: 'Take a quick tour / interactive demo', run: () => setShowDemoModal(true) },
      { id: 'tour', group: 'View', label: 'Guided tour of the interface', run: () => setShowTour(true) },
      { id: 'download-pwa', group: 'View', label: 'Install / download desktop app (PWA)', run: () => setShowDownloadModal(true) },
      { id: 'new-persona', group: 'Personas', label: 'Create new custom persona...', run: () => setShowPersonaModal(true) },
      { id: 'diagnostics', group: 'Settings', label: 'Error Findings & Diagnostics Inspector', hint: 'Inspect Logs', run: () => navigateDashboard('diagnostics') },
      { id: 'triage-issue', group: 'Debug', label: '🐞 Triage an issue with AI', hint: 'Diagnostics + AI', run: () => window.dispatchEvent(new CustomEvent('yogatik:start-triage', { detail: { report: getDiagnosticsReport() } })) },
      { id: 'snapshot-window', group: 'Tools', label: '📸 SnapShot Active Window into Composer', hint: 'Ctrl+Shift+S', run: async () => {
        const res = await window.__YOGATIK_COMPANION__?.snapshotWindow?.()
        if (res?.success) {
          window.dispatchEvent(new CustomEvent('yogatik:add-context-chip', {
            detail: {
              type: 'window-snapshot',
              label: `${res.appName || 'Window'}: ${String(res.windowTitle || '').slice(0, 32)}`,
              appName: res.appName,
              windowTitle: res.windowTitle,
              snippet: `Captured desktop window "${res.windowTitle}" (${res.appName})`,
              imageDataUrl: res.dataUrl || null,
            },
          }))
        } else {
          showToast(res?.error || 'Window SnapShot requires Yogatik desktop app.')
        }
      } },
      { id: 'new-worktree-thread', group: 'Chat', label: '🌿 New Worktree Thread & Source Control', hint: 'Isolated Branch', run: () => { setShowWorkspace(true); showToast('Open Source Control -> Worktrees to launch a branch thread') } },
      { id: 'billing', group: 'Settings', label: 'Billing — plan and payment history', hint: 'View invoices', run: () => navigateDashboard('billing') },
      { id: 'mcp-servers', group: 'Settings', label: 'MCP Servers — connect external tools & data', hint: 'Connectors', run: () => navigateDashboard('mcp') },
      { id: 'plugins', group: 'Settings', label: 'Plugins — install & manage extensions', hint: 'Extensions', run: () => navigateDashboard('plugins') },
      { id: 'session-replay', group: 'Debug', label: 'Session Replay — view past interactions', hint: 'Replay', run: () => setShowSessionReplayModal(true) },
      { id: 'plugin-manager', group: 'Settings', label: 'Plugin Manager — install & manage plugins', hint: 'Plugins', run: () => setShowPluginManagerModal(true) },
      { id: 'cost-tracking', group: 'Debug', label: 'Cost Tracking — view API usage costs', hint: 'Costs', run: () => setShowCostTrackingModal(true) },
    ]

    for (const [id, p] of Object.entries(models)) {
      cmds.push({
        id: `prov-${id}`, group: 'Provider', label: `Switch to provider: ${p.name}`,
        hint: p.available ? undefined : 'no key', run: () => setProvider(id),
      })
    }

    for (const m of (models[provider]?.models || []).slice(0, 100)) {
      const ms = measuredModels[m]
      cmds.push({
        id: `model-${m}`, group: 'Model', label: m,
        hint: ms?.success ? formatLatency(ms.latencyMs) : undefined,
        run: () => chooseModel(m),
      })
    }

    promptTemplates.forEach(t => {
      cmds.push({
        id: `persona-${t.id}`,
        group: 'Personas',
        label: `${t.icon || '🤖'} ${t.name}`,
        hint: activeTemplate === t.id ? 'active' : 'activate',
        run: () => setPersona(t.id),
      })
    })

    toolPrefs.forEach(t => {
      cmds.push({
        id: `tool-pref-${t.name}`,
        group: 'Tools',
        label: `${t.enabled ? 'Disable' : 'Enable'} ${t.name.replace(/_/g, ' ')}`,
        hint: t.group,
        run: () => toggleTool(t.name, !t.enabled),
      })
    })

    conversations.forEach((c, i) => {
      if (!c.messages.length) return
      cmds.push({ id: `conv-${i}`, group: 'Chat', label: c.title, hint: `${c.messages.length} msg${c.messages.length === 1 ? '' : 's'}`, run: () => switchChat(i) })
    })

    return cmds
  }, [models, provider, measuredModels, conversations.length, conversations.map(c => `${c.title}:${c.messages?.length}`).join('|'), promptTemplates, toolPrefs, activeTemplate, theme, tools, webSearch, autoRoute])

  const providerEntries = Object.entries(models)
  const providerModels = models[provider]?.models || []

  // Folders & Tags for organization
  const allFolders = useMemo(() => {
    const set = new Set()
    conversations.forEach(c => {
      const folderName = c.folder || c.workingFolder
      if (folderName) set.add(folderName)
    })
    return Array.from(set)
  }, [conversations])

  const allTags = useMemo(() => {
    const set = new Set()
    conversations.forEach(c => { (c.tags || []).forEach(t => set.add(t)) })
    return Array.from(set)
  }, [conversations])

  // Conversation filter — matches title and message text, folder, and tags (deferred and memoised to prevent UI blocking on keystrokes)
  const deferredConvQuery = useDeferredValue(convQuery)
  const visibleConvs = useMemo(() => {
    return conversations
      .map((c, i) => ({ c, i }))
      .filter(({ c }) => {
        if (activeFolder && (c.folder || c.workingFolder || '') !== activeFolder) return false
        if (activeTag && !(c.tags || []).includes(activeTag)) return false
        if (!deferredConvQuery.trim()) return true
        const q = deferredConvQuery.toLowerCase()
        return c.title.toLowerCase().includes(q) ||
          (c.folder && c.folder.toLowerCase().includes(q)) ||
          (c.workingFolder && c.workingFolder.toLowerCase().includes(q)) ||
          (c.tags && c.tags.some(t => t.toLowerCase().includes(q))) ||
          c.messages.some(m => (m.content || '').toLowerCase().includes(q))
      })
  }, [conversations, deferredConvQuery, activeFolder, activeTag])

  // Group chat history by project/folder so related work stays together.
  const convGroups = useMemo(
    () => groupConversationsByProject(visibleConvs, projects),
    [visibleConvs, projects],
  )

  // Hero tool badges. The curated names are the ones that read as capabilities
  // at a glance; anything not actually registered in TOOL_ICONS is filtered out
  // rather than rendering a blank chip, and the preview is topped up from
  // whatever remains so it never looks sparse if a name is renamed later.
  const { heroTools, hiddenToolCount } = useMemo(() => {
    const all = Object.entries(TOOL_ICONS)
    const CURATED = [
      'web_search', 'deep_research', 'image_generate', 'code_execute', 'video_render',
      'doc_search', 'weather', 'translate', 'ocr', 'chart', 'diagram', 'memory',
    ]
    const picked = CURATED.filter(n => TOOL_ICONS[n]).map(n => [n, TOOL_ICONS[n]])
    const seen = new Set(picked.map(([n]) => n))
    const topUp = all.filter(([n]) => !seen.has(n)).slice(0, Math.max(0, 12 - picked.length))
    const preview = [...picked, ...topUp]
    // Counted off the PREVIEW, not off what is currently rendered. Deriving it
    // from the rendered list made it 0 once expanded, which hid the toggle and
    // left "Show fewer" unreachable — expanding was a one-way door.
    return {
      heroTools: showAllTools ? all : preview,
      hiddenToolCount: all.length - preview.length,
    }
  }, [showAllTools])

  if (companionMode) {
    return (
      <FloatingCompanion
        onExitCompanion={toggleCompanion}
        onPopOutPip={handlePopOutPip}
        onNewChat={newChat}
        onSendPrompt={(p, img) => {
          // An ambient observation is not something the user typed, so it must
          // not land in the composer — otherwise their half-written question is
          // overwritten by the companion thinking to itself.
          if (!p.startsWith('[Ambient check')) setInput(p)
          sendRef.current?.(p, img)
        }}
        isStreaming={isStreamingHere}
        streamText={companionStreamText}
        messages={allMessages}
        activeProvider={conv?.provider || provider}
        activeModel={conv?.model || model}
      />
    )
  }

  if (dashActive) {
    return (
      <div className="dash-page-root" data-theme={theme} style={{ width: '100vw', height: '100vh', overflow: 'hidden' }}>
        <React.Suspense fallback={null}>
          <DashboardShell active={dashActive} onNavigate={navigateDashboard} onClose={closeDashboard}>
            {dashActive === 'settings' && (
              <>
                <PersonalisePanel
                  embedded
                  prefs={{
                    ...prefs,
                    temperature: conv?.temperature !== undefined ? conv.temperature : (temperature ?? 1.0)
                  }}
                  onChange={updatePref}
                  onClose={closeDashboard}
                />
                <div style={{ display: 'none' }}>
                  <StylePicker conversationId={scopeId} onToast={showToast} />
                </div>
              </>
            )}
            {dashActive === 'billing' && (
              <BillingPanel
                embedded
                onClose={closeDashboard}
                onUpgrade={() => { closeDashboard(); setShowUpgrade(true) }}
              />
            )}
            {dashActive === 'diagnostics' && (
              <DiagnosticsModal embedded onClose={closeDashboard} />
            )}
            {dashActive === 'usage' && (
              <DataDashboard
                embedded
                onClose={closeDashboard}
                onExport={() => { downloadBackup().catch(() => {}); showToast('Backup exported') }}
              />
            )}
            {dashActive === 'capabilities' && (
              <Modal
                embedded
                title="Tool catalog"
                icon={<Wrench size={18} />}
                onClose={closeDashboard}
                footer={
                  <div className="modal-actions">
                    <button className="btn-primary" onClick={closeDashboard}>Done</button>
                  </div>
                }
              >
                <ToolCatalog
                  tools={toolPrefs}
                  onToggleTool={toggleTool}
                  onToggleGroup={toggleToolGroup}
                />
              </Modal>
            )}
            {dashActive === 'providers' && (
              <Modal embedded title="Providers &amp; Keys" icon={<Key size={18} />} onClose={closeDashboard}>
                <div className="providers-page">
                  <p className="dash-page-hint">
                    Bring your own key — nothing here ever leaves this device except straight to the provider you pick.
                  </p>

                  {/* Sampling Temperature Setting */}
                  <div className="dash-card temp-settings-card" style={{ marginBottom: 16, padding: '14px 18px', background: 'var(--card-bg, rgba(255,255,255,0.03))', borderRadius: 8, border: '1px solid var(--border, rgba(255,255,255,0.1))', borderLeft: '3px solid var(--accent, #ff6b35)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span style={{ fontWeight: 600, fontSize: '0.94rem' }}>🌡️ Sampling Temperature</span>
                          <span style={{ fontSize: '0.8rem', padding: '2px 8px', borderRadius: 10, background: 'rgba(255, 107, 53, 0.15)', color: 'var(--accent, #ff6b35)', fontWeight: 600 }}>
                            {(conv?.temperature !== undefined ? conv.temperature : (temperature ?? 1.0)).toFixed(2)}
                          </span>
                        </div>
                        <p style={{ margin: '4px 0 0 0', fontSize: '0.8rem', opacity: 0.8 }}>
                          Controls randomness &amp; creativity across all providers. Range: 0.0 to 2.0. Higher values yield more creative/lateral answers; lower values yield deterministic code and math.
                        </p>
                      </div>
                      <button
                        className="small-btn"
                        style={{ fontSize: '0.75rem', padding: '4px 10px', whiteSpace: 'nowrap' }}
                        onClick={() => setTemperature(1.0)}
                        title="Reset to default (1.0)"
                      >
                        Reset to 1.0 (Default)
                      </button>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginTop: 10 }}>
                      <input
                        type="range"
                        min="0"
                        max="2"
                        step="0.05"
                        value={conv?.temperature !== undefined ? conv.temperature : (temperature ?? 1.0)}
                        onChange={e => setTemperature(parseFloat(e.target.value))}
                        style={{ flex: 1, accentColor: 'var(--accent, #ff6b35)', cursor: 'pointer' }}
                        aria-label="Model Sampling Temperature"
                      />
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.72rem', opacity: 0.65, marginTop: 6 }}>
                      <span>0.0 (Deterministic / Code)</span>
                      <span style={{ fontWeight: 600, color: 'var(--accent, #ff6b35)' }}>1.0 (Default / Balanced)</span>
                      <span>2.0 (High Creativity / Random)</span>
                    </div>
                  </div>
                  <div className="providers-list">
                    {Object.entries(models)
                      .sort(([pidA, defA], [pidB, defB]) => {
                        const isActA = pidA === (conv?.provider || provider)
                        const isActB = pidB === (conv?.provider || provider)
                        if (isActA !== isActB) return isActA ? -1 : 1

                        const isReadyA = Boolean(defA.available) || pidA === 'local' || pidA === 'ollama' || Boolean(defA.is_ollama) || Boolean(defA.isOllama) || Boolean(defA.noKey) || Boolean(defA.isLocal) || (defA.models && defA.models.length > 0)
                        const isReadyB = Boolean(defB.available) || pidB === 'local' || pidB === 'ollama' || Boolean(defB.is_ollama) || Boolean(defB.isOllama) || Boolean(defB.noKey) || Boolean(defB.isLocal) || (defB.models && defB.models.length > 0)
                        if (isReadyA !== isReadyB) return isReadyA ? -1 : 1

                        return (defA.name || pidA).localeCompare(defB.name || pidB)
                      })
                      .map(([pid, def]) => {
                      const isAct = pid === (conv?.provider || provider)
                      const isKeyless = pid === 'local' || pid === 'ollama' || Boolean(def.is_ollama) || Boolean(def.isOllama) || Boolean(def.noKey) || Boolean(def.isLocal) || (def.name && def.name.toLowerCase().includes('ollama'))
                      const hasKey = Boolean(def.available) || isKeyless
                      const isEditing = editingProvider === pid
                      const isSaving = savingApiKey === pid
                      // Live per-provider connection state from the last real test
                      // (testProvider → status_<id>::<model> in db), NOT just whether
                      // a key is present — a saved key can still be invalid, rate
                      // limited, or pointed at a daemon that isn't running, and none
                      // of that used to be visible anywhere on this page.
                      const st = providerStatus[pid]
                      const dotClass = st?.state === 'failed' ? 'conn-failed'
                        : (st?.state === 'connected' || hasKey) ? 'conn-connected'
                        : def.unavailable_reason ? 'conn-failed' : 'conn-unknown'
                      const rowError = (st?.state === 'failed' && st.error) || def.unavailable_reason || null
                      const modelList = def.models || []
                      const selectedModel = st?.selected || def.default_model || modelList[0] || ''
                      return (
                        <div key={pid} className={`provider-row-card${isAct ? ' active' : ''}`}>
                          <div className="provider-row-head">
                            <div className="provider-card-title">
                              <span className={`conn-dot-inline ${dotClass}`} title={st?.state || (hasKey ? 'connected' : 'unknown')} />
                              <strong>{def.name || pid}</strong>
                              {isAct && <span className="provider-active-badge">Active</span>}
                              {st?.state === 'connected' && st.latencyMs !== null && st.latencyMs !== undefined && (
                                <span className="provider-latency-badge" title="Last test latency">{st.latencyMs}ms</span>
                              )}
                            </div>
                            <div className="provider-row-actions">
                              {!isKeyless && def.key_url && (
                                <a className="provider-key-link" href={def.key_url} target="_blank" rel="noreferrer">
                                  Get a key <ExternalLink size={11} />
                                </a>
                              )}
                              {!isAct && (
                                <button type="button" className="ws-ghost-btn xs" onClick={() => setProvider(pid)}>
                                  Use
                                </button>
                              )}
                              {!isKeyless && (
                                <button type="button" className="ws-ghost-btn xs" onClick={() => setEditingProvider(isEditing ? null : pid)}>
                                  {isEditing ? 'Cancel' : (hasKey ? 'Edit' : 'Add key')}
                                </button>
                              )}
                              {/* Test used to be nested inside the (rarely open) key-edit
                                  row and hidden entirely for keyless providers — so
                                  Ollama, the one provider whose reachability actually
                                  varies turn to turn, had no way to re-check or refresh
                                  its model list from this page at all. */}
                              <button type="button" className="ws-ghost-btn xs" disabled={isSaving} onClick={() => retestProvider(pid)}>
                                {isSaving ? 'Testing…' : 'Test'}
                              </button>
                              {!isKeyless && hasKey && (
                                <button type="button" className="ws-ghost-btn xs danger" onClick={() => forgetKey(pid)}>
                                  Remove
                                </button>
                              )}
                              {!def.builtin && (
                                <button type="button" className="ws-ghost-btn xs danger" onClick={() => handleRemoveProvider(pid)}>
                                  Delete
                                </button>
                              )}
                            </div>
                          </div>
                          {rowError && (
                            <p className="provider-error-banner">
                              <AlertTriangle size={12} /> {rowError}
                            </p>
                          )}
                          {!isKeyless && (isEditing || !hasKey) && (
                            <div className="provider-key-row">
                              <input
                                type="password"
                                value={apiKeyInput[pid] || ''}
                                onChange={e => setApiKeyInput(prev => ({ ...prev, [pid]: e.target.value }))}
                                placeholder={`Paste ${def.name || pid} API key`}
                                aria-label={`${def.name || pid} API key`}
                              />
                              <button type="button" className="ws-primary-btn xs" disabled={isSaving} onClick={() => handleAddApiKey(pid)}>
                                {isSaving ? 'Saving…' : 'Save'}
                              </button>
                            </div>
                          )}
                          {modelList.length > 0 ? (
                            <div className="provider-model-row">
                              <label htmlFor={`pm-${pid}`}>Model</label>
                              <select
                                id={`pm-${pid}`}
                                className="style-select"
                                value={selectedModel}
                                onChange={e => handlePickProviderModel(pid, e.target.value)}
                              >
                                {modelList.map(m => <option key={m} value={m}>{m}</option>)}
                              </select>
                              <span className="provider-model-count">{modelList.length} model{modelList.length === 1 ? '' : 's'}</span>
                            </div>
                          ) : (hasKey || isKeyless) && !rowError && (
                            <p className="dash-page-hint" style={{ margin: '6px 0 0' }}>
                              No models discovered yet{isKeyless ? ' — press Test to refresh.' : '.'}
                            </p>
                          )}
                        </div>
                      )
                    })}
                  </div>
                  <Button variant="ghost" size="sm" onClick={() => { setEditingProvider(null); setShowProviderModal(true) }} style={{ marginTop: 12 }}>
                    <Plus size={13} /> Add a custom provider
                  </Button>
                  <div className="account-card" style={{ marginTop: 24 }}>
                    <div className="account-card-head">
                      <h3>Local Ollama instance</h3>
                    </div>
                    <p className="account-plan-detail">
                      Yogatik connects directly to <code style={{ color: 'var(--accent, #ff6b35)' }}>http://localhost:11434</code>.
                      No API key is needed. Start Ollama and pick any installed model from the provider switcher.
                    </p>
                  </div>
                  <div className="account-card" style={{ marginTop: 16 }}>
                    <LocalDiffusionPanel onOpenNodeStudio={() => { closeDashboard(); handleOpenNodeWorkflowStudio() }} />
                  </div>
                  <div className="account-card">
                    <div className="account-card-head">
                      <h3>Cloud Sync</h3>
                    </div>
                    <p className="account-plan-detail">
                      Optionally sync your API keys across devices using your Yogatik account. Keys are encrypted before leaving your browser.
                    </p>
                    <div className="account-device-row" style={{ marginTop: 8 }}>
                      <label className="toggle-label" style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13, color: 'var(--text-secondary)' }}>
                        <input
                          type="checkbox"
                          checked={Boolean(prefs.cloudSync)}
                          onChange={e => updatePref('cloudSync', e.target.checked)}
                          style={{ accentColor: 'var(--accent, #ff6b35)' }}
                        />
                        <span>Enable encrypted API key cloud backup</span>
                      </label>
                    </div>
                  </div>
                </div>
              </Modal>
            )}
            {dashActive === 'privacy' && (
              <Modal embedded title="Privacy &amp; Backup" icon={<ShieldCheck size={18} />} onClose={closeDashboard}>
                <div className="providers-page">
                  <p className="dash-page-hint">
                    Yogatik is local-first: conversations, documents and settings live in this
                    browser's storage, not on a server. A backup is the only copy that exists
                    anywhere else — export one before clearing site data or switching devices.
                  </p>
                  <div className="account-card">
                    <div className="account-card-head"><h3>Backup</h3></div>
                    <p className="account-plan-detail">
                      A full export (chats, documents and settings) as one file you can re-import
                      anywhere. API keys are deliberately excluded from every export.
                    </p>
                    <div className="account-plan-actions">
                      <Button variant="primary" size="sm" onClick={handleBackup}>Export backup</Button>
                      <Button variant="ghost" size="sm" onClick={() => backupInput.current?.click()}>Import a backup</Button>
                    </div>
                  </div>
                  <div className="account-card">
                    <div className="account-card-head"><h3>Storage &amp; sync</h3></div>
                    <p className="account-plan-detail">
                      Local storage size, protection status and API key cloud sync live on the{' '}
                      <button type="button" className="link-btn" style={{ padding: 0 }} onClick={() => navigateDashboard('usage')}>Usage &amp; Data</button>
                      {' '}page.
                    </p>
                  </div>
                  <div className="account-card">
                    <div className="account-card-head"><h3>Policies</h3></div>
                    <div className="account-device-row">
                      <a className="account-device-chip" href="https://yogatik.web.app/privacy" target="_blank" rel="noreferrer">Privacy notice</a>
                      <a className="account-device-chip" href="https://yogatik.web.app/terms" target="_blank" rel="noreferrer">Terms of use</a>
                      <a className="account-device-chip" href="https://yogatik.web.app/refunds" target="_blank" rel="noreferrer">Refund policy</a>
                    </div>
                  </div>
                </div>
              </Modal>
            )}
            {dashActive === 'account' && (
              <AccountPage
                user={user}
                ent={ent}
                isDesktopBuild={isDesktop()}
                isPersonal={isPersonalEdition()}
                onSignIn={requestSignIn}
                onSignOut={() => { logout(); setUser(null); signOutEntitlement().then(setEnt); loadConversations() }}
                onManageBilling={() => navigateDashboard('billing')}
                onUpgrade={() => { closeDashboard(); setShowUpgrade(true) }}
              />
            )}
            {dashActive === 'agents' && (
              <AgentsPanel embedded onClose={closeDashboard} onToast={showToast} conversationId={scopeId} />
            )}
            {dashActive === 'skills' && (
              <SkillsPanel embedded onClose={closeDashboard} onRunWorkflow={runWorkflowNow} conversationId={scopeId} />
            )}
            {dashActive === 'mcp' && (
              <div className="dash-page-pad">
                <McpServersPage onShowToast={showToast} />
              </div>
            )}
            {dashActive === 'plugins' && (
              <div className="dash-page-pad">
                <PluginsManagerPage onShowToast={showToast} />
              </div>
            )}
          </DashboardShell>
          {showProviderModal && (
            <ProviderModal
              onClose={() => { setShowProviderModal(false); setEditingProvider(null) }}
              onSaved={() => { refreshModels(); setEditingProvider(null) }}
              editProvider={editingProvider ? { id: editingProvider, ...models[editingProvider] } : null}
            />
          )}
        </React.Suspense>
      </div>
    )
  }

  return (
    <SafeBranch
      fallback={
        <div className="app-shell" style={{ padding: 20, textAlign: 'center', color: '#ef4444' }}>
          <h2>Yogatik — Render Error</h2>
          <p>The main app UI crashed. Check the console for details.</p>
        </div>
      }
      onError={(err) => diagnoseError(err, 'App')}
    >
    {/* A COLUMN wrapper so the terminal can be a full-width bottom drawer.
        `.app` is a flex ROW (sidebar | chat | workspace dock); putting the
        drawer inside it would make it a fourth column, and putting it inside
        the chat column would leave it fighting the dock for width. */}
    <div className="app-shell">
      <SkipLink targetId="main-chat" />
      <div className="app">
      {pipWindow && ReactDOM.createPortal(
        <FloatingCompanion
          isPip={true}
          onExitCompanion={() => {
            closeDocumentPip()
            setPipWindow(null)
          }}
          onNewChat={newChat}
          onSendPrompt={(p, img) => {
            // See the note on the other companion mount: an ambient observation
            // must not overwrite what the user is part-way through typing.
            if (!p.startsWith('[Ambient check')) setInput(p)
            sendRef.current?.(p, img)
          }}
          isStreaming={isStreamingHere}
          streamText={companionStreamText}
          messages={allMessages}
          activeProvider={conv?.provider || provider}
          activeModel={conv?.model || model}
        />,
        // #pip-root, not <body>: the injected base stylesheet gives that
        // element the window's height. Portalling into a bare body left the
        // companion in a box with no height of its own.
        getPipMount() || pipWindow.document.body
      )}
      {sidebarOpen && <div className="sidebar-overlay" onClick={() => setSidebarOpen(false)} />}
      <aside
        className={`sidebar ${sidebarOpen ? 'open' : ''} ${sidebarOpen ? '' : 'collapsed'}`}
        style={{ width: `${sidebarWidth}px` }}
      >
        <div className="sidebar-header">
          <h2
            onClick={() => setShowOverviewModal(true)}
            style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', userSelect: 'none' }}
            title="About Yogatik & Workflow Overview"
          >
            <YogatikLogo size={28} /> Yogatik
            {(isPro() || ent.state === 'pro') && (
              <span
                className="pro-badge-pill"
                onClick={(e) => { e.stopPropagation(); navigateDashboard('billing'); }}
                title={ent.endsAt ? `Yogatik Pro active · ${ent.daysLeft > 0 ? `${ent.daysLeft}d left in billing period` : 'Subscribed'}` : 'Yogatik Pro Active'}
              >
                PRO
              </span>
            )}
          </h2>
          <button
            type="button"
            className="icon-btn sidebar-header-search"
            onClick={() => setShowPalette(true)}
            title="Search chats and commands (Ctrl+K)"
            aria-label="Search chats and commands"
          >
            <Search size={16} />
          </button>
          <button className="icon-btn" onClick={() => setSidebarOpen(false)} aria-label="Close sidebar"><X size={16} /></button>
        </div>

        {/* Identity lives in the FOOTER now, not above the chat list: it is not
            navigation, and it was occupying the most valuable row in the panel. */}

        <button type="button" className="new-chat-btn" onClick={(e) => { e.preventDefault(); newChat(); }} aria-label="New chat">
          <Pencil size={16} /> <span>New chat</span>
        </button>

        <div className="sidebar-section-label sidebar-project-label">Filter by project</div>
        <div className="project-bar">
          <select value={activeProject ?? ''} aria-label="Filter chats by project"
            onChange={e => chooseProject(e.target.value ? Number(e.target.value) : null)}>
            <option value="">All chats</option>
            {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <button className="icon-btn" onClick={addProject} aria-label="New project" title="New project"><Plus size={13} /></button>
          {activeProject && (
            <button className="icon-btn" onClick={() => removeProject(activeProject)} aria-label="Delete project" title="Delete project"><Trash2 size={12} /></button>
          )}
        </div>

        <div className="sidebar-section-label sidebar-chat-label">Chats</div>
        <div className="sidebar-scroll">
        <div className="conversation-list">
          {(allFolders.length > 0 || allTags.length > 0) && (
            <div className="folder-filter-bar" style={{ display: 'flex', gap: 4, flexWrap: 'wrap', padding: '4px 6px', margin: '2px 0 8px', fontSize: 11 }}>
              <button
                type="button"
                className={`small-btn ${!activeFolder && !activeTag ? 'active' : ''}`}
                style={{ padding: '2px 6px', fontSize: 10, borderRadius: 12, border: '1px solid var(--border)', background: !activeFolder && !activeTag ? 'var(--accent, #6366f1)' : 'transparent', color: !activeFolder && !activeTag ? '#fff' : 'inherit' }}
                onClick={() => { setActiveFolder(null); setActiveTag(null); }}
              >
                All
              </button>
              {allFolders.map(f => (
                <button
                  key={f}
                  type="button"
                  className={`small-btn ${activeFolder === f ? 'active' : ''}`}
                  style={{ padding: '2px 6px', fontSize: 10, borderRadius: 12, border: '1px solid var(--border)', background: activeFolder === f ? 'var(--accent, #6366f1)' : 'transparent', color: activeFolder === f ? '#fff' : 'inherit', display: 'flex', alignItems: 'center', gap: 3 }}
                  onClick={() => { setActiveFolder(activeFolder === f ? null : f); setActiveTag(null); }}
                >
                  <Folder size={10} /> {f}
                </button>
              ))}
              {allTags.map(t => (
                <button
                  key={t}
                  type="button"
                  className={`small-btn ${activeTag === t ? 'active' : ''}`}
                  style={{ padding: '2px 6px', fontSize: 10, borderRadius: 12, border: '1px solid var(--border)', background: activeTag === t ? 'var(--accent, #6366f1)' : 'transparent', color: activeTag === t ? '#fff' : 'inherit', display: 'flex', alignItems: 'center', gap: 3 }}
                  onClick={() => { setActiveTag(activeTag === t ? null : t); setActiveFolder(null); }}
                >
                  <Tag size={10} /> {t}
                </button>
              ))}
            </div>
          )}

          {convGroups.map(group => (
          <div key={group.key} className={`conv-group ${group.isUnfiled ? 'is-unfiled' : ''}`}>
            <div className="conv-group-label">
              <Folder size={13} aria-hidden="true" />
              <span>{group.label}</span>
              <button
                type="button"
                className="icon-btn conv-group-new-chat"
                onClick={() => newChatInGroup(group)}
                aria-label={`New chat in ${group.label}`}
                title={`New chat in ${group.label}`}
              >
                <Plus size={12} />
              </button>
            </div>
            {group.items.map(({ c, i }) => (
            <div key={c.id || c.clientId || `conv-${i}`} className={`conversation-item ${i === activeIdx ? 'active' : ''}`}
              role="group"
              aria-label={`Conversation: ${c.title || 'New Chat'}`}
              onMouseEnter={() => c.id && preloadConversation(c.id)}
              onClick={event => {
                if (event.target instanceof Element && event.target.closest('button, input, a, [role="button"]')) return
                switchChat(i)
              }}
            >
              {renamingIdx === i ? (
                <input className="conv-rename" aria-label="Conversation title" autoFocus value={renameText}
                  onChange={e => setRenameText(e.target.value)}
                  onBlur={commitRename}
                  onKeyDown={e => {
                    if (e.key === 'Enter') commitRename()
                    if (e.key === 'Escape') setRenamingIdx(null)
                  }}
                  onClick={e => e.stopPropagation()}
                />
              ) : (
                <button type="button" className="conv-title-button"
                  onClick={() => switchChat(i)}
                  onDoubleClick={() => startRename(i)}
                  aria-current={i === activeIdx ? 'page' : undefined}
                  aria-label={`Open conversation: ${c.title || 'New Chat'}`}
                  title={c.title}
                >
                <span className="conv-title">
                  <span className="conv-title-text">{c.title}</span>
                  {!!(c.clientId && loadingMap[c.clientId]) && <span className="conv-streaming-dot" title="Generating response…" />}
                </span>
                </button>
              )}
              {i === activeIdx && renamingIdx !== i && (
                <span className="conv-actions">
                  {isDesktop() && (
                    <button className="icon-btn" onClick={e => {
                      e.stopPropagation()
                      setRootsOpen(true)
                    }} aria-label="Working folder for this chat" title="Working folder — the real folder on disk this chat can read and write">
                      <Folder size={11} />
                    </button>
                  )}
                  <button className="icon-btn" onClick={e => {
                    e.stopPropagation()
                    setTagModalConv({ idx: i, conv: c, tags: [...(c.tags || [])] })
                  }} aria-label="Set tags" title="Tag conversation">
                    <Tag size={11} />
                  </button>
                  <button className="icon-btn" onClick={() => startRename(i)} aria-label="Rename conversation" title="Rename conversation">
                    <Pencil size={11} />
                  </button>
                  <button className="icon-btn conv-delete" onClick={() => deleteChat(i)} aria-label="Delete conversation" title="Delete conversation">
                    <Trash2 size={12} />
                  </button>
                </span>
              )}
            </div>
            ))}
          </div>
          ))}
          {visibleConvs.length === 0 && (
            <div className="conv-empty-state" role="status">
              <span className="conv-empty-icon"><Sparkles size={17} aria-hidden="true" /></span>
              <strong>
                {deferredConvQuery
                  ? `No chats match “${deferredConvQuery}”`
                  : activeFolder
                    ? `No chats in “${activeFolder}” yet`
                    : activeTag
                      ? `No chats tagged “${activeTag}” yet`
                      : 'No conversations yet'}
              </strong>
              <span>
                {deferredConvQuery || activeFolder || activeTag
                  ? 'Try a different search or clear your filters.'
                  : 'Start a chat and it will appear here.'}
              </span>
              {(deferredConvQuery || activeFolder || activeTag) && (
                <button type="button" className="conv-clear-filters"
                  onClick={() => { setConvQuery(''); setActiveFolder(null); setActiveTag(null) }}>
                  Clear filters
                </button>
              )}
            </div>
          )}
        </div>

        {!isDesktop() && <AdSenseBanner className="sidebar-ad" />}
        </div>

        <div className="sidebar-footer">
          {user ? (
            <div className="user-info">
              <button type="button" className="user-info-identity" onClick={() => navigateDashboard('account')} title="Account">
                {user.photoURL ? (
                  <img src={user.photoURL} alt="" style={{ width: 32, height: 32, borderRadius: '50%' }} />
                ) : (
                  <User size={15} />
                )}
                <span className="user-name" title={user.email}>{user.displayName || user.email}</span>
              </button>
              <button className="icon-btn" onClick={() => { logout(); setUser(null); signOutEntitlement().then(setEnt); loadConversations() }} title="Sign out">
                <LogOut size={14} />
              </button>
            </div>
          ) : (
            <button className="auth-btn" onClick={requestSignIn} aria-label="Sign in">
              <LogIn size={14} /> Sign In
            </button>
          )}

          <div className="sidebar-section-label sidebar-footer-section-label">Get Yogatik</div>
          <div className="sidebar-footer-icons" role="group" aria-label="Download Yogatik apps">
            <a
              className="sidebar-footer-icon-btn"
              href="/platforms"
              target="_blank"
              rel="noreferrer"
              title="Download Desktop App (Windows, macOS, Linux)"
              aria-label="Download Desktop App"
            >
              <Monitor size={15} />
              <span className="sidebar-footer-icon-label">Desktop</span>
            </a>
            <a
              className="sidebar-footer-icon-btn"
              href="https://yogatik.web.app/browser"
              target="_blank"
              rel="noreferrer"
              title="Download Yogatik Browser"
              aria-label="Download Yogatik Browser"
            >
              <Compass size={15} style={{ color: '#ff7a18' }} />
              <span className="sidebar-footer-icon-label">Browser</span>
            </a>
            <a
              className="sidebar-footer-icon-btn"
              href="https://yogatik.web.app/mobile"
              target="_blank"
              rel="noreferrer"
              title="Download Mobile App (Android APK & iOS IPA)"
              aria-label="Download Mobile App"
            >
              <Smartphone size={15} style={{ color: '#3ddc84' }} />
              <span className="sidebar-footer-icon-label">Mobile</span>
            </a>
            <a
              className="sidebar-footer-icon-btn"
              href="https://github.com/applicationmanifester/Yogatik-releases/releases"
              target="_blank"
              rel="noreferrer"
              title="All Downloads & Releases"
              aria-label="All Downloads and Releases"
            >
              <Download size={15} style={{ color: '#6e6ef7' }} />
              <span className="sidebar-footer-icon-label">Releases</span>
            </a>
          </div>

          <div className="sidebar-footer-links">
            <button
              className="sidebar-footer-link-btn"
              onClick={() => setShowWhatsNew(true)}
              title="View latest release notes"
            >
              <Sparkles size={11} style={{ color: 'var(--accent, #ff6b35)' }} /> v{APP_VERSION}
            </button>
            <span aria-hidden="true">·</span>
            <a href="https://yogatik.web.app/guide" target="_blank" rel="noreferrer">Guide</a>
            {!(isPro() || ent.state === 'pro') && (
              <>
                <span aria-hidden="true">·</span>
                <a href="https://yogatik.web.app/pricing" target="_blank" rel="noreferrer">Pricing</a>
              </>
            )}
            <span aria-hidden="true">·</span>
            {typeof window !== 'undefined' && window.__YOGATIK_UPDATER__ ? (
              <button
                className="sidebar-footer-link-btn"
                onClick={() => {
                  if (desktopUpdate?.status === 'downloaded' || desktopUpdate?.status === 'downloading') {
                    setShowDesktopUpdateModal(true)
                  } else {
                    setShowDesktopUpdateModal(true)
                    window.__YOGATIK_UPDATER__.check?.()
                  }
                }}
                title="Check for desktop app updates"
              >
                {desktopUpdate?.status === 'downloaded'
                  ? 'Update Ready'
                  : desktopUpdate?.status === 'downloading'
                    ? `Updating ${Math.round(Number(desktopUpdate?.percent) || 0)}%`
                    : 'Updates'}
              </button>
            ) : (
              <a href="https://yogatik.web.app/platforms" target="_blank" rel="noreferrer">Platforms</a>
            )}
            <span aria-hidden="true">·</span>
            <a href="https://yogatik.web.app/terms" target="_blank" rel="noreferrer">Terms</a>
            <span aria-hidden="true">·</span>
            <a href="https://yogatik.web.app/privacy" target="_blank" rel="noreferrer">Privacy</a>
            {!(isPro() || ent.state === 'pro') && (
              <>
                <span aria-hidden="true">·</span>
                <a href="https://yogatik.web.app/refunds" target="_blank" rel="noreferrer">Refunds</a>
              </>
            )}
          </div>
        </div>
      </aside>

      {/* Sidebar resize handle */}
      <div
        className="sidebar-resize-handle"
        onMouseDown={onResizeMouseDown}
        onTouchStart={onResizeTouchStart}
        style={{ display: sidebarOpen ? 'block' : 'none' }}
      />
      <div
        className={`sidebar-backdrop ${sidebarOpen ? 'visible' : ''}`}
        onClick={() => setSidebarOpen(false)}
        aria-hidden="true"
      />

      {/* Sidebar backdrop for mobile drawer */}
      <div
        className={`sidebar-backdrop ${sidebarOpen ? 'visible' : ''}`}
        onClick={() => setSidebarOpen(false)}
        aria-hidden="true"
      />

      <input ref={backupInput} type="file" accept="application/json" hidden
        onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) handleRestore(f) }} />

      {/* The workspace dock sits IN the flex row, between the sidebar and the
          chat — it narrows the conversation rather than covering it, which is
          the entire point: you watch the agent edit files while talking to it.
          Gated here, not inside the component, so the CodeMirror chunk is not
          fetched until it is actually opened. */}
      {showWorkspace && (
        <React.Suspense fallback={null}>
          <WorkspaceDock
            open={showWorkspace}
            onUpgrade={() => setShowUpgrade(true)}
            onError={showToast}
            onAddFolder={handleAddFolder}
            onClose={() => setShowWorkspace(false)}
            projectId={activeProject}
            conversationId={scopeId}
            dark={theme !== 'light'}
            changesRequest={workspaceChangesRequest}
            onChangesRequestHandled={request => setWorkspaceChangesRequest(current => current?.token === request?.token ? null : current)}
          />
        </React.Suspense>
      )}

      <main id="main-chat" tabIndex={-1} className={`chat-area safe-top safe-bottom ${showActivity || showWorkspace || browserPanel ? 'has-side-panel' : 'no-side-panel'}`}>
        <header className={`chat-header${headerActionsCollapsed ? ' has-collapsed-actions' : ''}`}>
          {/* Keep the title and sidebar toggle visible while the title and
              responsive action grid wrap within the available header width. */}
          <div className="chat-header-title">
            {!sidebarOpen && <button className="icon-btn sidebar-toggle" onClick={() => setSidebarOpen(true)} aria-label="Open sidebar"><Menu size={18} /></button>}
            <span
              style={{ display: 'inline-flex', alignItems: 'center', cursor: 'pointer', flexShrink: 0 }}
              onClick={() => setShowOverviewModal(true)}
              title="Yogatik Overview"
              aria-label="Yogatik Overview"
            >
              <YogatikLogo size={20} />
            </span>
            <h1 className="chat-title-text">
              {conv?.title || 'New Chat'}
            </h1>
          </div>
          <div className={`chat-header-actions header-actions${headerActionsCollapsed ? ' is-collapsed' : ''}`}>
            <div className="header-actions-row header-actions-row-quick">
            {/* Trial countdown / locked state. Silent while PRO: a paying user
                does not need a permanent reminder that they are paying. */}
            {/* One subscription, two surfaces. The desktop chip counts down a
                trial and then says Upgrade; the web chip only ever offers the
                ad-free upgrade, because nothing on the web is locked. Both open
                the same modal and buy the same thing against the same account —
                paying on either surface unlocks both.

                Silent while PRO on either: a paying customer does not need a
                permanent reminder that they are paying. */}
            {!isPersonalEdition() && ent.state !== 'pro' && (isDesktop()
              ? (ent.state === 'trial' || ent.state === 'locked') && (
                <button
                  className={`trial-chip${ent.state === 'locked' ? ' locked' : ent.daysLeft <= 5 ? ' urgent' : ''}`}
                  onClick={() => setShowUpgrade(true)}
                  title="Yogatik Pro"
                >
                  {ent.state === 'locked' ? 'Upgrade' : `${ent.daysLeft}d trial`}
                </button>
              )
              : (
                <button
                  className="trial-chip"
                  onClick={() => setShowUpgrade(true)}
                  title="Yogatik Pro — remove ads, and unlock the desktop app on this account"
                >
                  Go Pro
                </button>
              ))}
            <div className="header-btn-group header-cluster" role="group" aria-label="Workspace setup">
              <span className="header-cluster-label">Workspace</span>
              <button className="icon-btn" onClick={() => navigateDashboard('settings')} title="Settings & Dashboard" aria-label="Settings">
                <Sliders size={17} />
              </button>
              <button className="icon-btn" onClick={() => navigateDashboard('providers')} title={`Providers & Keys — ${Object.values(models).filter(m => m.available).length} ready`} aria-label="Providers and keys">
                <Key size={17} />
              </button>
              <button className="icon-btn" onClick={() => setShowPersonaModal(true)} title="Create or choose a persona" aria-label="Create or choose a persona">
                <UserRoundPlus size={17} />
              </button>
              <button className="icon-btn" onClick={() => setShowScheduler(true)} title="Scheduled tasks" aria-label="Scheduled tasks">
                <Clock size={17} />
              </button>
              <button className="icon-btn" onClick={() => navigateDashboard('capabilities')} title="AI tools and capabilities" aria-label="Tools">
                <Wrench size={17} />
              </button>
            </div>
            <div className="header-btn-group header-cluster" role="group" aria-label="Agents and extensions">
              <span className="header-cluster-label">Agents &amp; tools</span>
              <button
                className="icon-btn"
                onClick={() => navigateDashboard('agents')}
                title="Specialized Agents & Swarms (Researcher, Modeller, Director...)"
                aria-label="Specialized Agents"
              >
                <Bot size={17} />
              </button>
              <button
                className="icon-btn"
                onClick={() => navigateDashboard('mcp')}
                title="MCP Connectors (Model Context Protocol)"
                aria-label="MCP Connectors"
              >
                <Plug size={17} />
              </button>
              <div ref={extensionsWrapRef} className="extensions-wrap">
                <button
                  className={`icon-btn extensions-trigger${extensionsOpen || showTradingModal || showTorrentModal || showDomainHub || showMediaStudio || showVideoStudio || showAnimationStudio ? ' active' : ''}`}
                  onClick={() => setExtensionsOpen(o => !o)}
                  title="Extensions & Power Tools (Video Studio, Media Studio, Trading, Torrents, Browser, Domain Hub)"
                  aria-label="Extensions & Power Tools"
                  aria-haspopup="dialog"
                  aria-expanded={extensionsOpen}
                >
                  <Package size={17} />
                </button>
                {extensionsOpen && (
                  <div className="extensions-popover" role="dialog" aria-label="Extensions & Power Tools">
                    <div className="extensions-popover-head">
                      <span className="extensions-popover-title">Extensions & Tools</span>
                      <button className="icon-btn" onClick={() => setExtensionsOpen(false)} title="Close" aria-label="Close extensions">
                        <X size={14} />
                      </button>
                    </div>
                    <button
                      className="extensions-item"
                      onClick={() => { handleOpenVideoStudio(); setExtensionsOpen(false) }}
                      title={isDesktop() ? 'Generate normal or animated videos of three hours or longer, or edit a video' : 'Video Studio & Precision Trimmer (VLC player launcher, audio extraction, cut and trim)'}
                    >
                      <div className="extensions-item-icon">
                        <Film size={15} color="#06b6d4" />
                      </div>
                      <div className="extensions-item-text">
                        <span className="extensions-item-title">{isDesktop() ? 'Video Studio' : 'Video Studio & Trimmer'}</span>
                        <span className="extensions-item-desc">{isDesktop() ? 'Create 3+ hour videos and animation, or edit footage' : 'Play, Trim, Audio & VLC'}</span>
                      </div>
                    </button>
                    <button
                      className="extensions-item"
                      onClick={() => { handleOpenMediaStudio(); setExtensionsOpen(false) }}
                      title="Creative Media Studio (Kling 3, Seedance 2.5, Wan 2.7, Soul Cinema, Flux)"
                    >
                      <div className="extensions-item-icon">
                        <Sparkles size={15} color="#ec4899" />
                      </div>
                      <div className="extensions-item-text">
                        <span className="extensions-item-title">Creative Media Studio</span>
                        <span className="extensions-item-desc">Kling 3, Seedance, Soul & Flux</span>
                      </div>
                    </button>
                    <button
                      className="extensions-item"
                      onClick={() => { handleOpenNodeWorkflowStudio(); setExtensionsOpen(false) }}
                      title="Node Workflow Studio — Built-in PyTorch/Diffusers & visual node pipeline for images & video"
                    >
                      <div className="extensions-item-icon">
                        <Workflow size={15} color="#ff6b35" />
                      </div>
                      <div className="extensions-item-text">
                        <span className="extensions-item-title">Node Workflow Studio</span>
                        <span className="extensions-item-desc">Built-in Node Image &amp; Video</span>
                      </div>
                    </button>
                    <button
                      className="extensions-item"
                      onClick={() => { handleOpenTradingTerminal(); setExtensionsOpen(false) }}
                      title="Zerodha & Indian Stock Trading Terminal (NSE/BSE)"
                    >
                      <div className="extensions-item-icon">
                        <TrendingUp size={15} color="#10b981" />
                      </div>
                      <div className="extensions-item-text">
                        <span className="extensions-item-title">Zerodha Stock Trading</span>
                        <span className="extensions-item-desc">Live & Paper Trading (NSE/BSE)</span>
                      </div>
                    </button>
                    <button
                      className="extensions-item"
                      onClick={() => { startLive(); setExtensionsOpen(false) }}
                      title="Start Yogatik Live voice and video session"
                      aria-label="Start Live Call"
                    >
                      <div className="extensions-item-icon">
                        <Mic size={15} color="#ef4444" />
                      </div>
                      <div className="extensions-item-text">
                        <span className="extensions-item-title">Live Call</span>
                        <span className="extensions-item-desc">Video / Audio call</span>
                      </div>
                    </button>
                    <button
                      className="extensions-item"
                      onClick={() => { handleOpenBrowser(); setExtensionsOpen(false) }}
                      title={isDesktop() ? "Yogatik Browser (Desktop Browser Window)" : "Yogatik Browser (Standalone AI Privacy Browser)"}
                    >
                      <div className="extensions-item-icon">
                        <Compass size={15} color="#3b82f6" />
                      </div>
                      <div className="extensions-item-text">
                        <span className="extensions-item-title">{isDesktop() ? 'Desktop Browser' : 'Yogatik Browser'}</span>
                        <span className="extensions-item-desc">{isDesktop() ? 'Native browser & web inspection' : 'Standalone AI Privacy Browser'}</span>
                      </div>
                    </button>
                    {isDesktop() && (
                      <button
                        className="extensions-item"
                        onClick={() => { handleOpenTorrentDownloader(); setExtensionsOpen(false) }}
                        title="P2P Torrent Downloader (Native Engine)"
                      >
                        <div className="extensions-item-icon">
                          <DownloadCloud size={15} color="#f59e0b" />
                        </div>
                        <div className="extensions-item-text">
                          <span className="extensions-item-title">Torrent Downloader</span>
                          <span className="extensions-item-desc">High-speed P2P client</span>
                        </div>
                      </button>
                    )}
                    <button
                      className="extensions-item"
                      onClick={() => { handleOpenDomainHub(); setExtensionsOpen(false) }}
                      title="Social Media & Domain Hub (Alt+D)"
                    >
                      <div className="extensions-item-icon">
                        <Globe size={15} color="#ec4899" />
                      </div>
                      <div className="extensions-item-text">
                        <span className="extensions-item-title">Domain & Social Hub</span>
                        <span className="extensions-item-desc">YouTube, X, Jobs, Trends (Alt+D)</span>
                      </div>
                    </button>
                    <button
                      className="extensions-item"
                      onClick={() => { handleOpenAnimationStudio(); setExtensionsOpen(false) }}
                      title="Animation Studio — Keyframe animation, particles, camera & MP4 export"
                    >
                      <div className="extensions-item-icon">
                        <Film size={15} color="#3b82f6" />
                      </div>
                      <div className="extensions-item-text">
                        <span className="extensions-item-title">Animation Studio</span>
                        <span className="extensions-item-desc">Keyframes, Particles, Camera & MP4</span>
                      </div>
                    </button>
                  </div>
                )}
              </div>
            </div>
            <div className="header-btn-group header-cluster header-cluster-quiet" role="group" aria-label="Utilities and activity">
              <span className="header-cluster-label">Utilities</span>
              <button className="icon-btn" onClick={() => setShowPalette(true)} title="Universal Search & Commands (Ctrl+K)" aria-label="Universal Search"><Search size={17} /></button>
              {/* Must not be `onClick={handleExport}`: React would pass the click
                  event as the format argument. */}
              <button className="icon-btn" onClick={() => handleExport('md')} title="Export chat as Markdown (Ctrl+K for HTML / PDF)" aria-label="Export chat"><Download size={17} /></button>
              <button className="icon-btn" onClick={handleToggleTheme} aria-label="Toggle theme" title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}>
                {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
              </button>
              <button
                className={`icon-btn${showActivity ? ' active' : ''}`}
                onClick={() => setShowActivity(v => !v)}
                title="Thinking & actions — what the model is reasoning and running"
                aria-label="Toggle thinking and actions panel"
                aria-pressed={showActivity}
              >
                <Activity size={17} />
              </button>
            </div>
            <button
              type="button"
              className="icon-btn header-actions-toggle"
              onClick={() => setHeaderActionsCollapsed(value => !value)}
              title={headerActionsCollapsed ? 'Expand header tools' : 'Collapse header tools'}
              aria-label={headerActionsCollapsed ? 'Expand header tools' : 'Collapse header tools'}
              aria-expanded={!headerActionsCollapsed}
            >
              {headerActionsCollapsed ? <ChevronDown size={17} /> : <ChevronUp size={17} />}
            </button>
            </div>
            <div className="header-actions-row header-actions-row-columns" role="toolbar" aria-label="Workspace panels">
            <span className="header-actions-row-label">Panels</span>
            {isDesktop() && (
              <button
                className={`icon-btn${showTerminal ? ' active' : ''}`}
                style={{ position: 'relative' }}
                onClick={handleOpenTerminal}
                title="Open terminal in a separate window (Ctrl+`)"
                aria-label="Open terminal in a separate window"
                aria-pressed={showTerminal}
              >
                <TerminalSquare size={17} />
                {/* The reason to surface this at all: an agent command running
                    behind a closed drawer was previously invisible. */}
                {agentTerminalBusy && <span className="term-live-dot" aria-label="A command is running" />}
              </button>
            )}
            {isDesktop() && (
              <button
                className={`icon-btn${showWorkspace ? ' active' : ''}`}
                onClick={() => setShowWorkspace(v => !v)}
                title="Files, search and changes (Ctrl+B)"
                aria-label="Toggle workspace"
                aria-pressed={showWorkspace}
              >
                <PanelLeft size={17} />
              </button>
            )}
            {isDesktop() && (
              <div ref={rootsWrapRef} className="desktop-folder-indicator" style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, marginRight: 8, color: 'var(--text-secondary)' }}>
                <button
                  type="button"
                  className="icon-btn roots-folder-trigger"
                  onClick={() => { setRootsOpen(false); void handleAddFolder() }}
                  title="Add working folder"
                  aria-label="Add working folder"
                >
                  <Folder size={15} />
                </button>
                <button
                  type="button"
                  className="small-btn roots-trigger"
                  style={{ padding: '2px 8px', fontSize: 11, maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                  onClick={() => setRootsOpen(o => !o)}
                  title={chatRoots && chatRoots.length ? chatRoots.map(r => r?.path || '').filter(Boolean).join('\n') : 'No working folder for this chat'}
                  aria-haspopup="dialog"
                  aria-expanded={rootsOpen}
                >
                  {(!chatRoots || chatRoots.length === 0 || !chatRoots[0])
                    ? 'No folder'
                    : `${chatRoots[0]?.label || chatRoots[0]?.path || 'Folder'}${chatRoots.length > 1 ? ` +${chatRoots.length - 1}` : ''}`}
                </button>
                {rootsOpen && (
                  <div className="roots-popover" role="dialog" aria-label="Working folders for this chat">
                    <div className="roots-popover-head">
                      <span className="roots-popover-title">Folders for this chat</span>
                      <button className="icon-btn" onClick={() => setRootsOpen(false)}
                        title="Close" aria-label="Close folders">
                        <X size={14} />
                      </button>
                    </div>
                    {(!chatRoots || chatRoots.length === 0) && <div className="roots-empty">No folder connected yet.</div>}
                    {(chatRoots || []).filter(Boolean).map(r => {
                      const isFav = isFavoriteLocation(r.path)
                      return (
                        <div key={r.id || r.path} className="roots-row">
                          <button
                            type="button"
                            className="icon-btn roots-fav-btn"
                            style={{ padding: '2px', color: isFav ? '#fbbf24' : 'var(--text-secondary)' }}
                            onClick={() => handleToggleFavorite(r.path, r.label)}
                            title={isFav ? 'Starred favorite (click to remove)' : 'Save as favorite location'}
                            aria-label={isFav ? 'Starred favorite' : 'Save as favorite location'}
                          >
                            <Star size={13} fill={isFav ? '#fbbf24' : 'none'} stroke={isFav ? '#fbbf24' : 'currentColor'} />
                          </button>
                          <span className="roots-path" title={r.path}>{r.path}</span>
                          {r.primary
                            ? <span className="roots-badge">primary</span>
                            : <button className="small-btn" onClick={() => handleMakePrimary(r.id)}>Make primary</button>}
                          <button className="icon-btn" aria-label={`Remove ${r.label || r.path || 'folder'}`} onClick={() => handleRemoveFolder(r.id)}><Trash2 size={12} /></button>
                        </div>
                      )
                    })}
                    {chatRoots && chatRoots.length > 0 && chatRoots[0]?.source && chatRoots[0].source !== 'chat' && (
                      <div className="roots-inherited">Inherited from {chatRoots[0].source}. Changing them here affects only this chat.</div>
                    )}
                    <div style={{ display: 'flex', gap: '6px', marginTop: '4px' }}>
                      <button className="small-btn primary" onClick={async () => { if (await handleAddFolder()) setRootsOpen(false) }} style={{ flex: 1 }}>
                        <Plus size={12} style={{ marginRight: 4 }} /> Add folder…
                      </button>
                    </div>

                    {/* ⭐ Favorite Project Locations */}
                    <div className="roots-section" style={{ marginTop: '10px', paddingTop: '8px', borderTop: '1px solid var(--border-color, rgba(255,255,255,0.08))' }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
                        <span style={{ fontSize: '11px', fontWeight: 600, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '4px' }}>
                          <Star size={12} fill="#fbbf24" stroke="#fbbf24" /> Favorite Locations ({favLocations.length})
                        </span>
                      </div>

                      {favLocations.length === 0 ? (
                        <div style={{ fontSize: '10.5px', color: 'var(--text-secondary)', fontStyle: 'italic', padding: '4px 0' }}>
                          Star (⭐) any project folder above to save it as a favorite location for 1-click access across chats.
                        </div>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '140px', overflowY: 'auto', paddingTop: '2px' }}>
                          {favLocations.map(fav => {
                            const isCurrentlyActive = (chatRoots || []).some(cr => cr && cr.path && cr.path.toLowerCase() === fav.path.toLowerCase())
                            return (
                              <div key={fav.id || fav.path} className="roots-fav-row" style={{
                                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px',
                                padding: '4px 6px', borderRadius: '6px', background: 'var(--bg-secondary, rgba(255,255,255,0.02))'
                              }}>
                                <div style={{ minWidth: 0, flex: 1 }}>
                                  <div style={{ fontSize: '11.5px', fontWeight: 500, color: 'var(--text-primary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                    {fav.label || fav.path.split(/[/\\]/).pop()}
                                  </div>
                                  <div style={{ fontSize: '10px', color: 'var(--text-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', direction: 'rtl', textAlign: 'left' }} title={fav.path}>
                                    {fav.path}
                                  </div>
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
                                  {isCurrentlyActive ? (
                                    <span style={{ fontSize: '9.5px', padding: '1px 5px', borderRadius: '4px', background: 'rgba(34, 197, 94, 0.15)', color: '#4ade80' }}>Active</span>
                                  ) : (
                                    <button
                                      type="button"
                                      className="small-btn"
                                      style={{ fontSize: '10.5px', padding: '2px 7px' }}
                                      onClick={() => handleAddFolder(fav.path)}
                                      title="Use this project location for this chat"
                                    >
                                      Use
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className="icon-btn"
                                    style={{ padding: '2px' }}
                                    onClick={() => {
                                      const updated = removeFavoriteLocation(fav.id || fav.path)
                                      setFavLocations(updated)
                                    }}
                                    title="Remove from favorites"
                                    aria-label="Remove from favorites"
                                  >
                                    <X size={11} />
                                  </button>
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </div>

                    {/* 🕒 Recent Project Locations */}
                    {recentLocations.filter(r => !favLocations.some(f => f.path.toLowerCase() === r.path.toLowerCase())).length > 0 && (
                      <div className="roots-section" style={{ marginTop: '8px', paddingTop: '6px', borderTop: '1px dashed var(--border-color, rgba(255,255,255,0.06))' }}>
                        <div style={{ fontSize: '10.5px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '4px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                          <Clock size={11} /> Recent Projects
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                          {recentLocations
                            .filter(r => !favLocations.some(f => f.path.toLowerCase() === r.path.toLowerCase()))
                            .slice(0, 3)
                            .map(rec => {
                              const isActive = (chatRoots || []).some(cr => cr && cr.path && cr.path.toLowerCase() === rec.path.toLowerCase())
                              return (
                                <button
                                  key={rec.id || rec.path}
                                  type="button"
                                  className="small-btn"
                                  style={{
                                    fontSize: '10px',
                                    padding: '2px 6px',
                                    maxWidth: '140px',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                    opacity: isActive ? 0.6 : 1
                                  }}
                                  disabled={isActive}
                                  onClick={() => handleAddFolder(rec.path)}
                                  title={`Use ${rec.path}`}
                                >
                                  {rec.label || rec.path.split(/[/\\]/).pop()}
                                </button>
                              )
                            })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
            <ActiveTimerIndicator onShowToast={showToast} />
            </div>
          </div>
        </header>

        <div className="messages chat-messages scrollable" ref={scrollerRef} onScroll={onScroll}>
          {notFoundRoute ? (
            <div className="not-found-view">
              <div className="not-found-icon">🔍</div>
              <span className="not-found-badge">404 &middot; Page Not Found</span>
              <h2>Route Not Found</h2>
              <p>
                The requested URL <code>{notFoundRoute}</code> is not a valid Yogatik route.
              </p>
              <div className="not-found-actions">
                <button
                  className="hero-btn primary"
                  onClick={() => {
                    try {
                      if (window.location.protocol === 'file:') {
                        window.history.pushState(null, '', window.location.pathname)
                      } else {
                        window.history.pushState(null, '', '/')
                      }
                    } catch {}
                    setNotFoundRoute(null)
                    closeDashboard()
                  }}
                >
                  Return to Chat
                </button>
                <button
                  className="hero-btn secondary"
                  onClick={() => {
                    setNotFoundRoute(null)
                    navigateDashboard('providers')
                  }}
                >
                  Open Providers &amp; Keys
                </button>
                <a
                  className="hero-btn secondary"
                  href={typeof window !== 'undefined' && window.location.protocol === 'file:' ? 'https://yogatik.web.app/tools' : '/tools'}
                  target={typeof window !== 'undefined' && window.location.protocol === 'file:' ? '_blank' : undefined}
                  rel={typeof window !== 'undefined' && window.location.protocol === 'file:' ? 'noopener noreferrer' : undefined}
                  style={{ textDecoration: 'none' }}
                >
                  Browse 177 Tools
                </a>
              </div>
            </div>
          ) : allMessages.length === 0 && !isStreamingHere && !arena ? (
            <div className="welcome">
              <div className="welcome-brand">
                <p className="welcome-kicker">Local-first assistant</p>
                <h1
                  className="welcome-title"
                  onClick={() => setShowOverviewModal(true)}
                  title="Click for App Overview & Workflow"
                >
                  <YogatikLogo size={52} />
                  <span>Yogatik</span>
                </h1>
                <p className="welcome-tagline">
                  Chat, research, and run tools on this device. History stays in your browser unless you choose to sync.
                </p>
              </div>

              {localBoot && !localBoot.ready && !localBoot.error ? (
                <div className="setup-card">
                  <Cpu size={18} />
                  <h3>Setting up AI on this device</h3>
                  <p>
                    No account, no API key, nothing sent anywhere: the model runs on your GPU.
                    One-time download of about {LOCAL_MODELS[DEFAULT_LOCAL_MODEL]?.size || '350 MB'},
                    cached by your browser — later visits start instantly and work offline.
                  </p>
                  <div className="local-progress">
                    <div className="local-bar">
                      <div className="local-bar-fill" style={{ width: `${Math.round((localBoot.progress || 0) * 100)}%` }} />
                    </div>
                    <span className="local-progress-text">
                      {Math.round((localBoot.progress || 0) * 100)}% — {localBoot.text || 'Working…'}
                    </span>
                  </div>
                  <div className="setup-actions">
                    <button className="small-btn" onClick={() => { setSidebarOpen(true); navigateDashboard('providers') }}>
                      I have an API key instead
                    </button>
                  </div>
                </div>
              ) : !models[provider]?.available ? (
                <div className="first-action-hero">
                  <h2>Choose a provider or run locally</h2>
                  <p className="first-action-desc">
                    Connect an AI provider or run private models offline on this device to start chatting.
                  </p>

                  <div className="first-action-grid">
                    <div className="first-action-card">
                      <div>
                        <div className="first-action-card-header">
                          <div className="first-action-icon"><Cloud size={22} /></div>
                          <div>
                            <h3>Connect an AI Provider</h3>
                            <span className="first-action-badge">Cloud AI</span>
                          </div>
                        </div>
                        <p>
                          Bring your API key from Google Gemini, Groq, NVIDIA, OpenRouter, OpenAI, or Anthropic.
                        </p>
                      </div>
                      <div className="first-action-btns">
                        <button
                          className="hero-btn primary"
                          onClick={() => { setSidebarOpen(true); navigateDashboard('providers') }}
                        >
                          <Key size={15} /> Choose Provider &amp; Enter Key
                        </button>
                        <a
                          className="first-action-link"
                          href="https://build.nvidia.com"
                          target="_blank"
                          rel="noopener"
                        >
                          Get a free NVIDIA key &rarr;
                        </a>
                      </div>
                    </div>

                    <div className="first-action-card">
                      <div>
                        <div className="first-action-card-header">
                          <div className="first-action-icon"><Cpu size={22} /></div>
                          <div>
                            <h3>Run Locally on Device</h3>
                            <span className="first-action-badge accent">100% Offline</span>
                          </div>
                        </div>
                        <p>
                          Run private models directly on your GPU via in-browser WebGPU, or connect local Ollama / LM Studio.
                        </p>
                      </div>
                      <div className="first-action-btns">
                        <button
                          className="hero-btn accent"
                          onClick={() => {
                            setProvider('nvidia')
                            setSidebarOpen(true)
                            navigateDashboard('providers')
                          }}
                        >
                          <Sparkles size={15} /> Connect NVIDIA / Online LLMs
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="welcome-privacy-banner">
                    <div className="welcome-privacy-header">
                      <ShieldCheck size={16} />
                      <span>Privacy &amp; Data Transparency</span>
                    </div>
                    <p>
                      Conversations, files, and keys stay in your browser&apos;s local storage by default. Direct connections call your chosen AI provider or local offline engine. For providers that restrict browser CORS (such as NVIDIA), requests route through our transparent developer proxy. Optional encrypted multi-device backup uses Firebase if you choose to sign in.
                    </p>
                  </div>

                  <div className="welcome-secondary-section">
                    <span className="welcome-secondary-title">Explore Features &amp; Catalogue</span>
                    <div className="hero-buttons">
                      <button className="hero-btn secondary" onClick={() => setShowDemoModal(true)}>
                        <PlayCircle size={15} /> Quick Demo
                      </button>
                      <button className="hero-btn secondary" onClick={() => setShowAllTools(v => !v)}>
                        <Wrench size={15} /> {showAllTools ? 'Hide Tools' : '177 Built-in Tools'}
                      </button>
                      <button className="hero-btn secondary" onClick={() => setShowDomainHub(true)}>
                        <Globe size={15} /> Social Hub
                      </button>
                      <button className="hero-btn secondary" onClick={handleOpenFeatureCenter}>
                        <Sparkles size={15} /> Feature Center
                      </button>
                      <button className="hero-btn secondary" onClick={installed ? handleShare : () => setShowDownloadModal(true)}>
                        {installed ? <><Share2 size={15} /> Share</> : <><Download size={15} /> Desktop App</>}
                      </button>
                    </div>
                    {showAllTools && (
                      <div className="tool-badges" style={{ marginTop: 12 }}>
                        {heroTools.map(([name, Icon]) => (
                          <span key={name} className="tool-badge"><Icon size={14} /> {name.replace(/_/g, ' ')}</span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  <div className="hero-buttons">
                    <button
                      className="hero-btn primary"
                      onClick={() => setShowDemoModal(true)}
                    >
                      <PlayCircle size={16} /> Take a Quick Demo
                    </button>
                    <button
                      className="hero-btn accent"
                      onClick={() => setShowDomainHub(true)}
                      title="Explore YouTube, X, Instagram, TikTok, LinkedIn, Naukri & Indeed"
                    >
                      <Globe size={16} /> Social &amp; Domain Hub
                    </button>
                    <button
                      className="hero-btn secondary"
                      onClick={handleOpenFeatureCenter}
                      title="Open Feature Center"
                    >
                      <Sparkles size={16} /> Feature Center
                    </button>
                    <button
                      className="hero-btn secondary"
                      onClick={installed ? handleShare : () => setShowDownloadModal(true)}
                      title={installed ? 'Share Yogatik with someone' : 'Install Yogatik as an app'}
                    >
                      {installed
                        ? <><Share2 size={16} /> Share Yogatik</>
                        : <><Download size={16} /> Install App</>}
                    </button>
                  </div>
                  <div className="tool-badges">
                    {heroTools.map(([name, Icon]) => (
                      <span key={name} className="tool-badge"><Icon size={14} /> {name.replace(/_/g, ' ')}</span>
                    ))}
                    {hiddenToolCount > 0 && (
                      <button
                        type="button"
                        className="tool-badge tool-badge-more"
                        onClick={() => setShowAllTools(v => !v)}
                        aria-expanded={showAllTools}
                      >
                        {showAllTools ? 'Show fewer' : `+${hiddenToolCount} more tools`}
                      </button>
                    )}
                  </div>
                  {!user && <p className="welcome-hint">Sign in to save your chat history across sessions.</p>}
                  <React.Suspense fallback={null}>
                    <StarterCards onSelectPrompt={(prompt) => {
                      setInput(prompt)
                      inputRef.current = prompt
                      setTimeout(() => {
                        autoResize()
                        textareaRef.current?.focus()
                      }, 0)
                    }} />
                  </React.Suspense>
                  <div className="suggestions" hidden={!features.suggestions}>
                    {SUGGESTIONS.map((s, i) => {
                      const text = typeof s === 'string' ? s : (s.prompt || s.label)
                      const label = typeof s === 'string' ? s : s.label
                      const category = typeof s === 'object' ? s.category : null
                      return (
                        <div key={i} className="suggestion" onClick={() => sendRef.current?.(text)} title={text}>
                          {category && <span className="suggestion-category">{category}</span>}
                          <span className="suggestion-text">{label}</span>
                        </div>
                      )
                    })}
                  </div>
                </>
              )}
            </div>
          ) : (
            <>
              {hiddenCount > 0 && (
                <button className="load-earlier" onClick={() => setVisibleCount(v => v + WINDOW_STEP)}>
                  Load {Math.min(hiddenCount, WINDOW_STEP)} earlier message{Math.min(hiddenCount, WINDOW_STEP) === 1 ? '' : 's'}
                  <span className="load-earlier-count"> · {hiddenCount} hidden</span>
                </button>
              )}
              {(() => {
                let lastUserIdx = -1
                for (let idx = allMessages.length - 1; idx >= 0; idx--) {
                  if (allMessages[idx]?.role === 'user') { lastUserIdx = idx; break }
                }
                return shownMessages.map((m, i) => {
                  const absolute = i + (allMessages.length - shownMessages.length)
                  const isLastAssistant = absolute === allMessages.length - 1 && m.role === 'assistant'
                  const isLastUser = absolute === lastUserIdx && m.role === 'user'
                  const msgKey = m.id || m.clientId || (m.createdAt ? `${m.role}-${m.createdAt}-${absolute}` : `msg-${absolute}`)
                  return (
                    <MessageBubble key={msgKey} msg={m} showToolCards={features.toolCards}
                      onTTS={handleTTS}
                      onOpenArtifact={handleOpenArtifact}
                      onRegenerate={isLastAssistant && !isStreamingHere ? regenerate : undefined}
                      onContinue={isLastAssistant && !isStreamingHere ? continueTurn : undefined}
                      onEdit={isLastUser && !isStreamingHere ? (text) => editAndResend(absolute, text) : undefined}
                    onRetry={m.error && !isStreamingHere ? regenerate : undefined}
                    onResume={m.error && m.checkpoint && !isStreamingHere ? () => resumeTurn(m) : undefined}
                    onOpenSettings={handleOpenSettings}
                    onAutoPick={handleAutoPick}
                    onLoadLocalModel={handleLoadLocalModel}
                    onViewChanges={changes => {
                      const journalIds = (changes || []).flatMap(change => change.journalIds || [])
                      setWorkspaceChangesRequest(value => ({ token: (value?.token ?? 0) + 1, journalIds }))
                      setShowWorkspace(true)
                    }} />
                  )
                })
              })()}
              {/* Show pending tool results while streaming */}
              {features.toolCards && isStreamingHere && Object.keys(pendingToolResults).length > 0 && (
                <div className="message assistant">
                  <div className="tool-results">
                    {Object.entries(pendingToolResults).map(([tool, result]) => (
                      <ToolResultCard key={tool} tool={tool} result={result} />
                    ))}
                  </div>
                </div>
              )}
              {isStreamingHere && hasStreamHere && (() => {
                const { provider: useProvider = provider, model: useModel = model } = conv || {}
                return (
                <div className="message assistant">
                  <div className="message-role">
                    <span className="message-who">Yogatik</span>
                    {(useModel || useProvider) && (
                      <span className="msg-model-badge" title={`Generating with ${useProvider ? `${useProvider} (${useModel || 'default'})` : useModel}`}>
                        {useProvider && useModel ? `${useProvider} / ${useModel}` : (useModel || useProvider)}
                      </span>
                    )}
                  </div>
                  {activeTools.length > 0 && (
                    <div className="tools-used" style={{ marginTop: 4 }}>
                      {activeTools.map(t => {
                        const Icon = TOOL_ICONS[t] || Wrench
                        return <span key={t} className="tool-chip active"><Icon size={10} /> {t}</span>
                      })}
                    </div>
                  )}
                  {((traceMapRef.current[activeClientId] || []).length > 0) && (
                    <details className="activity-trace" style={{ marginTop: 4 }}>
                      <summary>Steps, thoughts & actions taken ({(traceMapRef.current[activeClientId] || []).length} step{(traceMapRef.current[activeClientId] || []).length === 1 ? '' : 's'})</summary>
                      <ol>
                        {(traceMapRef.current[activeClientId] || []).map((s, i) => {
                          const Icon = TOOL_ICONS[s.tool] || Wrench
                          const arg = s.args && Object.keys(s.args).length
                            ? JSON.stringify(s.args).replace(/^{|}$/g, '').slice(0, 180)
                            : ''
                          const mark = s.status === 'error' ? '✕ Failed' : s.status === 'done' ? '✓ Completed' : '… In progress'
                          return (
                            <li key={i} className={`trace-step trace-${s.status}`}>
                              <Icon size={11} /> <span className="trace-tool">Step {i + 1}: Executed {s.tool}</span>
                              {arg && <div className="trace-args" style={{ fontSize: '10.5px', opacity: 0.85, marginTop: '2px' }}>Input: {arg}</div>}
                              <span className="trace-mark" style={{ fontSize: '10px', marginLeft: 'auto', fontWeight: 600 }}>{mark}</span>
                            </li>
                          )
                        })}
                      </ol>
                    </details>
                  )}
                  <StreamingMessage
                    key={activeClientId}
                    ref={streamViewRef}
                    bare
                    initialText={streamTextRef.current[activeClientId] || ''}
                    onGrow={followStream}
                    onActionClick={(chip) => {
                      const p = chip.prompt || chip.label
                      if (p) {
                        setInput(p)
                        sendRef.current?.(p)
                      }
                    }}
                  />
                </div>
                )
              })()}
              {isStreamingHere && !hasStreamHere && (() => {
                const { provider: useProvider = provider, model: useModel = model } = conv || {}
                // Build a friendly display name: prefer the real model ID, then provider name.
                const modelLabel = useModel
                  ? `${models[useProvider]?.name || useProvider} · ${String(useModel).split('/').pop()}`
                  : models[useProvider]?.name || useProvider
                return (
                  <div className="message assistant">
                    <div className="message-role">
                      <span className="message-who">Yogatik</span>
                      <span className="msg-model-badge" title={`Running: ${useProvider} / ${useModel || 'default'}`}>
                        {modelLabel}
                      </span>
                    </div>
                    {statusText && (
                      <div className="status-text" style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        padding: '5px 12px',
                        background: 'linear-gradient(135deg, rgba(255, 107, 53, 0.12), rgba(168, 85, 247, 0.12))',
                        border: '1px solid rgba(255, 107, 53, 0.25)',
                        borderRadius: '20px',
                        fontSize: '12px',
                        fontWeight: 500,
                        color: 'var(--text-primary, #fff)',
                        marginBottom: '6px',
                        animation: 'fadeIn 0.25s ease'
                      }}>
                        {getStatusIcon(statusText)}
                        <span>{statusText}</span>
                      </div>
                    )}
                    {activeTools.length > 0 && (
                      <div className="active-tools">
                        {activeTools.map(t => {
                          const Icon = TOOL_ICONS[t] || Wrench
                          return <span key={t} className="tool-chip active"><Icon size={10} /> {t}</span>
                        })}
                      </div>
                    )}
                    {((traceMapRef.current[activeClientId] || []).length > 0) && (
                      <div className="live-trace-steps" style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        {(traceMapRef.current[activeClientId] || []).map((s, i) => {
                          const Icon = TOOL_ICONS[s.tool] || Wrench
                          return (
                            <span key={i} className={`tool-chip trace-chip trace-${s.status}`} title={s.tool}>
                              <Icon size={10} />
                              {' '}{s.tool}
                              {s.status === 'running' ? ' …' : s.status === 'done' ? ' ✓' : ' ✕'}
                            </span>
                          )
                        })}
                      </div>
                    )}
                    <div className="typing" style={{ marginTop: '4px' }}><span /><span /><span /></div>
                  </div>
                )
              })()}
              {arena && (
                <div className="arena-wrap">
                  <button className="small-btn arena-close" onClick={() => setArena(null)}
                    aria-label="Close comparison">
                    <X size={12} /> Close comparison
                  </button>
                  <React.Suspense fallback={null}>
                    <ArenaView arenaData={arena} onOpenArtifact={setActiveArtifact} onPickResponse={handlePickCompareResponse} onRetry={retryCompareSide} />
                  </React.Suspense>
                </div>
              )}
            </>
          )}
          <div ref={messagesEnd} />
          {!atBottom && (
            <button className="scroll-bottom" onClick={() => scrollToBottom()} aria-label="Scroll to latest">
              <ChevronDown size={14} /> {isStreamingHere ? 'Streaming…' : 'Latest'}
            </button>
          )}
        </div>

        {checkin && (
          <div className="checkin-chip" role="note">
            <button
              className="checkin-text"
              title="Start this check-in"
              onClick={() => { markCheckinShown(); const c = checkin; setCheckin(null); send(c.prompt) }}
            >
              💭 {checkin.text}
            </button>
            <button
              className="checkin-dismiss"
              aria-label="Dismiss check-in"
              title="Not now"
              onClick={() => { markCheckinShown(); setCheckin(null) }}
            >×</button>
          </div>
        )}
        <CrisisCard card={crisisCard} onDismiss={() => setCrisisCard(null)} />

        <div className={`input-area composer${dragOver ? ' drag-over' : ''}`}
          onDragOver={e => { e.preventDefault(); setDragOver(true) }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}>
          <div className="composer-top-bar">
            <div className="persona-bar-section" role="toolbar" aria-label="Persona selector" style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
              <PersonaPicker
                personas={promptTemplates}
                activePersonaId={conv?.persona || activeTemplate || 'default'}
                onSelect={(id) => setPersona(id)}
                onEdit={(persona) => {
                  setEditingPersona(persona)
                  setShowPersonaModal(true)
                }}
                onCreate={() => {
                  setEditingPersona(null)
                  setShowPersonaModal(true)
                }}
              />
            </div>
            <details className="composer-advanced-details">
              <summary>
                <Sliders size={14} aria-hidden="true" />
                <span>More settings</span>
                <span className="composer-advanced-status">
                  {docs.length > 0 ? `${docs.length} docs` : selectedLlms.length > 0 ? `${selectedLlms.length} models` : `Depth: ${thinkingEffort === 'medium' ? 'Med' : thinkingEffort.charAt(0).toUpperCase() + thinkingEffort.slice(1)}`}
                </span>
              </summary>
              <div className="composer-advanced-panel">
                <div className="composer-advanced-group">
                  <span className="composer-advanced-label">Knowledge</span>
                  <button
                    type="button"
                    className={`rag-docs-badge${docs.length === 0 ? ' empty' : ''}`}
                    title={docs.length > 0
                      ? `${docs.length} document(s) in active project local RAG index — Click to view saved location, preview passages, or delete`
                      : 'Local RAG Knowledge & Document Index — Click to view saved location or index files'}
                    onClick={() => setShowRagDocsModal(true)}
                    aria-label={docs.length > 0 ? `${docs.length} RAG documents indexed` : 'RAG index'}
                  >
                    <FileText size={13} /> {docs.length > 0 ? `${docs.length} documents` : 'Manage documents'}
                  </button>
                </div>
                <div className="composer-advanced-group">
                  <span className="composer-advanced-label">Orchestration</span>
                  <MultiLlmPicker
                    providerDefs={models}
                    providerStatus={providerStatus}
                    selectedLlms={selectedLlms}
                    onChangeSelectedLlms={value => updateChatOrchestration(conv?.clientId, { selectedLlms: value })}
                    onRefreshCatalog={refreshProviderCatalog}
                    orchestrationMode={orchestrationMode}
                    onChangeMode={value => updateChatOrchestration(conv?.clientId, { orchestrationMode: value })}
                    maxParallelModels={conv?.maxParallelModels ?? DEFAULT_MAX_PARALLEL_MODELS}
                    onChangeMaxParallelModels={value => updateChatOrchestration(conv?.clientId, { maxParallelModels: value })}
                    maxCandidates={conv?.maxCandidates ?? DEFAULT_MAX_CANDIDATE_MODELS}
                    onChangeMaxCandidates={value => updateChatOrchestration(conv?.clientId, { maxCandidates: value })}
                    adaptiveSimplePrompts={conv?.adaptiveSimplePrompts ?? false}
                    onChangeAdaptiveSimplePrompts={value => updateChatOrchestration(conv?.clientId, { adaptiveSimplePrompts: value })}
                    disabled={isStreamingHere}
                  />
                </div>
                <div className="composer-advanced-group">
                  <span className="composer-advanced-label">Response depth</span>
                  <ThinkingEffortPicker
                    compact
                    value={thinkingEffort}
                    onChange={setThinkingEffort}
                  />
                </div>
              </div>
            </details>
            <div className="composer-context-row" style={{ width: 'auto', minWidth: 0, maxWidth: '100%', margin: '0 0 0 auto', boxSizing: 'border-box', flex: '0 1 auto' }}>
              <ContextMeter
                messages={conv?.messages || []}
                systemPrompt={activeSystemPrompt}
                input={input}
                provider={conv?.provider || provider}
                model={conv?.model !== undefined ? conv.model : model}
                isStreaming={isStreamingHere}
                liveTextRef={streamTextRef}
                liveClientId={activeClientId}
                onOpenContextModal={() => setShowContextModal(true)}
                onQuickCompact={handleCompactHistory}
              />
            </div>
          </div>
          <div className="upload-area">
            {/* Active AI Provider Switcher Dropdown */}
            <ProviderPicker
              providers={models}
              activeProvider={conv?.provider || provider}
              providerStatus={providerStatus}
              onChange={(pid) => setProvider(pid)}
              onManageProviders={() => navigateDashboard('providers')}
            />

            {/* Which model answers is a per-message decision, so it belongs next
                to the message — not buried in the settings drawer. */}
            <ModelPicker
              compact
              providerId={conv?.provider || provider}
              models={models[conv?.provider || provider]?.models || []}
              value={conv?.model !== undefined ? conv.model : model}
              measured={measuredModels}
              formatLatency={formatLatency}
              disabled={!models[conv?.provider || provider]?.available}
              onRefresh={() => refreshProviderCatalog(conv?.provider || provider)}
              onChange={(m) => chooseModel(m, conv?.provider || provider)} />

            {(() => {
              const effortProvider = conv?.provider || provider
              const effortModel = (conv?.model !== undefined ? conv.model : model) || models[effortProvider]?.default_model || ''
              const effortSupported = isReasoningModelId(effortModel)
              return (
                <label className="reasoning-effort-picker" title={effortSupported
                  ? 'Reasoning effort is sent with this reasoning model.'
                  : 'Choose a reasoning-capable model to adjust its reasoning effort.'}>
                  <Sliders size={12} aria-hidden="true" />
                  <span>Depth</span>
                  <select
                    aria-label="Reasoning depth"
                    value={normalizeEffortLevel(prefs.reasoning_effort) || 'medium'}
                    disabled={!effortSupported || isStreamingHere}
                    onChange={event => updatePref('reasoning_effort', event.target.value)}
                  >
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                    <option value="xhigh">Extra high</option>
                  </select>
                  <ChevronDown size={10} className="reasoning-effort-chevron" aria-hidden="true" />
                </label>
              )
            })()}

            {/* On-device WebLLM model status and 1-click Load button */}
            {(conv?.provider || provider) === 'local' && (
              <div className="local-model-status-wrapper">
                {localBoot && !localBoot.ready && !localBoot.error ? (
                  <div className="local-model-badge loading" title={localBoot.text || 'Loading weights…'}>
                    <Cpu size={12} className="spin" />
                    <span>{Math.round((localBoot.progress || 0) * 100)}% Loading</span>
                  </div>
                ) : isLocalReady(conv?.model || model || DEFAULT_LOCAL_MODEL) ? (
                  <div className="local-model-badge ready" title="On-device WebGPU model is loaded in memory">
                    <CheckCircle2 size={12} />
                    <span>GPU Ready</span>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="local-model-load-btn"
                    title="Load on-device model weights into GPU"
                    onClick={async () => {
                      const m = conv?.model || model || DEFAULT_LOCAL_MODEL
                      setLocalBoot({ progress: 0, text: 'Starting on-device AI…' })
                      try {
                        await loadLocalModel(m, p => setLocalBoot(p))
                        setLocalBoot({ ready: true })
                        refreshModels()
                      } catch (err) {
                        setLocalBoot({ error: err.message })
                      }
                    }}
                  >
                    <Download size={12} />
                    <span>Load Model</span>
                  </button>
                )}
              </div>
            )}

            {/* Composer icon actions */}
            <div className="composer-icon-actions" role="toolbar" aria-label="Attachments and optional chat actions">
              <label className="composer-icon-action-btn upload-btn" title="Upload files or images" aria-label="Upload files">
                <Upload size={14} />
                <input type="file" hidden accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.tsv,.txt,.md,.json,.xml,.yaml,.yml,.toml,.ini,.env,.sql,.js,.jsx,.ts,.tsx,.py,.java,.c,.cpp,.h,.cs,.go,.rs,.php,.rb,.sh,.html,.css,*/*" onChange={handleUpload} />
              </label>
              {(features.compare || features.live || (!isStreamingHere && conv?.messages?.some(m => m.role === 'assistant'))) && (
                <div className="composer-extra-actions">
                  <div className="composer-extra-actions-panel" role="group" aria-label="Optional chat actions">
                  {features.compare && (
                    <button
                      type="button"
                      className={`composer-icon-action-btn ${compareMode ? 'active' : ''}`}
                      onClick={() => {
                        setCompareMode(v => {
                          const next = !v
                          if (next && (!compareModels[0] || !compareModels[1])) {
                            const avail = models[provider]?.models || []
                            const m1 = avail[0] || model || ''
                            const m2 = avail[1] || avail[0] || model || ''
                            setCompareModels([m1, m2])
                          }
                          return next
                        })
                      }}
                      title="Compare two models side-by-side"
                      aria-label="Compare models"
                    >
                      <GitCompare size={14} />
                    </button>
                  )}

                  {features.live && (
                    <button
                      type="button"
                      className="composer-icon-action-btn live-start"
                      onClick={startLive}
                      title="Talk face to face — live voice and video"
                      aria-label="Live face to face"
                    >
                      <Radio size={14} />
                    </button>
                  )}

                  {!isStreamingHere && conv?.messages?.some(m => m.role === 'assistant') && (
                    <>
                      <button
                        type="button"
                        className="composer-icon-action-btn btn-continue"
                        onClick={continueTurn}
                        title="Continue from where the model stopped and execute remaining steps"
                        aria-label="Continue last response"
                      >
                        <Play size={14} />
                      </button>
                      <button
                        type="button"
                        className="composer-icon-action-btn"
                        onClick={regenerate}
                        title="Regenerate last response"
                        aria-label="Regenerate last response"
                      >
                        <RefreshCw size={14} />
                      </button>
                    </>
                  )}
                  </div>
                </div>
              )}
            </div>
            <div className="composer-actions-row" role="toolbar" aria-label="Message actions">
            {input.trim().length >= 3 && !isStreamingHere && (
              <button
                type="button"
                className={`enhance-prompt-btn ${isEnhancing ? 'enhancing' : ''}`}
                onClick={handleEnhancePrompt}
                title="Enhance prompt with clear structure and constraints"
                aria-label="Enhance prompt"
                disabled={isEnhancing}
                style={{
                  background: 'transparent',
                  color: isEnhancing ? 'var(--accent-color, #ff6b35)' : 'var(--text-secondary, #a6adc8)',
                  border: 'none', borderRadius: '50%', padding: '6px', cursor: 'pointer',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  marginRight: 4, transition: 'all 0.2s ease',
                  opacity: isEnhancing ? 0.6 : 1,
                }}
              >
                <Sparkles size={16} />
              </button>
            )}
            {/* ── Permission Mode Selector ──────────────────────────────── */}
            <div ref={permModeRef} style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
              {showPermModeMenu && (
                <div className="perm-mode-popover" role="menu">
                  <div className="perm-mode-header">Local Permissions</div>
                  {(() => {
                    const PERM_MODES = [
                      { id: 'review', label: 'Request Review', desc: 'Every command requires approval.', Icon: ShieldAlert },
                      { id: 'default', label: 'Default', desc: 'Ask before sensitive operations.', Icon: Shield },
                      { id: 'auto', label: 'Auto', desc: 'Automatically decide if commands run.', Icon: Shield },
                      { id: 'turbo', label: 'Turbo', desc: 'Run all commands without restrictions.', Icon: ShieldOff },
                    ]
                    return PERM_MODES.map(({ id, label, desc, Icon }) => (
                      <button
                        type="button"
                        key={id}
                        role="menuitem"
                        className={`perm-mode-item${permissionMode === id ? ' active' : ''}`}
                        onClick={() => setPermissionMode(id)}
                      >
                        <Icon size={16} className="perm-mode-icon" />
                        <span className="perm-mode-text">
                          <span className="perm-mode-label">{label}{id === 'turbo' && <span className="perm-mode-badge">Default</span>}</span>
                          <span className="perm-mode-desc">{desc}</span>
                        </span>
                        {permissionMode === id && <span className="perm-mode-check">✓</span>}
                      </button>
                    ))
                  })()}
                </div>
              )}
              <button
                type="button"
                className={`perm-mode-btn perm-mode-btn--${permissionMode}`}
                onClick={() => setShowPermModeMenu(v => !v)}
                title={`Permission mode: ${permissionMode}`}
                aria-label="Permission mode"
                aria-haspopup="true"
                aria-expanded={showPermModeMenu}
              >
                {permissionMode === 'turbo' ? <ShieldOff size={14} /> : permissionMode === 'review' ? <ShieldAlert size={14} /> : <Shield size={14} />}
                <span className="perm-mode-btn-label">{permissionMode.charAt(0).toUpperCase() + permissionMode.slice(1)}</span>
                <ChevronDown size={11} className={`perm-mode-chevron${showPermModeMenu ? ' open' : ''}`} />
              </button>
            </div>
            {input.trim() && !isStreamingHere && (
              <button
                type="button"
                className="icon-btn"
                title="Stash current prompt draft onto shelf"
                aria-label="Stash prompt"
                onClick={() => {
                  const key = activeClientId || '__default__'
                  const next = stashPrompt(key, input)
                  setPromptStashes(next)
                  setInput('')
                  inputRef.current = ''
                  if (textareaRef.current) textareaRef.current.style.height = 'auto'
                  showToast('Stashed prompt onto draft shelf')
                }}
                style={{ padding: '4px 6px', opacity: 0.75 }}
              >
                <Archive size={14} />
              </button>
            )}
            <VoiceDictationButton
              disabled={isStreamingHere}
              onTranscript={(spokenText) => {
                setInput(spokenText)
                inputRef.current = spokenText
                setTimeout(() => {
                  autoResize()
                  textareaRef.current?.focus()
                }, 50)
              }}
            />
            {isStreamingHere ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <button
                  type="button"
                  className="small-btn"
                  onClick={() => setFollowUpMode(m => (m === 'queue' ? 'steer' : 'queue'))}
                  title={`Follow-up behavior: ${followUpMode === 'steer' ? 'Steer (interrupt & redirect immediately)' : 'Queue (wait for turn finish)'}. Ctrl+Enter inverts.`}
                  style={{ padding: '5px 8px', fontSize: '11px', opacity: 0.9 }}
                >
                  {followUpMode === 'steer' ? '⚡ Steer' : '⏳ Queue'}
                </button>
                {(input.trim() || attachedFile || attachedImage || contextChips.length > 0) && (
                  <button
                    type="button"
                    className="send-btn queue-btn"
                    aria-label={followUpMode === 'steer' ? 'Steer agent' : 'Queue message'}
                    onClick={() => sendRef.current?.()}
                    title={followUpMode === 'steer' ? 'Interrupt & steer immediately' : 'Queue message to send automatically after current reply'}
                    style={{
                      background: followUpMode === 'steer' ? '#0284c7' : 'var(--accent-color, #ff6b35)',
                      color: '#fff',
                      borderRadius: '8px',
                      padding: '6px 12px',
                      fontSize: '12px',
                      fontWeight: 600,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      border: 'none',
                      cursor: 'pointer',
                      boxShadow: '0 2px 8px rgba(255, 107, 53, 0.3)',
                    }}
                  >
                    <ListPlus size={15} /> {followUpMode === 'steer' ? 'Steer' : 'Queue'}
                  </button>
                )}
                <button
                  type="button"
                  className="stop-btn"
                  aria-label="Stop generating"
                  onClick={handleStop}
                  title="Stop generating"
                >
                  <Square size={13} fill="currentColor" /> Stop
                </button>
              </div>
            ) : (
              <button
                className="send-btn composer-send-btn"
                aria-label="Send message"
                title="Send message · Enter"
                onClick={() => sendRef.current?.()}
                disabled={!input.trim() && !attachedFile && !attachedImage && !contextChips.length}
              >
                <Send size={18} />
                <span className="composer-send-label">Send</span>
              </button>
            )}
            </div>
          </div>
          {compareMode && (
            <div className="compare-bar">
              <select value={compareModels[0]} onChange={e => setCompareModels([e.target.value, compareModels[1]])} aria-label="Model A">
                <option value="">Model A…</option>
                {(models[provider]?.models || []).map(m => <option key={m} value={m}>{m}</option>)}
              </select>
              <select value={compareModels[1]} onChange={e => setCompareModels([compareModels[0], e.target.value])} aria-label="Model B">
                <option value="">Model B…</option>
                {(models[provider]?.models || []).map(m => <option key={m} value={m}>{m}</option>)}
              </select>
              <button className="small-btn btn-primary" onClick={() => runCompare()} disabled={comparing || !input.trim()}>
                {comparing ? 'Running…' : 'Run both'}
              </button>
            </div>
          )}
          {desktopUpdate && !desktopBannerDismissed && (desktopUpdate.status === 'downloading' || desktopUpdate.status === 'downloaded') && (
            <div className="update-banner" role="status">
              <RefreshCw size={12} className={desktopUpdate.status === 'downloading' ? 'spin' : ''} />
              {desktopUpdate.status === 'downloaded' ? (
                <>
                  <span>
                    Update {desktopUpdate.version ? `v${desktopUpdate.version} ` : ''}ready.
                  </span>
                  <button
                    className="small-btn btn-primary"
                    onClick={() => {
                      setShowDesktopUpdateModal(true)
                      window.__YOGATIK_UPDATER__?.install?.()
                    }}
                  >
                    Restart
                  </button>
                  <button
                    className="icon-btn"
                    onClick={() => {
                      dismissedDesktopUpdateRef.current = desktopUpdate.version || '__downloaded__'
                      setDesktopBannerDismissed(true)
                    }}
                    aria-label="Dismiss update notice"
                  >
                    <X size={12} />
                  </button>
                </>
              ) : (
                <>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    Downloading {desktopUpdate.version ? `v${desktopUpdate.version}` : 'update'} · {Math.round(Number(desktopUpdate.percent) || 0)}%
                  </span>
                  <button className="small-btn" onClick={() => setShowDesktopUpdateModal(true)}>
                    Details
                  </button>
                </>
              )}
            </div>
          )}
          {updateReady && (
            <div className="update-banner" role="status">
              <RefreshCw size={12} /> A new version is ready.
              <button className="small-btn" onClick={() => { const apply = updateReady; setUpdateReady(null); apply() }}>
                Reload
              </button>
              <button className="icon-btn" onClick={() => setUpdateReady(null)} aria-label="Dismiss update notice">
                <X size={12} />
              </button>
            </div>
          )}
          {!online && (
            <div className="offline-banner" role="status" style={
              (provider === 'ollama' || provider === 'local' || models[provider]?.is_ollama || models[provider]?.is_local)
                ? { background: 'rgba(34, 197, 94, 0.15)', color: '#22c55e', border: '1px solid rgba(34, 197, 94, 0.3)' }
                : {}
            }>
              {(provider === 'ollama' || provider === 'local' || models[provider]?.is_ollama || models[provider]?.is_local) ? (
                <>
                  <Zap size={12} /> Offline Mode Active — Local models &amp; Ollama run 100% offline on this machine.
                </>
              ) : (
                <>
                  <AlertTriangle size={12} /> Offline — Switch to Ollama (local) or On-device model to chat offline.
                </>
              )}
            </div>
          )}
          {attachedFile && (
            <div className="attached-file">
              <span className="attached-name">📎 {attachedFile.name}</span>
              <button className="icon-btn" onClick={() => setAttachedFile(null)} title="Remove"><X size={12} /></button>
            </div>
          )}
          {attachedImage && (() => {
            const visionCandidate = modelSees === false ? (providerModels || []).find(m => looksVisionCapable(m)) : null
            return (
              <div className="attached-file attached-image">
                <img src={attachedImage.thumb} alt={attachedImage.name} className="attach-thumb" />
                <span className="attached-name">
                  {attachedImage.name}
                  <em>{attachedImage.width}×{attachedImage.height}{modelSees === false ? ' — read on-device (text model active)' : ''}</em>
                </span>
                {visionCandidate && (
                  <button
                    type="button"
                    className="small-btn btn-vision-switch"
                    onClick={() => chooseModel(visionCandidate)}
                    title={`Switch to ${visionCandidate} for full native vision`}
                    style={{
                      fontSize: '11px', padding: '3px 8px', marginLeft: 'auto', marginRight: '6px',
                      background: 'var(--accent-color, #ff6b35)', color: '#fff', border: 'none',
                      borderRadius: '5px', cursor: 'pointer', fontWeight: 600, display: 'inline-flex',
                      alignItems: 'center', gap: '4px', whiteSpace: 'nowrap',
                    }}
                  >
                    <Sparkles size={11} /> Switch to {typeof visionCandidate === 'string' ? visionCandidate.split('/').pop() : (visionCandidate?.name || visionCandidate?.id || 'vision model')}
                  </button>
                )}
                <button className="icon-btn" onClick={() => setAttachedImage(null)} title="Remove image" aria-label="Remove image"><X size={12} /></button>
              </div>
            )
          })()}
          {/* Composer Context Chips (diff review comments, picked browser elements, window SnapShots) */}
          {contextChips.length > 0 && (
            <div style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '6px',
              width: '100%',
              maxWidth: 'var(--chat-max-width)',
              margin: '0 auto 6px',
              boxSizing: 'border-box',
            }}>
              {contextChips.map((chip) => (
                <div
                  key={chip.id}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '4px 10px',
                    borderRadius: '999px',
                    fontSize: '11.5px',
                    background: 'rgba(56, 189, 248, 0.14)',
                    border: '1px solid rgba(56, 189, 248, 0.35)',
                    color: '#7dd3fc',
                    maxWidth: '100%',
                  }}
                  title={chip.comment || chip.snippet || chip.label}
                >
                  <GitBranch size={11} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 260 }}>
                    {chip.label}{chip.comment ? `: "${chip.comment.slice(0, 36)}"` : ''}
                  </span>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Remove ${chip.label}`}
                    onClick={() => setContextChips(prev => prev.filter(c => c.id !== chip.id))}
                    style={{ padding: 0 }}
                  >
                    <X size={11} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {/* Prompt Stash Shelf */}
          {(() => {
            const chatKey = activeClientId || '__default__'
            const stashes = listPromptStashes(chatKey)
            if (!stashes.length) return null
            return (
              <div style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: '6px',
                width: '100%',
                maxWidth: 'var(--chat-max-width)',
                margin: '0 auto 6px',
                boxSizing: 'border-box',
              }}>
                {stashes.slice(0, 4).map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    className="small-btn"
                    title={`Restore stashed prompt: ${st.text}`}
                    onClick={() => {
                      const popped = popPromptStash(chatKey, st.id)
                      setPromptStashes(popped.stashes)
                      if (popped.item?.text) {
                        setInput(popped.item.text)
                        inputRef.current = popped.item.text
                        setTimeout(() => { autoResize(); textareaRef.current?.focus() }, 20)
                      }
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      fontSize: '11px',
                      padding: '3px 9px',
                      background: 'rgba(168, 85, 247, 0.14)',
                      border: '1px solid rgba(168, 85, 247, 0.35)',
                      color: '#d8b4fe',
                      borderRadius: '999px',
                    }}
                  >
                    <Archive size={11} />
                    <span style={{ maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      Stash: {st.label}
                    </span>
                  </button>
                ))}
              </div>
            )
          })()}
          {/* Queued Prompts Banner */}
          {(() => {
            const currentQueue = queuedMessagesMap[activeClientId] || []
            if (!currentQueue.length) return null
            return (
              <div className="queued-messages-container" style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
                marginBottom: '8px',
                width: '100%',
                maxWidth: 'var(--chat-max-width)',
                margin: '0 auto 8px',
                boxSizing: 'border-box'
              }}>
                {currentQueue.map((item, qIdx) => (
                  <div
                    key={item.timestamp || qIdx}
                    className="queued-message-pill"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      background: 'rgba(255, 107, 53, 0.12)',
                      border: '1px solid rgba(255, 107, 53, 0.3)',
                      borderRadius: '8px',
                      padding: '6px 12px',
                      fontSize: '12px',
                      color: 'var(--text-primary, #fff)',
                      animation: 'fadeIn 0.2s ease',
                      gap: '8px'
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flex: 1 }}>
                      <Clock size={13} style={{ color: 'var(--accent-color, #ff6b35)', flexShrink: 0 }} />
                      <span style={{ fontWeight: 600, color: 'var(--accent-color, #ff6b35)', flexShrink: 0 }}>
                        {qIdx === 0 ? 'Next in Queue' : `Queued #${qIdx + 1}`}:
                      </span>
                      <span style={{
                        opacity: 0.9,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        fontStyle: 'italic'
                      }}>
                        "{item.text || (item.attachedFile ? `📎 ${item.attachedFile.name}` : 'Image prompt')}"
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
                      <button
                        type="button"
                        className="icon-btn"
                        title="Edit queued prompt"
                        aria-label="Edit queued prompt"
                        onClick={() => handleRestoreQueued(qIdx)}
                        style={{ padding: '3px 6px', fontSize: '11px', height: 'auto', display: 'flex', alignItems: 'center', gap: '2px' }}
                      >
                        <Edit2 size={12} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        title="Cancel queued prompt"
                        aria-label="Cancel queued prompt"
                        onClick={() => handleRemoveQueued(qIdx)}
                        style={{ padding: '3px 6px', fontSize: '11px', height: 'auto', color: '#f87171', display: 'flex', alignItems: 'center' }}
                      >
                        <X size={12} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )
          })()}
          {smartRouteSuggestion && (
            <div className="smart-route-banner" style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              padding: '6px 12px',
              marginBottom: '6px',
              maxWidth: 'var(--chat-max-width)',
              margin: '0 auto 6px',
              width: '100%',
              boxSizing: 'border-box',
              background: 'rgba(56, 189, 248, 0.08)',
              border: '1px solid rgba(56, 189, 248, 0.25)',
              borderRadius: '8px',
              fontSize: '11px',
              color: '#38bdf8',
            }}>
              <Sparkles size={13} style={{ flexShrink: 0, color: '#38bdf8' }} />
              <span style={{ flex: 1 }}>
                {smartRouteSuggestion.intent === 'code' && '💻 Coding prompt detected:'}
                {smartRouteSuggestion.intent === 'reasoning' && '🧠 Complex reasoning prompt detected:'}
                {smartRouteSuggestion.intent === 'speed' && '⚡ Quick query detected:'}
                {smartRouteSuggestion.intent === 'vision' && '👁️ Visual query detected:'}
                {' '}Switch to <strong>{smartRouteSuggestion.recommended.label}</strong> for optimal results.
              </span>
              <button
                type="button"
                className="small-btn"
                onClick={() => applySmartRoute(smartRouteSuggestion)}
                style={{
                  padding: '3px 8px',
                  fontSize: '10.5px',
                  background: '#0284c7',
                  color: '#fff',
                  border: 'none',
                  borderRadius: '5px',
                  cursor: 'pointer',
                  fontWeight: 600,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px',
                  whiteSpace: 'nowrap',
                }}
              >
                <Zap size={10} /> Switch Model
              </button>
            </div>
          )}

          <div className="input-wrapper" style={{ position: 'relative' }}>
            {showSlashMenu && (
              <React.Suspense fallback={null}>
                <SlashCommandsMenu
                  filter={input}
                  selectedIndex={slashMenuIndex}
                  onSelect={handleSlashCommandSelect}
                  onClose={() => setShowSlashMenu(false)}
                />
              </React.Suspense>
            )}
            {showMentionMenu && (
              <React.Suspense fallback={null}>
                <ContextMentionMenu
                  query={mentionQuery}
                  docs={docs}
                  onSelect={handleMentionSelect}
                  onClose={() => setShowMentionMenu(false)}
                />
              </React.Suspense>
            )}
            {localBoot && !localBoot.ready && !localBoot.error && (
              <div className="local-active-progress-banner">
                <div className="local-active-progress-info">
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Cpu size={13} className="spin" />
                    <strong>On-device AI:</strong> {localBoot.text || 'Downloading model weights…'}
                  </span>
                  <span style={{ fontWeight: 600 }}>{Math.round((localBoot.progress || 0) * 100)}%</span>
                </div>
                <div className="local-bar" style={{ height: 4, background: 'rgba(255,255,255,0.1)', borderRadius: 2, overflow: 'hidden', marginTop: 4 }}>
                  <div className="local-bar-fill" style={{ width: `${Math.round((localBoot.progress || 0) * 100)}%`, height: '100%', background: 'var(--accent, #f59e0b)', transition: 'width 0.2s' }} />
                </div>
              </div>
            )}
            <textarea ref={textareaRef} aria-label="Message" value={input}
              className="composer-textarea"
              onChange={e => {
                const val = e.target.value
                setInput(val)
                inputRef.current = val
                autoResize()
                if (val.startsWith('/')) {
                  setShowSlashMenu(true)
                } else if (showSlashMenu) {
                  setShowSlashMenu(false)
                }
                const lastAt = val.lastIndexOf('@')
                if (lastAt !== -1 && (lastAt === 0 || /\s/.test(val[lastAt - 1])) && !/\s/.test(val.slice(lastAt))) {
                  setShowMentionMenu(true)
                  setMentionQuery(val.slice(lastAt))
                } else if (showMentionMenu) {
                  setShowMentionMenu(false)
                }
              }}
              onKeyDown={handleKeyDown} onPaste={handlePaste}
              data-gramm="false" data-gramm_editor="false" data-enable-grammarly="false"
              placeholder={attachedImage
                ? 'Ask about this image… (or just send)'
                : attachedFile ? `Describe what to do with ${attachedFile.name}...`
              : (isStreamingHere
                ? (followUpMode === 'steer' ? 'Type a follow-up… it will redirect the current run' : 'Type a follow-up… it will queue automatically')
                : 'Message Yogatik… use / for commands; paste or drop an image or file')} rows={1}
              aria-describedby="composer-keyboard-hint" />
          </div>

          {/* [tv-voice] Hands-free input for the 10-foot UI. Spoken utterances
              are committed through the SAME composer + send() path a typed
              message takes: set the composer text, then send with explicit
              text so no stale input closure is trusted. */}
          <TvVoiceOverlay
            features={features}
            onCommit={(text) => {
              const t = String(text || '').trim()
              if (!t) return
              setInput(t)
              inputRef.current = t
              sendRef.current?.(t)
            }}
          />

          <div className="composer-footer">
            <span className="disclaimer">
              AI can make mistakes — please check important responses.
            </span>
            <a className="feedback-link" href={`mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent('Yogatik feedback')}`}>
              Feedback
            </a>
          </div>
        </div>
      </main>

      <React.Suspense fallback={null}>
      {showProviderModal && <ProviderModal
        onClose={() => { setShowProviderModal(false); setEditingProvider(null) }}
        onSaved={() => { refreshModels(); setEditingProvider(null) }}
        editProvider={editingProvider ? { id: editingProvider, ...models[editingProvider] } : null}
      />}
      {showSettingsModal && (
        <SettingsModal
          initialTab={settingsModalTab}
          onClose={() => setShowSettingsModal(false)}
          providersData={models}
          keyInfo={keyInfo}
          activeProvider={conv?.provider || provider}
          activeModel={conv?.model !== undefined ? conv.model : model}
          onSelectProvider={(pid) => setProvider(pid)}
          onSelectModel={(m, pid) => chooseModel(m, pid)}
          onProviderSaved={() => { refreshModels(); refreshKeys(); loadConversations() }}
          temperature={conv?.temperature !== undefined ? conv.temperature : (temperature ?? 1.0)}
          onTemperatureChange={(t) => setTemperature(t)}
          autoRoute={autoRoute}
          onAutoRouteToggle={(v) => setAutoRoute(v)}
          fallback={fallback}
          onFallbackToggle={(v) => setFallback(v)}
          webSearch={conv?.webSearch !== undefined ? conv.webSearch : (webSearch ?? true)}
          onWebSearchToggle={(v) => setWebSearch(v)}
          toolsEnabled={conv?.tools !== undefined ? conv.tools : (tools ?? true)}
          onToolsToggle={(v) => setToolsEnabled(v)}
          toolPrefs={toolPrefs}
          onToolPrefChange={(name, en) => toggleTool(name, en)}
          prefs={prefs}
          onPrefChange={(k, v) => updatePref(k, v)}
          theme={theme}
          onThemeChange={handleSetTheme}
          user={user}
          onSignIn={requestSignIn}
        />
      )}
      {showDeepResearch && (
        <DeepResearch
          onClose={() => setShowDeepResearch(false)}
          onResearchComplete={() => { setShowDeepResearch(false); }}
        />
      )}
      {showReasoningMode && (
        <ReasoningMode
          onClose={() => setShowReasoningMode(false)}
        />
      )}
      {showCustomBotBuilder && (
        <CustomBotBuilder
          onClose={() => setShowCustomBotBuilder(false)}
          onBotCreated={() => { setShowCustomBotBuilder(false); }}
        />
      )}
      {showCollaborativeCanvas && (
        <CollaborativeCanvas
          onClose={() => setShowCollaborativeCanvas(false)}
        />
      )}
      {showComputerUseAgent && (
        <ComputerUseAgent
          onClose={() => setShowComputerUseAgent(false)}
        />
      )}
      {showFineTuning && (
        <FineTuning
          onClose={() => setShowFineTuning(false)}
        />
      )}
      {showSSOAdmin && (
        <SSOAdmin
          onClose={() => setShowSSOAdmin(false)}
        />
      )}
      {liveConfig && (
        <LiveEntryPoint
          engine={liveConfig.engine}
          provider={liveConfig.provider}
          modelCanSee={liveConfig.modelCanSee}
          apiKey={liveConfig.apiKey}
          model={liveConfig.model}
          voice={liveConfig.voice}
          voiceEngine={liveConfig.voiceEngine}
          fallbacks={liveConfig.fallbacks}
          persona={liveConfig.persona}
          disabledTools={liveConfig.disabledTools}
          features={features}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          conversationId={liveConfig.conversationId || liveConvRef.current || conv?.id || null}
          projectId={liveConfig.projectId || activeProject?.id || null}
          onTranscript={saveLiveTurn}
          availableModels={models[liveConfig.provider]?.models || []}
          allProviders={models}
          keyInfo={keyInfo}
          onModelChange={async (newModel) => {
            chooseModel(newModel, liveConfig.provider)
            const status = await getVisionStatus(liveConfig.provider, newModel).catch(() => ({ cached: false, guessed: false }))
            const visionCapable = status.cached ?? status.guessed
            setLiveConfig(prev => prev ? { ...prev, model: newModel, modelCanSee: visionCapable } : null)
          }}
          onProviderChange={async (newProvider, newModel) => {
            chooseModel(newModel, newProvider)
            const status = await getVisionStatus(newProvider, newModel).catch(() => ({ cached: false, guessed: false }))
            const visionCapable = status.cached ?? status.guessed
            const key = keyInfo[newProvider]?.key || ''
            setLiveConfig(prev => prev ? {
              ...prev,
              engine: 'cascade',
              provider: newProvider,
              model: newModel,
              apiKey: key,
              modelCanSee: visionCapable
            } : null)
          }}
          onEnd={async (handoff) => {
            if (handoff?.recapMarkdown && handoff?.transcripts?.length > 0) {
              try {
                const id = liveConvRef.current || await ensureLiveConversation(liveConfig || {})
                if (id) {
                  const current = conversationsRef.current.find(c => c.id === id)
                  const alreadySaved = current?.messages?.some(m => m.content === handoff.recapMarkdown)
                  if (!alreadySaved) {
                    const recap = {
                      role: 'assistant',
                      content: handoff.recapMarkdown,
                      sources: [],
                      createdAt: Date.now(),
                      live: true,
                    }
                    await saveMessage(id, recap)
                    setConversations(prev => {
                      const next = prev.map(c => c.id === id
                        ? { ...c, messages: [...(c.messages || []), recap] }
                        : c)
                      conversationsRef.current = next
                      return next
                    })
                  }
                  showToast('🎙️ Live session recap & deliverables saved to chat!')
                }
              } catch (error) {
                console.error('Failed to save Live session recap', error)
                showToast('Could not save the Live session recap.')
              }
            }
            if (typeof window !== 'undefined' && (window.location.pathname === '/live' || window.location.hash === '#live' || window.location.hash === '#/live')) {
              try {
                if (window.location.protocol === 'file:') {
                  const url = new URL(window.location.href)
                  url.hash = ''
                  window.history.replaceState(null, '', url.pathname + url.search)
                } else {
                  window.history.pushState(null, '', '/')
                }
              } catch {}
            }
            setLiveConfig(null)
            liveConvRef.current = null
            try { trackLiveSession() } catch {}
          }}
        />
      )}
      {/* TerminalPanel manages its own visibility from `open`, so it is always
          mounted while showing — unlike the panels below, which take isOpen. */}
      {/* Gated at the render site, not inside the component. These are
          React.lazy: rendering one downloads its chunk immediately and the
          internal `if (!isOpen) return null` runs only after the module has
          landed. Nine panels were fetched during the first paint that way. */}
      {showScheduler && (
        <SchedulerPanel
          isOpen={showScheduler}
          onClose={() => setShowScheduler(false)}
          onToast={showToast}
        />
      )}
      {showMacroAutomation && (
        <MacroAutomationPanel
          onClose={() => setShowMacroAutomation(false)}
        />
      )}
      {showSubAgents && (
        <SubAgentRunnerPanel
          isOpen={showSubAgents}
          onClose={() => setShowSubAgents(false)}
          onToast={showToast}
        />
      )}
      {showAutoSkills && (
        <AutoSkillsPanel
          isOpen={showAutoSkills}
          onClose={() => setShowAutoSkills(false)}
          onToast={showToast}
        />
      )}
      {showFileEditor && (
        <FileEditorModal
          isOpen={showFileEditor}
          filePath={fileEditorProps.filePath}
          initialContent={fileEditorProps.initialContent}
          onClose={() => {
            setShowFileEditor(false)
            setFileEditorProps({ filePath: '', initialContent: '' })
          }}
          onSave={(path) => showToast(`Saved ${path}`)}
        />
      )}
      {showTorrentModal && (
        <TorrentManagerModal
          isOpen={showTorrentModal}
          onClose={() => setShowTorrentModal(false)}
          showToast={showToast}
        />
      )}
      {showPalette && <CommandPalette commands={paletteCommands} onClose={() => setShowPalette(false)} onOpenChat={openChatById} />}
      {showTerms && (
        <TermsModal onAccept={handleAcceptTerms} onDecline={() => setShowTerms(false)} />
      )}
      {showAuthModal && <AuthModal onClose={() => setShowAuthModal(false)} onAuth={handleAuth} />}
      {showActivity && <ActivityPanel conversationId={conv?.clientId ?? 'default'} onClose={() => setShowActivity(false)} />}
      {browserPanel && (
        <BrowserPanel
          conversationId={browserConvId}
          url={browserPanel.url}
          occluded={browserOccluded}
          onPopOut={() => {
            window.__YOGATIK_BROWSER__?.setMode({ conversationId: browserConvId, display: 'window' })
            updatePref('browser_display_mode', 'window')
            setBrowserPanel(null)
          }}
          onClose={() => {
            window.__YOGATIK_BROWSER__?.close({ conversationId: browserConvId })
            setBrowserPanel(null)
          }}
        />
      )}
      {showPersonaModal && (
        <Modal
          title={editingPersona ? `Edit Persona: ${editingPersona.name}` : 'Create Custom Persona'}
          icon={<Sparkles size={16} />}
          onClose={() => { setShowPersonaModal(false); setEditingPersona(null) }}
        >
          <form
            key={editingPersona ? editingPersona.id : 'new'}
            onSubmit={async (e) => {
              e.preventDefault()
              const name = e.target.elements.name.value.trim()
              const system_prompt = e.target.elements.system_prompt.value.trim()
              const icon = e.target.elements.icon.value.trim() || '👤'
              if (!name || !system_prompt) {
                setErrorModalMsg('Persona Name and System Instructions are both required.')
                return
              }
              if (editingPersona) {
                await updateTemplate(editingPersona.id, { name, system_prompt, icon })
                refreshTemplates()
                setShowPersonaModal(false)
                setEditingPersona(null)
              } else {
                const t = await createTemplate({ name, system_prompt, icon })
                setShowPersonaModal(false)
                setEditingPersona(null)
                refreshTemplates()
                setPersona(t.id)
              }
            }}
            style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px' }}
          >
            <div className="form-group" style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <label htmlFor="persona-icon" style={{ fontSize: '12px' }}>Emoji / Icon</label>
              <input
                id="persona-icon"
                name="icon"
                type="text"
                defaultValue={editingPersona ? editingPersona.icon : '👤'}
                placeholder="e.g. 👤, 🧑‍💻, ✍️"
                maxLength={4}
                style={{ padding: '8px', background: 'var(--bg-input, rgba(127,127,127,0.1))', border: '1px solid var(--border, rgba(127,127,127,0.2))', borderRadius: '4px', color: 'var(--text-primary, inherit)' }}
              />
            </div>
            <div className="form-group" style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <label htmlFor="persona-name" style={{ fontSize: '12px', color: 'var(--text-primary, inherit)' }}>Persona Name</label>
              <input
                id="persona-name"
                name="name"
                type="text"
                defaultValue={editingPersona ? editingPersona.name : ''}
                placeholder="e.g. French Translator"
                required
                style={{ padding: '8px', background: 'var(--bg-input, rgba(127,127,127,0.1))', border: '1px solid var(--border, rgba(127,127,127,0.2))', borderRadius: '4px', color: 'var(--text-primary, inherit)' }}
              />
            </div>
            <div className="form-group" style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <label htmlFor="persona-prompt" style={{ fontSize: '12px', color: 'var(--text-primary, inherit)' }}>System Instructions / Prompt</label>
              <textarea
                id="persona-prompt"
                name="system_prompt"
                defaultValue={editingPersona ? editingPersona.system_prompt : ''}
                placeholder="e.g. You are a French translator. Translate all user inputs into French..."
                required
                rows={5}
                style={{ padding: '8px', background: 'var(--bg-input, rgba(127,127,127,0.1))', border: '1px solid var(--border, rgba(127,127,127,0.2))', borderRadius: '4px', color: 'var(--text-primary, inherit)', resize: 'vertical' }}
              />
            </div>
            <div style={{ display: 'flex', gap: '12px', marginTop: '8px' }}>
              {editingPersona && editingPersona.id !== 'default' && (
                <button
                  type="button"
                  className="small-btn"
                  style={{ background: 'rgba(239, 68, 68, 0.15)', color: '#ef4444', border: '1px solid rgba(239, 68, 68, 0.3)' }}
                  onClick={async () => {
                    await deleteTemplate(editingPersona.id)
                    setShowPersonaModal(false)
                    setEditingPersona(null)
                    refreshTemplates()
                    if (activeTemplate === editingPersona.id) setActiveTemplate('default')
                  }}
                >
                  Delete
                </button>
              )}
              <button
                type="button"
                className="small-btn"
                style={{ flex: 1 }}
                onClick={() => { setShowPersonaModal(false); setEditingPersona(null) }}
              >
                Cancel
              </button>
              <button type="submit" className="small-btn btn-primary" style={{ flex: 1 }}>
                {editingPersona ? 'Update Persona' : 'Save Persona'}
              </button>
            </div>
          </form>
        </Modal>
      )}
      {showShareSheet && <ShareSheet onClose={() => setShowShareSheet(false)} />}
      {showDemoModal && <DemoModal onClose={() => setShowDemoModal(false)} />}
      {showUpgrade && (
        <React.Suspense fallback={null}>
          <UpgradeModal
            open={showUpgrade}
            onClose={() => setShowUpgrade(false)}
            idToken={user?.idToken || null}
            uid={user?.uid || user?.id || null}
            onUnlocked={setEnt}
            // The paywall has to be able to start a sign-in. Closing the
            // upgrade modal first, so the user is not looking at two stacked
            // dialogs and cannot dismiss the wrong one.
            onSignIn={() => { resumeUpgradeRef.current = true; setShowUpgrade(false); requestSignIn() }}
          />
        </React.Suspense>
      )}

      {showTour && <Tour
        isOpen={showTour}
        onClose={() => setShowTour(false)}
        onComplete={() => localStorage.setItem('yogatik_tour_seen', 'true')}
      />}
      {showWhatsNew && (
        <WhatsNewModal
          onClose={() => setShowWhatsNew(false)}
          onOpenSettings={() => {
            setShowWhatsNew(false)
            setSettingsModalTab?.('about')
            setShowSettingsModal(true)
          }}
        />
      )}
      {showDesktopUpdateModal && (
        <DesktopUpdateModal
          updateState={desktopUpdate}
          onClose={() => {
            if (desktopUpdate?.status === 'downloaded') {
              dismissedDesktopUpdateRef.current = desktopUpdate.version || '__downloaded__'
            }
            setShowDesktopUpdateModal(false)
          }}
          onCheck={() => window.__YOGATIK_UPDATER__?.check?.()}
          onDownload={() => window.__YOGATIK_UPDATER__?.download?.()}
          onInstall={() => window.__YOGATIK_UPDATER__?.install?.()}
        />
      )}
      {showOverviewModal && (
        <AppOverviewModal
          onClose={() => setShowOverviewModal(false)}
          onOpenSettings={() => navigateDashboard('providers')}
          onOpenDemo={() => setShowDemoModal(true)}
          onOpenTour={() => setShowTour(true)}
          onOpenDomainHub={() => setShowDomainHub(true)}
          onOpenMcp={() => navigateDashboard('mcp')}
        />
      )}
      {showShortcutsModal && <ShortcutsModal onClose={() => setShowShortcutsModal(false)} />}

      {/* Folder Assignment Modal */}
      {folderModalConv && (
        <FolderModal
          conv={folderModalConv}
          onChange={setFolderModalConv}
          allFolders={allFolders}
          setConvFolder={setConvFolder}
          showToast={showToast}
        />
      )}

      {/* Tag Assignment Modal */}
      {tagModalConv && (
        <TagModal
          conv={tagModalConv}
          onChange={setTagModalConv}
          allTags={allTags}
          setConvTags={setConvTags}
          showToast={showToast}
        />
      )}

      {/* Interactive Human-In-The-Loop AI Question Modal */}
      {userQuestionPrompt && (
        <Modal
          title="AI Needs Your Input"
          icon={<Bot size={18} style={{ color: 'var(--accent, #6366f1)' }} />}
          onClose={() => userQuestionPrompt.reject('User skipped prompt')}
        >
          <div style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, background: 'rgba(99,102,241,0.08)', padding: '12px', borderRadius: '8px', border: '1px solid rgba(99,102,241,0.2)' }}>
              <Sparkles size={18} style={{ color: 'var(--accent, #6366f1)', marginTop: 2, flexShrink: 0 }} />
              <div style={{ fontSize: '13.5px', lineHeight: 1.5, fontWeight: 500 }}>
                {userQuestionPrompt.question}
              </div>
            </div>

            {/* Multiple Choice Options */}
            {userQuestionPrompt.options && userQuestionPrompt.options.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <label style={{ fontSize: '11px', fontWeight: 600, textTransform: 'uppercase', color: 'var(--text-secondary)' }}>
                  Select an Option:
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '6px' }}>
                  {userQuestionPrompt.options.map((opt, idx) => (
                    <button
                      key={idx}
                      type="button"
                      className="small-btn"
                      style={{
                        padding: '10px 14px',
                        fontSize: '13px',
                        textAlign: 'left',
                        borderRadius: '8px',
                        background: userQuestionAnswer === opt ? 'var(--accent, #6366f1)' : 'rgba(255,255,255,0.05)',
                        color: userQuestionAnswer === opt ? '#fff' : 'inherit',
                        border: '1px solid var(--border)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        cursor: 'pointer',
                        transition: 'all 0.15s ease',
                      }}
                      onClick={() => {
                        userQuestionPrompt.resolve(opt)
                      }}
                    >
                      <span>{opt}</span>
                      <CheckCircle2 size={15} style={{ opacity: userQuestionAnswer === opt ? 1 : 0.3 }} />
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Custom Input & Attachments inside Question Card */}
            {userQuestionPrompt.allow_custom !== false && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <label style={{ fontSize: '11px', fontWeight: 600, textTransform: 'uppercase', color: 'var(--text-secondary)' }}>
                  {userQuestionPrompt.options?.length ? 'Or Provide Custom Input / Attach Files:' : 'Your Response:'}
                </label>
                <input
                  type="text"
                  autoFocus
                  placeholder={userQuestionPrompt.placeholder || 'Type your instructions or response here...'}
                  value={userQuestionAnswer}
                  onChange={e => setUserQuestionAnswer(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      if (userQuestionAnswer.trim() || userQuestionAttachments.length > 0) {
                        userQuestionPrompt.resolve(userQuestionAnswer.trim())
                      }
                    }
                  }}
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    background: 'var(--bg-input, rgba(255,255,255,0.05))',
                    border: '1px solid var(--border, rgba(255,255,255,0.15))',
                    borderRadius: '6px',
                    color: 'var(--text-primary, inherit)',
                    fontSize: '13px',
                  }}
                />
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                  <label className="small-btn" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5 }}>
                    <Upload size={12} /> Attach File / Screenshot
                    <input
                      type="file"
                      multiple
                      hidden
                      onChange={async (e) => {
                        const chosen = Array.from(e.target.files || []).slice(0, 10)
                        const entries = []
                        for (const f of chosen) {
                          let excerpt = ''
                          try {
                            if (f.size < 256 * 1024 && !/^image\//.test(f.type)) {
                              excerpt = await f.text()
                            }
                          } catch {}
                          const diskPath = typeof window !== 'undefined' ? window.__YOGATIK_DND__?.getPathForFile?.(f) : null
                          entries.push({ name: f.name, type: f.type, size: f.size, path: diskPath || null, excerpt })
                        }
                        if (entries.length) setUserQuestionAttachments(prev => [...prev, ...entries].slice(0, 12))
                        e.target.value = ''
                      }}
                    />
                  </label>
                  {userQuestionAttachments.map((att, idx) => (
                    <span key={idx} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, padding: '2px 8px', borderRadius: 999, background: 'rgba(99,102,241,0.15)', border: '1px solid rgba(99,102,241,0.35)' }}>
                      📎 {att.name}
                      <button type="button" className="icon-btn" onClick={() => setUserQuestionAttachments(prev => prev.filter((_, i) => i !== idx))} style={{ padding: 0 }}>
                        <X size={10} />
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', marginTop: '6px' }}>
              <button
                type="button"
                className="small-btn"
                onClick={() => userQuestionPrompt.reject('User skipped')}
              >
                Skip / Cancel
              </button>
              <button
                type="button"
                className="small-btn btn-primary"
                disabled={!userQuestionAnswer.trim() && userQuestionAttachments.length === 0}
                onClick={() => {
                  if (userQuestionAnswer.trim() || userQuestionAttachments.length > 0) {
                    userQuestionPrompt.resolve(userQuestionAnswer.trim())
                  }
                }}
              >
                Submit Response
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Private Credential Request Card (request_secret — masked & never saved to chat logs) */}
      {secretPrompt && (
        <Modal
          title={`Private Credential Request: ${secretPrompt.keyName}`}
          icon={<Lock size={18} style={{ color: '#10b981' }} />}
          onClose={() => secretPrompt.resolve({ declined: true })}
        >
          <div style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ fontSize: '13px', lineHeight: 1.5, background: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.25)', padding: '10px 12px', borderRadius: 8 }}>
              <strong>{secretPrompt.keyName}</strong> — {secretPrompt.reason || 'Requested for tool execution.'}
              <div style={{ fontSize: '11.5px', opacity: 0.8, marginTop: 4 }}>
                This secret stays out of conversation history and transcripts.
              </div>
            </div>
            <input
              type="password"
              autoFocus
              value={secretValue}
              onChange={(e) => setSecretValue(e.target.value)}
              placeholder={secretPrompt.allowReference ? 'Enter secret value or op://vault/item/field…' : 'Enter masked secret value…'}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && secretValue.trim()) {
                  e.preventDefault()
                  secretPrompt.resolve({ value: secretValue.trim(), declined: false })
                }
              }}
              style={{
                width: '100%',
                padding: '10px 12px',
                background: 'var(--bg-input, rgba(255,255,255,0.05))',
                border: '1px solid var(--border, rgba(255,255,255,0.15))',
                borderRadius: '6px',
                color: 'var(--text-primary, inherit)',
                fontSize: '13px',
              }}
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <button type="button" className="small-btn" onClick={() => secretPrompt.resolve({ declined: true })}>
                Decline
              </button>
              <button
                type="button"
                className="small-btn btn-primary"
                disabled={!secretValue.trim()}
                onClick={() => secretPrompt.resolve({ value: secretValue.trim(), declined: false })}
              >
                Save Securely
              </button>
            </div>
          </div>
        </Modal>
      )}

      {showOnboarding && models[provider]?.available && (
        <OnboardingModal
          templates={promptTemplates}
          onSkip={() => { try { localStorage.setItem('yogatik_onboarded', '1') } catch {} setShowOnboarding(false) }}
          onComplete={async ({ persona, style, boundary }) => {
            try { localStorage.setItem('yogatik_onboarded', '1') } catch {}
            if (persona && persona !== 'default') setActiveTemplate(persona)
            // Seed procedural memory so turn 1 already reflects their choices.
            try {
              const { remember } = await import('./memory4')
              const styleText = style === 'concise' ? 'prefers concise replies' : style === 'detailed' ? 'prefers detailed, thorough replies' : 'likes a balance of brevity and detail'
              await remember({ store: 'procedural', text: styleText, importance: 0.7 })
              await remember({ store: 'procedural', text: boundary === 'companion' ? 'wants a warm, friendly companion tone' : 'wants a professional, task-focused assistant', importance: 0.6 })
            } catch { /* db not ready */ }
            setShowOnboarding(false)
          }}
        />
      )}
      {showDomainHub && <DomainHubModal
        isOpen={showDomainHub}
        onClose={() => setShowDomainHub(false)}
        onExecutePrompt={(p) => {
          setInput(p)
          sendRef.current?.(p, null, null, { onStreamStart: () => setShowDomainHub(false) })
        }}
        onStreamStart={() => setShowDomainHub(false)}
      />}
      {showSessionReplayModal && <SessionReplayModal isOpen={showSessionReplayModal} onClose={() => setShowSessionReplayModal(false)} />}
      {showPluginManagerModal && <PluginManagerModal isOpen={showPluginManagerModal} onClose={() => setShowPluginManagerModal(false)} />}
      {showCostTrackingModal && <CostTrackingModal isOpen={showCostTrackingModal} onClose={() => setShowCostTrackingModal(false)} conv={conv} />}
      {showCitationGraph && <CitationGraphModal isOpen={showCitationGraph} onClose={() => setShowCitationGraph(false)} />}
      {showEvalDashboard && <EvalDashboard onClose={() => setShowEvalDashboard(false)} />}
      {showAnimationStudio && (
        <AnimationStudioModal
          isOpen={showAnimationStudio}
          onClose={() => setShowAnimationStudio(false)}
          initialProvider={provider}
          initialModel={model}
          providerCatalog={models}
          onManageProviders={() => { setShowAnimationStudio(false); navigateDashboard('providers') }}
          onOpenVideoStudio={(url, filePath, videoName) => { setShowAnimationStudio(false); handleOpenVideoStudio(url, filePath, videoName) }}
        />
      )}
      {showDownloadModal && <DownloadModal isOpen={showDownloadModal} onClose={() => setShowDownloadModal(false)} onInstallPwa={installPwa} showPwa={!!showPwaInstall} />}
      {activeArtifact && (
        <ArtifactCanvas
          isOpen={!!activeArtifact}
          onClose={() => setActiveArtifact(null)}
          onAskAiToEdit={(prefix, autoSend = false) => {
            setInput(prefix)
            setTimeout(() => {
              textareaRef.current?.focus()
              if (autoSend) sendRef.current?.(prefix, null, null, { onStreamStart: () => setActiveArtifact(null) })
            }, 50)
          }}
          {...activeArtifact}
        />
      )}
      </React.Suspense>

      {/* Generic confirm modal — no more native confirm() dialogs */}
      {permRequest && (
        <div className="perm-overlay">
          <PermissionPrompt request={permRequest.request} onResolve={resolvePermission} />
        </div>
      )}

      {confirmModal && (
        <Modal title="Confirm" onClose={() => { confirmModal.onCancel?.(); setConfirmModal(null) }}
          footer={
            <div className="modal-actions" style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button className="small-btn" onClick={() => { confirmModal.onCancel?.(); setConfirmModal(null) }}>{confirmModal.cancelLabel || 'Cancel'}</button>
              <button className="small-btn btn-primary" onClick={() => { confirmModal.onOk(); setConfirmModal(null) }}>{confirmModal.okLabel || 'OK'}</button>
            </div>
          }>
          <div style={{ padding: '12px 0', fontSize: 13, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{confirmModal.msg}</div>
        </Modal>
      )}
      {/* Project-name modal — replaces native prompt() in addProject */}
      {projectNameModal && (
        <Modal title="New Project" onClose={() => setProjectNameModal(null)}
          footer={null}>
          <form onSubmit={e => { e.preventDefault(); projectNameModal.onSubmit(e.target.elements.name.value) }}
            style={{ padding: '12px 0', display: 'flex', flexDirection: 'column', gap: 10 }}>
            <input name="name" autoFocus placeholder="Project name" required
              style={{ padding: '8px 10px', borderRadius: 6, background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)', fontSize: 13 }} />
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button type="button" className="small-btn" onClick={() => setProjectNameModal(null)}>Cancel</button>
              <button type="submit" className="small-btn btn-primary">Create</button>
            </div>
          </form>
        </Modal>
      )}
      {/* Restore-mode modal — replace/merge choice for backup restore */}
      {restoreModal && (
        <Modal title="Restore Backup" onClose={() => setRestoreModal(null)}
          footer={
            <div className="modal-actions" style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button className="small-btn" onClick={() => setRestoreModal(null)}>Cancel</button>
              <button className="small-btn" onClick={() => doRestore(restoreModal.file, 'merge')}>Merge (keep both)</button>
              <button className="small-btn btn-primary" onClick={() => doRestore(restoreModal.file, 'replace')}>Replace (overwrite)</button>
            </div>
          }>
          <div style={{ padding: '12px 0', fontSize: 13, lineHeight: 1.6 }}>
            How should the backup be applied?
            <ul style={{ marginTop: 8, paddingLeft: 18, color: 'var(--text-secondary)' }}>
              <li><strong style={{ color: 'var(--text-primary)' }}>Merge</strong> — keep your existing chats and add the restored ones alongside them.</li>
              <li><strong style={{ color: 'var(--text-primary)' }}>Replace</strong> — delete everything currently stored and restore from the backup file.</li>
            </ul>
          </div>
        </Modal>
      )}
      {errorModalMsg && (
        <Modal
          title={typeof errorModalMsg === 'object' && errorModalMsg?.title ? errorModalMsg.title : "Notice"}
          icon={typeof errorModalMsg === 'object' && errorModalMsg?.isError === false ? <Sparkles size={18} /> : <AlertTriangle size={18} />}
          onClose={() => setErrorModalMsg(null)}
          labelledBy="error-title"
          footer={
            <div className="modal-actions">
              <button className="btn-primary" onClick={() => setErrorModalMsg(null)}>Got it</button>
            </div>
          }>
          <div style={{ padding: '16px 0', fontSize: 13, lineHeight: 1.5, color: 'var(--text-primary)', whiteSpace: 'pre-wrap' }}>
            {typeof errorModalMsg === 'object' && errorModalMsg?.msg ? errorModalMsg.msg : String(errorModalMsg)}
          </div>
        </Modal>
      )}
    </div>

      {/* Gated at the render site, not self-gated: rendering a React.lazy
          component downloads its chunk immediately. */}
      {showTerminal && (
        <React.Suspense fallback={null}>
          <TerminalDrawer
            open={showTerminal}
            onClose={() => setShowTerminal(false)}
            conversationId={scopeId}
            onPopOut={handleOpenTerminal}
            onUpgrade={() => setShowUpgrade(true)}
          />
        </React.Suspense>
      )}

      {showTradingModal && (
        <React.Suspense fallback={null}>
          <TradingModal
            isOpen={showTradingModal}
            onClose={() => setShowTradingModal(false)}
          />
        </React.Suspense>
      )}

      {showMediaStudio && (
        <React.Suspense fallback={null}>
          <MediaStudioModal
            isOpen={showMediaStudio}
            onClose={() => setShowMediaStudio(false)}
            onOpenVideoStudio={(url) => {
              handleOpenVideoStudio(url)
            }}
          />
        </React.Suspense>
      )}

      {showVideoStudio && (
        <React.Suspense fallback={null}>
          <VideoStudioModal
            isOpen={showVideoStudio}
            onClose={() => {
              setShowVideoStudio(false)
              setVideoStudioInitialUrl(null)
              setVideoStudioInitialFilePath('')
              setVideoStudioInitialName('')
            }}
            initialVideoUrl={videoStudioInitialUrl}
            initialFilePath={videoStudioInitialFilePath}
            initialVideoName={videoStudioInitialName}
          />
        </React.Suspense>
      )}

      {showAnimationStudio && (
        <React.Suspense fallback={null}>
          <AnimationStudioModal
            isOpen={showAnimationStudio}
            onClose={() => setShowAnimationStudio(false)}
            initialProvider={provider}
            initialModel={model}
            providerCatalog={models}
            onManageProviders={() => { setShowAnimationStudio(false); navigateDashboard('providers') }}
            onOpenVideoStudio={(url, filePath, videoName) => { setShowAnimationStudio(false); handleOpenVideoStudio(url, filePath, videoName) }}
          />
        </React.Suspense>
      )}

      {showNodeStudio && (
        <React.Suspense fallback={null}>
          <NodeWorkflowStudioModal
            isOpen={showNodeStudio}
            onClose={() => setShowNodeStudio(false)}
            onOpenVideoStudio={(url) => handleOpenVideoStudio(url)}
            onOpenModelSetup={() => {
              setShowNodeStudio(false)
              setSidebarOpen(true)
              navigateDashboard('providers')
            }}
          />
        </React.Suspense>
      )}

      {showFeatureCenter && (
        <React.Suspense fallback={null}>
          <FeatureCenter
            isOpen={showFeatureCenter}
            onClose={() => setShowFeatureCenter(false)}
          />
        </React.Suspense>
      )}

      {showRagDocsModal && (
        <React.Suspense fallback={null}>
          <RagDocumentsModal
            docs={docs}
            activeProject={projects.find(p => p.id === activeProject) || null}
            onClose={() => setShowRagDocsModal(false)}
            onDeleteDoc={async (docId) => {
              await removeDocument(docId)
              refreshDocs()
            }}
            onClearAllDocs={async () => {
              for (const d of docs) {
                await removeDocument(d.id)
              }
              refreshDocs()
            }}
            onUploadDoc={async (file) => {
              await uploadDocument(file, activeProject)
              refreshDocs()
            }}
            onToast={showToast}
          />
        </React.Suspense>
      )}

      {showContextModal && (
        <React.Suspense fallback={null}>
          <ContextUsageModal
            messages={conv?.messages || []}
            systemPrompt={activeSystemPrompt}
            input={input}
            provider={conv?.provider || provider}
            model={conv?.model !== undefined ? conv.model : model}
            docs={docs}
            onClose={() => setShowContextModal(false)}
            onOpenAnalytics={() => navigateDashboard('usage')}
            onCompact={handleCompactHistory}
            onClearHistory={() => {
              newChat()
              showToast('Started new chat with clean context')
            }}
          />
        </React.Suspense>
      )}
    </div>
    </SafeBranch>
  )
}
