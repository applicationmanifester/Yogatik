import { describe, it, expect } from 'vitest'
import { unitConvertTool } from '../unitConvert'

describe('unitConvertTool', () => {
  it('converts kilometers to miles', async () => {
    const result = await unitConvertTool.execute({ value: 10, from: 'km', to: 'mi' })
    expect(result.success).toBe(true)
    expect(result.result).toBeCloseTo(6.21371, 4)
  })

  it('converts miles to kilometers', async () => {
    const result = await unitConvertTool.execute({ value: 5, from: 'mi', to: 'km' })
    expect(result.success).toBe(true)
    expect(result.result).toBeCloseTo(8.0467, 4)
  })

  it('converts kilograms to pounds', async () => {
    const result = await unitConvertTool.execute({ value: 1, from: 'kg', to: 'lb' })
    expect(result.success).toBe(true)
    expect(result.result).toBeCloseTo(2.20462, 4)
  })

  it('converts Celsius to Fahrenheit', async () => {
    const result = await unitConvertTool.execute({ value: 0, from: 'c', to: 'f' })
    expect(result.success).toBe(true)
    expect(result.result).toBe(32)
  })

  it('converts Fahrenheit to Celsius', async () => {
    const result = await unitConvertTool.execute({ value: 32, from: 'f', to: 'c' })
    expect(result.success).toBe(true)
    expect(result.result).toBe(0)
  })

  it('rounds to 4 decimal places', async () => {
    const result = await unitConvertTool.execute({ value: 1, from: 'm', to: 'ft' })
    expect(result.success).toBe(true)
    expect(result.result).toBeCloseTo(3.28084, 4)
  })

  it('rejects missing value', async () => {
    const result = await unitConvertTool.execute({ from: 'km', to: 'mi' })
    expect(result.success).toBe(false)
    expect(result.error).toContain('required')
  })

  it('rejects unknown units', async () => {
    const result = await unitConvertTool.execute({ value: 10, from: 'xyz', to: 'abc' })
    expect(result.success).toBe(false)
    expect(result.error).toContain('Cannot convert')
  })

  it('includes formatted output', async () => {
    const result = await unitConvertTool.execute({ value: 100, from: 'l', to: 'ml' })
    expect(result.success).toBe(true)
    const formattedValue = Number(result.formatted.replace(/[^\d.-]/g, ''))
    expect(formattedValue).toBe(100000)
    expect(result.output).toContain('ml')
  })
})
