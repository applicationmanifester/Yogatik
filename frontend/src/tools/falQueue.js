const FAL_QUEUE = 'https://queue.fal.run'

function abortError() {
  return new DOMException('Generation was cancelled.', 'AbortError')
}

async function falJson(url, apiKey, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { Authorization: `Key ${apiKey}`, ...(options.headers || {}) },
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) {
    const detail = body.detail || body.message || body.error
    throw new Error(typeof detail === 'string' ? detail : `Fal request failed (${response.status}).`)
  }
  return body
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError())
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      reject(abortError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function pollFalQueue({ receipt, apiKey, signal, onProgress, pollIntervalMs, timeoutMs, metadata = {} }) {
  if (!receipt?.status_url || !receipt?.response_url) throw new Error('This Fal job does not have a recoverable queue receipt.')
  const allowedOrigin = new URL(FAL_QUEUE).origin
  for (const url of [receipt.status_url, receipt.response_url, receipt.cancel_url].filter(Boolean)) {
    let parsed
    try { parsed = new URL(url) } catch { throw new Error('This Fal job has an invalid queue link.') }
    if (parsed.protocol !== 'https:' || parsed.origin !== allowedOrigin) throw new Error('This Fal job points outside the trusted Fal queue service.')
  }
  const { saveStoredStudioJob, deleteStoredStudioJob } = await import('../mediaStudioCatalog')
  const job = {
    id: String(receipt.jobId || receipt.request_id || receipt.status_url),
    endpoint: receipt.endpoint || '',
    requestId: receipt.request_id || '',
    status_url: receipt.status_url,
    response_url: receipt.response_url,
    cancel_url: receipt.cancel_url || '',
    metadata: receipt.metadata || metadata || {},
    createdAt: Number(receipt.createdAt) || Date.now(),
    status: 'IN_QUEUE',
    lastError: '',
  }
  saveStoredStudioJob(job)

  let cancelRequested = false
  const cancel = () => {
    if (cancelRequested || !job.cancel_url) return
    cancelRequested = true
    fetch(job.cancel_url, { method: 'PUT', headers: { Authorization: `Key ${apiKey}` } }).catch(() => {})
    deleteStoredStudioJob(job.id)
  }
  signal?.addEventListener('abort', cancel, { once: true })

  const startedAt = Date.now()
  let progress = 10
  try {
    while (true) {
      if (signal?.aborted) throw abortError()
      if (Date.now() - startedAt > timeoutMs) throw new Error('Fal generation timed out while waiting for the model. Check your Fal queue and try again.')

      const status = await falJson(job.status_url, apiKey, { signal })
      const state = String(status.status || 'IN_QUEUE').toUpperCase()
      job.status = state
      job.lastCheckedAt = Date.now()
      job.lastError = ''
      saveStoredStudioJob(job)
      if (state === 'COMPLETED') {
        const result = await falJson(job.response_url, apiKey, { signal })
        deleteStoredStudioJob(job.id)
        return result
      }
      if (state === 'FAILED' || state === 'CANCELLED') {
        deleteStoredStudioJob(job.id)
        throw new Error(status.error || `Fal generation ${state.toLowerCase()}.`)
      }

      progress = Math.min(90, progress + (state === 'IN_PROGRESS' ? 4 : 2))
      onProgress?.({ status: state, progress, message: `Fal generation ${state.toLowerCase().replaceAll('_', ' ')}…` })
      await wait(pollIntervalMs, signal)
    }
  } catch (error) {
    if (error?.name === 'AbortError' || signal?.aborted) deleteStoredStudioJob(job.id)
    else {
      job.lastError = String(error?.message || 'Could not check Fal job status.').slice(0, 300)
      job.lastCheckedAt = Date.now()
      saveStoredStudioJob(job)
    }
    throw error
  } finally {
    signal?.removeEventListener('abort', cancel)
  }
}

/** Submit a Fal model request and wait for the real result instead of treating the queue receipt as media. */
export async function runFalQueue({
  endpoint,
  payload,
  apiKey,
  signal,
  onProgress,
  jobMetadata = {},
  pollIntervalMs = 1000,
  timeoutMs = 30 * 60 * 1000,
}) {
  if (!apiKey) throw new Error('Connect a Fal API key before generating media.')
  if (!endpoint || typeof endpoint !== 'string') throw new Error('A Fal model endpoint is required.')
  if (signal?.aborted) throw abortError()

  const normalizedEndpoint = endpoint.replace(/^\/+|\/+$/g, '')
  const submission = await falJson(`${FAL_QUEUE}/${normalizedEndpoint}`, apiKey, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
    signal,
  })

  // Some fast models return the completed payload inline; queued models return these URLs.
  if (!submission.status_url && !submission.response_url) return submission
  if (!submission.status_url || !submission.response_url) {
    throw new Error('Fal returned an incomplete queue receipt. No result was saved.')
  }

  const requestId = String(submission.request_id || submission.requestId || '')
  return pollFalQueue({
    receipt: {
      ...submission,
      request_id: requestId,
      endpoint: normalizedEndpoint,
      jobId: requestId || `${normalizedEndpoint}:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`,
      createdAt: Date.now(),
      metadata: jobMetadata,
    },
    apiKey,
    signal,
    onProgress,
    pollIntervalMs,
    timeoutMs,
    metadata: jobMetadata,
  })
}

/** Reconnect to a previously submitted Fal job without submitting it twice. */
export async function resumeFalQueue({ job, apiKey, signal, onProgress, pollIntervalMs = 1000, timeoutMs = 30 * 60 * 1000 } = {}) {
  if (!apiKey) throw new Error('Connect a Fal API key before resuming media generation.')
  if (!job?.status_url || !job?.response_url) throw new Error('This saved Fal job has no resumable queue links.')
  return pollFalQueue({
    receipt: { ...job, jobId: job.id },
    apiKey,
    signal,
    onProgress,
    pollIntervalMs,
    timeoutMs,
  })
}

/** Convert a browser-local reference to a Fal-supported data URI. */
export async function toFalImageInput(url) {
  if (!url || /^(https?:|data:)/i.test(url)) return url || null
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Could not read the video reference image (${response.status}).`)
  const blob = await response.blob()
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return `data:${blob.type || 'image/png'};base64,${btoa(binary)}`
}

export function extractFalMediaUrl(result, kind = 'video') {
  if (kind === 'image') {
    return result?.images?.[0]?.url || result?.image?.url || result?.image_url || result?.url || ''
  }
  return result?.video?.url || result?.video_url || result?.videos?.[0]?.url || result?.url || ''
}
