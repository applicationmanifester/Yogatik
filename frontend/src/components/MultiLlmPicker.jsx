import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Layers, ChevronDown, X, Search } from 'lucide-react'
import { DEFAULT_MAX_CANDIDATE_MODELS, DEFAULT_MAX_DELEGATED_AGENTS, DEFAULT_MAX_PARALLEL_MODELS, DEFAULT_ORCHESTRATION_MODE, MAX_CANDIDATE_MODELS, ORCHESTRATION_MODES } from '../multiLlmOrchestrator'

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
  onRefreshCatalog,
  orchestrationMode = DEFAULT_ORCHESTRATION_MODE,
  onChangeMode,
  maxParallelModels = DEFAULT_MAX_PARALLEL_MODELS,
  onChangeMaxParallelModels,
  maxCandidates = DEFAULT_MAX_CANDIDATE_MODELS,
  onChangeMaxCandidates,
  adaptiveSimplePrompts = false,
  onChangeAdaptiveSimplePrompts,
  disabled = false,
}) {
  const [open, setOpen] = useState(false)
  const [activePid, setActivePid] = useState(null)
  const [search, setSearch] = useState('')
  const [refreshing, setRefreshing] = useState(null)
  const [refreshError, setRefreshError] = useState(null)
  const dialogRef = useRef(null)

  useEffect(() => {
    if (!open) return
    const dialog = dialogRef.current
    if (dialog && !dialog.open) dialog.showModal()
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
          needsKey: def?.needs_key && !def?.is_ollama,
          publicModels: def?.public_models,
          catalogSource: def?.catalog_source,
          reason: def?.unavailable_reason,
        }
      })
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

  async function refreshCatalog() {
    if (!currentProvider || refreshing) return
    const { pid } = currentProvider
    setRefreshing(pid)
    setRefreshError(null)
    try {
      await onRefreshCatalog?.(pid)
    } catch {
      setRefreshError(pid)
    } finally {
      setRefreshing(null)
    }
  }

  const countForModel = (provider, model) =>
    selectedLlms.filter(item => item.provider === provider && item.model === model).length

  const addModels = (provider, models, providerName) => {
    const additions = [...new Set(models)].filter(model => !countForModel(provider, model))
      .map(model => ({ id: JSON.stringify([provider, model]), provider, model, label: `${providerName || provider}: ${model}` }))
    if (additions.length) onChangeSelectedLlms([...selectedLlms, ...additions])
  }

  const removeOneModelInstance = (provider, model) => {
    const idx = selectedLlms.findLastIndex
      ? selectedLlms.findLastIndex(item => item.provider === provider && item.model === model)
      : (() => {
          for (let i = selectedLlms.length - 1; i >= 0; i--) {
            if (selectedLlms[i].provider === provider && selectedLlms[i].model === model) return i
          }
          return -1
        })()
    if (idx === -1) return
    onChangeSelectedLlms([...selectedLlms.slice(0, idx), ...selectedLlms.slice(idx + 1)])
  }

  const removeChipAt = (index) => {
    onChangeSelectedLlms([...selectedLlms.slice(0, index), ...selectedLlms.slice(index + 1)])
  }

  const filteredModels = useMemo(() => {
    if (!currentProvider) return []
    const q = search.trim().toLowerCase()
    if (!q) return currentProvider.models
    return currentProvider.models.filter(m => m.toLowerCase().includes(q))
  }, [currentProvider, search])

  const activeCount = new Set(selectedLlms.map(({ provider, model }) => JSON.stringify([provider, model]))).size
  const providerCount = new Set(selectedLlms.map(m => m.provider)).size
  const activeMode = ORCHESTRATION_MODES.find(mode => mode.id === orchestrationMode)
  const canSelectMatching = currentProvider && !currentProvider.needsKey && filteredModels.some(model => !countForModel(currentProvider.pid, model))

  return (
    <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
      {open && (
        <dialog ref={dialogRef} className="multi-llm-dialog" aria-label="Multi-LLM Orchestration"
          onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close() }}
          onClose={() => setOpen(false)}>
          <div className="multi-llm-layout">
          <button type="button" className="multi-llm-close" aria-label="Close orchestration" onClick={() => dialogRef.current?.close()}><X size={18} /></button>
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
                {activeCount} LLM{activeCount === 1 ? '' : 's'} · {providerCount} Provider{providerCount === 1 ? '' : 's'} · up to {maxCandidates} per turn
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

          <div style={{ fontSize: '11px', lineHeight: 1.45, opacity: 0.72 }}>
            {activeMode?.desc || 'Choose models to compare answers, then combine the strongest result.'}
          </div>

          <div style={{ fontSize: '11px', lineHeight: 1.45, opacity: 0.72 }}>
            When tools are enabled, every candidate can use them and spawn specialist agents. One lead runs first; reviewers then run with the lead’s findings. Delegation gets a fair share of the {DEFAULT_MAX_DELEGATED_AGENTS}-task default budget (at least one task per candidate), and child agents cannot delegate again. Models outside the team cap are shown as skipped.
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '11px' }}>
            <input type="checkbox" checked={adaptiveSimplePrompts} onChange={event => onChangeAdaptiveSimplePrompts?.(event.target.checked)} />
            <span>Use the active model for simple prompts <span style={{ opacity: 0.7 }}>(skip multi-model review to save time and calls)</span></span>
          </label>

          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px' }}>
              <span>Max models per turn</span>
              <input
                type="number"
                min="2"
                max={MAX_CANDIDATE_MODELS}
                step="1"
                value={maxCandidates}
                onChange={event => onChangeMaxCandidates?.(Math.max(2, Math.min(MAX_CANDIDATE_MODELS, Math.floor(Number(event.target.value) || DEFAULT_MAX_CANDIDATE_MODELS))))}
                aria-label="Maximum candidate models per orchestration turn"
                style={{ width: '58px', padding: '4px 6px', borderRadius: '6px', border: '1px solid rgba(128,128,128,0.3)', background: 'transparent', color: 'inherit' }}
              />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px' }}>
              <span>Parallel per provider</span>
              <input
                type="number"
                min="0"
                step="1"
                value={maxParallelModels}
                onChange={event => onChangeMaxParallelModels?.(Math.max(0, Math.floor(Number(event.target.value) || 0)))}
                aria-label="Parallel models per provider, zero means unlimited"
                style={{ width: '58px', padding: '4px 6px', borderRadius: '6px', border: '1px solid rgba(128,128,128,0.3)', background: 'transparent', color: 'inherit' }}
              />
              <span style={{ opacity: 0.7 }}>{maxParallelModels > 0 ? 'models' : 'Unlimited'}</span>
            </label>
          </div>

          {/* Selected Chips */}
          {activeCount > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', maxHeight: '64px', overflowY: 'auto' }}>
              {selectedLlms.map((item, idx) => (
                <span
                  key={item.id || `${item.provider}:${item.model}:${idx}`}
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
                    onClick={() => removeChipAt(idx)}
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
              <div className="multi-llm-grid">
              {/* Left Column: Providers */}
              <div className="multi-llm-providers">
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
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0, minHeight: 0 }}>
                <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                  <Search size={12} style={{ position: 'absolute', left: '8px', opacity: 0.55 }} />
                  <input
                    type="text"
                    value={search}
                    onChange={e => setSearch(e.target.value)}
                    placeholder={`Search ${currentProvider?.name || 'provider'} models (${currentProvider?.models.length || 0})…`}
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
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <button type="button" className="ws-ghost-btn xs" onClick={refreshCatalog}
                    disabled={Boolean(refreshing) || (currentProvider.needsKey && !currentProvider.publicModels)}>
                    {refreshing === currentProvider.pid ? 'Refreshing…' : 'Refresh catalog'}
                  </button>
                  <button type="button" className="ws-ghost-btn xs" disabled={!canSelectMatching}
                    onClick={() => addModels(currentProvider.pid, filteredModels, currentProvider.name)}>
                    {search.trim() ? 'Select matching models' : 'Select all models'}
                  </button>
                  <small role="status">
                    {refreshError === currentProvider.pid ? 'Catalog refresh failed'
                      : currentProvider.needsKey ? 'Add an API key in Settings to use this provider'
                      : currentProvider.catalogSource === 'cached' ? 'Saved catalog'
                      : currentProvider.catalogSource === 'live' ? 'Live catalog'
                      : currentProvider.reason || 'Provider catalog unavailable'}
                  </small>
                </div>
                <div aria-live="polite" style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', fontSize: '10px', opacity: 0.65 }}>
                  <span>{filteredModels.length === currentProvider.models.length ? 'Catalog models' : 'Matching models'}</span>
                  <span>{filteredModels.length} of {currentProvider.models.length}</span>
                </div>
                <div style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '2px', flex: 1 }}>
                  {filteredModels.length === 0 ? (
                    <div style={{ fontSize: '12px', opacity: 0.6, padding: '8px 4px' }}>
                      {search.trim() ? 'No matching models.' : 'No models in this catalog yet.'}
                    </div>
                  ) : (
                    filteredModels.map(modelName => {
                      const count = countForModel(currentProvider.pid, modelName)
                      return (
                        <div
                          key={`${currentProvider.pid}:${modelName}`}
                          className={`perm-mode-item${count > 0 ? ' active' : ''}`}
                          style={{ padding: '4px 8px', justifyContent: 'space-between', display: 'flex', alignItems: 'center', gap: '6px' }}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              if (count > 0) onChangeSelectedLlms(selectedLlms.filter(item => item.provider !== currentProvider.pid || item.model !== modelName))
                              else addModels(currentProvider.pid, [modelName], currentProvider.name)
                            }}
                            disabled={currentProvider.needsKey && count === 0}
                            aria-pressed={count > 0}
                            style={{
                              background: 'none',
                              border: 'none',
                              color: 'inherit',
                              textAlign: 'left',
                              cursor: 'pointer',
                              flex: 1,
                              minWidth: 0,
                              padding: '2px 0',
                              fontSize: '12px',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                            title={count > 0 ? `Remove ${modelName} from this run` : `Add ${modelName} instance`}
                          >
                            {count > 0 ? '✓ ' : ''}{modelName}
                          </button>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
                            {count > 0 && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => removeOneModelInstance(currentProvider.pid, modelName)}
                                  aria-label={`Remove one ${modelName}`}
                                  style={{ width: '18px', height: '18px', borderRadius: '4px', border: '1px solid rgba(128,128,128,0.3)', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: '12px', lineHeight: 1 }}
                                >
                                  −
                                </button>
                                <span style={{ fontSize: '11px', fontWeight: 700, minWidth: '16px', textAlign: 'center' }}>
                                  ×{count}
                                </span>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => addModels(currentProvider.pid, [modelName], currentProvider.name)}
                              aria-label={`Add ${modelName}`}
                              disabled={count > 0 || currentProvider.needsKey}
                              style={{ width: '18px', height: '18px', borderRadius: '4px', border: '1px solid rgba(128,128,128,0.3)', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: '12px', lineHeight: 1 }}
                            >
                              +
                            </button>
                          </div>
                        </div>
                      )
                    })
                  )}
                </div>
              </div>
            </div>
          )}
          </div>
        </dialog>
      )}

      <button
        type="button"
        disabled={disabled}
        className={`perm-mode-btn${activeCount >= 2 ? ' perm-mode-btn--auto' : ''}`}
        onClick={() => setOpen(v => !v)}
        title={activeCount >= 2
          ? `Multi-LLM active (${providerCount} providers): ${selectedLlms.map(m => m.model).join(', ')}`
          : 'Select multiple providers & LLMs to harness & orchestrate'}
        aria-label={activeCount > 0 ? `Multi-LLM Orchestration, ${activeCount} selected` : 'Multi-LLM Orchestration'}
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
