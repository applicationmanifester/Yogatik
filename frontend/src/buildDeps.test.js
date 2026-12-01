import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

const frontendRoot = path.resolve(__dirname, '..')
const pkg = JSON.parse(fs.readFileSync(path.join(frontendRoot, 'package.json'), 'utf8'))
const viteConfig = fs.readFileSync(path.join(frontendRoot, 'vite.config.js'), 'utf8')

const allDeps = {
  ...(pkg.dependencies || {}),
  ...(pkg.devDependencies || {}),
}

describe('build & CI dependency guards', () => {
  it('declares terser in package.json when vite.config.js uses minify: "terser"', () => {
    if (/minify\s*:\s*['"]terser['"]/.test(viteConfig)) {
      expect(allDeps.terser, 'terser must be in frontend/package.json for CI builds').toBeTruthy()
    }
  })

  it('declares core Vite build plugins in package.json', () => {
    expect(allDeps.vite).toBeTruthy()
    expect(allDeps['@vitejs/plugin-react']).toBeTruthy()
  })
})
