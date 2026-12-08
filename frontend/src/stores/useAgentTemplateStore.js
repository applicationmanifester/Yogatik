/**
 * Yogatik — Agent Template Store (P2-5)
 * Manages multi-agent swarm templates and spawned crews.
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { agentTemplateAPI } from '../apiClient';

export const useAgentTemplateStore = create(
  persist(
    (set, get) => ({
      // State
      templates: [],
      crews: [],

      // Actions
      fetchTemplates: async () => {
        try {
          const { templates } = await agentTemplateAPI.listTemplates();
          set({ templates });
        } catch (e) {
          console.warn('Agent template store: fetchTemplates failed', e.message);
        }
      },

      spawnCrew: async (templateId, body = {}) => {
        try {
          const { crewId, crew } = await agentTemplateAPI.spawnCrew(templateId, body);
          set((s) => ({ crews: [...s.crews, crew] }));
          return { crewId, crew };
        } catch (e) {
          throw new Error(`Spawn crew failed: ${e.message}`);
        }
      },
    }),
    {
      name: 'yogatik-agent-template-store',
      storage: createJSONStorage(() => localStorage),
    }
  )
);