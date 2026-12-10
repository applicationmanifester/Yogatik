import React, { useState, useMemo } from 'react'
import { FileText, ListCollapse, ListPlus, ShieldCheck, ShieldAlert } from 'lucide-react'

/**
 * The inline-citations strip under an answer that cited doc_search results.
 *
 * Data-only and additive to the message: MessageBubble derives `strip` from
 * the FINISHED answer text + the per-message tool result (citations.js
 * `buildSourcesStrip`), so raw message text in the db is never touched.
 *
 * @param {null | { count: number, items: Array<{
 *   n: number, docName: string, chunk?: number, of?: number,
 *   preview: string, score?: number }>}} strip
 *   null / empty ⇒ renders nothing — the hide-when-no-citations contract.
 */
export const CitationsStrip = React.memo(function CitationsStrip({ strip }) {
  const [open, setOpen] = useState(false)

  /** Group items by extracted domain so repeated sources collapse into one block. */
  const grouped = useMemo(() => {
    if (!strip || !Array.isArray(strip.items) || !strip.items.length) return []
    const byDomain = new Map()
    for (const item of strip.items) {
      const domain = extractDomain(item.docName || '')
      if (!byDomain.has(domain)) byDomain.set(domain, [])
      byDomain.get(domain).push(item)
    }
    return Array.from(byDomain.entries())
  }, [strip])

  if (!grouped.length) return null

  const count = strip.count ?? strip.items.length
  const toggle = () => setOpen(v => !v)

  /** Extract a domain label from a docName that may be a URL, path or plain name. */
  function extractDomain(name) {
    if (!name) return 'Unknown'
    try {
      const u = new URL(name)
      return u.hostname.replace(/^www\./, '')
    } catch (_) {
      const m = name.match(/([a-z0-9-]+\.[a-z]{2,})\/?/i)
      return m ? m[1] : name
    }
  }

  /** Reliability tier from domain heuristics (hard-coded whitelist). */
  function reliability(domain) {
    const high = /^(wikipedia\.org|mozilla\.org|developer\.mozilla\.org|python\.org|developer\.apple\.com|developer\.android\.com|kubernetes\.io|reactjs\.org|nextjs\.org|typescriptlang\.org|nodejs\.org|rust-lang\.org|golang\.org|docs\.python\.org|pytorch\.org|tensorflow\.org|huggingface\.co|github\.com|stackoverflow\.com)$/i
    const med = /^(medium\.com|dev\.to|hashnode\.com|substack\.com|reddit\.com|news\.ycombinator\.com)$/i
    if (high.test(domain)) return { tier: 'high', label: 'High', color: '#10b981', icon: <ShieldCheck size={10} strokeWidth={2} /> }
    if (med.test(domain)) return { tier: 'medium', label: 'Medium', color: '#f59e0b', icon: <ShieldAlert size={10} strokeWidth={2} /> }
    return { tier: 'low', label: 'Low', color: '#ef4444', icon: <ShieldAlert size={10} strokeWidth={2} /> }
  }

  return (
    <div className="citations-strip" data-testid="citations-strip" style={{ marginTop: 10 }}>
      <div
        className="sources-title"
        style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-muted, #71717a)', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 6 }}
      >
        <FileText size={12} /> Cited passages ({count})
        Cited passages ({count}) · {grouped.length} source{grouped.length !== 1 ? 's' : ''}
        <button
          type="button"
          className="icon-btn citation-expand-btn"
          onClick={toggle}
          title={open ? 'Hide cited passages' : 'Show cited passages'}
          aria-expanded={open}
          style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', padding: '0 2px' }}
        >
          {open ? <ListCollapse size={11} /> : <ListPlus size={11} />}
        </button>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {grouped.map(([domain, items]) => {
          const rel = reliability(domain)
          return (
            <div key={domain} style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px', color: rel.color }}>
                {rel.icon} {domain}
              </span>
              {items.map((item) => (
                <button
                  key={item.n}
                  type="button"
                  className="source-item source-chip citation-chip"
                  data-testid="citation-chip"
                  title={item.preview || ''}
                  onClick={toggle}
                  style={{ fontSize: 10.5, padding: '2px 7px', borderRadius: 4, background: 'var(--bg-secondary)', border: `1px solid ${rel.color}33`, display: 'inline-flex', alignItems: 'center', gap: 4, color: rel.color, cursor: 'pointer' }}
                >
                  <span style={{ fontWeight: 700 }}>[+{item.n}]</span> [{rel.tier[0]}]
                </button>
              ))}
            </div>
          )
        })}
      </div>
      {open && (
        <div className="citations-detail" data-testid="citations-detail" style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {grouped.map(([domain]) => {
            const rel = reliability(domain)
            return (
              <div key={domain} style={{ borderLeft: `3px solid ${rel.color}`, paddingLeft: 8 }}>
                <div style={{ fontWeight: 700, color: rel.color, fontSize: 11, marginBottom: 4 }}>{domain} — {rel.label} reliability</div>
                {strip.items.filter(i => extractDomain(i.docName || '') === domain).map((item) => (
                  <div
                    key={item.n}
                    className="citation-detail-row"
                    data-testid="citation-detail-row"
                    style={{ fontSize: 11.5, color: 'var(--text-secondary, #aaa)', lineHeight: 1.45, padding: '6px 8px', background: 'var(--bg-secondary, rgba(255,255,255,0.04))', borderRadius: 6, border: `1px solid ${rel.color}22` }}
                  >
                    <span style={{ fontWeight: 600, color: rel.color }}>[{item.n}]</span> {item.docName}
                    {item.chunk != null && (
                      <span style={{ opacity: 0.7 }}> · chunk {item.chunk}{item.of ? `/${item.of}` : ''}</span>
                    )}
                    {typeof item.score === 'number' && Number.isFinite(item.score) && (
                      <span style={{ opacity: 0.6 }}> · score {item.score}</span>
                    )}
                    <div style={{ marginTop: 3 }}>{item.preview}</div>
                  </div>
                ))}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
})

export default CitationsStrip
