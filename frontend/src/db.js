import Dexie from 'dexie'
import { lineDiff, summarizeDiff } from './diffPreview.js'

export const db = new Dexie('YogatikDB')
db.version(1).stores({
  conversations: '++id, title, updatedAt',
  messages: '++id, conversationId, role, createdAt',
  settings: 'key',
})
// v2: documents for retrieval + compound index so message loads use an index
// instead of scanning and sorting in memory.
db.version(2).stores({
  conversations: '++id, title, updatedAt',
  messages: '++id, conversationId, role, createdAt, [conversationId+createdAt]',
  settings: 'key',
  documents: '++id, name, createdAt',
})
// v3: projects group conversations and documents, each with its own persona
// and tool selection.
db.version(3).stores({
  conversations: '++id, title, updatedAt, projectId',
  messages: '++id, conversationId, role, createdAt, [conversationId+createdAt]',
  settings: 'key',
  documents: '++id, name, createdAt, projectId',
  projects: '++id, name, createdAt',
})
// v4: rendered media (video/audio blobs). A blob: URL dies on reload, so the
// bytes themselves have to live somewhere or the video the user just made is
// gone the moment they refresh.
db.version(4).stores({
  conversations: '++id, title, updatedAt, projectId',
  messages: '++id, conversationId, role, createdAt, [conversationId+createdAt]',
  settings: 'key',
  documents: '++id, name, createdAt, projectId',
  projects: '++id, name, createdAt',
  media: '++id, createdAt',
})
// v5: structured, four-store memory (episodic/semantic/procedural/emotional).
// The flat `user_memory` settings blob stays put; this table is the richer,
// salience-ranked companion memory (see memory4.js). `store` is indexed so a
// single kind can be listed/decayed without scanning everything.
db.version(5).stores({
  conversations: '++id, title, updatedAt, projectId',
  messages: '++id, conversationId, role, createdAt, [conversationId+createdAt]',
  settings: 'key',
  documents: '++id, name, createdAt, projectId',
  projects: '++id, name, createdAt',
  media: '++id, createdAt',
  memories: '++id, store, at',
})
// v6: local agent execution traces & step replay
db.version(6).stores({
  conversations: '++id, title, updatedAt, projectId',
  messages: '++id, conversationId, role, createdAt, [conversationId+createdAt]',
  settings: 'key',
  documents: '++id, name, createdAt, projectId',
  projects: '++id, name, createdAt',
  media: '++id, createdAt',
  memories: '++id, store, at',
  traces: '++id, conversationId, tool, createdAt, [conversationId+createdAt]',
})
// v7: Yogatik private on-device search engine & crawled pages index
db.version(7).stores({
  conversations: '++id, title, updatedAt, projectId',
  messages: '++id, conversationId, role, createdAt, [conversationId+createdAt]',
  settings: 'key',
  documents: '++id, name, createdAt, projectId',
  projects: '++id, name, createdAt',
  media: '++id, createdAt',
  memories: '++id, store, at',
  traces: '++id, conversationId, tool, createdAt, [conversationId+createdAt]',
  indexed_pages: '++id, url, domain, title, createdAt, [domain+createdAt]',
})
// v8: hash index on documents so dedupe lookups use an index instead of a
// full-table scan (documents hold megabytes of extracted text).
db.version(8).stores({
  conversations: '++id, title, updatedAt, projectId',
  messages: '++id, conversationId, role, createdAt, [conversationId+createdAt]',
  settings: 'key',
  documents: '++id, name, createdAt, projectId, hash',
  projects: '++id, name, createdAt',
  media: '++id, createdAt',
  memories: '++id, store, at',
  traces: '++id, conversationId, tool, createdAt, [conversationId+createdAt]',
  indexed_pages: '++id, url, domain, title, createdAt, [domain+createdAt]',
})
// v9: artifact version history (Artifacts v2). Regenerating or restoring an
// artifact body archives the body it replaces instead of destroying it, so the
// canvas can list, view, diff and restore past versions. `artifactKey` groups
// the versions of one artifact (title+language); `createdAt` orders the strip.
db.version(9).stores({
  conversations: '++id, title, updatedAt, projectId',
  messages: '++id, conversationId, role, createdAt, [conversationId+createdAt]',
  settings: 'key',
  documents: '++id, name, createdAt, projectId, hash',
  projects: '++id, name, createdAt',
  media: '++id, createdAt',
  memories: '++id, store, at',
  traces: '++id, conversationId, tool, createdAt, [conversationId+createdAt]',
  indexed_pages: '++id, url, domain, title, createdAt, [domain+createdAt]',
  artifact_versions: '++id, artifactKey, createdAt',
})
// v10: live call recordings (turn-by-turn + tool events + ≤12 aHash-gated
// camera thumbnails, all on-device ONLY). `conversationId` is indexed because a
// rehearsal for a given chat should be reachable from where the work happened;
// `startedAt` orders the recordings list. Rows can carry no conversation at all
// (a Live call does not always belong to a chat), which the schema tolerates.
db.version(10).stores({
  conversations: '++id, title, updatedAt, projectId',
  messages: '++id, conversationId, role, createdAt, [conversationId+createdAt]',
  settings: 'key',
  documents: '++id, name, createdAt, projectId, hash',
  projects: '++id, name, createdAt',
  media: '++id, createdAt',
  memories: '++id, store, at',
  traces: '++id, conversationId, tool, createdAt, [conversationId+createdAt]',
  indexed_pages: '++id, url, domain, title, createdAt, [domain+createdAt]',
  artifact_versions: '++id, artifactKey, createdAt',
  live_recordings: '++id, conversationId, startedAt',
})
// v11: retained animation parts survive regular media cleanup. The compound
// index lets eviction find old unretained keys without reading large Blob rows.
db.version(11).stores({
  conversations: '++id, title, updatedAt, projectId',
  messages: '++id, conversationId, role, createdAt, [conversationId+createdAt]',
  settings: 'key',
  documents: '++id, name, createdAt, projectId, hash',
  projects: '++id, name, createdAt',
  media: '++id, createdAt, retained, [retained+createdAt]',
  memories: '++id, store, at',
  traces: '++id, conversationId, tool, createdAt, [conversationId+createdAt]',
  indexed_pages: '++id, url, domain, title, createdAt, [domain+createdAt]',
  artifact_versions: '++id, artifactKey, createdAt',
  live_recordings: '++id, conversationId, startedAt',
}).upgrade(tx => tx.table('media').toCollection().modify(row => {
  row.retained = row.meta?.retained ? 1 : 0
}))
// v12: index retained animation parts by project fingerprint and ordinal so a
// stopped render can recover completed segments without scanning Blob records.
db.version(12).stores({
  conversations: '++id, title, updatedAt, projectId',
  messages: '++id, conversationId, role, createdAt, [conversationId+createdAt]',
  settings: 'key',
  documents: '++id, name, createdAt, projectId, hash',
  projects: '++id, name, createdAt',
  media: '++id, createdAt, retained, [retained+createdAt], [projectFingerprint+partNumber]',
  memories: '++id, store, at',
  traces: '++id, conversationId, tool, createdAt, [conversationId+createdAt]',
  indexed_pages: '++id, url, domain, title, createdAt, [domain+createdAt]',
  artifact_versions: '++id, artifactKey, createdAt',
  live_recordings: '++id, conversationId, startedAt',
})

// A backgrounded/hidden tab (mobile especially) can have IndexedDB closed out
// from under us; the next Dexie call throws DatabaseClosedError / InvalidStateError
// ("Database is closing"). At startup this surfaced as a bogus "sign-in failed"
// modal. isDbClosedError lets callers treat it as transient; reopen + retry once.
export function isDbClosedError(e) {
  const s = `${e?.name || ''} ${e?.message || e || ''}`
  return /DatabaseClosed|Database is closing|connection is closing|InvalidStateError/i.test(s)
}
async function withReopen(fn) {
  try { return await fn() }
  catch (e) {
    if (!isDbClosedError(e)) throw e
    try { if (!db.isOpen()) await db.open() } catch {}
    return await fn()
  }
}
// Re-open as soon as the tab is visible again so the first post-resume op succeeds.
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !db.isOpen()) db.open().catch(() => {})
  })
}

// ─── Media (rendered video) ───
const MEDIA_KEEP = 10          // newest disposable outputs; retained projects are exempt

export async function saveMedia({ blob, mime, filename, meta = {} }) {
  const retained = meta.retained ? 1 : 0
  const resolvedMime = mime || blob?.type || 'application/octet-stream'
  let storagePath = null
  // Keep IndexedDB as the in-app preview/cache, while also placing a durable
  // copy in Yogatik's local generated-media folder (or G:\\Animation fallback).
  // Browser/mobile builds have no Electron bridge and continue using IndexedDB.
  try {
    const bridge = globalThis.window?.__YOGATIK_MEDIA__
    if (bridge?.saveGeneratedMedia && blob?.arrayBuffer) {
      const bytes = new Uint8Array(await blob.arrayBuffer())
      const result = await bridge.saveGeneratedMedia({ bytes, mime: resolvedMime, filename })
      if (result?.success) storagePath = result.path
    }
  } catch { /* durable disk copy is best effort; preserve the normal DB path */ }
  const id = await db.media.add({
    blob, mime: resolvedMime, filename, meta: storagePath ? { ...meta, storagePath } : meta, retained,
    ...(meta.projectFingerprint && Number.isInteger(meta.partNumber)
      ? { projectFingerprint: meta.projectFingerprint, partNumber: meta.partNumber }
      : {}),
    createdAt: Date.now(),
  })
  // Videos are megabytes. Without a cap, IndexedDB fills up and every later
  // write starts failing with QuotaExceededError.
  // Keys-only query: never load blob payloads into memory just to compute
  // which old renders to evict.
  const disposable = db.media.where('retained').equals(0)
  const count = await disposable.count()
  if (count > MEDIA_KEEP) {
    const toDelete = await db.media
      .where('[retained+createdAt]')
      .between([0, Dexie.minKey], [0, Dexie.maxKey])
      .limit(count - MEDIA_KEEP)
      .primaryKeys()
    if (toDelete.length > 0) await db.media.bulkDelete(toDelete)
  }
  return id
}

export async function getMedia(id) {
  return db.media.get(Number(id))
}

export async function getRetainedAnimationPart(projectFingerprint, partNumber) {
  if (!projectFingerprint || !Number.isInteger(partNumber)) return null
  return db.media.where('[projectFingerprint+partNumber]').equals([projectFingerprint, partNumber]).first()
}

export async function deleteMedia(id) {
  return db.media.delete(Number(id))
}

// ─── Live recordings (call recap + ≤12 camera thumbnails, [live-recording]) ───
// Same discipline as media: rows are megabyte-ish (frames), so the cap is
// mandatory and eviction is keys-only — blobs are never read just to evict.
const RECORDING_KEEP = 20        // newest N calls kept; older recordings are disposable

export async function saveLiveRecording(rec) {
  if (!rec || !Array.isArray(rec.turns)) return null
  try {
    return await withReopen(async () => {
      const id = await db.live_recordings.add({ ...rec, createdAt: rec.createdAt || Date.now() })
      const count = await db.live_recordings.count()
      if (count > RECORDING_KEEP) {
        // orderBy('startedAt') + primaryKeys(): the index gives the OLDEST rows'
        // primary keys without loading any frame data into memory.
        const toDelete = await db.live_recordings
          .orderBy('startedAt').limit(count - RECORDING_KEEP).primaryKeys()
        if (toDelete.length > 0) await db.live_recordings.bulkDelete(toDelete)
      }
      return id
    })
  } catch { return null }   // a recording must never break ending a call
}

/** Newest first. `conversationId === undefined` → every recording, else scoped. */
export async function getLiveRecordings(limit = 20, conversationId = undefined) {
  try {
    return await withReopen(async () => {
      const rows = await db.live_recordings
        .orderBy('startedAt').reverse().limit(limit).toArray()
      if (conversationId === undefined) return rows
      return rows.filter(r => (r.conversationId ?? null) === (conversationId ?? null))
    })
  } catch { return [] }
}

export async function getLiveRecording(id) {
  if (id == null) return null
  try {
    return await withReopen(() => db.live_recordings.get(Number(id)))
  } catch { return null }
}

export async function deleteLiveRecording(id) {
  try {
    return await withReopen(() => db.live_recordings.delete(Number(id)))
  } catch {}   // deleting history the row may already be gone — never a user-facing error
}

// ─── Agent Traces & Replay Log (Only tracking failures) ───
export async function logAgentTrace(trace = {}) {
  // Only persist failed/errored tool traces
  if (trace.status !== 'error' && !trace.error) return null
  try {
    return await withReopen(() => db.traces.add({
      ...trace,
      createdAt: trace.createdAt || Date.now(),
    }))
  } catch { return null }
}

export async function getAgentTraces(conversationId, limit = 50) {
  try {
    if (!conversationId) return []
    return await withReopen(() =>
      db.traces.where('conversationId').equals(conversationId).reverse().limit(limit).toArray()
    )
  } catch { return [] }
}

// ─── Settings (API keys, provider, theme, etc.) ───
// Provider API keys (`apikey_*`) are transparently sealed by the desktop OS key
// vault (safeStorage) at rest. Off-desktop / in tests the helpers pass the value
// through unchanged, and legacy plaintext + cloud-synced keys keep working.
const isApiKeySetting = (key) => typeof key === 'string' && key.startsWith('apikey_')

// L1-SMC: Ultra-low-latency in-memory cache for settings.
// Avoids 5-25ms IndexedDB transaction overhead per key on every chat/tool turn.
const _settingsCache = new Map()

export function _clearSettingsCache() {
  _settingsCache.clear()
}

export async function getSetting(key, fallback = null) {
  if (_settingsCache.has(key)) {
    let cached = _settingsCache.get(key)
    // If cache accidentally received a sealed key, decrypt it on the fly
    if (isApiKeySetting(key) && typeof cached === 'string' && cached.startsWith('kc.v1:')) {
      try {
        const { openKey } = await import('./desktopKeychain.js')
        const opened = await openKey(cached)
        cached = opened != null ? opened : fallback
        _settingsCache.set(key, cached)
      } catch {
        cached = fallback
      }
    }
    return (cached != null) ? cached : fallback
  }
  const row = await withReopen(() => db.settings.get(key))
  // A row holding null must still yield the fallback: `getSetting(k, '')`
  // returning null put null into controlled inputs. false/0 are kept.
  let value = row && row.value != null ? row.value : fallback
  if (isApiKeySetting(key) && typeof value === 'string' && value) {
    try {
      const { openKey } = await import('./desktopKeychain.js')
      const opened = await openKey(value)
      value = opened == null ? fallback : opened
    } catch { /* keychain unavailable */ }
  }
  _settingsCache.set(key, value)
  return value
}

export async function setSetting(key, value) {
  let toStore = value
  if (isApiKeySetting(key) && typeof value === 'string' && value && !value.startsWith('kc.v1:')) {
    try {
      const { sealKey } = await import('./desktopKeychain.js')
      toStore = await sealKey(value)
    } catch { /* store plaintext if the vault helper is unavailable */ }
  }
  await withReopen(() => db.settings.put({ key, value: toStore }))
  // Cache only after a successful write: if the put fails the cache must keep
  // serving the last value that actually persisted — not one that silently didn't.
  _settingsCache.set(key, value)
}

export async function getAllSettings() {
  const rows = await withReopen(() => db.settings.toArray())
  const obj = {}
  let openKeyFn = v => v
  try {
    const mod = await import('./desktopKeychain.js')
    if (mod?.openKey) openKeyFn = mod.openKey
  } catch {}

  await Promise.all(rows.map(async (r) => {
    let val = r.value
    if (isApiKeySetting(r.key) && typeof val === 'string' && val && val.startsWith('kc.v1:')) {
      try {
        const opened = await openKeyFn(val)
        val = opened != null ? opened : null
      } catch {
        val = null
      }
    }
    obj[r.key] = val
    _settingsCache.set(r.key, val)
  }))
  return obj
}

db.getSetting = getSetting
db.setSetting = setSetting
db.getAllSettings = getAllSettings

// Eager background priming of settings cache on startup
if (typeof window !== 'undefined' || typeof globalThis !== 'undefined') {
  getAllSettings().catch(() => {})
}

// ─── Artifact version history (Artifacts v2) ───
// Regenerating an artifact must never erase what it replaced: the previous
// body is archived in `artifact_versions` first, and restores APPEND instead of
// rewinding, so history is strictly non-destructive. The per-key cap works the
// same way as media's (videos keep 10) — heavy iteration must not grow
// IndexedDB without bound.
const ARTIFACT_VERSION_KEEP = 30

/**
 * Archive one artifact body. Returns the row id, or null when the call was a
 * no-op (empty body) or churn (identical to the latest stored body for the
 * same key). The ±lines badge is frozen at save time — recomputing it later
 * would need both neighbours on the strip for every chip.
 */
export async function saveArtifactVersion({ artifactKey, title = null, language = null, code, note = null }) {
  const key = String(artifactKey || 'artifact')
  const body = String(code ?? '')
  if (!body) return null
  try {
    return await withReopen(async () => {
      // Identical re-save must not fill the strip with lookalike chips.
      const latest = await db.artifact_versions
        .where('artifactKey').equals(key).reverse().first()
      if (latest && latest.code === body) return latest.id

      const rows = lineDiff(latest ? latest.code : '', body)
      const { added, removed } = summarizeDiff(rows)
      const id = await db.artifact_versions.add({
        artifactKey: key, title, language, code: body, note,
        lineCount: body.split('\n').length,
        charCount: body.length,
        added, removed,
        createdAt: Date.now(),
      })
      // Evict the OLDEST rows for this key (index order = id ascending within
      // one key), keys-only so large bodies are never pulled just to evict.
      const count = await db.artifact_versions.where('artifactKey').equals(key).count()
      if (count > ARTIFACT_VERSION_KEEP) {
        const toDelete = await db.artifact_versions
          .where('artifactKey').equals(key).limit(count - ARTIFACT_VERSION_KEEP).primaryKeys()
        if (toDelete.length > 0) await db.artifact_versions.bulkDelete(toDelete)
      }
      return id
    })
  } catch { return null }   // history is best-effort; the canvas must keep working
}

/** Versions of one artifact, oldest → newest (id ascending). */
export async function getArtifactVersions(artifactKey, limit = 50) {
  if (!artifactKey) return []
  try {
    return await withReopen(() =>
      db.artifact_versions
        .where('artifactKey').equals(String(artifactKey))
        .limit(limit)
        .toArray())
  } catch { return [] }
}

export async function getArtifactVersion(id) {
  return withReopen(() => db.artifact_versions.get(Number(id)))
}

export async function clearArtifactVersions(artifactKey) {
  return withReopen(() =>
    artifactKey
      ? db.artifact_versions.where('artifactKey').equals(String(artifactKey)).delete()
      : db.artifact_versions.clear())
}

// ─── Artifact pin ───
// A pinned artifact should not vanish when the user switches panels/chats and
// comes back. Persisted per-conversation via settings; conversation-less
// contexts (e.g. arena snippets) fall back to a module-local ref.
let _pinnedArtifactKey = null

export async function getArtifactPinned(conversationId, artifactKey = null) {
  if (conversationId != null) {
    try {
      return !!(await getSetting(`artifact_pinned_${conversationId}`, false))
    } catch { /* fall through to the in-memory ref */ }
  }
  return _pinnedArtifactKey != null &&
    (artifactKey == null || _pinnedArtifactKey === artifactKey)
}

export async function setArtifactPinned(conversationId, pinned, artifactKey = null) {
  _pinnedArtifactKey = pinned ? (artifactKey ?? 'artifact') : null
  if (conversationId == null) return
  try { await setSetting(`artifact_pinned_${conversationId}`, !!pinned) } catch {}
}

/** Test support: reset the conversation-less pin ref (settings are per-test via _clearSettingsCache). */
export function _resetArtifactPin() {
  _pinnedArtifactKey = null
}
// ─── Conversations ───
const newSyncId = () => {
  try {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  } catch {}
  return `local-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`
}

export async function createConversation(title = 'New Chat', projectId = null, provider = null, model = null, settings = null) {
  return withReopen(async () => {
    // Stable cross-device identity for LWW sync (syncMerge.js): auto-increment
    // ids differ per device, so identity is content-derived unless a syncId
    // exists. Mint one at creation; old rows without it keep working via the
    // content signature fallback.
    const id = await db.conversations.add({ title, createdAt: Date.now(), updatedAt: Date.now(), projectId, provider, model, settings, syncId: newSyncId() })
    return { id, title, projectId, provider, model, settings, messages: [] }
  })
}

export async function getConversations(projectId) {
  const convs = await withReopen(() => db.conversations.orderBy('updatedAt').reverse().toArray())
  if (projectId === undefined) return convs
  return convs.filter(c => (c.projectId ?? null) === (projectId ?? null))
}

export async function getConversation(id) {
  return withReopen(async () => {
    const conv = await db.conversations.get(id)
    if (!conv) return null
    const messages = await getMessages(id)
    return { ...conv, messages }
  })
}

export async function deleteConversation(id) {
  return withReopen(async () => {
    await db.messages.where('conversationId').equals(id).delete()
    await db.conversations.delete(id)
  })
}

export async function updateConversationTitle(id, title) {
  return withReopen(() => db.conversations.update(id, { title, updatedAt: Date.now() }))
}

export async function updateConversationFolder(id, folder = null) {
  return withReopen(() => db.conversations.update(id, { folder, updatedAt: Date.now() }))
}

export async function updateConversationTags(id, tags = []) {
  return withReopen(() => db.conversations.update(id, { tags, updatedAt: Date.now() }))
}

export async function updateConversationModel(id, provider, model, settings = null) {
  return withReopen(() => db.conversations.where("id").equals(id).modify(chat => {
    if (provider !== undefined) chat.provider = provider
    if (model !== undefined) chat.model = model
    if (settings !== null) {
      const patch = Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined))
      chat.settings = { ...chat.settings, ...patch }
    }
  }))
}

// ─── Messages ───
export async function addMessage(conversationId, role, content, toolResults = null, sources = null, extra = {}) {
  return withReopen(async () => {
    const msg = {
      conversationId, role, content,
      toolResults: toolResults || undefined,
      sources: sources || undefined,
      image: extra.image || undefined,
      imageName: extra.imageName || undefined,
      file: extra.file || undefined,
      files: extra.files || undefined,
      model: extra.model || undefined,
      provider: extra.provider || undefined,
      telemetry: extra.telemetry || undefined,
      toolsUsed: extra.toolsUsed || undefined,
      trace: extra.trace || undefined,
      fileChanges: extra.fileChanges || undefined,
      error: extra.error || undefined,
      createdAt: extra.createdAt || Date.now(),
    }
    const id = await db.messages.add(msg)
    await db.conversations.update(conversationId, { updatedAt: Date.now() })
    return { id, ...msg }
  })
}

export async function getMessages(conversationId) {
  return withReopen(() => db.messages
    .where('[conversationId+createdAt]')
    .between([conversationId, Dexie.minKey], [conversationId, Dexie.maxKey])
    .toArray())
}



/** Delete messages at or after `from` (chronological position) in a conversation. */
export async function trimMessages(conversationId, from) {
  const msgs = await getMessages(conversationId)
  const doomed = msgs.slice(from).map(m => m.id).filter(id => id != null)
  if (doomed.length) await db.messages.bulkDelete(doomed)
  return doomed.length
}

// ─── Documents (local retrieval corpus) ───
export async function addDocument(doc) {
  const id = await db.documents.add({ ...doc, syncId: doc?.syncId || newSyncId(), createdAt: doc?.createdAt || Date.now() })
  return { id, ...doc }
}
export async function findDocumentByHash(hash, projectId) {
  if (!hash) return null
  return withReopen(async () => {
    // Index lookup on hash (v8 schema). Documents hold megabytes of extracted
    // text — a full-table scan here stalled every duplicate check on upload.
    const matches = await db.documents.where('hash').equals(hash).toArray()
    if (projectId === undefined) return matches[0] || null
    return matches.find(d => (d.projectId ?? null) === (projectId ?? null)) || null
  })
}
export async function getDocuments(projectId) {
  const all = await db.documents.orderBy('createdAt').reverse().toArray()
  // Project scoping keeps retrieval focused: a work PDF should not answer a
  // question asked inside a personal project.
  if (projectId === undefined) return all
  return all.filter(d => (d.projectId ?? null) === (projectId ?? null))
}
export async function getDocument(id) {
  return db.documents.get(id)
}
export async function deleteDocument(id) {
  return db.documents.delete(id)
}

// ─── Projects ───
export async function createProject(name, opts = {}) {
  const id = await db.projects.add({ name, createdAt: Date.now(), ...opts })
  return { id, name, ...opts }
}
export async function getProjects() {
  return db.projects.orderBy('createdAt').reverse().toArray()
}
export async function updateProject(id, patch) {
  return db.projects.update(id, patch)
}
/** Deleting a project keeps its chats and documents; they return to "no project". */
export async function deleteProject(id) {
  await db.conversations.where('projectId').equals(id).modify({ projectId: null })
  await db.documents.where('projectId').equals(id).modify({ projectId: null })
  return db.projects.delete(id)
}
export async function assignConversation(conversationId, projectId) {
  return db.conversations.update(conversationId, { projectId: projectId ?? null })
}

// ─── Whole-database backup ───
// No backend means no sync: a cleared browser profile is total data loss.
export async function exportAll() {
  const [conversations, messages, documents, settings, projects, memories, indexedPages] = await Promise.all([
    db.conversations.toArray(),
    db.messages.toArray(),
    db.documents.toArray(),
    db.settings.toArray(),
    db.projects.toArray(),
    db.memories ? db.memories.toArray().catch(() => []) : Promise.resolve([]),
    db.indexed_pages ? db.indexed_pages.toArray().catch(() => []) : Promise.resolve([]),
  ])
  return {
    format: 'yogatik-backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    conversations, messages, documents, projects, memories, indexedPages,
    // API keys are deliberately excluded — a backup file is not an encrypted
    // store, and users share these without thinking.
    settings: settings.filter(r => !/^apikey_|^synced_|^user$/.test(r.key)),
    // [live-recording] live_recordings is deliberately excluded too: a backup
    // file is meant to be shared/restored, and the ≤12 camera thumbnails a call
    // recorded are exactly the kind of imagery that should stay on the machine
    // that captured it. Delete is the only exit for a recording (or Export-JSON,
    // which is an explicit per-row ask, not a bulk side effect).
  }
}

/** @param {'merge'|'replace'} mode */
export async function importAll(data, mode = 'merge') {
  if (data?.format !== 'yogatik-backup') throw new Error('Not a Yogatik backup file.')
  if (data.version > 1) throw new Error('This backup was made by a newer version of Yogatik.')

  return db.transaction('rw', db.conversations, db.messages, db.documents, db.settings, db.projects, db.memories,
    ...(db.indexed_pages ? [db.indexed_pages] : []), async () => {
    if (mode === 'replace') {
      await Promise.all([
        db.conversations.clear(),
        db.messages.clear(),
        db.documents.clear(),
        db.projects.clear(),
        db.memories ? db.memories.clear().catch(() => {}) : Promise.resolve(),
        db.indexed_pages ? db.indexed_pages.clear().catch(() => {}) : Promise.resolve(),
      ])
    }

    const projectMap = new Map()
    for (const pr of data.projects || []) {
      const { id, ...rest } = pr
      projectMap.set(id, await db.projects.add(rest))
    }

    // Conversation ids are auto-increment and will collide on merge, so remap.
    const idMap = new Map()
    for (const c of data.conversations || []) {
      const { id, projectId, ...rest } = c
      const newId = await db.conversations.add({ ...rest, projectId: projectMap.get(projectId) ?? null })
      idMap.set(id, newId)
    }
    for (const m of data.messages || []) {
      const { id, conversationId, ...rest } = m
      const mapped = idMap.get(conversationId)
      if (mapped == null) continue        // orphaned message
      await db.messages.add({ ...rest, conversationId: mapped })
    }
    for (const d of data.documents || []) {
      const { id, projectId, ...rest } = d
      await db.documents.add({ ...rest, projectId: projectMap.get(projectId) ?? null })
    }
    for (const row of data.settings || []) {
      if (/^apikey_|^synced_|^user$/.test(row.key)) continue   // never restore secrets
      await db.settings.put(row)
    }
    _clearSettingsCache()
    for (const mem of data.memories || []) {
      if (db.memories) {
        const { id, ...rest } = mem
        await db.memories.add(rest).catch(() => {})
      }
    }
    for (const page of data.indexedPages || []) {
      if (db.indexed_pages) {
        const { id, ...rest } = page
        await db.indexed_pages.add(rest).catch(() => {})
      }
    }

    return {
      conversations: (data.conversations || []).length,
      messages: (data.messages || []).length,
      documents: (data.documents || []).length,
      memories: (data.memories || []).length,
      indexedPages: (data.indexedPages || []).length,
    }
  })
}

// ─── Export ───
export async function exportConversation(id) {
  const conv = await getConversation(id)
  if (!conv) return null
  return conv.messages.map(m =>
    `**${m.role === 'user' ? 'You' : 'Yogatik'}**:\n\n${m.content}`
  ).join('\n\n---\n\n')
}

// ─── Indexed Pages (Private Search Engine) ───
export async function saveIndexedPage(page) {
  return withReopen(async () => {
    if (!page?.url) throw new Error('Cannot index page without URL')
    const url = page.url.trim()
    let domain = page.domain
    if (!domain) {
      try {
        domain = new URL(url).hostname.replace(/^www\./, '')
      } catch {
        domain = 'unknown'
      }
    }
    const existing = await db.indexed_pages.where('url').equals(url).first()
    const now = Date.now()
    const record = {
      url,
      domain,
      title: (page.title || url).trim().slice(0, 300),
      description: (page.description || '').trim().slice(0, 800),
      snippet: (page.snippet || page.description || page.content?.slice(0, 350) || '').trim(),
      content: (page.content || '').slice(0, 60000),
      keywords: Array.isArray(page.keywords) ? page.keywords : [],
      wordCount: page.wordCount || (page.content ? page.content.split(/\s+/).length : 0),
      vector: page.vector || null,
      updatedAt: now,
    }
    if (existing) {
      await db.indexed_pages.update(existing.id, record)
      return { id: existing.id, createdAt: existing.createdAt, ...record }
    } else {
      const id = await db.indexed_pages.add({ ...record, createdAt: now })
      return { id, createdAt: now, ...record }
    }
  })
}

export async function getIndexedPages({ limit = 50, offset = 0, domain = null, query = null } = {}) {
  return withReopen(async () => {
    let collection
    if (domain) {
      collection = db.indexed_pages.where('domain').equals(domain).reverse()
    } else {
      collection = db.indexed_pages.orderBy('createdAt').reverse()
    }
    if (query) {
      const q = query.toLowerCase().trim()
      collection = collection.filter(p => 
        (p.title && p.title.toLowerCase().includes(q)) ||
        (p.url && p.url.toLowerCase().includes(q)) ||
        (p.description && p.description.toLowerCase().includes(q)) ||
        (p.snippet && p.snippet.toLowerCase().includes(q)) ||
        (p.content && p.content.toLowerCase().includes(q))
      )
    }
    return await collection.offset(offset).limit(limit).toArray()
  })
}

export async function getIndexedPage(id) {
  return withReopen(() => db.indexed_pages.get(Number(id)))
}

export async function getIndexedPageByUrl(url) {
  if (!url) return null
  return withReopen(() => db.indexed_pages.where('url').equals(url.trim()).first())
}

export async function deleteIndexedPage(id) {
  return withReopen(() => db.indexed_pages.delete(Number(id)))
}

export async function clearIndexedPages() {
  return withReopen(() => db.indexed_pages.clear())
}

export async function countIndexedPages(domain = null) {
  return withReopen(async () => {
    if (domain) {
      return await db.indexed_pages.where('domain').equals(domain).count()
    }
    return await db.indexed_pages.count()
  })
}

export async function getAllIndexedDomains() {
  return withReopen(async () => {
    const pages = await db.indexed_pages.toArray()
    const domainCounts = {}
    for (const p of pages) {
      const d = p.domain || 'unknown'
      domainCounts[d] = (domainCounts[d] || 0) + 1
    }
    return Object.entries(domainCounts)
      .map(([domain, count]) => ({ domain, count }))
      .sort((a, b) => b.count - a.count)
  })
}

export default db
