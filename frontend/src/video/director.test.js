import { describe, it, expect } from 'vitest'
import { directFilm } from './director'
import { gradePixels } from './draw'
import { synthesizeBed } from './audio'

describe('director mode', () => {
  it('preserves explicit shot and audio choices', () => {
    const film = directFilm({ director_mode: true, soundtrack: 'none', fps: 30,
      scenes: [{}, { camera: 'fixed' }, { motion_prompt: 'aerial view' }, {}].map(s => ({ type: 'animation', ...s })) })
    expect(film.soundtrack).toBe('none')
    expect(film.fps).toBe(30)
    expect(film.scenes[0].camera).toContain('establishing')
    expect(film.scenes[1].camera).toBe('fixed')
    expect(film.scenes[2].camera).toBeUndefined()
    expect(film.scenes[3].camera).toContain('reveal')
  })

  it('grades RGB independently and invalidates changed curves without touching alpha', () => {
    const pixels = new Uint8ClampedArray([10, 20, 30, 40])
    gradePixels(pixels, { rCurve: '0/1 1/0' })
    gradePixels(pixels, { gCurve: '0/1 1/0' })
    expect([...pixels]).toEqual([245, 235, 30, 40])
  })

  it('renders a score with clean edges and headroom across chord changes', () => {
    const score = synthesizeBed(13, 8000, { style: 'cinematic' })
    expect(score.length).toBe(104000)
    expect(Math.abs(score[0]) + Math.abs(score.at(-1))).toBe(0)
    const peak = score.reduce((m, x) => Math.max(m, Math.abs(x)), 0)
    expect(peak).toBeGreaterThan(0.05)
    expect(peak).toBeLessThan(0.5)
  })
})
