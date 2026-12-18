// @vitest-environment node
//
// SettingsModal.jsx pulls in ~20 modules (api, ollama, elevenLabs, errorLog,
// version, features…) that would need extensive mocking to mount for real —
// exactly the situation browserActions.test.js and schemaContract.test.js
// already handle by reading the SOURCE and asserting the wiring is really
// there, rather than risking a render test nobody can execute this session
// getting a mock wrong and pinning a false pass. What actually matters here
// is provable from the text: that the provider grid's "on-device" gap (see
// the entry this fix landed under) is genuinely closed, not merely that some
// JSX exists somewhere.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const modalSrc = fs.readFileSync(path.join(HERE, 'SettingsModal.jsx'), 'utf8')
const providersSrc = fs.readFileSync(path.join(HERE, 'settings', 'ProvidersTab.jsx'), 'utf8')
const src = providersSrc + '\n' + modalSrc

describe('SettingsModal removes local LLM / Ollama UI and keeps online provider cards', () => {
  it('removes LocalModelPanel and Ollama imports from ProvidersTab', () => {
    expect(src).not.toMatch(/LocalModelPanel/)
    expect(src).not.toMatch(/pullOllamaModel|startOllamaDaemon/)
    expect(src).toMatch(/import\s*\{\s*ChromeAIPanel\s*\}\s*from\s*['"](\.\/|\.\.\/)ChromeAIPanel['"]/)
  })

  it('filters out local and ollama providers from the provider grid', () => {
    expect(src).toMatch(/id !== 'local' && id !== 'ollama'/)
  })

  it('never routes local or ollama providers through the API-key box', () => {
    expect(src).toMatch(/!prov\.isLocal\s*&&\s*!prov\.isOllama/)
  })
})

describe('the dead LocalModelPanel import is gone from App.jsx', () => {
  it('App.jsx no longer declares an unreferenced lazy LocalModelPanel', () => {
    const appSrc = fs.readFileSync(path.join(HERE, '..', 'App.jsx'), 'utf8')
    expect(appSrc).not.toMatch(/const LocalModelPanel = safeLazy/)
  })

  it('Sampling Temperature is housed under Providers & Keys in SettingsModal and Dashboard, and removed from composer toolbar', () => {
    const appSrc = fs.readFileSync(path.join(HERE, '..', 'App.jsx'), 'utf8')
    // SettingsModal has temperature slider under Providers & Keys
    expect(src).toMatch(/temperature\s*=\s*1\.0/)
    expect(src).toMatch(/Sampling Temperature/)
    expect(src).toMatch(/max="2"/)
    // App.jsx composer toolbar no longer contains temp-control-pill
    expect(appSrc).not.toMatch(/className="temp-control-pill"/)
    // App.jsx Providers dashboard includes Sampling Temperature
    expect(appSrc).toMatch(/dash-card temp-settings-card/)
  })
})

