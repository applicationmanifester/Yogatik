import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

const rulesPath = path.resolve(__dirname, '../../firestore.rules')
const rules = fs.readFileSync(rulesPath, 'utf8')

describe('firestore.rules regression guards', () => {
  it('allows users to update apiKeys and profile on /users/{userId}', () => {
    const userMatch = rules.match(/match \/users\/\{userId\}\s*\{([\s\S]*?)\n\s{4}\}/)
    expect(userMatch, 'Missing match /users/{userId} block').toBeTruthy()
    const block = userMatch[1]

    // Either broad allow write or an allow update that permits apiKeys & profile
    const hasBroadWrite = /allow\s+read\s*,\s*write\s*:/.test(block)
    if (!hasBroadWrite) {
      expect(block).toMatch(/allow\s+update\s*:/)
      if (/hasOnly\s*\(/.test(block)) {
        expect(block).toContain("'apiKeys'")
        expect(block).toContain("'profile'")
      }
    }
  })

  it('allows owner access to /users/{userId} subcollections (prefs, vault, chats)', () => {
    const userMatch = rules.match(/match \/users\/\{userId\}\s*\{([\s\S]*?)\n\s{4}\}/)
    expect(userMatch).toBeTruthy()
    const block = userMatch[1]
    expect(block).toMatch(/match\s+\/\{document=\*\*\}\s*\{[\s\S]*allow\s+read,\s*write\s*:/)
  })

  it('keeps /accounts/{userId} read-only to clients', () => {
    const accountMatch = rules.match(/match \/accounts\/\{userId\}\s*\{([\s\S]*?)\n\s{4}\}/)
    expect(accountMatch).toBeTruthy()
    expect(accountMatch[1]).toMatch(/allow\s+write\s*:\s*if\s+false/)
  })
})
