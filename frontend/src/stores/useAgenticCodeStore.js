/**
 * Yogatik — Agentic Coding Store (P1-2)
 * Manages autonomous coding sessions.
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { agenticCodeAPI } from '../apiClient';

export const useAgenticCodeStore = create(
  persist(
    (set, get) => ({
      // State
      sessions: [],
      activeSessionId: null,
      activeSession: null,
      isRunningStep: false,

      // Actions
      createSession: async (body) => {
        try {
          const { sessionId } = await agenticCodeAPI.createSession(body);
          const session = { id: sessionId, ...body, status: 'initialized', createdAt: new Date().toISOString() };
          set((s) => ({
            sessions: [...s.sessions, session],
            activeSessionId: sessionId,
            activeSession: session,
          }));
          return sessionId;
        } catch (e) {
          throw new Error(`Create agentic session failed: ${e.message}`);
        }
      },

      getSession: async (id) => {
        try {
          const session = await agenticCodeAPI.getSession(id);
          set((s) => ({
            sessions: s.sessions.map((s) => (s.id === id ? { ...s, ...session } : s)),
            activeSessionId: id,
            activeSession: session,
          }));
          return session;
        } catch (e) {
          console.warn('Agentic code store: getSession failed', e.message);
        }
      },

      runStep: async (id) => {
        set({ isRunningStep: true });
        try {
          const result = await agenticCodeAPI.runStep(id);
          set((s) => ({
            sessions: s.sessions.map((s) =>
              s.id === id ? { ...s, status: result.status, logs: result.logs } : s
            ),
            activeSession:
              s.activeSessionId === id ? { ...s.activeSession, status: result.status } : s.activeSession,
          }));
          return result;
        } catch (e) {
          throw new Error(`Run step failed: ${e.message}`);
        } finally {
          set({ isRunningStep: false });
        }
      },
    }),
    {
      name: 'yogatik-agentic-code-store',
      storage: createJSONStorage(() => localStorage),
    }
  )
);