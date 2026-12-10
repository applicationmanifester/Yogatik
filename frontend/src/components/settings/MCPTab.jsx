/**
 * Yogatik — MCP Settings Tab
 * Manage Model Context Protocol connectors and call external tools hassle-free.
 *
 * Features:
 *  - Add/remove connectors (stdio, sse, streamableHttp, websocket)
 *  - Test connections with real-time status
 *  - Browse available tools per connector
 *  - Call individual tools with JSON args
 *  - Batch-call multiple tools in parallel
 */

import React, { useState, useEffect, useCallback } from 'react'
import {
  Plug2, Plus, Trash2, Play, RefreshCw, Link,
  CheckCircle2, XCircle, AlertTriangle, Clock, Terminal, Globe,
  Wifi, Zap, Database, ChevronRight
} from 'lucide-react'
import {
  listMcpConnectors,
  addMcpConnector,
  removeMcpConnector,
  testMcpConnector,
  listMcpTools,
  callMcpTool,
  callMcpBatch,
  invalidateMcpToolCache
} from '../../api'

const TRANSPORTS = [
  { value: 'stdio', label: 'Stdio (local command)', icon: Terminal },
  { value: 'sse', label: 'SSE (server-sent events)', icon: Globe },
  { value: 'streamableHttp', label: 'Streamable HTTP', icon: Wifi },
  { value: 'websocket', label: 'WebSocket', icon: Link }
]

export function MCPTab () {
  const [connectors, setConnectors] = useState([])
  const [loading, setLoading] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)

  const [expandedIds, setExpandedIds] = useState(new Set())
  const [toolCache, setToolCache] = useState({})
  const [testingId, setTestingId] = useState(null)
  const [callingKeys, setCallingKeys] = useState(new Set())

  const [openAdd, setOpenAdd] = useState(false)
  const [form, setForm] = useState({
    name: '',
    transport: 'stdio',
    command: '',
    args: '',
    url: '',
    headers: '{}',
    authType: 'none',
    authValue: '',
    authKeyName: ''
  })

  const [callConnectorId, setCallConnectorId] = useState(null)
  const [callToolName, setCallToolName] = useState('')
  const [callArgs, setCallArgs] = useState('{}')
  const [callResult, setCallResult] = useState(null)

  const [batchCalls, setBatchCalls] = useState([
    { connectorId: '', name: '', arguments: '{}' }
  ])
  const [batchResult, setBatchResult] = useState(null)

  const fetchConnectors = useCallback(async () => {
    setLoading(true)
    try {
      const data = await listMcpConnectors()
      setConnectors(data.connectors || [])
    } catch (err) {
      console.error('MCP list error:', err)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchConnectors()
  }, [fetchConnectors, refreshKey])

  const toggleExpand = (id) => {
    setExpandedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    if (!expandedIds.has(id)) loadTools(id)
  }

  const loadTools = async (id) => {
    try {
      const data = await listMcpTools(id, true)
      setToolCache(prev => ({ ...prev, [id]: data.tools || [] }))
    } catch (err) {
      console.error(`MCP tools error for ${id}:`, err)
    }
  }

  const handleAdd = async (e) => {
    e.preventDefault()
    try {
      const payload = {
        name: form.name.trim(),
        transport: form.transport,
        auth: form.authType === 'none'
          ? { type: 'none' }
          : form.authType === 'bearer'
            ? { type: 'bearer', value: form.authValue.trim() }
            : { type: 'apiKey', value: form.authValue.trim(), keyName: form.authKeyName.trim() }
      }

      if (form.transport === 'stdio') {
        payload.command = form.command.trim()
        payload.args = form.args.trim().split(/\s+/).filter(Boolean)
      } else {
        payload.url = form.url.trim()
        payload.headers = form.headers.trim() ? JSON.parse(form.headers.trim()) : {}
      }

      await addMcpConnector(payload)
      setForm({
        name: '', transport: 'stdio', command: '', args: '', url: '',
        headers: '{}', authType: 'none', authValue: '', authKeyName: ''
      })
      setOpenAdd(false)
      setRefreshKey(k => k + 1)
    } catch (err) {
      alert(err.message || 'Failed to add connector')
    }
  }

  const handleRemove = async (id) => {
    if (!window.confirm('Remove this MCP connector?')) return
    try {
      await removeMcpConnector(id)
      setRefreshKey(k => k + 1)
      setToolCache(prev => { const next = { ...prev }; delete next[id]; return next })
      if (callConnectorId === id) setCallConnectorId(null)
    } catch (err) {
      alert(err.message || 'Failed to remove connector')
    }
  }

  const handleTest = async (id) => {
    setTestingId(id)
    try {
      const result = await testMcpConnector(id)
      if (result.connected) {
        setToolCache(prev => ({ ...prev, [id]: (result.tools || []).map(t => t.name) }))
        setRefreshKey(k => k + 1)
      } else {
        alert(`Connection failed: ${result.error || 'unknown error'}`)
      }
    } catch (err) {
      alert(err.message || 'Connection test failed')
    } finally {
      setTestingId(null)
    }
  }

  const handleCallTool = async (e) => {
    e.preventDefault()
    if (!callConnectorId || !callToolName) return
    const key = `${callConnectorId}:${callToolName}`
    setCallingKeys(prev => new Set([...prev, key]))
    setCallResult(null)
    try {
      const args = callArgs.trim() ? JSON.parse(callArgs.trim()) : {}
      const data = await callMcpTool({ connectorId: callConnectorId, name: callToolName, arguments: args })
      setCallResult(data.result)
    } catch (err) {
      setCallResult({ error: err.message || 'Tool call failed' })
    } finally {
      setCallingKeys(prev => { const next = new Set(prev); next.delete(key); return next })
    }
  }

  const handleBatch = async (e) => {
    e.preventDefault()
    const valid = batchCalls.filter(c => c.connectorId && c.name)
    if (valid.length === 0) return
    setCallingKeys(prev => new Set([...prev, ...valid.map(c => `${c.connectorId}:${c.name}`)]))
    setBatchResult(null)
    try {
      const parsed = valid.map(c => ({
        connectorId: c.connectorId,
        name: c.name,
        arguments: c.arguments.trim() ? JSON.parse(c.arguments.trim()) : {}
      }))
      const data = await callMcpBatch(parsed)
      setBatchResult(data)
    } catch (err) {
      setBatchResult({ error: err.message || 'Batch call failed' })
    } finally {
      setCallingKeys(prev => valid.reduce((acc, c) => { const next = new Set(acc); next.delete(`${c.connectorId}:${c.name}`); return next }, prev))
    }
  }

  const statusIcon = (status) => {
    switch (status) {
      case 'connected': return <CheckCircle2 size={13} className="text-green-500" />
      case 'connecting': return <Clock size={13} className="text-yellow-500 animate-spin" />
      case 'error': return <XCircle size={13} className="text-red-500" />
      default: return <AlertTriangle size={13} className="text-gray-400" />
    }
  }

  const transportIcon = (transport) => {
    const t = TRANSPORTS.find(t => t.value === transport)
    return t ? <t.icon size={13} className="text-gray-400 mr-2" /> : <Plug2 size={13} className="text-gray-400 mr-2" />
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">MCP Connectors</h2>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Connect Yogatik to external Model Context Protocol servers (GitHub, Slack, Google Drive, etc.)
            and call their tools directly from chat.
          </p>
        </div>
        <button
          onClick={() => setOpenAdd(true)}
          className="flex items-center gap-2 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-sm rounded-md transition"
        >
          <Plus size={14} /> Add Connector
        </button>
      </div>

      <div className="bg-gray-50 border border-gray-200 rounded-xl p-4 dark:bg-gray-800 dark:border-gray-700">
        {loading ? (
          <div className="flex items-center justify-center py-8 text-gray-500">
            <Clock size={18} className="animate-spin mr-2" /> Loading connectors…
          </div>
        ) : connectors.length === 0 ? (
          <div className="text-center py-12">
            <Plug2 size={48} className="mx-auto text-gray-400 mb-3" />
            <h3 className="font-medium text-gray-900 dark:text-white">No MCP connectors yet</h3>
            <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
              Add your first MCP server to start calling external tools from Yogatik.
            </p>
            <button
              onClick={() => setOpenAdd(true)}
              className="mt-4 inline-flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm rounded-md transition"
            >
              <Plus size={14} /> Add Connector
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {connectors.map((c) => {
              const expanded = expandedIds.has(c.id)
              const tools = toolCache[c.id] || []
              const isTesting = testingId === c.id
              return (
                <div key={c.id} className="border border-gray-200 dark:border-gray-700 rounded-lg overflow-hidden">
                  <div className="flex items-center justify-between px-4 py-3 bg-gray-50 dark:bg-gray-800/50 cursor-pointer" onClick={() => toggleExpand(c.id)}>
                    <div className="flex items-center gap-3">
                      {transportIcon(c.transport)}
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-gray-900 dark:text-white">{c.name}</span>
                          {statusIcon(c.status)}
                        </div>
                        <div className="text-xs text-gray-500 dark:text-gray-400">{c.transport}</div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-mono text-gray-400">{c.id.slice(0, 8)}…</span>
                      <button
                        onClick={(e) => { e.stopPropagation(); handleTest(c.id) }}
                        disabled={isTesting}
                        className={`px-2 py-1 rounded text-xs transition ${isTesting ? 'opacity-50 cursor-not-allowed' : 'hover:bg-gray-200 dark:hover:bg-gray-700'}`}
                        title="Test connection"
                      >
                        {isTesting ? <Clock size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                      </button>
                      <button
                        onClick={(e) => { e.stopPropagation(); handleRemove(c.id) }}
                        className="p-1.5 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-md transition"
                        title="Remove"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>

                  {expanded && (
                    <div className="px-4 py-3 border-t border-gray-200 dark:border-gray-700 bg-gray-50/30 dark:bg-gray-800/30 space-y-4">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <Database size={14} className="text-gray-500" />
                          <span className="font-medium text-gray-700 dark:text-gray-300">Available Tools ({tools.length})</span>
                        </div>
                        {!tools.length && (
                          <button
                            onClick={() => loadTools(c.id)}
                            className="text-xs text-blue-600 hover:text-blue-700"
                          >
                            Refresh tools
                          </button>
                        )}
                      </div>

                      {tools.length > 0 && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2 mt-2">
                          {tools.map((t) => (
                            <button
                              key={t}
                              onClick={() => {
                                setCallConnectorId(c.id)
                                setCallToolName(t)
                              }}
                              className="px-3 py-2 text-left text-xs bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-600 rounded hover:bg-blue-50 dark:hover:bg-blue-900/20 transition"
                            >
                              <span className="font-mono text-gray-700 dark:text-gray-300">{t}</span>
                              <ChevronRight size={11} className="ml-auto text-gray-400" />
                            </button>
                          ))}
                        </div>
                      )}

                      {callConnectorId === c.id && (
                        <div className="mt-3 pt-3 border-t border-gray-200 dark:border-gray-700 space-y-3">
                          <div className="flex items-center gap-2">
                            <Play size={14} className="text-blue-600" />
                            <span className="font-medium text-gray-700 dark:text-gray-300">Call Tool</span>
                          </div>
                          <div className="space-y-2">
                            <label className="text-xs font-medium text-gray-500">Tool</label>
                            <input
                              type="text"
                              value={callToolName}
                              readOnly
                              className="w-full px-3 py-1.5 bg-gray-100 dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded text-sm"
                            />
                            <label className="text-xs font-medium text-gray-500">Arguments (JSON)</label>
                            <textarea
                              value={callArgs}
                              onChange={(e) => setCallArgs(e.target.value)}
                              rows={3}
                              placeholder='{"key": "value"}'
                              className="w-full px-3 py-1.5 bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded text-sm font-mono focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none"
                            ></textarea>
                            <button
                              onClick={handleCallTool}
                              disabled={callingKeys.has(`${c.id}:${callToolName}`)}
                              className={`w-full px-3 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 disabled:cursor-not-allowed text-white text-sm rounded transition ${callingKeys.has(`${c.id}:${callToolName}`) ? 'opacity-60' : ''}`}
                            >
                              {callingKeys.has(`${c.id}:${callToolName}`) ? 'Calling…' : 'Execute Tool'}
                            </button>
                          </div>
                          {callResult && (
                            <div className="pt-2 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded p-3">
                              <div className="flex items-center justify-between mb-1">
                                <span className="text-xs font-medium text-gray-500">Result</span>
                                <button
                                  onClick={() => navigator.clipboard.writeText(JSON.stringify(callResult, null, 2)).then(() => alert('Copied to clipboard'))}
                                  className="text-xs text-blue-600 hover:text-blue-700"
                                >
                                  Copy
                                </button>
                              </div>
                              <pre className="text-xs overflow-x-auto bg-white dark:bg-gray-900 p-2 rounded border border-gray-200 dark:border-gray-600 max-h-96">
                                {typeof callResult === 'string' ? callResult : JSON.stringify(callResult, null, 2)}
                              </pre>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      <details className="border border-gray-200 dark:border-gray-700 rounded-lg overflow-hidden">
        <summary className="flex items-center justify-between px-4 py-3 cursor-pointer list-none bg-gray-50 dark:bg-gray-800/50">
          <div className="flex items-center gap-2">
            <Zap size={15} className="text-yellow-500" />
            <span className="font-medium text-gray-900 dark:text-white">Parallel Batch Tool Calls</span>
          </div>
        </summary>
        <div className="p-4 space-y-4">
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Execute multiple tool calls across different connectors in parallel.
          </p>
          <div className="space-y-3">
            {batchCalls.map((call, i) => (
              <div key={i} className="flex gap-2">
                <select
                  value={call.connectorId}
                  onChange={(e) => {
                    const next = [...batchCalls]
                    next[i] = { ...next[i], connectorId: e.target.value }
                    setBatchCalls(next)
                  }}
                  className="flex-1 px-4 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-600 rounded text-sm"
                >
                  <option value="">Select connector</option>
                  {connectors.map(c => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
                <input
                  type="text"
                  value={call.name}
                  onChange={(e) => {
                    const next = [...batchCalls]
                    next[i] = { ...next[i], name: e.target.value }
                    setBatchCalls(next)
                  }}
                  placeholder="tool name"
                  className="flex-1 px-4 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-600 rounded text-sm font-mono"
                />
                <input
                  type="text"
                  value={call.arguments}
                  onChange={(e) => {
                    const next = [...batchCalls]
                    next[i] = { ...next[i], arguments: e.target.value }
                    setBatchCalls(next)
                  }}
                  placeholder='{"arg": "val"}'
                  className="flex-1 px-4 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-600 rounded text-sm font-mono"
                />
                <button
                  onClick={() => {
                    if (batchCalls.length <= 1) return
                    setBatchCalls(batchCalls.filter((_, idx) => idx !== i))
                  }}
                  className="p-4 text-red-500 hover:bg-red-50 rounded-md"
                >
                  <Trash2 size={16} />
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() => setBatchCalls([...batchCalls, { connectorId: '', name: '', arguments: '{}' }])}
              className="text-xs text-blue-600 hover:text-blue-700 flex items-center gap-1"
            >
              <Plus size={13} /> Add call
            </button>
          </div>
          <button
            onClick={handleBatch}
            disabled={batchCalls.some(c => !c.connectorId || !c.name) || callingKeys.size > 0}
            className={`w-full px-4 py-2 bg-yellow-500 hover:bg-yellow-600 disabled:opacity-60 disabled:cursor-not-allowed text-white font-medium rounded transition ${callingKeys.size > 0 ? 'opacity-60' : ''}`}
          >
            {callingKeys.size > 0 ? 'Executing batch…' : 'Run Batch (Parallel)'}
          </button>
          {batchResult && (
              <div className="mt-4 pt-4 border-t border-gray-200 dark:border-gray-700 space-y-2">
                <div className="flex items-center gap-2 mb-2">
                  <Zap size={14} className="text-yellow-600" />
                  <span className="font-medium text-gray-700 dark:text-gray-300">Batch Result</span>
                </div>
              {batchResult.error ? (
                <div className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20 p-2 rounded">
                  {batchResult.error}
                </div>
              ) : (
                <>
                  <div className="flex gap-4 text-xs mb-2">
                    <span>Total: <span className="font-medium">{batchResult.total}</span></span>
                    <span className="text-green-600 dark:text-green-400">Succeeded: <span className="font-medium">{batchResult.succeeded}</span></span>
                    <span className="text-red-600 dark:text-red-400">Failed: <span className="font-medium">{batchResult.failed}</span></span>
                  </div>
                  <pre className="text-xs overflow-x-auto bg-white dark:bg-gray-900 p-2 rounded border border-gray-200 dark:border-gray-600 max-h-96">
                    {JSON.stringify(batchResult.results, null, 2)}
                  </pre>
                </>
              )}
            </div>
          )}
        </div>
      </details>

      {openAdd && (
        <div className="fixed inset-0 z-50 flex items-center justify-center" role="dialog" aria-modal="true">
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm" onClick={() => setOpenAdd(false)} />
          <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-600 rounded-xl p-6 w-full max-w-md shadow-xl relative z-50">
            <h3 className="text-lg font-bold text-gray-900 dark:text-white mb-4">Add MCP Connector</h3>
            <form onSubmit={handleAdd} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Connector Name</label>
                <input
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder='e.g. GitHub MCP Server'
                  className=""
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Transport</label>
                <select
                  value={form.transport}
                  onChange={(e) => setForm({ ...form, transport: e.target.value })}
                  className=""
                >
                  {TRANSPORTS.map(t => (
                    <option key={t.value} value={t.value}>{t.label}</option>
                  ))}
                </select>
              </div>

              {form.transport === 'stdio' && (
                <>
                  <div>
                    <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Command</label>
                    <input
                      value={form.command}
                      onChange={(e) => setForm({ ...form, command: e.target.value })}
                      placeholder='e.g. npx -y @modelcontextprotocol/server-filesystem'
                      className=""
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Args (space-separated)</label>
                    <input
                      value={form.args}
                      onChange={(e) => setForm({ ...form, args: e.target.value })}
                      placeholder='e.g. --root /tmp --read-only'
                      className=""
                    />
                  </div>
                </>
              )}

              {(form.transport === 'sse' || form.transport === 'streamableHttp' || form.transport === 'websocket') && (
                <>
                  <div>
                    <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Server URL</label>
                    <input
                      value={form.url}
                      onChange={(e) => setForm({ ...form, url: e.target.value })}
                      placeholder='https://mcp.example.com/mcp'
                      className=""
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Headers (JSON)</label>
                    <input
                      value={form.headers}
                      onChange={(e) => setForm({ ...form, headers: e.target.value })}
                      placeholder='{"Authorization": "Bearer ..."}'
                      className=""
                    />
                  </div>
                </>
              )}

              <div>
                <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Authentication</label>
                <select
                  value={form.authType}
                  onChange={(e) => setForm({ ...form, authType: e.target.value })}
                  className=""
                >
                  <option value="none">No Auth</option>
                  <option value="bearer">Bearer Token</option>
                  <option value="apiKey">API Key</option>
                </select>
              </div>

              {form.authType === 'bearer' && (
                <div>
                  <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Token</label>
                  <input
                    type="password"
                    value={form.authValue}
                    onChange={(e) => setForm({ ...form, authValue: e.target.value })}
                    placeholder='sk-or-v1-...'
                    className=""
                  />
                </div>
              )}

              {form.authType === 'apiKey' && (
                <>
                  <div>
                    <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">API Key</label>
                    <input
                      type="password"
                      value={form.authValue}
                      onChange={(e) => setForm({ ...form, authValue: e.target.value })}
                      placeholder='key-value'
                      className=""
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Header Name</label>
                    <input
                      value={form.authKeyName}
                      onChange={(e) => setForm({ ...form, authKeyName: e.target.value })}
                      placeholder='X-API-KEY'
                      className=""
                    />
                  </div>
                </>
              )}

              <div className="flex justify-end gap-2 mt-4">
                <button
                  type="button"
                  onClick={() => setOpenAdd(false)}
                  className=""
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className=""
                >
                  Add Connector
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
