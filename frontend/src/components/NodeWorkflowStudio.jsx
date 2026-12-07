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
  canvasToApiWorkflow,
  stepWorkflowSeeds,
  getSavedNodeWorkflows,
  saveCustomNodeWorkflow,
  deleteCustomNodeWorkflow,
} from '../localDiffusion'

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
      setError(`Type mismatch: cannot connect ${pendingWire.type} to ${expectedType}.`)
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
          setError(res.error || 'Workflow execution failed.')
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
      setError(e?.message || String(e))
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
      setError(`Could not load image into LoadImage node: ${e?.message || e}`)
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

  const handleExportApiJson = () => {
    const api = canvasToApiWorkflow(graph)
    setJsonText(JSON.stringify(api, null, 2))
    setShowJsonModal(true)
  }

  const handleImportApiJson = () => {
    try {
      const parsed = JSON.parse(jsonText)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Expected Comfy API JSON object')
      const nodes = []
      const links = []
      let lseq = 1
      Object.entries(parsed).forEach(([id, raw], idx) => {
        const spec = NODE_CATALOG[raw.class_type]
        const values = {}
        for (const [k, v] of Object.entries(raw.inputs || {})) {
          if (Array.isArray(v) && v.length >= 2 && parsed[String(v[0])]) {
            const toSlot = spec?.inputs ? spec.inputs.findIndex(s => s.name === k) : 0
            links.push({ id: `imp_${lseq++}`, fromNode: String(v[0]), fromSlot: Number(v[1]) || 0, toNode: String(id), toSlot: toSlot >= 0 ? toSlot : 0 })
          } else {
            values[k] = v
          }
        }
        nodes.push({ id: String(id), type: raw.class_type, x: 40 + (idx % 4) * 270, y: 40 + Math.floor(idx / 4) * 200, values })
      })
      setGraph({ id: 'custom', name: 'Imported API Workflow', nodes, links })
      setShowJsonModal(false)
      setError('')
    } catch (e) {
      setError(`Invalid API JSON: ${e.message}`)
    }
  }

  const nodeMap = new Map(graph.nodes.map(n => [String(n.id), n]))
  const savedList = Object.values(savedWorkflows)

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Yogatik Node Workflow Studio" style={{ zIndex: 1200 }}>
      <div className="node-studio-shell">
        <div className="node-studio-topbar">
          <div className="node-studio-title">
            <Workflow size={18} style={{ color: 'var(--accent, #ff6b35)' }} />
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
              <button type="button" className="icon-btn" onClick={handleDeleteSavedWorkflow} title="Delete saved workflow" style={{ padding: 5 }}>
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
              <option value="comfy">External ComfyUI (Optional)</option>
            </select>

            <div style={{ position: 'relative' }}>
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

            <div className="node-zoom-group" style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
              <button type="button" className="icon-btn" onClick={() => setZoom(z => Math.max(0.55, Number((z - 0.1).toFixed(2))))} title="Zoom out" style={{ padding: 4 }}>
                <ZoomOut size={13} />
              </button>
              <span style={{ fontSize: 11, minWidth: 34, textAlign: 'center', color: 'var(--text-secondary)' }}>{Math.round(zoom * 100)}%</span>
              <button type="button" className="icon-btn" onClick={() => setZoom(z => Math.min(1.4, Number((z + 0.1).toFixed(2))))} title="Zoom in" style={{ padding: 4 }}>
                <ZoomIn size={13} />
              </button>
              <button type="button" className="icon-btn" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }) }} title="Reset canvas view" style={{ padding: 4 }}>
                <RotateCcw size={12} />
              </button>
            </div>

            <button type="button" className="small-btn" onClick={handleExportApiJson} title="Import or Export Comfy API JSON">
              <Code2 size={13} /> API JSON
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
              <button type="button" className="small-btn stop-btn" onClick={handleCancel} style={{ background: '#e5534b', color: '#fff', borderColor: '#e5534b' }}>
                <Square size={13} /> Stop
              </button>
            ) : (
              <button type="button" className="small-btn primary" onClick={handleQueuePrompt}>
                <Play size={13} /> Queue Prompt
              </button>
            )}

            <button type="button" className="icon-btn" onClick={onClose} aria-label="Close Node Workflow Studio">
              <X size={18} />
            </button>
          </div>
        </div>

        {showSaveBar && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 14px', background: 'var(--bg-secondary)', borderBottom: '1px solid var(--border)' }}>
            <input
              type="text"
              placeholder="Workflow name (e.g. Anime Character HiRes)"
              value={saveName}
              onChange={(e) => setSaveName(e.target.value)}
              style={{ flex: 1, maxWidth: 320, padding: '4px 8px', fontSize: 12, borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-input)', color: 'var(--text-primary)' }}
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
                            <span className="wf-dot" style={{ background: PORT_COLORS[inp.type] || '#888' }} />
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
                            <span className="wf-dot" style={{ background: PORT_COLORS[out.type] || '#888' }} />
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
                                  className="small-btn"
                                  style={{ justifyContent: 'center' }}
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
                                <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                                  <label className="small-btn" style={{ cursor: 'pointer', flex: 1, justifyContent: 'center' }}>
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
                                <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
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
                                      style={{ padding: 3 }}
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
                <button type="button" className="small-btn" style={{ marginTop: 4 }} onClick={() => setPendingWire(null)}>Cancel wire</button>
              </div>
            )}

            {progress && (
              <div className="node-status-box">
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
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
                    <div style={{ display: 'flex', gap: 4 }}>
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
          <div className="modal-overlay" style={{ zIndex: 1300 }}>
            <div className="modal" style={{ maxWidth: 640, padding: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <strong>Comfy/Yogatik API Workflow JSON</strong>
                <button type="button" className="icon-btn" onClick={() => setShowJsonModal(false)}><X size={16} /></button>
              </div>
              <textarea
                rows={16}
                style={{ width: '100%', fontFamily: 'monospace', fontSize: 11.5, padding: 8, borderRadius: 8, background: 'var(--bg-input)', color: 'var(--text-primary)', border: '1px solid var(--border)' }}
                value={jsonText}
                onChange={(e) => setJsonText(e.target.value)}
              />
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 10 }}>
                <button type="button" className="small-btn" onClick={() => { navigator.clipboard?.writeText(jsonText) }}>Copy JSON</button>
                <button type="button" className="small-btn primary" onClick={handleImportApiJson}>Import into Studio</button>
              </div>
            </div>
          </div>
        )}

        {maskEditor && (
          <div className="modal-overlay" style={{ zIndex: 1350 }}>
            <div className="modal" style={{ maxWidth: 560, padding: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <strong>Inpaint Mask Brush (Paint White Where AI Should Edit)</strong>
                <button type="button" className="icon-btn" onClick={() => setMaskEditor(null)}><X size={16} /></button>
              </div>
              <div style={{ position: 'relative', width: 480, height: 480, maxWidth: '100%', margin: '0 auto', borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border)', background: '#000' }}>
                {maskEditor.bgUrl && (
                  <img
                    src={maskEditor.bgUrl}
                    alt="Inpaint guide"
                    style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', opacity: 0.45, pointerEvents: 'none' }}
                  />
                )}
                <canvas
                  ref={maskCanvasRef}
                  width={512}
                  height={512}
                  style={{ position: 'relative', width: '100%', height: '100%', mixBlendMode: 'screen', cursor: 'crosshair', touchAction: 'none' }}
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
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginTop: 10 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                  Brush: {brushSize}px
                  <input type="range" min={8} max={72} value={brushSize} onChange={(e) => setBrushSize(Number(e.target.value))} />
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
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
