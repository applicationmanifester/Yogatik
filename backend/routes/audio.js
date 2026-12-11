/**
 * Yogatik — Music and ambience generation.
 * TTS is handled by /v1/voice/synthesize; this route talks to the local
 * MusicGen / Stable Audio service and must never turn a sound prompt into speech.
 */

import express from 'express';
import { v4 as uuidv4 } from 'uuid';
import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { authenticateToken } from '../auth.js';

const router = express.Router();

const AUDIO_DIR = path.resolve(process.env.AUDIO_DIR || path.join(process.cwd(), '.audio_studio'));
fs.mkdirSync(AUDIO_DIR, { recursive: true });

const audioJobs = new Map();
const AUDIO_JOB_RETENTION_MS = 24 * 60 * 60 * 1000;
const STALE_AUDIO_JOB_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_AUDIO_JOBS = 2000;

function resolveAudioOutput(filename) {
  if (typeof filename !== 'string' || path.basename(filename) !== filename || !/^music_[a-f0-9-]{36}\.(wav|mp3|ogg|flac)$/i.test(filename)) return null;
  const outputPath = path.resolve(AUDIO_DIR, filename);
  return path.dirname(outputPath) === AUDIO_DIR ? outputPath : null;
}

function pruneAudioJobs() {
  const now = Date.now();
  for (const [id, job] of audioJobs) {
    const timestamp = Date.parse(job.completedAt || job.updatedAt || job.createdAt || '');
    if (!Number.isFinite(timestamp)) continue;
    const retention = job.status === 'processing' ? STALE_AUDIO_JOB_RETENTION_MS : AUDIO_JOB_RETENTION_MS;
    if (now - timestamp > retention) {
      const outputPath = job.outputPath && resolveAudioOutput(path.basename(job.outputPath));
      if (outputPath === job.outputPath) {
        try { fs.unlinkSync(outputPath); } catch {}
      }
      audioJobs.delete(id);
    }
  }
}

const audioJobCleanupInterval = setInterval(pruneAudioJobs, 15 * 60 * 1000);
audioJobCleanupInterval.unref();

/* ─────────────────────────────────────────────────────────────────
   Piper TTS local binary discovery (shared with voice.js logic)
   ───────────────────────────────────────────────────────────────── */
function whichPiper() {
  try {
    execSync('where piper || which piper', { stdio: 'pipe' });
    return 'piper';
  } catch (e) {
    try {
      execSync('where piper.exe || which piper.exe', { stdio: 'pipe' });
      return 'piper.exe';
    } catch (e2) {
      return null;
    }
  }
}

function findPiperModel() {
  const envModel = process.env.PIPER_MODEL;
  if (envModel && fs.existsSync(envModel)) return envModel;
  const candidates = [
    path.join(process.cwd(), 'models', 'piper', 'en_US-lessac-medium.onnx'),
    path.join(process.cwd(), 'models', 'piper', 'en_US-amanda.onnx'),
    path.join(process.cwd(), 'piper', 'en_US-lessac-medium.onnx'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

/**
 * Generate real audio using Piper TTS CLI.
 */
function generatePiperAudio(text, outFile) {
  const piperBin = whichPiper();
  const modelPath = findPiperModel();
  if (!piperBin || !modelPath) {
    throw new Error('Piper TTS not available. Install piper binary and set PIPER_MODEL env var.');
  }
  execSync(`"${piperBin}" -m "${modelPath}" -f "${outFile}"`, {
    input: text,
    stdio: ['pipe', 'pipe', 'pipe'],
    maxBuffer: 1024 * 1024 * 10,
  });
  if (!fs.existsSync(outFile)) {
    throw new Error('Piper did not produce output file');
  }
  return outFile;
}

/**
 * Generate real audio using ElevenLabs API.
 */
async function generateElevenLabsAudio(text, outFile) {
  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) throw new Error('ELEVENLABS_API_KEY not configured');
  const voiceId = process.env.ELEVENLABS_VOICE_ID || 'EXAVITQu4vr4xnSDxMaL';
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Accept: 'audio/mpeg',
      'Content-Type': 'application/json',
      'xi-api-key': apiKey,
    },
    body: JSON.stringify({
      text,
      model_id: 'eleven_multilingual_v2',
      voice_settings: { stability: 0.5, similarity_boost: 0.75 },
    }),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`ElevenLabs API error: ${res.status} ${errText}`);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(outFile, buffer);
  return outFile;
}

/**
 * Generate real audio using OpenAI TTS API.
 */
async function generateOpenAIAudio(text, outFile) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('OPENAI_API_KEY not configured');
  const voiceId = process.env.OPENAI_TTS_VOICE || 'alloy';
  const url = 'https://api.openai.com/v1/audio/speech';
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'tts-1',
      input: text,
      voice: voiceId,
      response_format: 'mp3',
    }),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`OpenAI TTS error: ${res.status} ${errText}`);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(outFile, buffer);
  return outFile;
}

/**
 * Dispatch to the best available provider.
 */
async function synthesizeAudio(text, provider) {
  const errors = [];
  if (provider === 'piper_local' || provider === 'auto') {
    try {
      return { provider: 'piper_local', file: generatePiperAudio(text, path.join(AUDIO_DIR, `audio_${uuidv4()}.wav`)) };
    } catch (e) { errors.push(`piper_local: ${e.message}`); }
  }
  if (provider === 'elevenlabs' || provider === 'auto') {
    try {
      return { provider: 'elevenlabs', file: await generateElevenLabsAudio(text, path.join(AUDIO_DIR, `audio_${uuidv4()}.mp3`)) };
    } catch (e) { errors.push(`elevenlabs: ${e.message}`); }
  }
  if (provider === 'openai' || provider === 'auto') {
    try {
      return { provider: 'openai', file: await generateOpenAIAudio(text, path.join(AUDIO_DIR, `audio_${uuidv4()}.mp3`)) };
    } catch (e) { errors.push(`openai: ${e.message}`); }
  }
  throw new Error('All TTS providers failed: ' + errors.join('; '));
}

/** Proxy a MusicGen / Stable Audio prompt and persist the returned audio file. */
async function generateMusicServiceAudio({ prompt, type, duration, genre, bpm, seed }) {
  const port = Math.max(1, Math.min(65535, Number(process.env.YOGATIK_MUSIC_PORT) || 7760));
  const response = await fetch(`http://127.0.0.1:${port}/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      prompt,
      durationSeconds: duration,
      genre: genre || (type === 'ambient' ? 'ambient' : ''),
      bpm: bpm ? Math.round(Number(bpm)) : undefined,
      seed: seed != null ? Math.round(Number(seed)) : undefined,
    }),
    signal: AbortSignal.timeout(8 * 60 * 1000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || result.detail || `Music service failed (${response.status}).`);
  if (typeof result.bytes !== 'string' || !result.bytes) throw new Error('Music service returned no audio data.');

  const bytes = Buffer.from(result.bytes, 'base64');
  if (!bytes.length) throw new Error('Music service returned an empty audio file.');
  const mime = String(result.mime || 'audio/wav').split(';')[0].toLowerCase();
  const extensions = { 'audio/wav': 'wav', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'audio/flac': 'flac' };
  const ext = extensions[mime];
  if (!ext) throw new Error(`Music service returned an unsupported audio format (${mime}).`);
  const file = path.join(AUDIO_DIR, `music_${uuidv4()}.${ext}`);
  fs.writeFileSync(file, bytes);
  return { file, mime, provider: 'local-music-service' };
}

router.post('/generate', authenticateToken, async (_req, res) => {
  const { prompt, type = 'music', duration = 10, genre = '', bpm, seed } = _req.body || {};
  if (typeof prompt !== 'string' || !prompt.trim()) return res.status(400).json({ error: 'prompt is required' });
  if (!['music', 'ambient'].includes(type)) {
    return res.status(422).json({ error: 'This route creates music and ambient beds through MusicGen/Stable Audio. Use text_to_audio for speech; dedicated SFX generation is not configured.' });
  }

  pruneAudioJobs();
  if (audioJobs.size >= MAX_AUDIO_JOBS) return res.status(503).json({ error: 'Audio job capacity is full. Try again later.' });

  const seconds = Math.max(1, Math.min(120, Math.round(Number(duration) || 10)));
  const jobId = uuidv4();
  const job = {
    id: jobId,
    userId: _req.user.userId,
    prompt: prompt.trim(),
    type,
    duration: seconds,
    status: 'processing',
    outputPath: null,
    outputUrl: null,
    createdAt: new Date().toISOString(),
    error: null,
  };
  audioJobs.set(jobId, job);
  res.status(202).json({ jobId, status: job.status });

  void (async () => {
    try {
      const result = await generateMusicServiceAudio({ prompt: job.prompt, type, duration: seconds, genre, bpm, seed });
      job.status = 'completed';
      job.outputPath = result.file;
      job.outputUrl = `/v1/audio/output/${path.basename(result.file)}`;
      job.provider = result.provider;
      job.mime = result.mime;
    } catch (err) {
      job.status = 'failed';
      job.error = err?.message || String(err);
    }
    job.completedAt = new Date().toISOString();
    audioJobs.set(jobId, job);
  })();
});

/**
 * GET /v1/audio/status/:jobId — Check audio job status
 */
router.get('/status/:jobId', authenticateToken, (_req, res) => {
  const job = audioJobs.get(_req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Audio job not found' });
  if (job.userId !== _req.user.userId) return res.status(403).json({ error: 'Access denied' });
  res.json(job);
});

/**
 * GET /v1/audio/output/:filename — Serve generated audio file
 */
router.get('/output/:filename', authenticateToken, (_req, res) => {
  const filePath = resolveAudioOutput(_req.params.filename);
  if (!filePath) return res.status(400).json({ error: 'Invalid audio filename' });
  const ownerJob = Array.from(audioJobs.values()).find(job => job.outputPath === filePath);
  if (!ownerJob) return res.status(404).json({ error: 'Audio file not found' });
  if (ownerJob.userId !== _req.user.userId && _req.user.role !== 'admin') return res.status(403).json({ error: 'Access denied' });
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Audio file not found' });
  res.sendFile(filePath);
});

export default router;
