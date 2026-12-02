import { describe, it, expect, afterEach } from 'vitest'
import {
  requestSecretTool,
  setSecretRequestHandler,
  getSessionSecret,
  clearSessionSecrets,
} from './requestSecret'

describe('request_secret tool', () => {
  afterEach(() => {
    setSecretRequestHandler(null)
    clearSessionSecrets()
  })

  it('stores secret privately without echoing secret bytes into the tool result', async () => {
    setSecretRequestHandler(async ({ keyName }) => ({
      value: `sk-live-very-secret-value-for-${keyName}`,
      declined: false,
    }))
    const res = await requestSecretTool.execute({
      key_name: 'STRIPE_API_KEY',
      reason: 'Verify webhook signature locally',
    })
    expect(res.success).toBe(true)
    expect(res.stored).toBe(true)
    expect(res.is_reference).toBe(false)
    expect(JSON.stringify(res)).not.toContain('sk-live-very-secret-value')
    expect(getSessionSecret('STRIPE_API_KEY')?.value).toContain('sk-live-very-secret-value')
  })

  it('recognizes 1Password op:// references without leaking raw reference outside store', async () => {
    setSecretRequestHandler(async () => ({
      value: 'op://Engineering/Stripe/secret_key',
      declined: false,
    }))
    const res = await requestSecretTool.execute({
      key_name: 'STRIPE_KEY',
      reason: 'Need deploy key',
    })
    expect(res.success).toBe(true)
    expect(res.is_reference).toBe(true)
    expect(JSON.stringify(res)).not.toContain('op://Engineering')
    expect(getSessionSecret('STRIPE_KEY')?.isRef).toBe(true)
  })

  it('returns declined status cleanly when user cancels', async () => {
    setSecretRequestHandler(async () => ({ declined: true }))
    const res = await requestSecretTool.execute({ key_name: 'GITHUB_TOKEN', reason: 'PR creation' })
    expect(res.success).toBe(false)
    expect(res.declined).toBe(true)
  })
})
