/**
 * Yogatik — Plugin Store (P3-4)
 * Manages registered plugins and their capabilities.
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { pluginAPI } from '../apiClient';

export const usePluginStore = create(
  persist(
    (set, get) => ({
      // State
      plugins: [],
      isRegistering: false,

      // Actions
      fetchPlugins: async () => {
        try {
          const { plugins } = await pluginAPI.listPlugins();
          set({ plugins });
        } catch (e) {
          console.warn('Plugin store: fetchPlugins failed', e.message);
        }
      },

      registerPlugin: async (body) => {
        set({ isRegistering: true });
        try {
          const plugin = await pluginAPI.registerPlugin(body);
          set((s) => ({ plugins: [...s.plugins, plugin] }));
          return plugin;
        } catch (e) {
          throw new Error(`Register plugin failed: ${e.message}`);
        } finally {
          set({ isRegistering: false });
        }
      },

      deletePlugin: async (id) => {
        try {
          await pluginAPI.deletePlugin(id);
          set((s) => ({ plugins: s.plugins.filter((p) => p.id !== id) }));
        } catch (e) {
          throw new Error(`Delete plugin failed: ${e.message}`);
        }
      },
    }),
    {
      name: 'yogatik-plugin-store',
      storage: createJSONStorage(() => localStorage),
    }
  )
);