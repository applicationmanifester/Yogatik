/**
 * Yogatik — Audio Studio Store (P0-5)
 * Manages SFX, ambient, and background audio generation jobs.
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { audioStudioAPI } from '../apiClient';

export const useAudioStudioStore = create(
  persist(
    (set, get) => ({
      // State
      jobs: [],
      activeJobId: null,
      outputUrl: null,

      // Actions
      generateAudio: async (body) => {
        try {
          const { jobId, status } = await audioStudioAPI.generateAudio(body);
          const job = { id: jobId, status, prompt: body.prompt, type: body.type, duration: body.duration, createdAt: new Date().toISOString() };
          set((s) => ({ jobs: [...s.jobs, job], activeJobId: jobId }));
          return jobId;
        } catch (e) {
          throw new Error(`Audio generation failed: ${e.message}`);
        }
      },

      checkStatus: async (jobId) => {
        try {
          const job = await audioStudioAPI.getStatus(jobId);
          set((s) => ({
            jobs: s.jobs.map((j) => (j.id === jobId ? { ...j, ...job } : j)),
            activeJobId:
              job.status === 'completed' || job.status === 'failed' ? null : jobId,
            outputUrl: job.status === 'completed' ? job.outputUrl : null,
          }));
          return job;
        } catch (e) {
          console.warn('Audio store: checkStatus failed', e.message);
          const failed = { id: jobId, status: 'failed', error: e.message || 'Could not read the audio job status.' };
          set((s) => ({
            jobs: s.jobs.map((j) => (j.id === jobId ? { ...j, ...failed } : j)),
            activeJobId: s.activeJobId === jobId ? null : s.activeJobId,
          }));
          return failed;
        }
      },
    }),
    {
      name: 'yogatik-audio-studio-store',
      storage: createJSONStorage(() => localStorage),
    }
  )
);
