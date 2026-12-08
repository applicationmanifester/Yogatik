/**
 * Yogatik — Keyframe / Video Extend Store (P0-7)
 * Manages video extend jobs.
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { keyframeAPI } from '../apiClient';

export const useKeyframeStore = create(
  persist(
    (set, get) => ({
      // State
      jobs: [],
      activeJobId: null,
      outputUrl: null,

      // Actions
      extendVideo: async (body) => {
        try {
          const { jobId, status } = await keyframeAPI.extendVideo(body);
          const job = { id: jobId, status, videoPath: body.videoPath, extendSeconds: body.extendSeconds, createdAt: new Date().toISOString() };
          set((s) => ({ jobs: [...s.jobs, job], activeJobId: jobId }));
          return jobId;
        } catch (e) {
          throw new Error(`Video extend failed: ${e.message}`);
        }
      },

      checkStatus: async (jobId) => {
        try {
          const job = await keyframeAPI.getStatus(jobId);
          set((s) => ({
            jobs: s.jobs.map((j) => (j.id === jobId ? { ...j, ...job } : j)),
            activeJobId:
              job.status === 'completed' || job.status === 'failed' ? null : jobId,
            outputUrl: job.status === 'completed' ? job.outputUrl : null,
          }));
          return job;
        } catch (e) {
          console.warn('Keyframe store: checkStatus failed', e.message);
        }
      },
    }),
    {
      name: 'yogatik-keyframe-store',
      storage: createJSONStorage(() => localStorage),
    }
  )
);