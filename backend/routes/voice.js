/**
 * Yogatik — Voice Generation & Cloning API (P0-3, P0-5)
 * Text-to-speech, voice cloning, SFX, background audio generation.
 * Integrates with local TTS (Piper/Coqui) or cloud providers (ElevenLabs).
 */

import express from 'express';
import { v4 as uuidv4 } from 'uuid';
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { authenticateToken } from '../auth.js';
const router = express.Router();
router.use(authenticateToken);

// In-memory job store (consistent with existing backend pattern)
const voiceJobs = new Map();
const voiceClones = new Map(); // voiceId -> { name, samplePath, createdAt }
const audioLibrary = new Map(); // audioId -> { name, path, type, duration }
const VOICE_JOB_RETENTION_MS = 24 * 60 * 60 * 1000;
const STALE_VOICE_JOB_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_VOICE_JOBS = 2000;
const MAX_VOICE_CLONES = 100;
const MAX_VOICE_CLONES_PER_USER = 20;
const MAX_VOICE_SAMPLE_REFERENCE_LENGTH = 1024 * 1024;

function pruneVoiceJobs() {
  const now = Date.now();
  for (const [id, job] of voiceJobs) {
    const timestamp = Date.parse(job.completedAt || job.updatedAt || job.createdAt || '');
    if (!Number.isFinite(timestamp)) continue;
    const retention = job.status === 'running' ? STALE_VOICE_JOB_RETENTION_MS : VOICE_JOB_RETENTION_MS;
    if (now - timestamp > retention) {
      const outputFile = job.result?.filePath && resolveVoiceOutputFile(path.basename(job.result.filePath));
      if (outputFile === job.result?.filePath) {
        try { fs.unlinkSync(outputFile); } catch {}
      }
      voiceJobs.delete(id);
    }
  }
  if (voiceJobs.size > MAX_VOICE_JOBS) {
    const oldestFinished = [...voiceJobs.entries()]
      .filter(([, job]) => job.status !== 'running')
      .sort((a, b) => Date.parse(a[1].completedAt || a[1].updatedAt || a[1].createdAt || 0) - Date.parse(b[1].completedAt || b[1].updatedAt || b[1].createdAt || 0));
    while (voiceJobs.size > MAX_VOICE_JOBS && oldestFinished.length) {
      voiceJobs.delete(oldestFinished.shift()[0]);
    }
  }
}

const voiceJobCleanupInterval = setInterval(pruneVoiceJobs, 15 * 60 * 1000);
voiceJobCleanupInterval.unref();

const VOICE_OUTPUT_DIR = path.resolve(process.env.VOICE_OUTPUT_DIR || path.join(process.cwd(), 'outputs/voice'));
const AUDIO_LIBRARY_DIR = path.resolve(process.env.AUDIO_LIBRARY_DIR || path.join(process.cwd(), 'outputs/audio_library'));

fs.mkdirSync(VOICE_OUTPUT_DIR, { recursive: true });
fs.mkdirSync(AUDIO_LIBRARY_DIR, { recursive: true });

function resolveVoiceOutputFile(filename) {
  if (typeof filename !== 'string' || !filename || path.basename(filename) !== filename) return null;
  const resolved = path.resolve(VOICE_OUTPUT_DIR, filename);
  return path.dirname(resolved) === VOICE_OUTPUT_DIR ? resolved : null;
}

/**
 * POST /v1/voice/synthesize — Text-to-speech synthesis
 * Body: { text, voice, model, speed, pitch, outputFormat }
 */
router.post('/synthesize', async (req, res) => {
  try {
    const { text, voice = 'default', model = 'piper_local', speed = 1.0, pitch = 1.0, outputFormat = 'mp3' } = req.body;
    if (!text || text.length === 0) {
      return res.status(400).json({ error: 'Text is required' });
    }

    pruneVoiceJobs();
    if (voiceJobs.size >= MAX_VOICE_JOBS) {
      return res.status(503).json({ error: 'Voice job capacity is full. Try again later.' });
    }

    const jobId = uuidv4();
    const job = {
      id: jobId,
      userId: req.user.userId,
      type: 'tts',
      status: 'running',
      text,
      voice,
      model,
      speed,
      pitch,
      outputFormat,
      createdAt: new Date().toISOString(),
      result: null,
      error: null,
    };
    voiceJobs.set(jobId, job);

    // Attempt local synthesis via system TTS if available; otherwise queue for cloud provider
    try {
      const result = await synthesizeLocal(text, { voice, model, speed, pitch, outputFormat });
      job.status = result.success ? 'completed' : 'failed';
      job.result = result;
      job.error = result.error;
    } catch (err) {
      job.status = 'failed';
      job.error = err.message;
    }
    job.completedAt = new Date().toISOString();
    voiceJobs.set(jobId, job);

    res.status(202).json({ jobId, status: job.status });
  } catch (err) {
    console.error('Voice synthesize error:', err);
    res.status(500).json({ error: 'Failed to start voice synthesis' });
  }
});

/**
 * POST /v1/voice/clone — Clone a voice from an audio sample
 * Body: { name, samplePath (base64 or file path) }
 */
router.post('/clone', async (req, res) => {
  try {
    const { name, samplePath } = req.body;
    if (typeof name !== 'string' || !name.trim() || typeof samplePath !== 'string' || !samplePath) {
      return res.status(400).json({ error: 'Name and samplePath are required' });
    }
    if (name.length > 120 || samplePath.length > MAX_VOICE_SAMPLE_REFERENCE_LENGTH) {
      return res.status(413).json({ error: 'Voice name or sample reference exceeds the size limit' });
    }
    const userCloneCount = Array.from(voiceClones.values()).filter(clone => clone.userId === req.user.userId).length;
    if (userCloneCount >= MAX_VOICE_CLONES_PER_USER) {
      return res.status(409).json({ error: 'Voice clone limit reached for this account' });
    }
    if (voiceClones.size >= MAX_VOICE_CLONES) {
      return res.status(503).json({ error: 'Voice clone capacity is full. Try again later.' });
    }

    const voiceId = uuidv4();
    const clone = {
      id: voiceId,
      userId: req.user.userId,
      name,
      samplePath,
      createdAt: new Date().toISOString(),
      status: 'ready',
    };
    voiceClones.set(voiceId, clone);

    res.status(201).json({ voiceId, status: 'ready' });
  } catch (err) {
    console.error('Voice clone error:', err);
    res.status(500).json({ error: 'Failed to clone voice' });
  }
});

router.delete('/voices/:voiceId', (req, res) => {
  const clone = voiceClones.get(req.params.voiceId);
  if (!clone) return res.status(404).json({ error: 'Voice not found' });
  if (clone.userId !== req.user.userId && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Access denied' });
  }
  voiceClones.delete(req.params.voiceId);
  res.json({ message: 'Voice deleted' });
});

/**
 * GET /v1/voice/status/:jobId — Check synthesis job status
 */
router.get('/status/:jobId', (req, res) => {
  const job = voiceJobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Voice job not found' });
  if (job.userId !== req.user.userId) return res.status(403).json({ error: 'Access denied' });
  res.json(job);
});

/**
 * GET /v1/voice/voices — List available voices (local + cloned)
 */
router.get('/voices', (_req, res) => {
  const localVoices = [
    { id: 'default', name: 'Default', provider: 'local', type: 'tts' },
    { id: 'alloy', name: 'Alloy', provider: 'openai', type: 'tts' },
    { id: 'echo', name: 'Echo', provider: 'openai', type: 'tts' },
    { id: 'fable', name: 'Fable', provider: 'openai', type: 'tts' },
    { id: 'onyx', name: 'Onyx', provider: 'openai', type: 'tts' },
    { id: 'nova', name: 'Nova', provider: 'openai', type: 'tts' },
    { id: 'shimmer', name: 'Shimmer', provider: 'openai', type: 'tts' },
  ];
  const cloned = Array.from(voiceClones.values())
    .filter(v => v.userId === _req.user.userId)
    .map(v => ({ id: v.id, name: v.name, provider: 'cloned', type: 'voice_clone' }));
  res.json({ voices: [...localVoices, ...cloned] });
});

/**
 * POST /v1/audio/sfx — Generate sound effect from prompt
 * Body: { prompt, duration, model }
 */
router.post('/audio/sfx', async (_req, res) => {
  // Piper is a speech synthesizer. Never return spoken prompt text as an SFX.
  res.status(501).json({
    success: false,
    error: 'SFX generation is not configured. Use the Audio Studio for music/ambience or text_to_audio for speech.',
  });
});

/**
 * GET /v1/audio/library — List generated audio library
 */
router.get('/audio/library', (_req, res) => {
  const items = Array.from(audioLibrary.values()).filter(a => a.userId === _req.user.userId || !a.userId);
  res.json({ audio: items });
});

/**
 * GET /v1/audio/output/:filename — Serve generated audio file
 */
router.get('/audio/output/:filename', (req, res) => {
  const filePath = resolveVoiceOutputFile(req.params.filename);
  if (!filePath) return res.status(400).json({ error: 'Invalid audio filename' });
  const ownerJob = Array.from(voiceJobs.values()).find(job => job.result?.filePath === filePath);
  if (!ownerJob) return res.status(404).json({ error: 'Audio file not found' });
  if (ownerJob.userId !== req.user.userId && req.user.role !== 'admin') return res.status(403).json({ error: 'Access denied' });
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Audio file not found' });
  res.sendFile(filePath);
});

// ── Local synthesis helpers ──
/**
 * synthesizePiper — Run Piper TTS CLI locally to generate WAV, optionally convert to MP3.
 * Requires piper binary on PATH and a .onnx model file (see PIPER_MODEL env).
 */
function whichPiper() {
  const locator = process.platform === 'win32' ? 'where.exe' : 'which';
  const candidates = process.platform === 'win32' ? ['piper.exe', 'piper'] : ['piper'];
  for (const candidate of candidates) {
    try {
      const resolved = execFileSync(locator, [candidate], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 3000,
      }).trim().split(/\r?\n/, 1)[0];
      if (resolved) return resolved;
    } catch {
      // Piper is optional. Report its absence from the TTS route itself.
    }
  }
  return null;
}

function findPiperModel() {
  // Check env first, then common locations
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

async function synthesizePiper(text, opts) {
  const piperBin = whichPiper();
  const modelPath = findPiperModel();
  if (!piperBin || !modelPath) {
    return {
      success: false,
      error: 'Piper TTS not available. Install piper binary and set PIPER_MODEL env var to a .onnx model path.',
      provider: 'piper_local',
    };
  }

  let finalOut = null;

  try {
    const outFile = path.join(VOICE_OUTPUT_DIR, `piper_${uuidv4()}.wav`);
    execFileSync(piperBin, ['-m', modelPath, '-f', outFile], {
      input: text,
      maxBuffer: 1024 * 1024 * 10,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    if (!fs.existsSync(outFile)) {
      return { success: false, error: 'Piper did not produce output file', provider: 'piper_local' };
    }

    finalOut = outFile;
    // Convert WAV to MP3 if requested (lame or ffmpeg)
    if (opts.outputFormat === 'mp3') {
      const mp3File = outFile.replace(/\.wav$/i, '.mp3');
      try {
        execFileSync('ffmpeg', ['-y', '-i', outFile, '-codec:a', 'libmp3lame', '-qscale:a', '2', mp3File], {
          stdio: 'pipe',
        });
        fs.unlinkSync(outFile);
        finalOut = mp3File;
      } catch (e) {
        // ffmpeg not available; serve WAV as-is
        finalOut = outFile;
      }
    }

    const stats = fs.statSync(finalOut);
    return {
      success: true,
      filePath: finalOut,
      url: `/v1/voice/output/${path.basename(finalOut)}`,
      durationMs: Math.ceil((stats.size / 16000) * 1000), // rough estimate for 16kHz mono
      provider: 'piper_local',
      model: modelPath,
    };
  } catch (err) {
    return {
      success: false,
      error: err.message,
      provider: 'piper_local',
    };
  }
}

/**
 * synthesizeElevenLabs — Cloud TTS via ElevenLabs API (streaming, high quality).
 * Requires ELEVENLABS_API_KEY env var.
 */
async function synthesizeElevenLabs(text, opts) {
  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) {
    return {
      success: false,
      error: 'ELEVENLABS_API_KEY not configured',
      provider: 'elevenlabs',
    };
  }

  const voiceId = opts.voice || 'EXAVITQu4vr4xnSDxMaL'; // default ElevenLabs voice
  const modelId = opts.model || 'eleven_multilingual_v2';
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`;

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Accept': `audio/${opts.outputFormat === 'mp3' ? 'mp3' : 'mpeg'}`,
        'Content-Type': 'application/json',
        'xi-api-key': apiKey,
      },
      body: JSON.stringify({
        text,
        model_id: modelId,
        voice_settings: {
          stability: 0.5,
          similarity_boost: 0.75,
          speed: opts.speed || 1.0,
        },
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      return { success: false, error: `ElevenLabs API error: ${res.status} ${errText}`, provider: 'elevenlabs' };
    }

    const arrayBuffer = await res.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const ext = opts.outputFormat === 'mp3' ? 'mp3' : 'mp3';
    const outFile = path.join(VOICE_OUTPUT_DIR, `elevenlabs_${uuidv4()}.${ext}`);
    fs.writeFileSync(outFile, buffer);

    return {
      success: true,
      filePath: outFile,
      url: `/v1/voice/output/${path.basename(outFile)}`,
      durationMs: Math.ceil(buffer.length / 16), // rough estimate
      provider: 'elevenlabs',
      voiceId,
    };
  } catch (err) {
    return { success: false, error: err.message, provider: 'elevenlabs' };
  }
}

/**
 * synthesizeOpenAI — Cloud TTS via OpenAI TTS API.
 * Requires OPENAI_API_KEY env var.
 */
async function synthesizeOpenAI(text, opts) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return {
      success: false,
      error: 'OPENAI_API_KEY not configured',
      provider: 'openai',
    };
  }

  const voiceId = opts.voice || 'alloy';
  const modelId = opts.model || 'tts-1';
  const url = 'https://api.openai.com/v1/audio/speech';

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: modelId,
        input: text,
        voice: voiceId,
        response_format: opts.outputFormat === 'mp3' ? 'mp3' : 'opus',
        speed: opts.speed || 1.0,
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      return { success: false, error: `OpenAI TTS error: ${res.status} ${errText}`, provider: 'openai' };
    }

    const arrayBuffer = await res.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const ext = opts.outputFormat === 'mp3' ? 'mp3' : 'opus';
    const outFile = path.join(VOICE_OUTPUT_DIR, `openai_${uuidv4()}.${ext}`);
    fs.writeFileSync(outFile, buffer);

    return {
      success: true,
      filePath: outFile,
      url: `/v1/voice/output/${path.basename(outFile)}`,
      durationMs: Math.ceil(buffer.length / 16),
      provider: 'openai',
      voiceId,
    };
  } catch (err) {
    return { success: false, error: err.message, provider: 'openai' };
  }
}

/**
 * synthesizeLocal — Dispatch to the best available local TTS provider.
 * Priority: Piper (local, private) → fallback to error if unavailable.
 */
async function synthesizeLocal(text, opts) {
  const model = opts.model || 'piper_local';

  if (model === 'piper_local' || model === 'piper') {
    return synthesizePiper(text, opts);
  }

  if (model === 'elevenlabs') {
    return synthesizeElevenLabs(text, opts);
  }

  if (model === 'openai') {
    return synthesizeOpenAI(text, opts);
  }

  // Default: try Piper first
  return synthesizePiper(text, opts);
}

export { synthesizeLocal, whichPiper, findPiperModel };
export default router;
