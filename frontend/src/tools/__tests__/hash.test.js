import { describe, it, expect } from 'vitest'
import { hashTool } from '../hash'

describe('hashTool', () => {
  it('generates UUID', async () => {
    const result = await hashTool.execute({ algorithm: 'uuid' })
    expect(result.success).toBe(true)
    expect(result.result).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('sha256 hashes text', async () => {
    const result = await hashTool.execute({ text: 'hello', algorithm: 'sha256' })
    expect(result.success).toBe(true)
    expect(result.result).toBe('2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824')
  })

  it('sha512 hashes text', async () => {
    const result = await hashTool.execute({ text: 'hello', algorithm: 'sha512' })
    expect(result.success).toBe(true)
    expect(result.result).toMatch(/^[0-9a-f]{128}$/)
  })

  it('sha1 hashes text', async () => {
    const result = await hashTool.execute({ text: 'hello', algorithm: 'sha1' })
    expect(result.success).toBe(true)
    expect(result.result).toMatch(/^[0-9a-f]{40}$/)
  })

  it('base64 encodes UTF-8 text', async () => {
    const result = await hashTool.execute({ text: 'héllo 🌍', algorithm: 'base64_encode' })
    expect(result.success).toBe(true)
    // Round-trip should recover original text
    const decoded = await hashTool.execute({ text: result.result, algorithm: 'base64_decode' })
    expect(decoded.success).toBe(true)
    expect(decoded.result).toBe('héllo 🌍')
  })

  it('rejects unsupported algorithm', async () => {
    const result = await hashTool.execute({ text: 'hello', algorithm: 'md5' })
    expect(result.success).toBe(false)
    expect(result.error).toContain('Unsupported algorithm')
  })
})
