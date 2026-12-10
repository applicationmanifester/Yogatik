export function assertVideoSetupStepSucceeded(result, fallbackMessage) {
  if (result?.ok === true || result?.success === true) return

  const detail = typeof result?.error === 'string' ? result.error.trim() : ''
  throw new Error(detail || fallbackMessage)
}

export function getVideoSetupProgressRatio(payload) {
  const value = payload?.progress ?? payload?.percent
  if (value == null || value === '') return null

  const percent = Number(value)
  if (!Number.isFinite(percent)) return null
  return Math.min(1, Math.max(0, percent / 100))
}
