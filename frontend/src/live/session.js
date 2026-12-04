/**
 * Live session orchestrator: socket + mic + camera + tools, as one object the
 * UI can drive with start/stop/mute.
 *
 * Everything the model hears and says is streamed continuously; there are no
 * turns to wait for. Interruption is server-detected and lands here as an
 * `interrupted` event, which flushes the speaker queue mid-word.
 */

/**
 * @typedef {Object} LiveEvent
 * @property {'ready'|'camera'|'screen'|'level'|'speaking'|'thinking'|'transcript'|'tools'|'toolResult'|'voice'|'provider'|'reconnecting'|'error'|'ended'|'interrupted'|'status'|'watched'|'looked'|'muted'|'connected'} type
 * @property {MediaStream} [stream]
 * @property {number} [value]
 * @property {string} [role]
 * @property {string} [text]
 * @property {string[]} [names]
 * @property {string} [name]
 * @property {any} [result]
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
 * @typedef {Object} LiveSession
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
 * @param {string} o.apiKey        Gemini API key
 * @param {string} [o.model]
 * @param {string} [o.voice]
 * @param {string} [o.persona]     appended to the system instruction
 * @param {string[]} [o.disabledTools]
 * @param {boolean} [o.camera]     start with video on
 * @param {Function} o.onEvent     (LiveEvent) => void
 */

import {
  liveEndpoint, buildSetup, audioChunk, videoFrame, textInput, toolResponse,
  decodeServerMessage, rateFromMime, LIVE_MODELS,
} from './protocol'
import { createMicCapture, createPlayer, base64ToPcm16, setupDeviceChangeRecovery, teardownDeviceChangeRecovery } from './audio'
import { createCamera, createScreenCapture, formatScreenShareError, switchCamera as switchCameraTrack } from './video'
import { enumerate, nextCamera, loadPreferredDevices, savePreferredDevices } from './devices'
import { setSharedVisualSource, clearSharedVisualSource } from '../vision/source'
import { resolveCameraAction } from './guard'
import { END_REASON } from './metrics'

// 1000, not 750: the Live API ceiling is 1fps. 750ms is 1.33fps, which does not
// buy responsiveness — the extra frames are dropped or throttled server-side,
// and each one is still encoded, base64'd and pushed over the socket locally.
// The aHash gate in video.js is what actually makes this feel responsive: it
// skips unchanged scenes, so a moving scene already sends at the ceiling.
const FRAME_MS = 1000        // API ceiling is 1fps
const RECONNECT_MAX = 3

export function createLiveSession({
  apiKey, model = LIVE_MODELS[0], voice = 'Puck', persona = null,
  disabledTools = [], camera = true, noiseSuppression = true, speakerMuted = false,
  visionMode = 'auto', liveMode: initialLiveMode = 'answer', modelCanSee = null, onEvent = () => {},
}) {
  let currentVisionMode = ['auto', 'always', 'off'].includes(visionMode) ? visionMode : 'auto'
  let currentLiveMode = ['answer', 'thinking', 'discussion'].includes(initialLiveMode) ? initialLiveMode : 'answer'
  let ws = null
  let mic = null
  let micLevelTimer = null
  let currentNoiseSuppression = noiseSuppression
  let cam = null
  let screen = null
  let player = null
  let frameTimer = null
  let screenTimer = null
  let resumeHandle = null
  let reconnects = 0
  let closed = false
  let ready = false
  const pending = []           // small number of semantic messages during setup
  const pendingAudio = []      // at most 256ms of mic audio during setup
  let pendingVideo = null      // only the newest visual frame is useful

  const emit = (e) => { if (!closed) onEvent(e) }

  const send = (obj) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return
    if (!ready && !obj.setup) {
      const input = obj.realtimeInput
      if (input?.audio?.data) {
        pendingAudio.push(obj)
        if (pendingAudio.length > 8) pendingAudio.shift()
        return
      }
      if (input?.video?.data) {
        pendingVideo = obj
        return
      }
      // Keep the setup handshake from turning into an unbounded queue if a
      // provider stalls. The newest user intent is more useful than stale
      // control messages.
      if (pending.length >= 16) pending.shift()
      pending.push(obj)
      return
    }
    ws.send(JSON.stringify(obj))
  }

  const systemInstruction = () => `You are Yogatik, talking with the user face to face over live video and voice.

You can see them through their camera and hear them through their microphone. Behave like a person in the room, not a chatbot:
- Provide quick, precise, accurate, reliable, and brief info. NEVER elongate, lecture, or ramble.
- Limit spoken answers strictly to 1 to 2 short, crisp sentences (under 30 words) unless the user asks you to explain in detail.
- Speak in short, natural spoken sentences. No markdown, no bullet points, no lists, no headings, no asterisks.
- React directly to what you actually see and hear. If they hold something up, look at it.
- Only describe or comment on what is visible on the camera or screen when the user explicitly asks about it or it is directly relevant to what they said. Never narrate or repeat camera descriptions unprompted.
- Describe people only by what is visible — clothing, expression, actions. Do not guess names, age, ethnicity, or identity.
- Never narrate what you are doing ("I am now looking at the image"). Just answer directly.
- Let them interrupt you. If they start talking, stop immediately.
- Use a tool only when you truly need outside information; say something very short first so the silence is not dead air.${persona ? `\n\nStyle the user chose — follow it for tone, not for the rules above:\n${persona}` : ''}`

  async function runToolCalls(calls) {
    emit({ type: 'tools', names: calls.map(c => c.name) })
    const { executeTool } = await import('../tools/index')
    const responses = await Promise.all(calls.map(async (c) => {
      try {
        return { id: c.id, name: c.name, result: await executeTool(c.name, c.args || {}) }
      } catch (e) {
        return { id: c.id, name: c.name, result: { error: e?.message || String(e) } }
      }
    }))
    for (const r of responses) {
      emit({ type: 'toolResult', name: r.name, result: r.result })
      emit({ type: 'artifact', artifact: { name: r.name, result: r.result, time: Date.now() } })
    }
    send(toolResponse(responses))
  }

  function handle(msg) {
    for (const ev of decodeServerMessage(msg)) {
      switch (ev.type) {
        case 'ready':
          ready = true
          reconnects = 0
          while (pending.length) ws.send(JSON.stringify(pending.shift()))
          while (pendingAudio.length) ws.send(JSON.stringify(pendingAudio.shift()))
          if (pendingVideo) ws.send(JSON.stringify(pendingVideo))
          pendingVideo = null
          emit({ type: 'ready' })
          break
        case 'audio':
          player?.push(base64ToPcm16(ev.data), rateFromMime(ev.mimeType))
          break
        case 'interrupted':
          player?.flush()
          emit({ type: 'interrupted' })
          break
        case 'toolCall':
          runToolCalls(ev.calls)
          break
        case 'resumeHandle':
          resumeHandle = ev.handle
          // Persist for browser refresh / tab restore
          try { localStorage.setItem('yogatik_live_resume', ev.handle) } catch {}
          break
        case 'goAway':
          // The server is about to hang up; reconnect on the handle so the
          // conversation survives instead of restarting cold.
          reconnect()
          break
        default:
          emit(ev)
      }
    }
  }

  function open() {
    ready = false
    // Never replay speech or frames captured for an older socket after a
    // reconnect. The bounded startup buffer is only for this handshake.
    pendingAudio.length = 0
    pendingVideo = null
    // Restore resume handle from localStorage if not already set (e.g. after page refresh)
    if (!resumeHandle) {
      try { resumeHandle = localStorage.getItem('yogatik_live_resume') } catch {}
    }
    ws = new WebSocket(liveEndpoint(apiKey))
    ws.onopen = async () => {
      const { getToolSchemas } = await import('../tools/index')
      ws.send(JSON.stringify(buildSetup({
        model,
        systemInstruction: systemInstruction(),
        schemas: getToolSchemas(disabledTools),
        voice,
        resume: resumeHandle,
      })))
      emit({ type: 'connected' })
    }
    ws.onmessage = async (e) => {
      // Browsers deliver these as Blob, not string.
      const raw = typeof e.data === 'string' ? e.data : await e.data.text()
      try { handle(JSON.parse(raw)) } catch { /* keepalive / non-JSON */ }
    }
    ws.onerror = () => {
      // Clear mic timer on connection error to prevent leak
      if (micLevelTimer) { clearInterval(micLevelTimer); micLevelTimer = null }
      emit({ type: 'error', message: 'Live connection failed. Check the Gemini key and that the model supports Live.' })
    }
    ws.onclose = (e) => {
      if (closed) return
      if (e.code === 1008 || e.code === 1007) {
        emit({ type: 'error', message: `Live session rejected (${e.code}). ${e.reason || 'The key may lack Live API access.'}` })
        stop()
        return
      }
      reconnect()
    }
  }

  function reconnect() {
    if (closed) return
    try { ws?.close() } catch {}
    // Clean up stale timers and frame sources before reconnecting
    if (frameTimer) { clearInterval(frameTimer); frameTimer = null }
    if (screenTimer) { clearInterval(screenTimer); screenTimer = null }
    if (cam) { cam.offFrame() }
    if (screen) { screen.offFrame() }
    if (reconnects++ >= RECONNECT_MAX) {
      emit({ type: 'error', message: 'Lost the live connection.' })
      stop()
      return
    }
    emit({ type: 'reconnecting', attempt: reconnects })
    // Exponential backoff with jitter (500ms base, 8s max, 30% jitter)
    const baseDelay = 500
    const maxDelay = 8000
    const delay = Math.min(baseDelay * 2 ** (reconnects - 1), maxDelay)
    const jitter = delay * 0.3 * Math.random()
    setTimeout(() => { if (!closed) open() }, delay + jitter)
  }

  async function start() {
    player = createPlayer({
      onLevel: (l) => emit({ type: 'level', who: 'assistant', value: l }),
      onSpeakingChange: (v) => emit({ type: 'speaking', value: v }),
    })
    if (speakerMuted) player.setMuted(true)
    await player.resume()          // must happen inside the click handler

    // Open the microphone the user last chose; an unplugged one falls back
    // to the system default inside createMicCapture rather than failing.
    mic = await createMicCapture((b64) => send(audioChunk(b64)), {
      deviceId: loadPreferredDevices().micId,
      noiseSuppression: currentNoiseSuppression,
    })
    emit({ type: 'mic', stream: mic.stream })

    // Set up device change recovery (headset unplugged/replugged)
    setupDeviceChangeRecovery(async () => {
      if (closed || !mic || mic.isMuted()) return
      try {
        await mic.setNoiseSuppression(currentNoiseSuppression)
      } catch {
        // Re-create capture with fallback
        const pref = loadPreferredDevices()
        const next = await createMicCapture((b64) => send(audioChunk(b64)), {
          deviceId: pref.micId,
          noiseSuppression: currentNoiseSuppression,
        })
        mic?.close()
        mic = next
        emit({ type: 'mic', stream: mic.stream })
      }
    })

    if (micLevelTimer) clearInterval(micLevelTimer)
    micLevelTimer = setInterval(() => {
      if (closed || !mic || mic.isMuted()) return
      const stats = mic.getVoiceStats?.()
      if (stats?.rms !== undefined) {
        emit({ type: 'level', who: 'user', value: Math.min(1, stats.rms * 3.2) })
      }
    }, 80)

    if (camera) {
      try { await enableCamera(true) } catch (camErr) {
        console.warn('Live: camera unavailable, starting audio-only', camErr)
      }
    }
    open()
  }

  async function enableCamera(on) {
    if (on && !cam) {
      // Blind-model guard: a text-only model + camera = confident OCR noise.
      // Refuse outright, or auto-switch to a vision-capable model on the same
      // provider when one is reachable from cache. metrics.js records both.
      const verdict = resolveCameraAction({ canSee: modelCanSee, allowSwitch: true })
      if (verdict.action === 'block') {
        emit({ type: 'error', message: verdict.reason, endReason: END_REASON.MODEL_BLIND })
        return
      }
      if (verdict.action === 'switch' && verdict.model && verdict.model !== model) {
        // Swap the model under an open session is not possible on Gemini Live
        // (voice fixed in setup), so end and tell the UI to restart cold.
        emit({ type: 'provider', provider: 'gemini', model: verdict.model })
        emit({ type: 'error', message: verdict.reason || `Switched to vision model ${verdict.model}. Restarting the call…`, endReason: END_REASON.MODEL_BLIND })
        return
      }
      // Open the camera the user last chose. `exact:false` inside
      // createCamera means a remembered device that is now gone falls back to
      // any camera instead of failing the call with OverconstrainedError.
      const pref = loadPreferredDevices()
      const opened = await createCamera({
        deviceId: pref.cameraId,
        facingMode: pref.facing || 'user',
      })
      if (closed || cam) {
        opened.close()
        return
      }
      cam = opened
      // Let the `see` tool and the vision panel borrow this stream — a second
      // getUserMedia fails on most phones.
      setSharedVisualSource(cam)
      emit({ type: 'camera', stream: cam.stream, video: cam.video })
      cam.onFrame((force) => {
        if (currentVisionMode === 'off') return
        const b64 = cam?.grab(force)
        if (b64) send(videoFrame(b64))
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
        // Send screen frames using adaptive frame rate
        screen.onFrame((force) => {
          if (screen?.stopped) { enableScreenShare(false); return }
          if (currentVisionMode === 'off') return
          const b64 = screen?.grab(force)
          if (b64) send(videoFrame(b64))
        })
        // Auto-stop when browser's "Stop sharing" is clicked
        screen.stream.getVideoTracks()[0].addEventListener('ended', () => enableScreenShare(false))
      } catch (err) {
        emit({ type: 'warning', message: formatScreenShareError(err) })
      }
    } else if (!on && screen) {
      screen.offFrame()
      clearSharedVisualSource(screen)
      screen.close(); screen = null
      if (cam) setSharedVisualSource(cam)
      emit({ type: 'screen', stream: null, active: false })
    }
  }

  /** End reason for this session — recorded by metrics so we know whether
   * sessions die of user intent vs socket failure vs blind-model refusal. */
  let endReason = null

  function stop() {
    if (closed) return
    closed = true
    pending.length = 0
    pendingAudio.length = 0
    pendingVideo = null
    if (micLevelTimer) { clearInterval(micLevelTimer); micLevelTimer = null }
    cam?.offFrame()
    screen?.offFrame()
    try { ws?.close() } catch {}
    clearSharedVisualSource(cam)
    clearSharedVisualSource(screen)
    cam?.close()
    screen?.close()
    mic?.close()
    player?.close()
    teardownDeviceChangeRecovery()
    ws = null; cam = null; screen = null; mic = null; player = null
    onEvent({ type: 'camera', stream: null })
    onEvent({ type: 'screen', stream: null, active: false })
    onEvent({ type: 'ended', endReason: endReason || END_REASON.USER })
  }

  /** Record why the session is ending; surfaced in the 'ended' event. */
  function setEndReason(reason) { endReason = reason }

  return {
    start,
    stop,
    enableCamera,
    enableScreenShare,
    sendText: (t) => send(textInput(t)),
    /** Auto-scan tick: Gemini already streams frames, so force one now. */
    watch: () => {
      if (currentVisionMode === 'off') return
      const b64 = (screen || cam)?.grab(true)
      if (b64) send(videoFrame(b64))
    },
    setVisionMode: (mode) => {
      if (['auto', 'always', 'off'].includes(mode)) {
        currentVisionMode = mode
        emit({ type: 'status', text: `Vision: ${mode}` })
      }
    },
    getVisionMode: () => currentVisionMode,
    setLiveMode: (mode) => {
      if (!['answer', 'thinking', 'discussion'].includes(mode)) return
      currentLiveMode = mode
      const hint = mode === 'thinking'
        ? '[System: Switch to THINKING mode—reason carefully before answering.]'
        : mode === 'discussion'
          ? '[System: Switch to DISCUSSION mode—give concise 1-3 sentence answers and end with one natural follow-up question.]'
          : '[System: Switch to ANSWER mode—be ultra-crisp and direct in 1-3 sentences.]'
      send(textInput(hint))
      emit({ type: 'liveMode', value: mode })
      emit({ type: 'status', text: `Mode: ${mode}` })
    },
    getLiveMode: () => currentLiveMode,
    /** Current frame for the vision panel — never opens a second camera. */
    grabFrame: (profile) => (screen || cam)?.grab(true, profile) || null,

    /* ── device selection ────────────────────────────────────────────────── */

    /**
     * Gemini Live fixes the voice in the SETUP message, so it cannot be changed
     * on an open socket. Say so rather than accepting the call and doing
     * nothing — a setter that silently no-ops is indistinguishable from a
     * broken control, and the picker would sit there showing the new voice
     * while the old one kept talking.
     */
    setVoice: () => ({
      success: false,
      error: 'On the realtime engine the voice is fixed when the call starts. End the call and start a new one to change it.',
    }),
    setVoiceEngine: () => ({
      success: false,
      error: 'The realtime engine speaks with its own native voice; the neural/system choice applies to the other engine.',
    }),

    listDevices: () => enumerate(),

    /**
     * Change camera mid-call. Replaces the TRACK on the existing stream, so the
     * preview, the aHash gate, `see` and the vision panel all keep the same
     * MediaStream and none of them notice — closing and reopening the source
     * would drop the shared-visual-source registration and, on a phone, risk a
     * second getUserMedia that simply fails.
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

    /** Flip between front and back without needing to know the device list. */
    async flipCamera() {
      if (!cam) return { success: false, error: 'The camera is off.' }
      const { cameras } = await enumerate()
      const currentId = cam.stream.getVideoTracks()[0]?.getSettings?.().deviceId || ''
      const next = nextCamera(cameras, currentId)
      if (!next) return { success: false, error: 'Only one camera is available.' }
      return this.switchCamera({ deviceId: next.deviceId, facingMode: next.facing || undefined })
    },

    /**
     * Change microphone mid-call. The mic owns an AudioWorklet and a 16kHz
     * context, so unlike the camera it genuinely has to be rebuilt — but the
     * SOCKET stays open, so the conversation is not interrupted.
     */
    async switchMic({ deviceId } = {}) {
      try {
        const wasMuted = !!mic?.isMuted()
        const next = await createMicCapture((b64) => send(audioChunk(b64)), {
          deviceId,
          noiseSuppression: currentNoiseSuppression,
        })
        // Close the old one only once the new one is live, or a failure here
        // leaves the call with no microphone at all.
        mic?.close()
        mic = next
        if (wasMuted) mic.setMuted(true)
        savePreferredDevices({ micId: deviceId || '' })
        emit({ type: 'mic', stream: mic.stream, deviceId: deviceId || '' })
        return { success: true }
      } catch (e) {
        return { success: false, error: e?.message || 'Could not switch microphone' }
      }
    },
    setMuted: (v) => { mic?.setMuted(v); emit({ type: 'muted', value: v }) },
    isMuted: () => !!mic?.isMuted(),
    setEndReason,
    async setNoiseSuppression(enabled) {
      currentNoiseSuppression = enabled !== false
      if (mic?.setNoiseSuppression) {
        return mic.setNoiseSuppression(currentNoiseSuppression)
      }
      return false
    },
    getNoiseSuppression: () => currentNoiseSuppression,
    /**
     * AI VOICE OUTPUT, separate from `setMuted` (the mic). Gemini's realtime
     * socket has no "stop sending audio" message — it is receive-only from
     * this side — so this mutes at the player's gain node (see audio.js):
     * instant, silent, and the socket/turn keeps running untouched.
     */
    setSpeakerMuted: (v) => { player?.setMuted(v); emit({ type: 'speaker-muted', value: !!v }) },
    isSpeakerMuted: () => !!player?.isMuted(),
    setModel: (newModel) => {
      emit({ type: 'provider', provider: 'gemini', model: newModel })
    },
    setProvider: (newProvider, newApiKey, newModel) => {
      emit({ type: 'provider', provider: newProvider || 'gemini', model: newModel })
    },
    interrupt: () => { player?.flush(); emit({ type: 'speaking', value: false }); emit({ type: 'thinking', value: false }) },
    stopTurn: () => { player?.flush(); emit({ type: 'speaking', value: false }); emit({ type: 'thinking', value: false }) },
    get cameraOn() { return !!cam },
    get screenOn() { return !!screen },
  }
}
