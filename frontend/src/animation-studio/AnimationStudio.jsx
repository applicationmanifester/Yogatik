// ============================================================================
// Yogatik Animation Studio — Main Studio Component
// Full animation workspace: canvas preview, timeline, layers, audio, export
// ============================================================================

import { useState, useRef, useCallback, useEffect } from 'react';
import {
  createProject,
  createLayer,
  createAudioTrack,
  AnimationEngine,
} from './AnimationEngine';
import Timeline from './Timeline';
import AudioRecorder from './AudioRecorder';
import { ParticleSystem } from './ParticleSystem';

export default function AnimationStudio({ onClose, onExportComplete }) {
  const [project, setProject] = useState(() => createProject());
  const [particles, setParticles] = useState([]);
  const particleRef = useRef(null);
  const [selectedLayerId, setSelectedLayerId] = useState(null);
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const canvasRef = useRef(null);
  const engineRef = useRef(null);

  // Initialize engine and add a default layer
  useEffect(() => {
    if (canvasRef.current) {
      engineRef.current = new AnimationEngine(project, canvasRef);
      engineRef.current.init();

      // Wire rigid-body physics if the project has physics bodies (LLM-generated)
      engineRef.current.setPhysics(project);

      // Collision feedback: spawn particle sparks on impact
      engineRef.current.onPhysicsCollision = (b1, b2, normal, depth) => {
        if (!particleRef.current) {
          particleRef.current = new ParticleSystem({
            width: project.width,
            height: project.height,
          });
        }
        const sparkColor = b1.color || b2.color || '#ff6b35';
        particleRef.current.emitBurst(
          b1.x,
          b1.y,
          sparkColor,
          12,
          2,
          0.6
        );
        setParticles((prev) => [...prev, ...particleRef.current.getParticles()]);
      };

      if (project.layers.length === 0 && !engineRef.current.initialized) {
        engineRef.current.initialized = true;
        const defaultLayer = createLayer({ name: 'Shape 1', type: 'shape', color: '#ff6b35' });
        defaultLayer.keyframes = [
          { time: 0, value: { x: project.width / 2, y: project.height / 2, scale: 1, rotation: 0 } },
          { time: 2, value: { x: project.width / 2 + 200, y: project.height / 2, scale: 1.5, rotation: 45 } },
          { time: 5, value: { x: project.width / 2 - 100, y: project.height / 2 + 100, scale: 1, rotation: -30 } },
        ];
        setProject((p) => ({ ...p, layers: [defaultLayer] }));
        setSelectedLayerId(defaultLayer.id);
      }
      engineRef.current.onFrame = (time) => {};
    }
    return () => {
      if (engineRef.current) engineRef.current.pause();
    };
  }, [project]);

  // Re-render frame when project changes
  useEffect(() => {
    if (engineRef.current) engineRef.current.renderFrame(engineRef.current.currentTime);
  }, [project]);

  const addLayer = useCallback(() => {
    const layer = createLayer({
      name: `Layer ${project.layers.length + 1}`,
      type: 'shape',
      color: ['#ff6b35', '#6366f1', '#10b981', '#f59e0b', '#ec4899'][project.layers.length % 5],
    });
    setProject((p) => ({
      ...p,
      layers: [...p.layers, { ...layer, zIndex: p.layers.length }],
    }));
    setSelectedLayerId(layer.id);
  }, [project.layers.length]);

  const removeLayer = useCallback((id) => {
    setProject((p) => ({
      ...p,
      layers: p.layers.filter((l) => l.id !== id),
    }));
    setSelectedLayerId(null);
  }, []);

  const updateLayer = useCallback((id, updates) => {
    setProject((p) => ({
      ...p,
      layers: p.layers.map((l) => (l.id === id ? { ...l, ...updates } : l)),
      updatedAt: Date.now(),
    }));
  }, []);

  const addAudioTrack = useCallback((src) => {
    const track = createAudioTrack({ name: 'Audio', src });
    setProject((p) => ({ ...p, audioTracks: [...p.audioTracks, track] }));
  }, []);

  const handleExport = async () => {
    if (!engineRef.current) return;
    setIsExporting(true);
    try {
      const blob = await engineRef.current.exportToMP4({
        onProgress: setExportProgress,
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${project.name.replace(/\s+/g, '_')}.mp4`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      if (onExportComplete) onExportComplete(blob);
    } catch (err) {
      console.error('Export failed:', err);
      alert('Export failed. See console for details.');
    } finally {
      setIsExporting(false);
      setExportProgress(0);
    }
  };

  const formatTime = (seconds) => {
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  return (
    <div className="bg-[#0f172a] text-slate-200 h-full flex flex-col gap-2 p-2">
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2 bg-slate-800 border border-slate-700 rounded-lg">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 bg-orange-500 rounded flex items-center justify-center text-white font-bold">
            A
          </div>
          <div>
            <h2 className="text-sm font-semibold">{project.name}</h2>
            <p className="text-xs text-slate-400">{project.width}×{project.height} • {project.fps} fps</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => engineRef.current?.play()}
            className="bg-[#ff6b35] hover:bg-orange-600 text-white px-3 py-1.5 rounded text-sm font-bold transition disabled:opacity-50 disabled:cursor-not-allowed"
            disabled={engineRef.current?.isPlaying}
          >
            ▶ Play
          </button>
          <button
            onClick={() => engineRef.current?.pause()}
            className="bg-slate-600 hover:bg-slate-500 text-white px-3 py-1.5 rounded text-sm font-bold transition disabled:opacity-50"
            disabled={!engineRef.current?.isPlaying}
          >
            ⏸ Pause
          </button>
          <button
            onClick={() => engineRef.current?.stop()}
            className="bg-slate-700 hover:bg-slate-600 text-white px-3 py-1.5 rounded text-sm font-bold transition"
          >
            ⏹ Stop
          </button>
          <button
            onClick={handleExport}
            className="bg-[#6366f1] hover:bg-indigo-600 text-white px-4 py-1.5 rounded text-sm font-bold transition disabled:opacity-50"
            disabled={isExporting}
          >
            {isExporting ? `Exporting ${Math.round(exportProgress * 100)}%` : 'Export MP4'}
          </button>
        </div>
      </div>

      <div className="flex-1 flex gap-2 min-h-0">
        {/* Left: Canvas Preview */}
        <div className="flex-1 flex flex-col bg-[#020617] border border-slate-700 rounded-lg relative overflow-hidden min-h-0">
          <canvas
            ref={canvasRef}
            className="absolute inset-0 w-full h-full block"
            width={project.width}
            height={project.height}
          />
          <div className="absolute bottom-3 left-3 bg-black/60 backdrop-blur px-3 py-1 rounded text-xs text-slate-400">
            {formatTime(engineRef.current?.currentTime || 0)} /
            {formatTime(project.duration)}
          </div>
          {/* Controls overlay */}
          <div className="absolute top-3 right-3 flex gap-2">
            <button
              onClick={addLayer}
              className="bg-slate-800 hover:bg-slate-700 text-white px-3 py-2 rounded text-sm transition border border-slate-600"
              title="Add Layer"
            >
              +
            </button>
          </div>
        </div>

        {/* Right: Timeline + Properties */}
        <div className="w-[420px] flex flex-col gap-2 min-h-0">
          {/* Timeline */}
          <div className="flex-1 min-h-[300px]">
            <Timeline
              project={project}
              selectedLayerId={selectedLayerId}
              onSelectLayer={setSelectedLayerId}
              onUpdate={setProject}
            />
          </div>

          {/* Properties Panel */}
          <div className="h-[280px] bg-slate-800 border border-slate-700 rounded-lg p-4 overflow-y-auto">
            <h3 className="text-xs font-semibold text-slate-300 mb-3 uppercase tracking-wider">
              {selectedLayerId ? 'Layer Properties' : 'Select a layer'}
            </h3>
            {selectedLayerId && (
              <>
                <div className="mb-4">
                  <label className="text-xs text-slate-500 block mb-1">Name</label>
                  <input
                    type="text"
                    className="w-full bg-slate-900 border border-slate-600 rounded px-2 py-1 text-sm focus:border-orange-500 outline-none"
                    value={project.layers.find((l) => l.id === selectedLayerId)?.name || ''}
                    onChange={(e) => {
                      const layer = project.layers.find((l) => l.id === selectedLayerId);
                      if (layer) updateLayer(layer.id, { name: e.target.value });
                    }}
                  />
                </div>
                <div className="mb-4">
                  <label className="text-xs text-slate-500 block mb-1">Color</label>
                  <input
                    type="color"
                    className="w-full h-8 bg-slate-900 border border-slate-600 rounded cursor-pointer"
                    value={project.layers.find((l) => l.id === selectedLayerId)?.color || '#ff6b35'}
                    onChange={(e) => {
                      const layer = project.layers.find((l) => l.id === selectedLayerId);
                      if (layer) updateLayer(layer.id, { color: e.target.value });
                    }}
                  />
                </div>
                <div className="mb-4">
                  <label className="text-xs text-slate-500 block mb-1">Opacity</label>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.1"
                    className="w-full accent-orange-500"
                    value={project.layers.find((l) => l.id === selectedLayerId)?.opacity || 1}
                    onChange={(e) => {
                      const layer = project.layers.find((l) => l.id === selectedLayerId);
                      if (layer) updateLayer(layer.id, { opacity: parseFloat(e.target.value) });
                    }}
                  />
                </div>
                <button
                  onClick={() => removeLayer(selectedLayerId)}
                  className="text-xs text-red-400 hover:text-red-300 underline"
                >
                  Remove Layer
                </button>
              </>
            )}
          </div>

          {/* Audio */}
          <div className="h-[140px]">
            <AudioRecorder onAudioRecorded={addAudioTrack} />
          </div>
        </div>
      </div>

      <div className="px-3 py-2 text-xs text-slate-500 bg-slate-800/50 rounded border border-slate-700/50">
        💡 Click on the timeline to add keyframes. Drag layers in the canvas to position them.
        Export creates an MP4 with muxed audio using mp4-muxer.
      </div>
    </div>
  );
}