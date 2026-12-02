/**
 * Loopback & Origin trust fence for local HTTP listeners.
 * Prevents DNS-rebinding attacks, cross-site browser fetches, and unauthenticated
 * local requests against the local OpenAI/Anthropic forwarding gateway.
 */

const crypto = require('node:crypto')

const LOOPBACK_NAMES = new Set(['127.0.0.1', '[::1]', '::1', 'localhost'])

function authorityOf(value, defaultScheme) {
  if (typeof value !== 'string' || value.trim() === '') return null
  const raw = value.trim()
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw)
  if (!hasScheme && !defaultScheme) return null
  try {
    const url = new URL(hasScheme ? raw : `${defaultScheme}://${raw}`)
    if (!url.hostname) return null
    const port = url.port || (url.protocol === 'https:' ? '443' : url.protocol === 'http:' ? '80' : '')
    return { scheme: url.protocol.replace(/:$/, ''), hostname: url.hostname.toLowerCase(), port }
  } catch {
    return null
  }
}

function isLoopbackHost(value) {
  const raw = String(value ?? '').trim()
  if (raw === '::1') return true
  const auth = authorityOf(raw, 'http')
  return auth !== null && LOOPBACK_NAMES.has(auth.hostname)
}

/**
 * Returns a rejection reason string if the request fails the loopback/origin fence,
 * or `null` if it is safe to proceed.
 */
function structuralReason(req) {
  const headers = req?.headers || {}
  const host = authorityOf(headers.host, 'http')
  if (host === null || !LOOPBACK_NAMES.has(host.hostname)) return 'host-not-loopback'

  const secSite = String(headers['sec-fetch-site'] ?? '').toLowerCase()
  if (secSite === 'cross-site') return 'cross-site'

  for (const name of ['origin', 'referer']) {
    const raw = headers[name]
    if (typeof raw !== 'string' || raw.trim() === '') continue
    const auth = authorityOf(raw.trim())
    if (auth === null) return `${name}-invalid`
    if (auth.scheme !== host.scheme || auth.hostname !== host.hostname || auth.port !== host.port) {
      return `${name}-mismatch`
    }
  }
  return null
}

function structuralRejection(req) {
  return structuralReason(req) === null ? undefined : 403
}

/**
 * Constant-time Bearer / x-api-key verification.
 */
function verifyBearerToken(req, expectedToken) {
  if (!expectedToken || typeof expectedToken !== 'string') return false
  const headers = req?.headers || {}
  const authHeader = String(headers.authorization || '')
  const xApiKey = String(headers['x-api-key'] || '')
  let presented = ''
  if (/^Bearer\s+/i.test(authHeader)) {
    presented = authHeader.replace(/^Bearer\s+/i, '').trim()
  } else if (xApiKey) {
    presented = xApiKey.trim()
  }
  if (!presented) return false
  const a = Buffer.from(presented, 'utf8')
  const b = Buffer.from(expectedToken, 'utf8')
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

module.exports = {
  isLoopbackHost,
  structuralReason,
  structuralRejection,
  verifyBearerToken,
}
