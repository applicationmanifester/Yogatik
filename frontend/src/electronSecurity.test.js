import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const electronDir = path.resolve(__dirname, '../electron')

describe('electron/security.cjs exports & CSP guards', () => {
  const sec = require(path.join(electronDir, 'security.cjs'))

  it('exports applyCSP and registerDisplayMediaHandler as functions', () => {
    expect(typeof sec.applyCSP).toBe('function')
    expect(typeof sec.registerDisplayMediaHandler).toBe('function')
    expect(typeof sec.CSP).toBe('string')
  })

  it('keeps script-src and style-src compatible with Vite index.html and WASM', () => {
    expect(sec.CSP_SCRIPT_SRC).toContain("'unsafe-inline'")
    expect(sec.CSP_SCRIPT_SRC).toContain("'wasm-unsafe-eval'")
    expect(sec.CSP_STYLE_SRC).toContain("'unsafe-inline'")
  })
})

describe('electron/main.cjs local require() integrity', () => {
  it('every destructured import from ./<module>.cjs is exported by that module', () => {
    const mainSrc = fs.readFileSync(path.join(electronDir, 'main.cjs'), 'utf8')
    const re = /const\s*\{([^}]+)\}\s*=\s*require\(['"](\.\/[^'"]+\.cjs)['"]\)/g
    let match
    const missing = []
    while ((match = re.exec(mainSrc)) !== null) {
      const names = match[1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => s.split(':')[0].trim())
      const modSrc = fs.readFileSync(path.join(electronDir, match[2]), 'utf8')
      for (const name of names) {
        const exportedInObj = new RegExp(`module\\.exports\\s*=\\s*\\{[\\s\\S]*?\\b${name}\\b`).test(modSrc)
        const exportedDirect = new RegExp(`(?:module\\.)?exports\\.${name}\\s*=`).test(modSrc)
        if (!exportedInObj && !exportedDirect) {
          missing.push(`${match[2]} missing export "${name}"`)
        }
      }
    }
    expect(missing).toEqual([])
  })
})
