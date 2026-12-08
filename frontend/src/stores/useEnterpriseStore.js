/**
 * Yogatik — Enterprise Security Store (P3-5)
 * Manages audit logs and RBAC.
 */

import { create } from 'zustand';
import { enterpriseAPI } from '../apiClient';

export const useEnterpriseStore = create((set, get) => ({
  // State
  auditLogs: [],
  rbac: null,

  // Actions
  fetchAuditLogs: async () => {
    try {
      const { auditLogs } = await enterpriseAPI.getAuditLogs();
      set({ auditLogs });
    } catch (e) {
      console.warn('Enterprise store: fetchAuditLogs failed', e.message);
    }
  },

  fetchRBAC: async () => {
    try {
      const rbac = await enterpriseAPI.getRBAC();
      set({ rbac });
    } catch (e) {
      console.warn('Enterprise store: fetchRBAC failed', e.message);
    }
  },
}));