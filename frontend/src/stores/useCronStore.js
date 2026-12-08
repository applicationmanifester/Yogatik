/**
 * Yogatik — Scheduled Cron Jobs Store (P2-4 standalone)
 * Manages scheduled LLM/workflow/video/audio jobs.
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { cronAPI } from '../apiClient';

export const useCronStore = create(
  persist(
    (set, get) => ({
      // State
      jobs: [],

      // Actions
      fetchJobs: async () => {
        try {
          const { scheduledJobs } = await cronAPI.listJobs();
          set({ jobs: scheduledJobs });
        } catch (e) {
          console.warn('Cron store: fetchJobs failed', e.message);
        }
      },

      createJob: async (body) => {
        try {
          const job = await cronAPI.createJob(body);
          set((s) => ({ jobs: [...s.jobs, job] }));
          return job;
        } catch (e) {
          throw new Error(`Create scheduled job failed: ${e.message}`);
        }
      },

      toggleJob: async (id) => {
        try {
          const job = await cronAPI.toggleJob(id);
          set((s) => ({
            jobs: s.jobs.map((j) => (j.id === id ? { ...j, active: job.active } : j)),
          }));
          return job;
        } catch (e) {
          throw new Error(`Toggle scheduled job failed: ${e.message}`);
        }
      },

      deleteJob: async (id) => {
        try {
          await cronAPI.deleteJob(id);
          set((s) => ({ jobs: s.jobs.filter((j) => j.id !== id) }));
        } catch (e) {
          throw new Error(`Delete scheduled job failed: ${e.message}`);
        }
      },
    }),
    {
      name: 'yogatik-cron-store',
      storage: createJSONStorage(() => localStorage),
    }
  )
);