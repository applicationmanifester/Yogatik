import React, { useState, useMemo } from 'react'
import {
  GitCommit, Check, Copy, CheckCheck, Columns2, Rows3, MessageSquarePlus,
} from 'lucide-react'
import { Modal } from './Modal'
import { lineDiff, summarizeDiff } from '../diffPreview'
import { diffTexts, toSideBySide } from '../workspace/diffModel'

/**
 * Visual Diff Review Modal with Unified & Split modes and inline composer comment chips.
 */
export function DiffReviewModal({
  isOpen,
  onClose,
  filePath = 'Proposed Changes',
  originalCode = '',
  modifiedCode = '',
  onAccept,
}) {
  const [copied, setCopied] = useState(false)
  const [viewMode, setViewMode] = useState('unified') // 'unified' | 'split'
  const [applying, setApplying] = useState(false)
  const [commentLine, setCommentLine] = useState(null)
  const [commentDraft, setCommentDraft] = useState('')

  const diffRows = useMemo(() => lineDiff(originalCode, modifiedCode), [originalCode, modifiedCode])
  const stats = useMemo(() => summarizeDiff(diffRows), [diffRows])
  const splitPairs = useMemo(() => {
    if (viewMode !== 'split') return []
    const model = diffTexts(originalCode, modifiedCode)
    const allRows = (model.hunks || []).flatMap((h) => h.rows || [])
    return toSideBySide(allRows)
  }, [viewMode, originalCode, modifiedCode])

  if (!isOpen) return null

  const handleCopy = () => {
    navigator.clipboard.writeText(modifiedCode)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const handleAccept = async () => {
    setApplying(true)
    try {
      if (onAccept) {
        await onAccept(modifiedCode, filePath)
      }
      onClose?.()
    } finally {
      setApplying(false)
    }
  }

  const submitLineComment = (lineNo, textLine) => {
    const comment = commentDraft.trim()
    if (!comment) return
    window.dispatchEvent(new CustomEvent('yogatik:add-context-chip', {
      detail: {
        type: 'review-comment',
        label: `${String(filePath).split('/').pop()}:L${lineNo}`,
        filePath,
        startLine: lineNo,
        endLine: lineNo,
        comment,
        snippet: String(textLine || '').trim(),
      },
    }))
    setCommentDraft('')
    setCommentLine(null)
  }

  return (
    <Modal
      title={
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <GitCommit size={18} style={{ color: '#38bdf8' }} />
          <span>Review Diff — {filePath}</span>
        </div>
      }
      onClose={onClose}
      footer={
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="diff-stat-badge add">+{stats.added}</span>
            <span className="diff-stat-badge del">-{stats.removed}</span>
            <span style={{ fontSize: 12, color: 'var(--text-secondary, #94a3b8)', marginLeft: 4 }}>
              {diffRows.length} lines compared
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              className="small-btn"
              onClick={() => setViewMode(m => (m === 'unified' ? 'split' : 'unified'))}
              title={viewMode === 'unified' ? 'Switch to Split Diff' : 'Switch to Unified Diff'}
            >
              {viewMode === 'unified' ? <Columns2 size={13} /> : <Rows3 size={13} />}
              <span>{viewMode === 'unified' ? 'Split View' : 'Unified View'}</span>
            </button>
            <button
              type="button"
              className="small-btn"
              onClick={handleCopy}
              title="Copy modified code to clipboard"
            >
              {copied ? <Check size={13} style={{ color: '#10b981' }} /> : <Copy size={13} />}
              <span>{copied ? 'Copied' : 'Copy Code'}</span>
            </button>
            <button
              type="button"
              className="small-btn"
              onClick={onClose}
            >
              Reject
            </button>
            <button
              type="button"
              className="small-btn btn-primary"
              onClick={handleAccept}
              disabled={applying}
              style={{
                background: 'linear-gradient(135deg, #10b981, #059669)',
                color: '#fff',
                border: 'none',
                fontWeight: 600,
              }}
            >
              <CheckCheck size={14} />
              <span>{applying ? 'Applying…' : 'Accept & Apply'}</span>
            </button>
          </div>
        </div>
      }
    >
      <div className="diff-viewer-container">
        <div className="diff-rows-scroll">
          {viewMode === 'unified' ? diffRows.map((row, idx) => (
            <React.Fragment key={idx}>
              <div className={`diff-row-line ${row.type}`} style={{ display: 'flex', alignItems: 'center' }}>
                <span className="diff-line-num">{idx + 1}</span>
                <span className="diff-line-prefix">
                  {row.type === 'add' ? '+' : row.type === 'del' ? '-' : ' '}
                </span>
                <span className="diff-line-text" style={{ flex: 1 }}>{row.text || '\u00A0'}</span>
                <button
                  type="button"
                  className="icon-btn"
                  title="Comment on line to Composer"
                  aria-label={`Comment line ${idx + 1}`}
                  onClick={() => { setCommentLine(idx + 1); setCommentDraft('') }}
                  style={{ opacity: 0.55 }}
                >
                  <MessageSquarePlus size={12} />
                </button>
              </div>
              {commentLine === idx + 1 && (
                <div style={{ display: 'flex', gap: 6, padding: '6px 10px', background: 'rgba(56,189,248,0.1)' }}>
                  <input
                    type="text"
                    autoFocus
                    value={commentDraft}
                    onChange={(e) => setCommentDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && commentDraft.trim()) { e.preventDefault(); submitLineComment(idx + 1, row.text) }
                      if (e.key === 'Escape') { e.preventDefault(); setCommentLine(null) }
                    }}
                    placeholder={`Add comment for line ${idx + 1}…`}
                    style={{ flex: 1, fontSize: 12, padding: '4px 8px' }}
                  />
                  <button type="button" className="small-btn btn-primary" disabled={!commentDraft.trim()} onClick={() => submitLineComment(idx + 1, row.text)}>Attach Chip</button>
                  <button type="button" className="small-btn" onClick={() => setCommentLine(null)}>Cancel</button>
                </div>
              )}
            </React.Fragment>
          )) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
              {splitPairs.map((p, idx) => (
                <div key={idx} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
                  <div className={`diff-row-line ${p.left ? p.left.type : 'same'}`}>
                    <span className="diff-line-num">{p.left?.oldNo ?? ''}</span>
                    <span className="diff-line-text">{p.left?.text ?? '\u00A0'}</span>
                  </div>
                  <div className={`diff-row-line ${p.right ? p.right.type : 'same'}`}>
                    <span className="diff-line-num">{p.right?.newNo ?? ''}</span>
                    <span className="diff-line-text">{p.right?.text ?? '\u00A0'}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Modal>
  )
}
