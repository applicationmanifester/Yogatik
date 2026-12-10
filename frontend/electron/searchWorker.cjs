// Scans file contents on a thread that can be killed.
//
// A runaway regex cannot be interrupted from inside the thread running it —
// timers do not fire, promises do not settle, and `AbortSignal` is not
// consulted by the regex engine. The ONLY way to bound it is to run it
// somewhere terminable, which is what worker_threads gives us.
//
// safeRegex.cjs rejects the known-catastrophic shapes before we get here; this
// is the backstop for the ones it does not recognise, and it is the layer that
// makes the guarantee real rather than best-effort.

const fs = require('fs')
const readline = require('readline')
const { parentPort, workerData } = require('worker_threads')
const { safeRegExp } = require('./safeRegex.cjs')
const { looksBinary } = require('./searchFilter.cjs')

const MAX_SNIPPET_CHARS = 4000

function lineSnippet(value, matchOffset = 0) {
  if (value.length <= MAX_SNIPPET_CHARS) return { text: value }
  const start = Math.max(0, Math.min(matchOffset - Math.floor(MAX_SNIPPET_CHARS / 4), value.length - MAX_SNIPPET_CHARS))
  const end = Math.min(value.length, start + MAX_SNIPPET_CHARS)
  return {
    text: `${start > 0 ? '…' : ''}${value.slice(start, end)}${end < value.length ? '…' : ''}`,
    text_truncated: true,
    line_length: value.length,
    match_offset: matchOffset,
  }
}

/** Scan every text line without loading the whole file or skipping long lines. */
async function scanFile(file, { query, useRegex, regex, caseSensitive, contextLines, maxPerFile = Number.POSITIVE_INFINITY }) {
  const out = []
  let handle
  let input
  let lines
  try {
    parentPort.postMessage({ type: 'progress' })
    // Check only the binary-detection header, then stream the file. The former
    // readFileSync path duplicated every complete file in worker memory.
    handle = await fs.promises.open(file, 'r')
    const header = Buffer.alloc(8192)
    const { bytesRead } = await handle.read(header, 0, header.length, 0)
    await handle.close()
    handle = null
    if (looksBinary(header.subarray(0, bytesRead))) return out

    input = fs.createReadStream(file)
    lines = readline.createInterface({ input, crlfDelay: Infinity })
  } catch {
    try { await handle?.close() } catch {}
    input?.destroy()
    return out
  }

  const contextLimit = Math.max(0, Math.min(20, Number(contextLines) || 0))
  const before = []
  const pending = []
  const lowerQuery = caseSensitive ? query : query.toLowerCase()
  let lineNumber = 0
  let matchesFound = 0

  try {
    for await (const line of lines) {
      lineNumber++
      if (lineNumber % 1000 === 0) parentPort.postMessage({ type: 'progress' })
      if (contextLimit) {
        for (const match of pending) match.context_after.push(lineSnippet(line).text)
        while (pending.length && pending[0].context_after.length >= contextLimit) out.push(pending.shift())
      }

      let offset = -1
      if (useRegex) {
        const found = regex.exec(line)
        if (found) offset = found.index
        regex.lastIndex = 0
      } else {
        offset = (caseSensitive ? line : line.toLowerCase()).indexOf(lowerQuery)
      }

      if (offset >= 0) {
        matchesFound++
        const snippet = lineSnippet(line, offset)
        const match = {
          path: file,
          line: lineNumber,
          text: snippet.text,
          ...(snippet.text_truncated ? {
            text_truncated: true,
            line_length: snippet.line_length,
            match_offset: snippet.match_offset,
          } : {}),
        }
        if (contextLimit) {
          match.context_before = before.slice(-contextLimit).map(value => lineSnippet(value).text)
          match.context_after = []
          pending.push(match)
        } else out.push(match)
        if (matchesFound >= maxPerFile) break
      }

      if (contextLimit) {
        before.push(line)
        if (before.length > contextLimit) before.shift()
      }
    }
  } catch {
    // A file may be removed or replaced during search; keep matches already
    // collected and continue with the remaining workspace files.
  } finally {
    lines?.close()
    input?.destroy()
  }
  out.push(...pending)
  return out
}

async function run() {
  const {
    files = [], query = '', useRegex = false,
    maxResults = Number.POSITIVE_INFINITY,
    maxPerFile = Number.POSITIVE_INFINITY,
    caseSensitive = false, contextLines = 0,
  } = workerData || {}

  let regex = null
  if (useRegex) {
    const { regex: compiled, reason } = safeRegExp(query, caseSensitive ? '' : 'i')
    if (!compiled) {
      // Refusing is the correct outcome, and the caller degrades to a literal
      // search rather than being told "no results" for a pattern that was
      // never run.
      parentPort.postMessage({ ok: false, rejected: true, reason })
      return
    }
    regex = compiled
  }

  const results = []
  for (const file of files) {
    const hits = await scanFile(file, { query, useRegex, regex, caseSensitive, contextLines, maxPerFile })
    results.push(...hits)
    if (results.length >= maxResults) {
      parentPort.postMessage({ ok: true, results, truncated: true })
      return
    }
    parentPort.postMessage({ type: 'progress' })
  }
  parentPort.postMessage({ ok: true, results, truncated: false })
}

run().catch((e) => {
  parentPort.postMessage({ ok: false, reason: e?.message || String(e) })
})
