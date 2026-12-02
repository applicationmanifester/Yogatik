import React from 'react';
import { generateBotAvatarSvg } from '../botChannels';

export function BotRosterSidebar({ bots = [], activeBotId, onSelectBot, onAddBot }) {
  return (
    <aside
      className="bot-roster-sidebar"
      aria-label="Bot Roster"
      style={{
        width: '240px',
        borderRight: '1px solid rgba(148, 163, 184, 0.2)',
        padding: '12px 8px',
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0 6px 8px' }}>
        <strong style={{ fontSize: '0.85rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
          Bot Roster
        </strong>
        {onAddBot && (
          <button type="button" onClick={onAddBot} aria-label="Add Bot" style={{ fontSize: '0.8rem' }}>
            + New
          </button>
        )}
      </div>

      {bots.map((bot) => {
        const isActive = bot.id === activeBotId;
        const avatar = generateBotAvatarSvg(bot.name);
        return (
          <button
            key={bot.id}
            type="button"
            onClick={() => onSelectBot?.(bot.id)}
            aria-current={isActive ? 'true' : undefined}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
              padding: '8px 10px',
              borderRadius: '8px',
              border: 'none',
              textAlign: 'left',
              cursor: 'pointer',
              background: isActive ? 'rgba(59, 130, 246, 0.18)' : 'transparent',
              color: 'inherit',
            }}
          >
            <img src={avatar} alt="" width={28} height={28} style={{ borderRadius: '50%', flexShrink: 0 }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: '0.9rem', fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {bot.name}
              </div>
              <div style={{ fontSize: '0.72rem', opacity: 0.7 }}>
                {bot.engine} · {bot.executionTier || 'host'}
              </div>
            </div>
            {bot.unreadCount > 0 && (
              <span
                style={{
                  fontSize: '0.7rem',
                  padding: '2px 6px',
                  borderRadius: '999px',
                  background: '#3b82f6',
                  color: '#fff',
                }}
              >
                {bot.unreadCount}
              </span>
            )}
          </button>
        );
      })}
    </aside>
  );
}

export default BotRosterSidebar;
