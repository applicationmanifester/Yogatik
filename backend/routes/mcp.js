/**
 * Yogatik — MCP (Model Context Protocol) Routes
 * Efficient, hassle-free external tool calls via MCP connectors.
 *
 * Endpoints:
 *  GET    /v1/mcp/connectors              — list connectors
 *  POST   /v1/mcp/connectors              — add a connector
 *  GET    /v1/mcp/connectors/:id          — get a connector
 *  DELETE /v1/mcp/connectors/:id          — remove a connector
 *  POST   /v1/mcp/connectors/:id/test     — test connection
 *  GET    /v1/mcp/connectors/:id/tools    — list tools from a connected server
 *  POST   /v1/mcp/call                    — execute a single tool call
 *  POST   /v1/mcp/batch                   — parallel tool calls across connectors
 *  POST   /v1/mcp/connectors/:id/invalidate-cache — refresh tool cache
 */

import express from 'express'
import { v4 as uuidv4 } from 'uuid'
import { authenticateToken } from '../auth.js'
import { mcpManager } from '../services/mcpClient.js'

const router = express.Router()

const VALID_TRANSPORTS = ['stdio', 'sse', 'streamableHttp', 'websocket']
const VALID_AUTH_TYPES = ['none', 'bearer', 'apiKey']

/** GET /v1/mcp/connectors — list all connectors */
router.get('/connectors', authenticateToken, (_req, res) => {
  try {
    const list = mcpManager.listConnectors()
    res.json({ connectors: list, count: list.length })
  } catch (err) {
    console.error('List MCP connectors error:', err)
    res.status(500).json({ error: 'Failed to list MCP connectors' })
  }
})

/** POST /v1/mcp/connectors — add a connector */
router.post('/connectors', authenticateToken, (req, res) => {
  try {
    const {
      name,
      transport,
      command,
      args = [],
      env = {},
      url,
      headers = {},
      auth = { type: 'none' }
    } = req.body

    if (!name || typeof name !== 'string') {
      return res.status(400).json({ error: 'Connector name is required' })
    }
    if (!transport || !VALID_TRANSPORTS.includes(transport)) {
      return res.status(400).json({ error: `Invalid transport. Must be one of: ${VALID_TRANSPORTS.join(', ')}` })
    }
    if (!VALID_AUTH_TYPES.includes(auth.type)) {
      return res.status(400).json({ error: `Invalid auth type. Must be one of: ${VALID_AUTH_TYPES.join(', ')}` })
    }

    // Transport-specific validation
    if (transport === 'stdio' && !command) {
      return res.status(400).json({ error: 'command is required for stdio transport' })
    }
    if (['sse', 'streamableHttp', 'websocket'].includes(transport) && !url) {
      return res.status(400).json({ error: `url is required for ${transport} transport` })
    }

    const id = uuidv4()
    const connector = {
      id,
      userId: req.user.userId,
      name,
      transport,
      command: command || null,
      args: Array.isArray(args) ? args : [],
      env: env || {},
      url: url || null,
      headers: headers || {},
      auth: auth || { type: 'none' },
      status: 'disconnected',
      createdAt: new Date().toISOString()
    }

    mcpManager.addConnector(connector)

    res.status(201).json({
      id,
      name,
      transport,
      status: 'disconnected',
      message: 'Connector added. Call test to verify connection.'
    })
  } catch (err) {
    console.error('Add MCP connector error:', err)
    res.status(500).json({ error: err.message || 'Failed to add MCP connector' })
  }
})

/** GET /v1/mcp/connectors/:id — get connector details */
router.get('/connectors/:id', authenticateToken, (req, res) => {
  try {
    const c = mcpManager.getConnector(req.params.id)
    if (!c) return res.status(404).json({ error: 'MCP connector not found' })
    res.json(c)
  } catch (err) {
    console.error('Get MCP connector error:', err)
    res.status(500).json({ error: 'Failed to get MCP connector' })
  }
})

/** DELETE /v1/mcp/connectors/:id — remove a connector */
router.delete('/connectors/:id', authenticateToken, (req, res) => {
  try {
    const removed = mcpManager.removeConnector(req.params.id)
    if (!removed) return res.status(404).json({ error: 'MCP connector not found' })
    res.json({ message: 'MCP connector removed' })
  } catch (err) {
    console.error('Remove MCP connector error:', err)
    res.status(500).json({ error: 'Failed to remove MCP connector' })
  }
})

/** POST /v1/mcp/connectors/:id/test — test connection to an MCP server */
router.post('/connectors/:id/test', authenticateToken, async (req, res) => {
  try {
    await mcpManager._ensureConnected(req.params.id)
    const c = mcpManager.getConnector(req.params.id)
    // Prime the tool cache so the UI can immediately show available tools
    await mcpManager.listTools(req.params.id, false)
    res.json({
      connected: true,
      connectorId: req.params.id,
      status: c.status,
      toolCount: c.toolCount
    })
  } catch (err) {
    console.error(`MCP test connection error (${req.params.id}):`, err)
    res.status(400).json({
      connected: false,
      connectorId: req.params.id,
      error: err.message || 'Connection failed'
    })
  }
})

/** GET /v1/mcp/connectors/:id/tools — list available tools from a server */
router.get('/connectors/:id/tools', authenticateToken, async (req, res) => {
  try {
    const { useCache } = req.query
    const tools = await mcpManager.listTools(req.params.id, useCache !== 'false')
    res.json({ connectorId: req.params.id, tools, count: tools.length })
  } catch (err) {
    console.error(`List MCP tools error (${req.params.id}):`, err)
    res.status(400).json({
      connectorId: req.params.id,
      error: err.message || 'Failed to list tools'
    })
  }
})

/** POST /v1/mcp/call — execute a single tool call */
router.post('/call', authenticateToken, async (req, res) => {
  try {
    const { connectorId, name, arguments: args = {} } = req.body
    if (!connectorId || !name) {
      return res.status(400).json({ error: 'connectorId and name are required' })
    }
    const result = await mcpManager.callTool({ connectorId, name, arguments: args })
    res.json({ connectorId, tool: name, result })
  } catch (err) {
    console.error(`MCP call error (${req.body?.connectorId}:${req.body?.name}):`, err)
    res.status(400).json({
      connectorId: req.body?.connectorId,
      tool: req.body?.name,
      error: err.message || 'Tool call failed'
    })
  }
})

/** POST /v1/mcp/batch — parallel tool calls across connectors */
router.post('/batch', authenticateToken, async (req, res) => {
  try {
    const { calls = [] } = req.body
    if (!Array.isArray(calls) || calls.length === 0) {
      return res.status(400).json({ error: 'calls array is required' })
    }
    if (calls.length > 50) {
      return res.status(400).json({ error: 'Maximum 50 parallel calls per batch' })
    }

    const results = await mcpManager.callBatch(calls)

    const succeeded = results.filter(r => r && !r.isError).length
    const failed = results.length - succeeded

    res.json({
      total: results.length,
      succeeded,
      failed,
      results
    })
  } catch (err) {
    console.error('MCP batch error:', err)
    res.status(500).json({ error: err.message || 'Batch call failed' })
  }
})

/** POST /v1/mcp/connectors/:id/invalidate-cache — refresh tool cache */
router.post('/connectors/:id/invalidate-cache', authenticateToken, (req, res) => {
  try {
    mcpManager.invalidateToolCache(req.params.id)
    res.json({ message: 'Tool cache invalidated' })
  } catch (err) {
    res.status(500).json({ error: 'Failed to invalidate cache' })
  }
})

export default router
