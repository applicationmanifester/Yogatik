// frontend/electron/httpsUpgrade.cjs
// ------------------------------------------------
// Very lightweight HTTPS‑upgrade logic for Electron.
// Rewrites *http:* URLs to *https:* before they are sent.
// Respects allowlist for localhost, local domains, and dev environments.
// ------------------------------------------------

const { session } = require('electron')

// Hosts that should NOT be auto-upgraded to HTTPS
const HTTPS_UPGRADE_ALLOWLIST = [
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  '::1',
  '.local',
  '.test',
  '.internal',
  '.localhost',
]

function isAllowlisted(hostname) {
  const host = hostname.toLowerCase()
  return HTTPS_UPGRADE_ALLOWLIST.some(a => 
    host === a || host.endsWith(a)
  )
}

const { isAdShieldEnabled, shouldBlockUrl } = require('./adBlocker.cjs')

const upgradedSessions = new WeakSet()

/**
 * Enable unified request filtering (AdShield blocking + HTTP→HTTPS rewriting)
 * for a given Electron session. Electron only supports one onBeforeRequest
 * listener per session, so both run in a single handler.
 *
 * @param {Electron.Session} electronSession
 */
function enableHTTPSUpgrade(electronSession) {
  if (!electronSession || !electronSession.webRequest) return
  if (upgradedSessions.has(electronSession)) return
  upgradedSessions.add(electronSession)

  electronSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*'] },
    (details, callback) => {
      try {
        const rawUrl = details.url || ''
        const url = new URL(rawUrl)
        // Let YouTube's player/ad-skipper handle googlevideo.com & youtube.com XHR/media streams;
        // canceling googlevideo ad chunks at the network layer stalls the player in ad-showing (readyState=0).
        const host = url.hostname.toLowerCase()
        const isYouTubeMedia = host.endsWith('.googlevideo.com') || host === 'googlevideo.com' ||
          host.endsWith('.youtube.com') || host === 'youtube.com'
        if (!isYouTubeMedia && isAdShieldEnabled() && shouldBlockUrl(rawUrl, details.topFrameUrl || null, details.resourceType || 'other')) {
          callback({ cancel: true })
          return
        }
        if (url.protocol === 'http:') {
          // Skip upgrade for allowlisted hosts (localhost, .local, .test, etc.)
          if (isAllowlisted(url.hostname)) {
            callback({})
            return
          }
          // Rewrite to HTTPS for all other hosts
          const httpsUrl = rawUrl.replace(/^http:/, 'https:')
          callback({ redirectURL: httpsUrl })
          return
        }
      } catch {
        // Never leave callback uncalled on malformed URLs
      }
      callback({})
    }
  )
}

module.exports = { enableHTTPSUpgrade, isAllowlisted, HTTPS_UPGRADE_ALLOWLIST }
