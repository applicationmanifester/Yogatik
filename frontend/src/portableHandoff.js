/**
 * Portable Cross-Provider Context Handoffs, Prompt Stashes & Composer Context Chips.
 * Pure JS (no DOM/Electron required at import time) so Vitest tests run directly.
 */

export const DEFAULT_HANDOFF_TOKEN_CAP = 16_000
export const MIN_HANDOFF_TOKEN_CAP = 1_024
export const MAX_HANDOFF_TOKEN_CAP = 64_000

const STASH_STORAGE_KEY = 'yogatik_prompt_stashes_v1'
const MAX_STASH_PER_CHAT = 12

/**
 * Conservative token estimate (~1 token per 4 ASCII chars or per UTF-8 byte / 3).
 * Never throws on non-string values.
 */
export function estimateTokens(text) {
  if (!text) return 0
  const s = typeof text === 'string' ? text : JSON.stringify(text)
  return Math.max(1, Math.ceil(s.length / 3.5))
}

/**
 * Detects whether sending on `nextProvider` switches away from the conversation's
 * most recent assistant/turn provider when prior messages exist.
 */
export function detectProviderSwitch(conv, nextProvider, nextModel = '') {
  const msgs = Array.isArray(conv?.messages) ? conv.messages : []
  if (msgs.length === 0) return { switched: false }
  const prevProvider = conv?.provider || null
  const prevModel = conv?.model || ''
  if (!prevProvider || !nextProvider) return { switched: false }
  if (prevProvider === nextProvider) return { switched: false }
  return {
    switched: true,
    fromProvider: prevProvider,
    fromModel: prevModel,
    toProvider: nextProvider,
    toModel: nextModel,
    priorCount: msgs.length,
  }
}

function summarizeMessageForHandoff(m) {
  if (!m || typeof m !== 'object') return null
  const role = m.role === 'assistant' ? 'assistant' : m.role === 'user' ? 'user' : 'system'
  const raw = typeof m.content === 'string'
    ? m.content
    : (Array.isArray(m.content)
      ? m.content.map(c => (typeof c === 'string' ? c : (c?.text || ''))).filter(Boolean).join('\n')
      : '')
  const trimmed = raw.trim()
  if (!trimmed) return null
  // Compact verbose tool payloads / data-URLs before budgeting
  const cleaned = trimmed
    .replace(/data:image\/[a-zA-Z0-9+.-]+;base64,[A-Za-z0-9+/=]{80,}/g, '[inline image omitted]')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim()
  const tools = Array.isArray(m.toolsUsed) && m.toolsUsed.length
    ? ` [tools: ${m.toolsUsed.slice(0, 8).join(', ')}]`
    : ''
  const label = role === 'user' ? 'User' : role === 'assistant' ? 'Assistant' : 'System'
  return `${label}${tools}: ${cleaned.slice(0, 4000)}`
}

/**
 * Packages a budgeted selection of conversation history when switching providers
 * mid-thread or continuing after a cold session handoff:
 *  - Preserves the original request (`idx 0`)
 *  - Prioritizes the most recent turns
 *  - Inserts an explicit omission marker when middle turns exceed the budget
 */
export function buildPortableHandoff(messages = [], opts = {}) {
  const cap = Math.min(
    MAX_HANDOFF_TOKEN_CAP,
    Math.max(MIN_HANDOFF_TOKEN_CAP, Number(opts.maxTokens) || DEFAULT_HANDOFF_TOKEN_CAP)
  )
  const items = (Array.isArray(messages) ? messages : [])
    .map((m, index) => ({ index, text: summarizeMessageForHandoff(m) }))
    .filter((x) => Boolean(x.text))

  if (!items.length) {
    return { includedCount: 0, omittedCount: 0, totalTokens: 0, handoffBlock: '' }
  }

  let budget = cap - 120 // reserve for wrapper header/marker
  const chosenIndices = new Set()

  // Always retain the initial request if it fits
  const first = items[0]
  const firstTokens = estimateTokens(first.text)
  if (firstTokens <= budget) {
    chosenIndices.add(first.index)
    budget -= firstTokens
  }

  // Fill backwards from newest turn
  for (let i = items.length - 1; i >= 1; i--) {
    const it = items[i]
    const tk = estimateTokens(it.text)
    if (tk <= budget) {
      chosenIndices.add(it.index)
      budget -= tk
    } else if (chosenIndices.size === (first ? 1 : 0)) {
      // Even a huge latest turn gets sliced to fit rather than leaving empty history
      const maxChars = Math.max(400, budget * 3)
      items[i] = { ...it, text: it.text.slice(0, maxChars) + '… [truncated]' }
      chosenIndices.add(it.index)
      budget = 0
      break
    } else {
      break
    }
  }

  const ordered = items.filter((x) => chosenIndices.has(x.index))
  const omittedCount = items.length - ordered.length
  const parts = []
  let prevIdx = -1
  for (const item of ordered) {
    if (prevIdx !== -1 && item.index > prevIdx + 1) {
      const gap = item.index - prevIdx - 1
      parts.push(`... [${gap} earlier message(s) omitted to fit ${cap} token handoff budget; ask user if details are needed] ...`)
    }
    parts.push(item.text)
    prevIdx = item.index
  }

  const header = `[Portable Context Handoff${opts.fromProvider && opts.toProvider ? `: ${opts.fromProvider} -> ${opts.toProvider}` : ''}]`
  const handoffBlock = `${header}\n${parts.join('\n\n')}\n[/Portable Context Handoff]`

  return {
    includedCount: ordered.length,
    omittedCount,
    totalTokens: estimateTokens(handoffBlock),
    handoffBlock,
  }
}

// ── Prompt Stash (per-chat local draft shelf) ────────────────────────────────

function readAllStashes() {
  try {
    if (typeof localStorage === 'undefined') return {}
    const raw = localStorage.getItem(STASH_STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeAllStashes(map) {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(STASH_STORAGE_KEY, JSON.stringify(map))
  } catch {
    // ignore storage quota
  }
}

export function listPromptStashes(chatKey = '__default__') {
  const all = readAllStashes()
  const key = String(chatKey || '__default__')
  return Array.isArray(all[key]) ? all[key] : []
}

export function stashPrompt(chatKey, text, label = '') {
  const content = String(text || '').trim()
  if (!content) return listPromptStashes(chatKey)
  const all = readAllStashes()
  const key = String(chatKey || '__default__')
  const prev = Array.isArray(all[key]) ? all[key] : []
  const entry = {
    id: `stash_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    text: content,
    label: label || content.slice(0, 48).replace(/\s+/g, ' '),
    createdAt: Date.now(),
  }
  const next = [entry, ...prev].slice(0, MAX_STASH_PER_CHAT)
  all[key] = next
  writeAllStashes(all)
  return next
}

export function popPromptStash(chatKey, stashId) {
  const all = readAllStashes()
  const key = String(chatKey || '__default__')
  const prev = Array.isArray(all[key]) ? all[key] : []
  const target = prev.find((s) => s.id === stashId) || prev[0] || null
  if (!target) return { item: null, stashes: prev }
  const next = prev.filter((s) => s.id !== target.id)
  all[key] = next
  writeAllStashes(all)
  return { item: target, stashes: next }
}

export function removePromptStash(chatKey, stashId) {
  const all = readAllStashes()
  const key = String(chatKey || '__default__')
  const next = (Array.isArray(all[key]) ? all[key] : []).filter((s) => s.id !== stashId)
  all[key] = next
  writeAllStashes(all)
  return next
}

// ── Composer Context Chips (diff comments, DOM elements, window SnapShots) ──

export function normalizeContextChip(chip) {
  if (!chip || typeof chip !== 'object') return null
  const id = String(chip.id || `chip_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`)
  const type = String(chip.type || 'context')
  const label = String(chip.label || chip.title || chip.filePath || chip.selector || type).slice(0, 80)
  return {
    id,
    type,
    label,
    filePath: chip.filePath || null,
    startLine: chip.startLine ?? null,
    endLine: chip.endLine ?? null,
    comment: chip.comment || '',
    selector: chip.selector || null,
    url: chip.url || null,
    appName: chip.appName || null,
    windowTitle: chip.windowTitle || null,
    snippet: chip.snippet || '',
    imageDataUrl: chip.imageDataUrl || null,
    createdAt: chip.createdAt || Date.now(),
  }
}

export function formatContextChipsBlock(chips = []) {
  const list = (Array.isArray(chips) ? chips : []).filter(Boolean)
  if (!list.length) return ''
  const sections = list.map((c, idx) => {
    if (c.type === 'review-comment') {
      const range = c.startLine != null
        ? (c.endLine && c.endLine !== c.startLine ? `L${c.startLine}-${c.endLine}` : `L${c.startLine}`)
        : ''
      return `[Review Comment #${idx + 1}: ${c.filePath || 'file'}${range ? `:${range}` : ''}]\n${c.comment || c.snippet}${c.snippet && c.comment ? `\nCode:\n\`\`\`\n${c.snippet.slice(0, 1200)}\n\`\`\`` : ''}`
    }
    if (c.type === 'browser-element') {
      return `[Picked Browser Element #${idx + 1}${c.url ? ` @ ${c.url}` : ''}]\nSelector: ${c.selector || c.label}\n${c.snippet ? `Details:\n${c.snippet.slice(0, 1500)}` : ''}`
    }
    if (c.type === 'window-snapshot') {
      return `[Desktop Window SnapShot #${idx + 1}: ${c.appName || 'Window'}${c.windowTitle ? ` — ${c.windowTitle}` : ''}]\n${c.snippet ? c.snippet.slice(0, 2500) : '(screenshot attached)'}`
    }
    return `[Context #${idx + 1}: ${c.label}]\n${c.comment || c.snippet || ''}`
  })
  return `Attached Context Chips:\n${sections.join('\n\n')}\n\n`
}
