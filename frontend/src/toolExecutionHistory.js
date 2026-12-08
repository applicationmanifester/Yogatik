const MAX_ENTRIES = 200

let entries = []
let nextId = 1
const listeners = new Set()

function publish() {
  for (const listener of listeners) listener()
}

/** Start a lightweight, in-memory record without retaining arguments or output. */
export function startToolExecution(name, context = {}) {
  const id = `tool-run-${nextId++}`
  const entry = {
    id,
    name: String(name || 'unknown_tool'),
    agent: String(context?.agent?.name || context?.agentId || '').slice(0, 80),
    startedAt: Date.now(),
    durationMs: null,
    status: 'running',
  }
  entries = [entry, ...entries].slice(0, MAX_ENTRIES)
  publish()
  return id
}

/** Complete a run. Arguments and results are intentionally not persisted. */
export function finishToolExecution(id, result, error) {
  const index = entries.findIndex(entry => entry.id === id)
  if (index < 0) return
  const current = entries[index]
  const failed = Boolean(error) || result?.success === false || result?.isError === true || Boolean(result?.error)
  const completedAt = Date.now()
  entries = entries.map((entry, i) => i === index ? {
    ...current,
    completedAt,
    durationMs: Math.max(0, completedAt - current.startedAt),
    status: failed ? 'failed' : 'success',
  } : entry)
  publish()
}

export function getToolExecutionHistory() {
  return entries
}

export function subscribeToolExecutionHistory(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
