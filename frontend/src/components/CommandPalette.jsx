/**
 * CommandPalette — Unified command interface (Cmd+K)
 * Searches conversations, runs slash commands, jumps to settings, etc.
 */
import React, { useEffect, useRef, useState, useMemo } from 'react'
import {
  Search, X, Zap, Bot, Settings, FileText, Terminal, Keyboard, ChevronRight,
  MessageSquare, Folder, Tag, Sparkles, Plug, Shield, Download, Upload,
  Share2, HelpCircle, Globe, ExternalLink
} from 'lucide-react'
import { tokens } from '../design-system/tokens'
import { searchChats } from '../chatSearch'

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'

// Built-in commands & quick website destinations
const BUILTIN_COMMANDS = [
  { id: 'website-home', label: 'Yogatik Official Website', description: 'Visit https://yogatik.web.app', icon: Globe, keywords: ['website', 'site', 'yogatik', 'home', 'link', 'web', 'online'], url: 'https://yogatik.web.app' },
  { id: 'website-browser', label: 'Yogatik Standalone Privacy Browser', description: 'Open Yogatik Browser landing & web companion', icon: Globe, keywords: ['browser', 'website', 'download', 'privacy', 'web', 'tab', 'link'], url: 'https://yogatik.web.app/browser' },
  { id: 'new-chat', label: 'New Chat', description: 'Start a fresh conversation', icon: MessageSquare, keywords: ['new', 'chat', 'fresh', 'start'] },
  { id: 'search-chats', label: 'Search Conversations', description: 'Find previous conversations', icon: Search, keywords: ['search', 'find', 'history', 'conversations'] },
  { id: 'settings', label: 'Open Settings', description: 'Preferences, providers, appearance', icon: Settings, keywords: ['settings', 'preferences', 'config', 'options'] },
  { id: 'providers', label: 'Manage Providers & Keys', description: 'API keys and model configuration', icon: Plug, keywords: ['provider', 'api', 'key', 'model'] },
  { id: 'agents', label: 'Agents', description: 'Specialist AI agents & delegation', icon: Bot, keywords: ['agent', 'specialist', 'delegate'] },
  { id: 'skills', label: 'Skills & Workflows', description: 'Reusable prompts & automations', icon: Sparkles, keywords: ['skill', 'workflow', 'automation', 'prompt'] },
  { id: 'mcp', label: 'MCP Servers', description: 'Connect external tools & data', icon: Plug, keywords: ['mcp', 'server', 'tool', 'external'] },
  { id: 'terminal', label: 'Open Terminal', description: 'System terminal access', icon: Terminal, keywords: ['terminal', 'shell', 'command', 'cli'] },
  { id: 'shortcuts', label: 'Keyboard Shortcuts', description: 'View all keyboard shortcuts', icon: Keyboard, keywords: ['shortcut', 'key', 'hotkey', 'help'] },
  { id: 'export', label: 'Export Conversation', description: 'Download chat as file', icon: Download, keywords: ['export', 'download', 'save', 'file'] },
  { id: 'import', label: 'Import Conversation', description: 'Load chat from file', icon: Upload, keywords: ['import', 'load', 'restore', 'backup'] },
  { id: 'share', label: 'Share Conversation', description: 'Generate shareable link', icon: Share2, keywords: ['share', 'link', 'send'] },
  { id: 'diagnostics', label: 'Diagnostics', description: 'Errors, traces & performance', icon: Shield, keywords: ['diagnostics', 'error', 'trace', 'debug'] },
  { id: 'help', label: 'Help & Documentation', description: 'Open help center & docs', icon: HelpCircle, keywords: ['help', 'docs', 'guide', 'tutorial', 'documentation'], url: 'https://yogatik.web.app/browser' },
]

export function CommandPalette({
  isOpen = true,
  onClose,
  commands: propCommands = [],
  conversations = [],
  activeConversationId,
  onNewChat,
  onOpenChat,
  onNavigate,
  onRunCommand,
  recentCommands = [],
}) {
  const [query, setQuery] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const inputRef = useRef(null)
  const listRef = useRef(null)
  const restoreFocusRef = useRef(null)

  // Chat search beyond titles ([chat-search]): the sidebar's universal search
  // opens THIS palette, and App's openChatById exists precisely because
  // "the palette searches messages, which know their conversation but not its
  // position in the sidebar" — yet only titles were ever searched. BM25-search
  // the stored messages under the same query, debounced so a typing burst does
  // not hammer the index (chatSearch caches it internally and catches up
  // incrementally; the debounce just keeps quiet keystrokes quiet).
  const [messageHits, setMessageHits] = useState([])
  useEffect(() => {
    const q = query.trim()
    if (q.length < 2) { setMessageHits([]); return undefined }
    let alive = true
    const t = setTimeout(() => {
      searchChats(q, 6)
        .then(hits => { if (alive) setMessageHits(hits) })
        .catch(() => { if (alive) setMessageHits([]) })
    }, 150)
    return () => { alive = false; clearTimeout(t) }
  }, [query])

  useEffect(() => {
    if (isOpen) {
      restoreFocusRef.current = document.activeElement
      setQuery('')
      setSelectedIndex(0)
      setTimeout(() => inputRef.current?.focus(), 0)
    } else {
      restoreFocusRef.current?.focus?.()
    }
  }, [isOpen])

  // Combine passed application commands with built-in commands
  const allCommands = useMemo(() => {
    const list = [...BUILTIN_COMMANDS]
    const seenIds = new Set(list.map(c => c.id))
    if (Array.isArray(propCommands)) {
      for (const p of propCommands) {
        if (!p || !p.id || seenIds.has(p.id)) continue
        seenIds.add(p.id)
        list.push({
          id: p.id,
          label: p.label || p.id,
          description: p.hint || p.group || 'Action',
          icon: p.icon || (p.id.includes('browser') || p.id.includes('search') ? Globe : (p.id.includes('chat') ? MessageSquare : Zap)),
          keywords: [p.id, p.group || '', ...(p.label || '').toLowerCase().split(/\s+/)],
          run: p.run,
          url: p.url,
        })
      }
    }
    return list
  }, [propCommands])

  const filteredResults = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) {
      // Show recent commands + recent conversations
      const recentConv = conversations
        .filter(c => c.clientId !== activeConversationId)
        .slice(0, 5)
        .map(c => ({
          type: 'conversation',
          id: c.clientId,
          label: c.title || 'Untitled',
          description: c.messages?.length ? `${c.messages.length} messages` : 'Empty',
          icon: MessageSquare,
          matchScore: 0,
        }))
      
      const recentCmd = (recentCommands.length ? recentCommands : ['website-home', 'website-browser', 'new-chat', 'settings']).slice(0, 6).map(cmdId => {
        const cmd = allCommands.find(c => c.id === cmdId)
        return cmd ? { ...cmd, type: 'command', matchScore: 0 } : null
      }).filter(Boolean)
      
      return [...recentCmd, ...recentConv]
    }

    // Dynamic website URL detection
    const isUrl = /^https?:\/\//i.test(q) || /^www\./i.test(q) || /^[a-z0-9-]+(\.[a-z0-9-]+)+([\/?#].*)?$/i.test(q)
    const urlResults = []
    if (isUrl) {
      const targetUrl = q.startsWith('http://') || q.startsWith('https://') ? q : `https://${q}`
      urlResults.push({
        type: 'url',
        id: `open-url-${targetUrl}`,
        label: `Open Website: ${targetUrl}`,
        description: `Navigate directly in browser`,
        icon: Globe,
        url: targetUrl,
        matchScore: 999,
      })
    }

    // Score and filter
    const score = (item) => {
      const searchText = `${item.label} ${item.description} ${item.keywords?.join(' ') || ''}`.toLowerCase()
      if (searchText === q) return 100
      if (searchText.startsWith(q)) return 90
      if (searchText.includes(q)) return 80
      // Fuzzy match
      let score = 0
      let searchIdx = 0
      for (const char of q) {
        const found = searchText.indexOf(char, searchIdx)
        if (found === -1) return 0
        score += found === searchIdx ? 10 : 5
        searchIdx = found + 1
      }
      return score
    }

    const cmdResults = allCommands
      .map(cmd => ({ ...cmd, type: 'command', matchScore: score(cmd) }))
      .filter(r => r.matchScore > 0)
      .sort((a, b) => b.matchScore - a.matchScore)

    const convResults = conversations
      .map(c => ({
        type: 'conversation',
        id: c.clientId,
        label: c.title || 'Untitled',
        description: c.messages?.length ? `${c.messages.length} messages` : 'Empty',
        icon: MessageSquare,
        matchScore: score({ label: c.title || '', description: '', keywords: [] }),
      }))
      .filter(r => r.matchScore > 0)
      .sort((a, b) => b.matchScore - a.matchScore)
      .slice(0, 8)

    const msgResults = messageHits.map(h => ({
      type: 'message',
      id: `msg-${h.conversationId}`,
      conversationId: h.conversationId,
      label: h.title || 'Chat',
      description: `${h.role === 'user' ? 'You said' : 'This chat mentions'}: ${h.snippet}`,
      icon: MessageSquare,
      matchScore: h.score,
    }))
    return [...urlResults, ...cmdResults, ...convResults, ...msgResults].slice(0, 20)
  }, [query, allCommands, conversations, activeConversationId, recentCommands, messageHits])

  useEffect(() => {
    if (!isOpen) return
    const onKeyDown = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); return }
      if (e.key === 'ArrowDown') { e.preventDefault(); setSelectedIndex(i => Math.min(i + 1, filteredResults.length - 1)) }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSelectedIndex(i => Math.max(i - 1, 0)) }
      if (e.key === 'Enter') { e.preventDefault(); if (filteredResults[selectedIndex]) handleSelect(filteredResults[selectedIndex]) }
      if (e.key === 'Tab') { e.preventDefault(); setSelectedIndex(i => Math.min(i + 1, filteredResults.length - 1)) }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [isOpen, selectedIndex, filteredResults, onClose])

  useEffect(() => {
    const selected = listRef.current?.querySelector('[data-selected="true"]')
    selected?.scrollIntoView({ block: 'nearest' })
  }, [selectedIndex])

  const handleSelect = (item) => {
    if (item.type === 'url') {
      if (item.url) {
        if (typeof window !== 'undefined') window.open(item.url, '_blank', 'noopener,noreferrer')
        onRunCommand?.(`open-url:${item.url}`)
      }
    } else if (item.type === 'command') {
      if (typeof item.run === 'function') {
        item.run()
      } else {
        onRunCommand?.(item.id)
        switch (item.id) {
          case 'website-home':
          case 'website-browser':
          case 'help':
            if (item.url && typeof window !== 'undefined') window.open(item.url, '_blank', 'noopener,noreferrer')
            break
          case 'new-chat': onNewChat?.(); break
          case 'settings': onNavigate?.('settings'); break
          case 'providers': onNavigate?.('providers'); break
          case 'agents': onNavigate?.('agents'); break
          case 'skills': onNavigate?.('skills'); break
          case 'mcp': onNavigate?.('mcp'); break
          case 'shortcuts': onRunCommand?.('shortcuts'); break
          case 'terminal': onRunCommand?.('terminal'); break
          case 'diagnostics': onNavigate?.('diagnostics'); break
          default:
            if (item.url && typeof window !== 'undefined') {
              window.open(item.url, '_blank', 'noopener,noreferrer')
            } else {
              onNavigate?.(item.id)
            }
            break
        }
      }
    } else if (item.type === 'conversation') {
      if (onOpenChat) {
        onOpenChat(item.id)
      } else {
        onRunCommand?.(`switch-chat:${item.id}`)
      }
    } else if (item.type === 'message') {
      // A message hit names the conversation its message lives in; App's
      // openChatById loads that conversation whether or not it is in the
      // in-memory list. Its id is the DB id, which is what searchChats returns.
      if (onOpenChat) {
        onOpenChat(item.conversationId)
      } else {
        onRunCommand?.(`switch-chat:${item.conversationId}`)
      }
    }
    onClose?.()
  }

  if (!isOpen) return null

  const overlayStyle = {
    position: 'fixed',
    inset: 0,
    background: tokens.colors.overlay,
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'center',
    paddingTop: '12vh',
    zIndex: tokens.zIndex.modal,
    animation: `fadeIn ${tokens.motion.fast} ease-out`,
  }

  const paletteStyle = {
    background: tokens.colors.panel,
    border: `1px solid ${tokens.colors.border}`,
    borderRadius: tokens.radius.xl,
    boxShadow: tokens.shadow.xl,
    width: 'min(760px, calc(100vw - 32px))',
    maxHeight: 'min(70vh, 720px)',
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
    animation: `slideDown ${tokens.motion.spring}`,
  }

  const inputStyle = {
    width: '100%',
    boxSizing: 'border-box',
    height: 58,
    padding: '0 48px',
    fontSize: tokens.typography.size.base,
    fontFamily: tokens.typography.fontFamily,
    color: tokens.colors.text,
    background: tokens.colors.bgElevated,
    border: 'none',
    borderBottom: `1px solid ${tokens.colors.border}`,
    outline: 'none',
  }

  const searchIconStyle = {
    position: 'absolute',
    left: 16,
    top: '50%',
    transform: 'translateY(-50%)',
    color: tokens.colors.textMuted,
    pointerEvents: 'none',
  }

  const clearButtonStyle = {
    position: 'absolute',
    right: tokens.spacing[3],
    top: '50%',
    transform: 'translateY(-50%)',
    background: 'transparent',
    border: 'none',
    color: tokens.colors.textMuted,
    cursor: 'pointer',
    padding: tokens.spacing[1],
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  }

  const sectionStyle = {
    padding: `${tokens.spacing[2]} ${tokens.spacing[3]}`,
    fontSize: tokens.typography.size.xs,
    fontWeight: tokens.typography.weight.semibold,
    color: tokens.colors.textMuted,
    textTransform: 'uppercase',
    letterSpacing: tokens.typography.tracking.wide,
    background: tokens.colors.bgElevated,
    borderBottom: `1px solid ${tokens.colors.border}`,
  }

  const itemStyle = (selected) => ({
    display: 'flex',
    alignItems: 'center',
    boxSizing: 'border-box',
    width: '100%',
    minHeight: 58,
    gap: tokens.spacing[3],
    padding: `${tokens.spacing[2]} ${tokens.spacing[3]}`,
    margin: 0,
    cursor: 'pointer',
    background: selected ? tokens.colors.brandLight : 'transparent',
    border: `1px solid ${selected ? tokens.colors.border : 'transparent'}`,
    borderRadius: tokens.radius.md,
    color: tokens.colors.text,
    fontFamily: 'inherit',
    fontSize: tokens.typography.size.sm,
    textAlign: 'left',
    outline: 'none',
    transition: `background-color ${tokens.motion.fast}, border-color ${tokens.motion.fast}`,
  })

  const iconWrapperStyle = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 36,
    height: 36,
    borderRadius: tokens.radius.md,
    background: tokens.colors.bgElevated,
    color: tokens.colors.textSecondary,
    flexShrink: 0,
  }

  const textStyle = {
    flex: 1,
    minWidth: 0,
  }

  const labelStyle = (selected) => ({
    fontSize: tokens.typography.size.sm,
    fontWeight: tokens.typography.weight.medium,
    color: selected ? tokens.colors.text : tokens.colors.text,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  })

  const descStyle = {
    fontSize: tokens.typography.size.xs,
    color: tokens.colors.textMuted,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    marginTop: 2,
  }

  const kbdStyle = {
    fontSize: tokens.typography.size.xs,
    fontFamily: tokens.typography.fontFamilyMono,
    background: tokens.colors.bgElevated,
    border: `1px solid ${tokens.colors.border}`,
    borderRadius: tokens.radius.sm,
    padding: `${tokens.spacing[1]} ${tokens.spacing[2]}`,
    color: tokens.colors.textMuted,
    marginLeft: 'auto',
  }

  // Group results by type
  const urlResults = filteredResults.filter(r => r.type === 'url')
  const commands = filteredResults.filter(r => r.type === 'command')
  const conversationsListFull = filteredResults.filter(r => r.type === 'conversation' || r.type === 'message')

  return (
    <div style={overlayStyle} onClick={onClose} role="dialog" aria-modal="true" aria-label="Command palette">
      <div className="command-palette" style={paletteStyle} onClick={e => e.stopPropagation()}>
        <div className="command-palette-search" style={{ position: 'relative', width: '100%' }}>
          <Search className="command-palette-search-icon" size={20} style={searchIconStyle} aria-hidden="true" />
          <input
            className="command-palette-input"
            ref={inputRef}
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => { if (e.key === 'Escape') onClose() }}
            placeholder="Search chats, commands, and links…"
            style={inputStyle}
            autoComplete="off"
            spellCheck={false}
            aria-label="Command palette search"
            aria-autocomplete="list"
            aria-controls="command-results"
            aria-activedescendant={filteredResults[selectedIndex] ? `cmd-${filteredResults[selectedIndex].id}` : undefined}
          />
          {query && (
            <button
              style={clearButtonStyle}
              onClick={() => { setQuery(''); setSelectedIndex(0); inputRef.current?.focus() }}
              aria-label="Clear search"
            >
              <X size={16} />
            </button>
          )}
        </div>

        <div id="command-results" className="command-palette-results" ref={listRef} role="listbox" style={{ overflowY: 'auto', maxHeight: '60vh' }}>
          {urlResults.length > 0 && (
            <>
              <div className="command-palette-section" style={sectionStyle} role="presentation">Websites &amp; Direct Links</div>
              {urlResults.map((urlItem) => {
                const idx = filteredResults.indexOf(urlItem)
                const isSel = idx === selectedIndex
                return (
                  <button
                    type="button"
                    className="command-palette-item"
                    key={urlItem.id}
                    id={`cmd-${urlItem.id}`}
                    role="option"
                    data-selected={isSel}
                    style={itemStyle(isSel)}
                    onClick={() => handleSelect(urlItem)}
                    onMouseEnter={() => setSelectedIndex(idx)}
                  >
                    <span style={iconWrapperStyle}>
                      <Globe size={16} style={{ color: isSel ? tokens.colors.brand : '#38bdf8' }} />
                    </span>
                    <div className="command-palette-item-copy" style={textStyle}>
                      <div className="command-palette-item-label" style={labelStyle(isSel)}>{urlItem.label}</div>
                      <div className="command-palette-item-description" style={descStyle}>{urlItem.description}</div>
                    </div>
                    <ExternalLink size={14} style={{ color: tokens.colors.textMuted, marginRight: 4 }} />
                  </button>
                )
              })}
            </>
          )}

          {commands.length > 0 && (
            <>
              <div className="command-palette-section" style={sectionStyle} role="presentation">Commands</div>
              {commands.map((cmd) => {
                const idx = filteredResults.indexOf(cmd)
                const isSel = idx === selectedIndex
                const IconComponent = cmd.icon || Zap
                return (
                  <button
                    type="button"
                    className="command-palette-item"
                    key={cmd.id}
                    id={`cmd-${cmd.id}`}
                    role="option"
                    data-selected={isSel}
                    style={itemStyle(isSel)}
                    onClick={() => handleSelect(cmd)}
                    onMouseEnter={() => setSelectedIndex(idx)}
                  >
                    <span style={iconWrapperStyle}>
                      <IconComponent size={16} style={{ color: isSel ? tokens.colors.brand : tokens.colors.textSecondary }} />
                    </span>
                    <div className="command-palette-item-copy" style={textStyle}>
                      <div className="command-palette-item-label" style={labelStyle(isSel)}>{cmd.label}</div>
                      <div className="command-palette-item-description" style={descStyle}>{cmd.description}</div>
                    </div>
                    {cmd.url && <ExternalLink size={12} style={{ color: tokens.colors.textMuted, marginRight: 4 }} />}
                  </button>
                )
              })}
            </>
          )}

          {conversationsListFull.length > 0 && (
            <>
              <div className="command-palette-section" style={sectionStyle} role="presentation">{messageHits.length > 0 ? 'Conversations & Message Matches' : 'Conversations'}</div>
              {conversationsListFull.map((conv) => {
                const idx = filteredResults.indexOf(conv)
                const isSel = idx === selectedIndex
                const IconComponent = conv.icon || MessageSquare
                return (
                  <button
                    type="button"
                    className="command-palette-item"
                    key={conv.id}
                    id={`cmd-${conv.id}`}
                    role="option"
                    data-selected={isSel}
                    style={itemStyle(isSel)}
                    onClick={() => handleSelect(conv)}
                    onMouseEnter={() => setSelectedIndex(idx)}
                  >
                    <span style={iconWrapperStyle}>
                      <IconComponent size={16} style={{ color: isSel ? tokens.colors.brand : tokens.colors.textSecondary }} />
                    </span>
                    <div className="command-palette-item-copy" style={textStyle}>
                      <div className="command-palette-item-label" style={labelStyle(isSel)}>{conv.label}</div>
                      <div className="command-palette-item-description" style={descStyle}>{conv.description}</div>
                    </div>
                  </button>
                )
              })}
            </>
          )}

          {filteredResults.length === 0 && query && (
            <div style={{ padding: tokens.spacing[6], textAlign: 'center', color: tokens.colors.textMuted }}>
              No matches for "{query}"
            </div>
          )}
        </div>

        <div className="command-palette-footer" style={{ padding: tokens.spacing[3], borderTop: `1px solid ${tokens.colors.border}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: tokens.typography.size.xs, color: tokens.colors.textMuted }}>
          <span><kbd style={{ ...kbdStyle, marginLeft: 0 }}>↑↓</kbd> Navigate</span>
          <span><kbd style={{ ...kbdStyle, marginLeft: 0 }}>Enter</kbd> Select</span>
          <span><kbd style={{ ...kbdStyle, marginLeft: 0 }}>Esc</kbd> Close</span>
        </div>
        <style jsx>{`
          @keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
          @keyframes slideDown { from { opacity: 0; transform: translateY(-20px) scale(0.98); } to { opacity: 1; transform: translateY(0) scale(1); } }
        `}</style>
      </div>
    </div>
  )
}

export default CommandPalette
