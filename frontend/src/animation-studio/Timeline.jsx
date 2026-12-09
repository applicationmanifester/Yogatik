// ============================================================================
// Yogatik Animation Studio — Virtualized timeline for long-form projects
// ============================================================================

import React, { useState, useRef, useCallback, useEffect, useMemo } from 'react';
import { Diamond, Minus, Plus, ScanLine } from 'lucide-react';

const ROW_HEIGHT = 44;
const AUDIO_ROW_HEIGHT = 34;
const HEADER_HEIGHT = 36;
const LEFT_GUTTER = 148;
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 320;

function getTimelinePalette(canvas) {
  const host = canvas?.closest('.animation-studio') || document.documentElement;
  const styles = typeof window !== 'undefined' && host ? window.getComputedStyle(host) : null;
  const theme = document.documentElement.getAttribute('data-theme') || document.body.getAttribute('data-theme');
  const isLight = theme === 'light';
  const isContrast = theme === 'contrast';

  if (isContrast) {
    return {
      bg: '#000000',
      gutterBg: '#080808',
      headerBg: '#101010',
      rowAlt: '#0a0a0a',
      rowSelected: 'rgba(255, 255, 0, 0.14)',
      gridMajor: '#555555',
      gridMinor: '#2a2a2a',
      border: '#ffffff',
      text: '#ffffff',
      muted: '#e5e5e5',
      accent: '#ffff00',
      keyframeFill: '#ffff00',
      keyframeActive: '#00ffff',
      keyframeStroke: '#000000',
      audioTint: '#38bdf8',
      fontSans: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      fontMono: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    };
  }

  if (isLight) {
    return {
      bg: '#f8fafc',
      gutterBg: '#f1f5f9',
      headerBg: '#eef2f7',
      rowAlt: '#f3f6fb',
      rowSelected: 'rgba(224, 79, 24, 0.08)',
      gridMajor: '#cbd5e1',
      gridMinor: '#e2e8f0',
      border: '#cbd5e1',
      text: '#0f172a',
      muted: '#64748b',
      accent: styles?.getPropertyValue('--as-accent')?.trim() || '#e04f18',
      keyframeFill: '#ffffff',
      keyframeActive: '#e04f18',
      keyframeStroke: '#0f172a',
      audioTint: '#0d9488',
      fontSans: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      fontMono: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    };
  }

  return {
    bg: '#0a0f1c',
    gutterBg: '#101728',
    headerBg: '#131c31',
    rowAlt: '#0d1424',
    rowSelected: 'rgba(255, 107, 53, 0.11)',
    gridMajor: 'rgba(148, 163, 184, 0.22)',
    gridMinor: 'rgba(148, 163, 184, 0.09)',
    border: 'rgba(148, 163, 184, 0.2)',
    text: '#e8edf7',
    muted: '#8b9bb4',
    accent: styles?.getPropertyValue('--as-accent')?.trim() || '#ff6b35',
    keyframeFill: '#f8fafc',
    keyframeActive: '#ff6b35',
    keyframeStroke: '#0a0f1c',
    audioTint: '#2dd4bf',
    fontSans: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    fontMono: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  };
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  if (w <= 0 || h <= 0) return;
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

export default function Timeline({ project, onUpdate, selectedLayerIds, onSelectLayer, currentTime = 0, onSeek, onAddKeyframeAtPlayhead }) {
  const [isDragging, setIsDragging] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [viewportWidth, setViewportWidth] = useState(800);
  const [themeRevision, setThemeRevision] = useState(0);
  const [timelineSnap, setTimelineSnap] = useState(true);
  const [hoverTime, setHoverTime] = useState(null);
  const [dragKf, setDragKf] = useState(null); // { layerIndex, kfIndex, startTime, startX }
  const containerRef = useRef(null);
  const canvasRef = useRef(null);
  const overviewRef = useRef(null);
  const pendingClickRef = useRef(null);
  const pxPerSecond = zoom;
  const audioTracks = useMemo(() => project.audioTracks || [], [project.audioTracks]);
  const totalLayerHeight = Math.max(ROW_HEIGHT, project.layers.length * ROW_HEIGHT);
  const totalAudioHeight = audioTracks.length * AUDIO_ROW_HEIGHT;
  const contentWidth = Math.max(viewportWidth, Math.ceil(project.duration * pxPerSecond + LEFT_GUTTER + 32));
  const contentHeight = Math.max(HEADER_HEIGHT + ROW_HEIGHT, HEADER_HEIGHT + totalLayerHeight + totalAudioHeight);

  const drawTimeline = useCallback(() => {
    const canvas = canvasRef.current;
    const scroller = containerRef.current;
    if (!canvas || !scroller) return;

    const palette = getTimelinePalette(canvas);
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const width = Math.max(1, scroller.clientWidth);
    const height = Math.max(HEADER_HEIGHT + ROW_HEIGHT, contentHeight);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const left = scroller.scrollLeft;
    const right = left + width;

    // Base surface
    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, width, height);

    // Alternating rows + selection highlight across track area
    project.layers.forEach((layer, index) => {
      const y = HEADER_HEIGHT + index * ROW_HEIGHT;
      if (selectedLayerIds?.includes(layer.id)) {
        ctx.fillStyle = palette.rowSelected;
        ctx.fillRect(LEFT_GUTTER, y, width - LEFT_GUTTER, ROW_HEIGHT);
      } else if (index % 2 === 1) {
        ctx.fillStyle = palette.rowAlt;
        ctx.fillRect(LEFT_GUTTER, y, width - LEFT_GUTTER, ROW_HEIGHT);
      }
      ctx.strokeStyle = palette.gridMinor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, y + ROW_HEIGHT - 0.5);
      ctx.lineTo(width, y + ROW_HEIGHT - 0.5);
      ctx.stroke();
    });

    audioTracks.forEach((track, idx) => {
      const y = HEADER_HEIGHT + totalLayerHeight + idx * AUDIO_ROW_HEIGHT;
      ctx.fillStyle = idx % 2 === 0 ? palette.rowAlt : palette.bg;
      ctx.fillRect(LEFT_GUTTER, y, width - LEFT_GUTTER, AUDIO_ROW_HEIGHT);
      ctx.strokeStyle = palette.gridMinor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, y + AUDIO_ROW_HEIGHT - 0.5);
      ctx.lineTo(width, y + AUDIO_ROW_HEIGHT - 0.5);
      ctx.stroke();
    });

    // Ruler header background
    ctx.fillStyle = palette.headerBg;
    ctx.fillRect(0, 0, width, HEADER_HEIGHT);
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, HEADER_HEIGHT - 0.5);
    ctx.lineTo(width, HEADER_HEIGHT - 0.5);
    ctx.stroke();

    // Vertical time ticks & ruler labels
    const labelStep = Math.max(1, Math.ceil(64 / pxPerSecond));
    const firstSecond = Math.max(0, Math.floor((left - LEFT_GUTTER) / pxPerSecond / labelStep) * labelStep);
    const lastSecond = Math.min(project.duration, Math.ceil((right - LEFT_GUTTER) / pxPerSecond));
    const minorDivisions = pxPerSecond >= 80 ? 4 : pxPerSecond >= 35 ? 2 : 1;

    ctx.font = `600 10.5px ${palette.fontMono}`;
    ctx.textAlign = 'center';
    for (let second = firstSecond; second <= lastSecond; second += labelStep) {
      const x = second * pxPerSecond + LEFT_GUTTER - left;
      if (x >= LEFT_GUTTER - 2) {
        // Major tick in ruler
        ctx.strokeStyle = palette.gridMajor;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x + 0.5, HEADER_HEIGHT - 10);
        ctx.lineTo(x + 0.5, height);
        ctx.stroke();

        ctx.fillStyle = palette.muted;
        ctx.fillText(formatRuler(second), Math.max(LEFT_GUTTER + 14, x), 16);
      }

      if (minorDivisions > 1 && second < project.duration) {
        for (let sub = 1; sub < minorDivisions; sub += 1) {
          const subTime = second + (labelStep * sub) / minorDivisions;
          if (subTime > project.duration) break;
          const sx = subTime * pxPerSecond + LEFT_GUTTER - left;
          if (sx < LEFT_GUTTER) continue;
          ctx.strokeStyle = palette.gridMinor;
          ctx.beginPath();
          ctx.moveTo(sx + 0.5, HEADER_HEIGHT - 5);
          ctx.lineTo(sx + 0.5, height);
          ctx.stroke();
        }
      }
    }

    // Track bars & keyframes
    project.layers.forEach((layer, index) => {
      const y = HEADER_HEIGHT + index * ROW_HEIGHT;
      const start = Number(layer.startTime) || 0;
      const end = Number.isFinite(Number(layer.endTime)) ? Number(layer.endTime) : project.duration;
      const barStart = start * pxPerSecond + LEFT_GUTTER - left;
      const barEnd = end * pxPerSecond + LEFT_GUTTER - left;

      if (barEnd >= LEFT_GUTTER && barStart <= width) {
        const clampedStart = Math.max(LEFT_GUTTER + 2, barStart);
        const clampedEnd = Math.min(width - 2, barEnd);
        const barW = Math.max(4, clampedEnd - clampedStart);
        const barColor = layer.color || '#ff6b35';

        ctx.save();
        ctx.globalAlpha = layer.visible ? (selectedLayerIds?.includes(layer.id) ? 0.34 : 0.22) : 0.09;
        ctx.fillStyle = barColor;
        drawRoundedRect(ctx, clampedStart, y + 7, barW, ROW_HEIGHT - 14, 6);
        ctx.fill();
        ctx.globalAlpha = layer.visible ? 0.72 : 0.28;
        ctx.strokeStyle = barColor;
        ctx.lineWidth = selectedLayerIds?.includes(layer.id) ? 1.5 : 1;
        ctx.stroke();
        ctx.restore();
      }

      layer.keyframes.forEach((kf, kfi) => {
        const x = kf.time * pxPerSecond + LEFT_GUTTER - left;
        if (x < LEFT_GUTTER - 8 || x > width + 8) return;
        const cy = y + ROW_HEIGHT / 2;
        const isAtPlayhead = Math.abs(kf.time - currentTime) < 0.08;
        const isDragged = dragKf.current && dragKf.current.layerIndex === index && dragKf.current.kfIndex === kfi;
        const size = isDragged ? 8 : (isAtPlayhead ? 6 : 5);

        ctx.save();
        ctx.translate(x, cy);
        ctx.rotate(Math.PI / 4);
        ctx.fillStyle = isDragged ? '#ffffff' : (isAtPlayhead || selectedLayerIds?.includes(layer.id) ? palette.keyframeActive : palette.keyframeFill);
        ctx.fillRect(-size, -size, size * 2, size * 2);
        ctx.strokeStyle = isDragged ? palette.accent : palette.keyframeStroke;
        ctx.lineWidth = isDragged ? 2 : 1.6;
        ctx.strokeRect(-size, -size, size * 2, size * 2);
        ctx.restore();
      });
    });

    // Audio track lane bars + waveforms
    audioTracks.forEach((track, idx) => {
      const y = HEADER_HEIGHT + totalLayerHeight + idx * AUDIO_ROW_HEIGHT;
      const start = Math.max(0, Number(track.startTime) || 0);
      const end = track.loop ? project.duration : Math.min(project.duration, start + Math.max(1.5, Math.min(12, project.duration - start)));
      const barStart = start * pxPerSecond + LEFT_GUTTER - left;
      const barEnd = end * pxPerSecond + LEFT_GUTTER - left;
      if (barEnd >= LEFT_GUTTER && barStart <= width) {
        const clampedStart = Math.max(LEFT_GUTTER + 2, barStart);
        const clampedEnd = Math.min(width - 2, barEnd);
        const barW = Math.max(6, clampedEnd - clampedStart);
        ctx.save();
        ctx.globalAlpha = 0.22;
        ctx.fillStyle = palette.audioTint;
        drawRoundedRect(ctx, clampedStart, y + 6, barW, AUDIO_ROW_HEIGHT - 12, 5);
        ctx.fill();
        ctx.globalAlpha = 0.7;
        ctx.strokeStyle = palette.audioTint;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();

        // Waveform: deterministic pseudo-random peaks seeded by track id + duration
        const seed = (track.id || 'audio') + String(track.startTime || 0);
        let s = 0;
        for (let i = 0; i < seed.length; i++) { s = ((s << 5) - s + seed.charCodeAt(i)) | 0; }
        const rng = () => { s = ((s * 1103515245) + 12345) | 0; return (s >>> 16) / 65536; };
        const samples = Math.max(2, Math.floor(barW / 3));
        ctx.save();
        ctx.beginPath();
        ctx.strokeStyle = palette.audioTint;
        ctx.globalAlpha = 0.55;
        ctx.lineWidth = 1.2;
        const midY = y + AUDIO_ROW_HEIGHT / 2;
        const amp = AUDIO_ROW_HEIGHT / 3;
        for (let i = 0; i <= samples; i++) {
          const x = clampedStart + (i / samples) * barW;
          const v = (rng() * 2 - 1) * amp;
          if (i === 0) ctx.moveTo(x, midY + v);
          else ctx.lineTo(x, midY + v);
        }
        ctx.stroke();
        ctx.restore();
      }
    });

    // Sticky Left Gutter (drawn over horizontal track content so names never collide!)
    ctx.fillStyle = palette.gutterBg;
    ctx.fillRect(0, HEADER_HEIGHT, LEFT_GUTTER, height - HEADER_HEIGHT);
    ctx.fillStyle = palette.headerBg;
    ctx.fillRect(0, 0, LEFT_GUTTER, HEADER_HEIGHT);

    // Gutter label
    ctx.fillStyle = palette.muted;
    ctx.font = `700 10px ${palette.fontSans}`;
    ctx.textAlign = 'left';
    ctx.fillText('TRACKS', 12, HEADER_HEIGHT / 2 + 4);

    // Gutter border
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(LEFT_GUTTER - 0.5, 0);
    ctx.lineTo(LEFT_GUTTER - 0.5, height);
    ctx.stroke();

    // Layer labels inside gutter
    project.layers.forEach((layer, index) => {
      const y = HEADER_HEIGHT + index * ROW_HEIGHT;
      if (selectedLayerIds?.includes(layer.id)) {
        ctx.fillStyle = palette.rowSelected;
        ctx.fillRect(0, y, LEFT_GUTTER - 1, ROW_HEIGHT - 1);
      }
      // Color swatch dot
      ctx.fillStyle = layer.color || '#ff6b35';
      ctx.globalAlpha = layer.visible ? 1 : 0.35;
      drawRoundedRect(ctx, 12, y + ROW_HEIGHT / 2 - 5, 10, 10, 3);
      ctx.fill();
      ctx.globalAlpha = 1;

      // Layer name
      ctx.fillStyle = layer.locked ? palette.muted : layer.visible ? palette.text : palette.muted;
      ctx.font = `${selectedLayerIds?.includes(layer.id) ? '650' : '500'} 12px ${palette.fontSans}`;
      ctx.textAlign = 'left';
      ctx.fillText(layer.name || 'Layer', 28, y + ROW_HEIGHT / 2 + 4, LEFT_GUTTER - 62);

      // Keyframe count badge
      ctx.fillStyle = palette.muted;
      ctx.font = `600 10px ${palette.fontMono}`;
      ctx.textAlign = 'right';
      ctx.fillText(`${layer.keyframes.length}k`, LEFT_GUTTER - 10, y + ROW_HEIGHT / 2 + 4);

      ctx.strokeStyle = palette.gridMinor;
      ctx.beginPath();
      ctx.moveTo(0, y + ROW_HEIGHT - 0.5);
      ctx.lineTo(LEFT_GUTTER, y + ROW_HEIGHT - 0.5);
      ctx.stroke();
    });

    // Audio track labels inside gutter
    audioTracks.forEach((track, idx) => {
      const y = HEADER_HEIGHT + totalLayerHeight + idx * AUDIO_ROW_HEIGHT;
      ctx.fillStyle = palette.audioTint;
      drawRoundedRect(ctx, 12, y + AUDIO_ROW_HEIGHT / 2 - 4, 8, 8, 2);
      ctx.fill();

      ctx.fillStyle = palette.muted;
      ctx.font = `500 11px ${palette.fontSans}`;
      ctx.textAlign = 'left';
      ctx.fillText(track.name || 'Audio', 26, y + AUDIO_ROW_HEIGHT / 2 + 4, LEFT_GUTTER - 36);

      ctx.strokeStyle = palette.gridMinor;
      ctx.beginPath();
      ctx.moveTo(0, y + AUDIO_ROW_HEIGHT - 0.5);
      ctx.lineTo(LEFT_GUTTER, y + AUDIO_ROW_HEIGHT - 0.5);
      ctx.stroke();
    });

    // Playhead line + cap
    const playheadX = currentTime * pxPerSecond + LEFT_GUTTER - left;
    if (playheadX >= LEFT_GUTTER - 1 && playheadX <= width + 6) {
      ctx.save();
      ctx.strokeStyle = palette.accent;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(playheadX, HEADER_HEIGHT - 4);
      ctx.lineTo(playheadX, height);
      ctx.stroke();

      // Scrubber cap in ruler
      ctx.fillStyle = palette.accent;
      ctx.beginPath();
      ctx.moveTo(playheadX - 6, 4);
      ctx.lineTo(playheadX + 6, 4);
      ctx.lineTo(playheadX + 6, 12);
      ctx.lineTo(playheadX, 19);
      ctx.lineTo(playheadX - 6, 12);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // Hover time tooltip on ruler
    if (hoverTime !== null) {
      const tooltipX = hoverTime * pxPerSecond + LEFT_GUTTER - left;
      if (tooltipX >= LEFT_GUTTER && tooltipX <= width) {
        const label = formatRuler(hoverTime);
        ctx.font = `600 11px ${palette.fontMono}`;
        const metrics = ctx.measureText(label);
        const tw = metrics.width + 12;
        const tx = Math.min(Math.max(tooltipX - tw / 2, LEFT_GUTTER + 4), width - tw - 4);
        ctx.fillStyle = palette.accent;
        ctx.fillRect(tx, 2, tw, 20);
        ctx.fillStyle = '#000000';
        ctx.fillText(label, tx + 6, 17);
      }
    }
  }, [audioTracks, contentHeight, currentTime, project, pxPerSecond, selectedLayerIds, totalLayerHeight, hoverTime]);

  const drawOverview = useCallback(() => {
    const canvas = overviewRef.current;
    if (!canvas) return;
    const width = Math.max(1, canvas.clientWidth);
    canvas.width = Math.round(width * (window.devicePixelRatio || 1));
    canvas.style.width = `${width}px`;
    canvas.style.height = '48px';
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const palette = getTimelinePalette(canvas);

    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, width, 48);

    // Full-duration track bars (compressed)
    const scale = width / Math.max(1, project.duration);
    project.layers.forEach((layer, index) => {
      const start = Number(layer.startTime) || 0;
      const end = Number.isFinite(Number(layer.endTime)) ? Number(layer.endTime) : project.duration;
      const x = start * scale;
      const w = Math.max(1, (end - start) * scale);
      const y = 8 + index * 10;
      if (y + 6 > 44) return;
      ctx.fillStyle = layer.color || '#ff6b35';
      ctx.globalAlpha = layer.visible ? 0.6 : 0.15;
      ctx.fillRect(x, y, w, 6);
    });
    ctx.globalAlpha = 1;

    // Current time marker
    const cx = currentTime * scale;
    ctx.strokeStyle = palette.accent;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx, 4);
    ctx.lineTo(cx, 44);
    ctx.stroke();

    // Viewport indicator box
    const vw = Math.max(40, viewportWidth * scale);
    const vx = scrollLeft * scale;
    const boxW = Math.min(vw, width - vx);
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(vx, 4, boxW, 40);
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.fillRect(vx, 4, boxW, 40);

    // Border
    ctx.strokeStyle = palette.border;
    ctx.strokeRect(0, 0, width, 48);
  }, [project, currentTime, scrollLeft, viewportWidth]);

  useEffect(() => { drawTimeline(); }, [drawTimeline, scrollLeft, viewportWidth, themeRevision]);

  useEffect(() => { drawOverview(); }, [drawOverview, scrollLeft, viewportWidth, themeRevision, project, currentTime]);

  useEffect(() => {
    const observer = new MutationObserver(() => setThemeRevision(v => v + 1));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const node = containerRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      setViewportWidth(node.clientWidth || 800);
      drawTimeline();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [drawTimeline]);

  const getTimeAt = useCallback((clientX) => {
    const rect = containerRef.current.getBoundingClientRect();
    const x = clientX - rect.left + containerRef.current.scrollLeft;
    return Math.max(0, Math.min(project.duration, (x - LEFT_GUTTER) / pxPerSecond));
  }, [project.duration, pxPerSecond]);

  const snapKeyframeTime = useCallback((time) => {
    const snapped = timelineSnap ? Math.round(time * 4) / 4 : time;
    return Math.max(0, Math.min(project.duration, snapped));
  }, [project.duration, timelineSnap]);

  const handleMouseDown = useCallback((event) => {
    const rect = canvasRef.current.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    pendingClickRef.current = { clientX: event.clientX, clientY: event.clientY, x, y };

    // Detect keyframe drag start on a layer row
    if (y > HEADER_HEIGHT && y <= HEADER_HEIGHT + totalLayerHeight && x >= LEFT_GUTTER) {
      const layerIndex = Math.floor((y - HEADER_HEIGHT) / ROW_HEIGHT);
      const layer = project.layers[layerIndex];
      if (layer) {
        const clickedKf = layer.keyframes.findIndex(kf => {
          const kfX = kf.time * pxPerSecond + LEFT_GUTTER - containerRef.current.scrollLeft;
          return Math.abs(kfX - x) <= 8;
        });
        if (clickedKf >= 0) {
          setDragKf({ layerIndex, kfIndex: clickedKf, startTime: layer.keyframes[clickedKf].time, startX: x });
          setIsDragging(false);
          return;
        }
      }
      onSeek?.(getTimeAt(event.clientX));
      setIsDragging(true);
    } else if (y > HEADER_HEIGHT && y <= HEADER_HEIGHT + totalLayerHeight) {
      const layerIndex = Math.floor((y - HEADER_HEIGHT) / ROW_HEIGHT);
      const layer = project.layers[layerIndex];
      if (layer) onSelectLayer(layer.id, event.ctrlKey || event.metaKey);
    }
  }, [getTimeAt, onSeek, onSelectLayer, project.layers, totalLayerHeight, pxPerSecond, HEADER_HEIGHT, ROW_HEIGHT, LEFT_GUTTER]);

  const handleMouseMove = useCallback((event) => {
    if (isDragging) onSeek?.(getTimeAt(event.clientX));
    if (dragKf) {
      const rect = canvasRef.current.getBoundingClientRect();
      const x = event.clientX - rect.left + containerRef.current.scrollLeft;
      const time = Math.max(0, Math.min(project.duration, (x - LEFT_GUTTER) / pxPerSecond));
      const snapped = snapKeyframeTime(time);
      const kf = project.layers[dragKf.layerIndex].keyframes[dragKf.kfIndex];
      if (Math.abs(snapped - kf.time) > 0.001) {
        const next = [...project.layers[dragKf.layerIndex].keyframes];
        next[dragKf.kfIndex] = { ...kf, time: snapped };
        onUpdate({
          ...project,
          layers: project.layers.map((l, i) =>
            i === dragKf.layerIndex ? { ...l, keyframes: next.sort((a, b) => a.time - b.time) } : l
          ),
          updatedAt: Date.now(),
        });
      }
      return;
    }
    const rect = canvasRef.current.getBoundingClientRect();
    const x = event.clientX - rect.left + containerRef.current.scrollLeft;
    if (x >= LEFT_GUTTER) {
      setHoverTime(Math.max(0, Math.min(project.duration, (x - LEFT_GUTTER) / pxPerSecond)));
    } else {
      setHoverTime(null);
    }
  }, [getTimeAt, isDragging, onSeek, dragKf, project, pxPerSecond, snapKeyframeTime, onUpdate, LEFT_GUTTER]);

  const handleMouseUp = useCallback((event) => {
    const start = pendingClickRef.current;
    pendingClickRef.current = null;
    const point = event?.changedTouches?.[0] || event;
    if (
      start &&
      point &&
      Math.hypot(point.clientX - start.clientX, point.clientY - start.clientY) < 5 &&
      start.y > HEADER_HEIGHT &&
      start.y <= HEADER_HEIGHT + totalLayerHeight &&
      start.x >= LEFT_GUTTER
    ) {
      const layerIndex = Math.floor((start.y - HEADER_HEIGHT) / ROW_HEIGHT);
      const layer = project.layers[layerIndex];
      if (layer) {
        onSelectLayer(layer.id, event.ctrlKey || event.metaKey);
        const time = snapKeyframeTime(getTimeAt(start.clientX));
        const existingIdx = layer.keyframes.findIndex(kf => Math.abs(kf.time - time) < Math.max(0.01, 6 / pxPerSecond));
        const keyframes = existingIdx >= 0
          ? layer.keyframes.filter((_, index) => index !== existingIdx)
          : [...layer.keyframes, { time, value: { x: project.width / 2, y: project.height / 2, scale: 1, rotation: 0 }, easing: 'easeInOut' }].sort((a, b) => a.time - b.time);
        onUpdate({ ...project, layers: project.layers.map(item => item.id === layer.id ? { ...item, keyframes } : item), updatedAt: Date.now() });
      }
    }
    setIsDragging(false);
    setDragKf(null);
  }, [getTimeAt, onUpdate, onSelectLayer, project, pxPerSecond, totalLayerHeight, snapKeyframeTime]);

  return (
    <section className="animation-panel animation-timeline">
      <div className="animation-panel__heading animation-timeline__heading">
        <span className="animation-timeline__title">
          TIMELINE
          <span className="animation-timeline__badge">{formatRuler(project.duration)} <i>·</i> {project.fps} fps</span>
          <span className="animation-timeline__hint">Click row to add/remove keyframe · Drag ruler to scrub</span>
        </span>
        <div className="animation-timeline__tools" aria-label="Timeline zoom controls">
          {onAddKeyframeAtPlayhead && (
            <button type="button" className="animation-timeline__kf-btn" onClick={onAddKeyframeAtPlayhead} title="Add keyframe at playhead for selected layer" disabled={!selectedLayerIds?.length}>
              <Diamond size={12} /> <span>Keyframe</span>
            </button>
          )}
          <button type="button" onClick={() => setZoom(value => Math.max(MIN_ZOOM, value / 1.25))} title="Zoom out" aria-label="Zoom out timeline" disabled={zoom <= MIN_ZOOM}><Minus size={14} /></button>
          <span>{zoom >= 1 ? `${Math.round(zoom)} px/s` : `${zoom.toFixed(1)} px/s`}</span>
          <button type="button" onClick={() => setZoom(value => Math.min(MAX_ZOOM, value * 1.25))} title="Zoom in" aria-label="Zoom in timeline" disabled={zoom >= MAX_ZOOM}><Plus size={14} /></button>
          <button type="button" onClick={() => {
            const available = Math.max(1, (containerRef.current?.clientWidth || 800) - LEFT_GUTTER - 24);
            setZoom(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, available / Math.max(1, project.duration))));
          }} title="Fit the full project" aria-label="Fit timeline to project"><ScanLine size={14} /></button>
          <button type="button" className={`animation-timeline__snap-toggle${timelineSnap ? ' is-active' : ''}`} onClick={() => setTimelineSnap(!timelineSnap)} title="Snap dragged or newly added keyframes to 0.25 second intervals" aria-pressed={timelineSnap}>
            <span>Snap</span>
          </button>
        </div>
      </div>

        {/* Overview ruler: full-duration preview with viewport indicator */}
        <canvas
          ref={overviewRef}
          className="animation-timeline__overview"
          width={Math.max(1, viewportWidth)}
          height={48}
          style={{ width: '100%', height: 48 }}
          onMouseDown={event => {
            const rect = overviewRef.current.getBoundingClientRect();
            const x = event.clientX - rect.left;
            const time = Math.max(0, Math.min(project.duration, (x / viewportWidth) * project.duration));
            onSeek?.(time);
          }}
          title="Click to jump to a position in the full project"
        />
        <div className="animation-timeline__scroller" ref={containerRef} onScroll={event => setScrollLeft(event.currentTarget.scrollLeft)}
        onMouseDown={handleMouseDown} onMouseMove={handleMouseMove} onMouseUp={handleMouseUp} onMouseLeave={() => { setHoverTime(null); setDragKf(null); }}
        onTouchStart={event => handleMouseDown(event.touches[0])} onTouchMove={event => { if (isDragging || dragKf.current) handleMouseMove(event.touches[0]); }} onTouchEnd={handleMouseUp}>
        <div className="animation-timeline__surface" style={{ width: contentWidth, height: contentHeight }}>
          <canvas ref={canvasRef} className="animation-timeline__canvas" />
        </div>
      </div>
    </section>
  );
}

function formatRuler(value) {
  const seconds = Math.floor(Math.max(0, value));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}` : `${minutes}:${String(remainder).padStart(2, '0')}`;
}
