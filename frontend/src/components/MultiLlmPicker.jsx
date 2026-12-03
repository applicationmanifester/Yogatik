import React, { useEffect, useRef, useState } from 'react'
import { Layers, ChevronDown, Check, X } from 'lucide-react'
import { ORCHESTRATION_MODES } from '../multiLlmOrchestrator'

/**
 * MultiLlmPicker — Popover in the chat composer to select 2+ LLMs
 * across providers to harness and orchestrate in a single chat turn.
 */
export default function MultiLlmPicker({
  providerDefs = {},
  providerStatus = {},
  selectedLlms = [],
  onChangeSelectedLlms,
  orchestrationMode = 'synthesize',
  onChangeMode,
  disabled = false,
}) {
  const [open, setOpen] = useState(false)
  const containerRef = useRef(null)

  useEffect(() => {
    if (!open) return
    const handleClickOutside = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [open])

  const isSelected = (provider, model) =>
    selectedLlms.some(item => item.provider === provider && item.model === model)

  const toggleModel = (provider, model, providerName) => {
    if (isSelected(provider, model)) {
      onChangeSelectedLlms(selectedLlms.filter(item => !(item.provider === provider && item.model === model)))
    } else {
      onChangeSelectedLlms([
        ...selectedLlms,
        { provider, model, label: `${providerName || provider}: ${model}` },
      ])
    }
  }

  // Build list of available providers that have at least one model
  const providerEntries = Object.entries(providerDefs)
    .map(([pid, def]) => {
      const st = providerStatus[pid]
      const models = (def?.models && def.models.length > 0)
        ? def.models
        : (st?.selected ? [st.selected] : (def?.default_model ? [def.default_model] : []))
      const isConnected = st?.state === 'connected' || st?.has_key || def?.keyless
      return { pid, def, models, isConnected }
    })
    .filter(entry => entry.models.length > 0 && entry.isConnected)

  const activeCount = selectedLlms.length

  return (
    <div ref={containerRef} style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
      {open && (
        <div
          className="perm-mode-popover"
          role="dialog"
          aria-label="Multi-LLM Orchestration"
          style={{ width: '320px', maxHeight: '420px', overflowY: 'auto', padding: '10px' }}
        >
          <div className="perm-mode-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
            <span>Multi-LLM Orchestration ({activeCount} selected)</span>
            {activeCount > 0 && (
              <button
                type="button"
                className="ws-ghost-btn xs"
                onClick={() => onChangeSelectedLlms([])}
                title="Clear multi-LLM selection"
                style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', padding: '2px 6px', fontSize: '11px' }}
              >
                <X size={11} /> Clear
              </button>
            )}
          </div>

          <div style={{ marginBottom: '10px' }}>
            <div style={{ fontSize: '11px', opacity: 0.7, marginBottom: '4px', fontWeight: 600 }}>
              Orchestration Strategy
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              {ORCHESTRATION_MODES.map(m => (
                <button
                  key={m.id}
                  type="button"
                  className={`perm-mode-item${orchestrationMode === m.id ? ' active' : ''}`}
                  onClick={() => onChangeMode(m.id)}
                  style={{ padding: '6px 8px' }}
                >
                  <span className="perm-mode-text">
                    <span className="perm-mode-label">{m.label}</span>
                    <span className="perm-mode-desc">{m.desc}</span>
                  </span>
                  {orchestrationMode === m.id && <span className="perm-mode-check">✓</span>}
                </button>
              ))}
            </div>
          </div>

          <div style={{ fontSize: '11px', opacity: 0.7, marginBottom: '6px', fontWeight: 600 }}>
            Select 2+ LLMs to Harness
          </div>
          {providerEntries.length === 0 ? (
            <div style={{ fontSize: '12px', opacity: 0.7, padding: '8px 4px' }}>
              No connected providers with models found. Configure a provider in Settings.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {providerEntries.map(({ pid, def, models }) => (
                <div key={pid} style={{ borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: '6px' }}>
                  <div style={{ fontSize: '11px', fontWeight: 600, opacity: 0.85, marginBottom: '4px' }}>
                    {def?.name || pid}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                    {models.slice(0, 8).map(modelName => {
                      const checked = isSelected(pid, modelName)
                      return (
                        <button
                          key={`${pid}:${modelName}`}
                          type="button"
                          onClick={() => toggleModel(pid, modelName, def?.name || pid)}
                          className={`perm-mode-item${checked ? ' active' : ''}`}
                          style={{ padding: '5px 8px', justifyContent: 'space-between' }}
                        >
                          <span style={{ fontSize: '12px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {modelName}
                          </span>
                          {checked && <Check size={13} style={{ flexShrink: 0 }} />}
                        </button>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <button
        type="button"
        disabled={disabled}
        className={`perm-mode-btn${activeCount >= 2 ? ' perm-mode-btn--auto' : ''}`}
        onClick={() => setOpen(v => !v)}
        title={activeCount >= 2
          ? `Multi-LLM active: ${selectedLlms.map(m => m.model).join(', ')}`
          : 'Select multiple LLMs to harness & orchestrate'}
        aria-label="Multi-LLM Orchestration"
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <Layers size={14} />
        <span className="perm-mode-btn-label">
          {activeCount > 0 ? `${activeCount} LLM${activeCount === 1 ? '' : 's'}` : 'Multi-LLM'}
        </span>
        <ChevronDown size={11} className={`perm-mode-chevron${open ? ' open' : ''}`} />
      </button>
    </div>
  )
}
