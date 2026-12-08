/**
 * animation-movie-studio / bridge / ipc_bridge.js
 *
 * Node.js bridge between the Yogatik Electron app and the Python animation
 * movie pipeline. Exposes IPC handlers that the frontend renderer can call
 * to drive feature-length animated film production end-to-end.
 *
 * Wires into your existing daemons:
 *   - comfyDaemon.cjs      -> comfy:generate-video, comfy:generate-video-from-text
 *   - ttsDaemon.cjs        -> tts:speak, tts:clone-voice
 *   - musicDaemon.cjs      -> music:generate, music:extend
 *
 * Usage (from Electron main process):
 *   const { registerMovieBridge } = require('./animation-movie-studio/bridge/ipc_bridge');
 *   registerMovieBridge(ipcMain, { comfyUrl, ttsUrl, musicUrl, ffmpegPath });
 */

'use strict';

const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const { EventEmitter } = require('events');

const PYTHON_BIN = process.env.PYTHON_BIN || 'py';
const FFMPEG_PATH =
  'C:\\\\Users\\\\bharg_4mtuttl\\\\AppData\\\\Local\\\\Yogatik\\\\ffmpeg\\\\ffmpeg-9.1-essentials_build\\\\bin\\\\ffmpeg.exe';

const PIPELINE_ENTRY = path.resolve(
  __dirname,
  '..',
  'pipeline',
  'pipeline.py'
);

const FEATURE_PIPELINE_ENTRY = path.resolve(
  __dirname,
  '..',
  'pipeline',
  'feature_pipeline.py'
);

const CLI_ENTRY = path.resolve(__dirname, '..', 'cli.js');

// ── MovieBridge class ───────────────────────────────────────────────────

class MovieBridge extends EventEmitter {
  constructor({ comfyUrl, ttsUrl, musicUrl, ffmpegPath } = {}) {
    super();
    this.comfyUrl = comfyUrl || 'http://127.0.0.1:8188';
    this.ttsUrl = ttsUrl || 'http://127.0.0.1:7762';
    this.musicUrl = musicUrl || 'http://127.0.0.1:7760';
    this.ffmpegPath = ffmpegPath || FFMPEG_PATH;
    this.activeProcess = null;
    this.featureProcess = null; // separate process for feature-length renders
  }

  /* ───────────────────── PILOT RENDER (existing) ───────────────────── */

  /**
   * Launch a pilot movie render as a detached Python process.
   * Returns { pid, movieName } immediately; progress events stream via emitter.
   */
  startMovie({ movieName, width = 1920, height = 1080, fps = 30,
               seconds = 60, storyboardPath, charactersPath,
               export60fps = false } = {}) {
    if (this.activeProcess) {
      throw new Error('A movie render is already running. Wait for completion or stop it first.');
    }

    const args = [
      PIPELINE_ENTRY,
      '--movie', movieName,
      '--width', String(width),
      '--height', String(height),
      '--fps', String(fps),
      '--seconds', String(seconds),
    ];

    if (storyboardPath) args.push('--storyboard', storyboardPath);
    if (charactersPath) args.push('--characters', charactersPath);
    if (export60fps) args.push('--export-60fps');

    const env = {
      ...process.env,
      COMFY_URL: this.comfyUrl,
      TTS_URL: this.ttsUrl,
      MUSIC_URL: this.musicUrl,
      FFMPEG_BIN: this.ffmpegPath,
    };

    const proc = spawn(PYTHON_BIN, args, {
      env,
      cwd: path.dirname(PIPELINE_ENTRY),
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: false,
    });

    this.activeProcess = proc;
    this.activeProcess.movieName = movieName;
    this.activeProcess.type = 'pilot';

    let stdoutBuf = '';
    let stderrBuf = '';

    proc.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      stdoutBuf += text;
      this.emit('log', { movieName, stream: 'stdout', text, type: 'pilot' });
      this.emit('progress', { movieName, text, type: 'pilot' });
    });

    proc.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderrBuf += text;
      this.emit('log', { movieName, stream: 'stderr', text, type: 'pilot' });
    });

    proc.on('close', (code) => {
      this.activeProcess = null;
      const result = {
        movieName,
        code,
        stdout: stdoutBuf,
        stderr: stderrBuf,
        success: code === 0,
        type: 'pilot',
      };
      this.emit('complete', result);
      return result;
    });

    proc.on('error', (err) => {
      this.activeProcess = null;
      this.emit('error', { movieName, error: err.message, type: 'pilot' });
    });

    return { pid: proc.pid, movieName };
  }

  stopMovie() {
    if (!this.activeProcess) return false;
    try {
      if (process.platform === 'win32') {
        execSync(`taskkill /PID ${this.activeProcess.pid} /T /F`, { stdio: 'ignore' });
      } else {
        process.kill(-this.activeProcess.pid);
      }
    } catch (_) { /* ignore kill errors */ }
    const wasRendering = true;
    this.activeProcess = null;
    return wasRendering;
  }

  isRendering() {
    return !!this.activeProcess;
  }

  /* ─────────────────── FEATURE-LENGTH RENDER (new) ─────────────────── */

  /**
   * Start a feature-length animated film render from a screenplay.
   *
   * Options:
   *   scriptPath        - path to .txt/.fountain screenplay (required)
   *   charactersPath    - path to character configs JSON (optional)
   *   width/height      - delivery resolution (default 3840x2160)
   *   fps               - target frame rate (default 60)
   *   durationHours     - target movie length in hours (default 3)
   *   soundLibrary      - path to SFX/ambience library folder
   *   outputPath        - final MP4 path
   *   comfyuiUrl        - ComfyUI server URL
   */
  startFeature({
    scriptPath,
    charactersPath,
    width = 3840,
    height = 2160,
    fps = 60,
    durationHours = 3,
    soundLibrary,
    outputPath,
    comfyuiUrl,
  } = {}) {
    if (!scriptPath) {
      throw new Error('scriptPath is required for feature-length render');
    }
    if (this.featureProcess) {
      throw new Error('A feature render is already running. Wait for completion or stop it first.');
    }

    const args = [
      FEATURE_PIPELINE_ENTRY,
      '--script', scriptPath,
      '--width', String(width),
      '--height', String(height),
      '--fps', String(fps),
      '--duration-hours', String(durationHours),
    ];

    if (charactersPath) args.push('--characters', charactersPath);
    if (soundLibrary) args.push('--sound-library', soundLibrary);
    if (outputPath) args.push('--output', outputPath);
    if (comfyuiUrl) args.push('--comfyui-url', comfyuiUrl);

    const env = {
      ...process.env,
      COMFY_URL: comfyuiUrl || this.comfyUrl,
      TTS_URL: this.ttsUrl,
      MUSIC_URL: this.musicUrl,
      FFMPEG_BIN: this.ffmpegPath,
      PYTHONUNBUFFERED: '1',
    };

    const proc = spawn(PYTHON_BIN, args, {
      env,
      cwd: path.dirname(FEATURE_PIPELINE_ENTRY),
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: false,
    });

    this.featureProcess = proc;
    this.featureProcess.scriptPath = scriptPath;
    this.featureProcess.type = 'feature';

    let stdoutBuf = '';
    let stderrBuf = '';

    proc.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      stdoutBuf += text;
      this.emit('log', { scriptPath, stream: 'stdout', text, type: 'feature' });
      this.emit('progress', { scriptPath, text, type: 'feature' });
    });

    proc.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderrBuf += text;
      this.emit('log', { scriptPath, stream: 'stderr', text, type: 'feature' });
    });

    proc.on('close', (code) => {
      this.featureProcess = null;
      const result = {
        scriptPath,
        code,
        stdout: stdoutBuf,
        stderr: stderrBuf,
        success: code === 0,
        type: 'feature',
        outputPath,
      };
      this.emit('complete', result);
      return result;
    });

    proc.on('error', (err) => {
      this.featureProcess = null;
      this.emit('error', { scriptPath, error: err.message, type: 'feature' });
    });

    return { pid: proc.pid, scriptPath };
  }

  stopFeature() {
    if (!this.featureProcess) return false;
    try {
      if (process.platform === 'win32') {
        execSync(`taskkill /PID ${this.featureProcess.pid} /T /F`, { stdio: 'ignore' });
      } else {
        process.kill(-this.featureProcess.pid);
      }
    } catch (_) { /* ignore */ }
    const wasRendering = true;
    this.featureProcess = null;
    return wasRendering;
  }

  isFeatureRendering() {
    return !!this.featureProcess;
  }

  /* ─────────────────── SCRIPT PARSING (new) ─────────────────── */

  parseScript({ scriptPath } = {}) {
    if (!scriptPath || !fs.existsSync(scriptPath)) {
      throw new Error(`Script not found: ${scriptPath}`);
    }

    const args = [
      FEATURE_PIPELINE_ENTRY,
      '--script', scriptPath,
      '--parse-only',
    ];

    const env = { ...process.env, PYTHONUNBUFFERED: '1' };

    try {
      const result = execSync(`"${PYTHON_BIN}" ${args.map(a => `"${a}"`).join(' ')}`, {
        env,
        cwd: path.dirname(FEATURE_PIPELINE_ENTRY),
        maxBuffer: 50 * 1024 * 1024, // 50MB buffer for large breakdowns
        encoding: 'utf8',
      });
      return JSON.parse(result);
    } catch (err) {
      throw new Error(`Script parse failed: ${err.stderr || err.message}`);
    }
  }

  /* ─────────────────── STATUS / UTILS ─────────────────── */

  status() {
    return {
      pilotRendering: this.isRendering(),
      featureRendering: this.isFeatureRendering(),
      activeMovie: this.activeProcess ? this.activeProcess.movieName : null,
      activeScript: this.featureProcess ? this.featureProcess.scriptPath : null,
    };
  }
}

/**
 * Register all movie IPC handlers on Electron's ipcMain.
 *
 * @param {Object} ipcMain - Electron ipcMain module
 * @param {Object} opts - { comfyUrl, ttsUrl, musicUrl, ffmpegPath }
 * @returns {MovieBridge}
 */
function registerMovieBridge(ipcMain, opts = {}) {
  const bridge = new MovieBridge(opts);

  // ── Pilot handlers ──
  ipcMain.handle('movie:start', async (event, options) => {
    return bridge.startMovie(options || {});
  });

  ipcMain.handle('movie:stop', async () => {
    return { stopped: bridge.stopMovie() };
  });

  ipcMain.handle('movie:status', async () => {
    return bridge.status();
  });

  ipcMain.handle('movie:pilot', async (event, { movieName = 'pilot_film' } = {}) => {
    const result = bridge.startMovie({
      movieName,
      width: 1920,
      height: 1080,
      fps: 30,
      seconds: 45,
      export60fps: false,
    });
    return result;
  });

  // ── Feature-length handlers ──
  ipcMain.handle('movie:feature:start', async (event, options) => {
    return bridge.startFeature(options || {});
  });

  ipcMain.handle('movie:feature:stop', async () => {
    return { stopped: bridge.stopFeature() };
  });

  ipcMain.handle('movie:feature:status', async () => {
    return bridge.status();
  });

  ipcMain.handle('movie:script:parse', async (event, { scriptPath }) => {
    return bridge.parseScript({ scriptPath });
  });

  ipcMain.handle('movie:status-full', async () => {
    return {
      ...bridge.status(),
      ffmpegPath: bridge.ffmpegPath,
      comfyUrl: bridge.comfyUrl,
      ttsUrl: bridge.ttsUrl,
      musicUrl: bridge.musicUrl,
    };
  });

  // Expose bridge for programmatic access
  bridge._ipcMain = ipcMain;
  return bridge;
}

module.exports = { MovieBridge, registerMovieBridge };

// If run directly, accept CLI args for testing
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes('--player-event')) {
    let input = '';
    process.stdin.on('data', chunk => { input += chunk; });
    process.stdin.on('end', () => {
      try {
        const payload = JSON.parse(input || '{}');
        const action = payload.action || '';
        const movie = payload.movie || {};
        const response = {
          ok: true,
          action,
          movie: movie.name || 'unknown',
          timestamp: payload.timestamp || new Date().toISOString(),
        };
        process.stdout.write(JSON.stringify(response) + '\n');
        process.exit(0);
      } catch (err) {
        process.stderr.write(String(err.message || err) + '\n');
        process.exit(1);
      }
    });
  } else {
    console.error('Usage: node ipc_bridge.js --player-event  < stdin.json');
    process.exit(2);
  }
}
