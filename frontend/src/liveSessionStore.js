/**
 * liveSessionStore.js — Persistent "live" session state for video/audio
 * generation orchestration via ComfyUI and real-time WebSocket streaming.
 *
 * Tracks the current live generation session:
 *   • sessionId — unique id for the current live run
 *   • status — 'idle' | 'generating' | 'rendering' | 'muxing' | 'streaming' | 'done' | 'error'
 *   • prompt — the user's generation prompt
 *   • frames — generated frame URIs (or local file paths)
 *   • audioTrack — generated/imported audio URI/path
 *   • videoOutput — final muxed video file path
 *   • progress — 0..1 completion
 *   • error — last error message
 *   • wsUrl — WebSocket URL for live audio streaming
 *   • isStreaming — whether a live audio stream is active
 *   • isSpeaking — whether the assistant is currently speaking
 *   • canInterrupt — whether the user can barge-in/interrupt
 *   • latencyMs — last measured end-to-end latency
 *
 * Persisted in localStorage so a restart doesn't lose an in-flight session.
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';

export const useLiveSessionStore = create(
  persist(
    (set) => ({
      sessionId: null,
      status: 'idle',
      prompt: '',
      frames: [],
      audioTrack: null,
      videoOutput: null,
      progress: 0,
      error: null,
      startedAt: null,
      finishedAt: null,
      wsUrl: null,
      isStreaming: false,
      isSpeaking: false,
      canInterrupt: false,
      latencyMs: null,

      startSession: (prompt) => {
        const sessionId = 'live_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
        set({
          sessionId,
          status: 'generating',
          prompt,
          frames: [],
          audioTrack: null,
          videoOutput: null,
          progress: 0,
          error: null,
          wsUrl: null,
          isStreaming: false,
          isSpeaking: false,
          canInterrupt: false,
          latencyMs: null,
          startedAt: Date.now(),
          finishedAt: null,
        });
        return sessionId;
      },

      addFrames: (frameUris) => {
        set((state) => ({
          frames: [...state.frames, ...frameUris],
          status: 'generating',
        }));
      },

      setAudioTrack: (uri) => {
        set({ audioTrack: uri, status: 'muxing' });
      },

      setProgress: (p) => {
        set({ progress: Math.max(0, Math.min(1, p)) });
      },

      setVideoOutput: (path) => {
        set({ videoOutput: path, status: 'done', finishedAt: Date.now(), progress: 1 });
      },

      setError: (err) => {
        set({ status: 'error', error: String(err) });
      },

      setWsUrl: (url) => {
        set({ wsUrl: url });
      },

      setStreaming: (streaming) => {
        set({ isStreaming: streaming });
      },

      setSpeaking: (speaking) => {
        set({ isSpeaking: speaking });
      },

      setCanInterrupt: (can) => {
        set({ canInterrupt: can });
      },

      setLatencyMs: (ms) => {
        set({ latencyMs: ms });
      },

      reset: () => {
        set({
          sessionId: null,
          status: 'idle',
          prompt: '',
          frames: [],
          audioTrack: null,
          videoOutput: null,
          progress: 0,
          error: null,
          wsUrl: null,
          isStreaming: false,
          isSpeaking: false,
          canInterrupt: false,
          latencyMs: null,
          startedAt: null,
          finishedAt: null,
        });
      },
    }),
    {
      name: 'yogatik-live-session',
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        sessionId: state.sessionId,
        status: state.status,
        prompt: state.prompt,
        frames: state.frames,
        audioTrack: state.audioTrack,
        videoOutput: state.videoOutput,
        progress: state.progress,
        error: state.error,
        startedAt: state.startedAt,
        finishedAt: state.finishedAt,
        wsUrl: state.wsUrl,
        isStreaming: state.isStreaming,
        isSpeaking: state.isSpeaking,
        canInterrupt: state.canInterrupt,
        latencyMs: state.latencyMs,
      }),
    }
  )
);
