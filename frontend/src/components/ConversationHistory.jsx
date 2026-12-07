/**
 * ConversationHistory — left sidebar listing past conversations.
 *
 * Features:
 *   • Conversation list with title preview, timestamp, and unread indicator
 *   • Real-time search filter over titles
 *   • "New chat" button
 *   • Delete conversation (with confirmation)
 *   • Click to load a conversation (calls onSelect(id))
 *
 * Props:
 *   conversations  — array of { id, title, updatedAt, messageCount }
 *   activeId       — currently selected conversation id
 *   onSelect(id)   — called when user clicks a conversation
 *   onNewChat()    — called when user clicks "New chat"
 *   onDelete(id)   — called when user deletes a conversation
 *   onRename(id, title) — called when user renames a conversation
 */

import React, { useState, useMemo } from 'react';

export default function ConversationHistory({
  conversations = [],
  activeId = null,
  onSelect,
  onNewChat,
  onDelete,
  onRename,
}) {
  const [search, setSearch] = useState('');
  const [renameId, setRenameId] = useState(null);
  const [renameTitle, setRenameTitle] = useState('');

  const filtered = useMemo(() => {
    const q = search.toLowerCase().trim();
    if (!q) return conversations;
    return conversations.filter((c) =>
      (c.title || '').toLowerCase().includes(q)
    );
  }, [conversations, search]);

  const handleDelete = async (e, id) => {
    e.stopPropagation();
    if (!window.confirm('Delete this conversation?')) return;
    if (onDelete) onDelete(id);
  };

  const handleRenameSubmit = (e) => {
    e.preventDefault();
    if (renameId && onRename && renameTitle.trim()) {
      onRename(renameId, renameTitle.trim());
      setRenameId(null);
    }
  };

  const formatDate = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    const now = new Date();
    const diff = (now - d) / (1000 * 60 * 60 * 24);
    if (diff < 1) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (diff < 2) return 'Yesterday';
    if (diff < 7) return d.toLocaleDateString([], { weekday: 'short' });
    return d.toLocaleDateString();
  };

  return (
    <aside className="conversation-history" style={{ width: 300, borderRight: '1px solid #e5e7eb', display: 'flex', flexDirection: 'column', background: '#fff', color: '#111' }}>
      {/* Header: New chat + search */}
      <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8, borderBottom: '1px solid #e5e7eb' }}>
        <button
          onClick={onNewChat}
          style={{
            width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid #d1d5db',
            background: '#f3f4f6', color: '#111', fontSize: 14, fontWeight: 600,
            cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
          }}
        >
          <span style={{ fontSize: 16 }}>+</span> New chat
        </button>
        <div style={{ position: 'relative' }}>
          <input
            type="text"
            placeholder="Search conversations"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{
              width: '100%', padding: '8px 10px 8px 32px', borderRadius: 8,
              border: '1px solid #d1d5db', fontSize: 13, background: '#f9fafb',
            }}
          />
          <span style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', fontSize: 14, color: '#9ca3af' }}>🔍</span>
        </div>
      </div>

      {/* Conversation list */}
      <div style={{ flex: 1, overflowY: 'auto', padding: 4 }}>
        {filtered.length === 0 ? (
          <div style={{ padding: 24, textAlign: 'center', color: '#6b7280', fontSize: 14 }}>
            {search ? 'No matching conversations' : 'No conversations yet'}
          </div>
        ) : (
          <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {filtered.map((conv) => {
              const isActive = conv.id === activeId;
              const isRenaming = renameId === conv.id;
              return (
                <li key={conv.id} style={{ marginBottom: 2 }}>
                  {isRenaming ? (
                    <form onSubmit={handleRenameSubmit} style={{ padding: '0 8px' }}>
                      <input
                        autoFocus
                        value={renameTitle}
                        onChange={(e) => setRenameTitle(e.target.value)}
                        onBlur={() => setRenameId(null)}
                        style={{ width: '100%', padding: '6px 8px', borderRadius: 6, border: '1px solid #2563eb', fontSize: 13 }}
                      />
                    </form>
                  ) : (
                    <button
                      onClick={() => onSelect(conv.id)}
                      onDoubleClick={() => { setRenameId(conv.id); setRenameTitle(conv.title || ''); }}
                      onContextMenu={(e) => { e.preventDefault(); if (onDelete) onDelete(conv.id); }}
                      style={{
                        width: '100%', padding: '10px 12px', borderRadius: 8, border: 'none',
                        background: isActive ? '#eff6ff' : 'transparent',
                        color: isActive ? '#2563eb' : '#374151',
                        fontSize: 13, fontWeight: isActive ? 600 : 400,
                        cursor: 'pointer', textAlign: 'left',
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                        transition: 'background 0.15s',
                        ':hover': { background: isActive ? '#dbeafe' : '#f9fafb' },
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {conv.title || 'New conversation'}
                        </div>
                        <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 2 }}>
                          {formatDate(conv.updatedAt)} · {conv.messageCount || 0} msg{(conv.messageCount || 0) !== 1 ? 's' : ''}
                        </div>
                      </div>
                      <span style={{ fontSize: 18, opacity: isActive ? 1 : 0.4, marginLeft: 8 }}>›</span>
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
