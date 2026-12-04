// ============================================================================
// Yogatik Animation Studio — Timeline Component
// Keyframe timeline editor with layer rows, playhead, and clip editing
// ============================================================================

import { useState, useRef, useCallback } from 'react';

const ROW_HEIGHT = 56;
const HEADER_HEIGHT = 44;
const TIMELINE_WIDTH = 2000; // virtual width in pixels for 10s at 200px/s

export default function Timeline({ project, onUpdate, selectedLayerId, onSelectLayer }) {
  const [isDragging, setIsDragging] = useState(false);
  const [dragTime, setDragTime] = useState(0);
  const containerRef = useRef(null);
  const canvasRef = useRef(null);

  const pxPerSecond = TIMELINE_WIDTH / project.duration;

  // Draw timeline grid and keyframes
  const drawTimeline = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const width = containerRef.clientWidth || TIMELINE_WIDTH;
    const height = project.layers.length * ROW_HEIGHT + HEADER_HEIGHT;

    canvas.width = width;
    canvas.height = height;

    // Background
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, width, height);

    // Header
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(0, 0, width, HEADER_HEIGHT);

    // Time ruler
    ctx.fillStyle = '#94a3b8';
    ctx.font = '12px Inter';
    ctx.textAlign = 'center';
    for (let i = 0; i <= project.duration; i++) {
      const x = i * pxPerSecond;
      ctx.fillText(`${i}s`, x + 40, HEADER_HEIGHT / 2 + 4);
      ctx.beginPath();
      ctx.moveTo(x + 40, HEADERHeight());
      ctx.lineTo(x + 40, height);
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Layer rows
    project.layers.forEach((layer, index) => {
      const y = HEADER_HEIGHT + index * ROW_HEIGHT;
      ctx.fillStyle = layer.locked ? '#475569' : layer.visible ? '#ffffff' : '#64748b';
      ctx.font = '13px Inter';
      ctx.textAlign = 'left';
      ctx.fillText(layer.name, 48, y + ROW_HEIGHT / 2 + 5);

      // Layer bar
      const barStart = (layer.startTime || 0) * pxPerSecond + 40;
      const barWidth = ((layer.endTime || project.duration) - (layer.startTime || 0)) * pxPerSecond;
      ctx.fillStyle = layer.color || '#ff6b35';
      ctx.globalAlpha = layer.visible ? 0.8 : 0.3;
      ctx.fillRect(barStart, y + 8, barWidth, ROW_HEIGHT - 16);
      ctx.globalAlpha = 1;

      // Keyframes
      layer.keyframes.forEach((kf) => {
        const kx = kf.time * pxPerSecond + 40;
        ctx.fillStyle = selectedLayerId === layer.id ? '#6366f1' : '#f8fafc';
        ctx.beginPath();
        ctx.arc(kx, y + ROW_HEIGHT / 2, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 2;
        ctx.stroke();
      });
    });

    // Playhead
    if (dragTime >= 0) {
      const x = dragTime * pxPerSecond + 40;
      ctx.strokeStyle = '#ff6b35';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(x, HEADER_HEIGHT);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
  }, [project, selectedLayerId, dragTime, pxPerSecond]);

  function HEADERHeight() { return HEADER_HEIGHT; }

  // Handle mouse events for adding keyframes
  const handleMouseDown = useCallback((e) => {
    const rect = canvasRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    // Clicked on a layer row
    if (y > HEADER_HEIGHT && x > 40) {
      const layerIndex = Math.floor((y - HEADER_HEIGHT) / ROW_HEIGHT);
      const layer = project.layers[layerIndex];
      if (layer) {
        const time = Math.max(0, (x - 40) / pxPerSecond);
        onSelectLayer(layer.id);

        // Add or toggle keyframe at this time
        const existingIdx = layer.keyframes.findIndex((kf) => Math.abs(kf.time - time) < 0.1);
        if (existingIdx >= 0) {
          layer.keyframes.splice(existingIdx, 1);
        } else {
          layer.keyframes.push({
            time,
            value: { x: project.width / 2, y: project.height / 2, scale: 1, rotation: 0 },
            easing: 'easeInOut',
          });
          layer.keyframes.sort((a, b) => a.time - b.time);
        }
        onUpdate(project);
        drawTimeline();
      }
    }
    setIsDragging(true);
    setDragTime(Math.max(0, (x - 40) / pxPerSecond));
  }, [project, pxPerSecond, onUpdate, onSelectLayer, drawTimeline]);

  const handleMouseMove = useCallback((e) => {
    if (!isDragging) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    setDragTime(Math.max(0, (x - 40) / pxPerSecond));
  }, [isDragging, pxPerSecond]);

  const handleMouseUp = useCallback(() => {
    setIsDragging(false);
  }, []);

  return (
    <div className="bg-[#0f172a] border border-slate-700 rounded-lg overflow-hidden flex flex-col h-full">
      <div className="flex items-center justify-between px-3 py-2 bg-slate-800 border-b border-slate-700">
        <span className="text-xs text-slate-400 font-mono">TIMELINE</span>
        <span className="text-xs text-slate-400">{project.duration}s • {project.fps} fps</span>
      </div>
      <div
        className="relative flex-1 overflow-auto"
        ref={containerRef}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
      >
        <canvas ref={canvasRef} className="block cursor-crosshair" />
      </div>
    </div>
  );
}