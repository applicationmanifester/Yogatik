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

/** Submit a Fal model request and wait for the real result instead of treating the queue receipt as media. */
export async function runFalQueue({
  endpoint,
  payload,
  apiKey,
  signal,
  onProgress,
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

  let cancelRequested = false
  const cancel = () => {
    if (cancelRequested || !submission.cancel_url) return
    cancelRequested = true
    fetch(submission.cancel_url, { method: 'PUT', headers: { Authorization: `Key ${apiKey}` } }).catch(() => {})
  }
  signal?.addEventListener('abort', cancel, { once: true })

  const startedAt = Date.now()
  let progress = 10
  try {
    while (true) {
      if (signal?.aborted) throw abortError()
      if (Date.now() - startedAt > timeoutMs) throw new Error('Fal generation timed out while waiting for the model. Check your Fal queue and try again.')

      const status = await falJson(submission.status_url, apiKey, { signal })
      const state = String(status.status || 'IN_QUEUE').toUpperCase()
      if (state === 'COMPLETED') break
      if (state === 'FAILED' || state === 'CANCELLED') {
        throw new Error(status.error || `Fal generation ${state.toLowerCase()}.`)
      }

      progress = Math.min(90, progress + (state === 'IN_PROGRESS' ? 4 : 2))
      onProgress?.({ status: state, progress, message: `Fal generation ${state.toLowerCase().replaceAll('_', ' ')}…` })
      await wait(pollIntervalMs, signal)
    }

    if (signal?.aborted) throw abortError()
    return await falJson(submission.response_url, apiKey, { signal })
  } finally {
    signal?.removeEventListener('abort', cancel)
  }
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
