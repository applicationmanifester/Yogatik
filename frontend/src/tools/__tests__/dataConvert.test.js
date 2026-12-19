import { describe, it, expect } from 'vitest'
import { dataConvertTool } from '../dataConvert'

describe('dataConvertTool', () => {
  it('prettifies JSON', async () => {
    const result = await dataConvertTool.execute({ data: '{"a":1,"b":2}', operation: 'prettify' })
    expect(result.success).toBe(true)
    expect(result.result).toBe('{\n  "a": 1,\n  "b": 2\n}')
  })

  it('minifies JSON', async () => {
    const result = await dataConvertTool.execute({ data: '{\n  "a": 1\n}', operation: 'minify' })
    expect(result.success).toBe(true)
    expect(result.result).toBe('{"a":1}')
  })

  it('converts JSON array to CSV', async () => {
    const result = await dataConvertTool.execute({
      data: JSON.stringify([{ name: 'Alice', age: 30 }, { name: 'Bob', age: 25 }]),
      operation: 'json_to_csv',
    })
    expect(result.success).toBe(true)
    expect(result.result).toContain('name,age')
    expect(result.result).toContain('Alice')
    expect(result.result).toContain('Bob')
  })

  it('handles CSV with commas in fields (quoted)', async () => {
    const result = await dataConvertTool.execute({
      data: 'name,city\n"Smith, John","New York, NY"',
      operation: 'csv_to_json',
    })
    expect(result.success).toBe(true)
    const parsed = JSON.parse(result.result)
    expect(parsed[0].name).toBe('Smith, John')
    expect(parsed[0].city).toBe('New York, NY')
  })

  it('rejects unknown operation', async () => {
    const result = await dataConvertTool.execute({ data: '{}', operation: 'invalid_op' })
    expect(result.success).toBe(false)
    expect(result.error).toContain('Unknown operation')
  })

  it('rejects non-array JSON for json_to_csv', async () => {
    const result = await dataConvertTool.execute({ data: '{"a":1}', operation: 'json_to_csv' })
    expect(result.success).toBe(false)
    expect(result.error).toContain('Input must be a JSON array')
  })

  it('returns empty string for empty array', async () => {
    const result = await dataConvertTool.execute({ data: '[]', operation: 'json_to_csv' })
    expect(result.success).toBe(true)
    expect(result.result).toBe('')
  })
})
