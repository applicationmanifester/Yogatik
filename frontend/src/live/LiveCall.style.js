// ========== LiveCall.style.js — Design tokens + shared styles ==========
// All colors reference CSS custom properties from design-system/global.css

// Call state labels
export const CALL_IDLE = 'idle'
export const CALL_PERMISSION = 'permission'
export const CALL_CONNECTING = 'connecting'
export const CALL_ACTIVE = 'active'
export const CALL_ENDED = 'ended'

// Quality labels
export const QUALITY_NONE = 'none'
export const QUALITY_POOR = 'poor'
export const QUALITY_GOOD = 'good'
export const QUALITY_EXCELLENT = 'excellent'

// Emoji constants
export const MIC_ON = '\u{1F399}'   // 🎙
export const MIC_OFF = '\u{1F399}\u{FE0F}\u{200D}\u{1F5AB}'  // 🎙‍🚫 (mic-off glyph fallback)
export const SPKR_ON = '\u{1F50A}'  // 🔊
export const END_CALL = '\u{274C}'  // ❌

/**
 * Shallow-merge style objects (later overrides earlier).
 */
export function mergeStyles(...objs) {
  return Object.assign({}, ...objs)
}

/**
 * Format seconds as MM:SS.
 */
export function fmtSeconds(sec) {
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

// ---------------------------------------------------------------------------
// Core layout styles
// ---------------------------------------------------------------------------

export const STYLE = {
  backdrop: {
    position: 'fixed',
    inset: 0,
    zIndex: 9999,
    background: 'rgba(0,0,0,0.55)',
    backdropFilter: 'blur(6px)',
    WebkitBackdropFilter: 'blur(6px)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '24px',
    fontFamily: 'system-ui, -apple-system, sans-serif',
  },

  panel: {
    width: 'min(98vw, 720px)',
    height: 'min(90vh, 760px)',
    background: 'var(--color-panel)',
    border: '1px solid var(--color-border)',
    borderRadius: '16px',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    boxShadow: '0 24px 48px rgba(0,0,0,0.25)',
  },

  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '16px 20px',
    borderBottom: '1px solid var(--color-border)',
    background: 'var(--color-bg-elevated)',
  },

  title: {
    fontSize: '17px',
    fontWeight: '700',
    color: 'var(--color-text)',
    letterSpacing: '-0.01em',
  },

  subtitle: {
    fontSize: '13px',
    color: 'var(--color-text-muted)',
    marginTop: '2px',
  },

  closeBtn: {
    background: 'transparent',
    border: 'none',
    color: 'var(--color-text-muted)',
    fontSize: '20px',
    cursor: 'pointer',
    padding: '4px',
    borderRadius: '8px',
    lineHeight: 1,
  },

  statusBar: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    padding: '10px 20px',
    borderBottom: '1px solid var(--color-border)',
    background: 'var(--color-bg-elevated)',
  },

  metaLabel: {
    fontSize: '12px',
    fontWeight: '600',
    letterSpacing: '0.05em',
    textTransform: 'uppercase',
    color: 'var(--color-text-muted)',
  },

  pillBase: {
    fontSize: '11px',
    fontWeight: '700',
    padding: '4px 10px',
    borderRadius: '20px',
    textTransform: 'uppercase',
    letterSpacing: '0.03em',
    userSelect: 'none',
  },

  pillActive: {
    background: '#dcfce7',
    color: '#166534',
  },

  pillConnecting: {
    background: '#fef3c7',
    color: '#92400e',
  },

  pillEnded: {
    background: '#fee2e2',
    color: '#991b1b',
  },

  pillNeutral: {
    background: '#e5e7eb',
    color: '#6b7280',
  },

  stage: {
    flex: 1,
    position: 'relative',
    overflow: 'hidden',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },

  videoRemote: {
    width: '100%',
    height: '100%',
    background: '#0b0f19',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },

  videoLocal: {
    width: 150,
    height: 150,
    borderRadius: '12px',
    overflow: 'hidden',
    position: 'absolute',
    bottom: 20,
    right: 20,
    border: '2px solid var(--color-border)',
    background: '#0b0f19',
    zIndex: 10,
  },

  videoEl: {
    width: '100%',
    height: '100%',
    objectFit: 'cover',
  },

  stageCentered: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    height: '100%',
    color: 'var(--color-text-muted)',
  },

  overlayBadge: {
    position: 'absolute',
    bottom: 12,
    left: 12,
    padding: '4px 8px',
    borderRadius: '6px',
    background: 'rgba(0,0,0,0.55)',
    color: '#fff',
    fontSize: '11px',
    fontWeight: '600',
    backdropFilter: 'blur(4px)',
  },

  meterWrap: {
    position: 'absolute',
    top: 88,
    right: 24,
    width: 120,
  },

  meterBar: {
    width: '100%',
    height: 6,
    background: '#334155',
    borderRadius: 3,
    overflow: 'hidden',
  },

  meterFill: {
    height: '100%',
    width: 'var(--meter-level, 40%)',
    background: '#22d3ee',
    transition: 'width 120ms ease-out',
  },

  transcriptWrap: {
    position: 'absolute',
    bottom: 96,
    left: 24,
    right: 24,
  },

  transcriptHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: '8px',
  },

  transcriptTitle: {
    fontSize: '13px',
    fontWeight: '700',
    color: '#67e8f9',
  },

  transcriptList: {
    maxHeight: 140,
    overflowY: 'auto',
  },

  transcriptItem: {
    fontSize: '12.5px',
    padding: '4px 8px',
    borderRadius: '8px',
    background: 'rgba(255,255,255,0.06)',
    color: '#e2e8f0',
    marginBottom: '4px',
  },

  controls: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    padding: '16px 20px',
    borderTop: '1px solid var(--color-border)',
  },

  iconBtn: {
  width: 44,
  height: 44,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: '12px',
  border: 'none',
  background: '#f1f5f9',
  color: '#64748b',
  cursor: 'pointer',
  fontSize: '18px',
  },

  iconBtnActive: {
  background: '#dbeafe',
  color: '#2563eb',
  },

  iconBtnDanger: {
  background: '#fee2e2',
  color: '#b91c1c',
  },
}
