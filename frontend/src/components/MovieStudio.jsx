/**
 * MovieStudio.jsx — Yogatik Animation Movie Studio UI
 * Complete React component for the Animation Movie Studio pipeline.
 * Works in-browser (simulated pipeline) and via Electron IPC.
 */
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Play, Pause, Square, Upload, Film, Cpu, Zap, Database,
  Clapperboard, Music, Mic, Settings, RefreshCw, Download,
  ChevronRight, ChevronLeft,
} from 'lucide-react';

const STAGES = [
  { id: 'parse', label: 'Parse Script', icon: Film },
  { id: 'generate', label: 'Generate Keyframes', icon: Cpu },
  { id: 'interpolate', label: 'Latent Interpolation', icon: Zap },
  { id: 'upscale', label: 'Upscale Frames', icon: Database },
  { id: 'mix', label: 'Mix Audio', icon: Music },
  { id: 'export', label: 'Export MP4', icon: Download },
];

const DEFAULT_SETTINGS = {
  resolution: '1080p', fps: 24, vramMode: 'low-vram',
  keyframeInterval: 8, model: 'wan-2.1',
  enableAudio: true, enableLipSync: false,
};

const getMovieIpc = () => {
  if (typeof window === 'undefined') return null;
  return window.__YOGATIK_MEDIA__?.parseMovieScript ? window.__YOGATIK_MEDIA__ : null;
};

const stateBadge = (s) => {
  if (s === 'done') return 'bg-emerald-900/30 border-emerald-500/50 text-emerald-300';
  if (s === 'error') return 'bg-red-900/30 border-red-500/50 text-red-300';
  if (s !== 'idle') return 'bg-amber-900/30 border-amber-500/50 text-amber-300 animate-pulse';
  return 'bg-slate-700 border-slate-600 text-slate-400';
};

export default function MovieStudio() {
  const [pipelineState, setPipelineState] = useState('idle');
  const [stageProgress, setStageProgress] = useState({});
  const [logs, setLogs] = useState([]);
  const [error, setError] = useState(null);
  const [scriptText, setScriptText] = useState('');
  const [scriptPath, setScriptPath] = useState(null);
  const [parsedResult, setParsedResult] = useState(null);

  const [featureJobId, setFeatureJobId] = useState(null);
  const [featureStatus, setFeatureStatus] = useState(null);
  const [videoUrl, setVideoUrl] = useState(null);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [currentShotIndex, setCurrentShotIndex] = useState(0);

  const progressListenerRef = useRef(null);
  const logListenerRef = useRef(null);
  const abortRef = useRef(new AbortController());
  const addLog = useCallback((level, msg) => {
    const entry = { id: Math.random().toString(36).slice(2), ts: new Date().toLocaleTimeString('en-US', { hour12: false }), level, msg };
    setLogs((prev) => [entry, ...prev].slice(0, 200));
  }, []);

  const clearLogs = useCallback(() => setLogs([]), []);

  useEffect(() => {
    const ipc = getMovieIpc();
    if (!ipc) { addLog('info', 'Browser mode - desktop IPC not available'); return; }
    progressListenerRef.current = ipc.onMovieProgress((data) => {
      if (data?.jobId && featureJobId && data.jobId !== featureJobId) return;
      setStageProgress((prev) => ({ ...prev, [data.stage]: data.progress || 0 }));
      if (data.msg) addLog('info', '[' + data.stage + '] ' + data.msg);
      if (data.status) setPipelineState(data.status);
    });
    logListenerRef.current = ipc.onMovieLog((data) => {
      if (data?.jobId && featureJobId && data.jobId !== featureJobId) return;
      addLog(data.level || 'info', data.msg || '');
    });
    return () => {
      if (progressListenerRef.current) progressListenerRef.current();
      if (logListenerRef.current) logListenerRef.current();
    };
  }, [featureJobId, addLog]);
  const handleUploadScript = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setScriptText(text);
    setScriptPath(file.path || null);
    addLog('info', 'Script loaded: ' + file.name + ' (' + text.length + ' chars)');
    setError(null);
  };

  const handleParseScript = async () => {
    if (!scriptText.trim()) { setError('Please enter or upload a script first.'); return; }
    setPipelineState('parsing');
    setStageProgress({ parse: 0 });
    addLog('info', 'Parsing script...');
    try {
      let result;
      const ipc = getMovieIpc();
      if (ipc && scriptPath) {
        result = await ipc.parseMovieScript(scriptPath);
      } else {
        await new Promise((r) => setTimeout(r, 800));
        result = parseFountainFallback(scriptText);
      }
      setParsedResult(result);
      setPipelineState('idle');
      setStageProgress({ parse: 100 });
      addLog('info', 'Parsed ' + (result.scenes?.length || 0) + ' scenes, ' + (result.shots?.length || 0) + ' shots');
    } catch (err) {
      setPipelineState('error');
      setError(err.message || 'Failed to parse script');
      addLog('error', err.message || 'Parse failed');
    }
  };
  const handleStartFeature = async () => {
    if (!parsedResult) { setError('Please parse a script first.'); return; }
    setPipelineState('generating');
    addLog('info', 'Starting movie feature pipeline...');
    try {
      let jobId;
      const ipc = getMovieIpc();
      if (ipc) {
        const res = await ipc.startMovieFeature({ script: parsedResult, settings: DEFAULT_SETTINGS });
        jobId = res?.jobId;
      } else {
        jobId = 'browser-' + Date.now();
        simulatePipeline(jobId);
      }
      setFeatureJobId(jobId);
      addLog('info', 'Pipeline job started: ' + jobId);
    } catch (err) {
      setPipelineState('error');
      setError(err.message || 'Failed to start pipeline');
      addLog('error', err.message || 'Start failed');
    }
  };

  const handleCheckStatus = async () => {
    const ipc = getMovieIpc();
    if (!ipc) return;
    try {
      const status = await ipc.getMovieFeatureStatus();
      setFeatureStatus(status);
      if (status?.videoUrl) setVideoUrl(status.videoUrl);
      if (status?.status === 'done') {
        setPipelineState('done');
        addLog('info', 'Pipeline complete - video ready');
      }
    } catch (err) {
      addLog('warn', 'Status check failed: ' + err.message);
    }
  };
  const handleExport = async () => {
    if (!videoUrl) { setError('No video to export.'); return; }
    addLog('info', 'Exporting MP4...');
    const a = document.createElement('a');
    a.href = videoUrl;
    a.download = 'yogatik-movie-' + Date.now() + '.mp4';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    addLog('info', 'Export started');
  };

  const handleAbort = async () => {
    abortRef.current.abort();
    abortRef.current = new AbortController();
    setPipelineState('idle');
    addLog('warn', 'Pipeline aborted by user');
  };

  const handleClear = () => {
    setPipelineState('idle');
    setStageProgress({});
    setParsedResult(null);
    setScriptText('');
    setScriptPath(null);
    setFeatureJobId(null);
    setFeatureStatus(null);
    setVideoUrl(null);
    setError(null);
    clearLogs();
    addLog('info', 'Cleared - ready for new script');
  };
  const simulatePipeline = async (jobId) => {
    const stages = ['generate', 'interpolate', 'upscale', 'mix', 'export'];
    for (const stage of stages) {
      if (abortRef.current.signal.aborted) break;
      setPipelineState(stage);
      for (let p = 0; p <= 100; p += 10) {
        if (abortRef.current.signal.aborted) break;
        setStageProgress((prev) => ({ ...prev, [stage]: p }));
        addLog('debug', '[' + stage + '] ' + p + '%');
        await new Promise((r) => setTimeout(r, 150));
      }
    }
    if (!abortRef.current.signal.aborted) {
      setPipelineState('done');
      const canvas = document.createElement('canvas');
      canvas.width = 640; canvas.height = 360;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#1a1a1a'; ctx.fillRect(0, 0, 640, 360);
      ctx.fillStyle = '#4f46e5'; ctx.font = 'bold 24px sans-serif';
      ctx.fillText('Yogatik Movie Studio', 150, 180);
      ctx.fillStyle = '#94a3b8'; ctx.font = '16px sans-serif';
      ctx.fillText('Simulated output - desktop render pending', 120, 220);
      const mp4Blob = new Blob([new Uint8Array([0, 0, 0, 0])], { type: 'video/mp4' });
      const url = URL.createObjectURL(mp4Blob);
      setVideoUrl(url);
      addLog('info', 'Simulated render complete');
    }
  };

  const parseFountainFallback = (text) => {
    const lines = text.split('\n');
    const scenes = []; const shots = [];
    let sceneNo = 0; let shotNo = 0;
    lines.forEach((line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      if (trimmed.startsWith('EXT.') || trimmed.startsWith('INT.')) {
        sceneNo++;
        scenes.push({
          id: 'scene-' + sceneNo, heading: trimmed,
          location: trimmed.split('-')[0].trim(),
          time_of_day: trimmed.split('-')[1]?.trim() || 'DAY',
        });
        shots.push({
          id: 'shot-' + (++shotNo), scene_id: 'scene-' + sceneNo,
          heading: trimmed, action: '', duration_seconds: 5,
          camera: 'static', mood: 'neutral',
          characters: [], dialogue: [],
        });
      } else if (shots.length > 0 && trimmed.length > 5 && !/^[A-Z][A-Z ]+$/.test(trimmed)) {
        const lastShot = shots[shots.length - 1];
        lastShot.action += (lastShot.action ? ' ' : '') + trimmed;
      }
    });
    return { scenes, shots };
  };
  const stageLabel = (id) => STAGES.find((s) => s.id === id)?.label || id;
  const getStageProgressVal = (id) =>
    stageProgress[id] ?? (parsedResult ? (id === 'parse' ? 100 : 0) : 0);

  const isStageDone = (id) => {
    if (!parsedResult) return id === 'parse';
    const order = ['parse', 'generate', 'interpolate', 'upscale', 'mix', 'export'];
    const idx = order.indexOf(id);
    const curIdx = order.indexOf(pipelineState);
    return idx < curIdx || pipelineState === 'done';
  };
  const isStageActive = (id) => pipelineState === id;

  const shotsList = parsedResult?.shots ?? [];
  const currentShot = shotsList[currentShotIndex] ?? null;

  const stageRowClass = (id) => {
    if (isStageDone(id)) return 'bg-emerald-900/20 border-emerald-500/40';
    if (isStageActive(id)) return 'bg-indigo-900/30 border-indigo-500/50 ring-1 ring-indigo-500/20';
    return 'bg-slate-800/50 border-slate-700/50 hover:border-slate-500';
  };
  const stageBarClass = (id) => {
    if (isStageActive(id)) return 'bg-indigo-400 animate-pulse';
    if (isStageDone(id)) return 'bg-emerald-400';
    return 'bg-slate-600';
  };

  return (
    <div className="movie-studio w-full h-full bg-[#0f172a] text-slate-200 flex flex-col overflow-hidden">
      <header className="flex items-center justify-between px-6 py-4 border-b border-slate-700 bg-slate-900/80 backdrop-blur z-10 flex-shrink-0">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded bg-gradient-to-br from-indigo-500 to-purple-600 flex items-center justify-center text-white font-bold text-xs tracking-wide">
            MS
          </div>
          <div>
            <h1 className="text-lg font-semibold tracking-tight">Movie Studio</h1>
            <p className="text-xs text-slate-400">Animation • Video • Audio Pipeline</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className={['text-xs font-medium px-2 py-1 rounded border ', stateBadge(pipelineState)].join('')}>
            {pipelineState === 'done' ? 'Ready' : pipelineState === 'error' ? 'Error' : pipelineState === 'idle' ? 'Idle' : pipelineState}
          </span>
          <button
            onClick={() => setSettingsOpen(!settingsOpen)}
            className="p-2 hover:bg-slate-700 rounded text-slate-400 hover:text-white transition"
            title="Settings"
          >
            <Settings size={18} />
          </button>
          <button
            onClick={handleClear}
            className="p-2 hover:bg-red-900/30 hover:text-red-300 rounded text-slate-400 transition"
            title="Clear / Reset"
          >
            <RefreshCw size={18} />
          </button>
        </div>
      </header>
      <div className="flex flex-1 overflow-hidden">
        <section className="w-[42%] border-r border-slate-700 flex flex-col overflow-hidden bg-slate-950/50 min-w-[340px]">
          <div className="p-4 border-b border-slate-700 bg-slate-900/30 flex-shrink-0">
            <h2 className="text-sm font-semibold text-slate-300 mb-3 flex items-center gap-2">
              <Upload size={16} /> Script
            </h2>
            <label className="block text-xs text-slate-500 mb-2">Upload .fountain or paste script</label>
            <input
              type="file"
              accept=".fountain,.txt,.md"
              onChange={handleUploadScript}
              className="block w-full text-xs text-slate-400 file:mr-2 file:py-1 file:px-3 file:rounded file:border file:border-slate-600 file:bg-slate-800 file:text-white hover:file:bg-slate-700 cursor-pointer"
            />
            <textarea
              value={scriptText}
              onChange={(e) => { setScriptText(e.target.value); setScriptPath(null); }}
              rows={16}
              className="w-full mt-2 bg-slate-900 border border-slate-700 rounded p-3 text-xs text-slate-300 font-mono focus:ring-2 focus:ring-indigo-500 outline-none resize-none"
              placeholder="// Paste your screenplay here...\nEXT. YOGA STUDIO - DAY\n\nYOGA INSTRUCTOR\nWelcome everyone.\n"
            />
            <div className="mt-3">
              <button
                onClick={handleParseScript}
                disabled={!scriptText.trim() || pipelineState === 'parsing'}
                className="w-full py-2.5 rounded text-sm font-semibold transition bg-indigo-600 hover:bg-indigo-500 text-white shadow-lg shadow-indigo-500/30"
              >
                {pipelineState === 'parsing' ? (
                  <>
                    <RefreshCw size={14} className="animate-spin mr-2" /> Parsing...
                  </>
                ) : (
                  <>Parse Script</>
                )}
              </button>
            </div>
          </div>

          <div className="p-4 flex-1 overflow-y-auto space-y-2">
            <h2 className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-3">Pipeline Stages</h2>
            <div className="space-y-3">
              {STAGES.map((stage) => (
                <div key={stage.id} className={'flex items-center gap-3 px-3 py-2 rounded-lg border transition-all ' + stageRowClass(stage.id)}>
                  <div className="w-6 h-6 rounded-full flex items-center justify-center shrink-0 text-xs font-bold border">
                    {isStageDone(stage.id) ? (
                      <span className="text-emerald-400">✓</span>
                    ) : isStageActive(stage.id) ? (
                      <>
                        <RefreshCw size={12} className="animate-spin" />
                      </>
                    ) : (
                      STAGES.indexOf(stage)
                    )}
                  </div>
                  <span className={'text-sm ' + (isStageActive(stage.id) ? 'text-indigo-300 font-medium' : 'text-slate-400')}>
                    {stage.label}
                  </span>
                  <div className="ml-auto w-[96px] bg-slate-700 h-[8px] rounded overflow-hidden flex-[1]">
                    <div className={'h-full ' + stageBarClass(stage.id)} style={{ width: getStageProgressVal(stage.id) + '%' }} />
                  </div>
                  <span className="text-xs text-slate-500 ml-auto">{getStageProgressVal(stage.id)}%</span>
                </div>
              ))}
            </div>
          </div>

          <div className="p-4 border-t border-slate-700 bg-slate-900/30 flex flex-col gap-2">
            <button
              onClick={handleStartFeature}
              disabled={!parsedResult || pipelineState !== 'idle'}
              className={'w-full py-3 rounded-lg text-sm font-semibold transition-all ' + (!parsedResult || pipelineState !== 'idle' ? 'bg-slate-700 text-slate-500 cursor-not-allowed' : 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-lg shadow-emerald-500/30')}
            >
              {pipelineState !== 'idle' ? (
                <>
                  <Pause size={16} className="mr-2" /> {pipelineState}
                </>
              ) : (
                <>
                  <Play size={16} className="mr-2" /> Start Pipeline
                </>
              )}
            </button>
            <button
              onClick={handleCheckStatus}
              disabled={!featureJobId}
              className="w-full py-2 rounded-lg text-sm text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700 transition border border-transparent hover:border-slate-500"
              title="Check pipeline status"
            >
              <Cpu size={14} className="mr-2" /> Check Status
            </button>
            <button
              onClick={handleExport}
              disabled={!videoUrl}
              className={'w-full py-3 rounded-lg text-sm font-semibold transition-all ' + (!videoUrl ? 'bg-slate-700 text-slate-500 cursor-not-allowed' : 'bg-blue-600 hover:bg-blue-500 text-white shadow-lg shadow-blue-500/30')}
            >
              <Download size={16} className="mr-2" /> Export MP4
            </button>
            <button
              onClick={handleAbort}
              disabled={pipelineState === 'idle'}
              className="w-full py-2 rounded-lg text-sm text-red-400 hover:bg-red-900/30 transition border border-transparent hover:border-red-500/50"
            >
              <Square size={14} className="mr-2" /> Abort
            </button>
          </div>
        </section>
        <div className="flex flex-col flex-1 overflow-hidden min-w-[48px]">
          <div className="flex flex-col lg:flex-row h-full overflow-hidden">
            <section className="lg:w-[42%] border-r border-slate-700 flex flex-col overflow-hidden bg-slate-950/50 min-w-[320px]">
              <div className="p-4 border-b border-slate-700 bg-slate-900/30 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-300 flex items-center gap-2">
                  <Clapperboard size={16} /> Storyboard ({shotsList.length})
                </h2>
                <div className="flex gap-1">
                  <button
                    onClick={() => setCurrentShotIndex((i) => (i > 0 ? i - 1 : shotsList.length - 1))}
                    disabled={shotsList.length === 0}
                    className="p-1.5 hover:bg-slate-700 rounded text-slate-400"
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <button
                    onClick={() => setCurrentShotIndex((i) => (i < shotsList.length - 1 ? i + 1 : 0))}
                    disabled={shotsList.length === 0}
                    className="p-1.5 hover:bg-slate-700 rounded text-slate-400"
                  >
                    <ChevronRight size={14} />
                  </button>
                </div>
              </div>
              <div className="flex-1 overflow-y-auto p-3 space-y-2">
                {shotsList.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-slate-500 text-sm">
                    <Film size={32} className="mb-2 opacity-50" />
                    Parse a script to see shots here.
                  </div>
                ) : (
                  shotsList.map((shot, idx) => (
                    <div
                      key={shot.id}
                      onClick={() => setCurrentShotIndex(idx)}
                      className={'cursor-pointer p-3 rounded-lg border transition-all ' + (idx === currentShotIndex ? 'bg-indigo-900/40 border-indigo-500/50 ring ring-indigo-500/30' : 'bg-slate-800/30 border-transparent hover:border-slate-600 hover:bg-slate-800/50')}
                    >
                      <div className="flex justify-between items-start mb-1">
                        <span className="text-xs font-bold text-indigo-300">Shot {idx + 1}</span>
                        <span className="text-xs text-slate-500">{shot.duration_seconds}s</span>
                      </div>
                      <h3 className="text-xs font-semibold text-slate-200 truncate">{shot.heading}</h3>
                      {shot.action && (
                        <p className="text-[11px] text-slate-450 mt-[4px] line-clamp-2">{shot.action}</p>
                      )}
                      {shot.characters.length > 0 && (
                        <div className="mt-[6px] flex gap-1">
                          {shot.characters.map((c) => (
                            <span key={c} className="text-[11px] bg-slate-700/50 text-indigo-200 px-2 py-[2px] rounded border border-indigo-95/3">{c}</span>
                          ))}
                        </div>
                      )}
                      {shot.dialogue.length > 0 && (
                        <div className="mt-[6px] border-l border-indigo-5 pl-[8px] pt-[6px]">
                          {shot.dialogue.map((d, di) => (
                            <div key={di} className="text-[11px] italic text-slate-350 leading-tight">{d.character}: "{d.text}"</div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            </section>

            <section className="flex flex-col flex-1 min-w-[48px] relative bg-[#1e1e1e]">
              <div className="absolute top-[8px] left-[8px] z-[1] flex gap-[6px] bg-black/65 backdrop-blur px-[8px] py-[6px] rounded-xl border border-white/15">
                {[Film, Music, Mic].map((Icon, i) => (
                  <button key={i} onClick={() => {}} className="p-[8px] hover:bg-white/15 rounded-lg transition" title={['Video', 'Music', 'Voice-over'][i]}>
                    <Icon size={[16]} stroke={[2]} />
                  </button>
                ))}
              </div>
              <div className="flex flex-col flex-[1] items-center justify-center p-[8px] relative overflow-hidden">
                {videoUrl ? (
                  <>
                    <video
                      autoPlay loop muted playsInline
                      className="w-full h-full max-w-full max-h-full object-contain bg-black rounded-xl shadow-[inset_9px_9px_9px_rgba(255,255,255,_.2)]"
                      src={videoUrl}
                    />
                    <button
                      onClick={() => setVideoUrl(null)}
                      className="absolute bottom-[8px] right-[8px] z-[2] bg-red-95/9 px-[8px] py-[4px] rounded-lg text-xs font-medium hover:bg-red-95 transition"
                    >
                      Close Preview
                    </button>
                  </>
                ) : currentShot ? (
                  <>
                    <div className="relative w-[82%] max-w-[72ch] aspect-video bg-gradient-to-br from-[#1a1a2e] to-[#16213e] rounded-xl border border-[#3a3a5c]/6 shadow-xl flex items-center justify-center overflow-hidden group">
                      <div className="absolute bottom-[6px] left-[6px] z-[1] bg-black/75 px-[8px] py-[4px] rounded-lg text-[11px] font-mono text-indigo-400 opacity-[group-hover:.9 transition-opacity duration-[3s]]">
                        SCENE • SHOT {currentShotIndex + 1} / {shotsList.length}
                      </div>
                      <div className="flex flex-col items-center justify-center h-full text-center px-[8px]">
                        <Film size={[72]} opacity={[.3]} />
                        <h3 className="mt-[16px] text-xl font-medium text-[#e2e8f7]">{currentShot.heading}</h3>
                        <p className="mt-[8px] text-sm text-[#94a3b8] leading-relaxed">
                          {currentShot.action || '(No preview available yet — run the pipeline to generate frames)'}
                        </p>
                        {currentShot.dialogue.length > 0 && (
                          <div className="mt-[16px] pl-[8px] border-l-[4px] border-indigo-5/[.4] italic text-[#cbd5e1] text-sm leading-relaxed max-w-[8ch]">
                            {currentShot.dialogue.map((d) => '"' + d.text + '" — ' + d.character).join('<br/>')}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="mt-[8px] grid grid-cols-[repeat(auto-fit,_minmax([1_,_])) gap-[8px]]">
                      <div className="bg-slate-800/50 p-2 rounded border border-slate-700/50">
                        <div className="text-xs text-slate-500 uppercase tracking-wider">Duration</div>
                        <div className="text-sm font-medium text-slate-200">{currentShot.duration_seconds}s</div>
                      </div>
                      <div className="bg-slate-800/50 p-2 rounded border border-slate-700/50">
                        <div className="text-xs text-slate-500 uppercase tracking-wider">Camera</div>
                        <div className="text-sm font-medium text-slate-200">{currentShot.camera}</div>
                      </div>
                      <div className="bg-slate-800/50 p-2 rounded border border-slate-700/50">
                        <div className="text-xs text-slate-500 uppercase tracking-wider">Mood</div>
                        <div className="text-sm font-medium text-slate-200">{currentShot.mood}</div>
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="flex flex-col items-center justify-center h-full text-center px-[8px]">
                      <Film size={[64]} opacity={[.2]} />
                      <h3 className="mt-[16px] text-lg font-medium text-[#e2e8f7]">No shot selected</h3>
                      <p className="mt-[8px] text-sm text-[#94a3b8]">Upload and parse a script to view storyboard shots.</p>
                    </div>
                  </>
                )}
              </div>
              <div className="border-t border-white/[.1] bg-black/[.4] px-[8px] py-[8px] flex flex-wrap gap-[8px] items-center justify-between">
                <div className="flex items-center gap-[4px] text-[11px] font-medium text-[#a5b4fc]">
                  Playhead:
                  <span className="font-mono text-[#cbd5e1]">{currentShotIndex + 1}</span> / {shotsList.length}
                </div>
                <div className="flex gap-[8px]">
                  {[Play, Pause, Square].map((Icon, i) => (
                    <button key={i} onClick={() => {}} title={['Play', 'Pause', 'Stop'][i]} className="p-[8px] hover:bg-white/[.15] rounded-lg transition" disabled={!videoUrl}>
                      {[Icon]}
                    </button>
                  ))}
                </div>
              </div>
            </section>
          </div>

          {/* Log panel */}
          <section className="h-[38%] border-t border-slate-7x bg-black/[.7] flex flex-col overflow-hidden min-h-[none]"
                   style={{ minHeight: 'none' }}>
            <div className="flex items-center justify-between px-4 py-2 border-b border-slate-7x bg-black/[.4] flex-shrink-0">
              <h3 className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Logs</h3>
              <button
                onClick={clearLogs}
                className="text-xs text-slate-500 hover:text-white transition"
              >
                Clear
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-1 bg-black/[.3]">
              {logs.map((entry) => (
                <div key={entry.id} className="flex gap-2 text-xs">
                  <span className={`text-[10px] font-mono mr-2 ${entry.level === 'error' ? 'text-red-400' : entry.level === 'warn' ? 'text-amber-400' : entry.level === 'debug' ? 'text-slate-500' : 'text-emerald-400'}`}>
                    [{entry.ts}]
                  </span>
                  <span className="text-slate-300 leading-relaxed">{entry.msg}</span>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>

    </div>
  );
}
