/**
 * Yogatik — Scheduled Jobs / Cron Automation (P2-4)
 * Standalone scheduled job registry separate from macro cron.
 * Jobs can trigger LLM prompts, video renders, or workflow executions.
 */

import express from 'express';
import { v4 as uuidv4 } from 'uuid';
import { authenticateToken } from '../auth.js';

const router = express.Router();

const scheduledJobs = new Map(); // jobId -> job definition
const MAX_SCHEDULED_JOBS = 5000;
const MAX_SCHEDULED_JOBS_PER_USER = 100;

/**
 * POST /v1/cron/jobs — Create a scheduled job
 * Body: { name, cronPattern, actionType (llm|workflow|video|audio), payload }
 */
router.post('/jobs', authenticateToken, (_req, res) => {
  try {
    const { name, cronPattern, actionType = 'llm', payload = {} } = _req.body;
    if (!name || !cronPattern) return res.status(400).json({ error: 'name and cronPattern are required' });
    if (scheduledJobs.size >= MAX_SCHEDULED_JOBS) return res.status(503).json({ error: 'Scheduled job capacity is full. Try again later.' });
    if (Array.from(scheduledJobs.values()).filter(job => job.userId === _req.user.userId).length >= MAX_SCHEDULED_JOBS_PER_USER) {
      return res.status(409).json({ error: 'Scheduled job limit reached for this account' });
    }

    const job = {
      id: uuidv4(),
      userId: _req.user.userId,
      name,
      cronPattern,
      actionType,
      payload,
      active: true,
      createdAt: new Date().toISOString(),
      lastRun: null,
      nextRun: null,
      runCount: 0,
    };
    scheduledJobs.set(job.id, job);
    res.status(201).json(job);
  } catch (err) {
    console.error('Create scheduled job error:', err);
    res.status(500).json({ error: 'Failed to create scheduled job' });
  }
});

/**
 * GET /v1/cron/jobs — List scheduled jobs
 */
router.get('/jobs', authenticateToken, (_req, res) => {
  const list = Array.from(scheduledJobs.values()).filter(j => j.userId === _req.user.userId);
  res.json({ scheduledJobs: list });
});

/**
 * PATCH /v1/cron/jobs/:id/toggle — Enable/disable a job
 */
router.patch('/jobs/:id/toggle', authenticateToken, (_req, res) => {
  const job = scheduledJobs.get(_req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  if (job.userId !== _req.user.userId) return res.status(403).json({ error: 'Access denied' });
  job.active = !job.active;
  res.json(job);
});

/**
 * DELETE /v1/cron/jobs/:id — Delete a scheduled job
 */
router.delete('/jobs/:id', authenticateToken, (_req, res) => {
  const job = scheduledJobs.get(_req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  if (job.userId !== _req.user.userId) return res.status(403).json({ error: 'Access denied' });
  scheduledJobs.delete(_req.params.id);
  res.json({ message: 'Scheduled job deleted' });
});

export default router;
