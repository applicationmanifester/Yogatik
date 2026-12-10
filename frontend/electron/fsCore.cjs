// The parts of the filesystem bridge where getting it slightly wrong destroys
// the user's work. Electron-free on purpose — exactly like rootsCore.cjs, this
// split is the only reason any of it is testable, and these are the functions
// whose correctness the user's files depend on.
//
// Every rule here was written against a MEASURED failure, driven through the
// real handlers against a real temp directory (see electronFsBridge.test.js):
//
//   fs_edit with old_string:"" and replace_all turned "hello" into "hXeXlXlXo"
//   fs_write turned a CRLF file into an LF file, i.e. a whole-file git diff
//   fs_read truncated at maxBytes and said nothing, so the model believed it
//     had seen the entire file and then rewrote it from that belief
//   fs_move renamed onto an existing file and destroyed it silently
//   fs_write was writeFile-in-place: a crash mid-write truncates the original

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

// ── Encoding ────────────────────────────────────────────────────────────────
// Not a general charset detector, and it does not pretend to be. It recognises
// the encodings a text editor actually meets on Windows, and round-trips them.

const BOMS = [
  { name: 'utf8', bytes: [0xEF, 0xBB, 0xBF], enc: 'utf8' },
  { name: 'utf16le', bytes: [0xFF, 0xFE], enc: 'utf16le' },
  { name: 'utf16be', bytes: [0xFE, 0xFF], enc: null },   // Node cannot encode BE
]

function detectBom(buf) {
  for (const b of BOMS) {
    if (buf.length >= b.bytes.length && b.bytes.every((v, i) => buf[i] === v)) return b
  }
  return null
}

/**
 * A file is binary if it holds a NUL in the part we sampled. Same test the
 * search filter uses; kept here so a caller can refuse to hand a JPEG to a
 * language model as "text".
 */
function looksBinaryBuffer(buf, sample = 8000) {
  const n = Math.min(buf.length, sample)
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true
  return false
}

/**
 * Decode a buffer, remembering everything needed to write it back unchanged.
 * @returns {{text, encoding, bom, binary}}
 */
function decodeBuffer(buf) {
  const bom = detectBom(buf)
  if (bom) {
    if (!bom.enc) {
      // UTF-16BE: readable, but Node cannot write it back, so say so rather
      // than silently converting the user's file to something else.
      return { text: buf.swap16().slice(2).toString('utf16le'), encoding: 'utf16be', bom: true, binary: false, readOnly: true }
    }
    return { text: buf.slice(bom.bytes.length).toString(bom.enc), encoding: bom.name, bom: true, binary: false }
  }
  // A UTF-16LE file without a BOM shows as text bytes interleaved with NULs.
  // Without this check it trips the binary test and the file reads as unusable.
  if (buf.length >= 2 && buf.length % 2 === 0) {
    let nulOdd = 0
    const n = Math.min(buf.length, 512)
    for (let i = 1; i < n; i += 2) if (buf[i] === 0) nulOdd++
    if (nulOdd > n / 4) return { text: buf.toString('utf16le'), encoding: 'utf16le', bom: false, binary: false }
  }
  return { text: buf.toString('utf8'), encoding: 'utf8', bom: false, binary: looksBinaryBuffer(buf) }
}

/** Turn text back into bytes the way the file was originally stored. */
function encodeText(text, { encoding = 'utf8', bom = false } = {}) {
  if (encoding === 'utf16le') {
    const body = Buffer.from(text, 'utf16le')
    return bom ? Buffer.concat([Buffer.from([0xFF, 0xFE]), body]) : body
  }
  const body = Buffer.from(text, 'utf8')
  return bom ? Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), body]) : body
}

// ── Line endings ────────────────────────────────────────────────────────────

/**
 * What this file uses. A model writes '\n' whatever it was handed, so without
 * this every edit to a CRLF file rewrites all of it and the diff is the whole
 * file — which is how a one-line change becomes unreviewable.
 */
function detectEol(text) {
  const crlf = (text.match(/\r\n/g) || []).length
  const lf = (text.match(/(?<!\r)\n/g) || []).length
  if (crlf === 0 && lf === 0) return null      // no newline at all: don't guess
  return crlf >= lf ? '\r\n' : '\n'
}

/** Normalise to '\n' for matching, then restore on the way out. */
function toLf(text) { return String(text).replace(/\r\n/g, '\n') }
function applyEol(text, eol) {
  if (!eol || eol === '\n') return toLf(text)
  return toLf(text).replace(/\n/g, eol)
}

// ── Editing ─────────────────────────────────────────────────────────────────

/**
 * Count occurrences without `text.split(needle).length - 1`, which allocates an
 * array of every fragment — on a large file that is a needless copy of the
 * whole thing, and with an empty needle it is an array of every character.
 */
function countOccurrences(haystack, needle) {
  if (!needle) return 0
  let n = 0
  let i = haystack.indexOf(needle)
  while (i !== -1) { n++; i = haystack.indexOf(needle, i + needle.length) }
  return n
}

function replaceAllLiteral(haystack, needle, replacement) {
  if (!needle) return haystack
  let out = ''
  let from = 0
  let i = haystack.indexOf(needle)
  while (i !== -1) {
    out += haystack.slice(from, i) + replacement
    from = i + needle.length
    i = haystack.indexOf(needle, from)
  }
  return out + haystack.slice(from)
}

/**
 * The pure edit. Returns the new text and how many replacements happened, or
 * throws with a message the MODEL can act on — "not found" and "not unique"
 * are both recoverable if you say which one it is.
 *
 * @throws on an empty old_string. That is not an edit, it is a request to
 * insert the replacement between every character of the file, which is what
 * the old implementation actually did.
 */
function normalizeQuotes(s) {
  return String(s || '').replace(/[\u2018\u2019`"]/g, "'")
}

function normalizePunct(s) {
  return String(s || '').replace(/[;,]\s*$/, '')
}

/**
 * Robust fuzzy line matching:
 * Pass 1: Trimmed line matching
 * Pass 2: Internal whitespace normalization (collapses multiple spaces/tabs)
 * Pass 3: Quote-agnostic matching (' vs " vs `)
 * Pass 4: Trailing punctuation tolerance (; and ,)
 * Pass 5: Blank-line-tolerant non-empty line sequence matching
 */
function findFuzzyLineMatches(fileLines, oldString) {
  const oldRawLines = toLf(oldString).split('\n')
  const oldTrimmed = oldRawLines.map(l => l.trim())
  if (!oldTrimmed.filter(Boolean).length) return []

  const matches = []

  // Helper to record match range { startIdx, lineCount }
  const addMatch = (startIdx, lineCount) => {
    if (!matches.some(m => m.startIdx === startIdx)) {
      matches.push({ startIdx, lineCount })
    }
  }

  // Pass 1: Direct trimmed line matching (same line count)
  for (let i = 0; i <= fileLines.length - oldTrimmed.length; i++) {
    let matched = true
    for (let j = 0; j < oldTrimmed.length; j++) {
      if (fileLines[i + j].trim() !== oldTrimmed[j]) {
        matched = false
        break
      }
    }
    if (matched) addMatch(i, oldTrimmed.length)
  }
  if (matches.length > 0) return matches

  // Pass 2: Internal whitespace normalization (collapses multiple spaces/tabs)
  const normOld = oldTrimmed.map(l => l.replace(/\s+/g, ' ').trim())
  for (let i = 0; i <= fileLines.length - normOld.length; i++) {
    let matched = true
    for (let j = 0; j < normOld.length; j++) {
      if (fileLines[i + j].replace(/\s+/g, ' ').trim() !== normOld[j]) {
        matched = false
        break
      }
    }
    if (matched) addMatch(i, normOld.length)
  }
  if (matches.length > 0) return matches

  // Pass 3: Quote-agnostic matching (' vs " vs `)
  const quoteOld = normOld.map(normalizeQuotes)
  for (let i = 0; i <= fileLines.length - quoteOld.length; i++) {
    let matched = true
    for (let j = 0; j < quoteOld.length; j++) {
      if (normalizeQuotes(fileLines[i + j].replace(/\s+/g, ' ').trim()) !== quoteOld[j]) {
        matched = false
        break
      }
    }
    if (matched) addMatch(i, quoteOld.length)
  }
  if (matches.length > 0) return matches

  // Pass 4: Trailing punctuation tolerance (; and ,)
  const punctOld = quoteOld.map(normalizePunct)
  for (let i = 0; i <= fileLines.length - punctOld.length; i++) {
    let matched = true
    for (let j = 0; j < punctOld.length; j++) {
      const fLine = normalizePunct(normalizeQuotes(fileLines[i + j].replace(/\s+/g, ' ').trim()))
      if (fLine !== punctOld[j]) {
        matched = false
        break
      }
    }
    if (matched) addMatch(i, punctOld.length)
  }
  if (matches.length > 0) return matches

  // Pass 5: Blank-line-tolerant matching (compare non-empty lines, preserve file bounds)
  const nonBlankOld = []
  for (let j = 0; j < oldTrimmed.length; j++) {
    if (oldTrimmed[j]) nonBlankOld.push(normalizePunct(normalizeQuotes(normOld[j])))
  }
  if (nonBlankOld.length > 0) {
    const nonBlankFile = []
    for (let i = 0; i < fileLines.length; i++) {
      const t = fileLines[i].trim()
      if (t) {
        nonBlankFile.push({
          idx: i,
          norm: normalizePunct(normalizeQuotes(fileLines[i].replace(/\s+/g, ' ').trim())),
        })
      }
    }
    for (let i = 0; i <= nonBlankFile.length - nonBlankOld.length; i++) {
      let matched = true
      for (let j = 0; j < nonBlankOld.length; j++) {
        if (nonBlankFile[i + j].norm !== nonBlankOld[j]) {
          matched = false
          break
        }
      }
      if (matched) {
        const startIdx = nonBlankFile[i].idx
        const endIdx = nonBlankFile[i + nonBlankOld.length - 1].idx
        addMatch(startIdx, endIdx - startIdx + 1)
      }
    }
  }

  return matches
}

/**
 * Finds the closest matching snippet in file lines for actionable error diagnostics.
 */
function findClosestSnippet(fileLines, oldString) {
  const oldTokens = new Set(toLf(oldString).toLowerCase().match(/\b[a-z0-9_$]{3,}\b/g) || [])
  if (!oldTokens.size || !fileLines.length) return null

  let bestScore = 0
  let bestIdx = 0
  const windowSize = Math.max(1, Math.min(toLf(oldString).split('\n').length, 10))

  for (let i = 0; i <= fileLines.length - windowSize; i++) {
    const slice = fileLines.slice(i, i + windowSize).join(' ').toLowerCase()
    let score = 0
    for (const token of oldTokens) {
      if (slice.includes(token)) score++
    }
    if (score > bestScore) {
      bestScore = score
      bestIdx = i
    }
  }

  if (bestScore > 0) {
    const excerpt = fileLines.slice(bestIdx, Math.min(fileLines.length, bestIdx + windowSize)).join('\n')
    return { line: bestIdx + 1, excerpt }
  }
  return null
}

/**
 * The pure edit. Returns the new text and how many replacements happened, or
 * throws with a message the MODEL can act on — "not found" and "not unique"
 * are both recoverable if you say which one it is.
 *
 * Supports exact match first, followed by fuzzy line-by-line whitespace matching.
 */
function applyEdit(text, oldString, newString, replaceAll = false, { startLine = 0, endLine = 0 } = {}) {
  if (typeof oldString !== 'string' || oldString === '') {
    throw new Error('old_string must be a non-empty string. To create or replace a whole file use fs_write.')
  }
  if (oldString === newString) {
    throw new Error('old_string and new_string are identical — nothing to do.')
  }

  const allLines = toLf(text).split('\n')

  if (startLine > 0 || endLine > 0) {
    const startIdx = Math.max(0, (startLine || 1) - 1)
    const endIdx = endLine > 0 ? Math.min(allLines.length, endLine) : allLines.length
    const sliceLines = allLines.slice(startIdx, endIdx)
    const sliceText = sliceLines.join('\n')

    let count = countOccurrences(sliceText, oldString)
    if (count === 0) {
      // Fuzzy line match fallback inside slice
      const fuzzyMatches = findFuzzyLineMatches(sliceLines, oldString)
      if (fuzzyMatches.length === 1) {
        const { startIdx: matchLineIdx, lineCount } = fuzzyMatches[0]
        const replacementLines = toLf(newString ?? '').split('\n')
        const newSlice = [
          ...sliceLines.slice(0, matchLineIdx),
          ...replacementLines,
          ...sliceLines.slice(matchLineIdx + lineCount),
        ]
        const result = [
          ...allLines.slice(0, startIdx),
          ...newSlice,
          ...allLines.slice(endIdx),
        ].join('\n')
        return { text: result, replaced: 1 }
      }
      if (fuzzyMatches.length > 1 && !replaceAll) {
        throw new Error(`old_string is not unique (${fuzzyMatches.length} fuzzy matches) within lines ${startLine || 1} to ${endLine || allLines.length}; add more surrounding context`)
      }
      const close = findClosestSnippet(sliceLines, oldString)
      const closeHint = close ? ` Closest match near line ${startIdx + close.line}:\n${close.excerpt}` : ''
      throw new Error(`old_string not found within lines ${startLine || 1} to ${endLine || allLines.length}.${closeHint}`)
    }

    if (count > 1 && !replaceAll) {
      throw new Error(`old_string is not unique (${count} matches) within lines ${startLine || 1} to ${endLine || allLines.length}; set replace_all or narrow the line range`)
    }

    const modifiedSlice = replaceAll
      ? replaceAllLiteral(sliceText, oldString, newString ?? '')
      : (() => {
        const i = sliceText.indexOf(oldString)
        return sliceText.slice(0, i) + (newString ?? '') + sliceText.slice(i + oldString.length)
      })()

    const result = [
      ...allLines.slice(0, startIdx),
      ...modifiedSlice.split('\n'),
      ...allLines.slice(endIdx),
    ].join('\n')

    return { text: result, replaced: replaceAll ? count : 1 }
  }

  const count = countOccurrences(text, oldString)
  if (count === 0) {
    // Fuzzy line-by-line fallback across entire file
    const fuzzyMatches = findFuzzyLineMatches(allLines, oldString)
    if (fuzzyMatches.length === 1) {
      const { startIdx: matchLineIdx, lineCount } = fuzzyMatches[0]
      const replacementLines = toLf(newString ?? '').split('\n')
      const result = [
        ...allLines.slice(0, matchLineIdx),
        ...replacementLines,
        ...allLines.slice(matchLineIdx + lineCount),
      ].join('\n')
      return { text: result, replaced: 1 }
    }
    if (fuzzyMatches.length > 1 && !replaceAll) {
      throw new Error(`old_string is not unique (${fuzzyMatches.length} fuzzy whitespace matches); set replace_all or add more surrounding context`)
    }
    const close = findClosestSnippet(allLines, oldString)
    const closeHint = close ? ` Closest match near line ${close.line}:\n${close.excerpt}` : ''
    throw new Error(`old_string not found in file.${closeHint}`)
  }

  if (count > 1 && !replaceAll) {
    throw new Error(`old_string is not unique (${count} matches); set replace_all or add more surrounding context`)
  }
  const next = replaceAll
    ? replaceAllLiteral(text, oldString, newString ?? '')
    : (() => {
      const i = text.indexOf(oldString)
      return text.slice(0, i) + (newString ?? '') + text.slice(i + oldString.length)
    })()
  return { text: next, replaced: replaceAll ? count : 1 }
}

// ── Identity ────────────────────────────────────────────────────────────────

/** Cheap content identity, used to notice a file changing under an edit. */
function hashContent(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8')
  return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16)
}

// ── Atomic write ────────────────────────────────────────────────────────────

/**
 * Write bytes so that the file on disk is either entirely the old content or
 * entirely the new one, never a truncated half.
 *
 * writeFile() opens with O_TRUNC: the original is destroyed the instant the
 * call starts, and a crash, a full disk or a killed process in the middle
 * leaves a zero-length or half-written file with no copy anywhere. Writing a
 * sibling temp file and renaming is atomic on both POSIX and NTFS, and the
 * fsync is what makes that promise survive a power cut rather than just a
 * process crash.
 *
 * The temp file is a SIBLING because rename is only atomic within a filesystem;
 * os.tmpdir() is frequently a different volume.
 */
async function writeFileAtomic(file, data, { mode } = {}) {
  const dir = path.dirname(file)
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`)
  let handle = null
  try {
    await fs.promises.mkdir(dir, { recursive: true })
    handle = await fs.promises.open(tmp, 'w', mode ?? 0o666)
    await handle.writeFile(data)
    await handle.sync()          // bytes are on the platter, not just in cache
    await handle.close()
    handle = null
    // Preserve the original's permission bits: a rename replaces the inode, so
    // an executable script would silently lose its +x without this.
    if (mode != null) { try { await fs.promises.chmod(tmp, mode) } catch { /* best effort */ } }
    await fs.promises.rename(tmp, file)
  } catch (e) {
    if (handle) { try { await handle.close() } catch { /* closing a broken handle */ } }
    try { await fs.promises.unlink(tmp) } catch { /* nothing to clean */ }
    throw e
  }
}

/** The mode of an existing file, or null when it does not exist yet. */
async function existingMode(file) {
  try { return (await fs.promises.stat(file)).mode & 0o777 } catch { return null }
}

// ── Reading ─────────────────────────────────────────────────────────────────

/**
 * Read a file and be HONEST about what came back.
 *
 * The old handler sliced the buffer at maxBytes and returned a bare string, so
 * a 4MB file arrived as its first 500KB with nothing to distinguish it from a
 * complete one — and the model then edited, or rewrote, from that belief. It
 * also cut the buffer mid-codepoint, putting a replacement character at the
 * boundary of every large file.
 *
 * @param {object} opts
 * @param {number} [opts.maxBytes]  byte ceiling for the whole-file path
 * @param {number} [opts.offset]    1-based first line, for a ranged read
 * @param {number} [opts.limit]     number of lines to return
 */
function extractOutline(allLines) {
  const sigRe = /^(?:\s*)(?:export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|type|interface|enum)\b|(?:async\s+)?function\s+[A-Za-z_$][\w$]*|class\s+[A-Za-z_$][\w$]*|(?:const|let)\s+[A-Za-z_$][\w$]*\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>|def\s+[A-Za-z_]\w*|async\s+def\s+[A-Za-z_]\w*|func\s+|(?:pub\s+)?(?:async\s+)?fn\s+|(?:pub\s+)?(?:struct|enum|trait|impl)\s+|ipcMain\.handle\(|#{1,3}\s+\S)/
  const out = []
  for (let i = 0; i < allLines.length; i++) {
    const line = allLines[i]
    if (sigRe.test(line)) out.push(`${i + 1}: ${line.trimEnd()}`)
  }
  return out
}

async function readFileSmart(file, {
  maxBytes = Number.POSITIVE_INFINITY,
  offset = 0,
  limit = 0,
  tail = 0,
  find = '',
  surround = 10,
  lineNumbers = false,
  signaturesOnly = false,
} = {}) {
  const stat = await fs.promises.stat(file)
  if (stat.isDirectory()) throw new Error('Path is a directory, not a file')

  const buf = await fs.promises.readFile(file)
  const { text, encoding, bom, binary, readOnly } = decodeBuffer(buf)

  if (binary) {
    return {
      binary: true, truncated: false, bytes: stat.size, encoding, bom,
      content: '',
      note: `${path.basename(file)} is a binary file (${stat.size} bytes); its bytes were not decoded as text.`,
    }
  }

  const eol = detectEol(text)
  const allLines = toLf(text).split('\n')
  const totalLines = allLines.length

  const base = {
    binary: false, bytes: stat.size, encoding, bom, eol: eol === '\r\n' ? 'crlf' : 'lf',
    readOnly: !!readOnly,
    hash: hashContent(buf),
    mtimeMs: stat.mtimeMs,
    lines: totalLines,
  }

  if (signaturesOnly) {
    const outline = extractOutline(allLines)
    const content = outline.join('\n')
    return {
      ...base,
      content,
      returned_lines: outline.length,
      estimated_tokens: Math.round(content.length / 3.8),
      truncated: false,
      note: `Outline of ${totalLines} lines (${outline.length} symbol/signature lines). Use start_line & limit to read any section.`,
    }
  }

  let start = 0
  let end = totalLines
  let matchLine = undefined
  let isRanged = false

  if (find && typeof find === 'string' && find.trim()) {
    isRanged = true
    const term = find.trim().toLowerCase()
    const idx = allLines.findIndex(l => l.toLowerCase().includes(term))
    if (idx !== -1) {
      matchLine = idx + 1
      const surr = Math.max(1, Number(surround) || 10)
      start = Math.max(0, idx - surr)
      end = Math.min(totalLines, idx + surr + 1)
    } else {
      return {
        ...base,
        content: '',
        note: `Pattern "${find}" was not found in ${path.basename(file)} (${totalLines} lines).`,
        match_line: null,
      }
    }
  } else if (tail > 0 || offset < 0) {
    isRanged = true
    const t = tail > 0 ? tail : Math.abs(offset)
    start = Math.max(0, totalLines - t)
    end = totalLines
  } else if (offset > 0 || limit > 0) {
    isRanged = true
    start = Math.max(0, (offset || 1) - 1)
    end = limit > 0 ? Math.min(totalLines, start + limit) : totalLines
  }

  if (isRanged) {
    const sliced = allLines.slice(start, end)
    const content = sliced.join('\n')
    const maxLineNum = end
    const padLen = String(maxLineNum).length + 1
    const numbered_content = sliced
      .map((line, i) => `${String(start + 1 + i).padStart(padLen, ' ')} | ${line}`)
      .join('\n')

    return {
      ...base,
      content,
      numbered_content: lineNumbers ? numbered_content : undefined,
      range: { firstLine: start + 1, lastLine: end },
      returned_lines: sliced.length,
      estimated_tokens: Math.round(content.length / 3.8),
      match_line: matchLine,
      truncated: end < totalLines || start > 0,
      note: end < totalLines
        ? `Lines ${start + 1}-${end} of ${totalLines}. To read next section: { start_line: ${end + 1}, limit: ${end - start} }`
        : undefined,
    }
  }

  if (buf.length > maxBytes) {
    // Cut on a LINE boundary inside the budget: a decoded string sliced at a
    // byte count can end mid-character, and half a line is worse than none.
    const head = buf.slice(0, maxBytes)
    const decodedHead = decodeBuffer(head).text
    const lastNl = decodedHead.lastIndexOf('\n')
    const content = lastNl > 0 ? decodedHead.slice(0, lastNl) : decodedHead
    const contentLines = content.split('\n').length
    return {
      ...base,
      content,
      truncated: true,
      returned_lines: contentLines,
      estimated_tokens: Math.round(content.length / 3.8),
      note: `TRUNCATED: showing lines 1-${contentLines} of ${totalLines} (${stat.size} bytes). Read next section with { start_line: ${contentLines + 1} } — do NOT rewrite this file from what you have seen.`,
    }
  }

  return {
    ...base,
    content: text,
    truncated: false,
    returned_lines: totalLines,
    estimated_tokens: Math.round(text.length / 3.8),
    numbered_content: lineNumbers
      ? allLines.map((line, i) => `${String(i + 1).padStart(String(totalLines).length + 1, ' ')} | ${line}`).join('\n')
      : undefined,
  }
}

// ── Standard Error Codes ────────────────────────────────────────────────────

const FS_ERRORS = Object.freeze({
  PATH_OUTSIDE_WORKSPACE: 'PATH_OUTSIDE_WORKSPACE',
  FILE_NOT_FOUND: 'FILE_NOT_FOUND',
  RESERVED_DEVICE_NAME: 'RESERVED_DEVICE_NAME',
  IMMUTABLE_ZONE: 'IMMUTABLE_ZONE',
  PERMISSION_DENIED: 'PERMISSION_DENIED',
  LOCK_TIMEOUT: 'LOCK_TIMEOUT',
  VERIFICATION_FAILED: 'VERIFICATION_FAILED',
  IS_DIRECTORY: 'IS_DIRECTORY',
  IS_BINARY: 'IS_BINARY',
})

// ── Automatic Backup Snapshots ──────────────────────────────────────────────

/**
 * Creates an automatic backup copy in .ai_backups/ inside the workspace root.
 */
async function createBackupSnapshot(filePath, rootPath) {
  try {
    const exists = await fs.promises.stat(filePath).then(st => st.isFile()).catch(() => false)
    if (!exists) return null

    const baseDir = rootPath || path.dirname(filePath)
    const backupDir = path.join(baseDir, '.ai_backups')
    await fs.promises.mkdir(backupDir, { recursive: true })

    const ts = new Date().toISOString().replace(/[:.]/g, '-')
    const rand = crypto.randomBytes(3).toString('hex')
    const backupName = `${ts}_${rand}_${path.basename(filePath)}`
    const backupPath = path.join(backupDir, backupName)

    await fs.promises.copyFile(filePath, backupPath)
    return { backupPath, backupName, timestamp: Date.now() }
  } catch {
    return null
  }
}

// ── Streaming Cryptographic Hash ────────────────────────────────────────────

/**
 * Streaming cryptographic hash (SHA-256 or MD5) without buffering whole file in RAM.
 */
function computeFileHash(filePath, algorithm = 'sha256') {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash(algorithm)
    const stream = fs.createReadStream(filePath)
    stream.on('data', chunk => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
}

// ── Advisory File Locking ───────────────────────────────────────────────────

function lockFilePath(target) {
  const dir = path.dirname(target)
  const base = path.basename(target)
  return path.join(dir, `.${base}.lock`)
}

async function acquireLock(target, { timeoutMs = 5000, staleMs = 60000 } = {}) {
  const lockFile = lockFilePath(target)
  const start = Date.now()

  while (Date.now() - start < timeoutMs) {
    try {
      const handle = await fs.promises.open(lockFile, 'wx')
      const payload = JSON.stringify({
        pid: process.pid,
        time: Date.now(),
        target,
      })
      await handle.writeFile(payload, 'utf8')
      await handle.close()
      return { locked: true, lockFile }
    } catch (e) {
      if (e.code === 'EEXIST') {
        try {
          const raw = await fs.promises.readFile(lockFile, 'utf8')
          const data = JSON.parse(raw)
          if (Date.now() - (data.time || 0) > staleMs) {
            await fs.promises.unlink(lockFile).catch(() => {})
            continue
          }
        } catch {
          await fs.promises.unlink(lockFile).catch(() => {})
          continue
        }
        await new Promise(r => setTimeout(r, 100))
      } else {
        throw e
      }
    }
  }
  const err = new Error(`Lock acquisition timed out for ${path.basename(target)} after ${timeoutMs}ms`)
  err.code = FS_ERRORS.LOCK_TIMEOUT
  throw err
}

async function releaseLock(target) {
  const lockFile = lockFilePath(target)
  try {
    await fs.promises.unlink(lockFile)
    return true
  } catch (e) {
    if (e.code === 'ENOENT') return true
    return false
  }
}

// ── Immutable Protected Zones ───────────────────────────────────────────────

function isImmutablePath(target, rootPath, immutableZones = ['.git']) {
  const rel = rootPath ? path.relative(rootPath, target) : target
  const parts = rel.split(/[\\/]/)
  for (const part of parts) {
    if (immutableZones.includes(part.toLowerCase())) return true
  }
  return false
}

// ── Diff Preview for Dry Run ────────────────────────────────────────────────

function generateDiffPreview(oldContent, newContent, filePath = 'file') {
  const oldLines = toLf(oldContent || '').split('\n')
  const newLines = toLf(newContent || '').split('\n')
  const diff = []
  diff.push(`--- a/${path.basename(filePath)}`)
  diff.push(`+++ b/${path.basename(filePath)}`)

  let i = 0, j = 0
  let changes = 0
  while (i < oldLines.length || j < newLines.length) {
    if (i < oldLines.length && j < newLines.length && oldLines[i] === newLines[j]) {
      i++
      j++
    } else {
      if (i < oldLines.length) {
        diff.push(`- ${oldLines[i]}`)
        i++
        changes++
      }
      if (j < newLines.length) {
        diff.push(`+ ${newLines[j]}`)
        j++
        changes++
      }
    }
  }
  return {
    diff: diff.join('\n'),
    changes,
    oldBytes: Buffer.byteLength(oldContent || '', 'utf8'),
    newBytes: Buffer.byteLength(newContent || '', 'utf8'),
  }
}

module.exports = {
  detectBom, decodeBuffer, encodeText, looksBinaryBuffer,
  detectEol, toLf, applyEol,
  countOccurrences, replaceAllLiteral, applyEdit,
  hashContent,
  writeFileAtomic, existingMode,
  readFileSmart,
  FS_ERRORS,
  createBackupSnapshot,
  computeFileHash,
  acquireLock,
  releaseLock,
  isImmutablePath,
  generateDiffPreview,
}
