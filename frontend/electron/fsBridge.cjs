// Scoped local-filesystem bridge for the Electron main process.
// Path containment and the granted-root registry live in roots.cjs / rootsCore.cjs;
// this file is only the file OPERATIONS. Every handler takes ctx so the folders
// it may touch are the ones bound to that chat.

const { ipcMain } = require('electron')
const path = require('path')
const fs = require('fs')
const { Worker } = require('worker_threads')
const { resolvePath, resolvePathWithRoot, rootPathsFor } = require('./roots.cjs')
// looksBinary now lives with the scan, in searchWorker.cjs.
const { createJournal } = require('./journalCore.cjs')
const {
  readFileSmart, writeFileAtomic, existingMode, applyEdit,
  decodeBuffer, encodeText, detectEol, applyEol, hashContent, toLf,
  FS_ERRORS, createBackupSnapshot, computeFileHash, acquireLock, releaseLock,
  isImmutablePath, generateDiffPreview,
} = require('./fsCore.cjs')
const { getIndex, scanRoot, listDir, invalidate } = require('./fsIndex.cjs')
const { globToRegExp } = require('./safeRegex.cjs')
// Lazy + best-effort: codebaseMap.cjs is optional (registered separately in
// main.cjs), and a circular require at module-load time is not worth risking
// for a cache invalidation that is allowed to no-op if the module is absent.
let codebaseMapInvalidate = null
try { codebaseMapInvalidate = require('./codebaseMap.cjs').invalidate } catch { /* optional */ }

/**
 * validatePath — defense-in-depth path containment check for the Electron
 * fs_* IPC bridge. Rejects null bytes, absolute paths, .. segments, and any
 * resolved path that escapes the sandbox root.
 *
 * @param {string} requestedPath - Relative path from the renderer
 * @param {string} sandboxRoot - Allowed root directory (absolute)
 * @returns {{ ok: boolean, resolved?: string, reason?: string }}
 */
function validatePath(requestedPath, sandboxRoot) {
  if (!requestedPath || typeof requestedPath !== 'string') {
    return { ok: false, reason: 'Path must be a non-empty string' }
  }
  if (!sandboxRoot || typeof sandboxRoot !== 'string') {
    return { ok: false, reason: 'sandboxRoot must be a non-empty string' }
  }
  if (requestedPath.includes('\0')) {
    return { ok: false, reason: 'Path contains null byte' }
  }
  if (/^[A-Za-z]:\\/.test(requestedPath) || requestedPath.startsWith('/')) {
    return { ok: false, reason: 'Absolute paths are not allowed' }
  }
  const segments = requestedPath.split(/[\\/]/)
  for (const seg of segments) {
    if (seg === '..' || seg === '.') {
      return { ok: false, reason: "Path segment '" + seg + "' is not allowed" }
    }
  }
  const resolved = path.resolve(sandboxRoot, requestedPath).replace(/\\/g, '/')
  const root = sandboxRoot.replace(/\\/g, '/')
  if (!resolved.startsWith(root + '/') && resolved !== root) {
    return { ok: false, reason: 'Resolved path escapes sandbox root' }
  }
  return { ok: true, resolved }
}

let journal = null
/** main.cjs supplies the store path (userData); absent = journalling disabled. */
function initJournal(storeDir) {
  try { journal = createJournal({ storeDir }) } catch { journal = null }
  return journal
}
/** Snapshot before a mutation. Never throws — journalling must not block an
 *  operation the user already approved. */
function snapshot(ctx, op, target) {
  let entry = null
  try { entry = journal?.record({ chatId: ctx?.conversationId, op, target }) || null } catch { /* best effort */ }
  // Every mutation goes through here, so this is the one place that has to
  // remember the cached file index is now stale. Missing it would mean a file
  // the app just created is invisible to its own next fs_find_files.
  // Scoped to the path we just touched: a write to one file must not throw
  // away the listing of every other open folder.
  try { invalidate(target || null) } catch { /* cache only */ }
  // A file the agent just wrote/edited/moved must not be served from a stale
  // symbol map either — same reasoning, same scoping (path-only, never a
  // blanket clear), one line down from the fsIndex call it mirrors.
  try { codebaseMapInvalidate?.(target || null) } catch { /* cache only */ }
  return entry
}

/** Reject writes based on a file version that has changed since it was read. */
function assertExpectedHash(expectedHash, actualHash, rel) {
  if (!expectedHash || expectedHash === actualHash) return
  const err = new Error(
    `File changed since it was read: ${rel}. Re-read the current file and reapply the change.`,
  )
  err.code = 'STALE_FILE'
  throw err
}

async function assertFileHashStillMatches(file, expectedHash, rel) {
  if (!expectedHash) return
  let actualHash = null
  try { actualHash = hashContent(await fs.promises.readFile(file)) }
  catch (e) { if (e.code !== 'ENOENT') throw e }
  assertExpectedHash(expectedHash, actualHash, rel)
}

/** Apply the protected-zone rule uniformly to every filesystem mutation. */
function assertMutablePath(file, rootPath, rel, operation) {
  if (!isImmutablePath(file, rootPath)) return
  const err = new Error(`Cannot ${operation} ${rel}: Path is in an immutable protected zone.`)
  err.code = FS_ERRORS.IMMUTABLE_ZONE
  throw err
}

/** Refuse recursive directory operations that would carry nested .git metadata. */
async function assertNoImmutableDescendant(target, operation, maxEntries = 50_000) {
  let stat
  try { stat = await fs.promises.lstat(target) } catch (e) { if (e.code === 'ENOENT') return; throw e }
  if (!stat.isDirectory() || stat.isSymbolicLink()) return
  const queue = [target]
  let scanned = 0
  while (queue.length) {
    const dir = queue.pop()
    let entries
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }) }
    catch (e) { throw new Error(`Cannot safely ${operation}: unable to inspect ${dir} (${e.message}).`) }
    for (const entry of entries) {
      scanned++
      if (entry.name.toLowerCase() === '.git') {
        throw new Error(`Cannot ${operation}: ${path.join(dir, entry.name)} contains protected Git metadata.`)
      }
      if (scanned > maxEntries) {
        throw new Error(`Cannot safely ${operation}: directory contains more than ${maxEntries} entries to inspect.`)
      }
      if (entry.isDirectory() && !entry.isSymbolicLink()) queue.push(path.join(dir, entry.name))
    }
  }
}

/** Compact line-level stats for the edited-files summary shown in chat. */
function changedLineCounts(before, after) {
  const toLines = value => {
    const text = String(value ?? '').replace(/\r\n?/g, '\n')
    if (!text) return []
    const lines = text.split('\n')
    if (lines[lines.length - 1] === '') lines.pop()
    return lines
  }
  const a = toLines(before)
  const b = toLines(after)
  if (a.length * b.length <= 2_000_000) {
    const lcs = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1))
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) {
        lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
      }
    }
    return { added_lines: b.length - lcs[0][0], removed_lines: a.length - lcs[0][0] }
  }
  return { added_lines: null, removed_lines: null }
}

/** A stalled worker is stopped; active workers report progress to renew this. */
const SEARCH_TIMEOUT_MS = 15_000
// Replacement is destructive and retains a separate conservative scope. This
// does not apply to read-only fs_search.
const MAX_SEARCH_REPLACE_FILE_BYTES = 2 * 1024 * 1024

/**
 * Run the content scan on a worker thread and hold it to a deadline.
 *
 * terminate() is the only mechanism that actually stops a runaway regex — no
 * signal, flag or timer inside the thread will be observed while the engine is
 * backtracking. That is the entire reason this is not just a loop here.
 */
function runSearchWorker(workerData) {
  return new Promise((resolve) => {
    let worker
    let settled = false
    let timer
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    try {
      worker = new Worker(path.join(__dirname, 'searchWorker.cjs'), { workerData })
    } catch (e) {
      // No worker (a packaging problem, say) must not mean no search. A literal
      // scan on this thread is bounded and safe; only the regex path is not.
      resolve({ ok: false, reason: e?.message, results: [], unavailable: true })
      return
    }

    const armWatchdog = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        worker.terminate()
        finish({ ok: false, timedOut: true, results: [] })
      }, SEARCH_TIMEOUT_MS)
    }
    // Literal scans are linear and may take as long as the workspace requires.
    // Only regex execution needs a kill switch for catastrophic backtracking.
    const watchRegex = !!workerData?.useRegex
    if (watchRegex) armWatchdog()

    worker.on('message', (msg) => {
      if (msg?.type === 'progress') {
        if (watchRegex) armWatchdog()
        return
      }
      worker.terminate()
      finish(msg || { ok: false, results: [] })
    })
    worker.once('error', (e) => {
      finish({ ok: false, reason: e?.message, results: [] })
    })
    worker.once('exit', (code) => {
      if (!settled) finish({ ok: false, reason: `Search worker exited with code ${code}.`, results: [] })
    })
  })
}

/** Register all fs_* IPC handlers. Roots IPC must be registered first. */
function registerFsBridge() {
  ipcMain.handle('fs_list', async (_e, { ctx, path: rel = '', recursive = false, includeIgnored = true, offset = 0, limit = 5000, metadata = false }) => {
    const dir = resolvePath(ctx, rel || '.')
    // A plain listing shows everything by default — the user asked what is in
    // a folder, and hiding node_modules from that answer is a lie. Search and
    // find prune; list does not, unless asked.
    // A non-recursive listing is the explorer's hot path and goes through the
    // per-directory cache; a recursive one is a one-off and does not.
    const scan = recursive
      ? await scanRoot(dir, { maxDepth: 40, includeIgnored, withStats: true })
      : { entries: await listDir(dir, { includeIgnored, withStats: true }), partial: false }
    const entries = scan.entries
    const pageOffset = Math.max(0, Number(offset) || 0)
    const pageLimit = Math.max(1, Math.min(5000, Number(limit) || 5000))
    const page = entries.slice(pageOffset, pageOffset + pageLimit)
    const shaped = page.map((e) => ({
      name: e.name, path: e.path, is_dir: e.isDir, size: e.size ?? 0, mtimeMs: e.mtimeMs ?? 0,
    }))
    if (!metadata) return shaped
    const truncated = !!scan.partial || pageOffset + page.length < entries.length
    return {
      entries: shaped,
      total_count: scan.partial ? null : entries.length,
      scanned_count: entries.length,
      offset: pageOffset,
      returned_count: shaped.length,
      truncated,
      partial: !!scan.partial,
      next_offset: pageOffset + shaped.length < entries.length ? pageOffset + shaped.length : null,
    }
  })

  // Returns an OBJECT, not a bare string. The old handler sliced at maxBytes
  // and returned the fragment with nothing to mark it — the model could not
  // tell a whole file from its first 500KB, and rewrote files from the half it
  // had seen. `offset`/`limit` are the supported way to page through a big one.
  const READ_LIMIT = Math.min(64, Math.max(24, require('os').cpus().length * 4))

  ipcMain.handle('fs_read', async (_e, { ctx, path: rel, maxBytes = Number.POSITIVE_INFINITY, offset = 0, limit = 0, tail = 0, find = '', surround = 10, lineNumbers = false, signaturesOnly = false, encoding = null }) => {
    const file = resolvePath(ctx, rel)
    if (!Number.isFinite(Number(maxBytes)) || Number(maxBytes) <= 0) maxBytes = Number.POSITIVE_INFINITY
    if (encoding === 'base64') {
      const stat = await fs.promises.stat(file)
      if (stat.size > maxBytes) {
        throw new Error(`${path.basename(file)} is ${stat.size} bytes, exceeding maxBytes (${maxBytes}).`)
      }
      const buf = await fs.promises.readFile(file)
      return { path: file, base64: buf.toString('base64'), bytes: buf.length, hash: hashContent(buf), encoding: 'base64' }
    }
    const res = await readFileSmart(file, { maxBytes, offset, limit, tail, find, surround, lineNumbers, signaturesOnly })
    return { path: file, ...res }
  })

  async function runBounded(items, limit, fn) {
    const out = new Array(items.length)
    let next = 0
    const worker = async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await fn(items[i], i)
      }
    }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
    return out
  }

  async function performWrite({ ctx, path: rel, content, expectedHash = null, keepEol = true, dryRun = false, backup = false, encoding = null }) {
    const { absolutePath: file, rootPath } = resolvePathWithRoot(ctx, rel)
    if (isImmutablePath(file, rootPath)) {
      const err = new Error(`Cannot write to ${rel}: Path is in an immutable protected zone.`)
      err.code = FS_ERRORS.IMMUTABLE_ZONE
      throw err
    }

    let prior = null
    try {
      const buf = await fs.promises.readFile(file)
      prior = { buf, ...decodeBuffer(buf), hash: hashContent(buf) }
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }

    const stale = !!(expectedHash && prior && prior.hash !== expectedHash)

    if (encoding === 'base64') {
      const bytes = Buffer.from(String(content ?? ''), 'base64')
      if (dryRun) {
        return { path: file, dry_run: true, bytes: bytes.length, encoding: 'base64' }
      }
      if (backup && prior) {
        await createBackupSnapshot(file, rootPath)
      }
      const journalEntry = snapshot(ctx, 'fs_write', file)
      await writeFileAtomic(file, bytes, { mode: await existingMode(file) })
      return {
        path: file,
        bytes: bytes.length,
        stale,
        hash: hashContent(bytes),
        encoding: 'base64',
        journal_id: journalEntry?.id,
        created: !prior,
        warning: stale
          ? 'This file changed on disk after it was read — your write was applied on top. The previous content was journalled; fs_undo restores it.'
          : null,
      }
    }

    let text = String(content ?? '')
    if (keepEol && prior && !prior.binary) {
      const eol = detectEol(prior.text)
      if (eol) text = applyEol(text, eol)
    }

    if (dryRun) {
      return {
        path: file,
        dry_run: true,
        preview: generateDiffPreview(prior ? prior.text : '', text, file),
      }
    }

    if (backup && prior) {
      await createBackupSnapshot(file, rootPath)
    }

    const bytes = prior && !prior.binary
      ? encodeText(text, { encoding: prior.encoding, bom: prior.bom })
      : Buffer.from(text, 'utf8')

    if (prior?.readOnly) {
      throw new Error('This file is UTF-16BE, which cannot be written back without changing its encoding.')
    }

    const journalEntry = snapshot(ctx, 'fs_write', file)
    await writeFileAtomic(file, bytes, { mode: await existingMode(file) })
    return {
      path: file, bytes: bytes.length, stale,
      hash: hashContent(bytes),
      encoding: prior?.encoding || 'utf8',
      journal_id: journalEntry?.id,
      created: !prior,
      ...(!prior || !prior.binary ? changedLineCounts(prior?.text || '', text) : {}),
      warning: stale
        ? 'This file changed on disk after it was read — your write was applied on top. The previous content was journalled; fs_undo restores it.'
        : null,
    }
  }

  ipcMain.handle('fs_write', async (_e, args) => performWrite(args))

  ipcMain.handle('fs_edit', async (_e, { ctx, path: rel, oldString, newString, replaceAll, expectedHash = null, startLine = 0, start_line = 0, endLine = 0, end_line = 0, dryRun = false, backup = false }) => {
    const { absolutePath: file, rootPath } = resolvePathWithRoot(ctx, rel)
    if (isImmutablePath(file, rootPath)) {
      const err = new Error(`Cannot edit ${rel}: Path is in an immutable protected zone.`)
      err.code = FS_ERRORS.IMMUTABLE_ZONE
      throw err
    }

    const buf = await fs.promises.readFile(file)
    const { text, encoding, bom, binary, readOnly } = decodeBuffer(buf)
    if (binary) throw new Error('Refusing to edit a binary file as text.')
    if (readOnly) throw new Error('This file is UTF-16BE, which cannot be written back without changing its encoding.')

    const currentHash = hashContent(buf)
    assertExpectedHash(expectedHash, currentHash, rel)
    const stale = false
    const eol = detectEol(text)

    // Match against LF-normalised text so an anchor copied from a previous
    // read still matches in a CRLF file, then put the file's own endings back.
    const { text: updatedLf, replaced } = applyEdit(
      toLf(text), oldString, newString, replaceAll,
      { startLine: startLine || start_line || 0, endLine: endLine || end_line || 0 },
    )
    const updated = applyEol(updatedLf, eol)

    if (dryRun) {
      return {
        path: file,
        dry_run: true,
        replaced,
        preview: generateDiffPreview(text, updated, file),
      }
    }

    if (backup) {
      await createBackupSnapshot(file, rootPath)
    }

    await assertFileHashStillMatches(file, expectedHash, rel)
    const journalEntry = snapshot(ctx, 'fs_edit', file)
    const bytes = encodeText(updated, { encoding, bom })
    await writeFileAtomic(file, bytes, { mode: await existingMode(file) })
    return {
      path: file, replaced, stale, hash: hashContent(bytes),
      journal_id: journalEntry?.id,
      ...changedLineCounts(text, updated),
      warning: stale
        ? 'This file changed on disk after it was read — the edit was applied on top. The previous content was journalled; fs_undo restores it.'
        : null,
    }
  })

  /**
   * Several edits to ONE file, applied all-or-nothing.
   *
   * Running fs_edit N times leaves the file in a half-edited state the moment
   * edit K+1 fails to match — and it has already been written K times, so every
   * intermediate state hit the disk and a watcher, a dev server and git all saw
   * it. Here every edit is applied in memory and the file is written once.
   */
  async function performMultiEdit({ ctx, path: rel, edits = [], expectedHash = null, dryRun = false }) {
    if (!Array.isArray(edits) || !edits.length) throw new Error('edits must be a non-empty array')
    const { absolutePath: file, rootPath } = resolvePathWithRoot(ctx, rel)
    if (isImmutablePath(file, rootPath)) {
      const err = new Error(`Cannot edit ${rel}: Path is in an immutable protected zone.`)
      err.code = FS_ERRORS.IMMUTABLE_ZONE
      throw err
    }
    const buf = await fs.promises.readFile(file)
    const { text, encoding, bom, binary } = decodeBuffer(buf)
    if (binary) throw new Error('Refusing to edit a binary file as text.')

    const currentHash = hashContent(buf)
    assertExpectedHash(expectedHash, currentHash, rel)
    const stale = false
    const eol = detectEol(text)
    const { toLf } = require('./fsCore.cjs')

    const originalLf = toLf(text)
    let working = originalLf
    const applied = []
    for (let i = 0; i < edits.length; i++) {
      const { oldString, old_string, search, newString, new_string, replace, replaceAll, replace_all, allow_multiple, startLine, start_line, endLine, end_line } = edits[i] || {}
      try {
        const r = applyEdit(
          working,
          oldString ?? old_string ?? search,
          newString ?? new_string ?? replace,
          replaceAll ?? replace_all ?? allow_multiple ?? false,
          { startLine: startLine || start_line || 0, endLine: endLine || end_line || 0 },
        )
        working = r.text
        applied.push({ index: i, replaced: r.replaced })
      } catch (e) {
        throw new Error(`Edit ${i + 1} of ${edits.length} failed: ${e.message}. No changes were written.`)
      }
    }

    const finalText = applyEol(working, eol)
    if (dryRun) {
      return {
        path: file,
        dry_run: true,
        edits: applied,
        replaced: applied.reduce((n, a) => n + a.replaced, 0),
        preview: generateDiffPreview(text, finalText, file),
        ...changedLineCounts(originalLf, working),
      }
    }

    await assertFileHashStillMatches(file, expectedHash, rel)
    const journalEntry = snapshot(ctx, 'fs_multi_edit', file)
    const bytes = encodeText(finalText, { encoding, bom })
    await writeFileAtomic(file, bytes, { mode: await existingMode(file) })
    return { path: file, edits: applied, replaced: applied.reduce((n, a) => n + a.replaced, 0), stale, hash: hashContent(bytes), journal_id: journalEntry?.id, ...changedLineCounts(originalLf, working) }
  }

  ipcMain.handle('fs_multi_edit', async (_e, args) => performMultiEdit(args))

  ipcMain.handle('fs_stat', async (_e, { ctx, path: rel }) => {
    const target = resolvePath(ctx, rel || '.')
    const st = await fs.promises.stat(target)
    return {
      path: target,
      is_dir: st.isDirectory(),
      size: st.size,
      mtimeMs: st.mtimeMs,
      ctimeMs: st.ctimeMs,
      mode: st.mode & 0o777,
      readonly: !(st.mode & 0o200),
    }
  })

  ipcMain.handle('fs_copy', async (_e, { ctx, src, dest, overwrite = false }) => {
    const fromResolved = resolvePathWithRoot(ctx, src)
    const toResolved = resolvePathWithRoot(ctx, dest)
    const from = fromResolved.absolutePath
    const to = toResolved.absolutePath
    assertMutablePath(from, fromResolved.rootPath, src, 'copy')
    assertMutablePath(to, toResolved.rootPath, dest, 'copy to')
    const sourceStat = await fs.promises.stat(from)
    const destinationStat = await fs.promises.stat(to).catch((e) => { if (e.code === 'ENOENT') return null; throw e })
    const exists = !!destinationStat
    if (exists && !overwrite) {
      throw new Error(`${dest} already exists. Pass overwrite:true to replace it.`)
    }
    if (sourceStat.isDirectory()) await assertNoImmutableDescendant(from, 'copy a directory containing Git metadata')
    if (destinationStat?.isDirectory()) await assertNoImmutableDescendant(to, 'overwrite a directory containing Git metadata')
    if (exists) snapshot(ctx, 'fs_copy', to)
    await fs.promises.mkdir(path.dirname(to), { recursive: true })
    if (sourceStat.isDirectory()) {
      await fs.promises.cp(from, to, { recursive: true, force: true })
    } else await fs.promises.copyFile(from, to)
    invalidate(to)
    try { codebaseMapInvalidate?.(to) } catch { /* cache only */ }
    return { src: from, dest: to, replaced: exists }
  })

  // Searches EVERY folder bound to this chat, not just the primary.
  ipcMain.handle('fs_search', async (_e, { ctx, query, glob = '', regex = false, caseSensitive = false, contextLines = 0, includeIgnored = false }) => {
    const roots = rootPathsFor(ctx)
    if (!roots.length) throw new Error('no folder granted')
    const nameRe = glob.trim() ? globToRegExp(glob.trim()) : null

    // Read-only search scans every file in the granted roots, including files
    // beyond the general listing index budget and files larger than 2 MB.
    // The unlimited index is cached for follow-up searches. Binary detection
    // and ignored-directory pruning avoids wasting time by default. Callers
    // can opt into those folders for a genuinely whole-root search.
    const { entries } = await getIndex(roots, {
      includeIgnored: !!includeIgnored,
      maxDepth: Number.POSITIVE_INFINITY,
      maxEntries: Number.POSITIVE_INFINITY,
    })
    const files = entries
      .filter(e => !e.isDir && (!nameRe || nameRe.test(e.name)))
      .map(e => e.path)

    // A worker keeps regex execution off the UI process. Literal searches have
    // no total runtime deadline; regex uses a progress-renewed safety watchdog.
    const result = await runSearchWorker({
      files, query, useRegex: !!regex,
      caseSensitive: !!caseSensitive,
      contextLines: Math.max(0, Math.min(20, Number(contextLines) || 0)),
    })

    if (result.rejected) {
      // The pattern was refused before it ran. Falling back to a literal search
      // is almost always what the user meant, and returning "no results" for a
      // pattern that was never executed would be a lie.
      const literal = await runSearchWorker({
        files, query, useRegex: false,
        caseSensitive: !!caseSensitive,
        contextLines: Math.max(0, Math.min(20, Number(contextLines) || 0)),
      })
      if (!literal.ok) throw new Error(literal.reason || 'The literal fallback search could not complete.')
      return {
        results: literal.results || [],
        pattern_rejected: true,
        note: result.reason,
      }
    }
    if (result.timedOut) {
      throw new Error(
        `The search worker stopped responding for ${SEARCH_TIMEOUT_MS / 1000}s. `
        + 'Try a literal search or narrow the filename glob.',
      )
    }
    if (!result.ok) throw new Error(result.reason || 'The search worker could not complete the search.')
    return result.results || []
  })

  // Path discovery by NAME — no file contents are read. The renderer's
  // fs_find_files tool called this and fell back to a full recursive fs_list
  // when it did not exist, which listed directories as files and walked
  // node_modules. It is the highest-scored tool for "find files"/"glob"/
  // "where is", so it needs a real implementation.
  ipcMain.handle('fs_find_files', async (_e, { ctx, pattern = '*', extension, maxDepth = Number.POSITIVE_INFINITY, includeIgnored = false }) => {
    const roots = rootPathsFor(ctx)
    if (!roots.length) throw new Error('no folder granted')
    const pat = String(pattern || '*').trim()
    const ext = extension ? String(extension).toLowerCase().replace(/^\./, '') : ''
    // A pattern with a slash is matched against the path relative to the root;
    // otherwise against the basename, which is what "find package.json" means.
    const matchesPath = pat.includes('/')
    const re = pat && pat !== '*' ? globToRegExp(matchesPath ? pat : pat) : null
    // `Number(x) || 10` swallows a deliberate 0 — depth 0 means "this folder
    // only" and must survive.
    const requested = Number(maxDepth)
    const depth = Number.isFinite(requested) ? Math.max(0, requested) : Number.POSITIVE_INFINITY
    const out = []

    // Served from the cached async index: the second question about a
    // repository costs a filter over an array rather than another full walk,
    // and the walk itself no longer blocks the window.
    const { entries } = await getIndex(roots, {
      maxDepth: depth,
      maxEntries: Number.POSITIVE_INFINITY,
      includeIgnored,
    })
    for (const e of entries) {
      if (e.isDir) continue
      if (ext && !e.name.toLowerCase().endsWith(`.${ext}`)) continue
      if (re) {
        const subject = matchesPath ? e.rel : e.name
        // Fall back to a substring match so a bare word ("config") still finds
        // things — a glob-only match would return nothing for the common case.
        if (!re.test(subject) && !subject.toLowerCase().includes(pat.toLowerCase())) continue
      }
      out.push(e.path)
    }
    return out
  })

  ipcMain.handle('fs_delete', async (_e, { ctx, path: rel, recursive = false }) => {
    const { absolutePath: target, rootPath } = resolvePathWithRoot(ctx, rel)
    assertMutablePath(target, rootPath, rel, 'delete')
    if (rootPathsFor(ctx).some(r => path.resolve(r) === target)) {
      throw new Error('Deleting the root of a granted folder is not allowed.')
    }
    let stat
    try { stat = await fs.promises.stat(target) }
    catch (e) {
      if (e.code === 'ENOENT') throw new Error(`File not found: ${rel}`)
      throw e
    }
    if (stat.isDirectory() && recursive) {
      await assertNoImmutableDescendant(target, 'recursively delete a directory containing Git metadata')
    }
    snapshot(ctx, 'fs_delete', target)
    if (stat.isDirectory()) {
      if (recursive) await fs.promises.rm(target, { recursive: true, force: true })
      else await fs.promises.rmdir(target)
    } else {
      await fs.promises.unlink(target)
    }
    return null
  })

  ipcMain.handle('fs_mkdir', async (_e, { ctx, path: rel }) => {
    const { absolutePath: target, rootPath } = resolvePathWithRoot(ctx, rel)
    assertMutablePath(target, rootPath, rel, 'create directory at')
    await fs.promises.mkdir(target, { recursive: true })
    invalidate()
    try { codebaseMapInvalidate?.() } catch { /* cache only */ }
    return null
  })

  ipcMain.handle('journal_list', (_e, { ctx } = {}) =>
    (journal?.list(ctx?.conversationId) || []).slice(0, 200))

  ipcMain.handle('journal_revert', (_e, { id } = {}) =>
    journal ? journal.revert(id) : { success: false, error: 'Journalling is not enabled.' })

  // Before/after text for one journalled mutation. The blob lives in userData,
  // outside every granted root, so this is the ONLY way the renderer can see
  // what the agent overwrote — fs_read cannot and must not reach it.
  ipcMain.handle('journal_diff', (_e, { id } = {}) =>
    journal ? journal.diff(id) : { success: false, error: 'Journalling is not enabled.' })


  // ── Ported from the single-root bridge, now ctx-scoped ──────────────────────
  // Both resolve every path through resolvePath(ctx, …), so they are confined to
  // the calling chat's folders exactly like the rest of the bridge.

  ipcMain.handle('fs_batch_read', async (_e, { ctx, paths = [], maxBytesPerFile = Number.POSITIVE_INFINITY }) => {
    if (!Array.isArray(paths)) throw new Error('paths must be an array')
    return runBounded(paths, READ_LIMIT, async (entry) => {
      const isObj = entry && typeof entry === 'object'
      const rel = isObj ? entry.path : entry
      try {
        const file = resolvePath(ctx, rel)
        const startLine = isObj ? Number(entry.start_line ?? entry.startLine ?? 0) : 0
        const offset = isObj ? Number(entry.offset ?? (startLine > 0 ? startLine - 1 : 0)) : 0
        const limit = isObj ? Number(entry.limit ?? 0) : 0
        const tail = isObj ? Number(entry.tail ?? 0) : 0
        const lineNumbers = isObj ? Boolean(entry.line_numbers ?? entry.lineNumbers ?? false) : false
        const signaturesOnly = isObj ? Boolean(entry.signatures_only ?? entry.signaturesOnly ?? false) : false
        const requestedMaxBytes = isObj ? Number(entry.maxBytes) : Number.NaN
        const perFileMaxBytes = Number.isFinite(requestedMaxBytes) && requestedMaxBytes > 0
          ? requestedMaxBytes
          : maxBytesPerFile
        const res = await readFileSmart(file, {
          maxBytes: perFileMaxBytes,
          offset,
          limit,
          tail,
          lineNumbers,
          signaturesOnly,
        })
        return {
          path: rel,
          success: true,
          size: res.bytes,
          hash: res.hash || null,
          total_lines: res.totalLines,
          range: res.range || null,
          truncated: res.truncated,
          binary: res.binary,
          content: res.content,
          note: res.note || null,
        }
      } catch (e) {
        return { path: rel, success: false, error: e?.message || String(e) }
      }
    })
  })

  ipcMain.handle('fs_batch_write', async (_e, { ctx, files = [], keepEol = true, dryRun = false, backup = false }) => {
    if (!Array.isArray(files)) throw new Error('files must be an array')
    const results = await runBounded(files, 16, async (f) => {
      const filePath = f?.path || f?.file || f?.filepath || f?.target_file
      const content = f?.content ?? f?.text ?? f?.code ?? f?.data ?? ''
      if (!filePath) return { path: null, success: false, error: 'entry has no path' }
      try {
        const r = await performWrite({
          ctx,
          path: filePath,
          content: String(content),
          expectedHash: f?.expectedHash ?? f?.expected_hash ?? null,
          keepEol,
          dryRun,
          backup,
          encoding: f?.encoding ?? null,
        })
        return {
          path: filePath,
          success: true,
          bytes: r.bytes ?? String(content).length,
          created: r.created,
          added_lines: r.added_lines,
          removed_lines: r.removed_lines,
          journal_id: r.journal_id,
          hash: r.hash,
          dry_run: r.dry_run,
          preview: r.preview,
        }
      } catch (e) {
        return { path: filePath, success: false, error: e?.message || String(e) }
      }
    })
    const written = results.filter(r => r.success)
    const failed = results.filter(r => !r.success)
    return {
      success: failed.length === 0,
      count: written.length,
      written,
      failed,
      partial: failed.length > 0 && written.length > 0,
    }
  })

  ipcMain.handle('fs_batch_edit', async (_e, { ctx, changes = [], dryRun = false }) => {
    if (!Array.isArray(changes) || !changes.length) throw new Error('changes must be a non-empty array')
    // Group changes targeting the same file so each file is read, edited in
    // memory, and atomically written once, while distinct files run in parallel.
    const grouped = new Map()
    const invalid = []
    for (const item of changes) {
      const filePath = item?.path || item?.file
      if (!filePath) {
        invalid.push({ path: null, success: false, error: 'path is required' })
        continue
      }
      const list = grouped.get(filePath) || []
      if (Array.isArray(item.edits) && item.edits.length) {
        for (const ed of item.edits) list.push(ed)
      } else {
        list.push(item)
      }
      grouped.set(filePath, list)
    }

    const fileResults = await runBounded([...grouped.entries()], 16, async ([filePath, edits]) => {
      try {
        const r = await performMultiEdit({
          ctx,
          path: filePath,
          edits,
          expectedHash: edits[0]?.expectedHash ?? edits[0]?.expected_hash ?? null,
          dryRun,
        })
        return {
          path: filePath,
          success: true,
          replaced: r.replaced ?? 1,
          added_lines: r.added_lines,
          removed_lines: r.removed_lines,
          hash: r.hash,
          journal_id: r.journal_id,
          dry_run: r.dry_run,
          preview: r.preview,
        }
      } catch (e) {
        return { path: filePath, success: false, error: e?.message || String(e) }
      }
    })

    const results = [...invalid, ...fileResults]
    const totalReplaced = fileResults.reduce((n, r) => n + (r.success ? (r.replaced || 0) : 0), 0)
    return {
      total_files: results.length,
      files_modified: fileResults.filter(r => r.success).length,
      total_replacements: totalReplaced,
      dry_run: !!dryRun,
      results,
    }
  })

  ipcMain.handle('fs_search_replace', async (_e, { ctx, query, replace, glob = '', regex = false, maxFiles = 200, dryRun = false }) => {
    if (!query || replace == null) throw new Error('query and replace are required')
    const roots = rootPathsFor(ctx)
    if (!roots.length) throw new Error('no folder granted')
    const nameRe = glob.trim() ? globToRegExp(glob.trim()) : null
    const { entries } = await getIndex(roots, { includeIgnored: false })
    const candidates = entries.filter(e => !e.isDir && (!nameRe || nameRe.test(e.name)))
    const checked = await runBounded(candidates, READ_LIMIT, async (e) => {
      try {
        return (await fs.promises.stat(e.path)).size <= MAX_SEARCH_REPLACE_FILE_BYTES ? e.path : null
      } catch {
        return null
      }
    })
    const files = checked.filter(Boolean)
    const searchRes = await runSearchWorker({
      files,
      query,
      useRegex: !!regex,
      maxResults: Math.max(maxFiles * 10, 500),
      maxPerFile: 1,
    })
    const uniqueMatchedFiles = [...new Set((searchRes.results || []).map(m => m.path))].slice(0, Math.max(1, Math.min(500, Number(maxFiles) || 200)))
    const pattern = regex ? new RegExp(query, 'g') : new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')

    const results = await runBounded(uniqueMatchedFiles, 16, async (absFile) => {
      try {
        const rootMatch = roots.find(r => absFile.startsWith(r)) || roots[0]
        if (isImmutablePath(absFile, rootMatch)) {
          return { path: absFile, success: false, error: 'Path is in an immutable protected zone.' }
        }
        const buf = await fs.promises.readFile(absFile)
        const { text, encoding, bom, binary } = decodeBuffer(buf)
        if (binary) return { path: absFile, success: false, error: 'Binary file skipped' }
        let count = 0
        const updated = text.replace(pattern, (...m) => {
          count++
          if (regex) return String(replace).replace(/\$(\d+|&)/g, (_, g) => (g === '&' ? m[0] : (m[Number(g)] ?? '')))
          return String(replace)
        })
        if (count === 0) return { path: absFile, success: true, replaced: 0 }
        if (dryRun) {
          return { path: absFile, success: true, dry_run: true, replaced: count, preview: generateDiffPreview(text, updated, absFile) }
        }
        const journalEntry = snapshot(ctx, 'fs_search_replace', absFile)
        const bytes = encodeText(updated, { encoding, bom })
        await writeFileAtomic(absFile, bytes, { mode: await existingMode(absFile) })
        return { path: absFile, success: true, replaced: count, hash: hashContent(bytes), journal_id: journalEntry?.id }
      } catch (e) {
        return { path: absFile, success: false, error: e?.message || String(e) }
      }
    })

    const modified = results.filter(r => r.success && r.replaced > 0)
    return {
      total_files: uniqueMatchedFiles.length,
      files_modified: modified.length,
      total_replacements: modified.reduce((n, r) => n + r.replaced, 0),
      dry_run: !!dryRun,
      results,
    }
  })

  ipcMain.handle('fs_file_tree', async (_e, { ctx, path: rel = '', maxDepth = 3, includeIgnored = false }) => {
    const dir = resolvePath(ctx, rel || '.')
    // maxDepth is applied to the WALK, not to the output. The old handler
    // collected 2000 entries first and filtered by depth afterwards, so one
    // deep directory ate the whole budget and shallow siblings never appeared
    // in a tree that claimed to be complete.
    const depth = Math.max(0, Math.min(12, Number(maxDepth) || 3))
    const { entries, partial } = await scanRoot(dir, { maxDepth: depth - 1, includeIgnored })

    const sorted = entries
      .slice(0, 4000)
      .sort((a, b) => a.rel.localeCompare(b.rel))

    // A real tree: a node's connector depends on whether it is the last child
    // of its parent, and every ancestor that still has siblings below it needs
    // a continuation bar. Printing "└── " for everything made a flat list that
    // merely looked like a tree.
    const childCount = new Map()
    const seen = new Map()
    for (const e of sorted) {
      const parent = e.rel.includes('/') ? e.rel.slice(0, e.rel.lastIndexOf('/')) : ''
      childCount.set(parent, (childCount.get(parent) || 0) + 1)
    }

    const lines = []
    const lastAtDepth = []
    for (const e of sorted) {
      const parts = e.rel.split('/')
      const level = parts.length - 1
      const parent = level ? parts.slice(0, -1).join('/') : ''
      const idx = (seen.get(parent) || 0) + 1
      seen.set(parent, idx)
      const isLast = idx === childCount.get(parent)
      lastAtDepth[level] = isLast

      let prefix = ''
      for (let d = 0; d < level; d++) prefix += lastAtDepth[d] ? '    ' : '│   '
      lines.push(`${prefix}${isLast ? '└── ' : '├── '}${e.name}${e.isDir ? '/' : ''}`)
    }
    if (partial) lines.push('… (tree truncated)')
    return lines.join('\n')
  })

  ipcMain.handle('fs_move', async (_e, { ctx, src, dest, overwrite = false }) => {
    const source = resolvePathWithRoot(ctx, src)
    const destination = resolvePathWithRoot(ctx, dest)
    const srcPath = source.absolutePath
    const destPath = destination.absolutePath
    assertMutablePath(srcPath, source.rootPath, src, 'move')
    assertMutablePath(destPath, destination.rootPath, dest, 'move to')

    const sourceStat = await fs.promises.stat(srcPath)
    if (sourceStat.isDirectory()) {
      await assertNoImmutableDescendant(srcPath, 'move a directory containing Git metadata')
    }

    // MEASURED: moving s.txt onto an existing d.txt destroyed d.txt without a
    // word, and the journal had snapshotted the SOURCE — the side that
    // survived — so the destroyed file was unrecoverable. The destination is
    // the side that needs protecting.
    const destinationStat = await fs.promises.stat(destPath).catch((e) => { if (e.code === 'ENOENT') return null; throw e })
    const destExists = !!destinationStat
    if (destExists && !overwrite) {
      throw new Error(`${dest} already exists. Pass overwrite:true to replace it (the current contents are journalled first).`)
    }
    if (destExists && sourceStat.isDirectory()) {
      if (destinationStat.isDirectory()) {
        await assertNoImmutableDescendant(destPath, 'overwrite a directory containing Git metadata')
      }
    }
    if (destExists) snapshot(ctx, 'fs_move', destPath)
    snapshot(ctx, 'fs_move', srcPath)

    await fs.promises.mkdir(path.dirname(destPath), { recursive: true })
    try {
      await fs.promises.rename(srcPath, destPath)
    } catch (e) {
      // rename() cannot cross a filesystem. On Windows that is any C: → D:
      // move, and on Linux any move onto a mounted volume; copy-then-delete is
      // the only way across, and doing it in that order means a failure leaves
      // the original intact.
      if (e.code !== 'EXDEV') throw e
      if (sourceStat.isDirectory()) await fs.promises.cp(srcPath, destPath, { recursive: true, force: true })
      else await fs.promises.copyFile(srcPath, destPath)
      await fs.promises.rm(srcPath, { recursive: true, force: true })
    }
    return { src: srcPath, dest: destPath, replaced: destExists }
  })

  // Lightweight existence and metadata probe without throwing on ENOENT
  ipcMain.handle('fs_exists', async (_e, { ctx, path: rel }) => {
    try {
      const file = resolvePath(ctx, rel)
      const st = await fs.promises.stat(file).catch(() => null)
      if (!st) return { exists: false, is_file: false, is_dir: false }
      return {
        exists: true,
        path: file,
        is_file: st.isFile(),
        is_dir: st.isDirectory(),
        size: st.size,
        mtimeMs: st.mtimeMs,
      }
    } catch (e) {
      if (e.code === 'PATH_OUTSIDE_WORKSPACE' || e.code === 'RESERVED_DEVICE_NAME') throw e
      return { exists: false, is_file: false, is_dir: false }
    }
  })

  // Atomic append to file with optional backup and dry-run preview
  ipcMain.handle('fs_write_append', async (_e, { ctx, path: rel, content, dryRun = false, backup = false }) => {
    const { absolutePath: file, rootPath } = resolvePathWithRoot(ctx, rel)
    if (isImmutablePath(file, rootPath)) {
      const err = new Error(`Cannot append to ${rel}: Path is in an immutable protected zone.`)
      err.code = FS_ERRORS.IMMUTABLE_ZONE
      throw err
    }

    let prior = null
    try {
      const buf = await fs.promises.readFile(file)
      prior = { buf, ...decodeBuffer(buf), hash: hashContent(buf) }
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }

    if (prior?.binary) {
      throw new Error('Refusing to append text to a binary file. Use a byte-oriented tool if binary append is intended.')
    }

    const addition = String(content ?? '')
    const priorText = prior ? prior.text : ''
    const newText = priorText + addition

    if (dryRun) {
      return {
        path: file,
        dry_run: true,
        preview: generateDiffPreview(priorText, newText, file),
        would_append_bytes: Buffer.byteLength(addition, 'utf8'),
      }
    }

    if (backup && prior) {
      await createBackupSnapshot(file, rootPath)
    }

    const journalEntry = snapshot(ctx, 'fs_write_append', file)
    let bytes
    if (prior && !prior.binary) {
      const eol = detectEol(priorText)
      const formatted = eol ? applyEol(newText, eol) : newText
      bytes = encodeText(formatted, { encoding: prior.encoding, bom: prior.bom })
    } else {
      bytes = Buffer.from(newText, 'utf8')
    }

    await writeFileAtomic(file, bytes, { mode: await existingMode(file) })
    return {
      path: file,
      appended_bytes: Buffer.byteLength(addition, 'utf8'),
      total_bytes: bytes.length,
      hash: hashContent(bytes),
      created: !prior,
      journal_id: journalEntry?.id,
      ...(!prior || !prior.binary ? changedLineCounts(priorText, newText) : {}),
    }
  })

  // Streaming cryptographic hash
  ipcMain.handle('fs_compute_hash', async (_e, { ctx, path: rel, algorithm = 'sha256' }) => {
    const file = resolvePath(ctx, rel)
    const validAlgos = ['sha256', 'sha512', 'md5']
    const algo = validAlgos.includes(String(algorithm).toLowerCase()) ? String(algorithm).toLowerCase() : 'sha256'
    const hash = await computeFileHash(file, algo)
    const st = await fs.promises.stat(file)
    return { path: file, algorithm: algo, hash, size: st.size }
  })

  // Advisory file locking
  ipcMain.handle('fs_lock', async (_e, { ctx, path: rel, timeoutMs = 5000, staleMs = 60000 }) => {
    const file = resolvePath(ctx, rel)
    return await acquireLock(file, { timeoutMs, staleMs })
  })

  ipcMain.handle('fs_unlock', async (_e, { ctx, path: rel }) => {
    const file = resolvePath(ctx, rel)
    const released = await releaseLock(file)
    return { released, path: file }
  })

  // Atomic write with pre-commit verification
  ipcMain.handle('fs_atomic_write', async (_e, { ctx, path: rel, content, verifyHash = null, verifyMinSize = null, backup = false }) => {
    const { absolutePath: file, rootPath } = resolvePathWithRoot(ctx, rel)
    if (isImmutablePath(file, rootPath)) {
      const err = new Error(`Cannot write to ${rel}: Path is in an immutable protected zone.`)
      err.code = FS_ERRORS.IMMUTABLE_ZONE
      throw err
    }

    const bytes = Buffer.isBuffer(content) ? content : Buffer.from(String(content ?? ''), 'utf8')
    if (verifyMinSize != null && bytes.length < verifyMinSize) {
      const err = new Error(`Verification failed: content size ${bytes.length} bytes is less than expected minimum ${verifyMinSize}`)
      err.code = FS_ERRORS.VERIFICATION_FAILED
      throw err
    }

    const calculatedHash = hashContent(bytes)
    if (verifyHash && calculatedHash !== verifyHash) {
      const err = new Error(`Verification failed: hash ${calculatedHash} does not match expected ${verifyHash}`)
      err.code = FS_ERRORS.VERIFICATION_FAILED
      throw err
    }

    const existed = await fs.promises.stat(file).then(() => true).catch(() => false)

    if (backup) {
      await createBackupSnapshot(file, rootPath)
    }

    const journalEntry = snapshot(ctx, 'fs_atomic_write', file)
    await writeFileAtomic(file, bytes, { mode: await existingMode(file) })
    return { path: file, bytes: bytes.length, hash: calculatedHash, verified: true, created: !existed, journal_id: journalEntry?.id }
  })

  // Workspace ping / health check
  ipcMain.handle('fs_ping', async (_e, { ctx } = {}) => {
    const roots = rootPathsFor(ctx)
    if (!roots.length) return { ok: false, error: 'NO_FOLDER_GRANTED', roots: [] }
    const start = Date.now()
    const primary = roots[0]
    const probeFile = path.join(primary, `.probe_${Date.now()}_${process.pid}.tmp`)
    try {
      await fs.promises.writeFile(probeFile, 'ping', 'utf8')
      await fs.promises.unlink(probeFile)
      return { ok: true, latencyMs: Date.now() - start, root: primary, totalRoots: roots.length }
    } catch (e) {
      return { ok: false, error: e.message, root: primary }
    }
  })
}

module.exports = { registerFsBridge, initJournal, snapshot, invalidateFsIndex: invalidate }
