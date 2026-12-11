/**
 * Yogatik — Keyframe Control & Video Extend (P0-7)
 * Set start/end frames; extend a video beyond its original length.
 */

import express from 'express';
import fs from 'fs';
import path from 'path';
import { authenticateToken } from '../auth.js';

const router = express.Router();

const KEYFRAME_DIR = path.resolve(process.env.KEYFRAME_DIR || path.join(process.cwd(), '.keyframes'));
fs.mkdirSync(KEYFRAME_DIR, { recursive: true });

const keyframeJobs = new Map();

/**
 * POST /v1/keyframes/extend — Extend a video beyond its original length
 * Body: { videoPath, extendSeconds, prompt?, model? }
 */
router.post('/extend', authenticateToken, (_req, res) => {
  res.status(501).json({
    error: 'Video extension is not configured. Yogatik needs a compatible video continuation model or provider before it can extend a clip.',
  });
});

/**
 * GET /v1/keyframes/status/:jobId — Check keyframe job status
 */
router.get('/status/:jobId', authenticateToken, (_req, res) => {
  const job = keyframeJobs.get(_req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Keyframe job not found' });
  if (job.userId !== _req.user.userId) return res.status(403).json({ error: 'Access denied' });
  res.json(job);
});

/**
 * GET /v1/keyframes/output/:filename — Serve extended video
 */
router.get('/output/:filename', authenticateToken, async (_req, res) => {
  const filename = String(_req.params.filename || '');
  if (path.basename(filename) !== filename || !/^extended_[a-z0-9-]+\.mp4$/i.test(filename)) {
    return res.status(404).json({ error: 'Extended video not found' });
  }
  const filePath = path.join(KEYFRAME_DIR, filename);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Extended video not found' });
  const stat = await fs.promises.stat(filePath).catch(() => null);
  if (!stat?.isFile() || stat.size === 0) return res.status(404).json({ error: 'Extended video not found' });
  res.sendFile(filePath);
});

export default router;
