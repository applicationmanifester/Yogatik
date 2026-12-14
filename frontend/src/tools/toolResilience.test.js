import { describe, it, expect } from 'vitest'
import { wrapExecuteWithResilience, resetCircuitBreaker } from './toolResilience'

describe('toolResilience circuit breaker', () => {
  it('does not trip circuit breaker on ENOENT or invalid path errors', async () => {
    resetCircuitBreaker('fs_read_test')
    const wrapped = wrapExecuteWithResilience(async ({ path }) => {
      if (path === 'missing.txt') return { success: false, error: 'ENOENT: no such file or directory' }
      return { success: true, content: 'ok' }
    }, 'fs_read_test', { circuitBreakerThreshold: 2, maxRetries: 0 })

    expect((await wrapped({ path: 'missing.txt' })).success).toBe(false)
    expect((await wrapped({ path: 'missing.txt' })).success).toBe(false)
    expect((await wrapped({ path: 'missing.txt' })).success).toBe(false)

    // Subsequent valid call must still be allowed
    const ok = await wrapped({ path: 'real.txt' })
    expect(ok.success).toBe(true)
    expect(ok.content).toBe('ok')
  })

  it('trips circuit breaker on repeated systemic failures', async () => {
    resetCircuitBreaker('sys_fail_test')
    const wrapped = wrapExecuteWithResilience(async () => {
      return { success: false, error: '503 service unavailable' }
    }, 'sys_fail_test', { circuitBreakerThreshold: 2, maxRetries: 0, circuitCooldownMs: 30000 })

    await wrapped({})
    await wrapped({})
    const blocked = await wrapped({})
    expect(blocked.circuitOpen).toBe(true)
  })
})
