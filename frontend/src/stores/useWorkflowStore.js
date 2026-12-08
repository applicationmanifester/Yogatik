/**
 * Yogatik — Node Workflow Store (P2-1)
 * Manages visual workflow graphs and their execution.
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { workflowAPI } from '../apiClient';

export const useWorkflowStore = create(
  persist(
    (set, get) => ({
      // State
      workflows: [],
      activeWorkflowId: null,
      activeWorkflow: null,
      executionResult: null,
      isExecuting: false,

      // Actions
      fetchWorkflows: async () => {
        try {
          const { workflows } = await workflowAPI.list();
          set({ workflows });
        } catch (e) {
          console.warn('Workflow store: fetchWorkflows failed', e.message);
        }
      },

      createWorkflow: async (body) => {
        try {
          const wf = await workflowAPI.create(body);
          set((s) => ({ workflows: [...s.workflows, wf] }));
          return wf;
        } catch (e) {
          throw new Error(`Create workflow failed: ${e.message}`);
        }
      },

      selectWorkflow: (id) => {
        const wf = get().workflows.find((w) => w.id === id);
        set({ activeWorkflowId: id, activeWorkflow: wf || null });
      },

      updateWorkflow: async (id, body) => {
        try {
          const updated = await workflowAPI.update(id, body);
          set((s) => ({
            workflows: s.workflows.map((w) => (w.id === id ? updated : w)),
            activeWorkflow: updated,
          }));
          return updated;
        } catch (e) {
          throw new Error(`Update workflow failed: ${e.message}`);
        }
      },

      deleteWorkflow: async (id) => {
        try {
          await workflowAPI.delete(id);
          set((s) => ({
            workflows: s.workflows.filter((w) => w.id !== id),
            activeWorkflowId: s.activeWorkflowId === id ? null : s.activeWorkflowId,
            activeWorkflow: s.activeWorkflowId === id ? null : s.activeWorkflow,
          }));
        } catch (e) {
          throw new Error(`Delete workflow failed: ${e.message}`);
        }
      },

      executeWorkflow: async (id, inputs = {}) => {
        set({ isExecuting: true });
        try {
          const result = await workflowAPI.execute(id, inputs);
          set({ executionResult: result, isExecuting: false });
          return result;
        } catch (e) {
          set({ isExecuting: false });
          throw new Error(`Execute workflow failed: ${e.message}`);
        }
      },

      clearExecutionResult: () => set({ executionResult: null }),
    }),
    {
      name: 'yogatik-workflow-store',
      storage: createJSONStorage(() => localStorage),
    }
  )
);