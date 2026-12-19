import { describe, it, expect } from 'vitest'
import { calculatorTool } from '../calculator'

describe('calculatorTool', () => {
  it('evaluates basic arithmetic', async () => {
    const result = await calculatorTool.execute({ expression: '2 + 3 * 4' })
    expect(result.success).toBe(true)
    expect(result.result).toBe(14)
  })

  it('evaluates with parentheses', async () => {
    const result = await calculatorTool.execute({ expression: '(2 + 3) * 4' })
    expect(result.success).toBe(true)
    expect(result.result).toBe(20)
  })

  it('evaluates square root', async () => {
    const result = await calculatorTool.execute({ expression: 'sqrt(144)' })
    expect(result.success).toBe(true)
    expect(result.result).toBe(12)
  })

  it('evaluates scientific notation', async () => {
    const result = await calculatorTool.execute({ expression: '1e5' })
    expect(result.success).toBe(true)
    expect(result.result).toBe(100000)
  })

  it('evaluates log', async () => {
    const result = await calculatorTool.execute({ expression: 'log(1000)' })
    expect(result.success).toBe(true)
    expect(result.result).toBe(3)
  })

  it('evaluates factorial', async () => {
    const result = await calculatorTool.execute({ expression: 'fact(5)' })
    expect(result.success).toBe(true)
    expect(result.result).toBe(120)
  })

  it('rejects empty expression', async () => {
    const result = await calculatorTool.execute({ expression: '' })
    expect(result.success).toBe(false)
    expect(result.error).toContain('No expression given')
  })

  it('rejects unknown names', async () => {
    const result = await calculatorTool.execute({ expression: 'foo + bar' })
    expect(result.success).toBe(false)
    expect(result.error).toContain('Unknown name')
  })

  it('rejects overly long expressions', async () => {
    const result = await calculatorTool.execute({ expression: '1'.repeat(501) })
    expect(result.success).toBe(false)
    expect(result.error).toContain('too long')
  })

  it('supports constants pi and e', async () => {
    const result = await calculatorTool.execute({ expression: 'pi' })
    expect(result.success).toBe(true)
    expect(Math.abs(result.result - Math.PI)).toBeLessThan(1e-10)
  })
})
