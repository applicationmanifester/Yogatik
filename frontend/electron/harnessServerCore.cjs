/**
 * Pure core helpers for Yogatik's Remote Control Harness Server:
 * - Pairing token, short-lived WebSocket/session tickets, & device registration
 * - Device approval/revocation helpers & 24h read/request Guest Links
 * - RFC-6455 lightweight WebSocket frame codec (zero native deps)
 * - SSE event formatting & NDJSON transcript serialization
 * - Multi-route probing helpers (LAN / Tailscale Serve)
 */

const crypto = require('crypto')

function generatePairingToken() {
  return crypto.randomBytes(24).toString('base64url')
}

function generatePairingCode() {
  const num = crypto.randomInt(100000, 999999)
  return String(num)
}

function generateGuestToken() {
  return `yg_${crypto.randomBytes(18).toString('base64url')}`
}

function generateTicketId() {
  return `yt_${crypto.randomBytes(18).toString('base64url')}`
}

function verifyToken(provided, expected) {
  if (!provided || !expected) return false
  const a = Buffer.from(String(provided), 'utf8')
  const b = Buffer.from(String(expected), 'utf8')
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

function createPairingUrl({ host = '127.0.0.1', port = 8799, token, publicUrl = '' }) {
  const base = publicUrl ? String(publicUrl).replace(/\/+$/, '') : `http://${host}:${port}`
  return `${base}/pair?token=${encodeURIComponent(String(token || ''))}`
}

function createGuestUrl({ host = '127.0.0.1', port = 8799, guestToken, publicUrl = '' }) {
  const base = publicUrl ? String(publicUrl).replace(/\/+$/, '') : `http://${host}:${port}`
  return `${base}/guest?g=${encodeURIComponent(String(guestToken || ''))}`
}

function formatSseEvent(eventName, data, id) {
  const lines = []
  if (id !== undefined && id !== null) lines.push(`id: ${id}`)
  if (eventName) lines.push(`event: ${eventName}`)
  const json = typeof data === 'string' ? data : JSON.stringify(data)
  for (const part of json.split(/\r?\n/)) {
    lines.push(`data: ${part}`)
  }
  lines.push('', '')
  return lines.join('\n')
}

function serializeNdjsonEntry(entry) {
  return JSON.stringify({
    ts: entry.ts || Date.now(),
    ...entry,
  }) + '\n'
}

function parseNdjsonTranscript(raw) {
  if (!raw) return []
  const items = []
  for (const line of String(raw).split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      items.push(JSON.parse(trimmed))
    } catch {
      // skip malformed line
    }
  }
  return items
}

// ── Minimal RFC-6455 WebSocket handshake & text framing (server -> client / client -> server) ─

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

function computeWsAccept(secKey) {
  return crypto.createHash('sha1').update(String(secKey || '').trim() + WS_MAGIC, 'utf8').digest('base64')
}

function encodeWsTextFrame(payload) {
  const data = Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload), 'utf8')
  const len = data.length
  let header
  if (len < 126) {
    header = Buffer.allocUnsafe(2)
    header[0] = 0x81 // FIN + text frame
    header[1] = len
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4)
    header[0] = 0x81
    header[1] = 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.allocUnsafe(10)
    header[0] = 0x81
    header[1] = 127
    header.writeBigUInt64BE(BigInt(len), 2)
  }
  return Buffer.concat([header, data])
}

function encodeWsPongFrame(data = Buffer.alloc(0)) {
  const buf = Buffer.isBuffer(data) ? data.subarray(0, 125) : Buffer.alloc(0)
  return Buffer.concat([Buffer.from([0x8a, buf.length]), buf])
}

/**
 * Decodes as many complete WebSocket frames as available from a Buffer.
 * Returns { frames: Array<{ opcode, payload }>, rest: Buffer }.
 */
function decodeWsFrames(buffer) {
  const frames = []
  let offset = 0
  while (offset + 2 <= buffer.length) {
    const b0 = buffer[offset]
    const b1 = buffer[offset + 1]
    const opcode = b0 & 0x0f
    const masked = (b1 & 0x80) !== 0
    let payloadLen = b1 & 0x7f
    let headerLen = 2
    if (payloadLen === 126) {
      if (offset + 4 > buffer.length) break
      payloadLen = buffer.readUInt16BE(offset + 2)
      headerLen = 4
    } else if (payloadLen === 127) {
      if (offset + 10 > buffer.length) break
      const bigLen = buffer.readBigUInt64BE(offset + 2)
      if (bigLen > 4n * 1024n * 1024n) {
        return { frames, rest: Buffer.alloc(0), error: 'Frame too large' }
      }
      payloadLen = Number(bigLen)
      headerLen = 10
    }
    const maskBytes = masked ? 4 : 0
    const frameEnd = offset + headerLen + maskBytes + payloadLen
    if (frameEnd > buffer.length) break

    const raw = Buffer.from(buffer.subarray(offset + headerLen + maskBytes, frameEnd))
    if (masked) {
      const mask = buffer.subarray(offset + headerLen, offset + headerLen + 4)
      for (let i = 0; i < raw.length; i++) raw[i] ^= mask[i & 3]
    }
    frames.push({ opcode, payload: raw })
    offset = frameEnd
  }
  return { frames, rest: buffer.subarray(offset) }
}

module.exports = {
  generatePairingToken,
  generatePairingCode,
  generateGuestToken,
  generateTicketId,
  verifyToken,
  createPairingUrl,
  createGuestUrl,
  formatSseEvent,
  serializeNdjsonEntry,
  parseNdjsonTranscript,
  computeWsAccept,
  encodeWsTextFrame,
  encodeWsPongFrame,
  decodeWsFrames,
}
