import React, { useState, useRef, useEffect } from 'react'
import { Brain, Check, ChevronDown } from 'lucide-react'
import { THINKING_EFFORTS } from '../llm'

const EFFORT_LIST = Object.values(THINKING_EFFORTS)

/**
 * Compact Thinking Effort selector matching ModelPicker's visual design and WCAG listbox pattern.
 * Lets users control reasoning depth (`low`, `medium`, `high`, `extra_high`) per chat turn.
 */
export function ThinkingEffortPicker({ value = 'medium', onChange, disabled = false, compact = true }) {
  const [open, setOpen] = useState(false)
  const [sel, setSel] = useState(() => Math.max(0, EFFORT_LIST.findIndex(e => e.id === value)))
  const boxRef = useRef(null)
  const triggerRef = useRef(null)
  const listRef = useRef(null)
  const panelId = useRef(`effort-panel-${Math.random().toString(36).slice(2, 8)}`).current

  const current = THINKING_EFFORTS[value] || THINKING_EFFORTS.medium

  useEffect(() => {
    if (!open) return
    const idx = EFFORT_LIST.findIndex(e => e.id === current.id)
    setSel(idx >= 0 ? idx : 1)
    setTimeout(() => listRef.current?.focus(), 0)
  }, [open, current.id])

  useEffect(() => {
    if (!open) return
    const onDown = (e) => {
      if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  const pick = (id) => {
    onChange?.(id)
    setOpen(false)
    triggerRef.current?.focus()
  }

  const onTriggerKeyDown = (e) => {
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
      e.preventDefault()
      setOpen(true)
    }
  }

  const onListKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      setOpen(false)
      triggerRef.current?.focus()
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSel(s => Math.min(s + 1, EFFORT_LIST.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSel(s => Math.max(s - 1, 0))
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      if (EFFORT_LIST[sel]) pick(EFFORT_LIST[sel].id)
    }
  }

  return (
    <div className={`model-picker thinking-effort-picker${compact ? ' compact' : ''}`} ref={boxRef}>
      <button
        ref={triggerRef}
        type="button"
        className="model-trigger"
        onClick={() => setOpen(o => !o)}
        onKeyDown={onTriggerKeyDown}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`Thinking effort: ${current.label}. Change thinking effort`}
        title={`Thinking effort: ${current.label} (${current.description})`}
        style={{ gap: '5px' }}
      >
        <Brain size={13} style={{ flexShrink: 0, opacity: 0.85 }} />
        <span className="model-current" style={{ maxWidth: '72px' }}>{current.shortLabel}</span>
        <ChevronDown size={13} className={open ? 'chev open' : 'chev'} />
      </button>

      {open && (
        <div
          ref={listRef}
          className="model-panel"
          role="listbox"
          tabIndex={-1}
          id={panelId}
          aria-label="Thinking effort"
          onKeyDown={onListKeyDown}
          style={{ minWidth: '220px', padding: '6px' }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '4px 8px 6px',
              fontSize: '11px',
              fontWeight: 600,
              letterSpacing: '0.02em',
              opacity: 0.7,
              borderBottom: '1px solid rgba(255,255,255,0.06)',
              marginBottom: '4px',
            }}
          >
            <span>Thinking effort</span>
            <span style={{ fontSize: '10px', opacity: 0.75 }}>{current.minMaxTokens.toLocaleString()} tok</span>
          </div>

          {EFFORT_LIST.map((item, i) => {
            const selected = item.id === current.id
            const highlighted = i === sel
            return (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={selected}
                data-sel={highlighted ? 'true' : undefined}
                className={`model-option${selected ? ' selected' : ''}${highlighted ? ' active' : ''}`}
                onClick={() => pick(item.id)}
                onMouseEnter={() => setSel(i)}
                style={{
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '10px',
                  padding: '7px 10px',
                  borderRadius: '6px',
                  textAlign: 'left',
                }}
              >
                <span style={{ display: 'flex', flexDirection: 'column', gap: '1px', minWidth: 0 }}>
                  <span style={{ fontSize: '12.5px', fontWeight: selected ? 600 : 500 }}>{item.label}</span>
                  <span style={{ fontSize: '10.5px', opacity: 0.65 }}>{item.description}</span>
                </span>
                {selected && <Check size={13} style={{ flexShrink: 0 }} />}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
