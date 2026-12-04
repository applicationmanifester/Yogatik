/**
 * Lip-sync / mouth-automation system for cartoon characters.
 *
 * Drives mouth shapes on sprite actors using Kokoro TTS phoneme timing.
 * Kokoro's generate() can return phoneme timestamps; we bucket them into
 * mouth shapes (open / closed / wide / round / smile) and emit per-frame
 * mouthState that drawAnimation or a sprite drawFn can read.
 *
 * Usage:
 *   const ls = new LipSync();
 *   ls.setPhonemes(phonemes);  // [{ phoneme: 'AA', start: 0.1, end: 0.3 }, ...]
 *   const mouth = ls.mouthStateAt(t); // { shape: 'open', openness: 0.8 }
 */

/** Map Kokoro-ish phonemes to mouth shapes. */
const PHONEME_TO_SHAPE = {
  // Vowels — open wide
  'AA': 'open', 'AE': 'open', 'AH': 'open', 'AO': 'round', 'AW': 'round',
  'AY': 'wide', 'EH': 'wide', 'ER': 'round', 'EY': 'wide', 'IH': 'wide',
  'IY': 'wide', 'OW': 'round', 'OY': 'wide', 'UH': 'round', 'UW': 'round',
  // Consonants — closed / narrow
  'B': 'closed', 'P': 'closed', 'M': 'closed',
  'D': 'wide', 'T': 'wide', 'N': 'wide',
  'F': 'wide', 'V': 'wide',
  'TH': 'wide', 'DH': 'wide',
  'S': 'wide', 'Z': 'wide', 'SH': 'wide', 'ZH': 'wide',
  'K': 'closed', 'G': 'closed',
  'CH': 'wide', 'JH': 'wide',
  'L': 'wide', 'R': 'round',
  'W': 'round', 'Y': 'wide',
  'H': 'open',
  // Pauses / silence
  '_': 'closed', 'sil': 'closed', 'sp': 'closed',
};

/** Openness per mouth shape (0 = closed, 1 = fully open). */
const SHAPE_OPENNESS = {
  closed: 0.05,
  round: 0.45,
  wide: 0.7,
  open: 1.0,
};

/**
 * Bucket a phoneme into a mouth shape.
 */
export function phonemeToShape(phoneme) {
  if (!phoneme) return 'closed';
  const key = String(phoneme).replace(/[0-9]/g, ''); // strip stress markers
  return PHONEME_TO_SHAPE[key] ?? (key.length === 1 ? 'closed' : 'wide');
}

/**
 * LipSync engine.
 *
 * Feeds phoneme timestamp events and interpolates mouth state at any time t.
 */
export class LipSync {
  constructor() {
    this.phonemes = []; // [{ phoneme, start, end, shape }]
    this.lastShape = 'closed';
    this.lastOpenness = 0.05;
  }

  /**
   * Set phoneme list from TTS output.
   * Accepts [{ phoneme, start, end }] or Kokoro-style objects.
   */
  setPhonemes(phonemes) {
    this.phonemes = (phonemes || [])
      .map(p => ({
        phoneme: p.phoneme || p.phone || p.symbol || '',
        start: Number(p.start ?? p.begin ?? 0),
        end: Number(p.end ?? p.endTime ?? p.start ?? 0),
      }))
      .map(p => ({ ...p, shape: phonemeToShape(p.phoneme) }))
      .sort((a, b) => a.start - b.start);
    return this;
  }

  /** Get mouth state at time t (seconds). */
  mouthStateAt(t) {
    if (!this.phonemes.length) {
      return { shape: this.lastShape, openness: this.lastOpenness };
    }

    // Find active phoneme at t
    let active = null;
    for (const p of this.phonemes) {
      if (t >= p.start && t <= p.end) {
        active = p;
        break;
      }
    }

    if (!active) {
      // Between phonemes — hold last or blend toward closed
      const last = this.phonemes[this.phonemes.length - 1];
      if (t > last.end) {
        return { shape: 'closed', openness: SHAPE_OPENNESS.closed };
      }
      return { shape: this.lastShape, openness: this.lastOpenness };
    }

    // Interpolate openness within the phoneme for coarticulation feel
    const span = Math.max(1e-6, active.end - active.start);
    const u = (t - active.start) / span;
    const base = SHAPE_OPENNESS[active.shape] ?? SHAPE_OPENNESS.wide;
    // Slight open->close curve within each phoneme so mouths don't snap
    const openness = base * (0.7 + 0.3 * Math.sin(u * Math.PI));

    this.lastShape = active.shape;
    this.lastOpenness = openness;
    return { shape: active.shape, openness };
  }

  /** Get mouth state for a normalized scene progress (0..1) given scene duration. */
  mouthStateAtProgress(progress, sceneSec) {
    return this.mouthStateAt(progress * sceneSec);
  }
}

/**
 * Build a LipSync from synthesizeScene's cues + raw Kokoro phonemes.
 * If Kokoro didn't return phonemes, synthesize crude ones from cue timing.
 */
export function buildLipSyncFromCues(cues, pcmDurationSec, { phonemes } = {}) {
  const ls = new LipSync();

  if (phonemes && phonemes.length) {
    ls.setPhonemes(phonemes);
    return ls;
  }

  // Fallback: derive open/close rhythm from subtitle cue boundaries.
  const events = [];
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    const next = cues[i + 1];
    // Mouth open during the cue, closed briefly between cues.
    events.push({ phoneme: 'AA', start: c.start, end: c.end });
    if (next) {
      events.push({ phoneme: '_', start: c.end, end: Math.min(next.start, c.end + 0.12) });
    }
  }
  ls.setPhonemes(events);
  return ls;
}
export {};