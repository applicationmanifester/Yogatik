import React, { memo, useMemo, useState } from 'react'
import { Columns2, Rows3, FileWarning, MessageSquarePlus, Search, X } from 'lucide-react'
import { toSideBySide, hunkHeader } from '../workspace/diffModel'

/**
 * DiffView — renders the model diffModel produces with Inline/Split modes,
 * in-diff Ctrl+F search, and clickable line review comments that drop into
 * the composer as structured context chips.
 */

const Segments = memo(function Segments({ row }) {
  if (!row) return null
  if (!row.segments) return <>{row.text || ' '}</>
  return (
    <>
      {row.segments.map((s, i) => (
        s.changed
          ? <mark key={i} className="ws-word">{s.text}</mark>
          : <span key={i}>{s.text}</span>
      ))}
    </>
  )
})

function InlineRows({ rows, searchQuery, onSelectLine, commentingRowKey, commentDraft, setCommentDraft, onSubmitComment, onCancelComment }) {
  const q = String(searchQuery || '').trim().toLowerCase()
  return rows.map((r, i) => {
    const key = `${r.oldNo ?? ''}:${r.newNo ?? ''}:${i}`
    const lineNo = r.newNo ?? r.oldNo
    const matched = Boolean(q && String(r.text || '').toLowerCase().includes(q))
    const isCommenting = commentingRowKey === key
    return (
      <React.Fragment key={i}>
        <div
          className={`ws-diff-line ${r.type}${matched ? ' diff-search-hit' : ''}`}
          style={matched ? { outline: '1px solid rgba(250, 204, 21, 0.55)', background: 'rgba(250, 204, 21, 0.08)' } : undefined}
        >
          <span className="ws-ln">{r.oldNo ?? ''}</span>
          <span className="ws-ln">{r.newNo ?? ''}</span>
          <span className="ws-sign">{r.type === 'add' ? '+' : r.type === 'del' ? '-' : ' '}</span>
          <code><Segments row={r} /></code>
          {onSelectLine && lineNo != null && (
            <button
              type="button"
              className="icon-btn"
              title="Add inline review comment to composer"
              aria-label={`Comment on line ${lineNo}`}
              onClick={() => onSelectLine(key, lineNo, r.text || '')}
              style={{ marginLeft: 'auto', opacity: 0.65, padding: '0 4px' }}
            >
              <MessageSquarePlus size={11} />
            </button>
          )}
        </div>
        {isCommenting && (
          <div style={{ display: 'flex', gap: 6, padding: '6px 10px', background: 'rgba(56, 189, 248, 0.08)', borderTop: '1px solid rgba(56, 189, 248, 0.25)', borderBottom: '1px solid rgba(56, 189, 248, 0.25)' }}>
            <input
              type="text"
              autoFocus
              value={commentDraft}
              onChange={(e) => setCommentDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && commentDraft.trim()) { e.preventDefault(); onSubmitComment(lineNo, r.text || '') }
                if (e.key === 'Escape') { e.preventDefault(); onCancelComment() }
              }}
              placeholder={`Review comment on line ${lineNo}…`}
              style={{ flex: 1, fontSize: 11.5, padding: '4px 8px', borderRadius: 5, border: '1px solid rgba(56,189,248,0.35)', background: 'rgba(0,0,0,0.25)', color: 'inherit' }}
            />
            <button type="button" className="ws-primary-btn sm" disabled={!commentDraft.trim()} onClick={() => onSubmitComment(lineNo, r.text || '')}>Attach</button>
            <button type="button" className="ws-ghost-btn sm" onClick={onCancelComment}>Cancel</button>
          </div>
        )}
      </React.Fragment>
    )
  })
}

function SplitRows({ rows }) {
  const pairs = useMemo(() => toSideBySide(rows), [rows])
  return pairs.map((p, i) => (
    <div key={i} className="ws-diff-split">
      <div className={`ws-diff-line ${p.left ? p.left.type : 'gap'}`}>
        <span className="ws-ln">{p.left?.oldNo ?? ''}</span>
        <code>{p.left ? <Segments row={p.left} /> : ''}</code>
      </div>
      <div className={`ws-diff-line ${p.right ? p.right.type : 'gap'}`}>
        <span className="ws-ln">{p.right?.newNo ?? ''}</span>
        <code>{p.right ? <Segments row={p.right} /> : ''}</code>
      </div>
    </div>
  ))
}

export function DiffView({
  hunks = [],
  title = null,
  added = 0,
  removed = 0,
  note = null,
  binary = false,
  truncated = false,
  defaultMode = 'inline',
  actions = null,
  onAddComment = null,
}) {
  const [mode, setMode] = useState(defaultMode)
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [commentTarget, setCommentTarget] = useState(null) // { key, lineNo, snippet }
  const [commentDraft, setCommentDraft] = useState('')

  const empty = !binary && !truncated && !hunks.length

  const emitComment = (lineNo, snippet) => {
    const text = commentDraft.trim()
    if (!text) return
    const chip = {
      type: 'review-comment',
      label: `${title ? title.split('/').pop() : 'Diff'}:L${lineNo}`,
      filePath: title || 'diff',
      startLine: lineNo,
      endLine: lineNo,
      comment: text,
      snippet: String(snippet || '').trim(),
    }
    if (typeof onAddComment === 'function') {
      onAddComment(chip)
    } else if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('yogatik:add-context-chip', { detail: chip }))
    }
    setCommentDraft('')
    setCommentTarget(null)
  }

  return (
    <div
      className="ws-diff"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
          e.preventDefault()
          e.stopPropagation()
          setFindOpen((v) => !v)
        }
      }}
    >
      <div className="ws-diff-head">
        {title && <span className="ws-diff-title" title={title}>{title}</span>}
        <span className="ws-diff-stat">
          <b className="add">+{added}</b> <b className="del">−{removed}</b>
        </span>
        <div className="ws-diff-actions">
          {actions}
          <button
            className="icon-btn"
            title="Find in diff (Ctrl+F)"
            aria-label="Find in diff"
            onClick={() => setFindOpen(v => !v)}
          >
            <Search size={13} />
          </button>
          <button
            className="icon-btn"
            title={mode === 'inline' ? 'Side by side' : 'Inline'}
            aria-label={mode === 'inline' ? 'Side by side' : 'Inline'}
            onClick={() => setMode(m => (m === 'inline' ? 'split' : 'inline'))}
          >
            {mode === 'inline' ? <Columns2 size={13} /> : <Rows3 size={13} />}
          </button>
        </div>
      </div>

      {findOpen && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 8px', background: 'rgba(255,255,255,0.03)', borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
          <Search size={12} style={{ opacity: 0.6 }} />
          <input
            type="text"
            autoFocus
            value={findQuery}
            onChange={(e) => setFindQuery(e.target.value)}
            placeholder="Find inside diff…"
            style={{ flex: 1, fontSize: 11.5, background: 'transparent', border: 'none', color: 'inherit', outline: 'none' }}
          />
          <button type="button" className="icon-btn" aria-label="Close find" onClick={() => { setFindQuery(''); setFindOpen(false) }}>
            <X size={12} />
          </button>
        </div>
      )}

      {note && <div className="ws-hint">{note}</div>}

      {binary && (
        <div className="ws-empty sm"><FileWarning size={18} /><p>Binary file — no text diff to show.</p></div>
      )}
      {truncated && (
        <div className="ws-empty sm">
          <FileWarning size={18} />
          <p>Too large to diff line by line.</p>
          <span>Comparing files this size would freeze the window, so it is reported instead of attempted.</span>
        </div>
      )}
      {empty && <div className="ws-empty sm"><p>No changes.</p></div>}

      {!binary && !truncated && hunks.length > 0 && (
        <div className={`ws-diff-body ${mode}`}>
          {hunks.map((h, i) => (
            <div className="ws-hunk" key={i}>
              <div className="ws-hunk-head">{hunkHeader(h)}</div>
              {mode === 'inline' ? (
                <InlineRows
                  rows={h.rows}
                  searchQuery={findQuery}
                  onSelectLine={(key, lineNo, snippet) => {
                    setCommentTarget({ key, lineNo, snippet })
                    setCommentDraft('')
                  }}
                  commentingRowKey={commentTarget?.key || null}
                  commentDraft={commentDraft}
                  setCommentDraft={setCommentDraft}
                  onSubmitComment={(lineNo, snippet) => emitComment(lineNo, snippet)}
                  onCancelComment={() => setCommentTarget(null)}
                />
              ) : (
                <SplitRows rows={h.rows} />
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export default DiffView
