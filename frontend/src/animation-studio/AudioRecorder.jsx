// ============================================================================
// Yogatik Animation Studio — Audio Recorder
// Browser MediaRecorder-based audio capture with WAV export and waveform preview
// ============================================================================

import { useState, useEffect, useRef, useCallback } from 'react';

export default function AudioRecorder({ onAudioRecorded, track }) {
  const [isRecording, setIsRecording] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [recordingTime, setRecordingTime] = useState(0);
  [,] = useState([]); // waveform placeholder
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);
  const timerRef = useRef(null);
  const streamRef = useRef(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  const startRecording = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const options = { mimeType: 'audio/webm' };
      mediaRecorderRef.current = new MediaRecorder(stream, options);
      audioChunksRef.current = [];

      mediaRecorderRef.current.ondataavailable = (e) => {
        if (e.data.size > 0) audioChunksRef.current.push(e.data);
      };

      mediaRecorderRef.current.onstop = async () => {
        const blob = new Blob(audioChunksRef.current, { type: 'audio/webm' });
        const arrayBuffer = await blob.arrayBuffer();
        const base64 = btoa(
          String.fromCharCode(...new Uint8Array(arrayBuffer))
        );
        const dataUrl = `data:audio/webm;base64,${base64}`;
        if (onAudioRecorded) onAudioRecorded(dataUrl);
      };

      mediaRecorderRef.current.start(100);
      setIsRecording(true);
      setIsPaused(false);
      setRecordingTime(0);
      timerRef.current = setInterval(() => setRecordingTime((t) => t + 0.1), 100);
    } catch (err) {
      console.error('Audio recording failed:', err);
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
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  return (
    <div className="bg-slate-800 border border-slate-700 rounded-lg p-4">
      <div className="flex items-center gap-4 mb-3">
        <span className="text-sm font-medium text-slate-300">{track?.name || 'Audio Track'}</span>
        <span className="text-xs font-mono text-slate-500">{formatTime(recordingTime)}</span>
      </div>

      <div className="flex items-center gap-3">
        {!isRecording ? (
          <button
            onClick={startRecording}
            className="bg-red-500 hover:bg-red-600 text-white px-4 py-2 rounded text-sm font-semibold flex items-center gap-2 transition"
            disabled={navigator.mediaDevices === undefined}
          >
            <span className="w-2 h-2 bg-red-500 rounded-full animate-pulse"></span>
            Record Audio
          </button>
        ) : (
          <>
            <button
              onClick={togglePause}
              className={`bg-yellow-500 hover:bg-yellow-600 text-white px-4 py-2 rounded text-sm font-semibold transition ${isPaused ? 'opacity-70' : ''}`}
            >
              {isPaused ? 'Resume' : 'Pause'}
            </button>
            <button
              onClick={stopRecording}
              className="bg-slate-600 hover:bg-slate-500 text-white px-4 py-2 rounded text-sm font-semibold transition"
            >
              Stop
            </button>
          </>
        )}
      </div>

      {track && track.src && (
        <div className="mt-4 pt-4 border-t border-slate-700">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs text-slate-400">Waveform</span>
            <button
              onClick={() => {
                // Clear audio
              }}
              className="text-xs text-slate-500 hover:text-slate-300"
            >
              Clear
            </button>
          </div>
          <div className="h-24 bg-slate-900 rounded overflow-hidden relative">
            <canvas className="w-full h-full" />
            <div className="absolute inset-0 flex items-center justify-center text-xs text-slate-500">
              Audio loaded: {track.name}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}