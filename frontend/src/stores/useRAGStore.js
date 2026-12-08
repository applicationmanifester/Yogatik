/**
 * Yogatik — RAG / Document Indexing Store (P1-3, P1-4)
 * Manages indexed documents and semantic search results.
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { ragAPI } from '../apiClient';

export const useRAGStore = create(
  persist(
    (set, get) => ({
      // State
      documents: [],
      searchResults: [],
      isIndexing: false,
      isSearching: false,
      lastQuery: null,

      // Actions
      fetchDocuments: async () => {
        try {
          const { documents } = await ragAPI.listDocuments();
          set({ documents });
        } catch (e) {
          console.warn('RAG store: fetchDocuments failed', e.message);
        }
      },

      indexDocument: async (body) => {
        set({ isIndexing: true });
        try {
          const result = await ragAPI.indexDocument(body);
          await get().fetchDocuments();
          return result;
        } catch (e) {
          throw new Error(`Indexing failed: ${e.message}`);
        } finally {
          set({ isIndexing: false });
        }
      },

      searchDocuments: async (query, topK = 5) => {
        set({ isSearching: true, lastQuery: query });
        try {
          const { results } = await ragAPI.search({ query, topK });
          set({ searchResults: results });
          return results;
        } catch (e) {
          throw new Error(`Search failed: ${e.message}`);
        } finally {
          set({ isSearching: false });
        }
      },

      deleteDocument: async (docId) => {
        try {
          await ragAPI.deleteDocument(docId);
          set((s) => ({ documents: s.documents.filter((d) => d.id !== docId) }));
        } catch (e) {
          throw new Error(`Delete failed: ${e.message}`);
        }
      },

      clearSearchResults: () => set({ searchResults: [] }),
    }),
    {
      name: 'yogatik-rag-store',
      storage: createJSONStorage(() => localStorage),
    }
  )
);