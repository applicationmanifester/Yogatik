import React, { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { Files, GitBranch, Search, X } from 'lucide-react'
import ChangesPanel from './ChangesPanel'
import CodeEditorPane from './CodeEditorPane'
import WorkspaceSearch from './WorkspaceSearch'
import { listRoots, setWorkspaceContext } from '../tools/localFs'
import { nodeId } from '../workspace/treeStore'

function initialWindowState() {
  const query = new URLSearchParams(window.location.search)
  const desktop = window.__YOGATIK_DESKTOP__
  const params = desktop?.windowParams || {}
  const toolId = desktop?.windowType
    || (query.get('workspace_search') === '1' ? 'workspace_search' : 'workspace_changes')
  return {
    toolId,
    root: query.get('root') ?? params.root ?? '',
    conversationId: query.get('conversationId') ?? params.conversationId ?? '',
    projectId: query.get('projectId') ?? params.projectId ?? '',
    changesTab: query.get('changesTab') ?? params.changesTab ?? 'git',
  }
}

function slashPath(value) {
  return String(value || '').replace(/\\/g, '/').replace(/\/+$/, '')
}

function initialTheme() {
  try { return localStorage.getItem('yogatik_theme') || 'dark' } catch { return 'dark' }
}

export default function WorkspaceToolStandaloneView() {
  const [windowState, setWindowState] = useState(initialWindowState)
  const [theme, setTheme] = useState(initialTheme)
  const [editorTabs, setEditorTabs] = useState([])
  const [activeEditorTab, setActiveEditorTab] = useState(null)
  const { toolId, root, conversationId, projectId } = windowState
  const changesTab = windowState.changesTab || 'git'
  const isSearch = toolId === 'workspace_search'
  const title = isSearch ? 'File Search' : 'File Changes'

  useLayoutEffect(() => {
    document.title = `Yogatik — ${title}`
    document.documentElement.setAttribute('data-theme', theme)
    document.body.setAttribute('data-theme', theme)
    setWorkspaceContext(() => ({
      conversationId: conversationId || null,
      projectId: projectId || null,
    }))
  }, [conversationId, projectId, theme, title])

  useEffect(() => {
    const onStorage = event => {
      if (event.key === 'yogatik_theme' && event.newValue) setTheme(event.newValue)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  useEffect(() => {
    const desktop = window.__YOGATIK_DESKTOP__
    const unsubscribe = desktop?.onToolWindowParams?.(toolId, next => {
      setWindowState(current => ({ ...current, ...next }))
    })
    return () => unsubscribe?.()
  }, [toolId])

  useEffect(() => {
    if (root || !conversationId) return undefined
    let live = true
    listRoots({ conversationId, projectId }).then(roots => {
      if (!live) return
      const primary = roots.find(item => item.primary) || roots[0]
      if (primary?.path) setWindowState(current => current.root ? current : { ...current, root: primary.path })
    }).catch(() => {})
    return () => { live = false }
  }, [conversationId, projectId, root])

  useEffect(() => {
    const onKeyDown = event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'w') {
        event.preventDefault()
        window.__YOGATIK_DESKTOP__?.closeToolWindow?.(toolId)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [toolId])

  const closeWindow = () => {
    const desktop = window.__YOGATIK_DESKTOP__
    if (desktop?.closeToolWindow) desktop.closeToolWindow(toolId)
    else window.close()
  }

  const openFile = useCallback((absolutePath, name, line) => {
    const file = slashPath(absolutePath)
    const base = slashPath(root)
    const isInsideRoot = base && file.toLocaleLowerCase().startsWith(`${base.toLocaleLowerCase()}/`)
    if (!isInsideRoot) {
      window.__YOGATIK_DESKTOP__?.openPath?.(absolutePath)
      return
    }
    const relativePath = file.slice(base.length + 1)
    const rootId = `workspace-window:${base}`
    const id = nodeId(rootId, relativePath)
    setEditorTabs(current => {
      if (current.some(tab => tab.id === id)) {
        return current.map(tab => tab.id === id && line != null ? { ...tab, line } : tab)
      }
      return [...current.slice(-11), { id, path: relativePath, name, rootId, line: line ?? null }]
    })
    setActiveEditorTab(id)
  }, [root])

  const closeEditorTab = useCallback(id => {
    setEditorTabs(current => {
      const next = current.filter(tab => tab.id !== id)
      setActiveEditorTab(active => active === id ? next[next.length - 1]?.id ?? null : active)
      return next
    })
  }, [])

  return (
    <main className="ws-standalone">
      <header className="ws-standalone-head">
        <div className="ws-standalone-title">
          {isSearch ? <Search size={16} /> : <GitBranch size={16} />}
          <strong>{title}</strong>
          <span>{root ? slashPath(root).split('/').filter(Boolean).pop() : 'All granted folders'}</span>
        </div>
        <button type="button" className="ws-standalone-close" onClick={closeWindow} title={`Close ${title}`} aria-label={`Close ${title}`}>
          <X size={16} />
        </button>
      </header>
      <div className="ws-standalone-body">
        {isSearch ? (
          <section className="ws-standalone-search">
            <WorkspaceSearch key={`${conversationId}:${root}`} active root={root} onOpenFile={openFile} />
          </section>
        ) : (
          <section className="ws-standalone-changes">
            <ChangesPanel
              key={`${conversationId}:${root}`}
              tab={changesTab}
              onTab={tab => setWindowState(current => ({ ...current, changesTab: tab }))}
              root={root || null}
            />
          </section>
        )}
        {isSearch && editorTabs.length > 0 && (
          <aside className="ws-standalone-editor">
            <div className="ws-standalone-editor-title"><Files size={14} /> Open files</div>
            <CodeEditorPane
              tabs={editorTabs}
              activeId={activeEditorTab}
              onActivate={setActiveEditorTab}
              onClose={closeEditorTab}
              onCloseAll={() => { setEditorTabs([]); setActiveEditorTab(null) }}
              dark={theme !== 'light'}
            />
          </aside>
        )}
      </div>
    </main>
  )
}
