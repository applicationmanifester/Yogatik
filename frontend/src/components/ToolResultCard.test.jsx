/**
 * A tool result is data we do not fully control: 178 tools, any connected MCP
 * server, and whatever a model talked one of them into returning. Every card
 * branch reads fields positionally, so a wrong type — an array where a string
 * belongs — throws during render.
 *
 * Before the per-card boundary, that throw unmounted the ENTIRE app: React tears
 * down to the nearest boundary and the only one was at the root. A malformed
 * `diff` result did exactly that to a live chat. These tests feed every branch a
 * result whose every field is an object and assert the app survives.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { ToolResultCard } from './ToolResultCard'

let host = null
let root = null
let expectedErrorLog = null

beforeEach(() => {
  // Malformed-result cases intentionally hit React's error boundary. Keep
  // React's expected console report from flooding the full-suite CI output.
  expectedErrorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  expectedErrorLog?.mockRestore()
})

// Every tool the card has a dedicated branch for.
const BRANCHES = [
  'spawn_agents', 'image_generate', 'sticker_generate', 'chart', 'code_execute',
  'weather', 'translate', 'unit_convert', 'hash', 'ip_lookup', 'whois', 'rss_feed',
  'qr_generate', 'summarize', 'keyword_extract', 'query_refine', 'diff', 'link_preview',
  'md_to_pdf', 'doc_enhance', 'timer', 'alarm', 'social_search', 'job_search',
  'social_post_generator', 'deep_research', 'web_search', 'doc_search', 'doc_list',
  'screen_inspect', 'desktop_action', 'browser_autopilot', 'diagram', 'text_to_audio',
  'podcast_generate', 'audio_overview', 'entity_extract', 'doc_export', 'video_render',
  'calculator',
]

/** A result where every field reads back as an object — the React #31 trigger. */
function hostileResult() {
  return new Proxy({ success: true }, {
    get: (target, key) => {
      if (key in target) return target[key]
      if (typeof key !== 'string' || key.startsWith('_') || key === 'then') return undefined
      return { unexpected: 'object' }
    },
    has: () => true,
  })
}

const renderCard = (tool, result) => act(() => {
  root.render(<ToolResultCard tool={tool} result={result} />)
})

describe('ToolResultCard crash containment', () => {
  for (const tool of BRANCHES) {
    it(`survives a malformed ${tool} result`, () => {
      expect(() => renderCard(tool, hostileResult())).not.toThrow()
      // Either the branch coped, or the boundary caught it — never a blank app.
      expect(host.textContent.length).toBeGreaterThan(0)
    })
  }

  it('shows the raw result when a card cannot render it', () => {
    // `diff` returns an ARRAY of hunks; rendering it as a child is the original crash.
    renderCard('diff', { success: true, similarity: 90, changes: 1, diff: [{ type: 'change' }], extra: { o: 1 } })
    expect(host.textContent).toMatch(/similar|could not be displayed/i)
  })
})

describe('ToolResultCard normal rendering', () => {
  it.each([undefined, null, 42, {}, ['not-a-url']])('handles a malformed image_url (%s) and its image error event', (image_url) => {
    renderCard('image_generate', {
      success: true,
      image_url,
      display_url: 'https://example.test/generated.png',
    })

    const image = host.querySelector('img')
    expect(image).not.toBeNull()
    act(() => image.dispatchEvent(new Event('error')))
    expect(host.textContent).toContain('This image was cleared to make room for newer ones.')
  })

  it.each([undefined, null, 42, {}, ['not-a-url']])('handles a malformed video_url (%s)', (video_url) => {
    expect(() => renderCard('video_render', { success: true, video_url })).not.toThrow()
    expect(host.textContent.length).toBeGreaterThan(0)
  })

  it('shows visual-quality limits for a rendered animation', () => {
    renderCard('video_render', {
      success: true, video_url: 'blob:animation', duration_sec: 3, resolution: '256x256', fps: 12,
      visual_quality_note: 'Generated backdrops add location detail; character motion remains stylized.',
    })
    expect(host.textContent).toContain('character motion remains stylized')
  })

  it('shows visual-quality limits for a long-form animation', () => {
    renderCard('video_render', {
      success: true, long_form: true, duration_sec: 7200, part_count: 60, total_parts: 60, parts: [],
      visual_quality_note: 'Generated footage quality depends on installed temporal models.',
    })
    expect(host.textContent).toContain('installed temporal models')
  })

  it('renders a diff with formatted hunks and an unscaled percentage', () => {
    renderCard('diff', {
      success: true,
      similarity: 66.7,
      changes: 1,
      diff: [{ type: 'change', line: 2, old: 'two', new: 'TWO' }],
    })
    expect(host.textContent).toContain('66.7% similar')
    expect(host.textContent).toContain('TWO')
  })

  it('renders code_execute output even when the script also wrote to stderr', () => {
    renderCard('code_execute', { success: true, output: 'the answer is 42', stderr: 'DeprecationWarning' })
    expect(host.textContent).toContain('the answer is 42')
    expect(host.textContent).toContain('DeprecationWarning')
  })

  it('renders a failed tool as an error card', () => {
    renderCard('terminal_run', { success: false, error: 'No working folder for this chat.' })
    expect(host.textContent).toMatch(/working folder/i)
    // …and diagnosed as a workspace problem, not as an API-key/provider failure.
    expect(host.textContent).not.toMatch(/model provider/i)
  })
})
