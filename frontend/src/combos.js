/**
 * Combos: named virtual model chains (`combo:<name>`) for ordered fallback and
 * sticky round-robin load spreading across providers/models.
 */

export const COMBO_CHANNEL = 'combo'
export const COMBO_PREFIX = 'combo:'
export const COMBO_STRATEGIES = ['fallback', 'round-robin']

const rotation = new Map()

export function isComboEntry(entry) {
  return entry?.channel === COMBO_CHANNEL && Array.isArray(entry.combo)
}

export function comboId(name) {
  const normalized = String(name ?? '').trim().toLowerCase()
  if (!normalized) return ''
  const slug = normalized
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  if (slug && !/[^\x20-\x7e]/.test(normalized)) {
    return `${COMBO_PREFIX}${slug}`
  }
  // Stable deterministic fallback hash for non-ASCII combo names (browser-safe FNV-1a)
  let h = 0x811c9dc5
  for (let i = 0; i < normalized.length; i++) {
    h ^= normalized.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  const hex = (h >>> 0).toString(16).padStart(8, '0')
  return `${COMBO_PREFIX}${slug || 'u'}-${hex}`
}

/**
 * Normalize raw stored combo definitions, dropping invalid/empty entries.
 */
export function normalizeCombos(raw) {
  const rows = Array.isArray(raw) ? raw : []
  const seen = new Set()
  const out = []
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const id = typeof row.id === 'string' && row.id.startsWith(COMBO_PREFIX)
      ? row.id
      : comboId(row.name ?? row.id)
    if (!id || seen.has(id)) continue
    const models = [...new Set(
      (Array.isArray(row.models) ? row.models : [])
        .map(v => String(v ?? '').trim())
        .filter(v => v !== '' && v !== id)
    )]
    if (models.length === 0) continue
    seen.add(id)
    const stickyRaw = Number(row.stickyLimit)
    out.push({
      id,
      name: String(row.name ?? '').trim() || id.slice(COMBO_PREFIX.length),
      models,
      strategy: COMBO_STRATEGIES.includes(row.strategy) ? row.strategy : 'fallback',
      stickyLimit: Number.isFinite(stickyRaw) && stickyRaw > 0 ? Math.trunc(stickyRaw) : 1,
      enabled: row.enabled !== false,
    })
  }
  return out
}

function posInt(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.trunc(v) : undefined
}

/**
 * Build virtual catalog entries for all enabled combos, intersecting capacities
 * (`contextWindow`, `maxOutput`) and detecting/breaking cycles.
 */
export function buildComboCatalog(combos, catalog) {
  const byId = new Map()
  for (const entry of catalog || []) {
    if (!isComboEntry(entry) && entry?.id) byId.set(entry.id, entry)
  }
  const defs = new Map((combos || []).map(c => [c.id, c]))
  const visits = new Map()
  const invalid = new Set()

  const hasCycle = (id) => {
    if (visits.get(id) === 1) return true
    if (visits.get(id) === 2) return invalid.has(id)
    const row = defs.get(id)
    if (!row || row.enabled === false) return false
    visits.set(id, 1)
    const bad = row.models.filter(m => defs.has(m)).some(m => hasCycle(m))
    visits.set(id, 2)
    if (bad) invalid.add(id)
    return bad
  }
  for (const c of combos || []) hasCycle(c.id)

  const built = new Map()
  const resolve = (combo, path = new Set()) => {
    if (built.has(combo.id)) return built.get(combo.id)
    if (combo.enabled === false || invalid.has(combo.id) || path.has(combo.id)) return null
    const branch = new Set([...path, combo.id])
    const members = combo.models.map(id => {
      if (byId.has(id)) return byId.get(id)
      const nested = defs.get(id)
      if (!nested || branch.has(id)) return null
      return resolve(nested, branch)
    }).filter(Boolean)
    if (members.length === 0) return null

    const entry = {
      id: combo.id,
      name: combo.name,
      channel: COMBO_CHANNEL,
      combo: members.map(m => m.id),
      strategy: combo.strategy,
      stickyLimit: combo.stickyLimit,
      vision: members.some(m => m.vision === true),
      reasoning: members.some(m => m.reasoning === true),
      contextWindow: Math.min(...members.map(m => posInt(m.contextWindow) ?? 131072)),
      maxOutput: Math.min(...members.map(m => posInt(m.maxOutput) ?? 32768)),
      canDisableThinking: members.every(m => m.canDisableThinking !== false),
    }
    built.set(combo.id, entry)
    return entry
  }

  return (combos || []).map(c => resolve(c)).filter(Boolean)
}

/**
 * Resolve a combo entry into an ordered list of concrete candidate entries for one turn.
 * `round-robin` rotates starting position every `stickyLimit` turns to preserve prompt caching.
 */
export function comboChain(entry, catalog, options = {}) {
  const ids = Array.isArray(entry?.combo) ? entry.combo : []
  const byId = new Map((catalog || []).map(r => [r.id, r]))
  const path = new Set(options.path ?? [])
  if (path.has(entry?.id)) return []
  path.add(entry?.id)

  const dedup = new Set()
  const members = ids.flatMap(id => {
    const row = byId.get(id)
    if (!row) return []
    return isComboEntry(row) ? comboChain(row, catalog, { ...options, path }) : [row]
  }).filter(row => {
    if (dedup.has(row.id)) return false
    dedup.add(row.id)
    return true
  })

  if (members.length <= 1 || entry.strategy !== 'round-robin') return members

  const limit = Number.isFinite(Number(entry.stickyLimit)) && Number(entry.stickyLimit) > 0
    ? Math.trunc(Number(entry.stickyLimit))
    : 1
  const cursor = rotation.get(entry.id) ?? { index: 0, used: 0 }
  const index = Math.min(Math.max(cursor.index, 0), members.length - 1)
  const ordered = [...members.slice(index), ...members.slice(0, index)]
  if (options.peek !== true) {
    const used = cursor.used + 1
    rotation.set(entry.id, used >= limit ? { index: (index + 1) % members.length, used: 0 } : { index, used })
  }
  return ordered
}

export function pruneRotation(combos) {
  const live = new Set((combos || []).map(c => c.id))
  for (const k of rotation.keys()) {
    if (!live.has(k)) rotation.delete(k)
  }
}

export function resetRotation() {
  rotation.clear()
}
