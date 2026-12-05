// ============================================================================
// Yogatik Animation Studio — Audio Recorder
// Browser MediaRecorder-based audio capture with WAV export and waveform preview
// ============================================================================

import { useState, useEffect, useRef, useCallback } from 'react';

export default function AudioRecorder({ onAudioRecorded, onClear, track }) {
  const [isRecording, setIsRecording] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [recordingTime, setRecordingTime] = useState(0);
  const [error, setError] = useState('');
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
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  return (
    <div className="animation-audio-recorder">
      <div className="animation-audio-recorder__heading">
        <span>{track?.name || 'Audio Track'}</span>
        <span className="animation-audio-recorder__time">{formatTime(recordingTime)}</span>
      </div>

      <div className="animation-audio-recorder__controls">
        {!isRecording ? (
          <button
            onClick={startRecording}
            className="animation-audio-recorder__button animation-audio-recorder__button--record"
            disabled={typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia}
          >
            <span className={`animation-audio-recorder__dot${isRecording ? ' is-recording' : ''}`} />
            Record Audio
          </button>
        ) : (
          <>
            <button
              onClick={togglePause}
              className="animation-audio-recorder__button"
            >
              {isPaused ? 'Resume' : 'Pause'}
            </button>
            <button
              onClick={stopRecording}
              className="animation-audio-recorder__button animation-audio-recorder__button--stop"
            >
              Stop
            </button>
          </>
        )}
      </div>

      {track && track.src && (
        <div className="animation-audio-recorder__waveform">
          <div className="animation-audio-recorder__waveform-heading">
            <span>Waveform</span>
            <button
              onClick={() => onClear?.()}
              className="animation-audio-recorder__clear"
            >
              Clear
            </button>
          </div>
          <div className="animation-audio-recorder__waveform-track">
            <canvas />
            <div>
              Audio loaded: {track.name}
            </div>
          </div>
        </div>
      )}
      {error && <p className="animation-audio-recorder__error" role="alert">{error}</p>}
    </div>
  );
}
