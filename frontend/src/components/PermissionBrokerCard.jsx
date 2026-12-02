import React from 'react';

const RISK_STYLES = {
  safe: { bg: '#064e3b', border: '#10b981', label: 'Safe' },
  moderate: { bg: '#78350f', border: '#f59e0b', label: 'Moderate Risk' },
  high: { bg: '#7c2d12', border: '#f97316', label: 'High Risk' },
  critical: { bg: '#7f1d1d', border: '#ef4444', label: 'Critical Risk' },
};

export function PermissionBrokerCard({ request, onDecide }) {
  if (!request) return null;
  const style = RISK_STYLES[request.risk] || RISK_STYLES.moderate;
  const argsText = typeof request.args === 'string'
    ? request.args
    : JSON.stringify(request.args || {}, null, 2);

  return (
    <div
      className="permission-broker-card"
      role="region"
      aria-label={`Permission request for ${request.toolName}`}
      style={{
        border: `1px solid ${style.border}`,
        borderRadius: '10px',
        padding: '12px 14px',
        margin: '8px 0',
        background: 'rgba(15, 23, 42, 0.85)',
        color: '#f8fafc',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
        <strong style={{ fontSize: '0.95rem' }}>Tool Approval: {request.toolName}</strong>
        <span
          style={{
            fontSize: '0.75rem',
            padding: '2px 8px',
            borderRadius: '999px',
            background: style.bg,
            border: `1px solid ${style.border}`,
          }}
        >
          {style.label}
        </span>
      </div>

      {request.reason && (
        <p style={{ margin: '0 0 8px 0', fontSize: '0.85rem', color: '#cbd5e1' }}>{request.reason}</p>
      )}

      <pre
        style={{
          margin: '0 0 10px 0',
          padding: '8px',
          borderRadius: '6px',
          background: '#020617',
          fontSize: '0.8rem',
          overflowX: 'auto',
          maxHeight: '140px',
        }}
      >
        {argsText}
      </pre>

      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        <button type="button" onClick={() => onDecide?.(request.id, 'allow_once')}>
          Allow Once
        </button>
        <button type="button" onClick={() => onDecide?.(request.id, 'allow_session')}>
          Allow for Session
        </button>
        <button type="button" onClick={() => onDecide?.(request.id, 'deny')}>
          Deny
        </button>
      </div>
    </div>
  );
}

export default PermissionBrokerCard;
