/**
 * Local Remote Control Server (HTTP + WebSocket + SSE + /mcp + 24h Guest Links).
 * Owns canonical runtime event broadcasting, NDJSON per-thread transcripts,
 * short-lived WebSocket tickets, paired device approval/revocation,
 * Tailscale/LAN multi-route discovery, and outside-agent MCP JSON-RPC.
 */

const http = require('http')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFile } = require('child_process')
const { ipcMain, app } = require('electron')
const { safeSend } = require('./safeWindow.cjs')
const {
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
} = require('./harnessServerCore.cjs')

let server = null
let activePort = 8799
let activeHost = '127.0.0.1'
let pairingToken = generatePairingToken()
let pairingCode = generatePairingCode()
let publicBaseUrl = ''
let eventSeq = 0
let requireDeviceApproval = false

const sseClients = new Set()
const wsClients = new Set() // { socket, scopes, deviceId, guestThreadId? }
const tickets = new Map() // ticketId -> { expiresAt, deviceId, scopes, label }
const devices = new Map() // deviceId -> { id, label, token, approved, scopes, createdAt, lastSeenAt }
const guestLinks = new Map() // guestToken -> { id, token, threadId, title, createdAt, expiresAt, active }
const guestRequests = [] // { id, threadId, text, author, createdAt, status }

let cachedSnapshot = { bots: [], channels: [], threads: [], pendingApprovals: [] }

function devicesFilePath() {
  return path.join(app.getPath('userData'), 'harness-devices.json')
}

function loadDevices() {
  try {
    const file = devicesFilePath()
    if (!fs.existsSync(file)) return
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (typeof parsed.requireDeviceApproval === 'boolean') {
      requireDeviceApproval = parsed.requireDeviceApproval
    }
    if (Array.isArray(parsed.devices)) {
      for (const d of parsed.devices) {
        if (d?.id && d?.token) devices.set(d.id, d)
      }
    }
  } catch { /* ignore corrupt file */ }
}

function saveDevices() {
  try {
    fs.writeFileSync(devicesFilePath(), JSON.stringify({
      requireDeviceApproval,
      devices: Array.from(devices.values()),
    }, null, 2), 'utf8')
  } catch { /* ignore disk error */ }
}

function transcriptsDir() {
  const dir = path.join(app.getPath('userData'), 'harness-transcripts')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function safeThreadFile(threadId) {
  const clean = String(threadId || 'default').replace(/[^A-Za-z0-9_-]/g, '_')
  return path.join(transcriptsDir(), `${clean}.ndjson`)
}

function appendTranscript(threadId, entry) {
  try {
    fs.appendFileSync(safeThreadFile(threadId), serializeNdjsonEntry(entry), 'utf8')
  } catch {
    // ignore disk errors
  }
}

function readThreadTranscript(threadId) {
  try {
    const file = safeThreadFile(threadId)
    if (!fs.existsSync(file)) return []
    return parseNdjsonTranscript(fs.readFileSync(file, 'utf8'))
  } catch {
    return []
  }
}

function broadcastEvent(eventName, payload, { threadId = null } = {}) {
  eventSeq += 1
  const frame = formatSseEvent(eventName, payload, eventSeq)
  for (const res of sseClients) {
    try {
      if (res.__guestThreadId && threadId && res.__guestThreadId !== threadId) continue
      res.write(frame)
    } catch {
      sseClients.delete(res)
    }
  }
  const wsFrame = encodeWsTextFrame({ event: eventName, seq: eventSeq, threadId, data: payload })
  for (const client of wsClients) {
    try {
      if (client.guestThreadId && threadId && client.guestThreadId !== threadId) continue
      if (!client.socket.destroyed) client.socket.write(wsFrame)
    } catch {
      wsClients.delete(client)
    }
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk.toString('utf8')
      if (raw.length > 1024 * 1024) {
        reject(new Error('Body too large'))
        req.destroy()
      }
    })
    req.on('end', () => {
      if (!raw.trim()) return resolve({})
      try {
        resolve(JSON.parse(raw))
      } catch (err) {
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

function consumeTicket(ticketId) {
  if (!ticketId) return null
  const entry = tickets.get(ticketId)
  if (!entry) return null
  tickets.delete(ticketId)
  if (entry.expiresAt < Date.now()) return null
  return entry
}

function isAuthorized(req, urlObj) {
  const authHeader = req.headers.authorization || ''
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
  const queryToken = urlObj.searchParams.get('token') || ''
  const ticketId = urlObj.searchParams.get('ticket') || ''

  if (ticketId) {
    const t = consumeTicket(ticketId)
    if (t) return { ok: true, scopes: t.scopes || ['read', 'operate', 'admin'], deviceId: t.deviceId || 'ticket' }
  }

  const candidate = bearer || queryToken
  if (!candidate) return null
  if (verifyToken(candidate, pairingToken)) {
    return { ok: true, scopes: ['read', 'operate', 'admin'], deviceId: 'host-pairing' }
  }
  for (const d of devices.values()) {
    if (d.approved && verifyToken(candidate, d.token)) {
      d.lastSeenAt = Date.now()
      return { ok: true, scopes: d.scopes || ['read', 'operate'], deviceId: d.id }
    }
  }
  return null
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(JSON.stringify(data))
}

function pairHtmlPage() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Yogatik Remote Companion</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #0f172a; color: #f8fafc; margin: 0; padding: 16px; }
    .card { max-width: 620px; margin: 0 auto; background: #1e29b; background: #1e293b; border-radius: 12px; padding: 16px; border: 1px solid #334155; }
    h1 { font-size: 18px; margin: 0 0 8px; }
    .muted { font-size: 12px; color: #94a3b8; margin-bottom: 10px; }
    select, input, button { width: 100%; box-sizing: border-box; padding: 10px; border-radius: 8px; border: 1px solid #475569; background: #0f172a; color: #f8fafc; margin-top: 8px; }
    button { background: #2563eb; border-color: #2563eb; font-weight: 600; cursor: pointer; }
    .row { display: flex; gap: 6px; margin-top: 6px; }
    .btn-sm { padding: 6px 10px; font-size: 12px; margin-top: 0; width: auto; }
    .btn-ok { background: #059669; border-color: #059669; }
    .btn-no { background: #dc2626; border-color: #dc2626; }
    pre { background: #020617; padding: 10px; border-radius: 8px; overflow: auto; max-height: 280px; font-size: 12px; margin-top: 10px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Yogatik Remote Control</h1>
    <div id="status" class="muted">Minting short-lived WebSocket ticket…</div>
    <select id="bot"></select>
    <input id="msg" placeholder="Message or steer thread..." />
    <button id="send">Send</button>
    <div id="approvals"></div>
    <pre id="log"></pre>
  </div>
  <script>
    const params = new URLSearchParams(location.search);
    const token = params.get('token') || '';
    const log = document.getElementById('log');
    const botSel = document.getElementById('bot');
    const approvalsDiv = document.getElementById('approvals');
    const append = (t) => { log.textContent += t + '\\n'; log.scrollTop = log.scrollHeight; };

    function renderApprovals(list) {
      approvalsDiv.innerHTML = '';
      (list || []).forEach(a => {
        const wrap = document.createElement('div');
        wrap.style.cssText = 'margin-top:8px;padding:8px;background:#0f172a;border-radius:8px;border:1px solid #475569;font-size:12px;';
        wrap.textContent = 'Approval: ' + (a.description || a.tool || a.id);
        const row = document.createElement('div');
        row.className = 'row';
        const allowBtn = document.createElement('button');
        allowBtn.className = 'btn-sm btn-ok'; allowBtn.textContent = 'Approve';
        allowBtn.onclick = () => fetch('/api/approvals/' + encodeURIComponent(a.id), {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
          body: JSON.stringify({ allow: true })
        });
        const denyBtn = document.createElement('button');
        denyBtn.className = 'btn-sm btn-no'; denyBtn.textContent = 'Deny';
        denyBtn.onclick = () => fetch('/api/approvals/' + encodeURIComponent(a.id), {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
          body: JSON.stringify({ allow: false })
        });
        row.appendChild(allowBtn); row.appendChild(denyBtn);
        wrap.appendChild(row);
        approvalsDiv.appendChild(wrap);
      });
    }

    async function boot() {
      const headers = { Authorization: 'Bearer ' + token };
      const [chData, botData, appData, tickData] = await Promise.all([
        fetch('/api/channels', { headers }).then(r => r.json()).catch(() => ({})),
        fetch('/api/bots', { headers }).then(r => r.json()).catch(() => ({})),
        fetch('/api/approvals', { headers }).then(r => r.json()).catch(() => ({})),
        fetch('/api/auth/ticket', { method: 'POST', headers }).then(r => r.json()).catch(() => ({})),
      ]);
      (chData.channels || []).forEach(c => {
        const opt = document.createElement('option');
        opt.value = c.id; opt.textContent = c.name + ' (channel)';
        botSel.appendChild(opt);
      });
      (botData.bots || []).forEach(b => {
        const opt = document.createElement('option');
        opt.value = b.id; opt.textContent = b.name + ' (' + (b.role || 'bot') + ')';
        botSel.appendChild(opt);
      });
      renderApprovals(appData.pendingApprovals || []);
      const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
      if (tickData.ticket && typeof WebSocket !== 'undefined') {
        const ws = new WebSocket(proto + location.host + '/ws?ticket=' + encodeURIComponent(tickData.ticket));
        ws.onopen = () => { document.getElementById('status').textContent = 'Connected (WebSocket live)'; };
        ws.onmessage = (e) => append(e.data);
      } else {
        const es = new EventSource('/events?token=' + encodeURIComponent(token));
        es.onopen = () => { document.getElementById('status').textContent = 'Connected (SSE live)'; };
        es.addEventListener('bot_event', (e) => append(e.data));
      }
    }
    boot();
    document.getElementById('send').onclick = async () => {
      const id = botSel.value || 'agent_yogatik';
      const text = document.getElementById('msg').value.trim();
      if (!text) return;
      document.getElementById('msg').value = '';
      append('You: ' + text);
      await fetch('/api/bots/' + encodeURIComponent(id) + '/message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ text }),
      });
    };
  </script>
</body>
</html>`
}

function guestHtmlPage(link) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Yogatik Shared Thread — ${String(link.title || 'Live Session').replace(/[<>&"]/g, '')}</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #0f172a; color: #f8fafc; margin: 0; padding: 16px; }
    .card { max-width: 640px; margin: 0 auto; background: #1e293b; border-radius: 12px; padding: 16px; border: 1px solid #334155; }
    h1 { font-size: 17px; margin: 0 0 6px; }
    .badge { font-size: 11px; color: #38bdf8; margin-bottom: 10px; }
    pre { background: #020617; padding: 12px; border-radius: 8px; overflow: auto; max-height: 320px; font-size: 12px; }
    input, button { width: 100%; box-sizing: border-box; padding: 10px; border-radius: 8px; border: 1px solid #475569; background: #0f172a; color: #f8fafc; margin-top: 8px; }
    button { background: #2563eb; border-color: #2563eb; font-weight: 600; cursor: pointer; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${String(link.title || 'Yogatik Live Thread').replace(/[<>&"]/g, '')}</h1>
    <div class="badge">Guest View (Read + Prompt Request Only · Expires in 24h)</div>
    <pre id="tx">Loading thread transcript…</pre>
    <input id="reqText" placeholder="Suggest a prompt (waits for host approval)..." />
    <button id="sendReq">Submit Request to Host</button>
  </div>
  <script>
    const params = new URLSearchParams(location.search);
    const g = params.get('g') || '';
    const tx = document.getElementById('tx');
    fetch('/api/guest/' + encodeURIComponent(g) + '/transcript')
      .then(r => r.json())
      .then(d => { tx.textContent = (d.entries || []).map(e => (e.author || e.role || 'event') + ': ' + (e.text || JSON.stringify(e))).join('\\n') || 'Waiting for activity…'; });
    const es = new EventSource('/events?guest=' + encodeURIComponent(g));
    es.addEventListener('bot_event', (e) => { tx.textContent += '\\n' + e.data; tx.scrollTop = tx.scrollHeight; });
    document.getElementById('sendReq').onclick = async () => {
      const text = document.getElementById('reqText').value.trim();
      if (!text) return;
      document.getElementById('reqText').value = '';
      await fetch('/api/guest/' + encodeURIComponent(g) + '/request', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text })
      });
      tx.textContent += '\\n[Request queued for host approval]: ' + text;
    };
  </script>
</body>
</html>`
}

async function handleHttpMcp(msg) {
  const { id, method, params } = msg || {}
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'yogatik-remote', version: app?.getVersion?.() || '60.0.0' },
      },
    }
  }
  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        tools: [
          { name: 'yogatik_status', description: 'Get Yogatik bots, channels, active routes, and pending approvals.', inputSchema: { type: 'object', properties: {} } },
          { name: 'yogatik_thread_list', description: 'List synced Yogatik threads/channels.', inputSchema: { type: 'object', properties: {} } },
          {
            name: 'yogatik_thread_read',
            description: 'Read recent NDJSON transcript entries for a thread/channel id.',
            inputSchema: { type: 'object', properties: { threadId: { type: 'string' } }, required: ['threadId'] },
          },
          {
            name: 'yogatik_thread_launch',
            description: 'Send a prompt into a Yogatik bot or channel.',
            inputSchema: { type: 'object', properties: { botId: { type: 'string' }, text: { type: 'string' } }, required: ['text'] },
          },
        ],
      },
    }
  }
  if (method === 'tools/call') {
    const toolName = params?.name
    const args = params?.arguments || {}
    if (toolName === 'yogatik_status') {
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(getHarnessStatus(), null, 2) }] } }
    }
    if (toolName === 'yogatik_thread_list') {
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify({ channels: cachedSnapshot.channels, threads: cachedSnapshot.threads, bots: cachedSnapshot.bots }, null, 2) }] },
      }
    }
    if (toolName === 'yogatik_thread_read') {
      const entries = readThreadTranscript(args.threadId || 'default').slice(-50)
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify({ entries }, null, 2) }] } }
    }
    return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'Use POST /api/bots/:id/message or active host dispatch for thread_launch' }] } }
  }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } }
}

function detectMultiRoutes() {
  return new Promise((resolve) => {
    const routes = [
      { kind: 'loopback', url: `http://127.0.0.1:${activePort}`, label: 'Localhost' },
    ]
    try {
      const ifaces = os.networkInterfaces()
      for (const [name, list] of Object.entries(ifaces || {})) {
        for (const info of list || []) {
          if (info.family === 'IPv4' && !info.internal) {
            routes.push({ kind: 'lan', url: `http://${info.address}:${activePort}`, label: `LAN (${name})` })
          }
        }
      }
    } catch { /* ignore */ }
    if (publicBaseUrl) {
      routes.push({ kind: 'public', url: publicBaseUrl, label: 'Configured Public URL' })
    }
    execFile('tailscale', ['status', '--json'], { timeout: 1500, windowsHide: true }, (err, stdout) => {
      if (!err && stdout) {
        try {
          const ts = JSON.parse(stdout)
          const dnsName = String(ts?.Self?.DNSName || '').replace(/\.$/, '')
          const tsIp = Array.isArray(ts?.TailscaleIPs) ? ts.TailscaleIPs.find(ip => !ip.includes(':')) : null
          if (dnsName) routes.push({ kind: 'tailscale', url: `https://${dnsName}`, label: `Tailscale MagicDNS (${dnsName})` })
          else if (tsIp) routes.push({ kind: 'tailscale', url: `http://${tsIp}:${activePort}`, label: `Tailscale IP (${tsIp})` })
        } catch { /* ignore */ }
      }
      resolve(routes)
    })
  })
}

function getValidGuestLink(token) {
  if (!token) return null
  const link = guestLinks.get(String(token))
  if (!link || !link.active) return null
  if (link.expiresAt < Date.now()) {
    link.active = false
    return null
  }
  return link
}

function startHarnessServer({ port = 8799, host = '127.0.0.1', publicUrl = '' } = {}, getWindow) {
  loadDevices()
  if (server) {
    return Promise.resolve(getHarnessStatus())
  }
  activePort = Number(port) || 8799
  activeHost = host || '127.0.0.1'
  publicBaseUrl = publicUrl || ''

  return new Promise((resolve, reject) => {
    const srv = http.createServer(async (req, res) => {
      try {
        const urlObj = new URL(req.url || '/', `http://${activeHost}:${activePort}`)
        const pathname = urlObj.pathname

        if (pathname === '/health' && req.method === 'GET') {
          return sendJson(res, 200, { ok: true, port: activePort, sseClients: sseClients.size, wsClients: wsClients.size })
        }

        // Guest link read/request routes (no full pairing token required; strictly scoped)
        if (pathname === '/guest' && req.method === 'GET') {
          const g = urlObj.searchParams.get('g') || ''
          const link = getValidGuestLink(g)
          if (!link) {
            res.writeHead(403, { 'Content-Type': 'text/plain' })
            return res.end('Guest link expired or revoked.')
          }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          return res.end(guestHtmlPage(link))
        }

        const gTxMatch = pathname.match(/^\/api\/guest\/([^/]+)\/transcript$/)
        if (gTxMatch && req.method === 'GET') {
          const link = getValidGuestLink(decodeURIComponent(gTxMatch[1]))
          if (!link) return sendJson(res, 403, { error: 'Guest link expired or revoked' })
          return sendJson(res, 200, { entries: readThreadTranscript(link.threadId).slice(-80) })
        }

        const gReqMatch = pathname.match(/^\/api\/guest\/([^/]+)\/request$/)
        if (gReqMatch && req.method === 'POST') {
          const link = getValidGuestLink(decodeURIComponent(gReqMatch[1]))
          if (!link) return sendJson(res, 403, { error: 'Guest link expired or revoked' })
          const body = await readJsonBody(req)
          const text = String(body.text || '').trim().slice(0, 8000)
          if (!text) return sendJson(res, 400, { error: 'text is required' })
          const reqEntry = {
            id: `greq_${Date.now()}`,
            threadId: link.threadId,
            guestId: link.id,
            author: String(body.author || 'Guest'),
            text,
            status: 'pending',
            createdAt: Date.now(),
          }
          guestRequests.unshift(reqEntry)
          if (guestRequests.length > 100) guestRequests.pop()
          const win = typeof getWindow === 'function' ? getWindow() : null
          if (win && !win.isDestroyed()) {
            safeSend(win, 'harness:inbound', { type: 'guest_request', ...reqEntry })
          }
          return sendJson(res, 202, { accepted: true, request: reqEntry })
        }

        // Scoped guest SSE stream
        if (pathname === '/events' && urlObj.searchParams.get('guest')) {
          const link = getValidGuestLink(urlObj.searchParams.get('guest'))
          if (!link) return sendJson(res, 403, { error: 'Guest link expired or revoked' })
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          })
          res.__guestThreadId = link.threadId
          res.write(formatSseEvent('connected', { ts: Date.now(), guest: true, threadId: link.threadId }))
          sseClients.add(res)
          req.on('close', () => sseClients.delete(res))
          return
        }

        if (pathname === '/pair' && req.method === 'GET') {
          if (!isAuthorized(req, urlObj)) {
            res.writeHead(401, { 'Content-Type': 'text/plain' })
            return res.end('Invalid or missing pairing token.')
          }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          return res.end(pairHtmlPage())
        }

        // Auth pairing code exchange for a new named device
        if (pathname === '/api/auth/pair-code' && req.method === 'POST') {
          const body = await readJsonBody(req)
          if (!verifyToken(String(body.code || '').trim(), pairingCode)) {
            return sendJson(res, 401, { error: 'Invalid pairing code' })
          }
          const devId = `dev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
          const devToken = generatePairingToken()
          const device = {
            id: devId,
            label: String(body.label || 'Remote Device').slice(0, 64),
            token: devToken,
            approved: !requireDeviceApproval,
            scopes: ['read', 'operate'],
            createdAt: Date.now(),
            lastSeenAt: Date.now(),
          }
          devices.set(devId, device)
          saveDevices()
          return sendJson(res, 200, { deviceId: devId, token: devToken, approved: device.approved })
        }

        const auth = isAuthorized(req, urlObj)
        if (!auth) {
          return sendJson(res, 401, { error: 'Unauthorized' })
        }

        if (pathname === '/api/auth/ticket' && req.method === 'POST') {
          const ticket = generateTicketId()
          tickets.set(ticket, {
            expiresAt: Date.now() + 90_000,
            deviceId: auth.deviceId,
            scopes: auth.scopes,
          })
          return sendJson(res, 200, { ticket, expiresInMs: 90_000 })
        }

        if (pathname === '/events' && req.method === 'GET') {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          })
          res.write(formatSseEvent('connected', { ts: Date.now() }))
          sseClients.add(res)
          req.on('close', () => sseClients.delete(res))
          return
        }

        if (pathname === '/mcp' && req.method === 'POST') {
          const body = await readJsonBody(req)
          if (body?.method === 'yogatik_thread_launch' || (body?.method === 'tools/call' && body?.params?.name === 'yogatik_thread_launch')) {
            const args = body?.params?.arguments || {}
            const win = typeof getWindow === 'function' ? getWindow() : null
            if (win && !win.isDestroyed() && args.text) {
              safeSend(win, 'harness:inbound', { type: 'message', botId: args.botId || 'agent_yogatik', text: String(args.text) })
            }
            return sendJson(res, 200, {
              jsonrpc: '2.0',
              id: body.id,
              result: { content: [{ type: 'text', text: JSON.stringify({ dispatched: true, botId: args.botId || 'agent_yogatik' }) }] },
            })
          }
          const reply = await handleHttpMcp(body)
          return sendJson(res, 200, reply)
        }

        if (pathname === '/api/bots' && req.method === 'GET') {
          return sendJson(res, 200, { bots: cachedSnapshot.bots || [] })
        }

        if (pathname === '/api/channels' && req.method === 'GET') {
          return sendJson(res, 200, { channels: cachedSnapshot.channels || [] })
        }

        if (pathname === '/api/approvals' && req.method === 'GET') {
          return sendJson(res, 200, { pendingApprovals: cachedSnapshot.pendingApprovals || [] })
        }

        const txMatch = pathname.match(/^\/api\/transcripts\/([^/]+)$/)
        if (txMatch && req.method === 'GET') {
          const threadId = decodeURIComponent(txMatch[1])
          return sendJson(res, 200, { entries: readThreadTranscript(threadId).slice(-80) })
        }

        const msgMatch = pathname.match(/^\/api\/bots\/([^/]+)\/message$/)
        if (msgMatch && req.method === 'POST') {
          const botId = decodeURIComponent(msgMatch[1])
          const body = await readJsonBody(req)
          const text = String(body.text || '').trim()
          if (!text) return sendJson(res, 400, { error: 'text is required' })
          appendTranscript(botId, { role: 'user', botId, text, source: 'harness' })
          broadcastEvent('bot_event', { type: 'inbound_message', botId, text }, { threadId: botId })
          const win = typeof getWindow === 'function' ? getWindow() : null
          if (win && !win.isDestroyed()) {
            safeSend(win, 'harness:inbound', { type: 'message', botId, text })
          }
          return sendJson(res, 202, { accepted: true, botId })
        }

        const appMatch = pathname.match(/^\/api\/approvals\/([^/]+)$/)
        if (appMatch && req.method === 'POST') {
          const approvalId = decodeURIComponent(appMatch[1])
          const body = await readJsonBody(req)
          const decision = body.allow ? 'allow' : 'deny'
          broadcastEvent('bot_event', { type: 'approval_decision', approvalId, decision })
          const win = typeof getWindow === 'function' ? getWindow() : null
          if (win && !win.isDestroyed()) {
            safeSend(win, 'harness:inbound', { type: 'approval', approvalId, allow: !!body.allow })
          }
          return sendJson(res, 200, { ok: true, approvalId, decision })
        }

        sendJson(res, 404, { error: 'Not found' })
      } catch (err) {
        sendJson(res, 500, { error: err.message })
      }
    })

    // RFC-6455 bidirectional WebSocket upgrade handler on /ws
    srv.on('upgrade', (req, socket) => {
      try {
        const urlObj = new URL(req.url || '/', `http://${activeHost}:${activePort}`)
        if (urlObj.pathname !== '/ws') {
          socket.destroy()
          return
        }
        const auth = isAuthorized(req, urlObj)
        if (!auth) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
          socket.destroy()
          return
        }
        const accept = computeWsAccept(req.headers['sec-websocket-key'])
        socket.write([
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${accept}`,
          '', '',
        ].join('\r\n'))

        const client = { socket, scopes: auth.scopes, deviceId: auth.deviceId, buf: Buffer.alloc(0) }
        wsClients.add(client)
        socket.write(encodeWsTextFrame({ event: 'connected', ts: Date.now(), deviceId: auth.deviceId }))

        socket.on('data', (chunk) => {
          client.buf = Buffer.concat([client.buf, chunk])
          const parsed = decodeWsFrames(client.buf)
          client.buf = parsed.rest
          if (parsed.error) { socket.destroy(); return }
          for (const frame of parsed.frames) {
            if (frame.opcode === 0x08) { wsClients.delete(client); socket.end(); return }
            if (frame.opcode === 0x09) { socket.write(encodeWsPongFrame(frame.payload)); continue }
            if (frame.opcode === 0x01) {
              try {
                const msg = JSON.parse(frame.payload.toString('utf8'))
                if (msg?.type === 'message' && msg.text) {
                  const botId = String(msg.botId || 'agent_yogatik')
                  appendTranscript(botId, { role: 'user', botId, text: String(msg.text), source: 'ws' })
                  broadcastEvent('bot_event', { type: 'inbound_message', botId, text: String(msg.text) }, { threadId: botId })
                  const win = typeof getWindow === 'function' ? getWindow() : null
                  if (win && !win.isDestroyed()) {
                    safeSend(win, 'harness:inbound', { type: 'message', botId, text: String(msg.text) })
                  }
                } else if (msg?.type === 'approval' && msg.approvalId) {
                  const win = typeof getWindow === 'function' ? getWindow() : null
                  if (win && !win.isDestroyed()) {
                    safeSend(win, 'harness:inbound', { type: 'approval', approvalId: msg.approvalId, allow: !!msg.allow })
                  }
                }
              } catch { /* ignore bad json */ }
            }
          }
        })
        socket.on('close', () => wsClients.delete(client))
        socket.on('error', () => wsClients.delete(client))
      } catch {
        try { socket.destroy() } catch { /* ignore */ }
      }
    })

    srv.on('error', (err) => {
      server = null
      reject(err)
    })

    srv.listen(activePort, activeHost, () => {
      server = srv
      resolve(getHarnessStatus())
    })
  })
}

function stopHarnessServer() {
  for (const res of sseClients) {
    try { res.end() } catch { /* ignore */ }
  }
  sseClients.clear()
  for (const c of wsClients) {
    try { c.socket.destroy() } catch { /* ignore */ }
  }
  wsClients.clear()
  if (server) {
    try { server.close() } catch { /* ignore */ }
    server = null
  }
  return getHarnessStatus()
}

function getHarnessStatus() {
  const base = publicBaseUrl ? String(publicBaseUrl).replace(/\/+$/, '') : `http://${activeHost}:${activePort}`
  return {
    running: Boolean(server),
    host: activeHost,
    port: activePort,
    clients: sseClients.size + wsClients.size,
    sseClients: sseClients.size,
    wsClients: wsClients.size,
    requireDeviceApproval,
    devicesCount: devices.size,
    guestLinksCount: Array.from(guestLinks.values()).filter(l => l.active && l.expiresAt > Date.now()).length,
    mcpUrl: `${base}/mcp`,
    pairingCode,
    pairingUrl: createPairingUrl({
      host: activeHost,
      port: activePort,
      token: pairingToken,
      publicUrl: publicBaseUrl,
    }),
  }
}

function registerHarnessIpc(getWindow) {
  loadDevices()

  ipcMain.handle('harness:start', async (_e, opts = {}) => {
    try {
      return { success: true, ...(await startHarnessServer(opts, getWindow)) }
    } catch (err) {
      return { success: false, error: err.message }
    }
  })

  ipcMain.handle('harness:stop', async () => ({
    success: true,
    ...stopHarnessServer(),
  }))

  ipcMain.handle('harness:status', async () => ({
    success: true,
    ...getHarnessStatus(),
  }))

  ipcMain.handle('harness:rotate-pairing', async (_e, { publicUrl } = {}) => {
    pairingToken = generatePairingToken()
    pairingCode = generatePairingCode()
    if (publicUrl !== undefined) publicBaseUrl = String(publicUrl || '')
    return { success: true, ...getHarnessStatus() }
  })

  ipcMain.handle('harness:publish', async (_e, { event = 'bot_event', payload = {}, threadId } = {}) => {
    if (threadId) appendTranscript(threadId, payload)
    broadcastEvent(event, payload, { threadId: threadId || null })
    return { success: true }
  })

  ipcMain.handle('harness:sync-snapshot', async (_e, snapshot = {}) => {
    cachedSnapshot = {
      bots: Array.isArray(snapshot.bots) ? snapshot.bots : cachedSnapshot.bots,
      channels: Array.isArray(snapshot.channels) ? snapshot.channels : cachedSnapshot.channels,
      threads: Array.isArray(snapshot.threads) ? snapshot.threads : cachedSnapshot.threads,
      pendingApprovals: Array.isArray(snapshot.pendingApprovals) ? snapshot.pendingApprovals : cachedSnapshot.pendingApprovals,
    }
    return { success: true }
  })

  ipcMain.handle('harness:read-transcript', async (_e, threadId) => ({
    success: true,
    entries: readThreadTranscript(threadId),
  }))

  ipcMain.handle('harness:create-guest-link', async (_e, { threadId, title } = {}) => {
    const token = generateGuestToken()
    const entry = {
      id: `guest_${Date.now()}`,
      token,
      threadId: String(threadId || 'default'),
      title: String(title || 'Shared Thread'),
      createdAt: Date.now(),
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      active: true,
    }
    guestLinks.set(token, entry)
    const url = createGuestUrl({ host: activeHost, port: activePort, guestToken: token, publicUrl: publicBaseUrl })
    return { success: true, link: { ...entry, url } }
  })

  ipcMain.handle('harness:list-guest-links', async () => ({
    success: true,
    links: Array.from(guestLinks.values())
      .filter(l => l.active && l.expiresAt > Date.now())
      .map(l => ({
        ...l,
        url: createGuestUrl({ host: activeHost, port: activePort, guestToken: l.token, publicUrl: publicBaseUrl }),
      })),
    requests: guestRequests.slice(0, 30),
  }))

  ipcMain.handle('harness:revoke-guest-link', async (_e, token) => {
    const entry = guestLinks.get(String(token || ''))
    if (entry) entry.active = false
    return { success: true }
  })

  ipcMain.handle('harness:list-devices', async () => ({
    success: true,
    requireDeviceApproval,
    devices: Array.from(devices.values()).map(({ token: _tok, ...meta }) => meta),
  }))

  ipcMain.handle('harness:approve-device', async (_e, { deviceId, approved = true } = {}) => {
    const dev = devices.get(String(deviceId || ''))
    if (!dev) return { success: false, error: 'Device not found' }
    dev.approved = Boolean(approved)
    saveDevices()
    return { success: true }
  })

  ipcMain.handle('harness:revoke-device', async (_e, deviceId) => {
    devices.delete(String(deviceId || ''))
    saveDevices()
    return { success: true }
  })

  ipcMain.handle('harness:set-require-approval', async (_e, flag) => {
    requireDeviceApproval = Boolean(flag)
    saveDevices()
    return { success: true, requireDeviceApproval }
  })

  ipcMain.handle('harness:detect-routes', async () => ({
    success: true,
    routes: await detectMultiRoutes(),
  }))
}

module.exports = {
  registerHarnessIpc,
  stopHarnessServer,
}
