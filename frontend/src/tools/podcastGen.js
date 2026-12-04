/**
 * `podcast_generate` — Create dynamic multi-speaker audio discussions & podcasts.
 * 
 * Supports two distinct vocal personas (Host & Co-host/Expert) using ElevenLabs
 * cloud studio voices or local Kokoro neural voices.
 * Takes a multi-speaker dialog script or topic overview and merges them into a
 * continuous, high-fidelity audio episode stored in the local media library.
 */

import { synthesizeElevenLabs, getElevenLabsApiKey, DEFAULT_ELEVENLABS_VOICE } from './elevenLabs'
import { synthesize, cleanForSpeech, VOICES, DEFAULT_VOICE, SAMPLE_RATE } from '../video/speech'
import { saveMedia, getSetting } from '../db'
import { encodeWav, encodeMp3 } from './textToAudio'

const DEFAULT_HOST_VOICE_ELEVEN = '21m00Tcm4TlvDq8ikWAM' // Rachel (Calm host)
const DEFAULT_GUEST_VOICE_ELEVEN = 'pNInz6obpgDQGcFmaJgB' // Adam (Smooth co-host)

const DEFAULT_HOST_VOICE_KOKORO = 'af_heart'
const DEFAULT_GUEST_VOICE_KOKORO = 'am_adam'

export const podcastGenerateTool = {
  schema: {
    description:
      'Generate a multi-speaker audio podcast / conversational overview (Host & Guest discussion) ' +
      'from a topic or script using studio ElevenLabs voices or on-device neural voices. ' +
      'Produces a complete playable and downloadable podcast audio file. ' +
      'ElevenLabs v3 supports emotion/style per speaker, voice cloning, and SSML.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Title or topic of the podcast episode' },
        dialogue: {
          type: 'array',
          description: 'Turn-by-turn conversational lines between speakers',
          items: {
            type: 'object',
            properties: {
              speaker: { type: 'string', enum: ['Host', 'Guest'], description: 'Speaker role: Host or Guest' },
              text: { type: 'string', description: 'Spoken line. Supports SSML when using ElevenLabs.' },
              // Per-line ElevenLabs v3 overrides
              voice_id: { type: 'string', description: 'ElevenLabs voice ID override for this line' },
              emotion: { type: 'string', description: 'Emotion hint (happy, sad, angry, calm, excited, whisper)' },
              stability: { type: 'number', minimum: 0, maximum: 1 },
              similarity_boost: { type: 'number', minimum: 0, maximum: 1 },
              style: { type: 'number', minimum: 0, maximum: 1 },
            },
            required: ['speaker', 'text'],
          },
        },
        engine: { type: 'string', enum: ['elevenlabs', 'kokoro', 'auto'], description: 'Speech engine preference' },
        // Global ElevenLabs v3 settings
        stability: { type: 'number', minimum: 0, maximum: 1, description: 'Global stability (default 0.5)' },
        similarity_boost: { type: 'number', minimum: 0, maximum: 1, description: 'Global similarity boost (default 0.75)' },
        style: { type: 'number', minimum: 0, maximum: 1, description: 'Global style exaggeration (default 0)' },
        use_speaker_boost: { type: 'boolean', description: 'Global speaker boost (default true)' },
        host_voice_id: { type: 'string', description: 'ElevenLabs voice ID for Host (overrides default)' },
        guest_voice_id: { type: 'string', description: 'ElevenLabs voice ID for Guest (overrides default)' },
        host_voice_clone_id: { type: 'string', description: 'ElevenLabs professional voice clone ID for Host' },
        guest_voice_clone_id: { type: 'string', description: 'ElevenLabs professional voice clone ID for Guest' },
        output_format: { type: 'string', enum: ['wav', 'mp3'], description: 'Output format (default mp3 for ElevenLabs, wav for Kokoro)' },
      },
      required: ['title', 'dialogue'],
    },
  },
  async execute({
    title,
    dialogue,
    engine = 'auto',
    stability = 0.5,
    similarity_boost = 0.75,
    style = 0,
    use_speaker_boost = true,
    host_voice_id,
    guest_voice_id,
    host_voice_clone_id,
    guest_voice_clone_id,
    output_format,
  }) {
    if (!Array.isArray(dialogue) || dialogue.length === 0) {
      return { success: false, error: 'Dialogue must be an array of speaker turns.' }
    }

    const elevenLabsKey = await getElevenLabsApiKey()
    const useEleven = (engine === 'elevenlabs' || (engine === 'auto' && elevenLabsKey)) && Boolean(elevenLabsKey)

    // ElevenLabs multi-speaker audio path
    if (useEleven) {
      try {
        const defaultHostVoice = (await getSetting('voice_elevenlabs_host_id')) || DEFAULT_HOST_VOICE_ELEVEN
        const defaultGuestVoice = (await getSetting('voice_elevenlabs_guest_id')) || DEFAULT_GUEST_VOICE_ELEVEN

        const audioBlobs = []
        for (const line of dialogue) {
          const cleanText = line.ssml === true
            ? String(line.text ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
            : cleanForSpeech(line.text)
          if (!cleanText) continue

          const isGuest = line.speaker?.toLowerCase() === 'guest'
          const voiceId = line.voice_id || (isGuest ? guest_voice_id || defaultGuestVoice : host_voice_id || defaultHostVoice)
          const voiceCloneId = isGuest ? guest_voice_clone_id : host_voice_clone_id

          const res = await synthesizeElevenLabs({
            text: cleanText,
            voiceId,
            apiKey: elevenLabsKey,
            stability: line.stability ?? stability,
            similarityBoost: line.similarity_boost ?? similarity_boost,
            style: line.style ?? style,
            useSpeakerBoost: use_speaker_boost,
            emotion: line.emotion,
            voiceCloneId,
            outputFormat: output_format,
            ssml: line.ssml === true,
          })
          if (res?.blob) audioBlobs.push(res.blob)
        }

        if (audioBlobs.length > 0) {
          // MP3 frames can be concatenated, but WAV files each contain a RIFF
          // header. Joining WAV blobs makes only the first turn playable.
          let mergedBlob
          let mime
          let ext
          if (output_format === 'wav') {
            const buffers = await Promise.all(audioBlobs.map(blob => blob.arrayBuffer()))
            const decoded = await Promise.all(buffers.map(async data => {
              const context = new (window.AudioContext || window.webkitAudioContext)()
              try {
                const audio = await context.decodeAudioData(data.slice(0))
                const channel = audio.getChannelData(0)
                return { channel: new Float32Array(channel), rate: audio.sampleRate }
              } finally { await context.close() }
            }))
            const rate = decoded[0].rate
            const resampled = decoded.map(({ channel, rate: sourceRate }) => {
              if (sourceRate === rate) return channel
              const length = Math.round(channel.length * rate / sourceRate)
              const out = new Float32Array(length)
              for (let i = 0; i < length; i++) out[i] = channel[Math.min(channel.length - 1, Math.round(i * sourceRate / rate))]
              return out
            })
            const gap = new Float32Array(Math.round(rate * 0.22))
            const total = resampled.reduce((n, part) => n + part.length, 0) + gap.length * Math.max(0, resampled.length - 1)
            const pcm = new Float32Array(total)
            let offset = 0
            resampled.forEach((part, i) => { pcm.set(part, offset); offset += part.length; if (i < resampled.length - 1) { pcm.set(gap, offset); offset += gap.length } })
            mergedBlob = encodeWav(pcm, rate)
            mime = 'audio/wav'; ext = 'wav'
          } else {
            mime = 'audio/mpeg'; ext = 'mp3'
            mergedBlob = new Blob(audioBlobs, { type: mime })
          }
          const filename = `podcast-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now()}.${ext}`
          let mediaId = null
          try { mediaId = await saveMedia({ blob: mergedBlob, mime, filename }) } catch {}

          return {
            success: true,
            tool: 'podcast_generate',
            title,
            engine: 'elevenlabs',
            media_id: mediaId,
            audio_url: URL.createObjectURL(mergedBlob),
            filename,
            mime,
            speaker_count: 2,
            turns: dialogue.length,
            bytes: mergedBlob.size,
            display: `Generated studio-quality ElevenLabs podcast: "${title}" with ${dialogue.length} conversational turns.`,
          }
        }
      } catch (e) {
        console.warn('ElevenLabs podcast generation error, falling back to Kokoro on-device:', e)
      }
    }

    // On-device Kokoro Fallback
    try {
      const hostVoice = DEFAULT_HOST_VOICE_KOKORO
      const guestVoice = DEFAULT_GUEST_VOICE_KOKORO
      let sampleRate = SAMPLE_RATE
      let hasPreviousLine = false
      const pcmParts = []

      for (let i = 0; i < dialogue.length; i++) {
        const line = dialogue[i]
        // SSML is an ElevenLabs-only format; local narration should still
        // produce speech from its text nodes when that cloud path is absent.
        const cleanText = line.ssml === true
          ? String(line.text ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
          : cleanForSpeech(line.text)
        if (!cleanText) continue
        const vId = line.speaker?.toLowerCase() === 'guest' ? guestVoice : hostVoice
        const { pcm, sampleRate: sr } = await synthesize(cleanText, { voice: vId })
        if (pcm?.length) {
          sampleRate = sr || sampleRate
          if (hasPreviousLine) pcmParts.push(new Float32Array(Math.round(sampleRate * 0.25)))
          pcmParts.push(pcm)
          hasPreviousLine = true
        }
      }

      if (!pcmParts.length) {
        return { success: false, error: 'Could not generate podcast audio clips.' }
      }

      const total = pcmParts.reduce((a, p) => a + p.length, 0)
      const merged = new Float32Array(total)
      let off = 0
      for (const p of pcmParts) { merged.set(p, off); off += p.length }

      const outFormat = output_format || 'wav'
      const blob = outFormat === 'mp3' ? await encodeMp3(merged, sampleRate) : encodeWav(merged, sampleRate)
      const ext = outFormat === 'mp3' ? 'mp3' : 'wav'
      const mime = outFormat === 'mp3' ? 'audio/mpeg' : 'audio/wav'
      const filename = `podcast-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now()}.${ext}`
      let mediaId = null
      try { mediaId = await saveMedia({ blob, mime, filename }) } catch {}

      return {
        success: true,
        tool: 'podcast_generate',
        title,
        engine: 'kokoro',
        media_id: mediaId,
        audio_url: URL.createObjectURL(blob),
        filename,
        mime,
        duration_sec: Number((merged.length / sampleRate).toFixed(1)),
        speaker_count: 2,
        turns: dialogue.length,
        bytes: blob.size,
        display: `Generated on-device podcast: "${title}" with ${dialogue.length} conversational turns.`,
      }
    } catch (e) {
      return { success: false, error: `Podcast generation failed: ${e?.message || e}` }
    }
  },
}
