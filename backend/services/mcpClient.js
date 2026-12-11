/**
 * Yogatik — MCP Client Service
 * Model Context Protocol integration for efficient, hassle-free external tool calls.
 *
 * Features:
 *  - Connection pooling (reuse MCP clients per connector, no reconnect per call)
 *  - Lazy connections (connect on first tool call)
 *  - Tool result caching with TTL (avoid redundant listTools round-trips)
 *  - In-flight request deduplication (identical concurrent calls share one promise)
 *  - Parallel batch execution across multiple connectors (Promise.all)
 *  - Auto-reconnect / health checks on stale connections
 *  - Secure credential storage (in-memory; extendable to encrypted at-rest)
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { WebSocketClientTransport } from '@modelcontextprotocol/sdk/client/websocket.js'

const TOOL_CACHE_TTL_MS = 5 * 60 * 1000 // 5 minutes
const HEALTH_CHECK_INTERVAL_MS = 30 * 1000 // 30 seconds

// In-flight deduplication: key = `${connectorId}:${toolName}:${JSON.stringify(args)}`
const inFlightCalls = new Map()

// Connector registry (in-memory; persisted by routes layer via MCPManager)
export class MCPConnector {
  constructor ({ id, name, transport, command, args = [], env = {}, url, headers = {}, auth }) {
    this.id = id
    this.name = name
    this.transport = transport // 'stdio' | 'sse' | 'streamableHttp' | 'websocket'
    this.command = command
    this.args = args
    this.env = env
    this.url = url
    this.headers = headers
    this.auth = auth // { type: 'bearer'|'apiKey'|'none', value, keyName }
    this.createdAt = Date.now()
    this.status = 'disconnected' // disconnected | connecting | connected | error
    this.lastError = null
    this.client = null
    this.transportInstance = null
    this.toolsCache = null
    this.toolsCacheAt = 0
  }
}

/**
 * MCPClientManager — manages the lifecycle of MCP client connections.
 */
export class MCPClientManager {
  constructor () {
    this.connectors = new Map() // id -> MCPConnector
    this.healthTimer = null
  }

  /* ---------- connector lifecycle ---------- */

  addConnector (connector) {
    if (this.connectors.has(connector.id)) {
      throw new Error(`Connector "${connector.id}" already exists`)
    }
    const c = new MCPConnector(connector)
    this.connectors.set(connector.id, c)
    return c
  }

  removeConnector (id) {
    const c = this.connectors.get(id)
    if (!c) return false
    this.disconnectConnector(id).catch(() => {})
    this.connectors.delete(id)
    return true
  }

  listConnectors () {
    return Array.from(this.connectors.values()).map(c => ({
      id: c.id,
      name: c.name,
      transport: c.transport,
      status: c.status,
      lastError: c.lastError,
      createdAt: c.createdAt,
      toolCount: c.toolsCache ? c.toolsCache.length : 0
    }))
  }

  getConnector (id) {
    const c = this.connectors.get(id)
    if (!c) return null
    return {
      id: c.id,
      name: c.name,
      transport: c.transport,
      status: c.status,
      lastError: c.lastError,
      createdAt: c.createdAt,
      toolCount: c.toolsCache ? c.toolsCache.length : 0
    }
  }

  /* ---------- transport factory ---------- */

  _buildTransport (c) {
    const headers = { ...c.headers }
    if (c.auth && c.auth.type === 'bearer' && c.auth.value) {
      headers.Authorization = `Bearer ${c.auth.value}`
    } else if (c.auth && c.auth.type === 'apiKey' && c.auth.value && c.auth.keyName) {
      headers[c.auth.keyName] = c.auth.value
    }

    switch (c.transport) {
      case 'stdio':
        return new StdioClientTransport({
          command: c.command,
          args: c.args,
          env: { ...process.env, ...c.env }
        })
      case 'sse':
        return new SSEClientTransport(new URL(c.url), { headers })
      case 'streamableHttp':
        return new StreamableHTTPClientTransport(new URL(c.url), { headers })
      case 'websocket':
        return new WebSocketClientTransport(new URL(c.url), { headers })
      default:
        throw new Error(`Unsupported MCP transport: ${c.transport}`)
    }
  }

  /* ---------- connection management ---------- */

  async _ensureConnected (id) {
    const c = this.connectors.get(id)
    if (!c) throw new Error(`Connector "${id}" not found`)

    if (c.status === 'connected' && c.client) return c

    if (c.status === 'connecting') {
      // Wait for an in-flight connection to complete
      for (let i = 0; i < 50; i++) {
        await new Promise(r => setTimeout(r, 100))
        if (c.status !== 'connecting') break
      }
      if (c.status === 'connected' && c.client) return c
      throw new Error(`Connector "${id}" failed to connect: ${c.lastError || 'timeout'}`)
    }

    c.status = 'connecting'
    c.lastError = null

    try {
      const transport = this._buildTransport(c)
      const client = new Client({
        name: 'yogatik-mcp-client',
        version: '1.0.0'
      })

      await client.connect(transport)
      c.client = client
      c.transportInstance = transport
      c.status = 'connected'
      c.lastError = null
      return c
    } catch (err) {
      c.status = 'error'
      c.lastError = err.message
      throw err
    }
  }

  async disconnectConnector (id) {
    const c = this.connectors.get(id)
    if (!c) return false
    try {
      if (c.client) {
        await c.client.close().catch(() => {})
      }
      if (c.transportInstance && typeof c.transportInstance.close === 'function') {
        await c.transportInstance.close().catch(() => {})
      }
    } catch (_) {}
    c.client = null
    c.transportInstance = null
    c.toolsCache = null
    c.toolsCacheAt = 0
    c.status = 'disconnected'
    return true
  }

  /* ---------- tools ---------- */

  async listTools (id, useCache = true) {
    const c = this.connectors.get(id)
    if (!c) throw new Error(`Connector "${id}" not found`)

    // Return cached tools if fresh
    if (useCache && c.toolsCache && Date.now() - c.toolsCacheAt < TOOL_CACHE_TTL_MS) {
      return c.toolsCache
    }

    await this._ensureConnected(id)
    const tools = await c.client.listTools()
    const toolList = tools.tools || []
    c.toolsCache = toolList
    c.toolsCacheAt = Date.now()
    return toolList
  }

  invalidateToolCache (id) {
    const c = this.connectors.get(id)
    if (c) {
      c.toolsCache = null
      c.toolsCacheAt = 0
    }
  }

  /* ---------- single tool call with dedup ---------- */

  async callTool ({ connectorId, name, arguments: args = {} }) {
    const dedupKey = `${connectorId}:${name}:${JSON.stringify(args ?? {})}`

    // Return shared promise if identical call is in flight
    if (inFlightCalls.has(dedupKey)) {
      return inFlightCalls.get(dedupKey)
    }

    const promise = this._executeCallTool(connectorId, name, args)
      .finally(() => inFlightCalls.delete(dedupKey))

    inFlightCalls.set(dedupKey, promise)
    return promise
  }

  async _executeCallTool (connectorId, name, args) {
    const c = this.connectors.get(connectorId)
    if (!c) throw new Error(`Connector "${connectorId}" not found`)

    await this._ensureConnected(connectorId)

    try {
      const result = await c.client.callTool({ name, arguments: args })
      return result
    } catch (err) {
      // On transport-level errors, mark connector unhealthy and invalidate cache
      c.lastError = err.message
      c.status = 'error'
      c.toolsCache = null
      c.toolsCacheAt = 0
      throw err
    }
  }

  /* ---------- parallel batch calls ---------- */

  async callBatch (calls) {
    // calls: [{ connectorId, name, arguments }]
    return Promise.all(calls.map(call => this.callTool(call)))
  }

  /* ---------- health / lifecycle ---------- */

  startHealthChecks () {
    if (this.healthTimer) return
    this.healthTimer = setInterval(() => {
      for (const [id, c] of this.connectors) {
        if (c.status === 'connected' && c.client) {
          // Lightweight probe: listTools is cheap and validates the channel
          c.client.listTools().catch(() => {
            c.status = 'error'
            c.lastError = 'health check failed'
          })
        }
      }
    }, HEALTH_CHECK_INTERVAL_MS).unref()
  }

  stopHealthChecks () {
    if (this.healthTimer) {
      clearInterval(this.healthTimer)
      this.healthTimer = null
    }
  }

  async shutdown () {
    this.stopHealthChecks()
    for (const id of Array.from(this.connectors.keys())) {
      await this.disconnectConnector(id).catch(() => {})
    }
    this.connectors.clear()
  }
}

export const mcpManager = new MCPClientManager()
