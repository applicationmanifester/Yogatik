/**
 * Yogatik — Voice/TTS Store (P0-3, P0-5)
 * Manages voice synthesis jobs, voice clones, and audio library.
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { voiceAPI } from '../apiClient';

export const useVoiceStore = create(
  persist(
    (set, get) => ({
      // State
      voices: [],
      audioLibrary: [],
      activeJob: null,
      jobs: [], // { id, type, status, text/prompt, createdAt, result, error }
      isPlaying: false,
      currentAudioUrl: null,

      // Actions
      fetchVoices: async () => {
        try {
          const { voices } = await voiceAPI.listVoices();
          set({ voices });
        } catch (e) {
          console.warn('Voice store: fetchVoices failed', e.message);
        }
      },

      synthesize: async (body) => {
        try {
          const { jobId, status } = await voiceAPI.synthesize(body);
          const job = { id: jobId, type: 'tts', status, text: body.text, createdAt: new Date().toISOString() };
          set((s) => ({ jobs: [...s.jobs, job], activeJob: jobId }));
          return jobId;
        } catch (e) {
          throw new Error(`Voice synthesis failed: ${e.message}`);
        }
      },

      checkJobStatus: async (jobId) => {
        try {
          const job = await voiceAPI.status(jobId);
          set((s) => ({
            jobs: s.jobs.map((j) => (j.id === jobId ? { ...j, ...job } : j)),
            activeJob: job.status === 'completed' || job.status === 'failed' ? null : jobId,
          }));
          return job;
        } catch (e) {
          console.warn('Voice store: checkJobStatus failed', e.message);
        }
      },

      cloneVoice: async (body) => {
        try {
          const { voiceId } = await voiceAPI.clone(body);
          await get().fetchVoices();
          return voiceId;
        } catch (e) {
          throw new Error(`Voice clone failed: ${e.message}`);
        }
      },

      generateSFX: async (body) => {
        try {
          const { audioId, status } = await voiceAPI.generateSFX(body);
          const job = { id: audioId, type: 'sfx', status, prompt: body.prompt, createdAt: new Date().toISOString() };
          set((s) => ({ jobs: [...s.jobs, job] }));
          return audioId;
        } catch (e) {
          throw new Error(`SFX generation failed: ${e.message}`);
        }
      },

      fetchAudioLibrary: async () => {
        try {
          const { audio } = await voiceAPI.listAudio();
          set({ audioLibrary: audio });
        } catch (e) {
          console.warn('Voice store: fetchAudioLibrary failed', e.message);
        }
      },

      playAudio: (url) => set({ isPlaying: true, currentAudioUrl: url }),
      stopAudio: () => set({ isPlaying: false, currentAudioUrl: null }),
    }),
    {
      name: 'yogatik-voice-store',
      storage: createJSONStorage(() => localStorage),
    }
  )
);