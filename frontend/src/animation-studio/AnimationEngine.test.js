import { describe, expect, it, vi } from 'vitest'
import { AnimationEngine, createProject, deserializeProject } from './AnimationEngine'
import { createBody, PhysicsEngine } from './PhysicsEngine'
import { parseAnimationPrompt } from './LLMAnimator'

function makeCanvasContext() {
  const stack = []
  const calls = { translate: [], scale: [], rect: [], drawnAlpha: [] }
  const ctx = {
    globalAlpha: 1,
    clearRect: vi.fn(),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    fillRect: vi.fn(),
    save() { stack.push(this.globalAlpha) },
    restore() { this.globalAlpha = stack.pop() },
    translate: (...args) => calls.translate.push(args),
    rotate: vi.fn(),
    scale: (...args) => calls.scale.push(args),
    beginPath: vi.fn(),
    rect: (...args) => calls.rect.push(args),
    fill() { calls.drawnAlpha.push(this.globalAlpha) },
    stroke: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    arc: vi.fn(),
    ellipse: vi.fn(),
  }
  return { ctx, calls }
}

describe('AnimationEngine', () => {
  it('bounds new project canvas dimensions and ignores non-finite seek input', () => {
    const project = createProject({ width: 20_000, height: Number.NaN, duration: 5 })
    expect(project.width).toBe(8192)
    expect(project.height).toBe(720)

    const engine = new AnimationEngine(project, { current: null })
    engine.seek(2)
    engine.seek(Number.NaN)
    expect(engine.currentTime).toBe(2)
  })

  it('renders zero-valued transforms and keyframed opacity instead of substituting defaults', () => {
    const { ctx, calls } = makeCanvasContext()
    const canvas = { getContext: () => ctx }
    const project = {
      width: 320,
      height: 180,
      duration: 2,
      backgroundColor: '#000',
      layers: [{
        id: 'zero-transform',
        type: 'shape',
        shapeType: 'rect',
        visible: true,
        opacity: 0.5,
        zIndex: 0,
        keyframes: [{ time: 0, value: { x: 0, y: 0, scale: 0, opacity: 0.25, size: 0 } }],
      }],
    }
    const engine = new AnimationEngine(project, { current: canvas })
    engine.init()
    engine.renderFrame(0, { showPlayhead: false })

    expect(calls.translate).toContainEqual([0, 0])
    expect(calls.scale).toContainEqual([0, 0])
    expect(calls.rect.some(([x, y, width, height]) => x === 0 && y === 0 && width === 0 && height === 0)).toBe(true)
    expect(calls.drawnAlpha.some(alpha => Math.abs(alpha - 0.125) < 1e-8)).toBe(true)
  })

  it('normalizes old projects with missing visibility and sorts their keyframes', () => {
    const project = deserializeProject({
      id: 'old-project',
      width: 320,
      height: 180,
      fps: 30,
      duration: 8,
      layers: [{
        id: 'legacy-layer',
        keyframes: [
          { time: 5, value: { x: 200, y: 90 } },
          { time: 0, value: { x: 0, y: 90 } },
        ],
      }],
      audioTracks: [null],
    })

    expect(project.layers[0].visible).toBe(true)
    expect(project.layers[0].opacity).toBe(1)
    expect(project.layers[0].endTime).toBe(8)
    expect(project.layers[0].keyframes.map(frame => frame.time)).toEqual([0, 5])
    expect(project.audioTracks).toEqual([])
  })

  it('rejects malformed keyframes rather than passing them into canvas drawing', () => {
    expect(() => deserializeProject({
      width: 320,
      height: 180,
      fps: 30,
      duration: 8,
      layers: [{ id: 'bad-layer', keyframes: [{ time: 0, value: null }] }],
      audioTracks: [],
    })).toThrow(/invalid keyframe/i)
  })

  it('keeps physics bodies isolated from saved project objects', () => {
    const sourceBody = createBody({ id: 'moving', x: 20, y: 30, vy: 10 })
    const project = { width: 320, height: 180, physicsBodies: [sourceBody] }
    const engine = new AnimationEngine(project, { current: null })
    engine.setPhysics(project)
    engine.physicsEngine.step(0.5)

    expect(sourceBody.y).toBe(30)
    expect(engine.physicsEngine.getBody('moving').y).not.toBe(30)
  })

  it('builds static floor and wall bodies and detects rectangle overlap from their centers', () => {
    const bodies = parseAnimationPrompt('a ball falls on the floor inside a box').physicsBodies
    expect(bodies.filter(body => body.id !== 'main-body').every(body => body.static)).toBe(true)

    const physics = new PhysicsEngine({ gravity: 0, floorY: null })
    const wideStatic = createBody({ id: 'wide', type: 'rect', x: 0, y: 0, width: 200, height: 100, isStatic: true })
    const touching = createBody({ id: 'touching', type: 'rect', x: 110, y: 0, width: 20, height: 20 })
    physics.addBody(wideStatic)
    physics.addBody(touching)
    physics.resolvePair(wideStatic, touching)
    expect(touching.x).toBe(110)
  })

  it('resolves coincident circles and reports a contact once per physics tick', () => {
    const physics = new PhysicsEngine({ gravity: 0, floorY: null })
    const a = createBody({ id: 'a', x: 10, y: 10, radius: 10 })
    const b = createBody({ id: 'b', x: 10, y: 10, radius: 10 })
    physics.addBody(a)
    physics.addBody(b)
    const onCollision = vi.fn()
    physics.onCollision = onCollision

    physics.step(1 / 30)

    expect(Number.isFinite(a.x) && Number.isFinite(b.x)).toBe(true)
    expect(a.collidingWith).toContain('b')
    expect(onCollision).toHaveBeenCalledTimes(1)
  })
})
