// ============================================================================
// Yogatik Animation Studio — Timeline Component
// Keyframe timeline editor with layer rows, playhead, and clip editing
// ============================================================================

import { useState, useRef, useCallback, useEffect } from 'react';

const ROW_HEIGHT = 56;
const HEADER_HEIGHT = 44;
const TIMELINE_WIDTH = 2040; // 10s at 200px/s, plus the ruler's left gutter

export default function Timeline({ project, onUpdate, selectedLayerId, onSelectLayer, currentTime = 0, onSeek }) {
  const [isDragging, setIsDragging] = useState(false);
  const containerRef = useRef(null);
  const canvasRef = useRef(null);

  const pxPerSecond = TIMELINE_WIDTH / project.duration;

  // Draw timeline grid and keyframes
  const drawTimeline = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const width = Math.max(containerRef.current?.clientWidth || 0, TIMELINE_WIDTH);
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
    if (currentTime >= 0) {
      const x = currentTime * pxPerSecond + 40;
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

  function HEADERHeight() { return HEADER_HEIGHT; }

  // Handle mouse events for adding keyframes
  const handleMouseDown = useCallback((e) => {
    const rect = canvasRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const time = Math.max(0, Math.min(project.duration, (x - 40) / pxPerSecond))
    onSeek?.(time)

    // Clicked on a layer row
    if (y > HEADER_HEIGHT && x > 40) {
      const layerIndex = Math.floor((y - HEADER_HEIGHT) / ROW_HEIGHT);
      const layer = project.layers[layerIndex];
      if (layer) {
        onSelectLayer(layer.id);

        // Add or toggle keyframe at this time
        const existingIdx = layer.keyframes.findIndex((kf) => Math.abs(kf.time - time) < 0.1);
        const keyframes = existingIdx >= 0
          ? layer.keyframes.filter((_, index) => index !== existingIdx)
          : [...layer.keyframes, {
            time,
            value: { x: project.width / 2, y: project.height / 2, scale: 1, rotation: 0 },
            easing: 'easeInOut',
          }].sort((a, b) => a.time - b.time)
        onUpdate({
          ...project,
          layers: project.layers.map((item) => item.id === layer.id ? { ...item, keyframes } : item),
          updatedAt: Date.now(),
        })
      }
    }
    setIsDragging(true);
  }, [project, pxPerSecond, onUpdate, onSelectLayer, onSeek]);

  const handleMouseMove = useCallback((e) => {
    if (!isDragging) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const time = Math.max(0, Math.min(project.duration, (x - 40) / pxPerSecond));
    onSeek?.(time)
  }, [isDragging, pxPerSecond, project.duration, onSeek]);

  const handleMouseUp = useCallback(() => {
    setIsDragging(false);
  }, []);

  return (
    <section className="animation-panel animation-timeline">
      <div className="animation-panel__heading animation-timeline__heading">
        <span>TIMELINE</span>
        <span>{project.duration}s <i>·</i> {project.fps} fps</span>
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
