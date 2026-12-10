/**
 * toolCompactor.js — Structural and semantic compaction of tool outputs for LLM context windows.
 * Includes fail-open, command-aware filters (git diff, grep, tree/ls, deduplicated logs)
 * alongside structured array/object compaction and binary field stripping.
 */

const HEAVY_KEY_PATTERN = /data_?url|dataurl|base64|blob|rawbuffer|audiobuffer|screenshot|image|photo|pdf_data|pptx_data/i
const MIN_FILTER_SIZE = 600
const MAX_FILTER_INPUT = 512_000
const GIT_DIFF_HUNK_MAX_LINES = 80

/**
 * Compact a unified git diff while preserving file boundaries, hunk headers,
 * and +/- change counts. Explicitly marks truncated hunks so the model never
 * mistakes a partial diff for the complete patch.
 */
export function compactGitDiff(input, maxLines = 400) {
  const output = []
  let file = ''
  let added = 0
  let removed = 0
  let shown = 0
  let omitted = 0
  let inHunk = false
  let truncated = false

  const flushOmitted = () => {
    if (omitted === 0) return
    output.push(`  ... (${omitted} lines truncated)`)
    truncated = true
    omitted = 0
  }
  const flushCounts = () => {
    if (file && (added > 0 || removed > 0)) output.push(`  +${added} -${removed}`)
  }

  let offset = 0
  for (;;) {
    const newline = input.indexOf('\n', offset)
    const end = newline < 0 ? input.length : newline
    const row = input.slice(offset, end)

    if (row.startsWith('diff --git') || row.startsWith('@@')) {
      flushOmitted()
      shown = 0
      inHunk = row.startsWith('@@')
      if (inHunk) {
        output.push(`  ${row}`)
      } else {
        flushCounts()
        const marker = row.indexOf(' b/')
        file = marker < 0 ? 'unknown' : row.slice(marker + 3)
        output.push(`\n${file}`)
        added = 0
        removed = 0
      }
    } else if (inHunk) {
      const isAdd = row[0] === '+' && !row.startsWith('+++')
      const isDel = row[0] === '-' && !row.startsWith('---')
      if (isAdd) added += 1
      if (isDel) removed += 1
      if (isAdd || isDel) {
        if (shown < GIT_DIFF_HUNK_MAX_LINES) {
          output.push(`  ${row}`)
          shown += 1
        } else {
          omitted += 1
        }
      } else if (shown > 0 && shown < GIT_DIFF_HUNK_MAX_LINES && row[0] !== '\\') {
        output.push(`  ${row}`)
        shown += 1
      }
    }

    if (output.length >= maxLines) {
      output.push('\n... (more changes truncated)')
      truncated = true
      break
    }
    if (newline < 0) break
    offset = newline + 1
  }

  flushOmitted()
  flushCounts()
  if (truncated) {
    output.push('\n[diff truncated by toolCompactor; request targeted file/hunk if full context needed]')
  }
  return output.join('\n').trim()
}

/**
 * Compact grep / ripgrep style `file:line:content` output by grouping matches per file.
 */
export function compactGrepOutput(input, maxPerFile = 10, maxFiles = 30) {
  const groups = new Map()
  const lines = input.split('\n')
  let totalMatches = 0

  for (const line of lines) {
    const m = line.match(/^([^:\s\n\r]{1,260}):(\d+):(.*)$/)
    if (!m) continue
    const [, file, lineNum, content] = m
    if (/^\d{4}-\d{2}-\d{2}[T_]\d{2}$/.test(file)) continue
    totalMatches += 1
    if (!groups.has(file)) groups.set(file, [])
    groups.get(file).push(`${lineNum}: ${content.trim().slice(0, 160)}`)
  }
  if (totalMatches < 8 || groups.size === 0) return input

  const out = []
  let fileIdx = 0
  for (const [file, hits] of groups.entries()) {
    if (fileIdx >= maxFiles) {
      out.push(`... (${groups.size - maxFiles} more files omitted)`)
      break
    }
    fileIdx += 1
    out.push(`${file} (${hits.length} matches):`)
    for (const hit of hits.slice(0, maxPerFile)) out.push(`  ${hit}`)
    if (hits.length > maxPerFile) out.push(`  ... (${hits.length - maxPerFile} more matches in file)`)
  }
  return out.join('\n')
}

/**
 * Collapse consecutive or repeated log lines while preserving order and occurrence counts.
 */
export function compactDedupLogs(input, maxLines = 220) {
  const lines = input.split('\n')
  if (lines.length < 15) return input
  const normalize = (s) => s.replace(/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\s*/, '').trim()
  const out = []
  let prevNorm = null
  let prevRaw = ''
  let count = 0

  const flush = () => {
    if (count === 0) return
    out.push(count > 1 ? `${prevRaw}  [repeated ${count}x]` : prevRaw)
    count = 0
  }

  for (const line of lines) {
    const norm = normalize(line)
    if (norm && norm === prevNorm) {
      count += 1
    } else {
      flush()
      prevNorm = norm
      prevRaw = line
      count = 1
    }
    if (out.length >= maxLines) {
      out.push(`... (${lines.length - out.length} log lines truncated)`)
      return out.join('\n')
    }
  }
  flush()
  return out.join('\n')
}

/**
 * Compact large tree / directory listings while preserving top-level structure.
 */
export function compactTreeOutput(input, maxLines = 180) {
  const lines = input.split('\n')
  if (lines.length <= maxLines) return input
  const head = lines.slice(0, Math.floor(maxLines * 0.75))
  const tail = lines.slice(-Math.floor(maxLines * 0.2))
  return `${head.join('\n')}\n... (${lines.length - head.length - tail.length} entries omitted)\n${tail.join('\n')}`
}

/**
 * Fail-open command-aware text compactor. Selects an appropriate filter by shape,
 * applies it safely, and only accepts the output if it is non-empty and smaller.
 */
export function autoCompactText(text) {
  if (typeof text !== 'string' || text.length < MIN_FILTER_SIZE || text.length > MAX_FILTER_INPUT) {
    return text
  }
  try {
    let candidate = null
    if (text.includes('diff --git ') && text.includes('\n@@')) {
      candidate = compactGitDiff(text)
    } else if (/^[^:\s\n\r]{1,260}:\d+:/m.test(text) && !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/m.test(text) && (text.match(/^[^:\s\n\r]{1,260}:\d+:/gm) || []).length >= 8) {
      candidate = compactGrepOutput(text)
    } else if ((text.match(/^[├└│ ]+[─ ]/gm) || []).length >= 25) {
      candidate = compactTreeOutput(text)
    } else if (text.split('\n').length >= 20) {
      candidate = compactDedupLogs(text)
    }
    if (typeof candidate === 'string' && candidate.length > 0 && candidate.length < text.length) {
      return candidate
    }
  } catch {
    // Fail-open: never break a request because a compactor threw
  }
  return text
}

/**
 * Recursively strip oversized binary/image/data-URL data from tool output objects.
 */
export function stripHeavyFields(obj, depth = 0) {
  if (depth > 6 || !obj || typeof obj !== 'object') return obj
  if (Array.isArray(obj)) return obj.map(item => stripHeavyFields(item, depth + 1))

  const clean = {}
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string') {
      if ((HEAVY_KEY_PATTERN.test(k) || v.startsWith('data:')) && v.length > 150) {
        clean[k] = `[${k} binary omitted (${Math.round(v.length / 1024)} KB - rendered in UI)]`
        continue
      }
    }
    clean[k] = stripHeavyFields(v, depth + 1)
  }
  return clean
}

/**
 * Compact large tool payloads to fit within character constraints while preserving structure.
 *
 * @param {any} result - The tool execution result
 * @param {number} [maxChars=12000] - Maximum allowed character length
 * @returns {string} Clean, compact JSON or string representation
 */
export function compactToolResult(result, maxChars = 12000) {
  if (result === undefined || result === null) return ''
  // fs_search is explicitly uncapped: its complete match set must reach the
  // model instead of being shortened by the generic context-efficiency rules.
  if (result?.tool === 'fs_search' || result?.tool === 'fs_find_files') {
    try { return JSON.stringify(result) } catch { return String(result) }
  }
  if (typeof result === 'string') {
    const filtered = autoCompactText(result)
    if (filtered.length <= maxChars) return filtered
    const head = filtered.slice(0, Math.floor(maxChars * 0.75))
    const tail = filtered.slice(-Math.floor(maxChars * 0.2))
    return `${head}\n\n... [${filtered.length - head.length - tail.length} characters compacted] ...\n\n${tail}`
  }

  // Never alter explicit error traces — the model needs the full error to recover
  if (result?.is_error === true || result?.error === true) {
    let errStr = ''
    try { errStr = JSON.stringify(result) } catch { errStr = String(result) }
    return errStr.length <= maxChars ? errStr : errStr.slice(0, maxChars)
  }

  // 1. Strip binary data
  let cleaned = stripHeavyFields(result)

  // 2. Apply command-aware compaction to large string fields (e.g. stdout, diff, output)
  if (cleaned && typeof cleaned === 'object' && !Array.isArray(cleaned)) {
    for (const key of ['stdout', 'output', 'diff', 'text', 'content']) {
      if (typeof cleaned[key] === 'string') {
        cleaned[key] = autoCompactText(cleaned[key])
      }
    }
  }

  // 2. Compact large arrays inside result
  if (Array.isArray(cleaned) && cleaned.length > 25) {
    cleaned = [
      ...cleaned.slice(0, 15),
      { _compacted: `[... ${cleaned.length - 20} items omitted for context efficiency ...]` },
      ...cleaned.slice(-5),
    ]
  } else if (typeof cleaned === 'object') {
    for (const [k, v] of Object.entries(cleaned)) {
      if (Array.isArray(v) && v.length > 25) {
        cleaned[k] = [
          ...v.slice(0, 15),
          { _compacted: `[... ${v.length - 20} items omitted for context efficiency ...]` },
          ...v.slice(-5),
        ]
      }
    }
  }

  let jsonStr = ''
  try {
    jsonStr = JSON.stringify(cleaned)
  } catch {
    jsonStr = String(cleaned)
  }

  if (jsonStr.length <= maxChars) return jsonStr

  // Fallback head/tail string compaction for very dense JSON objects
  const head = jsonStr.slice(0, Math.floor(maxChars * 0.8))
  return `${head} ... [output truncated to fit token window]}`
}
