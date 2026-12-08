/**
 * Yogatik — Cloud Sync Store (P3-2)
 * Manages encrypted cloud sync status.
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { syncAPI } from '../apiClient';

export const useSyncStore = create(
  persist(
    (set, get) => ({
      // State
      syncEnabled: false,
      lastSync: null,
      encrypted: true,

      // Actions
      fetchStatus: async () => {
        try {
          const status = await syncAPI.getStatus();
          set({
            syncEnabled: status.syncEnabled,
            lastSync: status.lastSync,
            encrypted: status.encrypted,
          });
        } catch (e) {
          console.warn('Sync store: fetchStatus failed', e.message);
        }
      },

      toggleSync: async (enabled) => {
        try {
          const status = await syncAPI.toggleSync(enabled);
          set({
            syncEnabled: status.syncEnabled,
            lastSync: status.lastSync,
            encrypted: status.encrypted,
          });
        } catch (e) {
          throw new Error(`Toggle sync failed: ${e.message}`);
        }
      },
    }),
    {
      name: 'yogatik-sync-store',
      storage: createJSONStorage(() => localStorage),
    }
  )
);