import { describe, it, expect } from 'vitest'
import { regexTool } from '../regex'

describe('regexTool', () => {
  it('finds all matches with groups', async () => {
    const result = await regexTool.execute({
      text: 'cat bat rat',
      pattern: '\\b(c|b|r)at\\b',
      operation: 'find',
      flags: 'g',
    })
    expect(result.success).toBe(true)
    expect(result.result).toHaveLength(3)
  })

  it('tests match returns boolean', async () => {
    const result = await regexTool.execute({
      text: 'hello world',
      pattern: 'world',
      operation: 'match',
    })
    expect(result.success).toBe(true)
    expect(result.result).toBe(true)
  })

  it('replaces text', async () => {
    const result = await regexTool.execute({
      text: 'foo bar foo',
      pattern: 'foo',
      operation: 'replace',
      replacement: 'baz',
      flags: 'g',
    })
    expect(result.success).toBe(true)
    expect(result.result).toBe('baz bar baz')
  })

  it('splits text by pattern', async () => {
    const result = await regexTool.execute({
      text: 'a,b,c',
      pattern: ',',
      operation: 'split',
    })
    expect(result.success).toBe(true)
    expect(result.result).toEqual(['a', 'b', 'c'])
  })

  it('returns error on invalid regex', async () => {
    const result = await regexTool.execute({
      text: 'hello',
      pattern: '[invalid',
      operation: 'match',
    })
    expect(result.success).toBe(false)
    expect(result.error).toBeDefined()
  })
})
