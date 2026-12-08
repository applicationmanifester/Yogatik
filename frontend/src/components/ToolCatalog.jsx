import React, { useMemo, useState } from 'react'
import { Activity, Check, Search, Wrench, X } from 'lucide-react'
import { ToolHistory } from './ToolHistory'

function labelFor(name) {
  return String(name || '').replace(/_/g, ' ').replace(/\b\w/g, char => char.toUpperCase())
}

export function ToolCatalog({ tools = [], onToggleTool, onToggleGroup }) {
  const [view, setView] = useState('catalog')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('all')

  const categories = useMemo(() => [...new Set(tools.map(tool => tool.group || 'Other'))].sort(), [tools])
  const categoryCounts = useMemo(() => {
    const counts = new Map()
    for (const tool of tools) {
      const group = tool.group || 'Other'
      counts.set(group, (counts.get(group) || 0) + 1)
    }
    return counts
  }, [tools])
  const enabledCount = tools.filter(tool => tool.enabled).length
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return tools.filter(tool => {
      const group = tool.group || 'Other'
      if (category !== 'all' && group !== category) return false
      if (!needle) return true
      return `${tool.name} ${tool.label} ${tool.description} ${group}`.toLowerCase().includes(needle)
    })
  }, [tools, query, category])
  const visibleGroups = useMemo(() => [...new Set(filtered.map(tool => tool.group || 'Other'))].sort(), [filtered])

  return (
    <div className="tool-catalog-shell">
      <nav className="tool-hub-tabs" aria-label="Tool pages">
        <button type="button" className={view === 'catalog' ? 'active' : ''} aria-pressed={view === 'catalog'} onClick={() => setView('catalog')}>
          <Wrench size={15} aria-hidden="true" /> Tool catalog <span>{tools.length}</span>
        </button>
        <button type="button" className={view === 'activity' ? 'active' : ''} aria-pressed={view === 'activity'} onClick={() => setView('activity')}>
          <Activity size={15} aria-hidden="true" /> Recent activity
        </button>
      </nav>

      {view === 'activity' ? (
        <ToolHistory />
      ) : (
        <section className="tool-catalog-view" aria-label="Browse and configure tools">
          <div className="tool-catalog-toolbar">
            <div className="tool-catalog-summary">
              <strong>{enabledCount} of {tools.length} enabled</strong>
              <span>Search registered tools and connected MCP tools by name or description.</span>
            </div>
            <div className="tool-catalog-controls">
              <label className="tool-catalog-search">
                <Search size={15} aria-hidden="true" />
                <input
                  type="search"
                  value={query}
                  onChange={event => setQuery(event.target.value)}
                  placeholder="Search tools and capabilities"
                  aria-label="Search tools and descriptions"
                />
                {query && (
                  <button type="button" onClick={() => setQuery('')} aria-label="Clear tool search">
                    <X size={14} />
                  </button>
                )}
              </label>
              <select value={category} onChange={event => setCategory(event.target.value)} aria-label="Filter tools by category">
                <option value="all">All categories ({tools.length})</option>
                {categories.map(group => <option key={group} value={group}>{group} ({categoryCounts.get(group) || 0})</option>)}
              </select>
            </div>
          </div>

          <div className="tool-catalog-results-count">Showing {filtered.length} {filtered.length === 1 ? 'tool' : 'tools'}</div>
          <div className="tool-catalog-results">
            {filtered.length === 0 ? (
              <div className="tool-catalog-empty">
                <Search size={22} aria-hidden="true" />
                <strong>No tools match your search</strong>
                <span>Try another name, category, or capability.</span>
                <button type="button" onClick={() => { setQuery(''); setCategory('all') }}>Clear filters</button>
              </div>
            ) : visibleGroups.map(group => {
              const groupTools = filtered.filter(tool => (tool.group || 'Other') === group)
              const allOn = groupTools.every(tool => tool.enabled)
              return (
                <section className="tool-catalog-group" key={group}>
                  <header className="tool-catalog-group-heading">
                    <div>
                      <h3>{group}</h3>
                      <span>{groupTools.length} {groupTools.length === 1 ? 'tool' : 'tools'}</span>
                    </div>
                    <button type="button" onClick={() => onToggleGroup?.(group, !allOn, groupTools.map(tool => tool.name))}>
                      {allOn ? 'Disable shown' : 'Enable shown'}
                    </button>
                  </header>
                  <div className="tool-catalog-grid">
                    {groupTools.map(tool => {
                      const label = tool.label || labelFor(tool.name)
                      return (
                        <article className={`tool-catalog-card ${tool.enabled ? 'is-enabled' : ''}`} key={tool.name}>
                          <div className="tool-catalog-card-copy">
                            <strong title={label}>{label}</strong>
                            <code title={tool.name}>{tool.name}</code>
                            <p title={tool.description}>{tool.description || 'No description is available for this tool.'}</p>
                          </div>
                          <label className="tool-catalog-toggle" title={`${tool.enabled ? 'Disable' : 'Enable'} ${label}`}>
                            <input
                              type="checkbox"
                              checked={Boolean(tool.enabled)}
                              onChange={event => onToggleTool?.(tool.name, event.target.checked)}
                              aria-label={`${tool.enabled ? 'Disable' : 'Enable'} ${label}`}
                            />
                            <span aria-hidden="true"><Check size={11} /></span>
                          </label>
                        </article>
                      )
                    })}
                  </div>
                </section>
              )
            })}
          </div>
        </section>
      )}
    </div>
  )
}
