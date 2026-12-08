import React, { useMemo, useState, useSyncExternalStore } from 'react'
import { Activity, AlertCircle, CheckCircle2, Clock3, LoaderCircle, Search, X } from 'lucide-react'
import { getToolExecutionHistory, subscribeToolExecutionHistory } from '../toolExecutionHistory'

const FILTERS = ['all', 'running', 'success', 'failed']

function displayName(name) {
  return String(name || 'unknown_tool').replace(/_/g, ' ')
}

export function ToolHistory() {
  const entries = useSyncExternalStore(
    subscribeToolExecutionHistory,
    getToolExecutionHistory,
    getToolExecutionHistory,
  )
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('all')

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return entries.filter(entry => {
      const matchesStatus = status === 'all' || entry.status === status
      const matchesQuery = !needle || `${entry.name} ${entry.agent}`.toLowerCase().includes(needle)
      return matchesStatus && matchesQuery
    })
  }, [entries, query, status])

  return (
    <section className="tool-history-view" aria-label="Recent tool activity">
      <div className="tool-history-heading">
        <div className="tool-history-title">
          <span className="tool-history-icon"><Activity size={17} aria-hidden="true" /></span>
          <div>
            <h3>Recent tool activity</h3>
            <p>Latest calls from this app session. Arguments and results are not stored here.</p>
          </div>
        </div>
        <span className="tool-history-count">{entries.length} / 200</span>
      </div>

      <div className="tool-history-controls">
        <label className="tool-catalog-search">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder="Filter by tool or agent"
            aria-label="Filter tool activity by tool or agent"
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} aria-label="Clear activity search">
              <X size={14} />
            </button>
          )}
        </label>
        <div className="tool-history-filters" role="group" aria-label="Filter activity by status">
          {FILTERS.map(filter => (
            <button
              key={filter}
              type="button"
              className={status === filter ? 'active' : ''}
              aria-pressed={status === filter}
              onClick={() => setStatus(filter)}
            >
              {filter === 'all' ? 'All' : filter[0].toUpperCase() + filter.slice(1)}
            </button>
          ))}
        </div>
      </div>

      <div className="tool-history-list" aria-live="polite">
        {filtered.length === 0 ? (
          <div className="tool-history-empty">
            <Clock3 size={22} aria-hidden="true" />
            <strong>{entries.length ? 'No activity matches these filters' : 'No tool calls yet'}</strong>
            <span>{entries.length ? 'Try another tool name or status.' : 'Completed and running tool calls will appear here.'}</span>
          </div>
        ) : filtered.map(entry => {
          const StatusIcon = entry.status === 'success'
            ? CheckCircle2
            : entry.status === 'failed'
              ? AlertCircle
              : LoaderCircle
          return (
            <article className={`tool-history-row is-${entry.status}`} key={entry.id}>
              <StatusIcon size={16} className="tool-history-status-icon" aria-hidden="true" />
              <div className="tool-history-row-main">
                <strong title={entry.name}>{displayName(entry.name)}</strong>
                <span>{entry.agent ? `Agent: ${entry.agent} · ` : ''}{new Date(entry.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
              </div>
              <div className="tool-history-row-meta">
                <span>{entry.status === 'running' ? 'Running' : entry.status === 'success' ? 'Completed' : 'Failed'}</span>
                {entry.durationMs !== null && <small>{(entry.durationMs / 1000).toFixed(1)}s</small>}
              </div>
            </article>
          )
        })}
      </div>
    </section>
  )
}
