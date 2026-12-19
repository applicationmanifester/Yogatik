import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { installThemeSync } from './themeSync'
import CompanionView from './components/CompanionView'
import { ErrorBoundary } from './components/ErrorBoundary'
import A11yAnnouncer from './components/A11yAnnouncer'
import { ToastProvider } from './hooks/useToast'
import { markAppHealthy } from './pwa'
import { installErrorLog } from './errorLog'
import { installShellGuard } from './shellGuard'
import { autoStartOllama } from './ollama'
import { preconnectProvider } from './live/latencyOptimizer'
import { prewarmNeuralVoice } from './live/voice'
import './styles.css'
import './styles/plugins-replay-cost.css'
import './styles/17-starter-cards.css'
import { applyDocumentLocale } from './locale'

// Standalone tool windows do not mount App, so apply the shared persisted theme
// before rendering and listen for theme changes from the main window.
installThemeSync()

// Capture runtime errors/rejections to an on-device ring buffer for diagnostics.
installErrorLog()

// Third-party scripts (adsbygoogle) rewrite ancestor heights with inline
// !important, which no stylesheet can outrank. See shellGuard.js.
installShellGuard()

// Auto-start Ollama daemon in the background (desktop-only; web no-op).
autoStartOllama().catch(() => {})

// Preconnect all AI provider origins at app load (not call start) — DNS + TLS + TCP warm.
// Eliminates 100-300ms cold-start latency when user begins a Live call.
const PROVIDER_ORIGINS = [
  'https://generativelanguage.googleapis.com',
  'https://api.groq.com',
  'https://api.openai.com',
  'https://openrouter.ai',
  'https://integrate.api.nvidia.com',
  'https://ai.api.nvidia.com',
]
PROVIDER_ORIGINS.forEach(preconnectProvider)

// Keep optional model and tool bundles out of browser memory until the user
// opens the feature. Native desktop builds can warm them on capable machines.
const nativeDesktopRuntime = Boolean(
  window.__TAURI__ || window.__TAURI_INTERNALS__ || window.__YOGATIK_ELECTRON__ || window.__YOGATIK_DESKTOP__
)
const memoryHintGb = Number(navigator.deviceMemory || 0)
const avoidBackgroundWarmup = Boolean(navigator.connection?.saveData) || (memoryHintGb > 0 && memoryHintGb <= 4)
if (nativeDesktopRuntime && !avoidBackgroundWarmup) {
  // Pre-warm Kokoro only in a capable native desktop app. Web starts it when
  // the user opens live voice or video narration instead of holding ~90 MB.
  prewarmNeuralVoice().catch(() => {})
}

// The tool registry (~195 tools) stays out of the browser's startup memory;
// native desktop builds can fetch it during idle time to reduce first-use latency.
const warmTools = () => import('./agent').then(m => m.warmToolRegistry?.()).catch(() => {})
const warmApex = () => import('./apexAgent').then(m => m.registerApexAgent?.()).catch(() => {})
if (nativeDesktopRuntime && !avoidBackgroundWarmup) {
  if ('requestIdleCallback' in window) {
    requestIdleCallback(warmTools, { timeout: 4000 })
    requestIdleCallback(warmApex, { timeout: 5000 })
  } else {
    setTimeout(warmTools, 2000)
    setTimeout(warmApex, 2500)
  }
}

// Filter out third-party browser extension message channel warnings
window.addEventListener('unhandledrejection', (event) => {
  if (
    event?.reason?.message?.includes('A listener indicated an asynchronous response') ||
    event?.reason?.message?.includes('message channel closed')
  ) {
    event.preventDefault()
  }
})

// Automatically recover when Vite detects a new deployment with updated chunk hashes
function handleChunkReload() {
  const storageKey = 'yogatik_last_preload_reload'
  const lastReload = parseInt(sessionStorage.getItem(storageKey) || '0', 10)
  const now = Date.now()
  if (now - lastReload > 10000) {
    sessionStorage.setItem(storageKey, String(now))
    if ('caches' in window) {
      caches.keys()
        .then(ks => Promise.all(ks.filter(k => k.startsWith('yogatik-')).map(k => caches.delete(k))))
        .finally(() => window.location.reload())
    } else {
      window.location.reload()
    }
  }
}

window.addEventListener('vite:preloadError', (event) => {
  event?.preventDefault?.()
  handleChunkReload()
})

window.addEventListener('error', (event) => {
  const msg = event?.message || ''
  if (
    msg.includes('Failed to load module script') ||
    msg.includes('Strict MIME type checking is enforced') ||
    msg.includes('error loading dynamically imported module')
  ) {
    handleChunkReload()
  }
})

// ?companion=1 is the floating always-on-top window. It is the SAME origin and
// the same bundle as the main app on purpose — that is what lets it share
// IndexedDB, the API keys, the agent and every tool. Routing here rather than
// inside App because App cannot early-return before its hooks.
// lang/dir go on <html> BEFORE the first paint. Applied here rather than in an
// App effect because a right-to-left user would otherwise see one frame of a
// left-to-right layout, and the spellchecker and screen reader would start on
// the wrong language.
try { applyDocumentLocale() } catch { /* never block boot on this */ }

const searchParams = new URLSearchParams(window.location.search)
const hashClean = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : window.location.hash
const hashParams = new URLSearchParams(hashClean)
const winType = (typeof window !== 'undefined' && (window.__YOGATIK_WINDOW_TYPE__ || window.__YOGATIK_DESKTOP__?.windowType)) || ''

const isCompanion = searchParams.get('companion') === '1' || hashParams.get('companion') === '1' || winType === 'companion'
const isVideoStudio = searchParams.get('video_studio') === '1' || searchParams.get('videostudio') === '1' || hashParams.get('video_studio') === '1' || hashParams.get('videostudio') === '1' || winType === 'video_studio'
const isMediaStudio = searchParams.get('media_studio') === '1' || searchParams.get('mediastudio') === '1' || hashParams.get('media_studio') === '1' || hashParams.get('mediastudio') === '1' || winType === 'media_studio'
const isTrading = searchParams.get('stock_trading') === '1' || searchParams.get('trading') === '1' || hashParams.get('stock_trading') === '1' || hashParams.get('trading') === '1' || winType === 'stock_trading'
const isTorrent = searchParams.get('torrent_downloader') === '1' || searchParams.get('torrents') === '1' || hashParams.get('torrent_downloader') === '1' || hashParams.get('torrents') === '1' || winType === 'torrent_downloader'
const isDomainHub = searchParams.get('domain_hub') === '1' || searchParams.get('domainhub') === '1' || hashParams.get('domain_hub') === '1' || hashParams.get('domainhub') === '1' || winType === 'domain_hub'
const isAnimationStudio = searchParams.get('animation_studio') === '1' || hashParams.get('animation_studio') === '1' || winType === 'animation_studio'
const isNodeWorkflowStudio = searchParams.get('node_workflow_studio') === '1' || hashParams.get('node_workflow_studio') === '1' || winType === 'node_workflow_studio'
const isTerminal = searchParams.get('terminal') === '1' || hashParams.get('terminal') === '1' || winType === 'terminal'
const isWorkspaceSearch = winType === 'workspace_search' || (!!window.__YOGATIK_ELECTRON__ && searchParams.get('workspace_search') === '1')
const isWorkspaceChanges = winType === 'workspace_changes' || (!!window.__YOGATIK_ELECTRON__ && searchParams.get('workspace_changes') === '1')
if (isCompanion) document.documentElement.setAttribute('data-companion', '1')
if (isVideoStudio) document.documentElement.setAttribute('data-video-studio', '1')
if (isMediaStudio) document.documentElement.setAttribute('data-media-studio', '1')
if (isTrading) document.documentElement.setAttribute('data-stock-trading', '1')
if (isTorrent) document.documentElement.setAttribute('data-torrent-downloader', '1')
if (isDomainHub) document.documentElement.setAttribute('data-domain-hub', '1')
if (isAnimationStudio) document.documentElement.setAttribute('data-animation-studio', '1')

const VideoStudioStandaloneView = React.lazy(() => import('./components/VideoStudioStandaloneView'))
const MediaStudioStandaloneView = React.lazy(() => import('./components/MediaStudioStandaloneView'))
const TradingStandaloneView = React.lazy(() => import('./components/TradingStandaloneView'))
const TorrentStandaloneView = React.lazy(() => import('./components/TorrentStandaloneView'))
const DomainHubStandaloneView = React.lazy(() => import('./components/DomainHubStandaloneView'))
const AnimationStudioStandaloneView = React.lazy(() => import('./animation-studio/AnimationStudioStandaloneView'))
const NodeWorkflowStudioStandaloneView = React.lazy(() => import('./components/NodeWorkflowStudioStandaloneView'))
const TerminalStandaloneView = React.lazy(() => import('./components/TerminalStandaloneView'))
const WorkspaceToolStandaloneView = React.lazy(() => import('./components/WorkspaceToolStandaloneView'))

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ToastProvider>
      <ErrorBoundary>
        <A11yAnnouncer />
        <React.Suspense fallback={
          <div style={{ width: '100vw', height: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#0f172a', color: '#94a3b8', fontFamily: 'system-ui, -apple-system, sans-serif' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{ width: 10, height: 10, borderRadius: '50%', background: '#ff6b35' }} />
              <span style={{ fontSize: 14 }}>Starting Yogatik…</span>
            </div>
          </div>
        }>
          {isCompanion ? (
            <CompanionView />
          ) : isVideoStudio ? (
            <VideoStudioStandaloneView />
          ) : isMediaStudio ? (
            <MediaStudioStandaloneView />
          ) : isTrading ? (
            <TradingStandaloneView />
          ) : isTorrent ? (
            <TorrentStandaloneView />
          ) : isDomainHub ? (
            <DomainHubStandaloneView />
          ) : isAnimationStudio ? (
            <AnimationStudioStandaloneView />
          ) : isNodeWorkflowStudio ? (
            <NodeWorkflowStudioStandaloneView />
          ) : isTerminal ? (
            <TerminalStandaloneView />
          ) : isWorkspaceSearch || isWorkspaceChanges ? (
            <WorkspaceToolStandaloneView />
          ) : (
            <App />
          )}
        </React.Suspense>
      </ErrorBoundary>
    </ToastProvider>
  </React.StrictMode>
)

// The app rendered, so any chunk-reload guard from a previous load can go.
markAppHealthy()
