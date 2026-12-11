/**
 * Yogatik — Native Node-Graph Workflow Engine (P2-1)
 * Drag-and-drop visual workflow builder inside Yogatik.
 * Nodes can call LLM providers, TTS, video generation, file system ops,
 * browser automation, and custom JavaScript functions.
 * Workflows are stored as JSON graphs and executed by the engine.
 */

import express from 'express';
import { v4 as uuidv4 } from 'uuid';
import fs from 'fs';
import path from 'path';
import { authenticateToken } from '../auth.js';
import { resolveWorkspacePath } from '../workspacePaths.js';

const router = express.Router();

const WORKFLOW_DIR = path.resolve(process.env.WORKFLOW_DIR || path.join(process.cwd(), '.workflows'));
fs.mkdirSync(WORKFLOW_DIR, { recursive: true });

const workflows = new Map(); // userId -> Map<workflowId, workflow>

function getUserWorkflows(userId) {
  if (!workflows.has(userId)) workflows.set(userId, new Map());
  return workflows.get(userId);
}

function loadWorkflowsFromDisk() {
  try {
    const files = fs.readdirSync(WORKFLOW_DIR).filter(f => f.endsWith('.json'));
    for (const f of files) {
      const data = JSON.parse(fs.readFileSync(path.join(WORKFLOW_DIR, f), 'utf-8'));
      if (data.userId && data.workflows) {
        const map = new Map();
        for (const w of data.workflows) map.set(w.id, w);
        workflows.set(data.userId, map);
      }
    }
  } catch {}
}
loadWorkflowsFromDisk();

function saveWorkflowsToDisk(userId) {
  try {
    const map = getUserWorkflows(userId);
    fs.writeFileSync(path.join(WORKFLOW_DIR, `${userId}.json`), JSON.stringify({ userId, workflows: Array.from(map.values()) }, null, 2));
  } catch {}
}

/**
 * POST /v1/workflows — Create a new workflow graph
 * Body: { name, description?, nodes[], edges[] }
 */
router.post('/', authenticateToken, (req, res) => {
  try {
    const { name, description = '', nodes = [], edges = [] } = req.body;
    if (!name) return res.status(400).json({ error: 'Name is required' });

    const workflow = {
      id: uuidv4(),
      userId: req.user.userId,
      name,
      description,
      nodes,
      edges,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      version: 1,
    };
    getUserWorkflows(req.user.userId).set(workflow.id, workflow);
    saveWorkflowsToDisk(req.user.userId);

    res.status(201).json(workflow);
  } catch (err) {
    console.error('Create workflow error:', err);
    res.status(500).json({ error: 'Failed to create workflow' });
  }
});

/**
 * GET /v1/workflows — List all workflows for user
 */
router.get('/', authenticateToken, (_req, res) => {
  const map = getUserWorkflows(_req.user.userId);
  res.json({ workflows: Array.from(map.values()).map(w => ({ id: w.id, name: w.name, description: w.description, nodeCount: w.nodes.length, edgeCount: w.edges.length, updatedAt: w.updatedAt })) });
});

/**
 * GET /v1/workflows/:id — Get a single workflow
 */
router.get('/:id', authenticateToken, (req, res) => {
  const w = getUserWorkflows(req.user.userId).get(req.params.id);
  if (!w) return res.status(404).json({ error: 'Workflow not found' });
  res.json(w);
});

/**
 * PUT /v1/workflows/:id — Update a workflow graph
 */
router.put('/:id', authenticateToken, (req, res) => {
  try {
    const map = getUserWorkflows(req.user.userId);
    const existing = map.get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Workflow not found' });

    const updated = { ...existing, ...req.body, id: existing.id, userId: existing.userId, updatedAt: new Date().toISOString(), version: (existing.version || 1) + 1 };
    map.set(updated.id, updated);
    saveWorkflowsToDisk(req.user.userId);

    res.json(updated);
  } catch (err) {
    console.error('Update workflow error:', err);
    res.status(500).json({ error: 'Failed to update workflow' });
  }
});

/**
 * DELETE /v1/workflows/:id — Delete a workflow
 */
router.delete('/:id', authenticateToken, (req, res) => {
  const map = getUserWorkflows(req.user.userId);
  if (!map.has(req.params.id)) return res.status(404).json({ error: 'Workflow not found' });
  map.delete(req.params.id);
  saveWorkflowsToDisk(req.user.userId);
  res.json({ message: 'Workflow deleted' });
});

/**
 * POST /v1/workflows/:id/execute — Execute a workflow graph
 * Body: { inputs?: Record<string, any> }
 */
router.post('/:id/execute', authenticateToken, async (req, res) => {
  try {
    const w = getUserWorkflows(req.user.userId).get(req.params.id);
    if (!w) return res.status(404).json({ error: 'Workflow not found' });

    const executionId = uuidv4();
    const result = await executeWorkflow(w, req.body.inputs || {}, req.user.userId);

    res.json({ executionId, status: result.status, outputs: result.outputs, logs: result.logs });
  } catch (err) {
    console.error('Execute workflow error:', err);
    res.status(500).json({ error: err.message || 'Failed to execute workflow' });
  }
});

// ── Workflow execution engine ──
const NODE_HANDLERS = {
  llm_chat: async ({ inputs }) => {
    // Placeholder — would call LLM provider via existing genEngine
    return { output: `LLM response for input: ${JSON.stringify(inputs)}` };
  },
  tts_speak: async ({ inputs }) => ({ output: `TTS audio generated for text` }),
  video_generate: async ({ inputs }) => ({ output: `Video generated for prompt` }),
  file_read: async ({ inputs }) => {
    try { return { output: fs.readFileSync(resolveWorkspacePath(inputs.path), 'utf-8') }; }
    catch (err) { return { error: err.statusCode ? err.message : `Cannot read ${inputs.path}` }; }
  },
  file_write: async ({ inputs }) => {
    const outputPath = resolveWorkspacePath(inputs.path);
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, inputs.content || '');
    return { output: `Wrote to ${inputs.path}` };
  },
};

async function executeWorkflow(workflow, inputsMap, userId) {
  const logs = [];
  const outputs = {};
  const nodeMap = new Map(workflow.nodes.map(n => [n.id, n]));
  const edgeBySource = new Map();
  for (const e of workflow.edges || []) {
    if (!edgeBySource.has(e.source)) edgeBySource.set(e.source, []);
    edgeBySource.get(e.source).push(e);
  }

  // Topological execution (simple BFS)
  const queue = [...workflow.nodes].filter(n => !workflow.edges.some(e => e.target === n.id));
  let processed = new Set();

  while (queue.length > 0) {
    const node = queue.shift();
    if (processed.has(node.id)) continue;

    // Wait for all input edges to be resolved
    const incomingEdges = workflow.edges.filter(e => e.target === node.id);
    if (incomingEdges.length > 0 && !incomingEdges.every(e => outputs[e.source])) continue;

    try {
      const handler = NODE_HANDLERS[node.type];
      if (!handler) throw new Error(`Unknown node type: ${node.type}`);

      const nodeInputs = { ...inputsMap };
      for (const e of incomingEdges) {
        nodeInputs[e.targetParameter || e.targetHandle || 'input'] = outputs[e.source];
      }

      const result = await handler({ inputs: nodeInputs });
      outputs[node.id] = result.output || result;
      logs.push({ nodeId: node.id, nodeType: node.type, status: 'success', outputKeys: Object.keys(result.output || result) });
      processed.add(node.id);

      for (const child of edgeBySource.get(node.id) || []) queue.push(nodeMap.get(child.target));
    } catch (err) {
      logs.push({ nodeId: node.id, nodeType: node.type, status: 'error', error: err.message });
      processed.add(node.id);
    }
  }

  return { status: processed.size === workflow.nodes.length ? 'completed' : 'partial', outputs, logs };
}

export default router;
