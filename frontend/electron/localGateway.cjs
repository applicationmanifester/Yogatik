/**
 * Local OpenAI & Anthropic-compatible forwarding gateway (loopback-only).
 * Allows local coding agents / CLI tools to route `/v1/models`,
 * `/v1/chat/completions`, and `/v1/messages` through Yogatik's configured
 * upstream providers behind a Bearer key and Origin/Host trust fence.
 */

const http = require('node:http')
const crypto = require('node:crypto')
const { ipcMain } = require('electron')
const { isLoopbackHost, structuralRejection, verifyBearerToken } = require('./trustFence.cjs')

const DEFAULT_PORT = 18900
const MAX_BODY_BYTES = 4 * 1024 * 1024

let server = null
let activePort = null
let gatewayKey = crypto.randomBytes(24).toString('base64url')
let upstreamConfig = {
  baseUrl: 'http://127.0.0.1:11434/v1',
  apiKey: '',
  defaultModel: '',
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (!raw) return resolve({})
      try { resolve(JSON.parse(raw)) } catch (e) { reject(e) }
    })
    req.on('error', reject)
  })
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

/**
 * Translate Anthropic `/v1/messages` request body into OpenAI `/v1/chat/completions`.
 */
function anthropicToOpenAI(body) {
  const messages = []
  if (typeof body.system === 'string' && body.system.trim()) {
    messages.push({ role: 'system', content: body.system })
  } else if (Array.isArray(body.system)) {
    const sysText = body.system.map(b => b?.text || '').filter(Boolean).join('\n\n')
    if (sysText) messages.push({ role: 'system', content: sysText })
  }
  for (const m of body.messages || []) {
    if (typeof m.content === 'string') {
      messages.push({ role: m.role, content: m.content })
    } else if (Array.isArray(m.content)) {
      const text = m.content.filter(b => b?.type === 'text').map(b => b.text || '').join('\n')
      messages.push({ role: m.role, content: text })
    }
  }
  return {
    model: body.model || upstreamConfig.defaultModel,
    messages,
    max_tokens: body.max_tokens || 4096,
    temperature: body.temperature,
    stream: Boolean(body.stream),
  }
}

async function handleRequest(req, res) {
  if (structuralRejection(req)) {
    return sendJson(res, 403, { error: { message: 'Forbidden by loopback trust fence' } })
  }
  if (!verifyBearerToken(req, gatewayKey)) {
    return sendJson(res, 401, { error: { message: 'Invalid or missing gateway API key' } })
  }

  const url = new URL(req.url || '/', 'http://127.0.0.1')
  const base = upstreamConfig.baseUrl.replace(/\/+$/, '')
  const headers = { 'Content-Type': 'application/json' }
  if (upstreamConfig.apiKey) headers.Authorization = `Bearer ${upstreamConfig.apiKey}`

  try {
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      const upstream = await fetch(`${base}/models`, { headers })
      const text = await upstream.text()
      res.writeHead(upstream.status, { 'Content-Type': 'application/json; charset=utf-8' })
      return res.end(text)
    }

    if (req.method === 'POST' && (url.pathname === '/v1/chat/completions' || url.pathname === '/v1/messages')) {
      const rawBody = await readJson(req)
      const isAnthropic = url.pathname === '/v1/messages'
      const payload = isAnthropic ? anthropicToOpenAI(rawBody) : {
        ...rawBody,
        model: rawBody.model || upstreamConfig.defaultModel,
      }

      const upstream = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      })

      if (payload.stream && upstream.body) {
        res.writeHead(upstream.status, {
          'Content-Type': upstream.headers.get('content-type') || 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        })
        const reader = upstream.body.getReader()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          res.write(value)
        }
        return res.end()
      }

      const text = await upstream.text()
      if (!isAnthropic || !upstream.ok) {
        res.writeHead(upstream.status, { 'Content-Type': 'application/json; charset=utf-8' })
        return res.end(text)
      }

      // Wrap non-streaming OpenAI completion into Anthropic Messages response envelope
      const parsed = JSON.parse(text)
      const choiceText = parsed?.choices?.[0]?.message?.content ?? ''
      return sendJson(res, 200, {
        id: parsed.id || `msg_${crypto.randomBytes(8).toString('hex')}`,
        type: 'message',
        role: 'assistant',
        model: parsed.model || payload.model,
        content: [{ type: 'text', text: choiceText }],
        stop_reason: 'end_turn',
        usage: {
          input_tokens: parsed?.usage?.prompt_tokens ?? 0,
          output_tokens: parsed?.usage?.completion_tokens ?? 0,
        },
      })
    }

    return sendJson(res, 404, { error: { message: 'Not found' } })
  } catch (err) {
    return sendJson(res, 502, { error: { message: err?.message || 'Upstream gateway error' } })
  }
}

function listenLoopback(srv, host, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      srv.removeListener('listening', onListening)
      reject(err)
    }
    const onListening = () => {
      srv.removeListener('error', onError)
      resolve(srv.address().port)
    }
    srv.once('error', onError)
    srv.once('listening', onListening)
    srv.listen(port, host)
  })
}

async function startLocalGateway({ host = '127.0.0.1', port = DEFAULT_PORT, upstream } = {}) {
  if (!isLoopbackHost(host)) {
    throw new Error('Local gateway refuses to bind non-loopback address')
  }
  if (upstream && typeof upstream === 'object') {
    upstreamConfig = { ...upstreamConfig, ...upstream }
  }
  if (server) return getGatewayStatus()

  const srv = http.createServer((req, res) => { handleRequest(req, res) })
  let boundPort = null
  for (let p = port; p < port + 10; p++) {
    try {
      boundPort = await listenLoopback(srv, host, p)
      break
    } catch (err) {
      if (err?.code !== 'EADDRINUSE' || p === port + 9) throw err
    }
  }
  server = srv
  activePort = boundPort
  return getGatewayStatus()
}

function stopLocalGateway() {
  if (!server) return { running: false }
  try { server.close() } catch {}
  server = null
  activePort = null
  return { running: false }
}

function getGatewayStatus() {
  return {
    running: Boolean(server),
    host: '127.0.0.1',
    port: activePort,
    baseUrl: activePort ? `http://127.0.0.1:${activePort}/v1` : null,
    apiKey: gatewayKey,
    upstreamBaseUrl: upstreamConfig.baseUrl,
  }
}

function registerLocalGatewayIpc() {
  ipcMain.handle('gateway:start', (_e, opts) => startLocalGateway(opts))
  ipcMain.handle('gateway:stop', () => stopLocalGateway())
  ipcMain.handle('gateway:status', () => getGatewayStatus())
  ipcMain.handle('gateway:configure', (_e, cfg) => {
    if (cfg && typeof cfg === 'object') {
      upstreamConfig = { ...upstreamConfig, ...cfg }
    }
    return getGatewayStatus()
  })
}

module.exports = {
  startLocalGateway,
  stopLocalGateway,
  getGatewayStatus,
  registerLocalGatewayIpc,
  anthropicToOpenAI,
}
