import { describe, it, expect } from 'vitest'
import { repairToolArguments } from './schemaRepair'

describe('repairToolArguments', () => {
  it('unpacks stringified JSON payloads', () => {
    const raw = JSON.stringify({ q: 'React 19 release date', max: '5' })
    const schema = {
      properties: {
        query: { type: 'string' },
        limit: { type: 'number' },
      },
    }
    const repaired = repairToolArguments('web_search', raw, schema)
    expect(repaired.args.query).toBe('React 19 release date')
    expect(repaired.args.limit).toBe(5)
  })

  it('resolves parameter synonyms and aliases', () => {
    const raw = { script: 'console.log("hello")', target_path: '/src/main.js' }
    const schema = {
      properties: {
        code: { type: 'string' },
        path: { type: 'string' },
      },
    }
    const repaired = repairToolArguments('code_execute', raw, schema)
    expect(repaired.args.code).toBe('console.log("hello")')
    expect(repaired.args.path).toBe('/src/main.js')
  })

  it('coerces string numbers and booleans to expected schema types', () => {
    const raw = { is_active: 'true', count: '42', enabled: '0' }
    const schema = {
      properties: {
        is_active: { type: 'boolean' },
        count: { type: 'number' },
        enabled: { type: 'boolean' },
      },
    }
    const repaired = repairToolArguments('custom_tool', raw, schema)
    expect(repaired.args.is_active).toBe(true)
    expect(repaired.args.count).toBe(42)
    expect(repaired.args.enabled).toBe(false)
  })

  it('handles array coercion from string or element', () => {
    const raw = { tasks: JSON.stringify([{ agent: 'coder', task: 'test' }]) }
    const schema = {
      properties: {
        tasks: { type: 'array' },
      },
    }
    const repaired = repairToolArguments('spawn_agents', raw, schema)
    expect(Array.isArray(repaired.args.tasks)).toBe(true)
    expect(repaired.args.tasks[0].agent).toBe('coder')
  })

  it('coerces JSON string or plain string to object when schema expects object', () => {
    const schema = {
      properties: {
        story_bible: {
          type: 'object',
          properties: {
            premise: { type: 'string' },
            tone: { type: 'string' },
          },
        },
      },
    }
    const jsonRepaired = repairToolArguments('video_render', {
      story_bible: JSON.stringify({ premise: 'A neon quest', tone: 'epic' }),
    }, schema)
    expect(jsonRepaired.valid).toBe(true)
    expect(jsonRepaired.args.story_bible).toEqual({ premise: 'A neon quest', tone: 'epic' })

    const plainRepaired = repairToolArguments('video_render', {
      story_bible: 'A lone traveler crosses a cybernetic desert.',
    }, schema)
    expect(plainRepaired.valid).toBe(true)
    expect(plainRepaired.args.story_bible).toEqual({
      premise: 'A lone traveler crosses a cybernetic desert.',
    })
  })

  it('strips common unit suffixes for numbers and parses stringified objects in arrays', () => {
    const schema = {
      properties: {
        duration: { type: 'number' },
        fps: { type: 'integer' },
        scenes: { type: 'array', items: { type: 'object' } },
      },
    }
    const repaired = repairToolArguments('video_render', {
      duration: '5s',
      fps: '24fps',
      scenes: [JSON.stringify({ type: 'animation', duration: 4 })],
    }, schema)
    expect(repaired.valid).toBe(true)
    expect(repaired.args.duration).toBe(5)
    expect(repaired.args.fps).toBe(24)
    expect(repaired.args.scenes[0]).toEqual({ type: 'animation', duration: 4 })
  })
})
