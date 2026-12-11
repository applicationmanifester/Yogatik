import React, { useState, useEffect, useRef, useMemo } from 'react'
import {
  Workflow, Play, Square, Plus, Trash2, Download, Upload, Shuffle,
  X, Cpu, Sparkles, Image as ImageIcon, Film, CheckCircle2, AlertTriangle, Code2,
  ZoomIn, ZoomOut, RotateCcw, Save, ArrowRightCircle, Brush,
} from 'lucide-react'
import {
  NODE_CATALOG,
  WORKFLOW_PRESETS,
  PORT_COLORS,
  LOCAL_DIFFUSION_PRESETS,
  localDiffusionStatus,
  executeNodeWorkflow,
  cancelLocalDiffusion,
  stepWorkflowSeeds,
  getSavedNodeWorkflows,
  saveCustomNodeWorkflow,
  deleteCustomNodeWorkflow,
} from '../localDiffusion'

import { Button } from '../design-system/components/Button'
import { Input } from '../design-system/components/Input'
import { useToast } from '../hooks/useToast'

function clonePreset(presetKey, savedMap = {}) {
  const base = WORKFLOW_PRESETS[presetKey] || savedMap[presetKey] || WORKFLOW_PRESETS.txt2img
  return {
    id: base.id,
    name: base.name,
    nodes: base.nodes.map(n => ({ ...n, values: { ...(n.values || {}) } })),
    links: base.links.map(l => ({ ...l })),
  }
}

export function NodeWorkflowStudio({ isOpen, onClose, onOpenVideoStudio, onOpenModelSetup }) {
  const { show: pushToast } = useToast()
  const [savedWorkflows, setSavedWorkflows] = useState(() => getSavedNodeWorkflows())
  const [presetKey, setPresetKey] = useState('txt2img')
  const [graph, setGraph] = useState(() => clonePreset('txt2img'))
  const [engine, setEngine] = useState('auto')
  const [localStatus, setLocalStatus] = useState(null)
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState(null)
  const [error, setError] = useState('')
  const [outputs, setOutputs] = useState([])
  const [pendingWire, setPendingWire] = useState(null) // { nodeId, slotIdx, type }
  const [showAddMenu, setShowAddMenu] = useState(false)
  const [showJsonModal, setShowJsonModal] = useState(false)
  const [jsonText, setJsonText] = useState('')
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [saveName, setSaveName] = useState('')
  const [showSaveBar, setShowSaveBar] = useState(false)
  const [batchCount, setBatchCount] = useState(1)
  const [maskEditor, setMaskEditor] = useState(null) // { nodeId, bgUrl }
  const [brushSize, setBrushSize] = useState(28)

  const dragRef = useRef(null)
  const panRef = useRef(null)
  const canvasRef = useRef(null)
  const maskCanvasRef = useRef(null)
  const maskDrawingRef = useRef(false)
  const cancelBatchRef = useRef(false)

  useEffect(() => {
    if (!isOpen) return
    localDiffusionStatus().then(setLocalStatus).catch(() => {})
  }, [isOpen])

  useEffect(() => {
    const onMove = (e) => {
      if (panRef.current) {
        const { startX, startY, origX, origY } = panRef.current
        setPan({ x: Math.round(origX + (e.clientX - startX)), y: Math.round(origY + (e.clientY - startY)) })
        return
      }
      if (!dragRef.current) return
      const { nodeId, startX, startY, origX, origY, scale } = dragRef.current
      const dx = (e.clientX - startX) / (scale || 1)
      const dy = (e.clientY - startY) / (scale || 1)
      setGraph(g => ({
        ...g,
        nodes: g.nodes.map(n => n.id === nodeId
          ? { ...n, x: Math.max(10, Math.round(origX + dx)), y: Math.max(10, Math.round(origY + dy)) }
          : n),
      }))
    }
    const onUp = () => {
      dragRef.current = null
      panRef.current = null
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [])

  const modelChoices = useMemo(() => {
    const installed = [
      ...(localStatus?.checkpoints || []),
      ...(localStatus?.diffusersModels || []),
      ...(localStatus?.videoModels || []),
    ]
    const presets = LOCAL_DIFFUSION_PRESETS.map(p => p.repo)
    return [...new Set([...installed, ...presets])]
  }, [localStatus])

  if (!isOpen) return null

  const selectPreset = (key) => {
    setPresetKey(key)
    setGraph(clonePreset(key, savedWorkflows))
    setError('')
    setPendingWire(null)
  }

  const updateNodeVal = (nodeId, key, value) => {
    setGraph(g => ({
      ...g,
      nodes: g.nodes.map(n => n.id === nodeId
        ? { ...n, values: { ...(n.values || {}), [key]: value } }
        : n),
    }))
  }

  const addNode = (nodeType) => {
    const spec = NODE_CATALOG[nodeType]
    if (!spec) return
    const nextId = String(Math.max(0, ...graph.nodes.map(n => Number(n.id) || 0)) + 1)
    const values = {}
    for (const f of spec.fields || []) values[f.key] = f.default
    setGraph(g => ({
      ...g,
      nodes: [
        ...g.nodes,
        { id: nextId, type: nodeType, x: 180 + (g.nodes.length % 4) * 55, y: 120 + (g.nodes.length % 4) * 40, values },
      ],
    }))
    setShowAddMenu(false)
  }

  const deleteNode = (nodeId) => {
    setGraph(g => ({
      ...g,
      nodes: g.nodes.filter(n => n.id !== nodeId),
      links: g.links.filter(l => l.fromNode !== nodeId && l.toNode !== nodeId),
    }))
  }

  const connectInput = (toNode, toSlot, expectedType) => {
    if (!pendingWire) return
    if (pendingWire.nodeId === toNode) { setPendingWire(null); return }
    if (pendingWire.type !== expectedType) {
      const msg = `Type mismatch: cannot connect ${pendingWire.type} to ${expectedType}.`
      setError(msg)
      pushToast(msg, { variant: 'error', duration: 4000 })
      setPendingWire(null)
      return
    }
    setError('')
    setGraph(g => ({
      ...g,
      links: [
        ...g.links.filter(l => !(l.toNode === toNode && l.toSlot === toSlot)),
        {
          id: `l_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          fromNode: pendingWire.nodeId,
          fromSlot: pendingWire.slotIdx,
          toNode,
          toSlot,
        },
      ],
    }))
    setPendingWire(null)
  }

  const removeLink = (linkId) => {
    setGraph(g => ({ ...g, links: g.links.filter(l => l.id !== linkId) }))
  }

  const handleQueuePrompt = async () => {
    setRunning(true)
    cancelBatchRef.current = false
    setError('')
    let currentGraph = graph
    try {
      const total = Math.max(1, Math.min(4, Number(batchCount) || 1))
      for (let runIdx = 0; runIdx < total; runIdx++) {
        if (cancelBatchRef.current) break
        setProgress({
          phase: 'starting',
          percent: 5,
          message: total > 1 ? `Running variation ${runIdx + 1} of ${total}…` : 'Compiling workflow graph…',
        })
        const res = await executeNodeWorkflow({
          canvas: currentGraph,
          engine,
          onProgress: (p) => setProgress(total > 1 ? { ...p, message: `[${runIdx + 1}/${total}] ${p?.message || p?.phase || 'Running…'}` } : p),
        })
        if (!res.success) {
          const msg = res.error || 'Workflow execution failed.'
          setError(msg)
          pushToast(msg, { variant: 'error', duration: 5000 })
          break
        }
        setOutputs(prev => [
          ...(res.outputs || []).map(o => ({ ...o, engine: res.engine, createdAt: Date.now() })),
          ...prev,
        ])
        currentGraph = stepWorkflowSeeds(currentGraph, 1)
        setGraph(currentGraph)
      }
    } catch (e) {
      const msg = e?.message || String(e)
      setError(msg)
      pushToast(msg, { variant: 'error', duration: 5000 })
    } finally {
      setRunning(false)
      setProgress(null)
    }
  }

  const handleCancel = async () => {
    cancelBatchRef.current = true
    await cancelLocalDiffusion()
    setRunning(false)
    setProgress(null)
  }

  const openMaskPainter = (nodeId) => {
    const incoming = graph.links.find(l => String(l.toNode) === String(nodeId))
    const srcNode = incoming ? graph.nodes.find(n => String(n.id) === String(incoming.fromNode)) : graph.nodes.find(n => n.type === 'LoadImage')
    const bgUrl = srcNode?.values?.image || ''
    setMaskEditor({ nodeId, bgUrl })
    setTimeout(() => {
      const cvs = maskCanvasRef.current
      if (!cvs) return
      const ctx = cvs.getContext('2d')
      ctx.fillStyle = '#000000'
      ctx.fillRect(0, 0, cvs.width, cvs.height)
    }, 30)
  }

  const handleUseOutputAsInput = async (url) => {
    if (!url) return
    try {
      let dataUrl = url
      if (!url.startsWith('data:')) {
        const resp = await fetch(url)
        const blob = await resp.blob()
        dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result || ''))
          reader.onerror = () => reject(new Error('Failed to read image'))
          reader.readAsDataURL(blob)
        })
      }
      const hasLoad = graph.nodes.some(n => n.type === 'LoadImage')
      if (hasLoad) {
        setGraph(g => ({
          ...g,
          nodes: g.nodes.map(n => n.type === 'LoadImage' ? { ...n, values: { ...(n.values || {}), image: dataUrl } } : n),
        }))
      } else {
        const remix = clonePreset('img2img')
        remix.nodes = remix.nodes.map(n => n.type === 'LoadImage' ? { ...n, values: { ...(n.values || {}), image: dataUrl } } : n)
        setPresetKey('img2img')
        setGraph(remix)
      }
    } catch (e) {
      const msg = `Could not load image into LoadImage node: ${e?.message || e}`
      setError(msg)
      pushToast(msg, { variant: 'error', duration: 5000 })
    }
  }

  const handleSaveWorkflow = () => {
    if (!saveName.trim()) return
    const saved = saveCustomNodeWorkflow(saveName, graph)
    if (saved) {
      const all = getSavedNodeWorkflows()
      setSavedWorkflows(all)
      setPresetKey(saved.id)
      setSaveName('')
      setShowSaveBar(false)
    }
  }

  const handleDeleteSavedWorkflow = () => {
    if (!savedWorkflows[presetKey]) return
    const next = deleteCustomNodeWorkflow(presetKey)
    setSavedWorkflows(next)
    selectPreset('txt2img')
  }

  const handleExportWorkflowJson = () => {
    setJsonText(JSON.stringify({ format: 'yogatik-node-workflow', version: 1, graph }, null, 2))
    setShowJsonModal(true)
  }

  const handleImportWorkflowJson = () => {
    try {
      const parsed = JSON.parse(jsonText)
      const source = parsed?.format === 'yogatik-node-workflow' ? parsed.graph : parsed
      if (!source || typeof source !== 'object' || !Array.isArray(source.nodes) || !Array.isArray(source.links)) {
        throw new Error('Expected a Yogatik workflow with nodes and links')
      }
      const nodes = source.nodes
        .filter(node => node && typeof node.id !== 'undefined' && NODE_CATALOG[node.type])
        .map(node => ({
          id: String(node.id),
          type: node.type,
          x: Number.isFinite(Number(node.x)) ? Number(node.x) : 40,
          y: Number.isFinite(Number(node.y)) ? Number(node.y) : 40,
          values: node.values && typeof node.values === 'object' && !Array.isArray(node.values) ? node.values : {},
        }))
      const nodeIds = new Set(nodes.map(node => node.id))
      if (!nodes.length) throw new Error('Workflow contains no supported Yogatik nodes')
      const links = source.links
        .filter(link => link && nodeIds.has(String(link.fromNode)) && nodeIds.has(String(link.toNode)))
        .map((link, index) => ({
          id: String(link.id || `imported_${index + 1}`),
          fromNode: String(link.fromNode), fromSlot: Math.max(0, Number(link.fromSlot) || 0),
          toNode: String(link.toNode), toSlot: Math.max(0, Number(link.toSlot) || 0),
        }))
      setGraph({ id: String(source.id || 'custom'), name: String(source.name || 'Imported Workflow'), nodes, links })
      setShowJsonModal(false)
      setError('')
    } catch (e) {
      setError(`Invalid Yogatik workflow JSON: ${e.message}`)
    }
  }

  const nodeMap = new Map(graph.nodes.map(n => [String(n.id), n]))
  const savedList = Object.values(savedWorkflows)

  return (
    <div className="node-studio-overlay" role="dialog" aria-modal="true" aria-label="Yogatik Node Workflow Studio">
      <div className="node-studio-shell">
        <div className="node-studio-topbar">
          <div className="node-studio-title">
            <Workflow size={18} className="nsf-icon-accent" />
            <span>Node Workflow Studio</span>
            <span className="node-studio-badge">
              {localStatus?.runtimeReady ? (
                <><CheckCircle2 size={11} /> Local PyTorch/Diffusers{localStatus?.gpu ? ` · ${localStatus.gpu}` : ''}</>
              ) : (
                <><Sparkles size={11} /> Built-in Engine</>
              )}
            </span>
          </div>

          <div className="node-studio-controls">
            <select
              aria-label="Workflow Preset"
              className="node-studio-select"
              value={presetKey}
              onChange={(e) => selectPreset(e.target.value)}
              disabled={running}
            >
              <optgroup label="Built-in Presets">
                {Object.values(WORKFLOW_PRESETS).map(p => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </optgroup>
              {savedList.length > 0 && (
                <optgroup label="Saved Workflows">
                  {savedList.map(w => (
                    <option key={w.id} value={w.id}>{w.name}</option>
                  ))}
                </optgroup>
              )}
            </select>

            {savedWorkflows[presetKey] && (
              <button type="button" className="icon-btn" onClick={handleDeleteSavedWorkflow} title="Delete saved workflow">
                <Trash2 size={13} />
              </button>
            )}

            <button type="button" className="small-btn" onClick={() => setShowSaveBar(v => !v)} title="Save custom workflow">
              <Save size={13} /> Save
            </button>

            <select
              aria-label="Execution Backend"
              className="node-studio-select"
              value={engine}
              onChange={(e) => setEngine(e.target.value)}
              disabled={running}
            >
              <option value="auto">Auto (Local GPU → Online)</option>
              <option value="local">Yogatik Local PyTorch/Diffusers</option>
              <option value="online">Yogatik Online AI + WebCodecs</option>
            </select>

            <div className="node-add-wrap">
              <button type="button" className="small-btn" onClick={() => setShowAddMenu(v => !v)} disabled={running}>
                <Plus size={13} /> Add Node
              </button>
              {showAddMenu && (
                <div className="node-add-popover">
                  {Object.values(NODE_CATALOG).map(spec => (
                    <button key={spec.type} type="button" onClick={() => addNode(spec.type)}>
                      <span>{spec.title}</span>
                      <small>{spec.category}</small>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="node-zoom-group">
              <button type="button" className="icon-btn" onClick={() => setZoom(z => Math.max(0.55, Number((z - 0.1).toFixed(2))))} title="Zoom out">
                <ZoomOut size={13} />
              </button>
              <span className="node-zoom-label">{Math.round(zoom * 100)}%</span>
              <button type="button" className="icon-btn" onClick={() => setZoom(z => Math.min(1.4, Number((z + 0.1).toFixed(2))))} title="Zoom in">
                <ZoomIn size={13} />
              </button>
              <button type="button" className="icon-btn" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }) }} title="Reset canvas view">
                <RotateCcw size={12} />
              </button>
            </div>

            <button type="button" className="small-btn" onClick={handleExportWorkflowJson} title="Import or export a Yogatik node workflow">
              <Code2 size={13} /> Workflow JSON
            </button>

            {onOpenModelSetup && (
              <button type="button" className="small-btn" onClick={onOpenModelSetup} title="Manage local PyTorch/Diffusers models & downloads">
                <Cpu size={13} /> Models
              </button>
            )}

            <select
              aria-label="Batch Variations"
              className="node-studio-select"
              value={batchCount}
              onChange={(e) => setBatchCount(Number(e.target.value))}
              disabled={running}
              title="Generate multiple seed variations in one run"
            >
              <option value={1}>1× Batch</option>
              <option value={2}>2× Batch</option>
              <option value={4}>4× Batch</option>
            </select>

            {running ? (
              <Button variant="danger" size="sm" loading={running} disabled={running} onClick={handleCancel} title="Stop the running workflow">
                <Square size={13} /> Stop
              </Button>
            ) : (
              <Button variant="primary" size="sm" loading={running} disabled={running} onClick={handleQueuePrompt}>
                <Play size={13} /> Queue Prompt
              </Button>
            )}

            <button type="button" className="icon-btn" onClick={onClose} aria-label="Close Node Workflow Studio">
              <X size={18} />
            </button>
          </div>
        </div>

        {showSaveBar && (
          <div className="node-studio-savebar">
            <Input
              placeholder="Workflow name (e.g. Anime Character HiRes)"
              value={saveName}
              onChange={(e) => setSaveName(e.target.value)}
            />
            <button type="button" className="small-btn primary" onClick={handleSaveWorkflow} disabled={!saveName.trim()}>Save Preset</button>
            <button type="button" className="small-btn" onClick={() => setShowSaveBar(false)}>Cancel</button>
          </div>
        )}

        <div className="node-studio-workspace">
          <div
            className="node-canvas-area"
            ref={canvasRef}
            onPointerDown={(e) => {
              if (e.target.closest('.wf-node')) return
              panRef.current = { startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y }
            }}
          >
            <div
              className="node-canvas-stage"
              style={{
                position: 'relative',
                width: 2400,
                height: 1500,
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                transformOrigin: '0 0',
              }}
            >
              <svg className="node-wires-svg" width="2400" height="1500">
                {graph.links.map(link => {
                  const from = nodeMap.get(String(link.fromNode))
                  const to = nodeMap.get(String(link.toNode))
                  if (!from || !to) return null
                  const fromSpec = NODE_CATALOG[from.type]
                  const slotType = fromSpec?.outputs?.[link.fromSlot]?.type || 'MODEL'
                  const color = PORT_COLORS[slotType] || '#94a3b8'
                  const x1 = from.x + 232
                  const y1 = from.y + 42 + (Number(link.fromSlot) || 0) * 20
                  const x2 = to.x
                  const y2 = to.y + 42 + (Number(link.toSlot) || 0) * 20
                  const dx = Math.max(50, Math.abs(x2 - x1) * 0.45)
                  const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
                  return (
                    <path
                      key={link.id}
                      d={d}
                      fill="none"
                      stroke={color}
                      strokeWidth="2.5"
                      strokeOpacity="0.82"
                      style={{ cursor: 'pointer', pointerEvents: 'stroke' }}
                      onDoubleClick={() => removeLink(link.id)}
                    >
                      <title>Double-click to remove connection</title>
                    </path>
                  )
                })}
              </svg>

              {graph.nodes.map(node => {
                const spec = NODE_CATALOG[node.type] || { title: node.type, inputs: [], outputs: [], fields: [] }
                const isActive = running && String(progress?.active_node) === String(node.id)
                return (
                  <div
                    key={node.id}
                    className={`wf-node${isActive ? ' active' : ''}`}
                    style={{ left: node.x, top: node.y }}
                  >
                    <div
                      className="wf-node-head"
                      onPointerDown={(e) => {
                        if (e.target.closest('button')) return
                        e.stopPropagation()
                        dragRef.current = { nodeId: node.id, startX: e.clientX, startY: e.clientY, origX: node.x, origY: node.y, scale: zoom }
                      }}
                    >
                      <span className="wf-node-id">#{node.id}</span>
                      <span className="wf-node-title">{spec.title}</span>
                      <button type="button" className="wf-node-del" onClick={() => deleteNode(node.id)} title="Delete node">
                        <Trash2 size={11} />
                      </button>
                    </div>

                    <div className="wf-node-ports">
                      <div className="wf-ports-col">
                        {(spec.inputs || []).map((inp, idx) => (
                          <button
                            key={inp.name}
                            type="button"
                            className={`wf-port in${pendingWire?.type === inp.type ? ' target' : ''}`}
                            onClick={() => connectInput(node.id, idx, inp.type)}
                            title={pendingWire ? `Connect ${pendingWire.type} here` : `Input: ${inp.name} (${inp.type})`}
                          >
                            <span className="wf-port-dot" style={{ background: PORT_COLORS[inp.type] || '#888' }} />
                            <span>{inp.name}</span>
                          </button>
                        ))}
                      </div>
                      <div className="wf-ports-col right">
                        {(spec.outputs || []).map((out, idx) => (
                          <button
                            key={out.name}
                            type="button"
                            className={`wf-port out${pendingWire?.nodeId === node.id && pendingWire?.slotIdx === idx ? ' selected' : ''}`}
                            onClick={() => setPendingWire(p => (p && p.nodeId === node.id && p.slotIdx === idx) ? null : { nodeId: node.id, slotIdx: idx, type: out.type })}
                            title={`Click to connect ${out.name} (${out.type}) to another node`}
                          >
                            <span>{out.name}</span>
                            <span className="wf-port-dot" style={{ background: PORT_COLORS[out.type] || '#888' }} />
                          </button>
                        ))}
                      </div>
                    </div>

                    {(spec.fields || []).length > 0 && (
                      <div className="wf-node-fields">
                        {spec.fields.map(field => {
                          const val = node.values?.[field.key] ?? field.default
                          if (field.type === 'textarea') {
                            return (
                              <label key={field.key} className="wf-field">
                                <span>{field.label}</span>
                                <textarea
                                  rows={3}
                                  value={String(val || '')}
                                  onChange={(e) => updateNodeVal(node.id, field.key, e.target.value)}
                                />
                              </label>
                            )
                          }
                          if (field.type === 'select') {
                            return (
                              <label key={field.key} className="wf-field inline">
                                <span>{field.label}</span>
                                <select value={String(val)} onChange={(e) => updateNodeVal(node.id, field.key, e.target.value)}>
                                  {(field.options || []).map(opt => <option key={opt} value={opt}>{opt}</option>)}
                                </select>
                              </label>
                            )
                          }
                          if (field.type === 'model' || field.type === 'video_model') {
                            return (
                              <label key={field.key} className="wf-field">
                                <span>{field.label}</span>
                                <select value={String(val || '')} onChange={(e) => updateNodeVal(node.id, field.key, e.target.value)}>
                                  {[...new Set([String(val || ''), ...modelChoices].filter(Boolean))].map(m => (
                                    <option key={m} value={m}>{m}</option>
                                  ))}
                                </select>
                              </label>
                            )
                          }
                          if (field.type === 'mask_paint') {
                            return (
                              <label key={field.key} className="wf-field">
                                <span>{field.label}</span>
                                <button
                                  type="button"
                                  className="small-btn wf-field-btn"
                                  onClick={() => openMaskPainter(node.id)}
                                >
                                  <Brush size={11} /> {val ? 'Edit Mask' : 'Paint Mask'}
                                </button>
                              </label>
                            )
                          }
                          if (field.type === 'image') {
                            return (
                              <label key={field.key} className="wf-field">
                                <span>{field.label}</span>
                                <div className="wf-field-flex">
                                  <label className="small-btn wf-field-btn">
                                    <Upload size={11} /> {val ? 'Image Loaded' : 'Choose Image'}
                                    <input
                                      type="file"
                                      accept="image/*"
                                      hidden
                                      onChange={(e) => {
                                        const f = e.target.files?.[0]
                                        if (!f) return
                                        const r = new FileReader()
                                        r.onload = () => updateNodeVal(node.id, field.key, String(r.result || ''))
                                        r.readAsDataURL(f)
                                      }}
                                    />
                                  </label>
                                </div>
                              </label>
                            )
                          }
                          if (field.type === 'number') {
                            return (
                              <label key={field.key} className="wf-field inline">
                                <span>{field.label}</span>
                                <div className="wf-field-flex">
                                  <input
                                    type="number"
                                    min={field.min}
                                    max={field.max}
                                    step={field.step}
                                    value={val ?? field.default}
                                    onChange={(e) => updateNodeVal(node.id, field.key, Number(e.target.value))}
                                  />
                                  {field.key === 'seed' && (
                                    <button
                                      type="button"
                                      className="icon-btn"
                                      title="Randomize seed"
                                      onClick={() => updateNodeVal(node.id, 'seed', Math.floor(Math.random() * 4294967295))}
                                    >
                                      <Shuffle size={11} />
                                    </button>
                                  )}
                                </div>
                              </label>
                            )
                          }
                          return (
                            <label key={field.key} className="wf-field inline">
                              <span>{field.label}</span>
                              <input type="text" value={String(val || '')} onChange={(e) => updateNodeVal(node.id, field.key, e.target.value)} />
                            </label>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>

          <aside className="node-output-sidebar">
            <div className="node-output-head">
              <span>Queue &amp; Outputs</span>
              {outputs.length > 0 && (
                <button type="button" className="small-btn" onClick={() => setOutputs([])}>Clear</button>
              )}
            </div>

            {pendingWire && (
              <div className="node-status-box">
                Connecting <strong>{pendingWire.type}</strong> — click a matching input port on another node.
                <button type="button" className="small-btn" onClick={() => setPendingWire(null)}>Cancel wire</button>
              </div>
            )}

            {progress && (
              <div className="node-status-box">
                <div className="node-progress-header">
                  <span>{progress.message || progress.phase || 'Running…'}</span>
                  {progress.total_steps > 0 && <span>{progress.step}/{progress.total_steps}</span>}
                </div>
                <div className="node-progress-bar">
                  <div style={{ width: `${Math.max(8, Number(progress.percent) || 10)}%` }} />
                </div>
              </div>
            )}

            {error && (
              <div className="node-error-box">
                <AlertTriangle size={13} /> <span>{error}</span>
              </div>
            )}

            {outputs.length === 0 && !progress && (
              <div className="node-empty-hint">
                Drag nodes, pan background, edit prompts or sampler settings, and click <strong>Queue Prompt</strong> to render images or MP4 videos right inside Yogatik.
              </div>
            )}

            <div className="node-outputs-list">
              {outputs.map((item, idx) => (
                <div key={`${item.createdAt || idx}_${idx}`} className="node-output-card">
                  {item.type === 'video' ? (
                    <video src={item.url} controls loop playsInline className="node-output-media" />
                  ) : (
                    <img src={item.url} alt={item.filename || 'Generated image'} className="node-output-media" />
                  )}
                  <div className="node-output-meta">
                    <span>
                      {item.type === 'video' ? <Film size={11} /> : <ImageIcon size={11} />}
                      {' '}{item.engine || 'yogatik'}
                      {item.seed ? ` · seed ${item.seed}` : ''}
                    </span>
                    <div className="node-output-actions">
                      {item.type !== 'video' && (
                        <button type="button" className="small-btn" onClick={() => handleUseOutputAsInput(item.url)} title="Send generated image to LoadImage / Img2Img">
                          <ArrowRightCircle size={11} /> Use
                        </button>
                      )}
                      {item.type === 'video' && onOpenVideoStudio && (
                        <button type="button" className="small-btn" onClick={() => onOpenVideoStudio(item.url)} title="Edit in Video Studio">
                          Trim
                        </button>
                      )}
                      <a href={item.url} download={item.filename || 'yogatik_output'} className="small-btn" title="Download">
                        <Download size={11} />
                      </a>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </aside>
        </div>

        {showJsonModal && (
          <div className="modal-overlay nsf-modal">
            <div className="modal nsf-modal" style={{ maxWidth: 720 }}>
              <div className="nsf-modal-head">
                <strong>Yogatik Node Workflow JSON</strong>
                <button type="button" className="icon-btn" onClick={() => setShowJsonModal(false)}><X size={16} /></button>
              </div>
              <textarea
                className="nsf-json-text"
                rows={16}
                value={jsonText}
                onChange={(e) => setJsonText(e.target.value)}
              />
              <div className="nsf-modal-foot">
                <button type="button" className="small-btn" onClick={() => { navigator.clipboard?.writeText(jsonText) }}>Copy JSON</button>
                <button type="button" className="small-btn primary" onClick={handleImportWorkflowJson}>Import into Studio</button>
              </div>
            </div>
          </div>
        )}

        {maskEditor && (
          <div className="modal-overlay nsf-modal">
            <div className="modal nsf-modal" style={{ maxWidth: 600 }}>
              <div className="nsf-modal-head">
                <strong>Inpaint Mask Brush (Paint White Where AI Should Edit)</strong>
                <button type="button" className="icon-btn" onClick={() => setMaskEditor(null)}><X size={16} /></button>
              </div>
              <div className="nsf-mask-stage">
                {maskEditor.bgUrl && (
                  <img
                    className="nsf-mask-bg"
                    src={maskEditor.bgUrl}
                    alt="Inpaint guide"
                  />
                )}
                <canvas
                  className="nsf-mask-canvas"
                  ref={maskCanvasRef}
                  width={512}
                  height={512}
                  onPointerDown={(e) => {
                    maskDrawingRef.current = true
                    const cvs = maskCanvasRef.current
                    if (!cvs) return
                    const rect = cvs.getBoundingClientRect()
                    const ctx = cvs.getContext('2d')
                    ctx.fillStyle = '#ffffff'
                    ctx.beginPath()
                    ctx.arc((e.clientX - rect.left) * (cvs.width / rect.width), (e.clientY - rect.top) * (cvs.height / rect.height), brushSize, 0, Math.PI * 2)
                    ctx.fill()
                  }}
                  onPointerMove={(e) => {
                    if (!maskDrawingRef.current) return
                    const cvs = maskCanvasRef.current
                    if (!cvs) return
                    const rect = cvs.getBoundingClientRect()
                    const ctx = cvs.getContext('2d')
                    ctx.fillStyle = '#ffffff'
                    ctx.beginPath()
                    ctx.arc((e.clientX - rect.left) * (cvs.width / rect.width), (e.clientY - rect.top) * (cvs.height / rect.height), brushSize, 0, Math.PI * 2)
                    ctx.fill()
                  }}
                  onPointerUp={() => { maskDrawingRef.current = false }}
                  onPointerLeave={() => { maskDrawingRef.current = false }}
                />
              </div>
              <div className="nsf-mask-foot">
                <label className="nsf-brush-label">
                  Brush: {brushSize}px
                  <input type="range" min={8} max={72} value={brushSize} onChange={(e) => setBrushSize(Number(e.target.value))} />
                </label>
                <div className="nsf-mask-actions">
                  <button
                    type="button"
                    className="small-btn"
                    onClick={() => {
                      const cvs = maskCanvasRef.current
                      if (!cvs) return
                      const ctx = cvs.getContext('2d')
                      ctx.fillStyle = '#000000'
                      ctx.fillRect(0, 0, cvs.width, cvs.height)
                    }}
                  >
                    Clear
                  </button>
                  <button
                    type="button"
                    className="small-btn primary"
                    onClick={() => {
                      const cvs = maskCanvasRef.current
                      if (cvs) updateNodeVal(maskEditor.nodeId, 'mask', cvs.toDataURL('image/png'))
                      setMaskEditor(null)
                    }}
                  >
                    Apply Mask
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export default NodeWorkflowStudio
