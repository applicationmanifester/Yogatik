/**
 * Bucket conversations by recency for the sidebar.
 *
 * A flat list is unreadable past ~15 chats: every entry looks equally recent,
 * so finding yesterday's work means reading titles one by one. Pure and
 * now-injected so the boundaries are testable rather than clock-dependent.
 */

const DAY = 86400000

export const GROUP_ORDER = ['Today', 'Yesterday', 'Previous 7 days', 'Previous 30 days', 'Older']

/** Local midnight, so "Today" means the calendar day, not the last 24 hours. */
function startOfDay(ts) {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

export function groupLabel(updatedAt, now = Date.now()) {
  // No timestamp at all: treat as current rather than exiling it to Older,
  // where a brand-new unsaved chat would vanish to the bottom of the list.
  if (!updatedAt) return 'Today'

  const today = startOfDay(now)
  const ts = Number(updatedAt)
  if (ts >= today) return 'Today'
  if (ts >= today - DAY) return 'Yesterday'
  if (ts >= today - 7 * DAY) return 'Previous 7 days'
  if (ts >= today - 30 * DAY) return 'Previous 30 days'
  return 'Older'
}

/**
 * @param {Array<{c: object, i: number}>} entries visibleConvs, already filtered
 * @returns {Array<{label: string, items: Array}>} only non-empty groups, in order
 */
export function groupConversations(entries, now = Date.now()) {
  const buckets = new Map(GROUP_ORDER.map(l => [l, []]))
  for (const entry of entries || []) {
    buckets.get(groupLabel(entry?.c?.updatedAt, now)).push(entry)
  }
  return GROUP_ORDER
    .map(label => ({ label, items: buckets.get(label) }))
    .filter(g => g.items.length > 0)
}

/**
 * Group sidebar conversations under their project/folder names. Projects are
 * the primary folders; a legacy conversation folder is used when no project
 * is assigned, and otherwise the chat stays reachable under Unfiled.
 */
export function groupConversationsByProject(entries, projects = []) {
  const projectNames = new Map((projects || []).map(project => [String(project.id), project.name]))
  const groups = new Map()

  for (const entry of entries || []) {
    const conversation = entry?.c || {}
    const projectName = conversation.projectId != null
      ? projectNames.get(String(conversation.projectId))
      : null
    // A named chat category wins; otherwise the primary working-folder name
    // keeps chats with different selected directories out of one Unfiled pile.
    const folderName = String(conversation.folder || conversation.workingFolder || '').trim()
    const label = projectName || folderName || 'Unfiled'
    const key = projectName
      ? `project:${conversation.projectId}`
      : folderName
        ? `folder:${folderName.toLocaleLowerCase()}`
        : 'unfiled'

    if (!groups.has(key)) groups.set(key, { key, label, isUnfiled: key === 'unfiled', items: [] })
    groups.get(key).items.push(entry)
  }

  return Array.from(groups.values())
}

/** Return the chat metadata needed to create a conversation inside a sidebar group. */
export function conversationPlacementForGroup(group) {
  if (group?.key?.startsWith('project:')) {
    const projectId = Number(group.key.slice('project:'.length))
    return { projectId: Number.isFinite(projectId) ? projectId : null, folder: null }
  }
  if (group?.key?.startsWith('folder:')) return { projectId: null, folder: group.label || null }
  return { projectId: null, folder: null }
}

/**
 * Keep only the entries belonging to one project (null = no project).
 * Pure companion to db.getConversations(projectId) for already-loaded lists
 * such as the grouped sidebar entries.
 */
export function scopeEntriesToProject(entries, projectId) {
  const want = projectId ?? null
  return (entries || []).filter(e => (e?.c?.projectId ?? null) === want)
}
