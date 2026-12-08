/**
 * Yogatik — Lip-Sync Store (P0-4)
 * Manages lip-sync / talking-head avatar jobs.
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { lipsyncAPI } from '../apiClient';

export const useLipsyncStore = create(
  persist(
    (set, get) => ({
      // State
      jobs: [],
      activeJobId: null,
      outputUrl: null,

      // Actions
      generateLipsync: async (body) => {
        try {
          const { jobId, status } = await lipsyncAPI.generate(body);
          const job = { id: jobId, status, videoPath: body.videoPath, audioPath: body.audioPath, createdAt: new Date().toISOString() };
          set((s) => ({ jobs: [...s.jobs, job], activeJobId: jobId }));
          return jobId;
        } catch (e) {
          throw new Error(`Lip-sync generation failed: ${e.message}`);
        }
      },

      checkStatus: async (jobId) => {
        try {
          const job = await lipsyncAPI.getStatus(jobId);
          set((s) => ({
            jobs: s.jobs.map((j) => (j.id === jobId ? { ...j, ...job } : j)),
            activeJobId:
              job.status === 'completed' || job.status === 'failed' ? null : jobId,
            outputUrl: job.status === 'completed' ? job.outputUrl : null,
          }));
          return job;
        } catch (e) {
          console.warn('Lipsync store: checkStatus failed', e.message);
        }
      },
    }),
    {
      name: 'yogatik-lipsync-store',
      storage: createJSONStorage(() => localStorage),
    }
  )
);