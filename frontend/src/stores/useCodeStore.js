/**
 * Yogatik — Code Intelligence Store (P1-1)
 * Manages code completions, refactor suggestions, and symbol lookup.
 */

import { create } from 'zustand';
import { codeAPI } from '../apiClient';

export const useCodeStore = create((set, get) => ({
  // State
  completion: null,
  suggestions: [],
  symbols: [],
  isCompleting: false,
  isRefactoring: false,

  // Actions
  completeCode: async (body) => {
    set({ isCompleting: true });
    try {
      const result = await codeAPI.complete(body);
      set({ completion: result });
      return result;
    } catch (e) {
      throw new Error(`Code completion failed: ${e.message}`);
    } finally {
      set({ isCompleting: false });
    }
  },

  refactorCode: async (body) => {
    set({ isRefactoring: true });
    try {
      const result = await codeAPI.refactor(body);
      set({ suggestions: result.suggestions || [] });
      return result;
    } catch (e) {
      throw new Error(`Refactor failed: ${e.message}`);
    } finally {
      set({ isRefactoring: false });
    }
  },

  getSymbols: async (filePath) => {
    try {
      const result = await codeAPI.getSymbols(filePath);
      set({ symbols: result.symbols || [] });
      return result.symbols || [];
    } catch (e) {
      console.warn('Code store: getSymbols failed', e.message);
    }
  },

  clearCompletion: () => set({ completion: null }),
}));