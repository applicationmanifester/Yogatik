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

export function isVideoModelInstalled(installedModels, model) {
  if (!Array.isArray(installedModels) || !model) return false
  const expected = [model.id, model.repo, String(model.repo || '').split('/').pop()]
    .filter(Boolean)
    .map(value => String(value).toLowerCase().replace(/[^a-z0-9]+/g, ''))
  return installedModels.some(entry => {
    const value = typeof entry === 'string'
      ? entry
      : [entry?.name, entry?.repo, entry?.path, entry?.id].filter(Boolean).join(' ')
    const normalized = String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '')
    return expected.some(token => token && normalized.includes(token))
  })
}

export function isTextToVideoModel(model) {
  const value = typeof model === 'string'
    ? model
    : [model?.name, model?.repo, model?.path, model?.id].filter(Boolean).join(' ')
  const name = String(value || '')
  if (!name || /svd|stable[ ._-]?video/i.test(name)) return false
  return /animatediff|motion[ ._-]?adapter|wan|ltx|framepack|skyreels|pyramid[ ._-]?flow|matrix[ ._-]?game|motion[ ._-]?ctrl/i.test(name)
}

export function isVideoSetupComplete(status, model) {
  const videoModels = [
    ...(Array.isArray(status?.videoModels) ? status.videoModels : []),
    ...(Array.isArray(status?.videoModelDetails) ? status.videoModelDetails : []),
  ]
  if (!isVideoModelInstalled(videoModels, model)) return false
  if (!model?.baseRepo) return true

  const imageModels = [
    ...(Array.isArray(status?.diffusersModels) ? status.diffusersModels : []),
    ...(Array.isArray(status?.checkpoints) ? status.checkpoints : []),
  ]
  const baseRepo = String(model.baseRepo)
  return isVideoModelInstalled(imageModels, { id: baseRepo.split('/').pop(), repo: baseRepo })
}

export function estimateVideoStackSizeMB(model) {
  const modelSize = Number(model?.downloadSizeMB)
  const modelBaseSize = Number(model?.baseDownloadSizeMB)
  const baseSize = Number.isFinite(modelBaseSize) && modelBaseSize > 0
    ? modelBaseSize
    : model?.baseRepo || !model ? 2750 : 0
  return 2000 + (Number.isFinite(modelSize) && modelSize > 0 ? modelSize : 1700) + baseSize + 90
}
