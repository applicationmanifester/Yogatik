/**
 * Yogatik — Automation Store (P2-2, P2-3, P2-4)
 * Manages macros, cron jobs, browser agent sessions.
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { automationAPI } from '../apiClient';

export const useAutomationStore = create(
  persist(
    (set, get) => ({
      // State
      macros: [],
      cronJobs: [],
      browserSessions: [],
      activeBrowserSessionId: null,
      isExecutingMacro: false,

      // Actions — Macros
      fetchMacros: async () => {
        try {
          const { macros } = await automationAPI.listMacros();
          set({ macros });
        } catch (e) {
          console.warn('Automation store: fetchMacros failed', e.message);
        }
      },

      createMacro: async (body) => {
        try {
          const macro = await automationAPI.createMacro(body);
          set((s) => ({ macros: [...s.macros, macro] }));
          return macro;
        } catch (e) {
          throw new Error(`Create macro failed: ${e.message}`);
        }
      },

      executeMacro: async (id) => {
        set({ isExecutingMacro: true });
        try {
          const result = await automationAPI.executeMacro(id);
          return result;
        } catch (e) {
          throw new Error(`Execute macro failed: ${e.message}`);
        } finally {
          set({ isExecutingMacro: false });
        }
      },

      // Actions — Cron
      fetchCronJobs: async () => {
        try {
          const { cronJobs } = await automationAPI.listCron();
          set({ cronJobs });
        } catch (e) {
          console.warn('Automation store: fetchCronJobs failed', e.message);
        }
      },

      createCronJob: async (body) => {
        try {
          const job = await automationAPI.createCron(body);
          set((s) => ({ cronJobs: [...s.cronJobs, job] }));
          return job;
        } catch (e) {
          throw new Error(`Create cron job failed: ${e.message}`);
        }
      },

      deleteCronJob: async (id) => {
        try {
          await automationAPI.deleteCron(id);
          set((s) => ({ cronJobs: s.cronJobs.filter((j) => j.id !== id) }));
        } catch (e) {
          throw new Error(`Delete cron job failed: ${e.message}`);
        }
      },

      // Actions — Browser Agent
      createBrowserSession: async (body) => {
        try {
          const { sessionId } = await automationAPI.createBrowserSession(body);
          set((s) => ({
            browserSessions: [...s.browserSessions, { id: sessionId, ...body }],
            activeBrowserSessionId: sessionId,
          }));
          return sessionId;
        } catch (e) {
          throw new Error(`Create browser session failed: ${e.message}`);
        }
      },

      getBrowserSession: async (id) => {
        try {
          const session = await automationAPI.getBrowserSession(id);
          set((s) => ({
            browserSessions: s.browserSessions.map((sess) =>
              sess.id === id ? { ...sess, ...session } : sess
            ),
            activeBrowserSessionId: id,
          }));
          return session;
        } catch (e) {
          console.warn('Automation store: getBrowserSession failed', e.message);
        }
      },

      queueBrowserAction: async (sessionId, body) => {
        try {
          const action = await automationAPI.queueBrowserAction(sessionId, body);
          return action;
        } catch (e) {
          throw new Error(`Queue browser action failed: ${e.message}`);
        }
      },
    }),
    {
      name: 'yogatik-automation-store',
      storage: createJSONStorage(() => localStorage),
    }
  )
);