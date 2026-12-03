import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Layers, ChevronDown, Check, X, Search } from 'lucide-react'
import { ORCHESTRATION_MODES } from '../multiLlmOrchestrator'

/**
 * MultiLlmPicker — Two-column Multi-Provider & Multi-LLM Orchestration popover.
 * Left column: all providers with selection counts.
 * Right column: searchable list of all models for the active provider.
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
  const [activePid, setActivePid] = useState(null)
  const [search, setSearch] = useState('')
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

  const providerEntries = useMemo(() => {
    return Object.entries(providerDefs || {})
      .map(([pid, def]) => {
        const st = providerStatus[pid]
        const models = (def?.models && def.models.length > 0)
          ? def.models
          : (st?.selected ? [st.selected] : (def?.default_model ? [def.default_model] : []))
        const isConnected = st?.state === 'connected' || st?.has_key || def?.available || def?.keyless || def?.noKey || pid === 'local' || pid === 'ollama'
        return {
          pid,
          name: def?.name || pid,
          models,
          isConnected,
        }
      })
      .filter(entry => entry.models.length > 0)
      .sort((a, b) => {
        if (a.isConnected !== b.isConnected) return a.isConnected ? -1 : 1
        return a.name.localeCompare(b.name)
      })
  }, [providerDefs, providerStatus])

  const currentProvider = useMemo(() => {
    if (activePid) {
      const found = providerEntries.find(p => p.pid === activePid)
      if (found) return found
    }
    return providerEntries[0] || null
  }, [activePid, providerEntries])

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

  const filteredModels = useMemo(() => {
    if (!currentProvider) return []
    const q = search.trim().toLowerCase()
    if (!q) return currentProvider.models
    return currentProvider.models.filter(m => m.toLowerCase().includes(q))
  }, [currentProvider, search])

  const activeCount = selectedLlms.length
  const providerCount = new Set(selectedLlms.map(m => m.provider)).size

  return (
    <div ref={containerRef} style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
      {open && (
        <div
          className="perm-mode-popover"
          role="dialog"
          aria-label="Multi-LLM Orchestration"
          style={{
            width: '560px',
            maxWidth: '92vw',
            padding: '12px',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          {/* Header: Title + Strategy + Clear */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontWeight: 700, fontSize: '13px' }}>Multi-LLM Orchestration</span>
              <span style={{
                fontSize: '11px',
                padding: '2px 7px',
                borderRadius: '999px',
                background: activeCount >= 2 ? 'rgba(255,107,53,0.16)' : 'rgba(128,128,128,0.15)',
                color: activeCount >= 2 ? 'var(--accent, #ff6b35)' : 'inherit',
                fontWeight: 600,
              }}>
                {activeCount} LLM{activeCount === 1 ? '' : 's'} · {providerCount} Provider{providerCount === 1 ? '' : 's'}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <select
                aria-label="Orchestration Strategy"
                value={orchestrationMode}
                onChange={e => onChangeMode(e.target.value)}
                className="style-select"
                style={{ fontSize: '11px', padding: '3px 6px', height: '26px' }}
              >
                {ORCHESTRATION_MODES.map(m => (
                  <option key={m.id} value={m.id}>{m.label}</option>
                ))}
              </select>
              {activeCount > 0 && (
                <button
                  type="button"
                  className="ws-ghost-btn xs"
                  onClick={() => onChangeSelectedLlms([])}
                  title="Clear all selected LLMs"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', padding: '3px 7px', fontSize: '11px' }}
                >
                  <X size={11} /> Clear
                </button>
              )}
            </div>
          </div>

          {/* Selected Chips */}
          {activeCount > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', maxHeight: '64px', overflowY: 'auto' }}>
              {selectedLlms.map(item => (
                <span
                  key={`${item.provider}:${item.model}`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    fontSize: '11px',
                    padding: '2px 7px',
                    borderRadius: '6px',
                    background: 'rgba(255,107,53,0.12)',
                    border: '1px solid rgba(255,107,53,0.3)',
                  }}
                >
                  <span style={{ maxWidth: '180px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {item.label || `${item.provider}: ${item.model}`}
                  </span>
                  <button
                    type="button"
                    onClick={() => toggleModel(item.provider, item.model)}
                    aria-label={`Remove ${item.model}`}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, display: 'flex', color: 'inherit', opacity: 0.75 }}
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}

          {/* Two-Column Provider + Model Picker */}
          {providerEntries.length === 0 ? (
            <div style={{ fontSize: '12px', opacity: 0.7, padding: '12px 4px' }}>
              No providers with models found. Configure a provider in Settings.
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: '175px 1fr', gap: '10px', height: '270px', borderTop: '1px solid rgba(128,128,128,0.18)', paddingTop: '8px' }}>
              {/* Left Column: Providers */}
              <div style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '3px', borderRight: '1px solid rgba(128,128,128,0.15)', paddingRight: '6px' }}>
                {providerEntries.map(p => {
                  const countForProvider = selectedLlms.filter(m => m.provider === p.pid).length
                  const isCurrent = currentProvider?.pid === p.pid
                  return (
                    <button
                      key={p.pid}
                      type="button"
                      onClick={() => { setActivePid(p.pid); setSearch('') }}
                      className={`perm-mode-item${isCurrent ? ' active' : ''}`}
                      style={{
                        padding: '6px 8px',
                        justifyContent: 'space-between',
                        opacity: p.isConnected ? 1 : 0.6,
                      }}
                    >
                      <span style={{ display: 'flex', alignItems: 'center', gap: '6px', overflow: 'hidden' }}>
                        <span
                          className={`conn-dot-inline ${p.isConnected ? 'conn-connected' : 'conn-unknown'}`}
                          style={{ flexShrink: 0 }}
                        />
                        <span style={{ fontSize: '12px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {p.name}
                        </span>
                      </span>
                      {countForProvider > 0 && (
                        <span style={{
                          fontSize: '10px',
                          fontWeight: 700,
                          padding: '1px 5px',
                          borderRadius: '999px',
                          background: 'var(--accent, #ff6b35)',
                          color: '#fff',
                          flexShrink: 0,
                        }}>
                          {countForProvider}
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>

              {/* Right Column: Search + Models for selected provider */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 }}>
                <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                  <Search size={12} style={{ position: 'absolute', left: '8px', opacity: 0.55 }} />
                  <input
                    type="text"
                    value={search}
                    onChange={e => setSearch(e.target.value)}
                    placeholder={`Search ${currentProvider?.name || 'provider'} models…`}
                    style={{
                      width: '100%',
                      fontSize: '12px',
                      padding: '5px 8px 5px 26px',
                      borderRadius: '6px',
                      border: '1px solid rgba(128,128,128,0.25)',
                      background: 'transparent',
                      color: 'inherit',
                      outline: 'none',
                    }}
                  />
                </div>
                <div style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '2px', flex: 1 }}>
                  {filteredModels.length === 0 ? (
                    <div style={{ fontSize: '12px', opacity: 0.6, padding: '8px 4px' }}>
                      No matching models.
                    </div>
                  ) : (
                    filteredModels.map(modelName => {
                      const checked = isSelected(currentProvider.pid, modelName)
                      return (
                        <button
                          key={`${currentProvider.pid}:${modelName}`}
                          type="button"
                          onClick={() => toggleModel(currentProvider.pid, modelName, currentProvider.name)}
                          className={`perm-mode-item${checked ? ' active' : ''}`}
                          style={{ padding: '5px 8px', justifyContent: 'space-between' }}
                        >
                          <span style={{ fontSize: '12px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {modelName}
                          </span>
                          {checked && <Check size={13} style={{ flexShrink: 0 }} />}
                        </button>
                      )
                    })
                  )}
                </div>
              </div>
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
          ? `Multi-LLM active (${providerCount} providers): ${selectedLlms.map(m => m.model).join(', ')}`
          : 'Select multiple providers & LLMs to harness & orchestrate'}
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
