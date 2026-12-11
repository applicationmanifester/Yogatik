/**
 * Yogatik — Lip-Sync / Talking-Head Avatars
 * Sync generated audio to avatar video.
 *
 * Attempts real ffmpeg-based audio/video muxing when ffmpeg is available.
 * For full Wav2Lip/SadTalker lip-sync (mouth movement matching phonemes),
 * integrate a local lip-sync model or a cloud lip-sync API — see the
 * INTEGRATION_NOTES below.
 */

import express from 'express';
import { v4 as uuidv4 } from 'uuid';
import fs from 'fs';
import path from 'path';
import { execFileSync, execSync } from 'child_process';
import { authenticateToken } from '../auth.js';

const router = express.Router();

const LIPSYNC_DIR = path.resolve(process.env.LIPSYNC_DIR || path.join(process.cwd(), '.lipsync'));
fs.mkdirSync(LIPSYNC_DIR, { recursive: true });

const lipsyncJobs = new Map(); // jobId -> job definition
const LIPSYNC_JOB_RETENTION_MS = 24 * 60 * 60 * 1000;
const STALE_LIPSYNC_JOB_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_LIPSYNC_JOBS = 2000;
const MEDIA_ROOTS = (process.env.YOGATIK_MEDIA_ROOTS || process.cwd())
  .split(path.delimiter)
  .map(root => path.resolve(root.trim()))
  .filter(Boolean);

function resolveMediaInput(input) {
  if (typeof input !== 'string' || !input.trim()) return null;
  for (const root of MEDIA_ROOTS) {
    try {
      const rootReal = fs.realpathSync(root);
      const candidate = path.isAbsolute(input) ? path.resolve(input) : path.resolve(rootReal, input);
      const candidateReal = fs.realpathSync(candidate);
      const relative = path.relative(rootReal, candidateReal);
      if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue;
      if (fs.statSync(candidateReal).isFile()) return candidateReal;
    } catch {}
  }
  return null;
}

function resolveLipsyncOutput(filename) {
  if (typeof filename !== 'string' || !/^lipsync_[a-f0-9-]+\.mp4$/i.test(filename) || path.basename(filename) !== filename) return null;
  const outputPath = path.resolve(LIPSYNC_DIR, filename);
  return path.dirname(outputPath) === LIPSYNC_DIR ? outputPath : null;
}

function pruneLipsyncJobs() {
  const now = Date.now();
  for (const [id, job] of lipsyncJobs) {
    const timestamp = Date.parse(job.completedAt || job.updatedAt || job.createdAt || '');
    if (!Number.isFinite(timestamp)) continue;
    const retention = job.status === 'processing' ? STALE_LIPSYNC_JOB_RETENTION_MS : LIPSYNC_JOB_RETENTION_MS;
    if (now - timestamp > retention) {
      const outputPath = job.outputPath && resolveLipsyncOutput(path.basename(job.outputPath));
      if (outputPath === job.outputPath) {
        try { fs.unlinkSync(outputPath); } catch {}
      }
      lipsyncJobs.delete(id);
    }
  }
}

const lipsyncJobCleanupInterval = setInterval(pruneLipsyncJobs, 15 * 60 * 1000);
lipsyncJobCleanupInterval.unref();

function ffmpegAvailable() {
  try {
    execSync('ffmpeg -version', { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

/* ─────────────────────────────────────────────────────────────────
   INTEGRATION_NOTES:
   For true lip-sync (mouth visemes matched to audio phonemes), you need:
   1. Wav2Lip (https://github.com/Rudrabha/Wav2Lip) — Python + ONNX model
   2. SadTalker (https://github.com/OpenTalker/SadTalker) — Python + checkpoints
   3. Or a cloud lip-sync API (e.g., Sync Labs, HeyGen, D-ID)

   These require GPU inference and are outside the scope of this Node.js backend.
   The ffmpeg path below simply muxes the audio track onto the video file,
   which is correct for "audio replaces video audio" but does NOT animate lips.
   ───────────────────────────────────────────────────────────────── */

/**
 * POST /v1/lipsync/generate — Sync audio to avatar video
 * Body: { videoPath, audioPath, model? }
 */
router.post('/generate', authenticateToken, async (_req, res) => {
  try {
    const { videoPath, audioPath, model = 'wav2lip_local' } = _req.body;
    if (!videoPath || !audioPath) {
      return res.status(400).json({ error: 'videoPath and audioPath are required' });
    }
    pruneLipsyncJobs();
    if (lipsyncJobs.size >= MAX_LIPSYNC_JOBS) return res.status(503).json({ error: 'Lip-sync job capacity is full. Try again later.' });

    const resolvedVideo = resolveMediaInput(videoPath);
    const resolvedAudio = resolveMediaInput(audioPath);
    if (!resolvedVideo || !resolvedAudio) {
      return res.status(400).json({ error: 'Video and audio paths must resolve to files inside the configured media roots.' });
    }

    const jobId = uuidv4();
    const job = {
      id: jobId,
      userId: _req.user.userId,
      videoPath: resolvedVideo,
      audioPath: resolvedAudio,
      model,
      status: 'processing',
      outputPath: null,
      outputUrl: null,
      createdAt: new Date().toISOString(),
      error: null,
    };
    lipsyncJobs.set(jobId, job);

    try {
      const outFile = path.join(LIPSYNC_DIR, `lipsync_${jobId}.mp4`);

      if (ffmpegAvailable()) {
        // Mux audio onto video using ffmpeg (replaces video's audio track)
        execFileSync('ffmpeg', [
          '-y', '-i', resolvedVideo, '-i', resolvedAudio,
          '-c:v', 'copy', '-c:a', 'aac', '-shortest', outFile,
        ], { stdio: 'pipe', maxBuffer: 1024 * 1024 * 100 });
        job.status = 'completed';
        job.outputPath = outFile;
        job.outputUrl = `/v1/lipsync/output/${path.basename(outFile)}`;
        job.note = 'Audio muxed via ffmpeg. For true lip viseme animation, integrate Wav2Lip/SadTalker.';
      } else {
        // ffmpeg not available — return an actionable error instead of empty file
        job.status = 'failed';
        job.error =
          'ffmpeg not found. Install ffmpeg to mux audio/video. For true lip-sync, integrate Wav2Lip or SadTalker.';
      }
    } catch (err) {
      job.status = 'failed';
      job.error = err.message;
    }
    lipsyncJobs.set(jobId, job);

    res.status(202).json({ jobId, status: job.status });
  } catch (err) {
    console.error('Lip-sync error:', err);
    res.status(500).json({ error: err.message || 'Lip-sync generation failed' });
  }
});

/**
 * GET /v1/lipsync/status/:jobId — Check job status
 */
router.get('/status/:jobId', authenticateToken, (_req, res) => {
  const job = lipsyncJobs.get(_req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Lip-sync job not found' });
  if (job.userId !== _req.user.userId) return res.status(403).json({ error: 'Access denied' });
  res.json(job);
});

/**
 * GET /v1/lipsync/output/:filename — Serve lipsynced video
 */
router.get('/output/:filename', authenticateToken, (_req, res) => {
  const filePath = resolveLipsyncOutput(_req.params.filename);
  if (!filePath) return res.status(400).json({ error: 'Invalid lip-sync output filename' });
  const job = Array.from(lipsyncJobs.values()).find(candidate => candidate.outputPath === filePath);
  if (!job) return res.status(404).json({ error: 'Lip-synced video not found' });
  if (job.userId !== _req.user.userId && _req.user.role !== 'admin') return res.status(403).json({ error: 'Access denied' });
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Lip-synced video not found' });
  res.sendFile(filePath);
});

export default router;
