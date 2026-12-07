// ============================================================================
// Yogatik Animation Studio — Audio Recorder
// Browser MediaRecorder-based audio capture with WAV export and waveform preview
// ============================================================================

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Mic, Pause, Play, Square, Trash2 } from 'lucide-react';

export default function AudioRecorder({ onAudioRecorded, onClear, track }) {
  const [isRecording, setIsRecording] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [recordingTime, setRecordingTime] = useState(0);
  const [error, setError] = useState('');
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);
  const timerRef = useRef(null);
  const streamRef = useRef(null);
  const waveformCanvasRef = useRef(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  useEffect(() => {
    const canvas = waveformCanvasRef.current;
    if (!canvas || !track?.src) return undefined;
    let cancelled = false;

    const drawBars = (peaks) => {
      if (cancelled || !canvas) return;
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(180, Math.round(rect.width || 280));
      const height = Math.max(36, Math.round(rect.height || 44));
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const barCount = peaks.length;
      const gap = 2;
      const barWidth = Math.max(2, (width - gap * (barCount - 1)) / barCount);
      const midY = height / 2;
      const isLight = document.documentElement.getAttribute('data-theme') === 'light';
      ctx.fillStyle = isLight ? '#e04f18' : '#ff6b35';

      for (let i = 0; i < barCount; i += 1) {
        const amp = Math.max(0.1, Math.min(1, peaks[i]));
        const barH = Math.max(4, amp * (height - 10));
        const x = i * (barWidth + gap);
        ctx.globalAlpha = 0.45 + amp * 0.55;
        ctx.fillRect(x, midY - barH / 2, barWidth, barH);
      }
      ctx.globalAlpha = 1;
    };

    const fallbackPeaks = Array.from({ length: 42 }, (_, idx) => 0.25 + 0.55 * Math.abs(Math.sin(idx * 0.55) * Math.cos(idx * 0.23)));
    drawBars(fallbackPeaks);

    const AudioCtx = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
    if (AudioCtx && track.src.startsWith('data:')) {
      fetch(track.src)
        .then(res => res.arrayBuffer())
        .then(buf => {
          const audioCtx = new AudioCtx();
          return audioCtx.decodeAudioData(buf).finally(() => audioCtx.close().catch(() => {}));
        })
        .then((decoded) => {
          if (cancelled || !decoded) return;
          const data = decoded.getChannelData(0);
          const bins = 48;
          const step = Math.max(1, Math.floor(data.length / bins));
          const peaks = [];
          for (let i = 0; i < bins; i += 1) {
            let max = 0;
            const start = i * step;
            const end = Math.min(data.length, start + step);
            for (let j = start; j < end; j += 1) {
              const abs = Math.abs(data[j]);
              if (abs > max) max = abs;
            }
            peaks.push(max);
          }
          const peakMax = Math.max(0.05, ...peaks);
          drawBars(peaks.map(v => v / peakMax));
        })
        .catch(() => { /* keep fallback decorative waveform */ });
    }

    return () => { cancelled = true; };
  }, [track?.src]);

  const startRecording = useCallback(async () => {
    setError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const options = typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported('audio/webm')
        ? { mimeType: 'audio/webm' }
        : undefined;
      mediaRecorderRef.current = new MediaRecorder(stream, options);
      audioChunksRef.current = [];

      mediaRecorderRef.current.ondataavailable = (e) => {
        if (e.data.size > 0) audioChunksRef.current.push(e.data);
      };

      mediaRecorderRef.current.onstop = async () => {
        const recordedType = mediaRecorderRef.current?.mimeType || audioChunksRef.current[0]?.type || 'audio/webm';
        const blob = new Blob(audioChunksRef.current, { type: recordedType });
        const arrayBuffer = await blob.arrayBuffer();
        const bytes = new Uint8Array(arrayBuffer);
        let binary = '';
        for (let offset = 0; offset < bytes.length; offset += 0x8000) {
          binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
        }
        const base64 = btoa(binary);
        const dataUrl = `data:${blob.type || 'audio/webm'};base64,${base64}`;
        if (onAudioRecorded) onAudioRecorded(dataUrl);
      };

      mediaRecorderRef.current.start(100);
      setIsRecording(true);
      setIsPaused(false);
      setRecordingTime(0);
      timerRef.current = setInterval(() => setRecordingTime((t) => t + 0.1), 100);
    } catch (err) {
      console.error('Audio recording failed:', err);
      setError(err?.message || 'Microphone access could not be started.');
    }
  }, [onAudioRecorded]);

  const stopRecording = useCallback(() => {
    if (mediaRecorderRef.current && isRecording) {
      mediaRecorderRef.current.stop();
      streamRef.current?.getTracks().forEach((t) => t.stop());
    }
    setIsRecording(false);
    setIsPaused(false);
    if (timerRef.current) clearInterval(timerRef.current);
  }, [isRecording]);

  const togglePause = useCallback(() => {
    if (!isRecording) return;
    if (mediaRecorderRef.current.state === 'paused') {
      mediaRecorderRef.current.resume();
      setIsPaused(false);
    } else {
      mediaRecorderRef.current.pause();
      setIsPaused(true);
    }
  }, [isRecording]);

  const formatTime = (seconds) => {
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    const tenths = Math.floor((seconds % 1) * 10);
    return `${m}:${s.toString().padStart(2, '0')}.${tenths}`;
  };

  return (
    <div className="animation-audio-recorder">
      <div className="animation-audio-recorder__heading">
        <span className="animation-audio-recorder__title">
          <Mic size={13} />
          <span>{track?.name || 'Voice Recorder'}</span>
        </span>
        <span className={`animation-audio-recorder__time${isRecording && !isPaused ? ' is-live' : ''}`}>
          {isRecording && <span className="animation-audio-recorder__dot" />}
          {formatTime(recordingTime)}
        </span>
      </div>

      <div className="animation-audio-recorder__controls">
        {!isRecording ? (
          <button
            type="button"
            onClick={startRecording}
            className="animation-audio-recorder__button animation-audio-recorder__button--record"
            disabled={typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia}
          >
            <Mic size={13} />
            <span>Record Voice</span>
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={togglePause}
              className="animation-audio-recorder__button"
            >
              {isPaused ? <Play size={13} /> : <Pause size={13} />}
              <span>{isPaused ? 'Resume' : 'Pause'}</span>
            </button>
            <button
              type="button"
              onClick={stopRecording}
              className="animation-audio-recorder__button animation-audio-recorder__button--stop"
            >
              <Square size={12} fill="currentColor" />
              <span>Stop</span>
            </button>
          </>
        )}
      </div>

      {track && track.src && (
        <div className="animation-audio-recorder__waveform">
          <div className="animation-audio-recorder__waveform-heading">
            <span>Latest capture · {track.name}</span>
            <button
              type="button"
              onClick={() => onClear?.()}
              className="animation-audio-recorder__clear"
              title="Remove latest recording"
            >
              <Trash2 size={12} />
              <span>Clear</span>
            </button>
          </div>
          <div className="animation-audio-recorder__waveform-track">
            <canvas ref={waveformCanvasRef} />
          </div>
        </div>
      )}
      {error && <p className="animation-audio-recorder__error" role="alert">{error}</p>}
    </div>
  );
}
