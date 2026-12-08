/**
 * Yogatik — Project Templates Store (P4-2)
 * Manages project templates and scaffolding.
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { templateAPI } from '../apiClient';

export const useTemplateStore = create(
  persist(
    (set, get) => ({
      // State
      templates: [],
      isScaffolding: false,

      // Actions
      fetchTemplates: async () => {
        try {
          const { templates } = await templateAPI.listTemplates();
          set({ templates });
        } catch (e) {
          console.warn('Template store: fetchTemplates failed', e.message);
        }
      },

      scaffoldProject: async (id, body = {}) => {
        set({ isScaffolding: true });
        try {
          const result = await templateAPI.scaffoldProject(id, body);
          return result;
        } catch (e) {
          throw new Error(`Scaffold project failed: ${e.message}`);
        } finally {
          set({ isScaffolding: false });
        }
      },
    }),
    {
      name: 'yogatik-template-store',
      storage: createJSONStorage(() => localStorage),
    }
  )
);