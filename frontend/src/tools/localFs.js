/**
 * Local filesystem tools — Cowork-style read/write/edit over a user-granted
 * folder. Desktop-only: they bridge to Rust commands exposed by the Tauri v2
 * shell (src-tauri) or Electron IPC. In the browser build window.__TAURI__ is absent,
 * so every tool returns an honest "desktop only" note instead of failing silently.
 *
 * Scope safety: the main process keeps a registry of user-granted directories and
 * a per-chat binding. Every call carries an opaque ctx {conversationId, projectId}
 * injected HERE, never a tool parameter — model output influences this module, so
 * a model-supplied root would make the grant meaningless. Paths may be absolute;
 * safety is the realpath containment check against that chat's folders.
 *
 * Electron: several folders per chat (Claude Code's /add-dir model), inherited
 * from the project then the global default. Tauri: still ONE root, served by the
 * fs_grant/fs_granted_root/fs_clear_grant compatibility aliases.
 *
 * Performance: ignore-filtered directory walk (.git, node_modules, dist, …),
 * binary-file skipping during content search, line-windowed reads
 * (start_line / end_line), multi-file batch read and compact file-tree output.
 */

export function isDesktop() {
  return typeof window !== 'undefined' &&
    (!!window.__TAURI_INTERNALS__ || !!window.__TAURI__ || !!window.__YOGATIK_ELECTRON__ || !!window.__YOGATIK_DESKTOP__ || !!window.__YOGATIK_BROWSER__)
}

export const DESKTOP_ONLY_TOOLS = new Set([
  'fs_add_folder', 'fs_list', 'fs_read', 'fs_write', 'fs_edit', 'fs_replace_content',
  'fs_multi_replace', 'fs_batch_replace', 'fs_patch', 'code_outline', 'fs_outline', 'fs_smart_read', 'fs_skim',
  'fs_file_info', 'fs_copy', 'fs_batch_write', 'fs_batch_edit', 'fs_search_replace', 'fs_search', 'fs_find_files', 'fs_codebase_map',
  'fs_delete', 'fs_mkdir', 'fs_move', 'fs_batch_read', 'fs_file_tree', 'fs_undo', 'fs_git',
  'fs_exists', 'fs_write_append', 'fs_compute_hash', 'fs_lock', 'fs_unlock', 'fs_atomic_write', 'fs_ping',
  'doc_read', 'doc_edit',
  'terminal_run', 'clipboard_access', 'watch_folder', 'system_state', 'process_manager',
  'file_dialog', 'git_status', 'git_log', 'git_diff', 'git_worktree_list', 'git_worktree_add', 'git_worktree_remove', 'git_worktree_prune',
  'git_checkpoint_capture', 'git_checkpoint_list', 'git_checkpoint_diff', 'git_project_config',
  'proc_start', 'proc_output',
  'proc_stop', 'proc_list', 'watch', 'computer_control', 'screen_inspect', 'desktop_action',
  'local_image_generate', 'local_video_generate', 'local_text_to_video',
  'local_runtime_setup',
  'aider_copilot', 'test_and_heal',
  'librosa_analyze',
])

// The active chat supplies the context for every call. It is injected here, NOT
// exposed as a tool parameter — the model must never be able to name another
// chat's folders. App.jsx installs a getter that reads from a ref, because
// reading React state directly here would capture a stale closure.
let ctxProvider = () => ({ conversationId: null, projectId: null })
let ambientCtx = null

export function setWorkspaceContext(fn) {
  ctxProvider = typeof fn === 'function' ? fn : () => ({ conversationId: null, projectId: null })
}

// Every tool call currently in flight, by conversationId. A single ambient slot
// CANNOT be correct when two chats overlap: `aborters` and `loadingMap` are both
// keyed by clientId, so two turns genuinely run at once, and a save/restore
// around an `await` leaves the slot holding whichever chat entered LAST. The
// browser has no AsyncLocalStorage to bind a value to an async frame, so the
// only sound answer is an EXPLICIT ctx threaded from executeTool — which every
// tool now does. This set exists to catch the ones that stop doing it.
const inFlight = new Map()   // conversationId -> depth

export async function withWorkspaceContext(ctx, fn) {
  const prev = ambientCtx
  const id = ctx?.conversationId || null
  ambientCtx = ctx || null
  if (id) inFlight.set(id, (inFlight.get(id) || 0) + 1)
  try {
    return await fn()
  } finally {
    ambientCtx = prev
    if (id) {
      const n = (inFlight.get(id) || 1) - 1
      if (n > 0) inFlight.set(id, n); else inFlight.delete(id)
    }
  }
}

/** How many DISTINCT chats have a tool call in flight right now. */
export function concurrentChats() { return inFlight.size }

function workspaceCtx(override) {
  if (override?.conversationId || override?.projectId) return override

  // An ambient read while two different chats are mid-call is provably
  // ambiguous — the slot is whichever entered last, not the caller. Rather than
  // pick one and silently write into the wrong chat's folder, say so. Every
  // caller that could be ambiguous is a tool, and every tool threads its ctx;
  // a hit here means a new one forgot to, which is precisely the drift the
  // grep in workspaceIsolation.test.js is there to stop shipping.
  if (inFlight.size > 1 && typeof console !== 'undefined') {
    console.warn(
      '[workspace] ambient context read while %d chats are running. ' +
      'The result may belong to another conversation — thread opts.ctx through ' +
      'to getWorkspaceCtx(opts?.ctx) at this call site.', inFlight.size,
    )
  }

  // Prioritize active UI conversation if available so background agent turns
  // in another chat cannot hijack the user's foreground workspace actions.
  try {
    const active = ctxProvider() || {}
    if (active.conversationId || active.projectId) return active
  } catch {}

  if (ambientCtx?.conversationId || ambientCtx?.projectId) return ambientCtx
  try { return ctxProvider() || {} } catch { return {} }
}

export function getWorkspaceCtx(override) { return workspaceCtx(override) }

export async function invoke(cmd, args, ctxOverride) {
  const core = window.__TAURI__?.core
  if (!core?.invoke) throw new Error('Tauri bridge unavailable')
  return core.invoke(cmd, { ...(args || {}), ctx: workspaceCtx(ctxOverride) })
}

const DESKTOP_ONLY = {
  success: false,
  error: 'Local file access runs only in the Yogatik desktop app. Download it from the app’s Platforms page, or grant a folder there first.',
}

export function ok(extra) { return { success: true, ...extra } }
export function fail(e) { return { success: false, error: typeof e === 'string' ? e : (e?.message || String(e)) } }

// A single grant guards every op; surfaces a clear prompt to run fs_grant first.
export async function guard(fn) {
  if (!isDesktop()) return DESKTOP_ONLY
  try { return await fn() }
  catch (e) {
    const msg = e?.message || String(e)
    if (/no folder granted|not granted/i.test(msg)) {
      return { success: false, error: 'No working folder for this chat. Call fs_add_folder so the user can pick one.' }
    }
    if (/path is a directory|is a directory|eisdir/i.test(msg)) {
      return {
        success: false,
        error: 'Path is a directory, not a file. Use fs_list or fs_file_tree to inspect directory contents.',
        is_directory: true,
      }
    }
    if (/ENOENT|no such file or directory/i.test(msg)) {
      const match = msg.match(/stat '([^']+)'|open '([^']+)'|'([^']+)'/i)
      const target = match ? (match[1] || match[2] || match[3]) : ''
      return { success: false, error: target ? `File not found: ${target} (no such file or directory)` : 'File not found (no such file or directory)' }
    }
    if (/EACCES|EPERM|permission denied|operation not permitted/i.test(msg)) {
      return { success: false, error: 'Permission denied: cannot access or modify this path.' }
    }
    return fail(msg)
  }
}

/** Shape a bare path (Tauri's single-root reply) like a roots_* entry. */
function asRoot(p, source) {
  if (!p) return null
  return { id: p, path: p, label: String(p).split(/[/\\]/).filter(Boolean).pop() || p, primary: true, source }
}

/** UI helpers (desktop only) — manage THIS chat's working folders.
 *  The Tauri shell has no roots_* commands and REJECTS unknown ones, so each
 *  falls back to the single-root fs_* command rather than silently doing nothing. */
export async function addRoot(ctxOverride, directPath) {
  if (!isDesktop()) return null
  try { return await invoke('roots_add', directPath ? { path: directPath } : {}, ctxOverride) }
  catch (rootsError) {
    if (/cancel(?:led|ed)?/i.test(String(rootsError?.message || rootsError || ''))) return null
    try {
      return asRoot(await invoke('fs_grant', directPath ? { path: directPath } : {}, ctxOverride), 'chat')
    } catch (grantError) {
      const reason = grantError?.message || rootsError?.message || String(grantError || rootsError || '')
      throw new Error(reason ? `Could not open the folder picker: ${reason}` : 'Could not open the folder picker.')
    }
  }
}
export async function listRoots(ctxOverride) {
  if (!isDesktop()) return []
  try {
    const list = await invoke('roots_list', {}, ctxOverride)
    return Array.isArray(list) ? list.filter(r => r && (r.path || r.label)) : []
  }
  catch {
    try {
      const one = asRoot(await invoke('fs_granted_root', {}, ctxOverride), 'default')
      return one ? [one] : []
    } catch { return [] }
  }
}
/**
 * Resolve each saved chat's primary working folder in one local IPC roundtrip.
 * The sidebar uses this to group chats by the folder they actually work in.
 * Older shells fall back to the compatible single-chat roots_list call.
 */
export async function listRootsByConversation(conversations = []) {
  if (!isDesktop()) return {}
  const chats = (Array.isArray(conversations) ? conversations : [])
    .filter(chat => chat && chat.id != null)
    .map(chat => ({ conversationId: chat.id, projectId: chat.projectId ?? null }))
  if (!chats.length) return {}
  try {
    const result = await invoke('roots_list_by_conversation', { conversations: chats })
    if (result && typeof result === 'object' && !Array.isArray(result)) return result
  } catch (error) {
    const message = String(error?.message || error || '')
    if (!/unknown command|command not found|not implemented|no handler registered|handler.*not found/i.test(message)) return {}
    // Tauri and older Electron builds use the compatible single-chat fallback.
  }
  const entries = await Promise.all(chats.map(async chat => [
    String(chat.conversationId),
    await listRoots({ conversationId: chat.conversationId, projectId: chat.projectId }),
  ]))
  return Object.fromEntries(entries)
}
export async function removeRoot(rootId, ctxOverride) {
  if (!isDesktop()) return []
  try {
    const res = await invoke('roots_remove', { rootId }, ctxOverride)
    return Array.isArray(res) ? res : []
  } catch { return [] }
}
export async function setPrimaryRoot(rootId, ctxOverride) {
  if (!isDesktop()) return []
  try {
    const res = await invoke('roots_set_primary', { rootId }, ctxOverride)
    return Array.isArray(res) ? res : []
  } catch { return [] }
}
/** A draft chat has no DB id; move its folders across once it is saved. */
export async function rebindChatRoots(oldId, newId) {
  if (!isDesktop() || oldId == null || newId == null) return
  try { await invoke('roots_rebind', { oldId, newId }) } catch { /* ignore */ }
}
/** Unbind a deleted chat so its roots don't leak or linger */
export async function unbindChatRoots(chatId) {
  if (!isDesktop() || chatId == null) return
  try { await invoke('roots_unbind', { chatId: String(chatId) }) } catch { /* ignore */ }
}

// Legacy single-root helpers, kept one release for the Tauri shell.
export async function grantFolder() {
  if (!isDesktop()) return null
  try { return await invoke('fs_grant') } catch { return null }
}
export async function getGrantedRoot() {
  if (!isDesktop()) return null
  try { return await invoke('fs_granted_root') } catch { return null }
}
export async function clearGrantedFolder() {
  if (!isDesktop()) return
  try { await invoke('fs_clear_grant') } catch { /* ignore */ }
}

/** Undo journal (Electron only) — every fs mutation is snapshotted first. */
export async function listJournal() {
  if (!isDesktop()) return []
  try {
    const res = await invoke('journal_list')
    return Array.isArray(res) ? res : []
  } catch { return [] }
}
export async function revertJournalEntry(id) {
  if (!isDesktop()) return { success: false, error: 'Desktop app only.' }
  try { return await invoke('journal_revert', { id }) } catch (e) { return fail(e) }
}

/** Lifecycle hooks trust management (Electron only). */
export async function getHookTrust() {
  if (!isDesktop()) return { root: null, trusted: false }
  try { return (await invoke('hooks_trusted')) || { root: null, trusted: false } }
  catch { return { root: null, trusted: false } }
}

export async function setHookTrust(trusted) {
  if (!isDesktop()) return { success: false, error: 'Desktop app only.' }
  try { return await invoke('hooks_trust', { trusted: !!trusted }) }
  catch (e) { return fail(e) }
}

/* ── Explorer / Source Control API ──────────────────────────────────────────
 * The workspace UI calls these, NOT the agent tools above. The tools shape
 * their replies for a language model (prose errors, truncation notes, capped
 * result counts); a file tree needs the raw rows and needs to distinguish
 * "empty folder" from "failed to read", which a tool's `{success:false, error}`
 * string cannot express usefully. Same bridge, different contract.
 *
 * Every one of these goes through `invoke`, so the chat's ctx is injected and
 * the renderer never names a filesystem root. That rule is what makes the whole
 * grant model meaningful — see the note on workspaceCtx.
 */

/** Direct children of one directory. Throws on failure; the panel shows it. */
export async function wsList(path = '', { recursive = false, includeIgnored = true, ctx = null, offset = 0, limit = 5000, metadata = false } = {}) {
  const result = await invoke('fs_list', { path, recursive, includeIgnored, offset, limit, metadata }, ctx)
  // Older desktop bridges return the legacy array even when metadata is asked.
  return metadata && !Array.isArray(result) ? result : (Array.isArray(result) ? result : result?.entries || [])
}

export async function wsRead(path, opts = {}) {
  const { ctx, ...rest } = opts || {}
  return invoke('fs_read', { path, ...rest }, ctx)
}

export async function wsWrite(path, content, { expectedHash = null, ctx = null } = {}) {
  return invoke('fs_write', { path, content, expectedHash }, ctx)
}

export async function wsStat(path) { return invoke('fs_stat', { path }) }
export async function wsMkdir(path) { return invoke('fs_mkdir', { path }) }
export async function wsDelete(path, { recursive = false } = {}) {
  return invoke('fs_delete', { path, recursive })
}
export async function wsMove(src, dest, { overwrite = false } = {}) {
  return invoke('fs_move', { src, dest, overwrite })
}

/**
 * Content search. Returns either an array of { path, line, text } or, when the
 * pattern was refused as catastrophically backtracking, an object carrying
 * `pattern_rejected` and the literal-search results — the panel MUST surface
 * that, because silently showing literal results for a regex the user wrote
 * looks like the regex simply did not match.
 */
export async function wsSearch(query, { glob = '', regex = false, includeIgnored = false } = {}) {
  return invoke('fs_search', { query, glob, regex, includeIgnored })
}

/** Filename/glob discovery — no file contents read. */
export async function wsFindFiles(pattern, { extension = '', maxDepth = Number.POSITIVE_INFINITY, includeIgnored = false } = {}) {
  return invoke('fs_find_files', { pattern, extension: extension || undefined, maxDepth, includeIgnored })
}

/**
 * The same map fs_codebase_map hands the model, called directly for the UI
 * (raw shape, throws on failure — like every other ws* helper here — rather
 * than the tool's prose-shaped {success,error} contract). Backed by the same
 * cache, so opening this panel right after the agent already asked for a map
 * is instant.
 */
export async function wsCodebaseMap({ path = '', maxFiles, forceRefresh = false } = {}) {
  return invoke('fs_codebase_map', { path: path || undefined, maxFiles: maxFiles || undefined, forceRefresh: !!forceRefresh })
}

/** Undo-journal diff for one entry: what the agent overwrote, and with what. */
export async function journalDiff(id) {
  if (!isDesktop()) return { success: false, error: 'Desktop app only.' }
  try { return await invoke('journal_diff', { id }) } catch (e) { return fail(e) }
}

/* ── git ─────────────────────────────────────────────────────────────────── */

export async function gitStatus() {
  if (!isDesktop()) return { success: false, error: 'Desktop app only.' }
  try { return await invoke('git_status') } catch (e) { return fail(e) }
}

export async function gitDiff({ staged = false, path = null, rev = null } = {}) {
  if (!isDesktop()) return { success: false, error: 'Desktop app only.' }
  try { return await invoke('git_diff', { staged, path, rev }) } catch (e) { return fail(e) }
}

/** History of ONE file, followed through renames. */
export async function gitFileHistory(path, limit = 30) {
  if (!isDesktop()) return { success: false, error: 'Desktop app only.' }
  try { return await invoke('git_file_history', { path, limit }) } catch (e) { return fail(e) }
}

/** One file as it was at one commit. */
export async function gitShowFile(rev, path) {
  if (!isDesktop()) return { success: false, error: 'Desktop app only.' }
  try { return await invoke('git_show_file', { rev, path }) } catch (e) { return fail(e) }
}

export async function gitLog(limit = 30) {
  if (!isDesktop()) return { success: false, error: 'Desktop app only.' }
  try { return await invoke('git_log', { limit }) } catch (e) { return fail(e) }
}

/**
 * Stage / unstage / commit. `op` is a NAME, never git flags — main builds the
 * argument array itself, so nothing here can turn into `reset --hard`.
 */
export async function gitWrite(op, { paths = [], message = '', name = '', amend = false, confirm = false } = {}) {
  if (!isDesktop()) return { success: false, error: 'Desktop app only.' }
  try {
    return await invoke('git_write', { op, paths, message, name, amend, confirm })
  } catch (e) { return fail(e) }
}

/** Operations that require confirm:true. Kept here so the panel can ask BEFORE
 *  firing a call it knows will be refused, rather than round-tripping to learn
 *  what it already knows. */
export const GIT_CONFIRM_OPS = new Set([
  'discard', 'discard_all', 'clean', 'reset_hard', 'stash_drop', 'unstage_hard', 'checkout',
])

/** Untracked files have no git diff; this returns their contents to show as added. */
export async function gitShowUntracked(path) {
  if (!isDesktop()) return { success: false, error: 'Desktop app only.' }
  try { return await invoke('git_show_untracked', { path }) } catch (e) { return fail(e) }
}

export async function gitWorktreeList(ctxOverride = null) {
  if (!isDesktop()) return { success: false, error: 'Desktop app only.' }
  try { return await invoke('git_worktree_list', {}, ctxOverride) } catch (e) { return fail(e) }
}

export async function gitWorktreeAdd({ path, branch, createBranch = true, detach = false } = {}, ctxOverride = null) {
  if (!isDesktop()) return { success: false, error: 'Desktop app only.' }
  try { return await invoke('git_worktree_add', { path, branch, createBranch, detach }, ctxOverride) } catch (e) { return fail(e) }
}

export async function gitWorktreeRemove({ path, force = false } = {}, ctxOverride = null) {
  if (!isDesktop()) return { success: false, error: 'Desktop app only.' }
  try { return await invoke('git_worktree_remove', { path, force }, ctxOverride) } catch (e) { return fail(e) }
}

export async function gitWorktreePrune(ctxOverride = null) {
  if (!isDesktop()) return { success: false, error: 'Desktop app only.' }
  try { return await invoke('git_worktree_prune', {}, ctxOverride) } catch (e) { return fail(e) }
}

export async function gitCheckpointCapture({ turnId, label } = {}, ctxOverride = null) {
  if (!isDesktop()) return { success: false, error: 'Desktop app only.' }
  try { return await invoke('git_checkpoint_capture', { turnId, label }, ctxOverride) } catch (e) { return fail(e) }
}

export async function gitCheckpointList(ctxOverride = null) {
  if (!isDesktop()) return { success: false, error: 'Desktop app only.' }
  try { return await invoke('git_checkpoint_list', {}, ctxOverride) } catch (e) { return fail(e) }
}

export async function gitCheckpointDiff({ fromRef, toRef } = {}, ctxOverride = null) {
  if (!isDesktop()) return { success: false, error: 'Desktop app only.' }
  try { return await invoke('git_checkpoint_diff', { fromRef, toRef }, ctxOverride) } catch (e) { return fail(e) }
}

export async function gitCheckpointRestore({ ref, confirm = false } = {}, ctxOverride = null) {
  if (!isDesktop()) return { success: false, error: 'Desktop app only.' }
  try { return await invoke('git_checkpoint_restore', { ref, confirm }, ctxOverride) } catch (e) { return fail(e) }
}

export async function gitProjectConfig(ctxOverride = null) {
  if (!isDesktop()) return { success: false, error: 'Desktop app only.' }
  try { return await invoke('git_project_config', {}, ctxOverride) } catch (e) { return fail(e) }
}

export const fsUndoTool = {
  schema: {
    description:
      'Undo a previous file change made in this chat (write, edit, delete, move). ' +
      'Call with no id to list what can be undone, then call again with the id. ' +
      'Restores the file or directory exactly as it was before that change. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Journal entry id to revert. Omit to list recent changes.' },
      },
      required: [],
    },
  },
  async execute({ id } = {}) {
    if (!isDesktop()) return DESKTOP_ONLY
    try {
      if (!id) {
        const entries = await listJournal()
        return ok({
          tool: 'fs_undo',
          count: entries.length,
          entries: entries.slice(0, 25).map(e => ({ id: e.id, op: e.op, target: e.target, at: e.ts })),
          message: entries.length ? 'Call fs_undo again with one of these ids.' : 'Nothing to undo in this chat.',
        })
      }
      const res = await revertJournalEntry(id)
      if (!res?.success) return { success: false, error: res?.error || 'Could not undo that change.' }
      return ok({ tool: 'fs_undo', restored: res.restored, message: `Restored ${res.restored}` })
    } catch (e) { return fail(e) }
  },
}

export const fsAddFolderTool = {
  schema: {
    description:
      'Open a native folder picker so the user grants this chat access to a folder on their computer. ' +
      'A chat may hold several folders. Call this when no folder is granted yet, or when the user ' +
      'asks to work somewhere new. Reads and writes are confined to this chat’s folders. Desktop app only.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  async execute(_args = {}, opts = {}) {
    if (!isDesktop()) return DESKTOP_ONLY
    try {
      const root = await addRoot()
      if (!root) return { success: false, error: 'User cancelled the folder picker.' }
      const p = typeof root === 'string' ? root : root.path
      // Fire-and-forget: a grant is the single strongest signal that a
      // codebase_map call is coming next (it is the tool's own first line of
      // advice — "call this FIRST on a new codebase"), so start building it
      // now rather than waiting to be asked. Never awaited: a slow build must
      // not delay handing the grant back to the user, and a Tauri "unknown
      // command" rejection (no fs_codebase_map there yet) is swallowed rather
      // than surfacing as a spurious failure on an otherwise-successful grant.
      invoke('fs_codebase_map', {}, opts?.ctx).catch(() => {})
      return ok({ tool: 'fs_add_folder', root: p, message: `Added working folder ${p}` })
    } catch (e) { return fail(e) }
  },
}

// Kept so existing callers and the Tauri shell keep working for one release.
export const fsGrantTool = fsAddFolderTool

export const fsListTool = {
  schema: {
    description: 'List files and folders under a path in this chat’s folders. Returns names, sizes and type (file/dir). Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path, or relative to this chat’s primary folder. "" or "." for the primary folder.' },
        recursive: { type: 'boolean', description: 'Recurse into subfolders (default false).' },
        include_ignored: { type: 'boolean', description: 'Include build/dependency folders like node_modules/.git (default false).' },
        offset: { type: 'number', description: 'Zero-based entry offset for paging large listings (default 0).' },
        limit: { type: 'number', description: 'Maximum entries to return (default 5000).' },
      },
      required: [],
    },
  },
  async execute(args = {}, opts = {}) {
    const path = args.path ?? args.dir ?? args.directory ?? args.folder ?? args.target ?? ''
    const recursive = Boolean(args.recursive ?? args.Recursive ?? false)
    const include_ignored = Boolean(args.include_ignored ?? args.includeIgnored ?? false)
    return guard(async () => {
      const listing = await invoke('fs_list', {
        path, recursive, includeIgnored: include_ignored,
        offset: Math.max(0, Number(args.offset) || 0),
        limit: Math.max(1, Math.min(5000, Number(args.limit) || 5000)),
        metadata: true,
      }, opts?.ctx)
      const entries = Array.isArray(listing) ? listing : listing?.entries || []
      return ok({
        tool: 'fs_list', path: path || '.', count: entries.length, entries,
        total_count: listing && !Array.isArray(listing) ? listing.total_count : entries.length,
        scanned_count: listing?.scanned_count ?? entries.length,
        offset: listing?.offset ?? 0,
        truncated: !!listing?.truncated,
        partial: !!listing?.partial,
        next_offset: listing?.next_offset ?? null,
      })
    })
  },
}

import { globalFsCache } from './fsCache'

/**
 * The cache partition for the chat that issued this tool call.
 *
 * Tool paths are usually RELATIVE to the chat's own folders, so the path alone
 * is not a unique key across chats — it is the single most collision-prone key
 * the app could have picked.
 */
function cacheScope(opts) {
  return getWorkspaceCtx(opts?.ctx)?.conversationId || null
}
import { globalWorkspaceTrie } from './workspaceTrie'
import { recordSnapshot } from '../workspaceTimeMachine'
import { quickValidateSyntax } from './codeValidate'

export const fsReadTool = {
  schema: {
    description: 'Read a UTF-8 text file inside this chat’s folders. Supports line-range windowing (start_line/offset, end_line/limit), tail reading, symbol search (find + surround), and optional line numbering. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path, or relative to this chat’s primary folder.' },
        max_bytes: { type: 'number', description: 'Optional explicit byte cap. By default the complete text file is read.' },
        start_line: { type: 'number', description: 'Optional 1-indexed starting line number (or offset).' },
        offset: { type: 'number', description: 'Optional 1-indexed starting line number (alias for start_line).' },
        end_line: { type: 'number', description: 'Optional 1-indexed ending line number.' },
        limit: { type: 'number', description: 'Optional number of lines to read starting from offset/start_line.' },
        tail: { type: 'number', description: 'Optional number of lines to read from the end of the file.' },
        find: { type: 'string', description: 'Optional search text to locate inside the file and return with surrounding lines.' },
        surround: { type: 'number', description: 'Optional lines of context around find match (default 10).' },
        with_line_numbers: { type: 'boolean', description: 'If true, provides numbered_content formatted with line numbers.' },
      },
      required: ['path'],
    },
  },
  async execute(args = {}, opts = {}) {
    const path = args.path || args.file || args.filepath || args.target || args.target_file || args.TargetFile || args.filename
    if (!path) return fail('path is required (e.g. { path: "src/file.js" })')
    const cleanPath = String(path).trim()
    if (DESKTOP_ONLY_TOOLS.has(cleanPath.toLowerCase())) {
      return fail(`Invalid path "${cleanPath}". "${cleanPath}" is a tool name, not a file path. Specify the actual file path you want to read (e.g. { path: "src/index.js" }).`)
    }
    if (!isDesktop()) {
      try {
        const { getDocuments, getSetting } = await import('../db')
        const activeProj = typeof getSetting === 'function' ? await getSetting('active_project', null) : null
        const docs = await getDocuments(activeProj)
        const targetName = cleanPath.split(/[\\/]/).pop().toLowerCase()
        const found = docs.find(d => (d.name || '').toLowerCase() === targetName || (d.name || '').toLowerCase() === cleanPath.toLowerCase())
        if (found && typeof found.content === 'string') {
          const rawStart = args.start_line ?? args.offset ?? args.line_start ?? args.startLine ?? args.offset_lines ?? args.from_line ?? args.StartLine
          const rawEnd = args.end_line ?? args.endLine ?? args.line_end ?? args.to_line ?? args.EndLine
          const lineNumbers = Boolean(args.with_line_numbers ?? args.line_numbers ?? args.numbered ?? args.WithLineNumbers)
          const allLines = found.content.split('\n')
          let startIdx = Number(rawStart) > 0 ? Number(rawStart) - 1 : 0
          let endIdx = Number(rawEnd) > 0 ? Number(rawEnd) : allLines.length
          const sliced = allLines.slice(startIdx, endIdx)
          const content = sliced.join('\n')
          return ok({
            tool: 'fs_read',
            path: cleanPath,
            bytes: content.length,
            content,
            estimated_tokens: Math.round(content.length / 3.8),
            numbered_content: lineNumbers
              ? sliced.map((l, i) => `${String(startIdx + i + 1).padStart(5, ' ')} | ${l}`).join('\n')
              : undefined,
            from_workspace: true,
          })
        }
        return fail(`File '${cleanPath}' not found in workspace documents. In the web version, files created or uploaded in this chat are accessible here. To access local files directly from your computer, use the Yogatik desktop app.`)
      } catch (err) {
        return fail(`Web workspace read error: ${err.message}`)
      }
    }
    return guard(async () => {
      // Robust offset and line range parameter extraction across all model conventions
      const rawStart = args.start_line ?? args.offset ?? args.line_start ?? args.startLine ?? args.offset_lines ?? args.from_line ?? args.StartLine
      const rawEnd = args.end_line ?? args.endLine ?? args.line_end ?? args.to_line ?? args.EndLine
      const rawLimit = args.limit ?? args.length ?? args.max_lines ?? args.lines ?? args.count ?? args.Limit
      const rawTail = args.tail ?? args.last_lines ?? args.tail_lines
      const tail = Number(rawTail) > 0 ? Number(rawTail) : (Number(rawStart) < 0 ? Math.abs(Number(rawStart)) : 0)
      const find = typeof (args.find ?? args.search ?? args.query ?? args.pattern) === 'string'
        ? (args.find ?? args.search ?? args.query ?? args.pattern).trim()
        : ''
      const surround = Number(args.surround ?? args.context_lines ?? 10) || 10
      const lineNumbers = Boolean(args.with_line_numbers ?? args.line_numbers ?? args.numbered ?? args.WithLineNumbers)
      const signaturesOnly = Boolean(args.signatures_only ?? args.signaturesOnly ?? args.outline)

      let offset = Number(rawStart) > 0 ? Number(rawStart) : 0
      let limit = 0

      if (rawLimit && Number(rawLimit) > 0) {
        limit = Number(rawLimit)
      } else if (rawEnd && Number(rawEnd) >= offset) {
        limit = offset > 0 ? (Number(rawEnd) - offset + 1) : Number(rawEnd)
      }

      // In-memory cache hit only for complete, unbounded full-file reads (<0.01ms)
      if (!offset && !limit && !tail && !find && !signaturesOnly && !args.max_bytes) {
        // Scoped to the CALLING chat: a path-only key served chat A's file to
        // chat B whenever both used the same relative path, reported as a
        // successful cached read.
        const cached = globalFsCache.get(path, null, null, cacheScope(opts))
        if (cached && typeof cached === 'string') {
          const estimated_tokens = Math.round(cached.length / 3.8)
          const numbered_content = lineNumbers
            ? cached.split('\n').map((l, i) => `${String(i + 1).padStart(5, ' ')} | ${l}`).join('\n')
            : undefined
          return ok({
            tool: 'fs_read',
            path,
            bytes: cached.length,
            content: cached,
            numbered_content,
            estimated_tokens,
            cached: true,
          })
        }
      }

      const res = await invoke('fs_read', {
        path,
        ...(Number.isFinite(Number(args.max_bytes)) && Number(args.max_bytes) > 0
          ? { maxBytes: Number(args.max_bytes) }
          : {}),
        offset,
        limit,
        tail,
        find,
        surround,
        lineNumbers,
        signaturesOnly,
      }, opts?.ctx)
      if (typeof res === 'string') {
        globalFsCache.set(path, res, Date.now(), null, cacheScope(opts))
        const estimated_tokens = Math.round(res.length / 3.8)
        return ok({
          tool: 'fs_read',
          path,
          bytes: res.length,
          content: res,
          estimated_tokens,
          numbered_content: lineNumbers
            ? res.split('\n').map((l, i) => `${String(i + 1).padStart(5, ' ')} | ${l}`).join('\n')
            : undefined,
        })
      }
      if (res?.content && !offset && !limit && !tail && !find && !res.truncated) {
        globalFsCache.set(path, res.content, Date.now(), null, cacheScope(opts))
      }
      const rawContent = res?.content || ''
      const estimated_tokens = res?.estimated_tokens || Math.round(rawContent.length / 3.8)
      const firstLine = res?.range?.firstLine || offset || 1
      const padLen = Math.max(4, String((res?.lines || firstLine) + 50).length + 1)
      const numbered_content = res?.numbered_content || (lineNumbers && rawContent
        ? rawContent.split('\n').map((l, i) => `${String(firstLine + i).padStart(padLen, ' ')} | ${l}`).join('\n')
        : undefined)

      const officeHint = res?.binary && /\.(docx|odt|rtf|xlsx|xls|xlsm|xlsb|ods|pptx|odp|pdf|epub|png|jpe?g|webp|bmp|tiff?|gif)$/i.test(path)
        ? ' This is a binary document or image — use doc_read to extract its readable text, tables, slides, or OCR content (and doc_edit for Office/PDF edits).'
        : ''

      return ok({
        tool: 'fs_read',
        path,
        bytes: res?.bytes,
        lines: res?.lines,
        returned_lines: res?.returned_lines || (rawContent ? rawContent.split('\n').length : 0),
        content: rawContent,
        numbered_content,
        estimated_tokens,
        match_line: res?.match_line,
        truncated: res?.truncated,
        binary: res?.binary,
        encoding: res?.encoding,
        eol: res?.eol,
        hash: res?.hash,
        range: res?.range || (offset || limit || tail ? { offset: offset || 1, limit } : undefined),
        note: (res?.note || officeHint) ? `${res?.note || ''}${officeHint}`.trim() : undefined,
      })
    })
  },
}


export const fsCopyTool = {
  schema: {
    description: 'Copy a file or directory inside this chat’s folders. Refuses to replace an existing destination unless overwrite is true. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        src: { type: 'string', description: 'Source path.' },
        dest: { type: 'string', description: 'Destination path.' },
        overwrite: { type: 'boolean', description: 'Replace the destination if it exists (its current contents are journalled first).' },
      },
      required: ['src', 'dest'],
    },
  },
  async execute(args = {}, opts = {}) {
    const src = args.src || args.source || args.from || args.old_path
    const dest = args.dest || args.destination || args.to || args.new_path
    const overwrite = Boolean(args.overwrite ?? args.force ?? false)
    if (!src) return fail('src is required')
    if (!dest) return fail('dest is required')
    return guard(async () => {
      const r = await invoke('fs_copy', { src, dest, overwrite }, opts?.ctx)
      return ok({ tool: 'fs_copy', ...r, message: `Copied ${src} → ${dest}${r.replaced ? ' (replaced)' : ''}` })
    })
  },
}


export const fsBatchReadTool = {
  schema: {
    description: 'Read multiple text files (or specific line ranges) in parallel inside the active workspace in a single round-trip. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        paths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Array of relative file paths (or { path, start_line, limit, tail, line_numbers } objects) to read concurrently.',
        },
        max_bytes_per_file: { type: 'number', description: 'Optional explicit byte cap per file. By default each complete text file is read.' },
      },
      required: ['paths'],
    },
  },
  async execute(args = {}, opts = {}) {
    const rawPaths = args.paths || args.files || args.file_paths || args.filepaths || []
    const paths = Array.isArray(rawPaths) ? rawPaths : (typeof rawPaths === 'string' ? [rawPaths] : [])
    const requestedMaxBytes = args.max_bytes_per_file ?? args.maxBytesPerFile
    const parsedMaxBytes = Number(requestedMaxBytes)
    const readOptions = requestedMaxBytes == null || !Number.isFinite(parsedMaxBytes) || parsedMaxBytes <= 0
      ? {}
      : { maxBytesPerFile: parsedMaxBytes }
    if (!paths.length) return fail('paths array is required and must not be empty')
    return guard(async () => {
      const files = await invoke('fs_batch_read', { paths, ...readOptions }, opts?.ctx)
      for (const f of files) {
        if (f?.success && !f.range && !f.truncated && f.path && f.content != null) {
          globalFsCache.set(f.path, null, null, { ...f, totalLines: f.total_lines }, cacheScope(opts))
        }
      }
      return ok({ tool: 'fs_batch_read', count: files.length, files })
    })
  },
}

export const fsFileTreeTool = {
  schema: {
    description: 'Generate a compact ASCII directory tree of the workspace up to a specified depth. Great for understanding project structure. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path to start from ("" for workspace root).' },
        max_depth: { type: 'number', description: 'Maximum depth level to inspect (default 3).' },
        include_ignored: { type: 'boolean', description: 'Include ignored directories like node_modules (default false).' },
      },
      required: [],
    },
  },
  async execute(args = {}, opts = {}) {
    const path = args.path ?? args.dir ?? args.directory ?? args.folder ?? args.root ?? ''
    const max_depth = Number(args.max_depth ?? args.maxDepth ?? args.depth ?? 3) || 3
    const include_ignored = Boolean(args.include_ignored ?? args.includeIgnored ?? false)
    return guard(async () => {
      const tree = await invoke('fs_file_tree', {
        path,
        maxDepth: max_depth,
        includeIgnored: include_ignored,
      }, opts?.ctx)
      return ok({ tool: 'fs_file_tree', path: path || '.', tree })
    })
  },
}

/**
 * The "instant whole-codebase awareness" tool. No model can hold a huge repo
 * in its context window at once — every provider has a real token ceiling —
 * so this does not return file CONTENT. It returns a compact map of every
 * source file's top-level exported symbols (functions, classes, components),
 * built once per folder and cached (electron/codebaseMap.cjs, invalidated on
 * every write/edit and every external change the watcher sees). One call
 * gives the model the whole SHAPE of a codebase; it still reads full files
 * with fs_read only for the two or three that actually matter to the
 * question, instead of blind fs_search rounds. Electron only — there is no
 * Tauri command behind this yet, so it fails like any other Electron-only
 * tool on that shell (see `guard`).
 */
export const fsCodebaseMapTool = {
  schema: {
    name: 'fs_codebase_map',
    description:
      'Get an instant map of this workspace: every source file with its top-level exported ' +
      'functions/classes/components, in one call — not file contents. Call this FIRST on a new ' +
      'or unfamiliar codebase, or when asked to explain/understand/summarize a project, before ' +
      'reaching for fs_search/fs_read file by file. Covers JS/TS/JSX/TSX/Vue/Svelte, Python, Go, ' +
      'Rust fully; other languages are listed by path with no extracted symbols. Cached — a ' +
      'second call is near-instant unless files changed. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Optional: map only this subfolder instead of the whole workspace (use when a full map was truncated, or the repo is a monorepo and only one package matters).' },
        max_files: { type: 'number', description: 'Cap on files read and parsed (default 600, max 4000).' },
        force_refresh: { type: 'boolean', description: 'Rebuild even if a cached map exists (default false — the cache is already invalidated automatically on every write).' },
      },
      required: [],
    },
  },
  async execute({ path = '', max_files, force_refresh = false } = {}, opts = {}) {
    return guard(async () => {
      const res = await invoke('fs_codebase_map', {
        path: path || undefined,
        maxFiles: max_files || undefined,
        forceRefresh: !!force_refresh,
      }, opts?.ctx)
      return ok({
        tool: 'fs_codebase_map',
        path: path || '.',
        map: res.text,
        total_source_files: res.totalSourceFiles,
        mapped_files: res.mappedFiles,
        truncated: !!res.partial,
        cached: !!res.cached,
        note: res.partial
          ? 'The map was truncated (too many files for one call) — see the note at the end of `map` for how to see the rest.'
          : undefined,
      })
    })
  },
}

export const fsWriteTool = {
  schema: {
    description: 'Create or overwrite a text file in this chat’s folders. Creates parent folders as needed. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path, or relative to this chat’s primary folder.' },
        content: { type: 'string', description: 'Full text to write. The file’s existing encoding and line endings are preserved automatically.' },
        expected_hash: { type: 'string', description: 'The hash returned by fs_read. If the file changed on disk since then, the result says so and the previous content is recoverable with fs_undo.' },
        dry_run: { type: 'boolean', description: 'Preview diff and byte count without modifying the filesystem.' },
        backup: { type: 'boolean', description: 'Create an automatic timestamped backup in .ai_backups before writing.' },
      },
      required: ['path', 'content'],
    },
  },
  async execute(args = {}, opts = {}) {
    const path = args.path || args.file || args.filepath || args.target_file || args.TargetFile || args.filename
    const content = args.content ?? args.text ?? args.code ?? args.data ?? args.body ?? args.file_content ?? args.CodeContent ?? ''
    const expected_hash = args.expected_hash ?? args.hash ?? args.expectedHash
    const dry_run = Boolean(args.dry_run ?? args.dryRun ?? false)
    const backup = Boolean(args.backup ?? false)
    if (!path) return fail('path is required (e.g. { path: "src/file.js", content: "..." })')
    if (!isDesktop()) {
      try {
        const { addDocument, getSetting } = await import('../db')
        const activeProj = typeof getSetting === 'function' ? await getSetting('active_project', null) : null
        const ext = (String(path).split('.').pop() || '').toLowerCase()
        const mimeMap = {
          md: 'text/markdown',
          txt: 'text/plain',
          html: 'text/html',
          htm: 'text/html',
          css: 'text/css',
          js: 'text/javascript',
          jsx: 'text/javascript',
          ts: 'text/typescript',
          tsx: 'text/typescript',
          json: 'application/json',
          py: 'text/x-python',
          csv: 'text/csv',
          xml: 'application/xml',
          svg: 'image/svg+xml',
          pdf: 'application/pdf',
        }
        const mimeType = mimeMap[ext] || 'text/plain'
        const cleanContent = String(content ?? '')
        const filename = String(path).split(/[\\/]/).pop() || 'file.txt'
        const doc = await addDocument({
          name: filename,
          type: mimeType,
          content: cleanContent,
          projectId: activeProj,
        }).catch(() => null)

        const dataUrl = `data:${mimeType};charset=utf-8,${encodeURIComponent(cleanContent)}`
        const byteCount = new Blob([cleanContent]).size
        const lineCount = cleanContent.split('\n').length

        globalFsCache.set(path, cleanContent, Date.now(), null, cacheScope(opts))
        globalWorkspaceTrie.insert(path)

        return ok({
          tool: 'fs_write',
          path,
          filename,
          bytes: byteCount,
          lines: lineCount,
          saved_to_workspace: true,
          document_id: doc?.id,
          data_url: dataUrl,
          message: `File '${path}' created successfully (${(byteCount / 1024).toFixed(1)} KB, ${lineCount} lines) and saved to your workspace documents. A download button is ready in the chat.`,
        })
      } catch (err) {
        return fail(`Web workspace write error: ${err.message}`)
      }
    }
    return guard(async () => {
      // Capture the prior contents now, but journal only after the write succeeds.
      let previousText = ''
      if (!dry_run) {
        try {
          const prev = globalFsCache.get(path, null, null, cacheScope(opts)) || (await invoke('fs_read', { path }, opts?.ctx).catch(() => null))
          previousText = typeof prev === 'string' ? prev : prev?.content || ''
        } catch {}
      }

      const r = await invoke('fs_write', {
        path,
        content: String(content ?? ''),
        expectedHash: expected_hash || null,
        dryRun: dry_run,
        backup,
      }, opts?.ctx)
      const res = r && typeof r === 'object' ? r : {}

      if (dry_run) {
        return ok({
          tool: 'fs_write',
          path,
          dry_run: true,
          preview: res.preview,
          message: `Dry-run preview for ${path} (${res.preview?.changes || 0} change(s))`,
        })
      }

      try {
        await recordSnapshot({
          filePath: path,
          previousContent: previousText,
          newContent: String(content ?? ''),
          toolName: 'fs_write',
          description: `AI overwritten: ${path}`,
        })
      } catch {}

      globalFsCache.set(path, String(content ?? ''), Date.now(), null, cacheScope(opts))
      globalWorkspaceTrie.insert(path)

      const syntaxCheck = quickValidateSyntax(String(content ?? ''), path)
      const warningText = !syntaxCheck.valid
        ? `⚠️ Syntax Warning: ${syntaxCheck.summary}. Please fix this in your next step.`
        : res.warning || undefined

      return ok({
        tool: 'fs_write',
        path,
        bytes: res.bytes ?? String(content ?? '').length,
        created: res.created,
        added_lines: res.added_lines,
        removed_lines: res.removed_lines,
        journal_id: res.journal_id,
        hash: res.hash,
        encoding: res.encoding,
        stale: res.stale || false,
        warning: warningText,
        syntax_valid: syntaxCheck.valid,
        syntax_error: syntaxCheck.valid ? undefined : syntaxCheck.error,
        message: `Wrote ${path}${res.stale ? ' (it had changed on disk — see warning)' : ''}${!syntaxCheck.valid ? ` [⚠️ Syntax Notice: ${syntaxCheck.error || syntaxCheck.summary}]` : ''}`,
      })
    })
  },
}

export const fsEditTool = {
  schema: {
    description:
      'Edit an existing text file by exact string replacement (like a targeted patch). ' +
      'old_string must appear exactly once unless replace_all is true. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path, or relative to this chat’s primary folder.' },
        old_string: { type: 'string', description: 'Exact text to find.' },
        new_string: { type: 'string', description: 'Replacement text.' },
        replace_all: { type: 'boolean', description: 'Replace every occurrence (default false).' },
        expected_hash: { type: 'string', description: 'The hash returned by fs_read. If the file changed on disk since then, the result says so.' },
        start_line: { type: 'number', description: 'Optional 1-indexed start line to limit search scope.' },
        end_line: { type: 'number', description: 'Optional 1-indexed end line to limit search scope.' },
        dry_run: { type: 'boolean', description: 'Preview diff without modifying the filesystem.' },
        backup: { type: 'boolean', description: 'Create an automatic timestamped backup in .ai_backups before editing.' },
      },
      required: ['path', 'old_string', 'new_string'],
    },
  },
  async execute(args = {}, opts = {}) {
    const path = args.path || args.file || args.filepath || args.target_file || args.TargetFile || args.filename
    const old_string = args.old_string ?? args.oldString ?? args.old ?? args.old_str ?? args.oldStr ?? args.find ?? args.target ?? args.old_text ?? args.oldText ?? args.search ?? args.original ?? args.TargetContent ?? args.targetContent ?? args.target_content ?? args.before ?? args.from
    const new_string = args.new_string ?? args.newString ?? args.new ?? args.new_str ?? args.newStr ?? args.replace ?? args.replacement ?? args.new_text ?? args.newText ?? args.content ?? args.ReplacementContent ?? args.replacementContent ?? args.replacement_content ?? args.after ?? args.to
    const replace_all = args.replace_all ?? args.replaceAll ?? args.all ?? args.AllowMultiple ?? args.allow_multiple ?? false
    const expected_hash = args.expected_hash ?? args.hash ?? args.expectedHash
    const start_line = args.start_line ?? args.StartLine ?? args.startLine ?? 0
    const end_line = args.end_line ?? args.EndLine ?? args.endLine ?? 0
    const dry_run = Boolean(args.dry_run ?? args.dryRun ?? false)
    const backup = Boolean(args.backup ?? false)

    if (!path) return fail('path is required (e.g. { path: "src/file.js", old_string: "...", new_string: "..." })')
    if (old_string == null || new_string == null) {
      return fail('old_string and new_string are required (e.g. { path: "src/file.js", old_string: "...", new_string: "..." })')
    }
    return guard(async () => {
      const r = await invoke('fs_edit', {
        path,
        oldString: String(old_string),
        newString: String(new_string),
        replaceAll: !!replace_all,
        expectedHash: expected_hash || null,
        startLine: Number(start_line) || 0,
        endLine: Number(end_line) || 0,
        dryRun: dry_run,
        backup,
      }, opts?.ctx)
      const res = r && typeof r === 'object' ? r : {}

      if (dry_run) {
        return ok({
          tool: 'fs_edit',
          path,
          dry_run: true,
          replaced: res.replaced ?? 1,
          preview: res.preview,
          message: `Dry-run preview for ${path} (${res.replaced ?? 1} replacement(s))`,
        })
      }

      globalFsCache.invalidate(path)
      return ok({
        tool: 'fs_edit',
        path,
        replaced: res.replaced ?? 1,
        added_lines: res.added_lines,
        removed_lines: res.removed_lines,
        journal_id: res.journal_id,
        hash: res.hash,
        stale: res.stale || false,
        warning: res.warning || undefined,
        old_string: String(old_string),
        new_string: String(new_string),
        diff: res.diff || undefined,
        message: `Edited ${path} (${res.replaced ?? 1} replacement(s))`,
      })
    })
  },
}

export const fsExistsTool = {
  schema: {
    name: 'fs_exists',
    description: 'Check if a file or directory exists and inspect its basic metadata (is_file, is_dir, size, mtime) without listing contents. Fast and lightweight pre-flight validation. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to probe relative to granted folders.' },
      },
      required: ['path'],
    },
  },
  async execute(args = {}, opts = {}) {
    const path = args.path || args.file || args.filepath || args.target_file || args.filename
    if (!path) return fail('path is required (e.g. { path: "src/file.js" })')
    return guard(async () => {
      const res = await invoke('fs_exists', { path }, opts?.ctx)
      return ok({
        tool: 'fs_exists',
        path,
        exists: !!res?.exists,
        is_file: !!res?.is_file,
        is_dir: !!res?.is_dir,
        size: res?.size ?? 0,
        mtime_ms: res?.mtimeMs ?? 0,
      })
    })
  },
}

export const fsWriteAppendTool = {
  schema: {
    name: 'fs_write_append',
    description: 'Append content to the end of a file atomically (creates it if missing). Great for logs, test output, or accumulating results. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path to append to.' },
        content: { type: 'string', description: 'Text content to append.' },
        dry_run: { type: 'boolean', description: 'Preview diff without writing to disk.' },
        backup: { type: 'boolean', description: 'Create an automatic backup in .ai_backups before writing.' },
      },
      required: ['path', 'content'],
    },
  },
  async execute(args = {}, opts = {}) {
    const path = args.path || args.file || args.filepath || args.target_file || args.filename
    const content = args.content ?? args.text ?? args.data ?? ''
    const dry_run = Boolean(args.dry_run ?? args.dryRun ?? false)
    const backup = Boolean(args.backup ?? false)
    if (!path) return fail('path is required')
    return guard(async () => {
      const res = await invoke('fs_write_append', { path, content: String(content ?? ''), dryRun: dry_run, backup }, opts?.ctx)
      globalFsCache.invalidate(path)
      if (dry_run) {
        return ok({
          tool: 'fs_write_append',
          path,
          dry_run: true,
          preview: res?.preview,
          message: `Dry-run preview: would append ${res?.would_append_bytes || 0} bytes to ${path}`,
        })
      }
      return ok({
        tool: 'fs_write_append',
        path,
        appended_bytes: res?.appended_bytes,
        total_bytes: res?.total_bytes,
        created: res?.created,
        added_lines: res?.added_lines,
        removed_lines: res?.removed_lines,
        journal_id: res?.journal_id,
        hash: res?.hash,
        message: `Appended ${res?.appended_bytes || 0} bytes to ${path}`,
      })
    })
  },
}

export const fsComputeHashTool = {
  schema: {
    name: 'fs_compute_hash',
    description: 'Compute a cryptographic hash (SHA-256 or MD5) of a file by streaming, without loading the whole file into memory. Ideal for integrity verification and change detection. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path to hash.' },
        algorithm: { type: 'string', enum: ['sha256', 'sha512', 'md5'], description: 'Hash algorithm (default "sha256").' },
      },
      required: ['path'],
    },
  },
  async execute(args = {}, opts = {}) {
    const path = args.path || args.file || args.filepath || args.target_file || args.filename
    const algorithm = args.algorithm || args.algo || 'sha256'
    if (!path) return fail('path is required')
    return guard(async () => {
      const res = await invoke('fs_compute_hash', { path, algorithm }, opts?.ctx)
      return ok({
        tool: 'fs_compute_hash',
        path,
        algorithm: res?.algorithm || algorithm,
        hash: res?.hash,
        size: res?.size,
      })
    })
  },
}

export const fsLockTool = {
  schema: {
    name: 'fs_lock',
    description: 'Acquire an advisory file lock (.lock file) to coordinate concurrent tasks or subagents. Automatically breaks stale locks after stale_ms. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path to lock.' },
        timeout_ms: { type: 'number', description: 'Timeout in milliseconds to wait for the lock (default 5000).' },
        stale_ms: { type: 'number', description: 'Maximum lock lifetime before considered stale and broken (default 60000).' },
      },
      required: ['path'],
    },
  },
  async execute(args = {}, opts = {}) {
    const path = args.path || args.file || args.filepath || args.target_file || args.filename
    const timeout_ms = Number(args.timeout_ms ?? args.timeoutMs ?? 5000) || 5000
    const stale_ms = Number(args.stale_ms ?? args.staleMs ?? 60000) || 60000
    if (!path) return fail('path is required')
    return guard(async () => {
      const res = await invoke('fs_lock', { path, timeoutMs: timeout_ms, staleMs: stale_ms }, opts?.ctx)
      return ok({
        tool: 'fs_lock',
        path,
        locked: !!res?.locked,
        lock_file: res?.lockFile,
        message: `Acquired advisory lock for ${path}`,
      })
    })
  },
}

export const fsUnlockTool = {
  schema: {
    name: 'fs_unlock',
    description: 'Release an advisory file lock previously acquired by fs_lock. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path to unlock.' },
      },
      required: ['path'],
    },
  },
  async execute(args = {}, opts = {}) {
    const path = args.path || args.file || args.filepath || args.target_file || args.filename
    if (!path) return fail('path is required')
    return guard(async () => {
      const res = await invoke('fs_unlock', { path }, opts?.ctx)
      return ok({
        tool: 'fs_unlock',
        path,
        released: !!res?.released,
        message: `Released advisory lock for ${path}`,
      })
    })
  },
}

export const fsAtomicWriteTool = {
  schema: {
    name: 'fs_atomic_write',
    description: 'Write a file atomically with pre-commit integrity verification (hash or minimum size checks). Guarantees the target is never left truncated or corrupt. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path to write.' },
        content: { type: 'string', description: 'Content to write.' },
        verify_hash: { type: 'string', description: 'Expected SHA-256 hash of content before commit.' },
        verify_min_size: { type: 'number', description: 'Minimum acceptable byte size of content.' },
        backup: { type: 'boolean', description: 'Create timestamped backup in .ai_backups before commit.' },
      },
      required: ['path', 'content'],
    },
  },
  async execute(args = {}, opts = {}) {
    const path = args.path || args.file || args.filepath || args.target_file || args.filename
    const content = args.content ?? args.text ?? ''
    const verify_hash = args.verify_hash ?? args.verifyHash ?? null
    const verify_min_size = args.verify_min_size ?? args.verifyMinSize ?? null
    const backup = Boolean(args.backup ?? false)
    if (!path) return fail('path is required')
    return guard(async () => {
      const res = await invoke('fs_atomic_write', {
        path,
        content: String(content ?? ''),
        verifyHash: verify_hash,
        verifyMinSize: verify_min_size,
        backup,
      }, opts?.ctx)
      globalFsCache.set(path, String(content ?? ''), Date.now(), null, cacheScope(opts))
      return ok({
        tool: 'fs_atomic_write',
        path,
        bytes: res?.bytes,
        created: res?.created,
        journal_id: res?.journal_id,
        hash: res?.hash,
        verified: true,
        message: `Atomically verified and committed ${path} (${res?.bytes || 0} bytes)`,
      })
    })
  },
}

export const fsPingTool = {
  schema: {
    name: 'fs_ping',
    description: 'Health check verifying read/write latency and accessibility within the current chat’s working workspace. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  async execute(_args = {}, opts = {}) {
    return guard(async () => {
      const res = await invoke('fs_ping', {}, opts?.ctx)
      return ok({
        tool: 'fs_ping',
        ok: res?.ok,
        latency_ms: res?.latencyMs,
        root: res?.root,
        total_roots: res?.totalRoots,
      })
    })
  },
}

export const fsFindFilesTool = {
  schema: {
    name: 'fs_find_files',
    description: 'Find every matching file path across the full workspace by filename, glob pattern (e.g. "**/*.jsx", "*.test.js"), or extension. No result count or default depth cap. Fast path discovery without scanning file contents. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Filename, substring, or glob pattern to search for (e.g. "*.json", "src/**/*.jsx").' },
        extension: { type: 'string', description: 'Optional file extension filter (e.g. "js", "png", "md").' },
        max_depth: { type: 'number', description: 'Optional directory depth bound. By default all directory depths are searched.' },
        include_ignored: { type: 'boolean', description: 'Whether to include node_modules, .git, and dist folders (default false).' },
      },
      required: ['pattern'],
    },
  },
  async execute(args = {}, opts = {}) {
    const pattern = args.pattern ?? args.glob ?? args.query ?? args.name ?? args.search ?? ''
    const extension = args.extension ?? args.ext ?? ''
    const rawDepth = args.max_depth ?? args.maxDepth ?? args.depth
    const requestedDepth = Number(rawDepth)
    const max_depth = rawDepth == null || !Number.isFinite(requestedDepth)
      ? Number.POSITIVE_INFINITY
      : Math.max(0, requestedDepth)
    const include_ignored = Boolean(args.include_ignored ?? args.includeIgnored ?? false)
    if (!pattern && !extension) return fail('Either pattern or extension is required')
    return guard(async () => {
      let files = []
      try {
        files = await invoke('fs_find_files', {
          pattern: pattern || '*',
          extension: extension || undefined,
          maxDepth: max_depth,
          includeIgnored: !!include_ignored,
        }, opts?.ctx)
      } catch {
        const list = await invoke('fs_list', { recursive: true, maxDepth: max_depth }, opts?.ctx).catch(() => [])
        // fs_list returns `is_dir` (snake), not `isDir` — the old filter kept
        // every directory and reported folders as matching "files".
        files = (Array.isArray(list) ? list : [])
          .filter(f => !f.is_dir && !f.isDir)
          .map(f => f.path || f.name)
      }

      const normPattern = (pattern || '').toLowerCase()
      const normExt = extension ? extension.toLowerCase().replace(/^\./, '') : ''
      const ignoredPaths = ['node_modules', '.git', 'dist', 'build', '.next', '.cache', 'coverage']

      let matched = (files || []).filter(p => {
        const pNorm = String(p).toLowerCase().replace(/\\/g, '/')
        if (!include_ignored && ignoredPaths.some(ig => pNorm.includes(`/${ig}/`) || pNorm.startsWith(`${ig}/`))) {
          return false
        }
        if (normExt && !pNorm.endsWith(`.${normExt}`)) {
          return false
        }
        if (pattern && pattern !== '*') {
          const simpleGlob = normPattern.replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*')
          try {
            const re = new RegExp(simpleGlob)
            return re.test(pNorm) || pNorm.includes(normPattern)
          } catch {
            return pNorm.includes(normPattern)
          }
        }
        return true
      })

      return ok({
        tool: 'fs_find_files',
        pattern,
        extension: extension || undefined,
        count: matched.length,
        files: matched,
      })
    })
  },
}

export const fsSearchTool = {
  schema: {
    description: 'Search file contents across every folder bound to this chat for a substring or regex. Returns every matching line with line numbers and optional surrounding context. Long lines include a focused snippet with match position metadata. Binary files are skipped. Set include_ignored=true to search ignored folders such as node_modules, .git, and dist. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Substring or regular expression to search for.' },
        glob: { type: 'string', description: 'Optional filename glob filter, e.g. "*.js".' },
        regex: { type: 'boolean', description: 'Treat query as a regex (default false).' },
        include_ignored: { type: 'boolean', description: 'Search normally ignored folders such as node_modules, .git, and dist (default false).' },
        case_sensitive: { type: 'boolean', description: 'Match case sensitively (default false).' },
        context_lines: { type: 'number', description: 'Surrounding before/after lines of code to include with each match (default 0).' },
      },
      required: ['query'],
    },
  },
  async execute(args = {}, opts = {}) {
    const query = args.query ?? args.search ?? args.term ?? args.pattern ?? args.q ?? args.find ?? ''
    const glob = args.glob ?? args.filter ?? args.include ?? ''
    const regex = Boolean(args.regex ?? args.is_regex ?? args.isRegex ?? false)
    const case_sensitive = Boolean(args.case_sensitive ?? args.caseSensitive ?? false)
    const context_lines = Number(args.context_lines ?? args.contextLines ?? args.surround ?? 0) || 0
    const include_ignored = Boolean(args.include_ignored ?? args.includeIgnored ?? false)
    if (!query) return fail('query is required')
    return guard(async () => {
      const result = await invoke('fs_search', {
        query,
        glob,
        regex,
        caseSensitive: case_sensitive,
        contextLines: context_lines,
        includeIgnored: include_ignored,
      }, opts?.ctx)
      const matches = Array.isArray(result) ? result : (result?.results || [])
      return ok({
        tool: 'fs_search',
        query,
        count: matches.length,
        matches,
        ...(result?.pattern_rejected ? { pattern_rejected: true, note: result.note } : {}),
      })
    })
  },
}

export const fsDeleteTool = {
  schema: {
    description:
      'Delete a file or directory inside this chat’s folders. ' +
      'Set recursive=true to remove a non-empty directory tree. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path to the file or directory to delete.' },
        recursive: { type: 'boolean', description: 'Delete directory and all its contents (default false).' },
      },
      required: ['path'],
    },
  },
  async execute(args = {}, opts = {}) {
    const path = args.path || args.file || args.filepath || args.target || args.filename
    const recursive = Boolean(args.recursive ?? args.Recursive ?? false)
    if (!path) return fail('path is required')
    return guard(async () => {
      await invoke('fs_delete', { path, recursive }, opts?.ctx)
      globalFsCache.invalidate(path)
      return ok({ tool: 'fs_delete', path, message: `Deleted ${path}` })
    })
  },
}

export const fsMkdirTool = {
  schema: {
    description: 'Create a directory (and any missing parent directories) inside this chat’s folders. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path of the directory to create.' },
      },
      required: ['path'],
    },
  },
  async execute(args = {}, opts = {}) {
    const path = args.path || args.dir || args.directory || args.folder || args.path_to_create
    if (!path) return fail('path is required')
    return guard(async () => {
      await invoke('fs_mkdir', { path }, opts?.ctx)
      return ok({ tool: 'fs_mkdir', path, message: `Created directory ${path}` })
    })
  },
}

export const fsMoveTool = {
  schema: {
    description: 'Move or rename a file or directory inside this chat’s folders. Both src and dest must resolve inside them. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        src: { type: 'string', description: 'Relative path of the source file or directory.' },
        dest: { type: 'string', description: 'Relative destination path (including new name if renaming).' },
      },
      required: ['src', 'dest'],
    },
  },
  async execute(args = {}, opts = {}) {
    const src = args.src || args.source || args.from || args.old_path || args.oldPath
    const dest = args.dest || args.destination || args.to || args.new_path || args.newPath
    if (!src || !dest) return fail('src and dest are required')
    return guard(async () => {
      await invoke('fs_move', { src, dest }, opts?.ctx)
      globalFsCache.invalidate(src)
      globalFsCache.invalidate(dest)
      return ok({ tool: 'fs_move', src, dest, message: `Moved ${src} → ${dest}` })
    })
  },
}

export const fsReplaceContentTool = {
  schema: {
    name: 'fs_replace_content',
    description: 'Replace a single contiguous block of text in an existing file. Ensures exact matching and safe line replacement. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative or absolute path of file to edit.' },
        target_content: { type: 'string', description: 'Exact string to be replaced.' },
        replacement_content: { type: 'string', description: 'New string to replace target_content with.' },
        allow_multiple: { type: 'boolean', description: 'Replace all occurrences if true (default false).' },
        start_line: { type: 'integer', description: 'Optional 1-based start line to constrain search window.' },
        end_line: { type: 'integer', description: 'Optional 1-based end line to constrain search window.' },
      },
      required: ['path', 'target_content', 'replacement_content'],
    },
  },
  async execute({ path, target_content, replacement_content, allow_multiple = false, start_line = 0, end_line = 0 } = {}, opts = {}) {
    if (!path || target_content == null || replacement_content == null) {
      return fail('path, target_content, and replacement_content are required')
    }
    if (target_content === '') return fail('target_content must be a non-empty string.')
    return guard(async () => {
      // Was: fs_read(maxBytes 5MB) -> replace in memory -> fs_write. On a file
      // larger than the cap that wrote the TRUNCATED text back and deleted the
      // remainder of the user's file. It goes through the fs_edit handler now,
      // which never materialises the whole file in the renderer, preserves the
      // encoding and line endings, and writes atomically.
      const r = await invoke('fs_edit', {
        path,
        oldString: target_content,
        newString: replacement_content,
        replaceAll: !!allow_multiple,
        startLine: start_line || 0,
        endLine: end_line || 0,
      }, opts?.ctx)
      const replaced = typeof r === 'number' ? r : (r?.replaced ?? 0)
      return ok({
        tool: 'fs_replace_content',
        path,
        replaced: replaced > 0,
        replacements: replaced,
        added_lines: r?.added_lines,
        removed_lines: r?.removed_lines,
        journal_id: r?.journal_id,
        hash: r?.hash,
        message: `Successfully modified ${path} (${replaced} replacement${replaced === 1 ? '' : 's'})`,
      })
    })
  },
}

export const fsMultiReplaceTool = {
  schema: {
    name: 'fs_multi_replace',
    description: 'Perform multiple non-contiguous block replacements across a file in a single atomic transaction. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path of file to modify.' },
        chunks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              target: { type: 'string', description: 'Exact text segment to replace.' },
              replacement: { type: 'string', description: 'New replacement text.' },
              start_line: { type: 'integer', description: 'Optional 1-based start line.' },
              end_line: { type: 'integer', description: 'Optional 1-based end line.' },
            },
            required: ['target', 'replacement'],
          },
          description: 'Array of { target, replacement, start_line, end_line } replacement chunks.',
        },
      },
      required: ['path', 'chunks'],
    },
  },
  async execute({ path, chunks = [] } = {}, opts = {}) {
    if (!path || !Array.isArray(chunks) || !chunks.length) {
      return fail('path and non-empty chunks array are required')
    }
    return guard(async () => {
      // The description promised "a single atomic transaction" while doing
      // fs_read(5MB cap) -> replace -> fs_write, which on a larger file wrote
      // back the truncated head. fs_multi_edit applies every chunk in the main
      // process and writes ONCE, or fails having touched nothing.
      const r = await invoke('fs_multi_edit', {
        path,
        edits: chunks.map(c => ({
          oldString: c.target,
          newString: c.replacement,
          startLine: c.start_line || 0,
          endLine: c.end_line || 0,
        })),
      }, opts?.ctx)
      const appliedCount = r?.edits?.length ?? 0
      return ok({
        tool: 'fs_multi_replace',
        path,
        appliedChunks: appliedCount,
        replacements: r?.replaced ?? appliedCount,
        added_lines: r?.added_lines,
        removed_lines: r?.removed_lines,
        journal_id: r?.journal_id,
        hash: r?.hash,
        message: `Successfully applied ${appliedCount} edits to ${path}`,
      })
    })
  },
}

export const fsBatchReplaceTool = {
  schema: {
    name: 'fs_batch_replace',
    description: 'Perform atomic search and replace across multiple files in the workspace in a single turn. Automatically records snapshots for 1-click rollback. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        changes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Target file path.' },
              search: { type: 'string', description: 'Exact string or pattern to find.' },
              replace: { type: 'string', description: 'Replacement string.' },
              allow_multiple: { type: 'boolean', description: 'Replace all occurrences in this file (default false).' },
            },
            required: ['path', 'search', 'replace'],
          },
          description: 'Array of { path, search, replace, allow_multiple } file modification items.',
        },
        dry_run: { type: 'boolean', description: 'Preview all changes without writing to disk.' },
      },
      required: ['changes'],
    },
  },
  async execute({ changes = [], dry_run = false } = {}, opts = {}) {
    if (!Array.isArray(changes) || !changes.length) {
      return fail('changes array with at least one item is required')
    }
    return guard(async () => {
      try {
        const res = await invoke('fs_batch_edit', { changes, dryRun: !!dry_run }, opts?.ctx)
        if (res && Array.isArray(res.results)) {
          if (!dry_run) {
            for (const r of res.results) {
              if (r?.success && r.path) globalFsCache.invalidate(r.path)
            }
          }
          return ok({
            tool: 'fs_batch_replace',
            total_files: res.total_files,
            files_modified: res.files_modified,
            total_replacements: res.total_replacements,
            dry_run: !!dry_run,
            results: res.results,
          })
        }
      } catch (e) {
        if (!/Unknown command/i.test(String(e?.message || e))) throw e
      }

      const results = []
      let totalReplaced = 0

      for (const item of changes) {
        const filePath = item.path || item.file
        const searchStr = item.search ?? item.old ?? item.old_string
        const replaceStr = item.replace ?? item.new ?? item.new_string
        const allowMultiple = !!(item.allow_multiple ?? item.replaceAll ?? item.all)

        if (!filePath || searchStr == null || replaceStr == null) {
          results.push({ path: filePath, success: false, error: 'path, search, and replace are required' })
          continue
        }

        const editRes = await fsEditTool.execute({
          path: filePath,
          old_string: searchStr,
          new_string: replaceStr,
          replace_all: allowMultiple,
          dry_run,
        }, opts)

        if (editRes.success) {
          totalReplaced += (editRes.replaced ?? 1)
          results.push({
            path: filePath,
            success: true,
            replaced: editRes.replaced ?? 1,
            added_lines: editRes.added_lines,
            removed_lines: editRes.removed_lines,
            journal_id: editRes.journal_id,
            syntax_warning: editRes.warning,
          })
        } else {
          results.push({
            path: filePath,
            success: false,
            error: editRes.error,
          })
        }
      }

      const succeeded = results.filter(r => r.success).length
      return ok({
        tool: 'fs_batch_replace',
        total_files: changes.length,
        files_modified: succeeded,
        total_replacements: totalReplaced,
        dry_run: !!dry_run,
        results,
        message: `Batch refactored ${succeeded}/${changes.length} file(s) with ${totalReplaced} total replacement(s).`,
      })
    })
  },
}

export const fsFileInfoTool = {
  schema: {
    name: 'fs_file_info',
    description: 'Inspect detailed metadata, file size, line counts, extension, and integrity stats for a file. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path of file to inspect.' },
      },
      required: ['path'],
    },
  },
  async execute({ path } = {}, opts = {}) {
    if (!path) return fail('path is required')
    return guard(async () => {
      // Reading up to 5MB of a file to report its size was absurd, and it
      // reported CHARACTERS as bytes. One stat() answers the metadata; the
      // text-only counts come from a read that is honest about truncation.
      const st = await invoke('fs_stat', { path }, opts?.ctx)
      const ext = path.includes('.') ? path.split('.').pop().toLowerCase() : ''
      if (st.is_dir) {
        return ok({ tool: 'fs_file_info', path, is_dir: true, bytes: st.size, mtimeMs: st.mtimeMs, mode: st.mode })
      }
      const res = await invoke('fs_read', { path }, opts?.ctx)
      const text = typeof res === 'string' ? res : (res?.content || '')
      return ok({
        tool: 'fs_file_info',
        path,
        extension: ext,
        bytes: st.size,
        mtimeMs: st.mtimeMs,
        mode: st.mode,
        readonly: st.readonly,
        binary: res?.binary || false,
        encoding: res?.encoding,
        eol: res?.eol,
        linesCount: res?.lines ?? text.split('\n').length,
        wordsCount: res?.truncated ? undefined : text.split(/\s+/).filter(Boolean).length,
        truncated: res?.truncated || false,
        isEmpty: st.size === 0,
      })
    })
  },
}

export const fsBatchWriteTool = {
  schema: {
    name: 'fs_batch_write',
    description: 'Create or overwrite multiple files across workspace in a single round-trip. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Relative path of file.' },
              content: { type: 'string', description: 'Full UTF-8 content to write.' },
            },
            required: ['path', 'content'],
          },
          description: 'Array of files to write ({ path, content }).',
        },
      },
      required: ['files'],
    },
  },
  async execute(args = {}, opts = {}) {
    const rawFiles = args.files || args.writes || args.items || []
    const files = Array.isArray(rawFiles) ? rawFiles : []
    if (!files.length) return fail('files array is required and must not be empty')
    return guard(async () => {
      try {
        const res = await invoke('fs_batch_write', { files }, opts?.ctx)
        if (res && Array.isArray(res.written)) {
          for (const w of res.written) {
            if (w?.path) {
              globalFsCache.invalidate(w.path)
              globalWorkspaceTrie.insert(w.path)
            }
          }
          const failed = Array.isArray(res.failed) ? res.failed : []
          return {
            success: failed.length === 0,
            tool: 'fs_batch_write',
            count: res.written.length,
            written: res.written,
            failed,
            partial: failed.length > 0 && res.written.length > 0,
            error: failed.length
              ? `${failed.length} of ${files.length} file${files.length === 1 ? '' : 's'} could not be written: `
                + failed.map(f => `${f.path} (${f.error})`).join('; ')
              : undefined,
          }
        }
      } catch (e) {
        if (!/Unknown command/i.test(String(e?.message || e))) throw e
      }

      const written = []
      const failed = []
      for (const f of files) {
        const filePath = f?.path || f?.file || f?.filepath || f?.target_file
        const content = f?.content ?? f?.text ?? f?.code ?? f?.data ?? ''
        if (!filePath) { failed.push({ path: null, error: 'entry has no path' }); continue }
        try {
          const r = await invoke('fs_write', { path: filePath, content: String(content) }, opts?.ctx)
          globalFsCache.invalidate(filePath)
          globalWorkspaceTrie.insert(filePath)
          written.push({
            path: filePath,
            bytes: (r && typeof r === 'object' ? r.bytes : null) ?? String(content).length,
            created: r?.created,
            added_lines: r?.added_lines,
            removed_lines: r?.removed_lines,
            journal_id: r?.journal_id,
            hash: r?.hash,
          })
        } catch (e) {
          failed.push({ path: filePath, error: e?.message || String(e) })
        }
      }
      return {
        success: failed.length === 0,
        tool: 'fs_batch_write',
        count: written.length,
        written,
        failed,
        partial: failed.length > 0 && written.length > 0,
        error: failed.length
          ? `${failed.length} of ${files.length} file${files.length === 1 ? '' : 's'} could not be written: `
            + failed.map(f => `${f.path} (${f.error})`).join('; ')
          : undefined,
      }
    })
  },
}

export const fsGitTool = {
  schema: {
    description:
      'Perform Git version control operations on this chat’s primary workspace folder. ' +
      'Supports status, diff, log, stage, unstage, and commit. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'diff', 'log', 'stage', 'unstage', 'commit', 'file_history'],
          description: 'The Git operation to perform.',
        },
        path: { type: 'string', description: 'File path to target for diff or file history.' },
        paths: { type: 'array', items: { type: 'string' }, description: 'Array of file paths to stage or unstage.' },
        message: { type: 'string', description: 'Commit message for action="commit".' },
        staged: { type: 'boolean', description: 'Show staged diffs instead of working tree diffs.' },
        limit: { type: 'number', description: 'Max log entries to return (default 20).' },
      },
      required: ['action'],
    },
  },
  async execute({ action = 'status', path = null, paths = [], message = '', staged = false, limit = 20 } = {}, opts = {}) {
    return guard(async () => {
      const act = String(action || 'status').toLowerCase().trim()
      if (act === 'status') {
        const res = await invoke('git_status', {}, opts?.ctx)
        return ok({ tool: 'fs_git', action: 'status', ...res })
      }
      if (act === 'diff') {
        const res = await invoke('git_diff', { staged, path }, opts?.ctx)
        return ok({ tool: 'fs_git', action: 'diff', staged, path, ...res })
      }
      if (act === 'log') {
        const res = await invoke('git_log', { limit }, opts?.ctx)
        return ok({ tool: 'fs_git', action: 'log', limit, ...res })
      }
      if (act === 'file_history') {
        if (!path) return fail('path is required for file_history')
        const res = await invoke('git_file_history', { path, limit }, opts?.ctx)
        return ok({ tool: 'fs_git', action: 'file_history', path, ...res })
      }
      if (act === 'stage') {
        const targetPaths = Array.isArray(paths) && paths.length > 0 ? paths : (path ? [path] : ['.'])
        const res = await invoke('git_write', { op: 'stage', paths: targetPaths }, opts?.ctx)
        return ok({ tool: 'fs_git', action: 'stage', paths: targetPaths, ...res })
      }
      if (act === 'unstage') {
        const targetPaths = Array.isArray(paths) && paths.length > 0 ? paths : (path ? [path] : ['.'])
        const res = await invoke('git_write', { op: 'unstage', paths: targetPaths }, opts?.ctx)
        return ok({ tool: 'fs_git', action: 'unstage', paths: targetPaths, ...res })
      }
      if (act === 'commit') {
        if (!message) return fail('message is required for commit')
        const res = await invoke('git_write', { op: 'commit', message }, opts?.ctx)
        return ok({ tool: 'fs_git', action: 'commit', message, ...res })
      }
      return fail(`Unknown git action: ${action}. Valid actions: status, diff, log, stage, unstage, commit, file_history`)
    })
  },
}

export const fsSearchReplaceTool = {
  schema: {
    name: 'fs_search_replace',
    description: 'Search and replace text or regex across all matching files in the workspace in a single atomic parallel call. Records undo snapshots. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Exact string or regular expression pattern to match.' },
        replace: { type: 'string', description: 'Replacement string (supports $1/$& capture groups when regex=true).' },
        glob: { type: 'string', description: 'Optional filename glob filter (e.g. "*.js", "*.ts").' },
        regex: { type: 'boolean', description: 'Treat query as a regular expression (default false).' },
        max_files: { type: 'number', description: 'Maximum matched files to modify (default 200).' },
        dry_run: { type: 'boolean', description: 'Preview diffs without writing to disk.' },
      },
      required: ['query', 'replace'],
    },
  },
  async execute(args = {}, opts = {}) {
    const query = args.query ?? args.search ?? args.pattern
    const replace = args.replace ?? args.new_string ?? ''
    if (!query || replace == null) return fail('query and replace are required')
    return guard(async () => {
      const res = await invoke('fs_search_replace', {
        query: String(query),
        replace: String(replace),
        glob: args.glob || '',
        regex: !!args.regex,
        maxFiles: Number(args.max_files ?? args.maxFiles ?? 200) || 200,
        dryRun: !!(args.dry_run ?? args.dryRun),
      }, opts?.ctx)
      if (!args.dry_run && !args.dryRun && Array.isArray(res?.results)) {
        for (const r of res.results) {
          if (r?.success && r.path) globalFsCache.invalidate(r.path)
        }
      }
      return ok({ tool: 'fs_search_replace', ...res })
    })
  },
}

export function stripAnsi(str = '') {
  return typeof str === 'string'
    ? str.replace(/[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g, '')
    : ''
}

// NOTE: terminal_exec used to live here — a second, near-identical shell tool
// competing with terminal_run for the same job and the same IPC bridge. Its
// extras (a non-interactive env, ANSI stripping, a duration) are folded into
// terminalRun.js, and `terminal_exec` survives only as an alias in the registry.
// Nothing is re-exported from here: terminalRun.js imports stripAnsi from this
// file, so an export back the other way would make the two modules circular.

