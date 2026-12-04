/**
 * The voice of a live call.
 *
 * Two engines behind one interface:
 *  - `system`  — speechSynthesis. Zero latency, zero download, robotic.
 *  - `neural`  — Kokoro-82M on-device (the same model that narrates rendered
 *                video), played through an AudioContext. Far better, ~90MB
 *                once, and a few hundred ms slower to start each clause.
 *
 * The neural engine cannot be used the moment a call opens (the weights are
 * still downloading), so it starts on the system voice and upgrades itself
 * mid-conversation the instant the model is ready. Waiting silently for 90MB
 * before answering the first question would be worse than a robotic sentence.
 *
 * Everything is queued: speak() is called once per clause as tokens stream in,
 * and clauses must be heard in order, never overlapped.
 */

/**
 * @typedef {Object} SpeakerEngine
 * @property {'system'|'neural'|'loading'} engine
 * @property {string} voice
 * @property {string} lang
 * @property {number} rate
 */

/**
 * @typedef {Object} Speaker
 * @property {Function} speak - Queue a clause. Order is preserved; overlapping speech is never allowed.
 * @property {Function} cancel - Barge-in: stop mid-word and drop everything still queued.
 * @property {Function} close - Clean up resources.
 * @property {Function} configure - Update voice/lang/rate/engine on the shared speaker without recreating it.
 * @property {boolean} speaking - Whether currently speaking.
 * @property {boolean} usingNeural - Whether neural engine is ready and in use.
 */

import { synthesize, loadNarrator, narratorCached, DEFAULT_VOICE } from '../video/speech'

/** How long a clause will wait for the neural voice before going robotic. */
const WAIT_WHEN_CACHED_MS = 400

/** Voice ids are engine-specific; this maps the neural ones to a system hint. */
const SYSTEM_HINT = {
  af_heart: /female|samantha|zira|aria|cortana|karen/i,
  af_nova: /female|samantha|zira|aria/i,
  am_michael: /male|david|guy|mark|james/i,
  am_puck: /male|david|guy|mark/i,
  bf_emma: /(en-gb|british).*female|hazel|sonia|susan/i,
  bm_george: /(en-gb|british).*male|george|ryan|richard/i,
}

export function createSpeaker({
  engine = 'neural',
  voice = DEFAULT_VOICE,
  lang = 'en-US',
  rate = 1.08,
  onStart = () => {},
  onEnd = () => {},
  onEngine = () => {},
  onLevel = () => {},
  // Injected in tests.
  synth = synthesize,
  preload = loadNarrator,
  cached = narratorCached,
} = {}) {
  let neuralReady = false
  let ready = null              // the in-flight load, so a clause can wait on it
  let cancelled = false
  let speaking = false
  let queue = []
  let pumping = false
  let audioCtx = null
  let current = null            // active AudioBufferSourceNode
  let speechEpoch = 0            // invalidates synthesis still loading after barge-in

  // Warm the model immediately. If it was downloaded in an earlier session it
  // decompresses in a second or two, so the first clause waits for it and the
  // user never hears the robot at all. Cold (~90MB), waiting would be rude, so
  // the call talks badly until it lands and upgrades mid-conversation.
  if (engine === 'neural') {
    onEngine('loading')  // NEW: notify UI immediately
    ready = preload()
      .then(() => { neuralReady = true; onEngine('neural'); return true })
      .catch(() => { onEngine('system'); return false })   // stay robotic, stay working
  }

  // Pre-warm the browser's speech synthesis engine, voice catalog, and OS audio thread
  if (typeof window !== 'undefined' && window.speechSynthesis) {
    try {
      window.speechSynthesis.getVoices()
      if (window.speechSynthesis.paused) window.speechSynthesis.resume()
      // Pre-warm audio thread in browser runtime only (disabled in Vitest unit test environment)
      const isVitest = typeof globalThis !== 'undefined' && Boolean(globalThis.process?.env?.VITEST || globalThis.__vitest__)
      if (typeof SpeechSynthesisUtterance !== 'undefined' && !isVitest) {
        const silent = new SpeechSynthesisUtterance(' ')
        silent.volume = 0.001
        window.speechSynthesis.speak(silent)
      }
    } catch { /* ignore */ }
  }

  const waitForNeural = async () => {
    if (neuralReady) return true
    if (!ready || !cached()) return false
    return Promise.race([
      ready,
      new Promise(resolve => setTimeout(() => resolve(false), WAIT_WHEN_CACHED_MS)),
    ])
  }

  let outputBus = null
  let outputAnalyser = null
  let outputTimeData = null

  const ctx = () => {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext
      audioCtx = new AC()
    }
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {})
    if (!outputBus && typeof audioCtx.createGain === 'function') {
      try {
        const gain = audioCtx.createGain()
        gain.gain.value = 1
        const comp = typeof audioCtx.createDynamicsCompressor === 'function'
          ? audioCtx.createDynamicsCompressor()
          : null
        if (comp) {
          comp.threshold.value = -18
          comp.knee.value = 12
          comp.ratio.value = 4
          comp.attack.value = 0.003
          comp.release.value = 0.15
        }
        const analyser = typeof audioCtx.createAnalyser === 'function'
          ? audioCtx.createAnalyser()
          : null
        if (analyser) {
          analyser.fftSize = 256
          outputAnalyser = analyser
          outputTimeData = new Float32Array(analyser.fftSize)
        }
        if (comp && analyser) {
          gain.connect(comp)
          comp.connect(analyser)
          analyser.connect(audioCtx.destination)
        } else if (comp) {
          gain.connect(comp)
          comp.connect(audioCtx.destination)
        } else if (analyser) {
          gain.connect(analyser)
          analyser.connect(audioCtx.destination)
        } else {
          gain.connect(audioCtx.destination)
        }
        outputBus = gain
      } catch {
        outputBus = null
        outputAnalyser = null
      }
    }
    return audioCtx
  }

  const activeUtterances = new Set()
  let pulseTimer = null

  const began = () => {
    if (!speaking) {
      speaking = true
      onStart()
      if (!pulseTimer) {
        pulseTimer = setInterval(() => {
          if (!speaking) { clearInterval(pulseTimer); pulseTimer = null; return }
          if (current && outputAnalyser && outputTimeData && typeof outputAnalyser.getFloatTimeDomainData === 'function') {
            outputAnalyser.getFloatTimeDomainData(outputTimeData)
            let sum = 0
            for (let i = 0; i < outputTimeData.length; i++) {
              sum += outputTimeData[i] * outputTimeData[i]
            }
            const rms = Math.sqrt(sum / outputTimeData.length)
            onLevel(Math.min(1, Math.max(0.08, rms * 3.8)))
            return
          }
          onLevel(0.35 + Math.random() * 0.35)
        }, 65)
      }
    }
  }

  function speakSystem(text) {
    return new Promise((resolve) => {
      const u = new SpeechSynthesisUtterance(text)
      u.lang = lang
      u.rate = rate
      const hint = SYSTEM_HINT[voice]
      if (hint && typeof speechSynthesis !== 'undefined' && speechSynthesis.getVoices) {
        const v = speechSynthesis.getVoices()
          .find(x => hint.test(`${x.name} ${x.lang}`) && x.lang.startsWith(lang.slice(0, 2)))
        if (v) u.voice = v
      }
      activeUtterances.add(u)
      const cleanup = () => {
        activeUtterances.delete(u)
        resolve()
      }
      u.onstart = began
      u.onend = cleanup
      u.onerror = cleanup

      if (typeof speechSynthesis !== 'undefined') {
        try {
          if (speechSynthesis.paused) speechSynthesis.resume()
        } catch {}
        speechSynthesis.speak(u)
      } else {
        resolve()
      }
    })
  }

  const prefetchedSynth = new Map()

  const synthClause = (text, neuralRate) => {
    const key = `${voice}|${neuralRate}|${text}`
    const cachedPromise = prefetchedSynth.get(key)
    if (cachedPromise) {
      prefetchedSynth.delete(key)
      return cachedPromise
    }
    return synth(text, { voice, speed: neuralRate })
  }

  const prefetchNextClause = () => {
    if (cancelled || !neuralReady || engine !== 'neural' || queue.length === 0) return
    const nextText = queue[0]
    if (!nextText) return
    const neuralRate = Math.min(rate, 1.2)
    const key = `${voice}|${neuralRate}|${nextText}`
    if (!prefetchedSynth.has(key)) {
      const p = Promise.resolve()
        .then(() => synth(nextText, { voice, speed: neuralRate }))
        .catch(() => null)
      prefetchedSynth.set(key, p)
      // Bound cache size
      if (prefetchedSynth.size > 4) {
        const firstKey = prefetchedSynth.keys().next().value
        prefetchedSynth.delete(firstKey)
      }
    }
  }

  async function speakNeural(text, epoch) {
    // Neural voice sounds unnatural above 1.2× speed; clamp it here so a
    // user-set rate of 1.3 does not produce chipmunk speech.
    const neuralRate = Math.min(rate, 1.2)
    // Pipeline: start synthesizing the next queued clause while this one plays
    const synthPromise = synthClause(text, neuralRate)
    prefetchNextClause()
    const res = await synthPromise
    const { pcm, sampleRate } = res || {}
    if (cancelled || epoch !== speechEpoch || !pcm?.length) return
    const ac = ctx()
    const buffer = ac.createBuffer(1, pcm.length, sampleRate)
    buffer.copyToChannel(pcm, 0)
    await new Promise((resolve) => {
      const src = ac.createBufferSource()
      src.buffer = buffer
      if (outputBus && typeof ac.createGain === 'function') {
        const clauseGain = ac.createGain()
        const now = ac.currentTime || 0
        clauseGain.gain.setValueAtTime(0.01, now)
        clauseGain.gain.linearRampToValueAtTime(1, now + 0.012)
        src.connect(clauseGain)
        clauseGain.connect(outputBus)
      } else {
        src.connect(ac.destination)
      }
      src.onended = () => { current = null; resolve() }
      current = src
      began()
      src.start()
      prefetchNextClause()
    })
  }

  return {
    /** Queue a clause. Order is preserved; overlapping speech is never allowed. */
    speak(text) {
      const line = String(text ?? '').trim()
      if (!line) return
      cancelled = false
      queue.push({ text: line, epoch: speechEpoch })
      if (!pumping) {
        pumping = true
        void (async () => {
          while (queue.length && !cancelled) {
            const item = queue.shift()
            if (!item || item.epoch !== speechEpoch) continue
            const { text: next, epoch } = item
            try {
              if (engine === 'neural' && await waitForNeural()) {
                if (cancelled || epoch !== speechEpoch) continue
                try {
                  await speakNeural(next, epoch)
                } catch {
                  if (!cancelled && epoch === speechEpoch) await speakSystem(next)
                }
              } else {
                if (!cancelled && epoch === speechEpoch) await speakSystem(next)
              }
            } finally {
              if (!cancelled && epoch === speechEpoch && queue.length === 0 && speaking) {
                speaking = false
                if (pulseTimer) { clearInterval(pulseTimer); pulseTimer = null }
                onLevel(0)
                onEnd()
              }
            }
          }
          pumping = false
        })().catch(() => { pumping = false })
      }
    },

    /** Barge-in: stop mid-word and drop everything still queued. */
    cancel() {
      cancelled = true
      speechEpoch++
      prefetchedSynth.clear()
      if (pulseTimer) { clearInterval(pulseTimer); pulseTimer = null }
      activeUtterances.clear()
      try { speechSynthesis.cancel() } catch { /* not started */ }
      try { current?.stop() } catch { /* already finished */ }
      current = null
      queue = []
      if (speaking) { speaking = false; onLevel(0); onEnd() }
      // Do NOT reset cancelled here — let the pump loop exit naturally
      // and the next speak() call will reset it
      return Promise.resolve()
    },

    close() {
      cancelled = true
      speechEpoch++
      if (pulseTimer) { clearInterval(pulseTimer); pulseTimer = null }
      activeUtterances.clear()
      try { speechSynthesis.cancel() } catch { /* not started */ }
      try { current?.stop() } catch { /* already finished */ }
      audioCtx?.close().catch(() => {})
      audioCtx = null
      outputBus = null
      outputAnalyser = null
      outputTimeData = null
    },

    /** Update voice/lang/rate (and engine) on the shared speaker without
     *  recreating it — otherwise a male/female change never took effect. */
    configure(opts = {}) {
      if (opts.voice != null) voice = opts.voice
      if (opts.lang != null) lang = opts.lang
      if (opts.rate != null) rate = opts.rate
      if (opts.onEnd) onEnd = opts.onEnd
      if (opts.engine && opts.engine !== engine) {
        engine = opts.engine
        if (engine === 'neural' && !neuralReady && !ready) {
          ready = preload()
            .then(() => { neuralReady = true; onEngine('neural'); return true })
            .catch(() => { onEngine('system'); return false })
        }
      }
    },

    get speaking() { return speaking },
    get usingNeural() { return engine === 'neural' && neuralReady },
  }
}

/**
 * One speaker for everything outside a call — the play button on a message and
 * the `tts` tool. Shared so a second click stops the first, rather than two
 * voices talking over each other.
 */
let shared = null
export function getSharedSpeaker(opts = {}) {
  if (!shared) shared = createSpeaker({ engine: 'neural', ...opts })
  else shared.configure(opts)   // apply the latest voice/lang/rate/engine choice
  return shared
}
export function stopSharedSpeaker() {
  shared?.cancel()
}

/** Recognition and the system voice should follow the browser, not the code. */
export function defaultLang() {
  if (typeof navigator === 'undefined') return 'en-US'
  const l = navigator.language || 'en-US'
  return /-/.test(l) ? l : `${l}-${l.toUpperCase()}`
}

/**
 * Pre-warm the neural voice (Kokoro-82M) at app load if cached.
 * Starts download in background without blocking — first clause will use neural
 * voice if ready, otherwise falls back to system.
 */
export async function prewarmNeuralVoice() {
  if (typeof window === 'undefined') return
  try {
    const { loadNarrator, narratorCached } = await import('../video/speech')
    if (!narratorCached()) return
    // Start download in background, don't await
    loadNarrator().catch(() => {})
  } catch {}
}
