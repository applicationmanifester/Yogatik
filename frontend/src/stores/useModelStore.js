/**
 * Yogatik — Model Marketplace Store (P1-6)
 * Manages available models and installed models.
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { modelAPI } from '../apiClient';

export const useModelStore = create(
  persist(
    (set, get) => ({
      // State
      models: [],
      installedModels: [],
      isInstalling: false,

      // Actions
      fetchModels: async () => {
        try {
          const { models } = await modelAPI.listModels();
          set({ models });
        } catch (e) {
          console.warn('Model store: fetchModels failed', e.message);
        }
      },

      installModel: async (id) => {
        set({ isInstalling: true });
        try {
          const result = await modelAPI.installModel(id);
          await get().fetchInstalledModels();
          return result;
        } catch (e) {
          throw new Error(`Install model failed: ${e.message}`);
        } finally {
          set({ isInstalling: false });
        }
      },

      fetchInstalledModels: async () => {
        try {
          const { installedModels } = await modelAPI.listInstalledModels();
          set({ installedModels });
        } catch (e) {
          console.warn('Model store: fetchInstalledModels failed', e.message);
        }
      },
    }),
    {
      name: 'yogatik-model-store',
      storage: createJSONStorage(() => localStorage),
    }
  )
);