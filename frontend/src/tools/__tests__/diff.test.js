import { describe, it, expect } from 'vitest'
import { diffTool } from '../diff'

describe('diffTool', () => {
  it('finds identical texts have zero changes', async () => {
    const result = await diffTool.execute({ text1: 'hello world', text2: 'hello world' })
    expect(result.success).toBe(true)
    expect(result.changes).toBe(0)
    expect(result.similarity).toBe(100)
    expect(result.diff).toEqual([])
  })

  it('detects added lines', async () => {
    const result = await diffTool.execute({ text1: 'a\nb', text2: 'a\nc\nb' })
    expect(result.success).toBe(true)
    const add = result.diff.find(d => d.type === 'add')
    expect(add).toBeDefined()
    expect(add.content).toBe('c')
  })

  it('detects removed lines', async () => {
    const result = await diffTool.execute({ text1: 'a\nc\nb', text2: 'a\nb' })
    expect(result.success).toBe(true)
    const rem = result.diff.find(d => d.type === 'remove')
    expect(rem).toBeDefined()
    expect(rem.content).toBe('c')
  })

  it('detects changed lines', async () => {
    const result = await diffTool.execute({ text1: 'apple\nbanana', text2: 'apple\norange' })
    expect(result.success).toBe(true)
    const chg = result.diff.find(d => d.type === 'change')
    expect(chg).toBeDefined()
    expect(chg.old).toBe('banana')
    expect(chg.new).toBe('orange')
  })

  it('rejects non-string input', async () => {
    const result = await diffTool.execute({ text1: 'hello', text2: null })
    expect(result.success).toBe(false)
    expect(result.error).toContain('required')
  })

  it('limits diff output to 50 changes', async () => {
    const t1 = Array(60).fill('x').join('\n')
    const t2 = Array(60).fill('y').join('\n')
    const result = await diffTool.execute({ text1: t1, text2: t2 })
    expect(result.success).toBe(true)
    expect(result.diff.length).toBeLessThanOrEqual(50)
  })
})
