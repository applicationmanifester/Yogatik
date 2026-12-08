/**
 * Yogatik — Browser Agent Store (P2-3)
 * Manages browser agent sessions and queued actions.
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { browserAgentAPI } from '../apiClient';

export const useBrowserAgentStore = create(
  persist(
    (set, get) => ({
      // State
      sessions: [],
      activeSessionId: null,

      // Actions
      createSession: async (body) => {
        try {
          const { sessionId } = await browserAgentAPI.createSession(body);
          const session = { id: sessionId, ...body, status: 'initialized', actions: [], logs: [] };
          set((s) => ({
            sessions: [...s.sessions, session],
            activeSessionId: sessionId,
          }));
          return sessionId;
        } catch (e) {
          throw new Error(`Create browser session failed: ${e.message}`);
        }
      },

      getSession: async (id) => {
        try {
          const session = await browserAgentAPI.getSession(id);
          set((s) => ({
            sessions: s.sessions.map((sess) =>
              sess.id === id ? { ...sess, ...session } : sess
            ),
            activeSessionId: id,
          }));
          return session;
        } catch (e) {
          console.warn('Browser agent store: getSession failed', e.message);
        }
      },

      queueAction: async (sessionId, body) => {
        try {
          const action = await browserAgentAPI.queueAction(sessionId, body);
          return action;
        } catch (e) {
          throw new Error(`Queue browser action failed: ${e.message}`);
        }
      },
    }),
    {
      name: 'yogatik-browser-agent-store',
      storage: createJSONStorage(() => localStorage),
    }
  )
);