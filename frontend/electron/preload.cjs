// Preload bridge. Exposes the same window.__TAURI__.core.invoke shape the Tauri
// shell uses, so the renderer's tools/localFs.js (isDesktop() + invoke) works
// identically under Electron with zero frontend changes.

const { contextBridge, ipcRenderer, webUtils } = require('electron')

const FS_COMMANDS = new Set([
  'fs_grant', 'fs_granted_root', 'fs_clear_grant',
  'fs_list', 'fs_read', 'fs_write', 'fs_edit', 'fs_search', 'fs_find_files',
  'fs_delete', 'fs_mkdir', 'fs_move', 'fs_batch_read', 'fs_batch_write', 'fs_batch_edit', 'fs_search_replace', 'fs_file_tree',
  // A handler that is not named here is rejected as "Unknown command" — which
  // is exactly how fs_find_files shipped with a tool, five aliases and no way
  // to reach it. Every new fs_* handler must be added on this line.
  'fs_multi_edit', 'fs_stat', 'fs_copy', 'fs_codebase_map',
  'fs_exists', 'fs_write_append', 'fs_compute_hash', 'fs_lock', 'fs_unlock', 'fs_atomic_write', 'fs_ping',
  'roots_add', 'roots_list', 'roots_remove', 'roots_set_primary', 'roots_rebind', 'roots_unbind',
  'journal_list', 'journal_revert', 'journal_diff',
  'proc_start', 'proc_output', 'proc_stop', 'proc_list',
  'hooks_run', 'hooks_list', 'hooks_trust', 'hooks_trusted',
  'git_run', 'git_status', 'git_log', 'git_diff', 'git_write', 'git_show_untracked',
  'git_worktree_list', 'git_worktree_add', 'git_worktree_remove', 'git_worktree_prune',
  'git_checkpoint_capture', 'git_checkpoint_list', 'git_checkpoint_diff', 'git_checkpoint_restore',
  'git_project_config',
  // A handler not named here is rejected as "Unknown command" — that is how
  // fs_find_files shipped dead. Every new git_* handler goes in this list.
  'git_file_history', 'git_show_file',
  'watch_start', 'watch_stop', 'watch_changes',
  'mcp_stdio_start', 'mcp_stdio_call', 'mcp_stdio_stop', 'mcp_stdio_list',
  'librosa:analyze',
])

function invoke(cmd, args) {
  if (!FS_COMMANDS.has(cmd)) return Promise.reject(new Error(`Unknown command: ${cmd}`))
  return ipcRenderer.invoke(cmd, args ?? {})
}

contextBridge.exposeInMainWorld('__TAURI__', { core: { invoke } })
// Marker so the renderer can tell it's the Electron build if it ever needs to.
contextBridge.exposeInMainWorld('__YOGATIK_ELECTRON__', true)

let detectedWindowType = ''
let detectedWindowParams = {}
try {
  const typeArg = (process.argv || []).find(a => typeof a === 'string' && a.startsWith('--yogatik-window-type='))
  if (typeArg) {
    detectedWindowType = typeArg.split('=')[1] || ''
  }
  const paramsArg = (process.argv || []).find(a => typeof a === 'string' && a.startsWith('--yogatik-window-params='))
  if (paramsArg) {
    const raw = paramsArg.slice('--yogatik-window-params='.length)
    detectedWindowParams = JSON.parse(decodeURIComponent(raw))
  }
} catch {}

if (detectedWindowType) {
  contextBridge.exposeInMainWorld('__YOGATIK_WINDOW_TYPE__', detectedWindowType)
}
if (detectedWindowParams && Object.keys(detectedWindowParams).length > 0) {
  contextBridge.exposeInMainWorld('__YOGATIK_WINDOW_PARAMS__', detectedWindowParams)
}

// Desktop native system controls (Always on top, Explorer reveal, system hardware specs)
contextBridge.exposeInMainWorld('__YOGATIK_DESKTOP__', {
  windowType: detectedWindowType || null,
  windowParams: detectedWindowParams || {},
  isAlwaysOnTop: () => ipcRenderer.invoke('desktop:isAlwaysOnTop'),
  toggleAlwaysOnTop: (flag) => ipcRenderer.invoke('desktop:toggleAlwaysOnTop', flag),
  getSystemInfo: () => ipcRenderer.invoke('desktop:getSystemInfo'),
  showItemInFolder: (fullPath) => ipcRenderer.invoke('desktop:showItemInFolder', fullPath),
  openPath: (fullPath) => ipcRenderer.invoke('desktop:openPath', fullPath),
  openVlc: (fullPath) => ipcRenderer.invoke('desktop:openVlc', fullPath),
  openExternal: (url) => ipcRenderer.invoke('desktop:openExternal', url),
  loginWithGoogle: () => ipcRenderer.invoke('auth:google-desktop'),
  evalJs: (code, timeoutMs) => ipcRenderer.invoke('desktop:eval-js', { code, timeoutMs }),
  // Dedicated Video Studio pop-out window controls
  openVideoStudio: (params) => ipcRenderer.invoke('video-studio:open', params),
  closeVideoStudio: () => ipcRenderer.invoke('video-studio:close'),
  isVideoStudioOpen: () => ipcRenderer.invoke('video-studio:is-open'),
  startLongVideo: (options) => ipcRenderer.invoke('movie:long:start', options),
  getLongVideoStatus: () => ipcRenderer.invoke('movie:long:status'),
  pauseLongVideo: () => ipcRenderer.invoke('movie:long:pause'),
  resumeLongVideo: () => ipcRenderer.invoke('movie:long:resume'),
  revealLongVideo: () => ipcRenderer.invoke('movie:long:open'),
  chooseLongVideoSource: () => ipcRenderer.invoke('movie:long:source'),
  // Movie Studio IPC — pipeline bridge (movieBridge.cjs)
  parseMovieScript: (scriptPath) => ipcRenderer.invoke('movie:script:parse', { scriptPath }),
  startMovieFeature: (options) => ipcRenderer.invoke('movie:feature:start', options),
  getMovieFeatureStatus: () => ipcRenderer.invoke('movie:feature:status'),
  onMovieProgress: (cb) => {
    const handler = (_e, data) => { try { cb(data) } catch {} }
    ipcRenderer.on('movie:progress', handler)
    return () => ipcRenderer.removeListener('movie:progress', handler)
  },
  onMovieLog: (cb) => {
    const handler = (_e, data) => { try { cb(data) } catch {} }
    ipcRenderer.on('movie:log', handler)
    return () => ipcRenderer.removeListener('movie:log', handler)
  },
  setVideoStudioAlwaysOnTop: (flag) => ipcRenderer.invoke('video-studio:set-always-on-top', flag),
  onVideoStudioLoadMedia: (cb) => {
    const handler = (_e, data) => { try { cb(data) } catch {} }
    ipcRenderer.on('video-studio:load-media', handler)
    return () => ipcRenderer.removeListener('video-studio:load-media', handler)
  },
  // Dedicated Tool Windows (Media Studio, Trading, Torrents, Domain Hub)
  openMediaStudio: (params) => ipcRenderer.invoke('media-studio:open', params),
  closeMediaStudio: () => ipcRenderer.invoke('media-studio:close'),
  isMediaStudioOpen: () => ipcRenderer.invoke('media-studio:is-open'),
  openTradingTerminal: (params) => ipcRenderer.invoke('trading-terminal:open', params),
  closeTradingTerminal: () => ipcRenderer.invoke('trading-terminal:close'),
  isTradingTerminalOpen: () => ipcRenderer.invoke('trading-terminal:is-open'),
  openTorrentDownloader: (params) => ipcRenderer.invoke('torrent-downloader:open', params),
  closeTorrentDownloader: () => ipcRenderer.invoke('torrent-downloader:close'),
  isTorrentDownloaderOpen: () => ipcRenderer.invoke('torrent-downloader:is-open'),
  openDomainHub: (params) => ipcRenderer.invoke('domain-hub:open', params),
  closeDomainHub: () => ipcRenderer.invoke('domain-hub:close'),
  isDomainHubOpen: () => ipcRenderer.invoke('domain-hub:is-open'),
  openToolWindow: (toolId, params) => ipcRenderer.invoke('tool-window:open', { toolId, params }),
  closeToolWindow: (toolId) => ipcRenderer.invoke('tool-window:close', { toolId }),
  onToolWindowParams: (toolId, cb) => {
    if (typeof toolId !== 'string' || !/^[a-z0-9_-]+$/.test(toolId) || typeof cb !== 'function') return () => {}
    const handler = (_e, params) => { try { cb(params || {}) } catch {} }
    ipcRenderer.on(`${toolId}:params`, handler)
    return () => ipcRenderer.removeListener(`${toolId}:params`, handler)
  },
  sendPromptToMain: (prompt) => ipcRenderer.invoke('desktop:send-prompt-to-main', { prompt }),
  onExecutePromptFromWindow: (cb) => {
    const handler = (_e, data) => { try { cb(data) } catch {} }
    ipcRenderer.on('desktop:execute-prompt', handler)
    return () => ipcRenderer.removeListener('desktop:execute-prompt', handler)
  },
})

// Desktop AI Companion & Screen-Watcher bridge
contextBridge.exposeInMainWorld('__YOGATIK_COMPANION__', {
  captureScreen: () => ipcRenderer.invoke('desktop:captureScreen'),
  snapshotWindow: () => ipcRenderer.invoke('desktop:snapshotWindow'),
  getActiveWindow: () => ipcRenderer.invoke('desktop:getActiveWindow'),
  inspectControls: (pid) => ipcRenderer.invoke('companion:inspectControls', pid),
  invalidateControls: () => ipcRenderer.invoke('companion:invalidateControls'),
  onWindowSnapshot: (cb) => {
    const handler = (_e, payload) => { try { cb(payload) } catch { /* ignore */ } }
    ipcRenderer.on('window-snapshot', handler)
    return () => ipcRenderer.removeListener('window-snapshot', handler)
  },
  setCompanionMode: (enable) => ipcRenderer.invoke('desktop:setCompanionMode', enable),
  executeAction: (action) => ipcRenderer.invoke('desktop:executeAction', action),
  onToggleHotkey: (cb) => {
    const handler = () => { try { cb() } catch { /* ignore */ } }
    ipcRenderer.on('toggle-companion-hotkey', handler)
    return () => ipcRenderer.removeListener('toggle-companion-hotkey', handler)
  },
  onModeChanged: (cb) => {
    const handler = (_e, active) => { try { cb(active) } catch { /* ignore */ } }
    ipcRenderer.on('companion-mode-changed', handler)
    return () => ipcRenderer.removeListener('companion-mode-changed', handler)
  },
})

// Precise cross-app input for the companion (mouse click/move/scroll, keys).
// The model points into the last screen_inspect image; convert those image
// pixels to the primary display's physical pixel coordinates before dispatch.
let computerScreenFrame = null
function screenFrameError() {
  if (!computerScreenFrame) return 'Inspect the screen before using mouse or keyboard controls; there is no current screenshot frame.'
  if (Date.now() - computerScreenFrame.capturedAt > 30000) return 'The screen screenshot is more than 30 seconds old. Inspect it again before acting.'
  return null
}
function toDisplayPoint(x, y) {
  const frame = computerScreenFrame
  const frameError = screenFrameError()
  if (frameError) return { error: frameError }
  const imageX = Number(x)
  const imageY = Number(y)
  if (!Number.isFinite(imageX) || !Number.isFinite(imageY) || imageX < 0 || imageY < 0 || imageX >= frame.imageWidth || imageY >= frame.imageHeight) {
    return { error: `Coordinates must fall inside the latest ${frame.imageWidth}x${frame.imageHeight} screen screenshot.` }
  }
  return {
    x: frame.displayOriginX + Math.round(imageX * frame.displayWidth / frame.imageWidth),
    y: frame.displayOriginY + Math.round(imageY * frame.displayHeight / frame.imageHeight),
  }
}
contextBridge.exposeInMainWorld('__YOGATIK_COMPANION_INPUT__', {
  setScreenFrame: (frame) => {
    const imageWidth = Number(frame?.imageWidth)
    const imageHeight = Number(frame?.imageHeight)
    const displayWidth = Number(frame?.displayWidth)
    const displayHeight = Number(frame?.displayHeight)
    const displayOriginX = Number(frame?.displayOriginX) || 0
    const displayOriginY = Number(frame?.displayOriginY) || 0
    const capturedAt = Number(frame?.capturedAt)
    computerScreenFrame = [imageWidth, imageHeight, displayWidth, displayHeight, displayOriginX, displayOriginY, capturedAt]
      .every(Number.isFinite) && imageWidth > 0 && imageHeight > 0 && displayWidth > 0 && displayHeight > 0
      ? { imageWidth, imageHeight, displayWidth, displayHeight, displayOriginX, displayOriginY, capturedAt }
      : null
    return Boolean(computerScreenFrame)
  },
  invalidateScreenFrame: () => { computerScreenFrame = null; return true },
  move: async (x, y) => {
    const point = toDisplayPoint(x, y)
    if (point.error) return { success: false, error: point.error }
    const result = await ipcRenderer.invoke('companion:move', point)
    computerScreenFrame = null
    return result
  },
  click: async (opts = {}) => {
    const point = toDisplayPoint(opts.x, opts.y)
    if (point.error) return { success: false, error: point.error }
    const result = await ipcRenderer.invoke('companion:click', { ...opts, ...point })
    computerScreenFrame = null
    return result
  },
  clickRef: async (ref) => {
    const result = await ipcRenderer.invoke('companion:clickRef', ref)
    computerScreenFrame = null
    return result
  },
  typeRef: async (ref, text) => {
    const result = await ipcRenderer.invoke('companion:typeRef', { ref, text })
    computerScreenFrame = null
    return result
  },
  scroll: async (amount, x, y) => {
    if (x == null && y == null) {
      const frameError = screenFrameError()
      if (frameError) return { success: false, error: frameError }
      const result = await ipcRenderer.invoke('companion:scroll', { amount })
      computerScreenFrame = null
      return result
    }
    const point = toDisplayPoint(x, y)
    if (point.error) return { success: false, error: point.error }
    const result = await ipcRenderer.invoke('companion:scroll', { amount, ...point })
    computerScreenFrame = null
    return result
  },
  key: async (combo) => {
    const frameError = screenFrameError()
    if (frameError) return { success: false, error: frameError }
    const result = await ipcRenderer.invoke('companion:key', combo)
    computerScreenFrame = null
    return result
  },
})

// Local search sidecar bridge
contextBridge.exposeInMainWorld('__YOGATIK_SEARCH__', {
  search: (query, options) => ipcRenderer.invoke('local-search', query, options),
})

// Terminal execution bridge for local shell commands.
//
// ONE TIMELINE PER CHAT, written by the agent AND the human. `exec` is the
// agent's path (terminal_run); `run` is the drawer's. Both produce blocks on
// the same stream, which is what makes the model's shell watchable.
contextBridge.exposeInMainWorld('__YOGATIK_TERMINAL__', {
  exec: (command, options) => ipcRenderer.invoke('terminal:exec', { command, ...options }),

  session: (ctx) => ipcRenderer.invoke('terminal:session', { ctx }),
  run: (p) => ipcRenderer.invoke('terminal:run', p || {}),
  stop: (id) => ipcRenderer.invoke('terminal:stop', { id }),
  clear: (ctx) => ipcRenderer.invoke('terminal:clear', { ctx }),

  // Tier 2 — only meaningful when node-pty is installed. `session()` reports
  // ptyAvailable so the UI can say which tier it is on rather than offering an
  // interactive prompt that silently swallows every keystroke.
  attach: (p) => ipcRenderer.invoke('terminal:attach', p || {}),
  ptyWrite: (p) => ipcRenderer.invoke('terminal:pty-write', p || {}),
  ptyResize: (p) => ipcRenderer.invoke('terminal:pty-resize', p || {}),
  ptyKill: (p) => ipcRenderer.invoke('terminal:pty-kill', p || {}),

  /** A block started, or finished. Carries the whole serialized block. */
  onBlock: (cb) => {
    const handler = (_e, payload) => { try { cb(payload) } catch { /* ignore */ } }
    ipcRenderer.on('terminal:block', handler)
    return () => ipcRenderer.removeListener('terminal:block', handler)
  },
  /** Coalesced output for a running block: { chatId, blockId, chunk }. */
  onOutput: (cb) => {
    const handler = (_e, payload) => { try { cb(payload) } catch { /* ignore */ } }
    ipcRenderer.on('terminal:output', handler)
    return () => ipcRenderer.removeListener('terminal:output', handler)
  },
  onPtyData: (cb) => {
    const handler = (_e, payload) => { try { cb(payload) } catch { /* ignore */ } }
    ipcRenderer.on('terminal:pty-data', handler)
    return () => ipcRenderer.removeListener('terminal:pty-data', handler)
  },
  onPtyExit: (cb) => {
    const handler = (_e, payload) => { try { cb(payload) } catch { /* ignore */ } }
    ipcRenderer.on('terminal:pty-exit', handler)
    return () => ipcRenderer.removeListener('terminal:pty-exit', handler)
  },
})

// Native-menu actions (New Chat / Settings / Grant Folder / update-ready / palette / arena) → renderer.
contextBridge.exposeInMainWorld('__YOGATIK_LINKS__', {
  /** Tell main the renderer can receive links; returns one that arrived first. */
  ready: () => ipcRenderer.invoke('deeplink:ready'),
  /** Subscribe to yogatik:// links that arrive while the app is running. */
  on(cb) {
    const handler = (_e, link) => { try { cb(link) } catch { /* ignore */ } }
    ipcRenderer.on('deep-link', handler)
    return () => ipcRenderer.removeListener('deep-link', handler)
  },
  recent: {
    list: () => ipcRenderer.invoke('recent:list'),
    add: (path) => ipcRenderer.invoke('recent:add', { path }),
    clear: () => ipcRenderer.invoke('recent:clear'),
  },
})

contextBridge.exposeInMainWorld('__YOGATIK_MENU__', {
  on(cb) {
    const handler = (_e, action) => { try { cb(action) } catch { /* ignore */ } }
    ipcRenderer.on('menu', handler)
    return () => ipcRenderer.removeListener('menu', handler)
  },
})

// Fire a native OS notification. Accepts either the legacy (title, body) form or
// a single rich-options object { title, body, actions, hasReply, silent }.
contextBridge.exposeInMainWorld('__YOGATIK_NOTIFY__', (titleOrOpts, body) =>
  ipcRenderer.invoke('notify',
    typeof titleOrOpts === 'object' && titleOrOpts !== null
      ? titleOrOpts
      : { title: titleOrOpts, body }))

// Listen for rich-notification actions (button click / inline reply).
contextBridge.exposeInMainWorld('__YOGATIK_NOTIFY_ACTIONS__', {
  on(cb) {
    const handler = (_e, payload) => { try { cb(payload) } catch { /* ignore */ } }
    ipcRenderer.on('notification-action', handler)
    return () => ipcRenderer.removeListener('notification-action', handler)
  },
})

// OS-encrypted key vault (safeStorage). db.js wraps apikey_* settings through this.
contextBridge.exposeInMainWorld('__YOGATIK_KEYCHAIN__', {
  available: () => ipcRenderer.invoke('keychain:available'),
  encrypt: (plain) => ipcRenderer.invoke('keychain:encrypt', plain),
  decrypt: (value) => ipcRenderer.invoke('keychain:decrypt', value),
})

// Clipboard read + rolling history (browser can't read history or off-focus).
contextBridge.exposeInMainWorld('__YOGATIK_CLIPBOARD__', {
  read: () => ipcRenderer.invoke('clipboard:read'),
  write: (text) => ipcRenderer.invoke('clipboard:write', text),
  history: (limit) => ipcRenderer.invoke('clipboard:history', limit),
  clear: () => ipcRenderer.invoke('clipboard:clear'),
  onChange: (cb) => {
    const handler = (_e, payload) => { try { cb(payload) } catch { /* ignore */ } }
    ipcRenderer.on('clipboard-changed', handler)
    return () => ipcRenderer.removeListener('clipboard-changed', handler)
  },
  // Ctrl+Alt+C sends the copied selection to the renderer as a ready prompt.
  onSelectionHotkey: (cb) => {
    const handler = (_e, payload) => { try { cb(payload) } catch { /* ignore */ } }
    ipcRenderer.on('clipboard-selection-hotkey', handler)
    return () => ipcRenderer.removeListener('clipboard-selection-hotkey', handler)
  },
})

// File-system watcher (scoped to the granted folder).
contextBridge.exposeInMainWorld('__YOGATIK_WATCHER__', {
  start: (path, options) => ipcRenderer.invoke('watcher:start', { path, ...(options || {}) }),
  stop: (id) => ipcRenderer.invoke('watcher:stop', id),
  stopAll: () => ipcRenderer.invoke('watcher:stopAll'),
  list: () => ipcRenderer.invoke('watcher:list'),
  onChange: (cb) => {
    const handler = (_e, payload) => { try { cb(payload) } catch { /* ignore */ } }
    ipcRenderer.on('fs-changed', handler)
    return () => ipcRenderer.removeListener('fs-changed', handler)
  },
})

// Power / idle monitor.
contextBridge.exposeInMainWorld('__YOGATIK_POWER__', {
  getState: () => ipcRenderer.invoke('power:get-state'),
  onEvent: (cb) => {
    const handler = (_e, payload) => { try { cb(payload) } catch { /* ignore */ } }
    ipcRenderer.on('power-event', handler)
    return () => ipcRenderer.removeListener('power-event', handler)
  },
})

// Native file dialogs (real OS paths).
contextBridge.exposeInMainWorld('__YOGATIK_DIALOG__', {
  openFile: (opts) => ipcRenderer.invoke('dialog:open-file', opts || {}),
  openFiles: (opts) => ipcRenderer.invoke('dialog:open-files', opts || {}),
  saveFile: (opts) => ipcRenderer.invoke('dialog:save-file', opts || {}),
  pickFolder: (opts) => ipcRenderer.invoke('dialog:pick-folder', opts || {}),
  readPicked: (path) => ipcRenderer.invoke('dialog:read-picked', path),
})

// Real browser the agent can drive and the user can watch. Web builds have no
// equivalent — cross-origin iframes are refused and opaque.
contextBridge.exposeInMainWorld('__YOGATIK_BROWSER__', {
  navigate: (p) => ipcRenderer.invoke('browser:navigate', p || {}),
  read: (p) => ipcRenderer.invoke('browser:read', p || {}),
  inspect: (p) => ipcRenderer.invoke('browser:inspect', p || {}),
  click: (p) => ipcRenderer.invoke('browser:click', p || {}),
  type: (p) => ipcRenderer.invoke('browser:type', p || {}),
  key: (p) => ipcRenderer.invoke('browser:key', p || {}),
  scroll: (p) => ipcRenderer.invoke('browser:scroll', p || {}),
  screenshot: (p) => ipcRenderer.invoke('browser:screenshot', p || {}),
  newTab: (p) => ipcRenderer.invoke('browser:new-tab', p || {}),
  listTabs: (p) => ipcRenderer.invoke('browser:list-tabs', p || {}),
  selectTab: (p) => ipcRenderer.invoke('browser:select-tab', p || {}),
  closeTab: (p) => ipcRenderer.invoke('browser:close-tab', p || {}),
  history: (p) => ipcRenderer.invoke('browser:history', p || {}),
  reload: (p) => ipcRenderer.invoke('browser:reload', p || {}),
  hover: (p) => ipcRenderer.invoke('browser:hover', p || {}),
  pdf: (p) => ipcRenderer.invoke('browser:pdf', p || {}),
  // A <select> has no input-event path: the native dropdown is an OS popup that
  // sendInputEvent cannot reach, so typing at one did nothing while reporting
  // success. Every form with a country/quantity/date dropdown was unfillable.
  select: (p) => ipcRenderer.invoke('browser:select', p || {}),
  // Real file inputs, real request logging — via Electron's own CDP bridge
  // (webContents.debugger), not a second bundled browser engine.
  upload: (p) => ipcRenderer.invoke('browser:upload', p || {}),
  network: (p) => ipcRenderer.invoke('browser:network', p || {}),
  cookies: (p) => ipcRenderer.invoke('browser:cookies', p || {}),
  storage: (p) => ipcRenderer.invoke('browser:storage', p || {}),
  // These three were advertised by the tool schema and had NO bridge method,
  // so `evaluate` and `extract_text` answered "not supported by this browser
  // bridge version" and `wait_for` silently degraded to matching a CSS
  // selector against the accessibility tree.
  evaluate: (p) => ipcRenderer.invoke('browser:evaluate', p || {}),
  getPageHtml: (p) => ipcRenderer.invoke('browser:get-html', p || {}),
  waitFor: (p) => ipcRenderer.invoke('browser:wait-for', p || {}),
  // The page's OWN console + a one-call "is this page working" report. The
  // model was inventing `window.__errors` because neither existed.
  consoleLogs: (p) => ipcRenderer.invoke('browser:console', p || {}),
  diagnose: (p) => ipcRenderer.invoke('browser:diagnose', p || {}),
  assert: (p) => ipcRenderer.invoke('browser:assert', p || {}),
  auditA11y: (p) => ipcRenderer.invoke('browser:audit-a11y', p || {}),
  setMode: (p) => ipcRenderer.invoke('browser:set-mode', p || {}),
  setBounds: (p) => ipcRenderer.invoke('browser:set-bounds', p || {}),
  setDetached: (p) => ipcRenderer.invoke('browser:set-detached', p || {}),
  close: (p) => ipcRenderer.invoke('browser:close', p || {}),
  // Panel-mode chrome (the React toolbar, not a dedicated window) has no
  // equivalent of window mode's executeJavaScript push, so it gets a real
  // IPC event instead — getNavState seeds it on mount, onNavState keeps it
  // live. Same shape as __YOGATIK_MENU__'s on(cb)/unsubscribe pattern.
  getNavState: (p) => ipcRenderer.invoke('browser:get-nav-state', p || {}),
  onNavState: (cb) => {
    const handler = (_e, payload) => { try { cb(payload) } catch { /* ignore */ } }
    ipcRenderer.on('browser:nav-state', handler)
    return () => ipcRenderer.removeListener('browser:nav-state', handler)
  },
  zoom: (p) => ipcRenderer.invoke('browser:zoom', p || {}),
  find: (p) => ipcRenderer.invoke('browser:find', p || {}),
  findStop: (p) => ipcRenderer.invoke('browser:find-stop', p || {}),
  // Ctrl/Cmd+F pressed INSIDE a page never reaches the panel (a WebContentsView
  // is its own top-level browsing context) — main intercepts it and pushes
  // this event so the panel opens ITS find bar instead of the shortcut doing
  // nothing.
  onOpenFind: (cb) => {
    const handler = (_e, payload) => { try { cb(payload) } catch { /* ignore */ } }
    ipcRenderer.on('browser:open-find', handler)
    return () => ipcRenderer.removeListener('browser:open-find', handler)
  },
  // Ctrl/Cmd+L inside a WebContentsView never reaches the panel's React
  // address bar. Main pushes this event the same way it pushes open-find.
  onFocusAddress: (cb) => {
    const handler = (_e, payload) => { try { cb(payload) } catch { /* ignore */ } }
    ipcRenderer.on('browser:focus-address', handler)
    return () => ipcRenderer.removeListener('browser:focus-address', handler)
  },
  downloads: (p) => ipcRenderer.invoke('browser:downloads', p || {}),
  cancelDownload: (p) => ipcRenderer.invoke('browser:cancel-download', p || {}),
  openDownload: (p) => ipcRenderer.invoke('browser:open-download', p || {}),
  showDownload: (p) => ipcRenderer.invoke('browser:show-download', p || {}),
  onDownload: (cb) => {
    const handler = (_e, payload) => { try { cb(payload) } catch { /* ignore */ } }
    ipcRenderer.on('browser:download', handler)
    return () => ipcRenderer.removeListener('browser:download', handler)
  },
  takeWheel: (p) => ipcRenderer.invoke('browser:take-wheel', p || {}),
  releaseWheel: (p) => ipcRenderer.invoke('browser:release-wheel', p || {}),
  pickElement: (p) => ipcRenderer.invoke('browser:pick-element', p || {}),
  setViewport: (p) => ipcRenderer.invoke('browser:set-viewport', p || {}),
})

// The floating companion window (always-on-top mini assistant).
contextBridge.exposeInMainWorld('__YOGATIK_COMPANION_WIN__', {
  toggle: () => ipcRenderer.invoke('companion:toggle'),
  show: () => ipcRenderer.invoke('companion:show'),
  hide: () => ipcRenderer.invoke('companion:hide'),
  close: () => ipcRenderer.invoke('companion:close'),
  resize: (p) => ipcRenderer.invoke('companion:resize', p || {}),
  setAlwaysOnTop: (on) => ipcRenderer.invoke('companion:set-always-on-top', { on }),
  // Ctrl+Alt+C relays the foreground selection HERE when the companion is the
  // window on screen, so acting on a selection never means going back to the app.
  onSelection: (cb) => {
    const handler = (_e, payload) => { try { cb(payload) } catch { /* ignore */ } }
    ipcRenderer.on('clipboard-selection-hotkey', handler)
    return () => ipcRenderer.removeListener('clipboard-selection-hotkey', handler)
  },
})

// Process manager (list + guarded kill).
contextBridge.exposeInMainWorld('__YOGATIK_PROCESS__', {
  list: (opts) => ipcRenderer.invoke('process:list', opts || {}),
  kill: (pid) => ipcRenderer.invoke('process:kill', pid),
})

// NOTE: the old __YOGATIK_PTY__ bridge (pty:available/spawn/write/resize/kill)
// was removed here 2026-08-25 when the interactive PTY moved into
// terminalSession.cjs as "tier 2" — main.cjs no longer registers those pty:*
// handlers (see electron/pty.cjs, kept only as a retired stub). A bridge
// whose handlers do not exist answers every call with "No handler
// registered", so it must not be re-added; use __YOGATIK_TERMINAL__'s
// ptyWrite/ptyResize/ptyKill (terminal:pty-*) instead.

// Local (stdio) MCP servers — spawn & talk to local MCP servers the browser
// can't reach. mcp.js routes transport:'stdio' entries through this.
contextBridge.exposeInMainWorld('__YOGATIK_MCP_STDIO__', {
  start: (opts) => ipcRenderer.invoke('mcp-stdio:start', opts || {}),
  rpc: (id, method, params) => ipcRenderer.invoke('mcp-stdio:rpc', { id, method, params }),
  notify: (id, method, params) => ipcRenderer.invoke('mcp-stdio:notify', { id, method, params }),
  stop: (id) => ipcRenderer.invoke('mcp-stdio:stop', id),
})

// Licence / entitlement. These four are FREE in the capability matrix on
// purpose: buying is not a paid feature, and a locked app that cannot reach its
// own upgrade screen is a dead end.
contextBridge.exposeInMainWorld('__YOGATIK_ENTITLEMENT__', {
  get: () => ipcRenderer.invoke('entitlement:get'),
  refresh: (opts) => ipcRenderer.invoke('entitlement:refresh', opts || {}),
  checkout: (url) => ipcRenderer.invoke('entitlement:checkout', { url }),
  signOut: () => ipcRenderer.invoke('entitlement:sign-out'),
  onChange: (cb) => {
    const handler = (_e, payload) => { try { cb(payload) } catch { /* ignore */ } }
    ipcRenderer.on('entitlement-changed', handler)
    return () => ipcRenderer.removeListener('entitlement-changed', handler)
  },
})

// Real OS path for a File dropped onto the window (web gives only opaque blobs).
contextBridge.exposeInMainWorld('__YOGATIK_DND__', {
  getPathForFile: (file) => {
    try { return webUtils.getPathForFile(file) } catch { return null }
  },
})

// Zero-touch Ollama daemon manager.
// The main process handles spawn / pull / progress — the renderer just calls these.
contextBridge.exposeInMainWorld('__YOGATIK_OLLAMA__', {
  /** { installed, running, models: [{name,size,modified}], bin } */
  status: () => ipcRenderer.invoke('ollama:status'),
  /** Start the daemon if not running. Returns { ok, already, error? } */
  start: () => ipcRenderer.invoke('ollama:start'),
  /** [{name,size,modified}] — models already pulled to disk */
  list: () => ipcRenderer.invoke('ollama:list'),
  /** Pull a model. Progress comes via onPullProgress. Returns { ok } */
  pull: (model) => ipcRenderer.invoke('ollama:pull', { model }),
  /** Cancel an in-progress pull */
  cancel: (model) => ipcRenderer.invoke('ollama:cancel', { model }),
  /** Subscribe to pull progress: { model, status, percent } */
  onPullProgress: (cb) => {
    const handler = (_e, payload) => { try { cb(payload) } catch {} }
    ipcRenderer.on('ollama:pull-progress', handler)
    return () => ipcRenderer.removeListener('ollama:pull-progress', handler)
  },
  /** Direct native IPC chat completion stream from main process */
  chatStream: ({ model, messages, temperature, maxTokens, tools, options, onChunk, onToolCall, onDone, onError, signal }) => {
    const id = `ollama_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    const onChunkHandler = (_e, payload) => { try { onChunk?.(payload) } catch {} }
    const onToolHandler = (_e, payload) => { try { onToolCall?.(payload) } catch {} }
    const onDoneHandler = (_e, telemetry) => {
      cleanup()
      try { onDone?.(telemetry) } catch {}
    }
    const onErrorHandler = (_e, err) => {
      cleanup()
      try { onError?.(new Error(err?.message || 'Ollama stream failed')) } catch {}
    }

    const cleanup = () => {
      ipcRenderer.removeListener(`ollama:chat-chunk:${id}`, onChunkHandler)
      ipcRenderer.removeListener(`ollama:chat-tool:${id}`, onToolHandler)
      ipcRenderer.removeListener(`ollama:chat-done:${id}`, onDoneHandler)
      ipcRenderer.removeListener(`ollama:chat-error:${id}`, onErrorHandler)
      signal?.removeEventListener('abort', onAbort)
    }

    const onAbort = () => {
      cleanup()
      ipcRenderer.invoke('ollama:chat-abort', { id }).catch(() => {})
    }

    if (signal?.aborted) {
      onAbort()
      return () => {}
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    ipcRenderer.on(`ollama:chat-chunk:${id}`, onChunkHandler)
    ipcRenderer.on(`ollama:chat-tool:${id}`, onToolHandler)
    ipcRenderer.on(`ollama:chat-done:${id}`, onDoneHandler)
    ipcRenderer.on(`ollama:chat-error:${id}`, onErrorHandler)

    ipcRenderer.invoke('ollama:chat-stream', {
      id, model, messages, temperature, maxTokens, tools, options
    }).catch(err => {
      cleanup()
      onError?.(err)
    })

    return onAbort
  },
  abortChat: (id) => ipcRenderer.invoke('ollama:chat-abort', { id }),
})

// Zero-touch ComfyUI manager — local image/video generation. The main process
// handles detect/spawn/submit/poll/fetch; the renderer only sees bytes.
contextBridge.exposeInMainWorld('__YOGATIK_COMFY__', {
  /** { installed, running, root, port, checkpoints, svdCheckpoints, samplers, schedulers, videoModels, runtime, diagnostics } */
  status: () => ipcRenderer.invoke('comfy:status'),
  /** Point Yogatik at an existing ComfyUI install folder. { ok, status? , error? } */
  setRoot: (root) => ipcRenderer.invoke('comfy:set-root', { root }),
  /** Start the managed server if a root is configured and nothing is running. */
  start: () => ipcRenderer.invoke('comfy:start'),
  /** txt2img. Returns { success, bytes (base64), mime, filename, seed, width, height } */
  generateImage: (args) => ipcRenderer.invoke('comfy:generate-image', args || {}),
  /** anime txt2img. Returns { success, bytes (base64), mime, filename, seed, width, height } */
  generateImageAnime: (args) => ipcRenderer.invoke('comfy:generate-image-anime', args || {}),
  /** img2vid (Stable Video Diffusion). Returns { success, bytes (base64 WEBP), mime, filename, seed, fps, frames } */
  generateVideo: (args) => ipcRenderer.invoke('comfy:generate-video', args || {}),
  /** Hunyuan text-to-video. Returns an MP4 clip plus generation settings. */
  generateVideoFromText: (args) => ipcRenderer.invoke('comfy:generate-video-from-text', args || {}),
  executeWorkflow: (args) => ipcRenderer.invoke('comfy:execute-workflow', args || {}),
  /** Best-effort interrupt of whatever ComfyUI is currently running. */
  cancel: () => ipcRenderer.invoke('comfy:cancel'),
  onProgress: (cb) => {
    const handler = (_e, payload) => { try { cb(payload) } catch {} }
    ipcRenderer.on('comfy:progress', handler)
    return () => ipcRenderer.removeListener('comfy:progress', handler)
  },
})

// Built-in local PyTorch + Diffusers engine inside Yogatik (no external ComfyUI needed)
contextBridge.exposeInMainWorld('__YOGATIK_DIFFUSION__', {
  status: () => ipcRenderer.invoke('diffusion:status'),
  installRuntime: () => ipcRenderer.invoke('diffusion:install-runtime'),
  start: () => ipcRenderer.invoke('diffusion:start'),
  stop: () => ipcRenderer.invoke('diffusion:stop'),
  cancel: () => ipcRenderer.invoke('diffusion:cancel'),
  addModelsDir: (dir) => ipcRenderer.invoke('diffusion:add-models-dir', { dir }),
  removeModelsDir: (dir) => ipcRenderer.invoke('diffusion:remove-models-dir', { dir }),
  downloadModel: (repo) => ipcRenderer.invoke('diffusion:download-model', { repo }),
  generateImage: (args) => ipcRenderer.invoke('diffusion:generate-image', args || {}),
  generateVideo: (args) => ipcRenderer.invoke('diffusion:generate-video', args || {}),
  executeWorkflow: (args) => ipcRenderer.invoke('diffusion:execute-workflow', args || {}),
  catalog: () => ipcRenderer.invoke('diffusion:catalog'),
  compileCanvas: (canvas) => ipcRenderer.invoke('diffusion:compile-canvas', { canvas }),
  importApi: (workflow) => ipcRenderer.invoke('diffusion:import-api', { workflow }),
  onProgress: (cb) => {
    const handler = (_e, payload) => { try { cb(payload) } catch {} }
    ipcRenderer.on('diffusion:progress', handler)
    return () => ipcRenderer.removeListener('diffusion:progress', handler)
  },
})

// Cast Yogatik's own generated media to a UPnP/DLNA TV on the LAN. No
// external app and no ffmpeg — see castCore.cjs for why neither is needed.
contextBridge.exposeInMainWorld('__YOGATIK_CAST__', {
  /** Sends one SSDP search and waits ~2.5s. { success, devices: [{id,friendlyName,modelName,canVolume}] } */
  discover: (args) => ipcRenderer.invoke('cast:discover', args || {}),
  /** Devices already found by the last discover — no new network round-trip. */
  listDevices: () => ipcRenderer.invoke('cast:list-devices'),
  /** { deviceId, bytesBase64? | filePath?, filename, mime?, title? } → { success, device, url } */
  cast: (args) => ipcRenderer.invoke('cast:cast', args || {}),
  pause: (args) => ipcRenderer.invoke('cast:pause', args || {}),
  resume: (args) => ipcRenderer.invoke('cast:resume', args || {}),
  stop: (args) => ipcRenderer.invoke('cast:stop', args || {}),
  setVolume: (args) => ipcRenderer.invoke('cast:set-volume', args || {}),
  status: (args) => ipcRenderer.invoke('cast:status', args || {}),
})

// Scheduler/Cron Daemon bridge
contextBridge.exposeInMainWorld('__YOGATIK_SCHEDULER__', {
  // Job management
  getJobs: () => ipcRenderer.invoke('scheduler:get-jobs'),
  createJob: (jobData) => ipcRenderer.invoke('scheduler:create-job', jobData),
  updateJob: (id, updates) => ipcRenderer.invoke('scheduler:update-job', { id, updates }),
  deleteJob: (id) => ipcRenderer.invoke('scheduler:delete-job', id),
  toggleJob: (id) => ipcRenderer.invoke('scheduler:toggle-job', id),
  runJobNow: (id) => ipcRenderer.invoke('scheduler:run-now', id),
  parseSchedule: (natural) => ipcRenderer.invoke('scheduler:parse-schedule', natural),
  getJobLogs: (id) => ipcRenderer.invoke('scheduler:get-job-logs', id),
  
  // Listen for job execution requests from main process
  onExecuteJob: (cb) => {
    const handler = (_e, data) => { try { cb(data) } catch { /* ignore */ } }
    ipcRenderer.on('scheduler:execute-job', handler)
    return () => ipcRenderer.removeListener('scheduler:execute-job', handler)
  },
  
  // Send job result back to main
  sendJobResult: (channel, result) => ipcRenderer.send(channel, result),
})

// Sub-Agent Runner bridge
contextBridge.exposeInMainWorld('__YOGATIK_SUBAGENT__', {
  spawn: (agentId, config) => ipcRenderer.invoke('subagent:spawn', { agentId, config }),
  execute: (agentId, task, options) => ipcRenderer.invoke('subagent:execute', { agentId, task, options }),
  status: (agentId) => ipcRenderer.invoke('subagent:status', agentId),
  list: () => ipcRenderer.invoke('subagent:list'),
  kill: (agentId) => ipcRenderer.invoke('subagent:kill', agentId),
  
  // Python RPC
  python: {
    execute: (agentId, code, files) => ipcRenderer.invoke('subagent:python:execute', { agentId, code, files }),
    install: (agentId, packages) => ipcRenderer.invoke('subagent:python:install', { agentId, packages }),
    reset: (agentId) => ipcRenderer.invoke('subagent:python:reset', agentId),
    namespace: (agentId) => ipcRenderer.invoke('subagent:python:namespace', agentId),
  }
})

// Desktop Native BitTorrent Engine bridge
contextBridge.exposeInMainWorld('__YOGATIK_TORRENT__', {
  add: (opts) => ipcRenderer.invoke('torrent:add', opts),
  list: () => ipcRenderer.invoke('torrent:list'),
  getFiles: (opts) => ipcRenderer.invoke('torrent:getFiles', opts),
  setExpandedHashes: (opts) => ipcRenderer.invoke('torrent:setExpandedHashes', opts),
  pause: (opts) => ipcRenderer.invoke('torrent:pause', opts),
  resume: (opts) => ipcRenderer.invoke('torrent:resume', opts),
  forceStart: (opts) => ipcRenderer.invoke('torrent:forceStart', opts),
  boost: (opts) => ipcRenderer.invoke('torrent:boost', opts),
  setStrategy: (opts) => ipcRenderer.invoke('torrent:setStrategy', opts),
  remove: (opts) => ipcRenderer.invoke('torrent:remove', opts),
  openFolder: (opts) => ipcRenderer.invoke('torrent:openFolder', opts),
  getDefaultPath: () => ipcRenderer.invoke('torrent:getDefaultPath'),
  setConcurrency: (opts) => ipcRenderer.invoke('torrent:setConcurrency', opts),
  getConfig: () => ipcRenderer.invoke('torrent:getConfig'),
  onUpdate: (cb) => {
    const handler = (_e, data) => { try { cb(data) } catch { /* ignore */ } }
    ipcRenderer.send('torrent:subscribe')
    ipcRenderer.on('torrent:update', handler)
    return () => {
      ipcRenderer.removeListener('torrent:update', handler)
      ipcRenderer.send('torrent:unsubscribe')
    }
  }
})

// Portable config bridge
contextBridge.exposeInMainWorld('__YOGATIK_CONFIG__', {
  load: (cwd) => ipcRenderer.invoke('yogatik:loadConfig', { cwd }),
  save: (config, cwd) => ipcRenderer.invoke('yogatik:saveConfig', { config, cwd }),
})

// Headless mode bridge
contextBridge.exposeInMainWorld('__YOGATIK_HEADLESS__', {
  sendResult: (result) => ipcRenderer.send('headless:result', result),
  sendError: (error) => ipcRenderer.send('headless:error', error),
})

// TUI mode bridge
contextBridge.exposeInMainWorld('__YOGATIK_TUI__', {
  sendToken: (token) => ipcRenderer.send('tui:stream-token', token),
  sendDone: (content) => ipcRenderer.send('tui:stream-done', content),
  sendError: (error) => ipcRenderer.send('tui:stream-error', error),
})

// Local CLI & ACP Agent Drivers bridge (claude, codex, grok, opencode, kiro, pi, cursor, acp)
contextBridge.exposeInMainWorld('__YOGATIK_CLI_DRIVERS__', {
  detect: () => ipcRenderer.invoke('cli-drivers:detect'),
  setPath: (engine, binaryPath) => ipcRenderer.invoke('cli-drivers:set-path', { engine, binaryPath }),
  run: (opts) => ipcRenderer.invoke('cli-drivers:run', opts || {}),
  replyPermission: (opts) => ipcRenderer.invoke('cli-drivers:reply-permission', opts || {}),
  sendInput: (opts) => ipcRenderer.invoke('cli-drivers:send-input', opts || {}),
  listInstances: () => ipcRenderer.invoke('cli-drivers:list-instances'),
  saveInstance: (instance) => ipcRenderer.invoke('cli-drivers:save-instance', instance || {}),
  deleteInstance: (instanceId) => ipcRenderer.invoke('cli-drivers:delete-instance', instanceId),
  stop: (runId) => ipcRenderer.invoke('cli-drivers:stop', runId),
  list: () => ipcRenderer.invoke('cli-drivers:list'),
  onEvent: (cb) => {
    const handler = (_e, data) => { try { cb(data) } catch { /* ignore */ } }
    ipcRenderer.on('cli-drivers:event', handler)
    return () => ipcRenderer.removeListener('cli-drivers:event', handler)
  },
})

// Local HTTP + WebSocket + SSE Harness, Remote Control, Guest Links & /mcp bridge
contextBridge.exposeInMainWorld('__YOGATIK_HARNESS__', {
  start: (opts) => ipcRenderer.invoke('harness:start', opts || {}),
  stop: () => ipcRenderer.invoke('harness:stop'),
  status: () => ipcRenderer.invoke('harness:status'),
  rotatePairing: (opts) => ipcRenderer.invoke('harness:rotate-pairing', opts || {}),
  publish: (opts) => ipcRenderer.invoke('harness:publish', opts || {}),
  syncSnapshot: (snapshot) => ipcRenderer.invoke('harness:sync-snapshot', snapshot || {}),
  readTranscript: (threadId) => ipcRenderer.invoke('harness:read-transcript', threadId),
  createGuestLink: (opts) => ipcRenderer.invoke('harness:create-guest-link', opts || {}),
  listGuestLinks: () => ipcRenderer.invoke('harness:list-guest-links'),
  revokeGuestLink: (token) => ipcRenderer.invoke('harness:revoke-guest-link', token),
  listDevices: () => ipcRenderer.invoke('harness:list-devices'),
  approveDevice: (opts) => ipcRenderer.invoke('harness:approve-device', opts || {}),
  revokeDevice: (deviceId) => ipcRenderer.invoke('harness:revoke-device', deviceId),
  setRequireApproval: (flag) => ipcRenderer.invoke('harness:set-require-approval', flag),
  detectRoutes: () => ipcRenderer.invoke('harness:detect-routes'),
  onInbound: (cb) => {
    const handler = (_e, data) => { try { cb(data) } catch { /* ignore */ } }
    ipcRenderer.on('harness:inbound', handler)
    return () => ipcRenderer.removeListener('harness:inbound', handler)
  },
})

// Native Rust accelerator bridge (yogatik-accel)
contextBridge.exposeInMainWorld('__YOGATIK_RUST__', {
  status: () => ipcRenderer.invoke('rust:status'),
  tokens: (text) => ipcRenderer.invoke('rust:tokens', text),
  route: (query, hasVisual) => ipcRenderer.invoke('rust:route', query, hasVisual),
  audio: (samples, sampleRate) => ipcRenderer.invoke('rust:audio', samples, sampleRate),
  dhash: (luma, prevHex) => ipcRenderer.invoke('rust:dhash', luma, prevHex),
  topk: (queryVec, docVecs, k) => ipcRenderer.invoke('rust:topk', queryVec, docVecs, k),
})


// Media generation bridge — ComfyUI video / music / TTS
contextBridge.exposeInMainWorld('__YOGATIK_MEDIA__', {
  saveGeneratedMedia: (payload) => ipcRenderer.invoke('media:save-generated', payload),
  joinGeneratedVideos: (payload) => ipcRenderer.invoke('media:join-generated-videos', payload),
  exportMkv: (payload) => ipcRenderer.invoke('media:export-mkv', payload),
  // Long-form multi-hour video assembly (concat parts into one MP4)
  longRenderWritePart: (payload) => ipcRenderer.invoke('long-render:write-part', payload),
  longRenderFfmpeg: (args) => ipcRenderer.invoke('long-render:ffmpeg', { args }),
  longRenderCleanup: (paths) => ipcRenderer.invoke('long-render:cleanup', { paths }),
  // ── ComfyUI video ──────────────────────────────────────────────────────
  comfyStatus: () => ipcRenderer.invoke('comfy:status'),
  comfySetRoot: (root) => ipcRenderer.invoke('comfy:set-root', { root }),
  comfyStart: () => ipcRenderer.invoke('comfy:start'),
  comfyGenerateImage: (args) => ipcRenderer.invoke('comfy:generate-image', args),
  comfyGenerateImageAnime: (args) => ipcRenderer.invoke('comfy:generate-image-anime', args),
  comfyGenerateVideo: (args) => ipcRenderer.invoke('comfy:generate-video', args),
  comfyGenerateVideoFromText: (args) => ipcRenderer.invoke('comfy:generate-video-from-text', args),
  comfyMuxMp4: (args) => ipcRenderer.invoke('comfy:mux-mp4', args),
  comfyAnimePresets: () => ipcRenderer.invoke('comfy:anime-presets'),
  comfyCancel: () => ipcRenderer.invoke('comfy:cancel'),
  onComfyProgress: (cb) => {
    const handler = (_e, data) => { try { cb(data) } catch {} }
    ipcRenderer.on('comfy:progress', handler)
    return () => ipcRenderer.removeListener('comfy:progress', handler)
  },
  // ── Animation video + audio ───────────────────────────────────────────
  comfyGenerateAudio: (args) => ipcRenderer.invoke('comfy:generate-audio', args),
  comfyMuxVideoAudio: (args) => ipcRenderer.invoke('comfy:mux-video-audio', args),
  comfyGenerateAnimation: (args) => ipcRenderer.invoke('comfy:generate-animation', args),
  // ── Music ──────────────────────────────────────────────────────────────
  musicStatus: () => ipcRenderer.invoke('music:status'),
  musicSetRoot: (root) => ipcRenderer.invoke('music:set-root', { root }),
  musicStart: () => ipcRenderer.invoke('music:start'),
  musicGenerate: (args) => ipcRenderer.invoke('music:generate', args),
  musicExtend: (args) => ipcRenderer.invoke('music:extend', args),
  onMusicProgress: (cb) => {
    const handler = (_e, data) => { try { cb(data) } catch {} }
    ipcRenderer.on('music:progress', handler)
    return () => ipcRenderer.removeListener('music:progress', handler)
  },
  // ── TTS / voice-over ───────────────────────────────────────────────────
  ttsStatus: () => ipcRenderer.invoke('tts:status'),
  ttsSetRoot: (root) => ipcRenderer.invoke('tts:set-root', { root }),
  ttsStart: () => ipcRenderer.invoke('tts:start'),
  ttsSpeak: (args) => ipcRenderer.invoke('tts:speak', args),
  ttsCloneVoice: (args) => ipcRenderer.invoke('tts:clone-voice', args),
  onTtsProgress: (cb) => {
    const handler = (_e, data) => { try { cb(data) } catch {} }
    ipcRenderer.on('tts:progress', handler)
    return () => ipcRenderer.removeListener('tts:progress', handler)
  },
  // ── Movie Studio pipeline IPC ─────────────────────────────────────────
  parseMovieScript: (scriptPath) => ipcRenderer.invoke('movie:script:parse', { scriptPath }),
  startMovieFeature: (options) => ipcRenderer.invoke('movie:feature:start', options),
  getMovieFeatureStatus: () => ipcRenderer.invoke('movie:feature:status'),
  onMovieProgress: (cb) => {
    const handler = (_e, data) => { try { cb(data) } catch {} }
    ipcRenderer.on('movie:progress', handler)
    return () => ipcRenderer.removeListener('movie:progress', handler)
  },
  onMovieLog: (cb) => {
    const handler = (_e, data) => { try { cb(data) } catch {} }
    ipcRenderer.on('movie:log', handler)
    return () => ipcRenderer.removeListener('movie:log', handler)
  },
})
