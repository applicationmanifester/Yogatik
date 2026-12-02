/**
 * Bot Roster / Multi-Persona Contact Manager.
 * Gives each bot its own persona, model, execution tier, and persistent thread state.
 */

export const DEFAULT_BOTS = [
  {
    id: 'bot_architect',
    name: 'Architect',
    role: 'System Architect',
    engine: 'yogatik',
    model: 'gemini-2.5-pro',
    executionTier: 'host',
    systemPrompt: 'You are a senior systems architect focused on clean, modular design.',
    status: 'online',
    unreadCount: 0,
  },
  {
    id: 'bot_coder',
    name: 'Claude Coder',
    role: 'Local CLI Engineer',
    engine: 'claude',
    model: 'sonnet',
    executionTier: 'wsl2',
    systemPrompt: 'You are a pragmatic software engineer. Write clean, tested code.',
    status: 'online',
    unreadCount: 0,
  },
  {
    id: 'bot_reviewer',
    name: 'Security Auditor',
    role: 'Code & Security Reviewer',
    engine: 'codex',
    model: 'o4-mini',
    executionTier: 'docker',
    systemPrompt: 'Audit code for security flaws, edge cases, and regressions.',
    status: 'idle',
    unreadCount: 0,
  },
];

export function createBotRoster(initialBots = DEFAULT_BOTS) {
  const bots = new Map(initialBots.map((b) => [b.id, { ...b }]));
  let activeBotId = initialBots[0]?.id || null;

  return {
    listBots: () => Array.from(bots.values()),
    getBot: (id) => bots.get(id) || null,
    getActiveBot: () => (activeBotId ? bots.get(activeBotId) || null : null),
    selectBot: (id) => {
      if (!bots.has(id)) return false;
      activeBotId = id;
      const bot = bots.get(id);
      bot.unreadCount = 0;
      return true;
    },
    upsertBot: (bot) => {
      if (!bot?.id || !bot?.name) throw new Error('Bot must have id and name');
      const existing = bots.get(bot.id) || {};
      const merged = {
        role: 'Assistant',
        engine: 'yogatik',
        model: 'default',
        executionTier: 'host',
        systemPrompt: '',
        status: 'online',
        unreadCount: 0,
        ...existing,
        ...bot,
      };
      bots.set(bot.id, merged);
      if (!activeBotId) activeBotId = bot.id;
      return merged;
    },
    removeBot: (id) => {
      const deleted = bots.delete(id);
      if (activeBotId === id) {
        activeBotId = bots.keys().next().value || null;
      }
      return deleted;
    },
    incrementUnread: (id) => {
      const bot = bots.get(id);
      if (bot && id !== activeBotId) {
        bot.unreadCount = (bot.unreadCount || 0) + 1;
      }
    },
  };
}
