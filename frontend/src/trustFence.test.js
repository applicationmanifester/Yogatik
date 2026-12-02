import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { isLoopbackHost, structuralRejection, verifyBearerToken } = require('../electron/trustFence.cjs')

describe('trustFence', () => {
  it('allows only loopback hosts', () => {
    expect(isLoopbackHost('127.0.0.1')).toBe(true)
    expect(isLoopbackHost('127.0.0.1:18900')).toBe(true)
    expect(isLoopbackHost('localhost:18900')).toBe(true)
    expect(isLoopbackHost('::1')).toBe(true)
    expect(isLoopbackHost('0.0.0.0')).toBe(false)
    expect(isLoopbackHost('192.168.1.10')).toBe(false)
    expect(isLoopbackHost('evil.example.com')).toBe(false)
  })

  it('rejects DNS rebinding, cross-site fetches, and mismatched origins', () => {
    expect(structuralRejection({ headers: { host: '127.0.0.1:18900' } })).toBeUndefined()
    expect(structuralRejection({ headers: { host: 'evil.com:18900' } })).toBe(403)
    expect(structuralRejection({ headers: { host: '127.0.0.1:18900', 'sec-fetch-site': 'cross-site' } })).toBe(403)
    expect(structuralRejection({ headers: { host: '127.0.0.1:18900', origin: 'http://evil.com' } })).toBe(403)
    expect(structuralRejection({ headers: { host: '127.0.0.1:18900', origin: 'http://127.0.0.1:18900' } })).toBeUndefined()
  })

  it('verifies bearer and x-api-key tokens in constant time', () => {
    expect(verifyBearerToken({ headers: { authorization: 'Bearer secret-123' } }, 'secret-123')).toBe(true)
    expect(verifyBearerToken({ headers: { 'x-api-key': 'secret-123' } }, 'secret-123')).toBe(true)
    expect(verifyBearerToken({ headers: { authorization: 'Bearer wrong' } }, 'secret-123')).toBe(false)
    expect(verifyBearerToken({ headers: {} }, 'secret-123')).toBe(false)
  })
})
