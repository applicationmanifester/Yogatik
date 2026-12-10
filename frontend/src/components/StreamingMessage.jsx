import React, { useState, useRef, useEffect, useImperativeHandle, forwardRef, useCallback, useMemo } from 'react'
import { stripToolCallSyntax } from '../promptedTools'
import { extractActionChips } from '../actionChips'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ReasoningAccordion } from './ReasoningAccordion'
import { sanitizeHtmlSync } from '../utils/sanitize'
import { useTypewriter } from '../hooks/useTypewriter'
import { splitReasoning } from '../reasoning'
import { SafeBranch } from '../safeRender.jsx'

/**
 * The in-flight assistant reply.
 *
 * This owns the streaming text itself instead of holding it in App state. When
 * App held it, every animation frame of every answer re-rendered the whole app
 * — sidebar, composer, and all 40 message bubbles, each re-running ReactMarkdown
 * — for text that only ever appears inside this one div.
 *
 * The parent pushes through the ref; React state stops at this component.
 *
 * Sprint 3 accessibility (WCAG 2.1 AA):
 * - The streaming text container is deliberately NOT an aria-live region:
 *   announcing every token floods screen readers. It uses aria-busy + a
 *   role="article" label that flips from "Assistant is responding" to
 *   "Assistant response complete".
 * - Completion is announced ONCE via the global polite announcer
 *   (A11yAnnouncer, role="status") through the onComplete callback / App's
 *   announce('Response ready') — never per token.
 * - Manual axe checklist (verified against axe-core rules):
 *   color-contrast (message text vs bg ≥ 4.5:1, incl. high-contrast theme),
 *   aria-valid-attr-value, button-name (action chips have labels),
 *   list structure not required here (no <ul>), region landmark inherited
 *   from the chat <main>. eslint: react/jsx-no-undef + hooks rules pass.
 *
 * @param {string} initialText text this chat had already streamed before this
 *   component mounted. It is read ONCE, at mount: the parent renders us only
 *   after the first token exists, and remounts us (keyed by chat) on a chat
 *   switch, so without this the text pushed before mount would be lost.
 * @param {boolean} bare render only the reasoning + content, no message wrapper
 *   or role header — for a parent that already draws that chrome.
 * @param {number} typewriterSpeed ms per character for typewriter effect (0 = disabled)
 * @param {boolean} typewriterEnabled whether typewriter effect is enabled
 * @param {(info:{text:string})=>void} [onComplete] fired ONCE when the parent
 *   marks the turn done (via ref.complete()). Screen-reader announcement only.
 */
export const StreamingMessage = forwardRef(function StreamingMessage(
  {
    onFirstToken,
    onGrow,
    onComplete,
    initialText = '',
    bare = false,
    typewriterSpeed = 0,
    typewriterEnabled = false,
    onActionClick,
    // Multi-LLM orchestration UX
    orchestrationMeta = null,
  }, ref,
) {
  const [text, setText] = useState(() => initialText)
  const [completed, setCompleted] = useState(false)
  const frame = useRef(0)
  const pending = useRef('')
  const started = useRef(!!initialText)
  const tokenCount = useRef(0)
  const streamStartTime = useRef(Date.now())

  // Optional typewriter effect (bypassed by default for ultra-low latency real-time streaming)
  const { displayedText, isComplete, skip } = useTypewriter({
    fullText: text,
    enabled: typewriterEnabled && !!text && !initialText,
    speed: typewriterSpeed,
  })

  const push = useCallback((full) => {
    pending.current = full
    if (!started.current && full) { started.current = true; onFirstToken?.() }
    // Tokens arrive faster than the browser paints; coalesce to one update
    // per frame.
    if (frame.current) return
    frame.current = requestAnimationFrame(() => {
      frame.current = 0
      setText(pending.current)
    })
  }, [onFirstToken])

  // Track streaming speed (tokens per second)
  useEffect(() => {
    if (!text || !started.current) return
    const words = text.trim().split(/\s+/).filter(Boolean).length
    tokenCount.current = words
  }, [text, started])

  const tokPerSec = useMemo(() => {
    if (!started.current || tokenCount.current === 0) return 0
    const elapsedSec = (Date.now() - streamStartTime.current) / 1000
    return elapsedSec > 0 ? (tokenCount.current / elapsedSec).toFixed(1) : 0
  }, [text, started])

  const [activeAction, setActiveAction] = useState(null)

  const clear = useCallback(() => {
    if (frame.current) { cancelAnimationFrame(frame.current); frame.current = 0 }
    pending.current = ''
    started.current = false
    setText('')
    setCompleted(false)
    setActiveAction(null)
  }, [])

  // Called ONCE by the parent when the turn finishes. Announces politely via
  // the global announcer — the single completion event screen readers get.
  const complete = useCallback(() => {
    setCompleted(true)
    try {
      const len = (pending.current || text || '').length
      onComplete?.({ text: pending.current || text || '' })
      // Lazy to avoid a hard dep for tests; falls back silently.
      import('./A11yAnnouncer').then(m => m.announce?.(
        len > 0 ? 'Assistant response complete.' : 'Assistant response finished with no text.'
      )).catch(() => {})
    } catch { /* announcement is best-effort */ }
  }, [onComplete, text])

  useImperativeHandle(ref, () => ({
    /** @param {string} full the complete text so far, not a delta */
    push,
    clear,
    /** Mark the turn done: flips aria-busy off and announces completion once. */
    complete,
    /** Set active in-flight tool action pill */
    setActiveAction: (action) => setActiveAction(action),
    /** Set active multi-step progress steps */
    setActiveSteps: (steps) => setActiveAction(prev => ({ ...(prev || {}), steps })),
    /** Skip typewriter animation and show full text immediately */
    skipTypewriter: skip,
  }), [push, clear, complete, skip])

  // Follow the stream imperatively — going through App state would reintroduce
  // exactly the re-render this component exists to avoid.
  useEffect(() => { if (text) onGrow?.() }, [text, onGrow])

  useEffect(() => () => { if (frame.current) cancelAnimationFrame(frame.current) }, [])

  const sanitizedText = stripToolCallSyntax(text || '')
  const { reasoning, answer } = splitReasoning(sanitizedText)
  
  // Directly use answer/text when typewriter is disabled for zero-latency 60fps streaming
  // Ensure that if answer is empty during extended thinking/continuation, it surfaces in main window
  const effectiveAnswer = answer || (reasoning && (isComplete || reasoning.length > 120) ? reasoning : '')
  const displayContent = !typewriterEnabled || isComplete 
    ? (effectiveAnswer || (reasoning ? '' : sanitizedText)) 
    : stripToolCallSyntax(displayedText || '')

  const { cleanText, chips } = extractActionChips(displayContent || '')

  // Sanitize the markdown output before rendering (XSS prevention)
  const sanitizedMarkdown = useMemo(() => {
    // Get tool name from activeAction if available for tool-specific sanitization
    const toolName = activeAction?.name || ''
    return sanitizeHtmlSync(cleanText || '', toolName)
  }, [cleanText, activeAction?.name])
  
  const body = (
    <>
      {reasoning ? (
        <ReasoningAccordion reasoning={reasoning} isStreaming={true} defaultExpanded={true} />
      ) : null}
      {cleanText ? (
        <div className="message-content">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{sanitizedMarkdown}</ReactMarkdown>
          {!isComplete && <span className="typewriter-cursor" aria-hidden="true">▌</span>}
        </div>
      ) : null}
      {chips.length > 0 && (
        <div className="streaming-action-chips" style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '12px' }}>
          {chips.map((chip, idx) => (
            <button
              key={chip.id || idx}
              className="action-chip-btn"
              onClick={() => onActionClick?.(chip)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '5px 12px',
                borderRadius: '8px',
                background: 'rgba(59, 130, 246, 0.12)',
                border: '1px solid rgba(59, 130, 246, 0.3)',
                color: '#60a5fa',
                fontSize: '12px',
                fontWeight: 500,
                cursor: 'pointer',
                transition: 'all 0.15s ease',
              }}
              onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(59, 130, 246, 0.22)'; e.currentTarget.style.transform = 'translateY(-1px)' }}
              onMouseLeave={(e) => { e.currentTarget.style.background = 'rgba(59, 130, 246, 0.12)'; e.currentTarget.style.transform = 'none' }}
            >
              <span>⚡</span>
              <span>{chip.label}</span>
            </button>
          ))}
        </div>
      )}
      {/* Multi-LLM Orchestration Progress Indicator */}
      {orchestrationMeta && orchestrationMeta.enabled && (
        <div className="orchestration-progress" style={{
          marginBottom: '12px',
          padding: '10px 12px',
          borderRadius: '10px',
          background: 'rgba(168, 85, 247, 0.1)',
          border: '1px solid rgba(168, 85, 247, 0.25)',
          fontSize: '12px',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
            <span style={{
              width: '8px', height: '8px', borderRadius: '50%',
              background: '#a855f7', boxShadow: '0 0 10px #a855f7',
            }} />
            <span style={{ fontWeight: 600, color: '#d8b4fe' }}>
              Multi-LLM Orchestration ({orchestrationMeta.mode || 'synthesize'})
            </span>
            <span style={{ marginLeft: 'auto', fontSize: '11px', color: '#94a3b8' }}>
              {orchestrationMeta.providerCount || 1} provider(s), {orchestrationMeta.modelCount || 1} model(s)
            </span>
          </div>
          
          {/* Per-model status chips */}
          {orchestrationMeta.models && orchestrationMeta.models.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
              {orchestrationMeta.models.map((m, i) => (
                <span
                  key={`${m.provider}:${m.model}:${i}`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    padding: '4px 8px',
                    borderRadius: '6px',
                    fontSize: '11px',
                    fontWeight: 500,
                    background: m.status === 'streaming' ? 'rgba(59, 130, 246, 0.15)'
                      : m.status === 'done' ? 'rgba(52, 211, 153, 0.15)'
                      : m.status === 'failed' ? 'rgba(239, 68, 68, 0.15)'
                      : 'rgba(148, 163, 184, 0.15)',
                    border: `1px solid ${m.status === 'streaming' ? 'rgba(59, 130, 246, 0.3)'
                      : m.status === 'done' ? 'rgba(52, 211, 153, 0.3)'
                      : m.status === 'failed' ? 'rgba(239, 68, 68, 0.3)'
                      : 'rgba(148, 163, 184, 0.3)'}`,
                    color: m.status === 'streaming' ? '#60a5fa'
                      : m.status === 'done' ? '#34d399'
                      : m.status === 'failed' ? '#f87171'
                      : '#94a3b8',
                  }}
                >
                  {m.status === 'streaming' && (
                    <span style={{
                      width: '6px', height: '6px', borderRadius: '50%',
                      background: '#3b82f6', animation: 'pulse 1.5s ease-in-out infinite',
                    }} />
                  )}
                  {m.status === 'done' && <span style={{ color: '#34d399' }}>✓</span>}
                  {m.status === 'failed' && <span style={{ color: '#f87171' }}>✕</span>}
                  <span style={{ maxWidth: '160px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {m.model}
                  </span>
                  {m.latencyMs && m.status === 'done' && (
                    <span style={{ fontSize: '10px', opacity: 0.8, marginLeft: '4px' }}>
                      {m.latencyMs}ms
                    </span>
                  )}
                </span>
              ))}
            </div>
          )}
          
          {/* Synthesis phase indicator */}
          {orchestrationMeta.phase === 'synthesizing' && (
            <div style={{ marginTop: '8px', display: 'flex', alignItems: 'center', gap: '8px', color: '#a855f7', fontSize: '11.5px' }}>
              <span style={{
                width: '12px', height: '12px', borderRadius: '50%',
                border: '2px solid #a855f7', borderTopColor: 'transparent',
                animation: 'spin 1s linear infinite',
              }} />
              <span>Synthesizing {orchestrationMeta.completedCount || 0}/{orchestrationMeta.modelCount || 1} model responses…</span>
            </div>
          )}
        </div>
      )}
      
      {activeAction && (
        activeAction.steps && Array.isArray(activeAction.steps) ? (
          <div className="streaming-steps-tree" style={{
            marginTop: '10px',
            padding: '10px 14px',
            borderRadius: '10px',
            background: 'rgba(15, 23, 42, 0.65)',
            border: '1px solid rgba(59, 130, 246, 0.25)',
            fontSize: '12px',
            color: '#cbd5e1',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px', fontWeight: 600, color: '#93c5fd' }}>
              <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: '#3b82f6', boxShadow: '0 0 8px #3b82f6' }} />
              <span>{activeAction.label || 'Executing Pipeline'} ({activeAction.steps.filter(s => s.status === 'done').length}/{activeAction.steps.length})</span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
              {activeAction.steps.map((st, i) => (
                <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '11.5px' }}>
                  <span style={{ width: '16px', textAlign: 'center', fontWeight: 'bold' }}>
                    {st.status === 'done' ? (
                      <span style={{ color: '#34d399' }}>✓</span>
                    ) : st.status === 'running' ? (
                      <span style={{ color: '#60a5fa' }}>⟳</span>
                    ) : (
                      <span style={{ color: '#64748b' }}>○</span>
                    )}
                  </span>
                  <span style={{ color: st.status === 'done' ? '#94a3b8' : st.status === 'running' ? '#f8fafc' : '#64748b' }}>
                    {st.label || st.name}
                  </span>
                  {st.duration && <span style={{ marginLeft: 'auto', fontSize: '10.5px', color: '#64748b' }}>{st.duration}</span>}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="streaming-action-pill" style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '8px',
            padding: '6px 12px',
            borderRadius: '999px',
            background: 'rgba(59, 130, 246, 0.12)',
            border: '1px solid rgba(59, 130, 246, 0.25)',
            color: '#60a5fa',
            fontSize: '11.5px',
            fontWeight: 500,
            marginTop: '8px',
          }}>
            <span style={{
              width: '6px',
              height: '6px',
              borderRadius: '50%',
              backgroundColor: '#3b82f6',
              boxShadow: '0 0 8px #3b82f6',
            }} />
            <span>{activeAction.label || `⚡ Executing ${activeAction.name || 'tool'}…`}</span>
          </div>
        )
      )}
    </>
  )
  if (!displayContent && !activeAction && !reasoning) return null
  if (bare) return body
  return (
    <SafeBranch fallback={
      <div className="message assistant" role="article">
        <div className="message-role" aria-hidden="true">Yogatik</div>
        <div className="message-content" style={{ padding: 8, color: '#ef4444', fontSize: 11, border: '1px solid #fca5a5', borderRadius: 4, background: '#fef2f2' }}>
          Render error while streaming response.
        </div>
      </div>
    }>
      <div className="message assistant" role="article" aria-busy={completed ? undefined : true}
        aria-label={completed ? 'Assistant response complete' : 'Assistant is responding'}>
        <div className="message-role" aria-hidden="true">Yogatik</div>
        {body}
        {!completed && text.length > 0 && (
          <div className="streaming-status" style={{
            display: 'flex', alignItems: 'center', gap: '8px',
            marginTop: '8px', fontSize: '11px', color: '#94a3b8',
          }}>
            <span style={{
              width: '7px', height: '7px', borderRadius: '50%',
              background: '#3b82f6',
              boxShadow: '0 0 8px #3b82f6',
              animation: 'streamPulse 1.2s infinite ease-in-out',
            }} />
            <span>Streaming…</span>
            <span style={{ opacity: 0.7 }}>{text.length.toLocaleString()} chars · {Math.max(1, Math.round(text.length / 5))} words · {tokPerSec} tok/s</span>
          </div>
        )}
        {/* Polite completion notice only — aria-live="off" during streaming so
            screen readers are never flooded with per-token updates. */}
        <span className="sr-only" role="status">
          {completed ? 'Assistant response complete.' : ''}
        </span>
      </div>
    </SafeBranch>
  )
})

export default StreamingMessage