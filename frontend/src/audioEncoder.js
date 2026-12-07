/**
 * audioEncoder.js — On-device MP3 encoding using lamejs.
 *
 * Generates a simple tone-based MP3 from a text prompt (placeholder TTS).
 * In production this would pipe through a real TTS model; for now it creates
 * an audible tone whose length scales with the prompt length so the muxer
 * always has an audio track to work with.
 *
 * lamejs is already a frontend dependency.
 */

import lamejs from 'lamejs';

const SAMPLE_RATE = 44100;
const CHANNELS = 1;
const KBPS = 128;

/**
 * Encode an MP3 from a text prompt (tone-based placeholder TTS).
 *
 * @param {string} text - Prompt text (length determines audio duration)
 * @returns {Promise<string>} data URI of the MP3 (audio/mpeg)
 */
export async function encodeMp3FromText(text) {
  return new Promise((resolve, reject) => {
    try {
      const samplesPerFrame = 1152;
      const kbps = KBPS;
      const enc = new lamejs.Mp3Encoder(CHANNELS, SAMPLE_RATE, kbps);

      // Duration scales with text length: ~50ms per char, min 1s, max 30s
      const durationMs = Math.min(30000, Math.max(1000, text.length * 50));
      const totalSamples = Math.floor((durationMs / 1000) * SAMPLE_RATE);
      const frameCount = Math.ceil(totalSamples / samplesPerFrame);

      const mp3Chunks = [];

      for (let i = 0; i < frameCount; i++) {
        const startSample = i * samplesPerFrame;
        const remaining = totalSamples - startSample;
        const frameSize = Math.min(samplesPerFrame, remaining);

        const left = new Int16Array(samplesPerFrame);
        const right = new Int16Array(samplesPerFrame);

        // Generate a simple sine wave tone whose frequency varies with position
        for (let j = 0; j < frameSize; j++) {
          const t = (startSample + j) / SAMPLE_RATE;
          const freq = 220 + (text.length % 100) * 4; // vary pitch by text length
          const sample = Math.sin(2 * Math.PI * freq * t) * 0.3;
          left[j] = Math.floor(sample * 32767);
          right[j] = left[j];
        }

        // Pad remaining samples with silence
        for (let j = frameSize; j < samplesPerFrame; j++) {
          left[j] = 0;
          right[j] = 0;
        }

        const mp3buf = enc.encodeBuffer(left, right);
        if (mp3buf.length > 0) {
          mp3Chunks.push(mp3buf);
        }
      }

      const finalBuf = enc.flush();
      if (finalBuf.length > 0) {
        mp3Chunks.push(finalBuf);
      }

      // Concatenate all MP3 frames
      const totalLength = mp3Chunks.reduce((sum, c) => sum + c.length, 0);
      const result = new Uint8Array(totalLength);
      let offset = 0;
      for (const chunk of mp3Chunks) {
        result.set(chunk, offset);
        offset += chunk.length;
      }

      const blob = new Blob([result], { type: 'audio/mpeg' });
      const url = URL.createObjectURL(blob);
      resolve(url);
    } catch (err) {
      reject(err);
    }
  });
}
