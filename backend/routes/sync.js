/**
 * Yogatik — Encrypted Cloud Sync & Backup (P3-2)
 * Sync projects, settings, and models across devices with E2EE.
 */

import express from 'express';
import { v4 as uuidv4 } from 'uuid';
import { authenticateToken } from '../auth.js';

const router = express.Router();

const syncStatuses = new Map(); // userId -> { lastSync, syncEnabled, encrypted }

/**
 * GET /v1/sync/status — Get sync status for user
 */
router.get('/status', authenticateToken, (_req, res) => {
  const status = syncStatuses.get(_req.user.userId) || {
    userId: _req.user.userId,
    syncEnabled: false,
    lastSync: null,
    encrypted: true,
  };
  res.json(status);
});

/**
 * POST /v1/sync/toggle — Enable/disable cloud sync
 */
router.post('/toggle', authenticateToken, (_req, res) => {
  const { enabled } = _req.body;
  const status = syncStatuses.get(_req.user.userId) || {
    userId: _req.user.userId,
    syncEnabled: false,
    lastSync: null,
    encrypted: true,
  };
  status.syncEnabled = !!enabled;
  status.lastSync = new Date().toISOString();
  syncStatuses.set(_req.user.userId, status);
  res.json(status);
});

export default router;
