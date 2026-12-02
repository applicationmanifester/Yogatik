import React, { useState } from 'react';

export function OAuthMarketplaceModal({ connectors = [], onConnect, onDisconnect, onClose }) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');

  const filtered = connectors.filter((c) => {
    if (category !== 'all' && c.category !== category) return false;
    if (query.trim() && !c.name.toLowerCase().includes(query.trim().toLowerCase())) return false;
    return true;
  });

  return (
    <div
      className="oauth-marketplace-modal"
      role="dialog"
      aria-label="App Marketplace"
      style={{
        padding: '16px',
        borderRadius: '12px',
        background: '#0f172a',
        color: '#f8fafc',
        border: '1px solid rgba(148, 163, 184, 0.25)',
        maxWidth: '640px',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
        <h3 style={{ margin: 0 }}>App Marketplace (OAuth Connectors)</h3>
        {onClose && (
          <button type="button" onClick={onClose} aria-label="Close Marketplace">
            Close
          </button>
        )}
      </div>

      <div style={{ display: 'flex', gap: '8px', marginBottom: '12px' }}>
        <input
          type="search"
          placeholder="Search apps..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ flex: 1, padding: '6px 10px', borderRadius: '6px' }}
        />
        <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Filter by category">
          <option value="all">All Categories</option>
          <option value="Developer">Developer</option>
          <option value="Communication">Communication</option>
          <option value="Productivity">Productivity</option>
        </select>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '10px' }}>
        {filtered.map((app) => (
          <div
            key={app.id}
            style={{
              padding: '12px',
              borderRadius: '8px',
              border: '1px solid rgba(148, 163, 184, 0.2)',
              background: 'rgba(30, 41, 59, 0.6)',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              gap: '8px',
            }}
          >
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong>{app.name}</strong>
                <span style={{ fontSize: '0.72rem', opacity: 0.7 }}>{app.category}</span>
              </div>
              <p style={{ margin: '4px 0 0', fontSize: '0.8rem', color: '#cbd5e1' }}>{app.description}</p>
            </div>
            <div>
              {app.connected ? (
                <button type="button" onClick={() => onDisconnect?.(app.id)}>
                  Disconnect
                </button>
              ) : (
                <button type="button" onClick={() => onConnect?.(app.id)}>
                  Connect
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export default OAuthMarketplaceModal;
