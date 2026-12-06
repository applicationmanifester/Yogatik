// ============================================================================
// Yogatik Animation Studio — Timeline Component
// Keyframe timeline editor with layer rows, playhead, and clip editing
// ============================================================================

import { useState, useRef, useCallback, useEffect } from 'react';
import { Minus, Plus, ScanLine } from 'lucide-react';

const ROW_HEIGHT = 44;
const HEADER_HEIGHT = 44;
const LEFT_GUTTER = 40;
const MIN_ZOOM = 24;
const MAX_ZOOM = 320;

export default function Timeline({ project, onUpdate, selectedLayerId, onSelectLayer, currentTime = 0, onSeek }) {
  const [isDragging, setIsDragging] = useState(false);
  const [zoom, setZoom] = useState(100);
  const containerRef = useRef(null);
  const canvasRef = useRef(null);
  const pendingClickRef = useRef(null);

  const pxPerSecond = zoom;

  // Draw timeline grid and keyframes
  const drawTimeline = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const width = Math.max(containerRef.current?.clientWidth || 0, Math.ceil(project.duration * pxPerSecond + LEFT_GUTTER));
    const height = Math.max(HEADER_HEIGHT + ROW_HEIGHT, project.layers.length * ROW_HEIGHT + HEADER_HEIGHT);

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
    const labelStep = Math.max(1, Math.ceil(48 / pxPerSecond));
    for (let i = 0; i <= project.duration; i++) {
      const x = i * pxPerSecond;
      if (i % labelStep === 0 || i === project.duration) ctx.fillText(`${i}s`, x + LEFT_GUTTER, HEADER_HEIGHT / 2 + 4);
      ctx.beginPath();
      ctx.moveTo(x + LEFT_GUTTER, HEADER_HEIGHT);
      ctx.lineTo(x + LEFT_GUTTER, height);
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
      const barStart = (layer.startTime || 0) * pxPerSecond + LEFT_GUTTER;
      const barWidth = ((layer.endTime || project.duration) - (layer.startTime || 0)) * pxPerSecond;
      ctx.fillStyle = layer.color || '#ff6b35';
      ctx.globalAlpha = layer.visible ? 0.8 : 0.3;
      ctx.fillRect(barStart, y + 8, barWidth, ROW_HEIGHT - 16);
      ctx.globalAlpha = 1;

      // Keyframes
      layer.keyframes.forEach((kf) => {
        const kx = kf.time * pxPerSecond + LEFT_GUTTER;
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
    if (currentTime >= 0) {
      const x = currentTime * pxPerSecond + LEFT_GUTTER;
      ctx.strokeStyle = '#ff6b35';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(x, HEADER_HEIGHT);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
  }, [project, selectedLayerId, currentTime, pxPerSecond]);

  useEffect(() => {
    drawTimeline()
    const node = containerRef.current
    if (!node || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(drawTimeline)
    observer.observe(node)
    return () => observer.disconnect()
  }, [drawTimeline])

  // Handle mouse events for adding keyframes
  const handleMouseDown = useCallback((e) => {
    const rect = canvasRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    pendingClickRef.current = { clientX: e.clientX, clientY: e.clientY, x, y }
    const time = Math.max(0, Math.min(project.duration, (x - LEFT_GUTTER) / pxPerSecond))
    onSeek?.(time)
    setIsDragging(true);
  }, [project.duration, pxPerSecond, onSeek]);

  const handleMouseMove = useCallback((e) => {
    if (!isDragging) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const time = Math.max(0, Math.min(project.duration, (x - LEFT_GUTTER) / pxPerSecond));
    onSeek?.(time)
  }, [isDragging, pxPerSecond, project.duration, onSeek]);

  const handleMouseUp = useCallback((event) => {
    const start = pendingClickRef.current
    pendingClickRef.current = null
    const point = event?.changedTouches?.[0] || event
    if (start && point && Math.hypot(point.clientX - start.clientX, point.clientY - start.clientY) < 5 && start.y > HEADER_HEIGHT && start.x > LEFT_GUTTER) {
      const layerIndex = Math.floor((start.y - HEADER_HEIGHT) / ROW_HEIGHT)
      const layer = project.layers[layerIndex]
      if (layer) {
        onSelectLayer(layer.id)
        const time = Math.max(0, Math.min(project.duration, (start.x - LEFT_GUTTER) / pxPerSecond))
        const existingIdx = layer.keyframes.findIndex((kf) => Math.abs(kf.time - time) < 0.1)
        const keyframes = existingIdx >= 0
          ? layer.keyframes.filter((_, index) => index !== existingIdx)
          : [...layer.keyframes, { time, value: { x: project.width / 2, y: project.height / 2, scale: 1, rotation: 0 }, easing: 'easeInOut' }].sort((a, b) => a.time - b.time)
        onUpdate({ ...project, layers: project.layers.map((item) => item.id === layer.id ? { ...item, keyframes } : item), updatedAt: Date.now() })
      }
    }
    setIsDragging(false);
  }, [project, pxPerSecond, onUpdate, onSelectLayer]);

  return (
    <section className="animation-panel animation-timeline">
      <div className="animation-panel__heading animation-timeline__heading">
        <span className="animation-timeline__title">TIMELINE <span>{project.duration}s <i>·</i> {project.fps} fps</span></span>
        <div className="animation-timeline__tools" aria-label="Timeline zoom controls">
          <button type="button" onClick={() => setZoom(value => Math.max(MIN_ZOOM, Math.round(value / 1.25)))} title="Zoom out" aria-label="Zoom out timeline" disabled={zoom <= MIN_ZOOM}><Minus size={14} /></button>
          <span>{Math.round(zoom)} px/s</span>
          <button type="button" onClick={() => setZoom(value => Math.min(MAX_ZOOM, Math.round(value * 1.25)))} title="Zoom in" aria-label="Zoom in timeline" disabled={zoom >= MAX_ZOOM}><Plus size={14} /></button>
          <button type="button" onClick={() => {
            const available = Math.max(1, (containerRef.current?.clientWidth || 800) - LEFT_GUTTER - 16);
            setZoom(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.floor(available / Math.max(0.25, project.duration)))))
          }} title="Fit the full project" aria-label="Fit timeline to project"><ScanLine size={14} /></button>
        </div>
      </div>
      <div
        className="animation-timeline__scroller"
        ref={containerRef}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onTouchStart={(event) => handleMouseDown(event.touches[0])}
        onTouchMove={(event) => { if (isDragging) handleMouseMove(event.touches[0]) }}
        onTouchEnd={handleMouseUp}
      >
        <canvas ref={canvasRef} className="animation-timeline__canvas" />
      </div>
    </section>
  );
}
