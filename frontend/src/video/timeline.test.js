import { describe, it, expect } from 'vitest'
import { normalizeSpec, frameAt, wrapText, stagger, coverFit, splitLongVideoScenes, clipFrameAt, motionSegmentAt, LIMITS, THEMES, SCENE_TYPES } from './timeline'

const spec = (over = {}) => normalizeSpec({
  scenes: [
    { type: 'title', text: 'Hello', duration: 2 },
    { type: 'text', bullets: ['a', 'b'], duration: 3 },
  ],
  ...over,
})

describe('normalizeSpec', () => {
  // A model that guesses the scene shape used to get a SILENTLY BLANK video:
  // a scene with no `type` defaulted to "text" with no heading and no bullets,
  // so nothing was drawn, nothing was reported, and the model retried with ever
  // worse arguments — ten rounds of it, in the field.
  it('rejects a scene carrying no recognisable content', () => {
    expect(() => normalizeSpec({ scenes: [{ duration: 3 }] })).toThrow(/scene 1/i)
  })

  it('names the unknown field a guessing model invented', () => {
    expect(() => normalizeSpec({
      scenes: [{ duration: 3, elements: [{ type: 'text', content: 'Hi' }] }],
    })).toThrow(/elements/)
  })

  it('lists the valid scene types in the error', () => {
    expect(() => normalizeSpec({ scenes: [{}] })).toThrow(/title|text|image|bars/)
  })

  it('still accepts a typed scene with real content', () => {
    const s = normalizeSpec({ scenes: [{ type: 'title', text: 'Hello', duration: 2 }] })
    expect(s.scenes).toHaveLength(1)
  })

  it('still accepts an untyped scene that HAS content (back-compat)', () => {
    const s = normalizeSpec({ scenes: [{ heading: 'H', bullets: ['a'], duration: 2 }] })
    expect(s.scenes[0].type).toBe('text')
  })

  it('lays scenes end to end in frames', () => {
    const s = spec({ fps: 30 })
    expect(s.scenes[0]).toMatchObject({ startFrame: 0, endFrame: 60 })
    expect(s.scenes[1]).toMatchObject({ startFrame: 60, endFrame: 150 })
    expect(s.totalFrames).toBe(150)
    expect(s.durationSec).toBe(5)
  })

  it('forces even dimensions — H.264 rejects odd ones', () => {
    const s = spec({ width: 1281, height: 721 })
    expect(s.width % 2).toBe(0)
    expect(s.height % 2).toBe(0)
  })

  it('clamps fps and rejects an overlong scene instead of trusting the model', () => {
    const s = spec({ fps: 999, scenes: [{ type: 'title', text: 'x', duration: 179 }] })
    expect(s.fps).toBe(LIMITS.maxFps)
    expect(s.scenes[0].seconds).toBeLessThanOrEqual(LIMITS.maxSceneSec)
    expect(() => spec({ fps: 999, scenes: [{ type: 'title', text: 'x', duration: 9999 }] }))
      .toThrow(/maximum is 180s/i)
  })

  it('rejects specs it cannot render', () => {
    expect(() => normalizeSpec({ scenes: [] })).toThrow(/at least one scene/i)
    expect(() => normalizeSpec({ scenes: [{ type: 'hologram' }] })).toThrow(/unknown type/i)
    expect(() => normalizeSpec({ scenes: [{ type: 'image' }] })).toThrow(/image_url/)
    expect(() => normalizeSpec({ scenes: [{ type: 'bars' }] })).toThrow(/data/)
  })

  it('refuses a video longer than the cap', () => {
    const many = Array.from({ length: 20 }, () => ({ type: 'title', text: 'x', duration: 30 }))
    expect(() => normalizeSpec({ scenes: many })).toThrow(/longer than/i)
  })
})

describe('long-form render batching', () => {
  it('splits a two-hour 30-second scene plan into ordered encoder-safe parts', () => {
    const scenes = Array.from({ length: 240 }, (_, index) => ({ id: index, duration: 30 }))
    const batches = splitLongVideoScenes(scenes)
    expect(batches).toHaveLength(60)
    expect(batches.every(batch => batch.length === 4)).toBe(true)
    expect(batches.flat().map(scene => scene.id)).toEqual(scenes.map(scene => scene.id))
    expect(batches.every(batch => batch.reduce((sum, scene) => sum + scene.duration, 0) <= 120)).toBe(true)
  })

  it('honors the per-render scene count even when scenes are very short', () => {
    const scenes = Array.from({ length: 85 }, (_, id) => ({ id, duration: 1 }))
    const batches = splitLongVideoScenes(scenes)
    expect(batches.map(batch => batch.length)).toEqual([40, 40, 5])
  })
})

describe('motion clip frame timing', () => {
  it('holds the final source frame when a shot outlasts its footage', () => {
    expect(clipFrameAt(10, 6, 25, false)).toEqual({ time: 4, index: 24 })
  })

  it('loops only when requested and keeps timestamps inside the clip', () => {
    const looped = clipFrameAt(4.5, 6, 25, true)
    expect(looped.time).toBeCloseTo(1 / 3)
    expect(looped.index).toBe(2)
    expect(clipFrameAt(10, 6, 25, true).index).toBe(10)
  })
})

describe('multi-clip motion scenes', () => {
  const segments = [
    { id: 'opening', duration_sec: 3, fps: 24 },
    { id: 'continuation', duration_sec: 2, fps: 24 },
  ]

  it('moves from one generated motion clip to the next at the exact boundary', () => {
    expect(motionSegmentAt(2.99, segments)).toMatchObject({ index: 0 })
    expect(motionSegmentAt(2.99, segments).local_time).toBeCloseTo(3 - 1 / 24)
    expect(motionSegmentAt(3, segments)).toMatchObject({ index: 1, local_time: 0 })
    expect(motionSegmentAt(4.5, segments)).toMatchObject({ index: 1, local_time: 1.5 })
  })

  it('holds the last frame after incomplete motion and loops the whole sequence only when requested', () => {
    expect(motionSegmentAt(20, segments)).toMatchObject({ index: 1 })
    expect(motionSegmentAt(20, segments).local_time).toBeCloseTo(2 - 1 / 24)
    expect(motionSegmentAt(5.5, segments, true)).toMatchObject({ index: 0, local_time: 0.5 })
    expect(motionSegmentAt(0, [])).toBeNull()
  })
})

describe('frameAt', () => {
  it('maps a frame to its scene and progress', () => {
    const s = spec({ fps: 30, transition: 'cut' })
    expect(frameAt(s, 0)).toMatchObject({ index: 0, t: 0 })
    expect(frameAt(s, 59).t).toBeCloseTo(1, 5)
    expect(frameAt(s, 60)).toMatchObject({ index: 1, t: 0 })
  })

  it('clamps out-of-range frames rather than returning undefined', () => {
    const s = spec()
    expect(frameAt(s, -5).index).toBe(0)
    expect(frameAt(s, 99999).index).toBe(s.scenes.length - 1)
  })

  it('fades in at every cut and out at the very end', () => {
    const s = spec({ fps: 30, fade: 0.5 })
    expect(frameAt(s, 0).alpha).toBe(0)              // start of scene 1
    expect(frameAt(s, 60).alpha).toBe(0)             // start of scene 2
    expect(frameAt(s, 30).alpha).toBe(1)             // mid-scene, fully lit
    expect(frameAt(s, s.totalFrames - 1).alpha).toBe(0)
  })

  it('does not fade when transition is cut', () => {
    const s = spec({ transition: 'cut' })
    expect(frameAt(s, 0).alpha).toBe(1)
  })
})

describe('layout helpers', () => {
  const measure = (str) => str.length * 10   // 10px per character

  it('wraps on width and preserves explicit newlines', () => {
    expect(wrapText('aaa bbb ccc', 70, measure)).toEqual(['aaa bbb', 'ccc'])
    expect(wrapText('one\ntwo', 1000, measure)).toEqual(['one', 'two'])
  })

  it('never loses a word that is wider than the line', () => {
    expect(wrapText('supercalifragilistic', 50, measure)).toEqual(['supercalifragilistic'])
  })

  it('staggers items so later ones arrive later', () => {
    expect(stagger(0, 3, 5)).toBe(0)
    expect(stagger(1, 3, 5)).toBe(1)
    expect(stagger(0.3, 0, 5)).toBeGreaterThan(stagger(0.3, 3, 5))
  })

  it('cover-fits without letterboxing', () => {
    const box = coverFit(100, 100, 1280, 720)
    expect(box.w).toBeGreaterThanOrEqual(1280)
    expect(box.h).toBeGreaterThanOrEqual(720)
    expect(box.x).toBeCloseTo((1280 - box.w) / 2, 5)
  })
})

describe('themes, new scene types, and cross-dissolve prev state', () => {
  it('resolves named theme presets and supports split & steps scenes', () => {
    expect(SCENE_TYPES).toContain('split')
    expect(SCENE_TYPES).toContain('steps')
    const s = normalizeSpec({
      theme: 'ocean',
      scenes: [
        { type: 'split', heading: 'Overview', bullets: ['Fast', 'Local'], align: 'right' },
        { type: 'steps', heading: 'How it works', steps: ['Step 1', 'Step 2', 'Step 3'] },
      ],
    })
    expect(s.theme).toEqual(THEMES.ocean)
    expect(s.scenes).toHaveLength(2)
  })

  it('provides prev scene info during inter-scene cross-dissolve windows', () => {
    const s = spec({ fps: 30, fade: 0.5 })
    expect(frameAt(s, 0).prev).toBeUndefined()
    const seam = frameAt(s, 62) // inside scene 2's 15-frame fade window
    expect(seam.index).toBe(1)
    expect(seam.prev).toBeDefined()
    expect(seam.prev.index).toBe(0)
    expect(seam.alpha).toBeGreaterThan(0)
    expect(seam.alpha).toBeLessThan(1)
  })

  it('normalizes animation scenes with motion_prompt and actors', () => {
    expect(SCENE_TYPES).toContain('animation')
    const s = normalizeSpec({
      scenes: [{
        type: 'animation',
        motion_prompt: 'A rocket blasts through deep space beside a ringed planet',
        actors: [{ id: 'ship', action: 'blasts across frame' }],
      }],
    })
    expect(s.scenes[0].type).toBe('animation')
    expect(s.scenes[0].motion_prompt).toContain('rocket')
    expect(s.scenes[0].actors).toHaveLength(1)
  })

  it('accepts a generated animated WebP as an animation footage plate', () => {
    const s = normalizeSpec({ scenes: [{
      type: 'animation',
      duration: 4,
      motion_clip_url: 'blob:generated-motion.webp',
      motion_clip_fps: 6,
      actors: [],
    }] })
    expect(s.scenes[0]).toMatchObject({
      motion_clip_url: 'blob:generated-motion.webp',
      motion_clip_fps: 6,
    })
    const persisted = normalizeSpec({ scenes: [{ type: 'animation', motion_clip_media_id: 'media-42' }] })
    expect(persisted.scenes[0].motion_clip_media_id).toBe('media-42')
  })

  it('carries cast appearance into every referenced shot, rejects legacy 2D fields, and rejects unknown cast IDs', () => {
    const cast = [{
      id: 'maya',
      name: 'Maya',
      visual_description: 'curly dark hair, crimson jacket, round glasses',
      design_lock: 'keep curly hair and glasses consistent',
    }]
    const film = normalizeSpec({
      characters: cast,
      scenes: [
        { type: 'animation', motion_prompt: 'Maya enters the cafe', actors: [{ character_id: 'maya', action: 'walks through the doorway', arc_stage: 'setup' }] },
        { type: 'animation', motion_prompt: 'Maya reads the note', actors: [{ character_id: 'maya', action: 'frowns at the letter', arc_stage: 'pressure' }] },
      ],
    })

    expect(film.characters).toEqual(cast)
    expect(film.scenes[0].actors[0]).toMatchObject({
      id: 'maya', visual_description: 'curly dark hair, crimson jacket, round glasses', action: 'walks through the doorway', arc_stage: 'setup',
    })
    expect(film.scenes[1].actors[0]).toMatchObject({
      id: 'maya', design_lock: 'keep curly hair and glasses consistent', action: 'frowns at the letter', arc_stage: 'pressure',
    })
    expect(() => normalizeSpec({
      characters: cast,
      scenes: [{ type: 'animation', actors: [{ character_id: 'maya', x: 0.2, y: 0.75, pose: 'walk' }] }],
    })).toThrow(/no longer supported/i)
    expect(() => normalizeSpec({
      scenes: [{ type: 'animation', motion_prompt: 'Ball bounces', bodies: [{ id: 'b1' }] }],
    })).toThrow(/no longer supported/i)
    expect(() => normalizeSpec({
      characters: cast,
      scenes: [{ type: 'animation', actors: [{ character_id: 'unknown' }] }],
    })).toThrow('Define it once in characters[]')
  })

  it('resolves aspect_ratio presets, expanded themes, styles, and transitions', () => {
    const shorts = normalizeSpec({
      aspect_ratio: '9:16',
      theme: 'cyberpunk',
      style: 'neon',
      transition: 'slide-left',
      scenes: [{ type: 'animation', motion_prompt: 'A neon car races down a rain-slicked city street' }],
    })
    expect(shorts.width).toBe(720)
    expect(shorts.height).toBe(1280)
    expect(shorts.theme).toEqual(THEMES.cyberpunk)
    expect(shorts.style).toBe('neon')
    expect(shorts.transition).toBe('slide-left')

    const square = normalizeSpec({
      aspect_ratio: '1:1',
      theme: 'pastel',
      scenes: [{ type: 'title', text: 'Square' }],
    })
    expect(square.width).toBe(1080)
    expect(square.height).toBe(1080)
    expect(square.theme).toEqual(THEMES.pastel)
  })
})
