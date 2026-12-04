/**
 * Provider-neutral, face-to-face Live session for hosted and on-device models.
 *
 * Speech recognition -> the normal agent (tools and all) -> speech synthesis,
 * with a camera frame attached when the model can see AND the question is about
 * what is in front of the user. It runs on the provider and model selected for
 * this chat, using the same Yogatik-owned call lifecycle for each provider.
 *
 * Exposes the Live session interface consumed by the call UI.
 */

/**
 * @typedef {Object} CascadeEvent
 * @property {'ready'|'camera'|'screen'|'level'|'speaking'|'thinking'|'transcript'|'tools'|'toolResult'|'artifact'|'voice'|'provider'|'reconnecting'|'error'|'ended'|'interrupted'|'status'|'watched'|'looked'|'muted'} type
 * @property {MediaStream} [stream]
 * @property {number} [value]
 * @property {string} [role]
 * @property {string} [text]
 * @property {string[]} [names]
 * @property {string} [name]
 * @property {any} [result]
 * @property {any} [artifact]
 * @property {string} [engine]
 * @property {string} [provider]
 * @property {string} [model]
 * @property {string} [message]
 * @property {number} [attempt]
 * @property {number} [frames]
 * @property {string} [via]
 * @property {boolean} [active]
 * @property {string} [who]
 */

/**
 * @typedef {Object} CascadeSession
 * @property {Function} start
 * @property {Function} stop
 * @property {Function} enableCamera
 * @property {Function} enableScreenShare
 * @property {Function} sendText
 * @property {Function} watch
 * @property {Function} setMuted
 * @property {Function} isMuted
 * @property {Function} grabFrame
 * @property {boolean} cameraOn
 * @property {boolean} screenOn
 */

/**
 * @param {Object} o
 * @param {string} o.provider
 * @param {string} o.apiKey
 * @param {string} o.model
 * @param {string} [o.persona]
 * @param {string[]} [o.disabledTools]
 * @param {boolean} [o.modelCanSee]
 * @param {boolean} [o.camera]
 * @param {string} [o.voice]
 * @param {string} [o.voiceEngine]
 * @param {string} [o.lang]
 * @param {number} [o.rate]
 * @param {Object[]} [o.fallbacks]
 * @param {Function} o.onEvent     (CascadeEvent) => void
 */

import { runAgent, isRealtimeOrSearchQuery } from '../agent'
import { assessResponse } from '../responseWatchdog'
import { logWatchdogEvent } from '../errorLog'
import { getToolMode, setToolMode } from '../api'
import { splitReasoning } from '../reasoning'
import { createCamera, createScreenCapture, formatScreenShareError, switchCamera as switchCameraTrack } from './video'
import { pickFiller } from './fillers'
import { sharpestFrame } from './capture'   // [live-capture]
import * as metrics from './metrics'
import { cameraGuard, resolveCameraAction } from './guard'
import { END_REASON } from './metrics'
import { enumerate, nextCamera, loadPreferredDevices, savePreferredDevices } from './devices'
import { createSpeaker, defaultLang } from './voice'
import {
  setSharedVisualSource, clearSharedVisualSource,
  isVisualQuestion, needsMotion, captureProfile, describeWithoutModel,
  getSharedObjectMemory,
} from '../vision/source'
import { resolveReference, formatSpatialContext } from '../vision/sessionObjectMemory'
import { isSyntacticallyComplete } from './latencyOptimizer'
import { matchReflex, streamReflex, classifyLiveQuery } from './reflexEngine'
import { analyzeVoiceProsody, summarizeVoiceEmotion, createAdaptiveNoiseGate } from './audioProsody'
import { webSearchTool } from '../tools/webSearch'
import { summariseToolResults } from '../toolSummary'
import { cleanForSpeech } from '../video/speech'
// [live-step] Step-by-step mode state machine (Horizon-2 item 8).
import {
  extractPlan, recognizeStepCommand, createPlanState, dispatchStep,
  buildStepPrompt, stepLabel, MAX_STEPS,
} from './stepMode'
// [live-memory] Session object memory for "the one on the left" references.
import {
  recordDetections,
} from '../vision/sessionObjectMemory'

// ─── Adaptive Tool Gating (ATG) ────────────────────────────────────────────
// The #1 latency killer in Live mode: sending 18+ tool schemas (~32k tokens)
// with EVERY utterance forces providers to evaluate all tools before emitting
// the first token — 3-8 seconds of silence for "hi" or "how are you". ATG
// classifies the utterance BEFORE calling runAgent: simple conversational
// turns skip tools entirely (200-400ms TTFT), while action-requiring queries
// get the full tool suite.
//
// FALSE NEGATIVE (misses a tool need) → model answers without tools but can
// say "I'll need to search for that" and the next turn will have tools.
// FALSE POSITIVE (sends tools unnecessarily) → same latency as before, no harm.
// The bias is toward SPEED: default is no-tools unless keywords are detected.

const TOOL_KEYWORDS = /\b(search|find|look up|browse|google|weather|forecast|temperature|image|photo|picture|generate|create|make|build|draw|paint|design|code|run|execute|script|program|file|document|write|read|save|download|export|pdf|ppt|powerpoint|presentation|slides?|spreadsheet|csv|excel|word doc|video|audio|music|song|record|translate|convert|calculate|compute|solve|chart|graph|diagram|plot|map|directions|navigate|stock|price|crypto|bitcoin|news|latest|recent|trending|today|current|score|match|game|schedule|flight|booking|hotel|restaurant|recipe|cook|timer|alarm|remind|summary|summarize|analyze|compare|review|debug|fix|test|deploy|install|terminal|shell|pip|npm|scan|screenshot|ocr|read this|what does this say|describe this|identify|recognize|detect|background|worker|swarm|task|subagent|sub-agent|autonomous|delegate|offload)\b/i
const TOOL_ACTION_PHRASES = /\b(show me|tell me about|what('s| is) the (latest|current|price|weather|score|news)|how (much|many|long|far|tall|big|old)|who (won|is the current|is leading)|where (is|can I)|when (did|will|is)|can you (search|find|make|create|generate|build|draw|write|run|execute|calculate|translate|spawn|delegate))/i
// Explicit web-search triggers (from agent.js isRealtimeOrSearchQuery)
const WEB_TRIGGERS = /\b(2024|2025|2026|released|launched|announced|breaking|trending|stock price|crypto price|exchange rate|election|live score|match score)\b/i

/**
 * Does this utterance require the full tool suite, or is it pure conversation?
 *
 * Returns true  → send tools, web search, the works (tool-requiring query)
 * Returns false → skip tools for instant streaming (conversational turn)
 */
export function utteranceNeedsTools(text = '') {
  const t = String(text).trim()
  if (!t || t.length < 2) return false
  // Very short utterances (< 4 words, no tool keywords) are almost always
  // conversational: "hi", "yes", "tell me more", "that's cool"
  const wordCount = t.split(/\s+/).length
  if (wordCount <= 3 && !TOOL_KEYWORDS.test(t) && !TOOL_ACTION_PHRASES.test(t)) return false
  // Check for explicit tool/action keywords
  if (TOOL_KEYWORDS.test(t)) return true
  if (TOOL_ACTION_PHRASES.test(t)) return true
  if (WEB_TRIGGERS.test(t)) return true
  // Check if the query specifically requires current/realtime data or search
  if (isRealtimeOrSearchQuery(t)) return true
  return false
}

const SENTENCE = /([.!?…]+["')\]]*\s+|\n{2,})/
// The first thing said should leave the mouth as early as possible; a clause is
// enough to start on and saves ~400ms versus waiting for a full sentence.
const CLAUSE = /([,;:]\s+|[.!?…]+\s+|\n)/

export function speechRecognitionAvailable() {
  return typeof window !== 'undefined' &&
    !!(window.SpeechRecognition || window.webkitSpeechRecognition)
}

const MAX_HISTORY_TURNS = 6   // Ultra-lean context window for sub-second TTFT in live voice
const MIN_BARGE_CHARS = 6      // Shorter than this is usually echo or a cough
const ECHO_TAIL_MS = 800      // Keep filtering echo this long after speech ends
const BARGE_IN_SENSITIVITY = 0      // 0 = trigger on any non‑empty heard text while speaking

/** Loose overlap test: is `heard` just the synthesiser being picked up again? */
export function isEcho(heard, spoken) {
  if (!heard || !spoken) return false
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()
  const h = norm(heard)
  const s = norm(spoken)
  if (!h) return false
  if (s.includes(h)) return true
  const words = h.split(' ').filter(w => w.length > 2)
  if (!words.length) return false
  const hits = words.filter(w => s.includes(w)).length
  return hits / words.length > 0.6
}

// ─── Adaptive endpointing ──────────────────────────────────────────────────
// Chrome sits on isFinal ~1s, so we commit on a silence timer instead. A longer,
// complete-sounding utterance can commit sooner; a short fragment waits a touch
// longer in case the speaker is only pausing. Cuts perceived latency vs a fixed
// 700ms without chopping people off mid-thought.
export const CONTINUATION_CONNECTORS = /\b(and|or|but|because|so|if|that|which|where|when|with|to|then|like|although|plus|as well as|such as|for example|including|meaning)\s*$/i

/**
 * Are these two the SAME thing said once, rather than two utterances?
 *
 * Chrome normalises between the interim result and the final one — it adds a
 * full stop, capitalises the first word, sometimes swaps a homophone. So the
 * endpoint timer commits "hi hello" and the final arrives as "Hi hello.", and
 * a strict equality check lets the duplicate straight through. Compare on
 * letters and digits only.
 */
export function sameUtterance(a = '', b = '') {
  const norm = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  const x = norm(a)
  const y = norm(b)
  if (!x || !y) return false
  if (x === y) return true
  // The final is often the interim plus a word the speaker trailed off on.
  return x.startsWith(y) || y.startsWith(x)
}

export const INCOMPLETE_STARTERS = /^(?:tell me about|what is|how do|how to|who is|where is|can you|could you|explain|search for|find me|look up|show me|give me|what are|why does|why do)\b/i

export function endpointDelay(text = '') {
  const t = String(text).trim()
  if (/[.!?]$/.test(t)) return 110
  // Semantic continuation gating: If user paused on a connective word or incomplete starter, give them more time
  if (CONTINUATION_CONNECTORS.test(t)) return 480
  const words = t ? t.split(/\s+/).length : 0
  if (words < 6 && INCOMPLETE_STARTERS.test(t)) return 480
  if (words >= 8) return 160
  if (words >= 4) return 230
  return 300
}

// ─── Hands-free voice commands ─────────────────────────────────────────────
const LANG_MAP = {
  english: 'en-US', spanish: 'es-ES', french: 'fr-FR', german: 'de-DE',
  italian: 'it-IT', portuguese: 'pt-BR', hindi: 'hi-IN', japanese: 'ja-JP',
  korean: 'ko-KR', chinese: 'zh-CN', mandarin: 'zh-CN', arabic: 'ar-SA',
  russian: 'ru-RU', dutch: 'nl-NL', telugu: 'te-IN', tamil: 'ta-IN',
}

/**
 * Recognise a spoken control command from a WHOLE utterance (anchored, so
 * "stop the car" is content, "stop" is a command). Returns null for normal
 * speech. Commands are handled locally and never sent to the model.
 */
export function parseVoiceCommand(text = '') {
  const t = String(text).trim().toLowerCase().replace(/[.!?,]+$/, '')
  if (!t) return null
  if (/^(stop|stop talking|be quiet|quiet|shut up|cancel|never ?mind)$/.test(t)) return { type: 'stop' }
  if (/^(pause|mute)$/.test(t)) return { type: 'pause' }
  if (/^(resume|unmute|continue|keep going|go ahead)$/.test(t)) return { type: 'resume' }
  if (/^(repeat|repeat that|say that again|come again|what did you say|pardon)$/.test(t)) return { type: 'repeat' }
  if (/^(speak (faster|quicker)|talk faster|faster)$/.test(t)) return { type: 'rate', delta: 0.15 }
  if (/^(speak (slower|more slowly)|talk slower|slow down|slower)$/.test(t)) return { type: 'rate', delta: -0.15 }
  const modeMatch = t.match(/^(?:switch\s+(?:to\s+)?|use\s+|enable\s+)?(answer|thinking|discussion)\s+mode$/)
  if (modeMatch) return { type: 'liveMode', mode: modeMatch[1] }
  const lang = t.match(/^(?:speak|talk|switch|respond|reply)\s+(?:in\s+|to\s+)?(\w+)$/)
  if (lang && LANG_MAP[lang[1]]) return { type: 'language', lang: LANG_MAP[lang[1]], name: lang[1] }
  return null
}

/**
 * Wake-word gate. With no wake word set, everything passes. With one set, an
 * utterance must begin with it; the wake word is stripped and the remainder
 * returned. (Control commands bypass this so "stop" always works.)
 */
export function stripWakeWord(text = '', wake = '') {
  const t = String(text).trim()
  if (!wake) return { matched: true, rest: t }
  const w = String(wake).trim().toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`^\\s*${w}[\\s,!.:-]*`, 'i')
  if (re.test(t)) return { matched: true, rest: t.replace(re, '').trim() }
  return { matched: false, rest: t }
}

/**
 * VAD-ish noise gate for FINAL results. Web Speech reports a confidence on
 * finals; drop a short, low-confidence final (usually TV / background chatter).
 * Chrome often reports confidence 0 for continuous finals, so 0 is treated as
 * "unknown" and never rejected — only a real, low positive score is.
 */
/** Consecutive `network` failures before we stop trusting the cloud recogniser. */
export const NETWORK_FAILS_BEFORE_LOCAL = 2

/**
 * What to do about a Web Speech error.
 *
 * `network` was treated as transient and retried with backoff forever. It is
 * not transient on a desktop install: Web Speech streams audio to Google to
 * transcribe it, so a machine that is offline — or an Ollama-only setup that
 * never expected to need the internet — fails every single time, re-emitting
 * the same toast. After a couple of those, switch to on-device Whisper, which
 * is the whole point of the offline promise.
 *
 * @returns {'fatal'|'ignore'|'retry'|'fallback'}
 */
export function classifySpeechError(code, consecutiveNetworkFails = 0) {
  if (code === 'not-allowed' || code === 'service-not-allowed') return 'fatal'
  if (code === 'no-speech' || code === 'aborted') return 'ignore'
  if (code === 'network' || code === 'service-not-available') {
    return consecutiveNetworkFails + 1 >= NETWORK_FAILS_BEFORE_LOCAL ? 'fallback' : 'retry'
  }
  return 'retry'
}

export function shouldRejectNoise(text = '', confidence = 0) {
  const t = String(text).trim()
  if (t.length < 2) return true
  const words = t.split(/\s+/).length
  if (confidence > 0 && confidence < 0.35 && words <= 2) return true
  return false
}

/** Trim history to the last N turns, keeping the window aligned to a user turn. */
export function trimHistoryPairs(history = [], maxTurns = MAX_HISTORY_TURNS) {
  const h = history.slice()
  while (h.length > maxTurns) {
    h.shift()
    if (h.length && h[0].role === 'assistant') h.shift()
  }
  return h
}

export function createCascadeSession({
  provider, apiKey, model, persona = null, disabledTools = [],
  modelCanSee = false, camera = false, voice = null, voiceEngine = 'system',
  lang = defaultLang(), rate = 1.05,
  conversationId = null, projectId = null,
  // 'auto'  — describe/attach a frame only when the user asks about the view (or
  //           auto-scan noticed a change). 'always' — every turn while a source
  //           is live (any model sees continuously). 'off' — never.
  visionMode = 'auto',
  liveMode: initialLiveMode = 'answer',
  // Hands-free: require this phrase to start a spoken turn (null = always on).
  wakeWord = null,
  // Handle spoken control words (stop / pause / repeat / faster / language…).
  voiceCommands = true,
  // Providers to fall back to when this one dies mid-call, from getLiveConfig.
  fallbacks = [],
  speakerMuted = false,
  onEvent = () => {},
}) {
  let liveMode = ['answer', 'thinking', 'discussion'].includes(initialLiveMode) ? initialLiveMode : 'answer'
  // The active provider can change mid-call: a 429 five minutes into a
  // conversation should not end it.
  let active = { provider, apiKey, model, modelCanSee }
  const chain = [active, ...fallbacks]
  let chainIndex = 0

  let recog = null
  let networkFails = 0
  let localRecognizer = null

  /**
   * Web Speech could not reach its cloud service. Hand the microphone to
   * on-device Whisper and carry on — same handleUtterance, so commands, the
   * wake word, the echo guard and the turn queue all behave identically.
   */
  async function startLocalRecognition(deviceId = loadPreferredDevices().micId, { manual = false } = {}) {
    if (localRecognizer || closed) return !!localRecognizer
    try { recog?.abort?.() } catch { /* already dead */ }
    // Roadmap sequencing: Whisper stays the FALLBACK, not the default — but
    // every handover is counted so the default-vs-fallback call has data.
    if (!manual) metrics.recordSttWhisperFallback()
    emit({ type: 'status', message: manual
      ? 'Switching to on-device speech for the selected microphone…'
      : 'Speech service unreachable — switching to on-device speech.' })
    try {
      const opts = {
        lang,
        deviceId,
        exactDevice: manual,
        isSpeaking: () => !speakerMuted && (speaking || (Date.now() - speechEndedAt) < ECHO_TAIL_MS),
        isMuted: () => muted,
        onStatus: (message) => emit({ type: 'status', message }),
        onSpeechStart: () => {
          // AudioWorklet VAD can stop playback immediately; waiting for the
          // local transcript would make interruption feel laggy.
          if (!muted && !speakerMuted && speaking) interrupt(false)
        },
        onFinal: (text, meta) => {
          // Muted and echo handling mirror the Web Speech path; without the echo
          // guard the assistant transcribes its own voice and answers itself.
          // Check against segment end time (before Whisper latency) so slow
          // on-device transcription doesn't outlast ECHO_TAIL_MS.
          if (muted || closed) return
          const checkAt = meta?.endedAt || Date.now()
          const inEchoWindow = !speakerMuted && (Boolean(meta?.duringSpeech) || speaking || (checkAt - speechEndedAt) < ECHO_TAIL_MS)
          if (inEchoWindow && isEcho(text, spokenAloud)) return
          if (!speakerMuted && speaking) {
            if (text.trim().length < MIN_BARGE_CHARS) return
            interrupt(false)
          }
          handleUtterance(text, 1)
        },
        onError: (err) => {
          metrics.recordSttWhisperFail()
          emit({ type: 'error', message: `On-device speech: ${err.message}` })
        },
      }
      const { createRealtimeAudioTransport } = await import('./realtimeAudioTransport')
      try {
        localRecognizer = await createRealtimeAudioTransport(opts)
      } catch (err) {
        // Older browsers may have MediaRecorder but no AudioWorklet. Preserve
        // local recognition there, while supported browsers use Yogatik PCM.
        if (/AudioWorklet|low-latency microphone processing/i.test(String(err?.message || err))) {
          const { createLocalRecognizer } = await import('./localSTT')
          localRecognizer = await createLocalRecognizer(opts)
          emit({ type: 'status', message: 'Using compatible on-device speech capture.' })
        } else throw err
      }
      return true
    } catch (err) {
      localRecognizer = null
      metrics.recordSttWhisperFail()
      emit({
        type: 'error',
        message: manual
          ? 'Could not start on-device speech with that microphone. Choose another microphone or keep using the current one.'
          : 'Speech recognition is unavailable: the speech service could not be reached and on-device speech failed to start. You can still type in the transcript panel.',
      })
      void err
      return false
    }
  }
  let cam = null
  let screen = null
  let closed = false
  let muted = false
  // End reason for this session — recorded by metrics so we know whether
  // sessions die of user intent vs socket failure vs blind-model refusal.
  let endReason = null
  // AI VOICE OUTPUT, separate from `muted` (which gates the MIC). Nothing in
  // this file could turn the assistant's speaking off without also turning
  // off listening — a user who wants to read captions in a quiet room, or
  // who is on a slow/expensive TTS path and just wants text, had no control
  // for it (the composer's Volume2 icon was imported and never wired to
  // anything). `speak()` is the one choke point every spoken clause already
  // passes through, so muting output costs nothing extra to synthesize.
  // speakerMuted comes from config param; use it directly
  let speaking = false
  let thinking = false
  let abort = null
  let restartDelay = 0
  let recogFatal = false
  let forceLocalRecognition = false
  let speechEndedAt = 0   // when the synthesiser last stopped (echo-tail guard)
  let clearPendingSpeech = () => {}
  let lastReply = ''      // for the "repeat that" voice command
  const history = []

  // [live-step] Step-by-step mode state machine.
  let planState = null   // { index, total } — null when no plan is active
  let planSteps = []     // the extracted step text, for plan-aware prompts

  const emit = (e) => { if (!closed) onEvent(e) }

  // ─── Output: speak as clauses complete, not after the whole reply ───
  let spoken = ''        // text already queued to the synthesiser
  let buffer = ''
  let spokenAloud = ''   // rolling record of what the speakers emitted (echo guard)
  let firstChunk = true

  let micMonitorStream = null
  let micAudioCtx = null
  let micAnalyser = null
  let micLevelTimer = null

  const prosodyWindow = []
  const noiseGate = createAdaptiveNoiseGate()
  let bargeStreak = 0

  async function startMicMonitor() {
    if (micMonitorStream || closed || typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) return
    try {
      const micId = loadPreferredDevices().micId
      const audioConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
        ...(micId ? { deviceId: { ideal: micId } } : {}),
      }
      try {
        micMonitorStream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints })
      } catch {
        micMonitorStream = await navigator.mediaDevices.getUserMedia({ audio: true })
      }
      const AC = window.AudioContext || window.webkitAudioContext
      if (!AC) return
      micAudioCtx = new AC()
      const src = micAudioCtx.createMediaStreamSource(micMonitorStream)
      micAnalyser = micAudioCtx.createAnalyser()
      micAnalyser.fftSize = 1024
      src.connect(micAnalyser)
      const data = new Uint8Array(micAnalyser.frequencyBinCount)
      const timeDomain = typeof micAnalyser.getFloatTimeDomainData === 'function'
        ? new Float32Array(micAnalyser.fftSize)
        : null

      micLevelTimer = setInterval(() => {
        if (closed || muted || !micAnalyser) {
          bargeStreak = 0
          if (!speaking && !muted) emit({ type: 'level', who: 'user', value: 0 })
          return
        }
        // Instant acoustic VAD barge-in while AI is speaking (~150ms sustained voice)
        if (speaking) {
          if (!speakerMuted && timeDomain) {
            micAnalyser.getFloatTimeDomainData(timeDomain)
            const p = analyzeVoiceProsody(timeDomain, micAudioCtx.sampleRate || 16000)
            const gate = noiseGate.update(p.rms, false)
            if (p.speechActive && p.rms > Math.max(0.065, gate.threshold * 2.2)) {
              bargeStreak++
              if (bargeStreak >= 2) {
                bargeStreak = 0
                metrics.markBargeIn(true)
                interrupt(false)
              }
            } else {
              bargeStreak = 0
            }
          }
          return
        }
        bargeStreak = 0
        micAnalyser.getByteFrequencyData(data)
        let sum = 0
        for (let i = 0; i < data.length; i++) sum += data[i]
        const avg = sum / (data.length * 255)
        if (avg > 0.02) {
          emit({ type: 'level', who: 'user', value: Math.min(1, avg * 3.2) })
          if (timeDomain) {
            micAnalyser.getFloatTimeDomainData(timeDomain)
            const p = analyzeVoiceProsody(timeDomain, micAudioCtx.sampleRate || 16000)
            const gate = noiseGate.update(p.rms, p.speechActive)
            if (p.speechActive && gate.isAboveGate) {
              prosodyWindow.push(p)
              if (prosodyWindow.length > 12) prosodyWindow.shift()
            }
          }
        } else {
          if (timeDomain) {
            micAnalyser.getFloatTimeDomainData(timeDomain)
            let sq = 0
            for (let i = 0; i < timeDomain.length; i++) sq += timeDomain[i] * timeDomain[i]
            noiseGate.update(Math.sqrt(sq / timeDomain.length), false)
          }
          emit({ type: 'level', who: 'user', value: 0 })
        }
      }, 75)
    } catch {
      // Audio capture permission prompt dismissed or unavailable
    }
  }

  function stopMicMonitor() {
    if (micLevelTimer) { clearInterval(micLevelTimer); micLevelTimer = null }
    try {
      micMonitorStream?.getTracks()?.forEach(t => t.stop())
    } catch {}
    micMonitorStream = null
    try {
      micAudioCtx?.close()?.catch(() => {})
    } catch {}
    micAudioCtx = null
    micAnalyser = null
  }

  const speaker = createSpeaker({
    engine: voiceEngine, voice, lang, rate,
    onStart: () => { speaking = true; emit({ type: 'speaking', value: true }) },
    onEnd: () => { speaking = false; speechEndedAt = Date.now(); emit({ type: 'speaking', value: false }); emit({ type: 'level', who: 'assistant', value: 0 }) },
    onEngine: (e) => emit({ type: 'voice', engine: e }),
    onLevel: (l) => emit({ type: 'level', who: 'assistant', value: l }),
  })

  const speak = (text) => {
    const cleaned = cleanForSpeech(text)
    if (!cleaned) return
    // AI voice output is off: the reply still streams as text/captions (the
    // caller renders those from the same content independently of this
    // function), it just never reaches the synthesiser — no TTS request, no
    // audio, no latency spent on either. spokenAloud is intentionally NOT
    // updated here: nothing is about to play, so there is nothing for the
    // echo guard to filter.
    if (speakerMuted) return
    // Recorded before playback: the echo guard needs to know what the room is
    // about to hear, not what it finished hearing.
    spokenAloud = `${spokenAloud} ${cleaned}`.slice(-400)
    speaker.speak(cleaned)
  }

  // Remembers the last spoken filler across turns so the same line is not used
  // twice in a row; `announced` is reset at the start of every turn.
  const filler = { announced: false, last: '' }

  const flushSentences = (final = false) => {
    if (speakerMuted) {
      spoken = buffer
      if (final) firstChunk = true
      return
    }
    let rest = buffer.slice(spoken.length)
    if (final) {
      if (rest.trim()) { speak(rest); spoken = buffer }
      firstChunk = true
      return
    }
    // Break the opening chunk at the first clause; everything after it at
    // sentence boundaries, which sounds far more natural.
    const re = firstChunk ? CLAUSE : SENTENCE
    let m
    while ((m = re.exec(rest))) {
      const end = m.index + m[0].length
      speak(rest.slice(0, end))
      spoken += rest.slice(0, end)
      rest = rest.slice(end)
      firstChunk = false
    }

    // Early start optimization: Sub-Sentence Phonic Micro-Bursting
    // If opening phrase has no punctuation yet but has reached 2 words, dispatch at word boundary
    // so the user hears voice output within ~80-120ms.
    if (firstChunk && rest.trim()) {
      const words = rest.trim().split(/\s+/)
      if (words.length >= 2 && rest.trim().length >= 6) {
        let count = 0
        let cutIdx = -1
        for (let i = 0; i < rest.length; i++) {
          if (/\s/.test(rest[i]) && (i === 0 || !/\s/.test(rest[i - 1]))) {
            count++
            if (count >= 1 && (count === 2 || words.length === 2)) {
              cutIdx = i + 1
              break
            }
          }
        }
        if (cutIdx > 0) {
          const chunk = rest.slice(0, cutIdx)
          speak(chunk)
          spoken += chunk
          firstChunk = false
        }
      }
    }
  }

  /** Barge-in, done by hand or speech: kill the voice and abandon the generation. */
  const interrupt = async (userExplicit = false) => {
    // 1. Immediately drop any pending turn queued behind the current one
    queued = null
    activeTurnText = ''
    buffer = ''
    spoken = ''

    // 2. Clear speech recognition timers and buffers so next query is immediately processed
    clearPendingSpeech()

    // 3. Stop synthesis first - wait for it to complete
    const stoppedSpeech = speaker.cancel()

    // 4. Abort in-flight LLM/tool execution
    if (abort) {
      try { abort.abort() } catch { /* ignore */ }
      abort = null
    }
    await stoppedSpeech

    speaking = false
    thinking = false

    // 5. Reset echo audio window so user speech isn't treated as echo
    speechEndedAt = userExplicit ? 0 : Date.now()
    spokenAloud = ''

    emit({ type: 'interrupted' })
    emit({ type: 'speaking', value: false })
    emit({ type: 'thinking', value: false })
    if (userExplicit) {
      emit({ type: 'status', text: '⏹️ Stopped' })
    }
  }

  // ─── Speculative Turn Coordination (Horizon 2 Item 7) ───
  let activeSpeculative = null

  function cancelSpeculativeTurn() {
    if (activeSpeculative) {
      activeSpeculative.abort()
      activeSpeculative = null
    }
  }

  function startSpeculativeTurn(text) {
    if (closed || muted || thinking || speaking || turnLock || activeSpeculative) return null
    const specText = text.trim()
    if (!specText) return null

    const controller = new AbortController()
    let isPromoted = false
    let resolveTurn = null
    const turnCompletionPromise = new Promise(res => { resolveTurn = res })

    const specObj = {
      text: specText,
      controller,
      startTime: Date.now(),
      onPromote: null,
      abort: () => {
        if (!isPromoted) {
          try { controller.abort() } catch {}
        }
      },
      promote: (committedText) => {
        if (isPromoted) return
        isPromoted = true
        activeSpeculative = null
        turnLock = turnCompletionPromise
        activeTurnText = committedText
        specObj.onPromote?.(committedText)
      },
    }

    activeSpeculative = specObj

    respondTo(specText, 0, {
      speculative: true,
      specObj,
      signal: controller.signal,
      abortController: controller,
      onFinish: () => {
        resolveTurn?.()
        if (isPromoted) {
          turnLock = null
          activeTurnText = ''
        }
      },
    }).catch(() => {
      resolveTurn?.()
    })

    return specObj
  }

  // ─── Turn queue ───
  // Two finals can land while a turn is in flight (long answers, tool rounds).
  // Without this the session runs two agents at once and talks over itself.
  let turnLock = null
  let queued = null
  let activeTurnText = ''

  function enqueue(text) {
    if (!text.trim()) return
    const t = text.trim()
    if (turnLock) {
      const normActive = activeTurnText.toLowerCase()
      const normNew = t.toLowerCase()
      // If incoming text is an extension or completion of the currently running turn
      // (e.g. user paused mid-sentence, then finished) and voice playback has not started yet:
      // abort the premature turn and restart with the complete text.
      if (normNew.startsWith(normActive) && abort && !spoken) {
        abort.abort()
        abort = null
        queued = t
        return
      }
      // If it is the exact same or already contained, ignore duplicate
      if (normActive === normNew || normActive.startsWith(normNew)) return
      queued = queued ? (queued.toLowerCase().includes(normNew) ? queued : `${queued} ${t}`) : t
      return
    }
    turnLock = (async () => {
      try {
        activeTurnText = t
        await respondTo(t)
        while (queued && !closed) {
          const next = queued
          queued = null
          activeTurnText = next
          await respondTo(next)
        }
      } finally {
        turnLock = null
        activeTurnText = ''
      }
    })()
  }

  // ─── Spoken control commands + wake word + noise gate ───
  function handleCommand(cmd) {
    switch (cmd.type) {
      case 'stop': interrupt(true); return
      case 'pause': muted = true; localRecognizer?.setMuted?.(true); interrupt(true); emit({ type: 'muted', value: true }); return
      case 'resume': muted = false; localRecognizer?.setMuted?.(false); emit({ type: 'muted', value: false }); return
      case 'repeat':
        if (lastReply) { emit({ type: 'status', text: 'Repeating…' }); speak(lastReply) }
        return
      case 'rate':
        rate = Math.max(0.6, Math.min(1.6, Math.round((rate + cmd.delta) * 100) / 100))
        speaker.configure({ rate })
        emit({ type: 'status', text: `Speaking ${cmd.delta > 0 ? 'faster' : 'slower'}` })
        return
      case 'language':
        lang = cmd.lang
        speaker.configure({ lang })
        if (recog) { try { recog.lang = lang } catch { /* mid-restart */ } }
        emit({ type: 'status', text: `Switching to ${cmd.name}` })
        return
      case 'liveMode':
        if (['answer', 'thinking', 'discussion'].includes(cmd.mode)) {
          liveMode = cmd.mode
          emit({ type: 'liveMode', value: liveMode })
          emit({ type: 'status', text: `Mode: ${liveMode}` })
        }
        return
      default:
    }
  }

  /**
   * Dispatch a recognized step command through the state machine.
   * Emits a status event and speaks the machine's spoken feedback.
   */
  function handleStepCommand(cmd) {
    if (!stepPlanState) return
    const event = dispatchStep(stepPlanState, cmd)
    emit({
      type: 'status',
      text: `Step ${stepPlanState.index + 1} of ${stepPlanState.total} — ${event.action}`,
    })
    if (event.action === 'complete') {
      emit({ type: 'status', text: 'Plan complete! What would you like to do next?' })
      stepPlanState = null
      stepPlanText = ''
    }
    speak(event.spoken || '')
  }

  /**
   * Capture a plan extracted from a model reply so subsequent turns carry
   * the current step in their system prompt and user utterances can drive
   * next/done/back/repeat/remaining locally.
   */
  function setStepPlan(steps) {
    if (!steps || steps.length < 2) return
    stepPlanState = createPlanState({ steps })
    stepPlanText = buildStepPrompt({ steps }, stepPlanState.index)
    emit({
      type: 'status',
      text: `Plan loaded — ${steps.length} steps. Say "next" to begin.`,
    })
    speak(`I've got a ${steps.length}-step plan for you. Say "next" when you're ready to begin.`)
  }

  /**
   * Route one recognised utterance: control commands first (always work), then
   * the wake-word gate for content, then the noise gate, then to the agent.
   */
  function handleUtterance(raw, confidence = 0) {
    const text = String(raw || '').trim()
    if (!text) return

    // [live-step] Intercept step commands when a plan is active — never send
    // "next" / "done" / "back" / "repeat" / "remaining" to the model.
    if (planState) {
      const stepCmd = recognizeStepCommand(text)
      if (stepCmd) {
        const result = dispatchStep(planState, stepCmd)
        emit({ type: 'step', ...result, step: planSteps[result.index] || null })
        if (result.action === 'complete') {
          planState = null
          planSteps = []
          speak(`All ${result.total} steps complete. Great job!`)
        } else if (result.action === 'advance' || result.action === 'back') {
          speak(`Step ${stepLabel(result.index + 1, result.total)}: ${planSteps[result.index]}`)
        } else if (result.action === 'repeat') {
          speak(`Step ${stepLabel(result.index + 1, result.total)}: ${planSteps[result.index]}`)
        } else if (result.action === 'remaining') {
          const left = result.total - result.index
          speak(`${left} steps left. You're on ${stepLabel(result.index + 1, result.total)}.`)
        }
        return
      }
      // Out-of-plan speech flows to the model with plan-aware context.
    }
    if (voiceCommands) {
      const cmd = parseVoiceCommand(text)
      if (cmd) { handleCommand(cmd); return }
    }
    if (wakeWord) {
      const { matched, rest } = stripWakeWord(text, wakeWord)
      if (!matched || !rest) return
      if (shouldRejectNoise(rest, confidence)) return
      enqueue(rest)
      return
    }
    if (shouldRejectNoise(text, confidence)) return
    enqueue(text)
  }

  // Auto-scan: the newest frame in which something actually changed, waiting to
  // be attached to the next turn. One frame, only when the scene moved — that
  // is the difference between "keeps up" and "burns 1.1k tokens a second".
  let watched = null

  function watch() {
    const src = screen || cam
    // force=false: an unchanged room returns null and costs nothing.
    const b64 = src?.grab(false, captureProfile(''))
    if (b64) { watched = b64; emit({ type: 'watched' }) }
  }

  /** Handle adaptive frame callback: store changed frame for auto-scan or continuous vision */
  function handleVisionFrame(b64) {
    if (!b64) return
    if (visionMode === 'always') {
      watched = b64
      emit({ type: 'watched' })
    } else if (visionMode === 'auto') {
      // For auto mode, only store if we don't have a watched frame yet
      // (auto-scan will use it on the next visual question)
      if (!watched) {
        watched = b64
        emit({ type: 'watched' })
      }
    }
  }

  const framePart = (b64) => ({
    type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64}` },
  })

  /** Grab the frames this question actually needs, or nothing. */
  function visualParts(userText) {
    const src = screen || cam
    const canSee = active.modelCanSee ?? modelCanSee
    if (!canSee || visionMode === 'off') return null

    // 'always' + a live source → attach a frame every turn (model watches).
    const always = visionMode === 'always' && !!src

    if (!always && !isVisualQuestion(userText)) {
      // Not a question about the camera/screen — never attach unrequested frames,
      // otherwise VLMs narrate the camera feed in a loop on non-visual turns.
      watched = null
      return null
    }
    watched = null
    if (!src) return null
    const frames = []
    const b64 = src.grab(true, captureProfile(userText))
    if (!b64) return null
    if (needsMotion(userText)) {
      const keyframes = src.getTemporalKeyframes?.(3) || []
      if (keyframes.length > 1) {
        // Multi-frame temporal sequence (Vision-Agents pattern)
        return keyframes.map(kf => framePart(kf.base64))
      }
      const prev = src.previousFrame?.()
      if (prev) frames.push(prev)
    }
    frames.push(b64)
    return frames.map(framePart)
  }

  /**
   * When the model cannot take images but the user IS asking about the camera or
   * screen they've shared, describe the frame on-device (OCR/VLM) and hand the
   * model that text — so "provided access" actually reaches any model, not just
   * vision ones. Mirrors the `see` tool, but proactive.
   */
  async function describeIfVisual(userText) {
    const src = screen || cam
    const canSee = active.modelCanSee ?? modelCanSee
    if (canSee || !src || visionMode === 'off') return null
    // 'always' → describe every turn. 'auto' → on visual questions, or reuse a
    // frame auto-scan already flagged as changed. This is what lets ANY model,
    // vision-capable or not, "see" the live camera/screen and answer about it.
    const want = visionMode === 'always' || isVisualQuestion(userText)
    let b64 = null
    // [live-capture] Sharpest-of-3 on the describe/OCR path: three grabs
    // ~350ms apart, scored by Laplacian variance, and the description is read
    // from the sharpest frame, never merely the first grabbed — a mid-autofocus
    // grab is exactly the one that turns a pill imprint into OCR noise. The
    // frame-sent-to-a-real-vision-model path (visualParts) is untouched.
    if (want) {
      const profile = captureProfile(userText)
      const pick = await sharpestFrame(() => src.grab(true, profile), { count: 3, gapMs: 350 })
      if (pick) b64 = pick.frame
    }
    watched = null
    if (!b64) return null
    // Horizon 1b: a pitch-dark (or otherwise unreadable) frame gets an honest
    // refusal, not a guess. describeWithoutModel already leads with the
    // readability caveat, but a BLOCK-severity frame should never reach the
    // model at all — OCR/VLM output from it is invention, not reading.
    try {
      const [{ analyseImage }, { assessReadability }, { honestFrameNote }] = await Promise.all([
        import('../vision/imageStats'),
        import('../vision/readable'),
        import('./visionGuard'),
      ])
      const analysis = await analyseImage(`data:image/jpeg;base64,${b64}`).catch(() => null)
      if (analysis && assessReadability(analysis).severity === 'block') {
        const refusal = honestFrameNote(analysis) || 'It is too dark for me to read that.'
        emit({ type: 'status', text: refusal })
        return refusal
      }
    } catch { /* frame check unavailable — fall through to description */ }
    try {
      emit({ type: 'status', text: 'Looking (on-device)…' })
      const { text } = await describeWithoutModel(`data:image/jpeg;base64,${b64}`, userText)
      if (text?.trim()) { emit({ type: 'looked', frames: 1, via: 'on-device' }); return text.trim() }
    } catch { /* fall through — answer without the frame */ }
    return null
  }

  /** Rate limits and outages are recoverable; ending the call is not. */
  function nextProvider() {
    if (chainIndex + 1 >= chain.length) return false
    chainIndex++
    active = chain[chainIndex]
    emit({ type: 'status', text: `Switched to ${active.provider}` })
    emit({ type: 'provider', provider: active.provider, model: active.model })
    return true
  }

  const RECOVERABLE = /429|rate.?limit|50\d|timeout|network|overload|404|410|not.?found|decommission|deprecated|unsupported/i

  // ─── A turn ───
  async function respondTo(userText, retry = 0, options = {}) {
    if (!userText.trim() || closed) return
    const { speculative = false, specObj = null, signal = null, abortController = null, onFinish = null } = options
    let isSpec = speculative

    // The clock for time-to-first-word starts the moment the utterance is
    // committed, not when the request is sent — the user experiences the whole
    // gap, including anything we do before calling the model.
    if (!isSpec) {
      if (retry === 0) metrics.markUtteranceEnd()
      if (retry === 0) filler.announced = false
      if (retry === 0) {
        emit({ type: 'transcript', role: 'user', text: userText })
        history.push({ role: 'user', content: userText })
      }
    }

    // Trim history so token overhead stays low, keeping user/assistant pairs
    // aligned (a bare leading assistant turn confuses some providers).
    history.splice(0, history.length, ...trimHistoryPairs(history, MAX_HISTORY_TURNS))

    if (!isSpec) {
      thinking = true
      const turnStartTime = Date.now()
      emit({ type: 'thinking', value: true, startTime: turnStartTime })
    }

    // ─── Adaptive Tool Gating: classify utterance BEFORE calling model ───
    const needsTools = utteranceNeedsTools(userText)
    if (!needsTools && !isSpec) {
      emit({ type: 'status', text: '⚡ Fast conversational mode — no tools needed' })
    }

    buffer = ''; spoken = ''; firstChunk = true
    const controller = abortController || new AbortController()
    if (signal && signal !== controller.signal) {
      if (signal.aborted) controller.abort()
      else signal.addEventListener('abort', () => controller.abort(), { once: true })
    }
    abort = controller
    const releaseAbort = () => {
      if (abort === controller) abort = null
    }
    let watchdogTimedOut = false
    let timeoutMessage = ''

    if (speculative && specObj) {
      specObj.onPromote = (committedText) => {
        isSpec = false
        if (retry === 0) metrics.markUtteranceEnd()
        emit({ type: 'transcript', role: 'user', text: committedText })
        history.push({ role: 'user', content: committedText })
        emit({ type: 'status', text: '⚡ Promoted speculative turn' })
        if (buffer.length > spoken.length) {
          emit({ type: 'transcript', role: 'assistant', text: buffer.slice(spoken.length) })
          flushSentences()
          metrics.markFirstWord()
        }
      }
    }

    // A frame is ~1.1k tokens. Send it when the question is about the room,
    // not on every "what's the capital of Peru". When the model cannot see,
    // the `see` tool routes a frame to OCR / the on-device VLM instead.
    let content = userText
    const objMem = getSharedObjectMemory?.()
    let spatialGrounding = ''
    if (prosodyWindow.length > 0) {
      const voiceTone = summarizeVoiceEmotion(prosodyWindow)
      prosodyWindow.length = 0
      if (voiceTone && voiceTone.emotion !== 'neutral' && voiceTone.confidence >= 0.65) {
        spatialGrounding += `\n\n[User voice tone: ${voiceTone.emotion}]`
      }
    }
    if (objMem) {
      try {
        const ref = resolveReference(objMem, userText)
        if (ref?.resolved) {
          spatialGrounding += `\n\n[Referential Grounding: ${ref.explanation}]`
        }
      } catch {}
    }

    const parts = visualParts(userText)
    if (parts) {
      content = [{ type: 'text', text: userText + spatialGrounding }, ...parts]
      emit({ type: 'looked', frames: parts.length })
    } else {
      if (spatialGrounding) {
        content = `${userText}${spatialGrounding}`
      }
      // Non-vision model + shared camera/screen: give it eyes on-device ONLY when
      // the question is actually visual or visionMode is 'always'.
      const src = screen || cam
      const canSee = active.modelCanSee ?? modelCanSee
      const needsLocalVision = !canSee && src && visionMode !== 'off' && (visionMode === 'always' || isVisualQuestion(userText))
      if (needsLocalVision) {
        const line = pickFiller(['identify'], { announced: filler.announced, last: filler.last })
        if (line) { filler.announced = true; filler.last = line; speak(line) }
        const seen = await describeIfVisual(userText)
        if (controller.signal.aborted || closed) {
          releaseAbort()
          onFinish?.()
          return
        }
        if (seen) content = `${content}\n\n[Live view (described on-device): ${seen}]`
      }
    }

    let failure = null
    let produced = false
    let accumulatedContent = ''
    let turnStartTime = Date.now()
    let emittedAnswerLength = 0
    let emittedReasoningLength = 0

    // Instant Semantic Reflex Intercept (LSRI): Sub-10ms response for conversational courtesies
    if (!parts) {
      const reflex = matchReflex(userText)
      if (reflex) {
        thinking = false
        emit({ type: 'thinking', value: false })
        await streamReflex(reflex, {
          signal: controller.signal,
          onToken: (t) => {
            if (controller.signal.aborted || abort !== controller) return
            produced = true
            buffer += t
            emit({ type: 'transcript', role: 'assistant', text: t })
            flushSentences()
            metrics.markFirstWord()
          },
          onDone: ({ content: full }) => {
            if (controller.signal.aborted || abort !== controller) return
            if (full?.trim()) {
              history.push({ role: 'assistant', content: full.trim() })
              lastReply = full.trim()
            }
            flushSentences(true)
            metrics.markTurnEnd()
            releaseAbort()
          },
        })
        return
      }
    }

    const toolMode = await getToolMode(active.provider, active.model).catch(() => 'native')
    if (controller.signal.aborted || closed) {
      releaseAbort()
      onFinish?.()
      return
    }
    const route = classifyLiveQuery(userText, { hasVisualSource: Boolean(screen || cam) })
    const allowDeep = liveMode === 'thinking' || route.allowDeepResearch
    const toolsOn = liveMode === 'thinking' ? true : route.toolsEnabled
    const webOn = liveMode === 'thinking' ? true : route.webEnabled
    const maxTurns = liveMode === 'discussion' ? Math.max(route.maxHistoryTurns, 14) : route.maxHistoryTurns
    const effectiveDisabledTools = allowDeep
      ? disabledTools
      : Array.from(new Set([...(disabledTools || []), 'deep_research']))
    const trimmedHistory = history.slice(Math.max(0, history.length - 1 - maxTurns), -1)
    const modeInstruction = liveMode === 'thinking'
      ? '- THINKING MODE: Reason carefully step-by-step and verify facts with tools before giving a clear spoken summary.'
      : liveMode === 'discussion'
        ? '- DISCUSSION MODE: Keep the back-and-forth dialogue alive—give a concise answer (1-3 sentences) and end with ONE focused, natural follow-up question.'
        : '- ANSWER MODE: Be ultra-crisp—deliver the direct answer in 1-3 sentences with zero fluff.'

    await new Promise((resolve) => {
      // 12s live response watchdog: If provider hangs with 0 tokens, failover to next provider
      let liveTurnTimer = setTimeout(() => {
        if (!produced && thinking && !controller.signal.aborted) {
          watchdogTimedOut = true
          timeoutMessage = `Timeout: ${active.provider || 'model'} did not respond within 12s`
          controller.abort(new Error(timeoutMessage))
        }
      }, liveMode === 'thinking' ? 20000 : 12000)

      // 35s (or 60s in thinking mode) hard turn ceiling
      let hardTurnCeilingTimer = setTimeout(() => {
        if (thinking && !controller.signal.aborted) {
          watchdogTimedOut = true
          timeoutMessage = `Live voice limit: ${active.model || 'model'} took over ${liveMode === 'thinking' ? '60s' : '35s'} to formulate response`
          controller.abort(new Error(timeoutMessage))
        }
      }, liveMode === 'thinking' ? 60000 : 35000)

      runAgent({
        provider: active.provider, apiKey: active.apiKey, model: active.model,
        history: trimmedHistory,
        userMessage: content,
        conversationId,
        projectId,
        toolsEnabled: toolsOn,
        webEnabled: webOn,
        disabledTools: effectiveDisabledTools,
        initialToolMode: toolMode,
        onToolModeChange: (mode) => { setToolMode(active.provider, active.model, mode).catch(() => {}) },
        // NO maxTokens limit — model runs with its natural full token capacity identical to main UI
        modelCanSee: active.modelCanSee ?? modelCanSee,
        persona: `${persona ? persona + '\n\n' : ''}LIVE CONVERSATIONAL & EXPLANATION MODE:
${modeInstruction}
- Lead with the direct answer in 1-2 crisp sentences—no filler openers ("Sure", "Great question").
- Explain clearly for listening: use plain spoken language, concrete analogies, and clear signposting ("First… Second…") instead of markdown tables, bullet punctuation, or raw URLs.
- When tool results or cards appear on the Live Spatial Canvas, summarize the key takeaway aloud and invite follow-up instead of reading raw data verbatim.
- Adapt pacing and depth to any [User voice tone: ...] hint (concise and direct when urgent; step-by-step when curious or confused).
- Skip verbose internal monologue so voice output starts immediately.
- Only describe or comment on what is visible on the camera or screen when the user explicitly asks about it or it is directly needed to answer their question. Never narrate or repeat camera descriptions unprompted.`,
        signal: controller.signal,
        onToken: (t) => {
          if (controller.signal.aborted || (!isSpec && abort !== controller)) return
          if (liveTurnTimer) { clearTimeout(liveTurnTimer); liveTurnTimer = null }
          accumulatedContent += t
          const isStillThinking = /<think(?:\s[^>]*)?>/i.test(accumulatedContent) && !/<\/think>/i.test(accumulatedContent)
          if (isStillThinking) {
            if (!isSpec && !thinking) { thinking = true; emit({ type: 'thinking', value: true, startTime: turnStartTime }) }
            const thinkMatch = accumulatedContent.match(/<think(?:\s[^>]*)?>([\s\S]*)$/i)
            if (thinkMatch) {
              const fullReasoning = thinkMatch[1]
              if (fullReasoning.length > emittedReasoningLength) {
                const delta = fullReasoning.slice(emittedReasoningLength)
                emittedReasoningLength = fullReasoning.length
                if (!isSpec) emit({ type: 'reasoning', text: fullReasoning, delta })
              }
            }
            return
          }
          if (thinking && !isSpec) {
            thinking = false
            const thinkMs = Date.now() - turnStartTime
            emit({ type: 'thinking', value: false, elapsedMs: thinkMs })
            emit({ type: 'status', text: `⚡ Streaming response… (thought for ${(thinkMs / 1000).toFixed(1)}s)` })
          }

          const { reasoning, answer } = splitReasoning(accumulatedContent)
          if (reasoning && !isSpec) {
            emit({ type: 'reasoning', text: reasoning })
          }
          if (answer.length > emittedAnswerLength) {
            const newChunk = answer.slice(emittedAnswerLength)
            emittedAnswerLength = answer.length
            produced = true
            buffer += newChunk
            if (!isSpec) {
              emit({ type: 'transcript', role: 'assistant', text: newChunk })
              flushSentences()
              metrics.markFirstWord()
            }
          }
        },
        onStatus: (s) => { if (!controller.signal.aborted && abort === controller && !isSpec) emit({ type: 'status', text: s }) },
        onToolStart: (name) => {
          if (controller.signal.aborted || abort !== controller) return
          if (liveTurnTimer) { clearTimeout(liveTurnTimer); liveTurnTimer = null }
          if (!isSpec) {
            emit({ type: 'tools', names: [name] })
            // Say something while the tool runs. A web search is 3-4 seconds
            // whatever the model does, and in a SPOKEN conversation that silence
            // reads as a crash — people repeat themselves, which barges in,
            // which cancels the turn, which makes it genuinely broken. Speaking
            // one short line turns the same wait into an ordinary pause.
            const line = pickFiller([name], {
              hasSpoken: produced || !!spoken,
              announced: filler.announced,
              last: filler.last,
            })
            if (line) {
              filler.announced = true
              filler.last = line
              speak(line)
              // A filler IS the first word the user hears.
              metrics.markFirstWord()
            }
            metrics.markTool(1)
          }
        },
        onToolResult: (name, result) => {
          if (controller.signal.aborted || abort !== controller) return
          emit({ type: 'toolResult', name, result })
          emit({
            type: 'artifact',
            artifact: {
              name,
              result,
              time: Date.now(),
            },
          })
          // Re-arm watchdog so that if model freezes post-tool, it doesn't hang indefinitely
          if (!liveTurnTimer) {
            liveTurnTimer = setTimeout(() => {
              controller.abort(new Error(`Timeout: ${active.provider || 'model'} did not respond after tool ${name}`))
            }, 15000)
          }
        },
        onDone: ({ content: full, toolResults, aborted }) => {
          if (liveTurnTimer) { clearTimeout(liveTurnTimer); liveTurnTimer = null }
          if (hardTurnCeilingTimer) { clearTimeout(hardTurnCeilingTimer); hardTurnCeilingTimer = null }
          if (!isSpec && abort !== controller) {
            resolve()
            return
          }

          if (watchdogTimedOut) {
            if (abort === controller) {
              if (thinking) { thinking = false; emit({ type: 'thinking', value: false }) }
              buffer = ''
              spoken = ''
            }
            failure = timeoutMessage || 'Response timed out'
            releaseAbort()
            resolve()
            return
          }

          // Clean exit if aborted: never speak partial sentences, never report failure, never retry
          if (controller.signal.aborted || aborted) {
            if (abort === controller) {
              if (thinking) { thinking = false; emit({ type: 'thinking', value: false }) }
              buffer = ''
              spoken = ''
            }
            failure = null
            releaseAbort()
            resolve()
            return
          }

          const turnElapsedMs = Date.now() - turnStartTime
          const { reasoning, answer } = splitReasoning(full || accumulatedContent)
          if (reasoning) emit({ type: 'reasoning', text: reasoning })
          let effectiveAnswer = answer?.trim() || ''
          // If the model produced only reasoning (e.g. cut off inside <think> or ended thought without answer):
          if (!effectiveAnswer && reasoning?.trim()) {
            const lines = reasoning.trim().split(/(?<=[.?!])\s+/).filter(l => l.trim().length > 3)
            effectiveAnswer = lines[lines.length - 1] || reasoning.slice(-120).trim()
          }
          // If a tool executed (e.g. web search) but the model returned empty text afterwards:
          if (!effectiveAnswer && toolResults && Object.keys(toolResults).length > 0) {
            const ws = toolResults.web_search?.results || toolResults.social_search?.results
            if (ws && ws.length > 0) {
              const top = ws[0]
              effectiveAnswer = `${top.title}: ${top.snippet || ''}`.slice(0, 240)
            } else {
              const gathered = summariseToolResults(toolResults)
              if (gathered) effectiveAnswer = gathered.slice(0, 240)
            }
          }
          // Quality Watchdog assessment for live voice responses
          const watchdogVerdict = assessResponse(effectiveAnswer, {
            userMessage: content,
            mode: 'voice',
            provider: active.provider,
            model: active.model,
          })
          if (watchdogVerdict.action !== 'accept' && watchdogVerdict.action !== 'accept_partial') {
            try {
              logWatchdogEvent(watchdogVerdict.action, watchdogVerdict.reason, {
                mode: 'voice',
                check: watchdogVerdict.check,
                quality: watchdogVerdict.quality,
                provider: active.provider,
                model: active.model,
              })
            } catch { /* diagnostics must never throw */ }
          }

          // Catch empty response (e.g. specialized models like kosmos-2 that cannot do text chat)
          if (!effectiveAnswer && !produced) {
            failure = watchdogVerdict?.reason
              ? `Watchdog: ${watchdogVerdict.reason}`
              : `${active.model || 'Model'} returned an empty response. It may be specialized or unsupported for conversational chat.`
            releaseAbort()
            resolve()
            return
          }
          if (effectiveAnswer && effectiveAnswer.length > emittedAnswerLength) {
            const finalChunk = effectiveAnswer.slice(emittedAnswerLength)
            emittedAnswerLength = effectiveAnswer.length
            buffer += finalChunk
            if (!isSpec) emit({ type: 'transcript', role: 'assistant', text: finalChunk })
          }
          if (!isSpec) {
            flushSentences(true)
            metrics.markTurnEnd()
            if (thinking) { thinking = false; emit({ type: 'thinking', value: false, elapsedMs: turnElapsedMs }) }
            emit({ type: 'status', text: `✅ Response complete (${(turnElapsedMs / 1000).toFixed(1)}s${needsTools ? ', tools enabled' : ', fast mode'})` })
            if (effectiveAnswer) {
              history.push({ role: 'assistant', content: effectiveAnswer }); lastReply = effectiveAnswer
              // [live-step] Extract a numbered plan from the assistant's reply and activate step mode.
              // The user can then say "next" / "done" / "back" / "repeat" / "what's left".
              if (!planState) {
                const extracted = extractPlan(effectiveAnswer)
                if (extracted && extracted.count >= 2) {
                  planSteps = extracted.steps
                  planState = createPlanState(extracted)
                  emit({ type: 'stepPlan', steps: planSteps, total: planState.total })
                  speak(`I've broken that into ${planState.total} steps. Say "next" to begin, or "what's left" for a progress check.`)
                }
              }
            }
          }
          releaseAbort()
          onFinish?.()
          resolve()
        },
        onError: (e) => {
          if (liveTurnTimer) { clearTimeout(liveTurnTimer); liveTurnTimer = null }
          if (hardTurnCeilingTimer) { clearTimeout(hardTurnCeilingTimer); hardTurnCeilingTimer = null }
          if (!isSpec && abort !== controller) {
            onFinish?.()
            resolve()
            return
          }
          if (thinking) { thinking = false; emit({ type: 'thinking', value: false }) }
          onFinish?.()

          if (watchdogTimedOut) {
            buffer = ''
            spoken = ''
            failure = timeoutMessage || e?.message || 'Response timed out'
            releaseAbort()
            resolve()
            return
          }

          // Clean exit if aborted: user stopped or cancelled the turn
          if (controller.signal.aborted || e?.name === 'AbortError') {
            buffer = ''
            spoken = ''
            failure = null
            releaseAbort()
            resolve()
            return
          }

          failure = e?.message || String(e)
          releaseAbort()
          resolve()
        },
      }).catch((e) => {
        if (liveTurnTimer) { clearTimeout(liveTurnTimer); liveTurnTimer = null }
        if (hardTurnCeilingTimer) { clearTimeout(hardTurnCeilingTimer); hardTurnCeilingTimer = null }
        if (!isSpec && abort !== controller) {
          onFinish?.()
          resolve()
          return
        }
        if (abort === controller && thinking) { thinking = false; emit({ type: 'thinking', value: false }) }
        onFinish?.()
        if (watchdogTimedOut) {
          failure = timeoutMessage || e?.message || 'Response timed out'
        } else if (!controller.signal.aborted && e?.name !== 'AbortError') {
          failure = e?.message || String(e)
        }
        resolve()
      })
    })

    // If turn was aborted by user, session closed, or unpromoted speculative turn, exit cleanly
    if ((controller.signal.aborted && !watchdogTimedOut) || closed || isSpec) {
      releaseAbort()
      onFinish?.()
      return
    }

    if (!failure) return

    // Only switch before anything was spoken — swapping mid-answer would
    // splice two different models' sentences into one reply.
    if (!produced && !closed && retry < chain.length - 1 &&
        (RECOVERABLE.test(failure) || /empty|unsupported|timeout/i.test(failure)) && nextProvider()) {
      emit({ type: 'status', text: `⚠️ ${active.model || active.provider || 'Model'} failed, auto-switching to next provider…` })
      return respondTo(userText, retry + 1)
    }
    const isAuth = /auth|key|unauthorized|401/i.test(failure)
    const friendlyError = isAuth
      ? `Authentication failed for ${active.provider || 'the provider'}. Please check or update your API key in Settings.`
      : `Unable to complete response using ${active.model || active.provider || 'the model'}: ${failure}. Tap "⚡ Auto-Pick Fastest" to switch to a ready model.`
    const spokenError = isAuth
      ? `Authentication failed for ${active.provider || 'this provider'}. Please check your API key in Settings.`
      : 'I ran into an issue with that model. You can tap Auto-Pick Fastest to switch.'
    emit({ type: 'transcript', role: 'assistant', text: friendlyError })
    emit({ type: 'warning', message: failure })
    speak(spokenError)
  }

  // ─── Input: continuous recognition ───
  function startRecognition() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition
    recog = new SR()
    recog.continuous = true
    recog.interimResults = true
    recog.lang = lang

    // Chrome can sit on a final result for ~1s after the speaker stops. Firing
    // on a silence timer instead cuts that off the front of every reply.
    let pendingInterim = ''
    let endpointTimer = null
    const clearEndpoint = () => { clearTimeout(endpointTimer); endpointTimer = null }

    // What the endpoint timer already committed, and when.
    //
    // THIS IS THE DUPLICATION BUG. Committing on a silence timer is what cuts
    // Chrome's ~1s wait off the front of every reply — but the FINAL result
    // still arrives a moment later with the same words, and nothing stopped it
    // being handled a second time. The user said "what are you saying" once and
    // the caption read "what are you sayingwhat are you saying", because the
    // utterance really was submitted twice: once from the timer, once from the
    // final. The model answered it twice too.
    let committed = ''
    let committedAt = 0
    const COMMIT_ECHO_MS = 1200
    let sppsTimer = null
    let sppsLastQuery = ''

    clearPendingSpeech = () => {
      clearEndpoint()
      cancelSpeculativeTurn()
      clearTimeout(sppsTimer)
      sppsTimer = null
      sppsLastQuery = ''
      pendingInterim = ''
      committed = ''
      committedAt = 0
    }

    recog.onresult = (e) => {
      networkFails = 0
      let finalText = ''
      let interim = ''
      let finalConfidence = 0
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i]
        if (r.isFinal) { finalText += r[0].transcript; finalConfidence = r[0].confidence || 0 }
        else interim += r[0].transcript
      }

      const heard = (finalText || interim).trim()
      // The synthesiser's audio is still in the room (and in the recogniser's
      // buffer) for a beat AFTER playback ends, so guard for a tail window too —
      // otherwise the echoed FINAL transcript lands with speaking already false,
      // gets enqueued, and the assistant answers its own voice in a loop.
      const echoWindow = !speakerMuted && (speaking || (Date.now() - speechEndedAt) < ECHO_TAIL_MS)
      if (echoWindow && isEcho(heard, spokenAloud)) return
      // Genuine barge-in only counts while actually speaking (not during the tail, and never while thinking/tools).
      if (!speakerMuted && speaking && (finalText || heard.length >= MIN_BARGE_CHARS)) {
        metrics.markBargeIn(!!heard.trim())
        interrupt(false)
      }

      if (muted) return

      if (finalText.trim()) {
        const text = finalText.trim()
        clearEndpoint()
        clearTimeout(sppsTimer)
        sppsTimer = null
        pendingInterim = ''
        emit({ type: 'level', who: 'user', value: 0 })
        // Drop the final if the endpoint timer already sent this.
        // No time window: Chrome can take well over 1200ms to deliver a
        // final after silence, and sameUtterance() normalisation makes
        // this comparison safe without one.
        if (committed && sameUtterance(text, committed)) return

        // Speculative turn promotion on final result
        if (activeSpeculative && sameUtterance(text, activeSpeculative.text)) {
          committed = text
          committedAt = Date.now()
          activeSpeculative.promote(text)
          return
        }
        cancelSpeculativeTurn()

        committed = text
        committedAt = Date.now()
        handleUtterance(text, finalConfidence)
        return
      }
      if (interim.trim()) {
        pendingInterim = interim.trim()
        clearEndpoint()
        if (!muted && !speaking) {
          emit({ type: 'level', who: 'user', value: Math.min(0.85, 0.35 + interim.length * 0.02) })
          emit({ type: 'transcript', role: 'user', text: interim.trim(), final: false })
        }

        const q = pendingInterim.trim()

        // ── Speculative Turn Start on syntactically complete interim (Horizon 2 Item 7) ──
        if (!turnLock && !thinking && !speaking && !muted) {
          if (activeSpeculative) {
            if (!sameUtterance(q, activeSpeculative.text)) {
              cancelSpeculativeTurn()
            }
          }
          if (!activeSpeculative && isSyntacticallyComplete(q)) {
            startSpeculativeTurn(q)
          }
        }

        // Speculative Parallel Pre-Search (SPPS) — debounced & deduped:
        clearTimeout(sppsTimer)
        if (isRealtimeOrSearchQuery(q) && q.split(/\s+/).length >= 4 && q !== sppsLastQuery) {
          sppsTimer = setTimeout(() => {
            sppsLastQuery = q
            webSearchTool.execute({ query: q, count: 4, fast: true }).catch(() => {})
          }, 600)
        }

        // Adaptive: a complete-sounding phrase commits sooner than a fragment.
        endpointTimer = setTimeout(() => {
          const text = pendingInterim
          pendingInterim = ''
          endpointTimer = null
          clearTimeout(sppsTimer)
          sppsTimer = null
          if (text.length >= 2) {
            // Speculative turn promotion on adaptive silence endpoint
            if (activeSpeculative && sameUtterance(text, activeSpeculative.text)) {
              committed = text
              committedAt = Date.now()
              activeSpeculative.promote(text)
              return
            }
            cancelSpeculativeTurn()

            committed = text
            committedAt = Date.now()
            handleUtterance(text, 0)
          }
        }, endpointDelay(pendingInterim))
      }
    }

    recog.onaudiostart = () => {
      if (!muted && !speaking) emit({ type: 'level', who: 'user', value: 0.25 })
    }
    recog.onspeechstart = () => {
      if (!muted && !speaking) emit({ type: 'level', who: 'user', value: 0.5 })
    }
    recog.onspeechend = () => {
      if (!muted && !speaking) emit({ type: 'level', who: 'user', value: 0 })
    }

    recog.onerror = (e) => {
      clearEndpoint()
      const verdict = classifySpeechError(e.error, networkFails)
      if (verdict === 'ignore') return
      if (verdict === 'fatal') {
        recogFatal = true   // restarting a denied mic spins forever
        emit({ type: 'error', message: 'Microphone access was blocked. Allow it in your browser and try again.' })
        return
      }
      if (verdict === 'fallback') {
        recogFatal = true   // switch to on-device Whisper only after retries exhausted
        startLocalRecognition()
        return
      }
      if (e.error === 'network' || e.error === 'service-not-available') networkFails++
      if (e.error === 'network' || e.error === 'service-not-available') metrics.recordSttCloudFail()
      restartDelay = Math.min(restartDelay ? restartDelay * 2 : 500, 8000)
      const reconnectMsg = `Reconnecting speech recognition (${e.error})…`
      emit({ type: 'status', text: reconnectMsg, message: reconnectMsg })
    }

    // Recognition stops itself constantly (silence, tab focus). Restart it, or
    // the call goes deaf after the first pause.
    recog.onend = () => {
      clearEndpoint()
      if (closed || recogFatal) return
      setTimeout(() => {
        if (closed || recogFatal) return
        try { recog.start(); restartDelay = 0 } catch { /* already starting */ }
      }, restartDelay)
    }

    recog.start()
  }

  // Backgrounding a tab suspends recognition and it does not always come back.
  const onVisibility = () => {
    if (closed || recogFatal || document.hidden) return
    try { recog?.start() } catch { /* already running */ }
  }

  async function start() {
    // Local/Ollama providers: skip cloud Web Speech entirely — it needs the internet
    // and the whole point of a local model is offline-first. Go straight to on-device Whisper.
    const isLocalProvider = provider === 'ollama' || provider === 'lmstudio' ||
      provider === 'local' || String(provider).startsWith('localhost') || String(apiKey).startsWith('http://')

    // Electron ships Chromium's SpeechRecognition constructor but lacks Google's
    // cloud API credentials. Every call fires `onerror` with 'network', the 2-retry
    // fallback loop wastes seconds, and the user sees "Reconnecting…" toasts before
    // Whisper even starts. Skip straight to on-device speech in Electron.
    const isElectron = typeof window !== 'undefined' &&
      (!!window.__YOGATIK_ELECTRON__ || !!window.__YOGATIK_DESKTOP__ ||
       /electron/i.test(navigator.userAgent))

    if (forceLocalRecognition || !speechRecognitionAvailable() || isLocalProvider || isElectron) {
      startLocalRecognition()
      startMicMonitor()
      if (camera) {
        try { await enableCamera(true) } catch (camErr) {
          console.warn('Live: camera unavailable, starting audio-only', camErr)
        }
      }
      document.addEventListener('visibilitychange', onVisibility)
      emit({ type: 'ready' })
      return
    }
    // Warm the voice list; on Chrome the first getVoices() is empty.
    try { speechSynthesis.getVoices() } catch { /* no synthesiser */ }
    if (camera) {
      try { await enableCamera(true) } catch (camErr) {
        console.warn('Live: camera unavailable, starting audio-only', camErr)
      }
    }
    startRecognition()
    startMicMonitor()
    document.addEventListener('visibilitychange', onVisibility)
    emit({ type: 'ready' })
  }

  async function enableCamera(on) {
    if (on && !cam) {
      // Blind-model guard: a text-only model + camera = confident OCR noise.
      // Refuse outright, or auto-switch to a vision-capable model when one is
      // reachable from cache. metrics.js records both.
      const verdict = resolveCameraAction({ canSee: active.modelCanSee ?? modelCanSee, allowSwitch: true })
      if (verdict.action === 'block') {
        metrics.recordBlindModelRefusal()
        emit({ type: 'error', message: verdict.reason, endReason: END_REASON.MODEL_BLIND })
        return
      }
      if (verdict.action === 'switch' && verdict.model && verdict.model !== active.model) {
        metrics.recordAutoVisionSwitch()
        emit({ type: 'provider', provider: active.provider, model: verdict.model })
        emit({ type: 'error', message: verdict.reason || `Switched to vision model ${verdict.model}. Restarting the call…`, endReason: END_REASON.MODEL_BLIND })
        return
      }
      // Open the camera the user last chose. A remembered device that is gone
      // falls back to any camera inside createCamera rather than throwing
      // OverconstrainedError and failing the whole call.
      const pref = loadPreferredDevices()
      const opened = await createCamera({ deviceId: pref.cameraId, facingMode: pref.facing || 'user' })
      if (closed || cam) {
        opened.close()
        return
      }
      cam = opened
      // The `see` tool must borrow this stream: a second getUserMedia fails
      // on most phones, which used to make `see` unusable inside a call.
      if (!screen) setSharedVisualSource(cam)
      emit({ type: 'camera', stream: cam.stream, video: cam.video })
      // Use adaptive frame timer for auto-scan / continuous vision
      cam.onFrame((force) => {
        const b64 = cam?.grab(force)
        if (b64 && visionMode !== 'off') handleVisionFrame(b64)
      })
    } else if (!on && cam) {
      cam.offFrame()
      clearSharedVisualSource(cam)
      cam.close(); cam = null
      emit({ type: 'camera', stream: null })
    }
  }

  async function enableScreenShare(on) {
    if (on && !screen) {
      try {
        const opened = await createScreenCapture()
        if (closed || screen) {
          opened.close()
          return
        }
        screen = opened
        setSharedVisualSource(screen)
        emit({ type: 'screen', stream: screen.stream, active: true })
        // Use adaptive frame timer for auto-scan / continuous vision
        screen.onFrame((force) => {
          if (screen?.stopped) { enableScreenShare(false); return }
          const b64 = screen?.grab(force)
          if (b64 && visionMode !== 'off') handleVisionFrame(b64)
        })
        // If screen sharing stops from browser UI, auto-disable
        screen.stream.getVideoTracks()[0].addEventListener('ended', () => {
          clearSharedVisualSource(screen)
          screen = null
          if (cam) setSharedVisualSource(cam)
          emit({ type: 'screen', stream: null, active: false })
        })
      } catch (err) {
        emit({ type: 'error', message: formatScreenShareError(err) })
      }
    } else if (!on && screen) {
      screen.offFrame()
      clearSharedVisualSource(screen)
      screen.close()
      screen = null
      if (cam) setSharedVisualSource(cam)
      emit({ type: 'screen', stream: null, active: false })
    }
  }

  function stop(turnOnly = false) {
    if (turnOnly === true) {
      interrupt(true)
      return
    }
    if (closed) return
    closed = true
    cancelSpeculativeTurn()
    document.removeEventListener('visibilitychange', onVisibility)
    if (recog) {
      recog.onend = null
      recog.onerror = null
      recog.onresult = null
      try { recog.abort() } catch {}
      try { recog.stop() } catch {}
      recog = null
    }
    // Releases the mic track, the AudioContext and the segmentation timer;
    // leaking those keeps the OS mic indicator lit after the call ends.
    try { localRecognizer?.stop() } catch { /* already stopped */ }
    localRecognizer = null
    stopMicMonitor()
    speaker.close()
    abort?.abort()
    cam?.offFrame()
    screen?.offFrame()
    clearSharedVisualSource(cam)
    clearSharedVisualSource(screen)
    cam?.close()
    screen?.close()
    cam = null; screen = null
    onEvent({ type: 'camera', stream: null })
    onEvent({ type: 'screen', stream: null, active: false })

    onEvent({ type: 'ended', endReason: endReason || END_REASON.USER })
  }

  /** Record why the session is ending; surfaced in the 'ended' event. */
  function setEndReason(reason) { endReason = reason }

  return {
    setEndReason,
    start,
    stop,
    stopTurn: () => interrupt(true),
    interrupt: (userExplicit = true) => interrupt(userExplicit),
    enableCamera,
    enableScreenShare,
    sendText: (t) => enqueue(t),
    /** Auto-scan tick: remember the scene if it changed, say nothing. */
    watch,
    setMuted: (v) => { muted = v; localRecognizer?.setMuted?.(v); if (v) interrupt(false); emit({ type: 'muted', value: v }) },
    isMuted: () => muted,
    /** Let ANY model watch the feed continuously: 'auto' | 'always' | 'off'. */
    setVisionMode: (mode) => { if (['auto', 'always', 'off'].includes(mode)) { visionMode = mode; emit({ type: 'status', text: `Vision: ${mode}` }) } },
    getVisionMode: () => visionMode,
    /** Switch Live interaction mode mid-call: 'answer' | 'thinking' | 'discussion'. */
    setLiveMode: (mode) => {
      if (['answer', 'thinking', 'discussion'].includes(mode)) {
        liveMode = mode
        emit({ type: 'liveMode', value: mode })
        emit({ type: 'status', text: `Mode: ${mode}` })
      }
    },
    getLiveMode: () => liveMode,
    /** Hands-free: require a phrase to start each spoken turn (null to disable). */
    setWakeWord: (w) => { wakeWord = w ? String(w).trim() : null },
    /** Change speaking rate (0.6–1.6) mid-call. */
    setRate: (r) => { rate = Math.max(0.6, Math.min(1.6, Number(r) || rate)); speaker.configure({ rate }) },
    /**
     * Change the voice mid-call. The shared speaker is reconfigured rather than
     * recreated, so a reply already being spoken finishes in the old voice
     * instead of being cut off mid-word.
     */
    setVoice: (v) => {
      if (!v) return { success: false, error: 'No voice given.' }
      speaker.configure({ voice: v })
      return { success: true }
    },

    /**
     * Swap between the on-device neural voice and the browser's built-in one.
     * Switching TO neural may take a moment on the first use (~90MB); the
     * speaker falls back to the system voice while it downloads rather than
     * going silent.
     */
    setVoiceEngine: (e) => {
      if (e !== 'neural' && e !== 'system') return { success: false, error: `Unknown voice engine: ${e}` }
      speaker.configure({ engine: e })
      return { success: true }
    },

    /** Change recognition + speaking language mid-call (BCP-47, e.g. es-ES). */
    setLang: (l) => { if (l) { lang = l; speaker.configure({ lang }); if (recog) { try { recog.lang = lang } catch { /* mid-restart */ } } } },
    /**
     * Turn the AI's spoken VOICE on/off, independent of the mic (`setMuted`).
     * Muting output cancels whatever is playing right now (a reply already
     * mid-sentence does not keep talking after the button is pressed) but
     * never touches the turn itself — the model keeps answering, keeps using
     * tools, and the text/caption stream is untouched; only the trip through
     * the synthesiser stops.
     */
    setSpeakerMuted: (v) => {
      speakerMuted = !!v
      if (speakerMuted && speaking) { speaker.cancel().catch(() => {}) }
      emit({ type: 'speaker-muted', value: speakerMuted })
    },
    getSpeakerMuted: () => speakerMuted,
    /** Current frame for the vision panel — never opens a second camera. */
    grabFrame: (profile) => (screen || cam)?.grab(true, profile) || null,

    /** Change the active model mid-call without interrupting or dropping the session. */
    setModel: (newModel, newModelCanSee) => {
      if (!newModel) return
      active.model = newModel
      if (typeof newModelCanSee === 'boolean') {
        active.modelCanSee = newModelCanSee
      }
      emit({ type: 'provider', provider: active.provider, model: active.model })
    },
    setProvider: (newProvider, newApiKey, newModel, newModelCanSee) => {
      const prevProvider = active.provider
      if (newProvider) active.provider = newProvider
      if (newApiKey !== undefined && newApiKey !== '') {
        active.apiKey = newApiKey
      } else if (newProvider && prevProvider !== newProvider) {
        active.apiKey = ''
        try {
          if (typeof localStorage !== 'undefined') {
            const lsKey = localStorage.getItem(`apikey_${newProvider}`)
            if (lsKey) active.apiKey = lsKey
          }
        } catch {}
      }
      if (newModel) active.model = newModel
      if (typeof newModelCanSee === 'boolean') active.modelCanSee = newModelCanSee
      emit({ type: 'provider', provider: active.provider, model: active.model })
    },

    listDevices: () => enumerate(),

    /**
     * Swap the camera without ending the call: the TRACK is replaced on the
     * existing stream, so the preview, the aHash gate and the `see` tool all
     * keep the same MediaStream and none of them notice.
     */
    async switchCamera({ deviceId, facingMode } = {}) {
      if (!cam) return { success: false, error: 'The camera is off.' }
      try {
        const info = await switchCameraTrack(cam, { deviceId, facingMode })
        savePreferredDevices({ cameraId: info.deviceId, facing: facingMode || '' })
        emit({ type: 'camera', stream: cam.stream, video: cam.video, deviceId: info.deviceId, label: info.label })
        return { success: true, ...info }
      } catch (e) {
        return { success: false, error: e?.message || 'Could not switch camera' }
      }
    },

    async flipCamera() {
      if (!cam) return { success: false, error: 'The camera is off.' }
      const { cameras } = await enumerate()
      const currentId = cam.stream.getVideoTracks()[0]?.getSettings?.().deviceId || ''
      const next = nextCamera(cameras, currentId)
      if (!next) return { success: false, error: 'Only one camera is available.' }
      return this.switchCamera({ deviceId: next.deviceId, facingMode: next.facing || undefined })
    },

    /** Honor a selected microphone by moving speech recognition on-device. */
    async switchMic({ deviceId } = {}) {
      if (!deviceId) return { success: false, error: 'Choose a microphone from the device list.' }
      if (closed) return { success: false, error: 'The Live call has ended.' }

      const previousDeviceId = loadPreferredDevices().micId
      const wasLocalPath = forceLocalRecognition || !!localRecognizer
      savePreferredDevices({ micId: deviceId })

      // Browser speech recognition does not accept a device ID. Use the local
      // recognizer for this explicit device selection rather than changing only
      // the audio meter and leaving transcription on the system default.
      forceLocalRecognition = true
      recogFatal = true
      if (recog) {
        recog.onend = null
        recog.onerror = null
        recog.onresult = null
        try { recog.abort() } catch {}
        recog = null
      }
      try { localRecognizer?.stop() } catch {}
      localRecognizer = null
      stopMicMonitor()
      await startMicMonitor()

      if (await startLocalRecognition(deviceId, { manual: true })) {
        emit({ type: 'status', message: 'Selected microphone is active. On-device speech is listening.' })
        return { success: true, deviceId }
      }

      // Restore the previous preference and recognition path on failure.
      savePreferredDevices({ micId: previousDeviceId || '' })
      stopMicMonitor()
      await startMicMonitor()
      forceLocalRecognition = wasLocalPath
      if (wasLocalPath) {
        await startLocalRecognition(previousDeviceId, { manual: true })
      } else if (speechRecognitionAvailable()) {
        recogFatal = false
        startRecognition()
      }
      return { success: false, error: 'Could not activate on-device speech for that microphone. The previous input was restored.' }
    },

    setNoiseSuppression: (v) => { /* Web Speech API manages its own capture */ },
    getNoiseSuppression: () => true,
    get cameraOn() { return !!cam },
    get screenOn() { return !!screen },
    configureSpeaker: (opts = {}) => { speaker?.configure?.(opts) },
  }
}
