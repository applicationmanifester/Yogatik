import { describe, it, expect } from 'vitest'
import { compactToolResult, stripHeavyFields } from './toolCompactor'

describe('toolCompactor', () => {
  it('strips heavy base64 and binary fields', () => {
    const raw = {
      title: 'Screenshot taken',
      image: 'data:image/png;base64,' + 'A'.repeat(5000),
      nested: { screenshot: 'B'.repeat(1000) },
    }
    const stripped = stripHeavyFields(raw)
    expect(stripped.image).toContain('binary omitted')
    expect(stripped.nested.screenshot).toContain('binary omitted')
    expect(stripped.title).toBe('Screenshot taken')
  })

  it('compacts oversized arrays while retaining head and tail items', () => {
    const items = Array.from({ length: 100 }, (_, i) => ({ id: i, name: `Item ${i}` }))
    const result = { success: true, items }
    const compacted = compactToolResult(result, 5000)
    const parsed = JSON.parse(compacted)
    expect(parsed.items.length).toBe(21)
    expect(parsed.items[0].id).toBe(0)
    expect(parsed.items[20].id).toBe(99)
    expect(parsed.items[15]._compacted).toBeDefined()
  })

  it('compacts long text strings with head/tail preservation', () => {
    const longText = 'START ' + 'X'.repeat(20000) + ' END'
    const compacted = compactToolResult(longText, 500)
    expect(compacted.startsWith('START')).toBe(true)
    expect(compacted.endsWith('END')).toBe(true)
    expect(compacted).toContain('characters compacted')
  })

  it('compacts git diff while preserving file headers, hunks, and +/- counts', () => {
    const contextLines = Array.from({ length: 30 }, (_, i) => ` context line ${i}`).join('\n')
    const diff = [
      'diff --git a/src/app.js b/src/app.js',
      'index 1111111..2222222 100644',
      '--- a/src/app.js',
      '+++ b/src/app.js',
      '@@ -1,40 +1,40 @@',
      contextLines,
      '-const oldVal = 1',
      '+const newVal = 2',
      contextLines,
    ].join('\n')
    const out = compactToolResult(diff, 2000)
    expect(out).toContain('src/app.js')
    expect(out).toContain('@@ -1,40 +1,40 @@')
    expect(out).toContain('-const oldVal = 1')
    expect(out).toContain('+const newVal = 2')
    expect(out).toContain('+1 -1')
    expect(out.length).toBeLessThan(diff.length)
  })

  it('groups grep matches by file and deduplicates repeated log lines', () => {
    const grepLines = Array.from({ length: 20 }, (_, i) => `src/file${i % 2}.js:${i + 1}:const match${i} = true`).join('\n')
    const grepOut = compactToolResult(grepLines, 5000)
    expect(grepOut).toContain('src/file0.js (10 matches):')
    expect(grepOut).toContain('src/file1.js (10 matches):')

    const logLines = Array.from({ length: 25 }, () => '2026-12-02T10:00:00Z INFO heartbeat ok').join('\n')
    const logOut = compactToolResult(logLines, 5000)
    expect(logOut).toContain('[repeated 25x]')
  })
})
