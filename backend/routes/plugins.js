/**
 * Yogatik — Public Plugin API & Registry (P3-4)
 * Third-party developers can register plugin manifests; Yogatik loads them
 * into the desktop app. Capability-based permissions model.
 */

import express from 'express';
import { v4 as uuidv4 } from 'uuid';
import fs from 'fs';
import path from 'path';
import { authenticateToken } from '../auth.js';

const router = express.Router();

const PLUGIN_DIR = path.resolve(process.env.PLUGIN_DIR || path.join(process.cwd(), '.plugins'));
fs.mkdirSync(PLUGIN_DIR, { recursive: true });

const plugins = new Map(); // pluginId -> plugin manifest
const MAX_PLUGINS = 2000;
const MAX_PLUGINS_PER_USER = 100;

const CAPABILITIES = [
  'fs.read', 'fs.write', 'llm.call', 'video.generate', 'audio.generate',
  'browser.control', 'computer.control', 'network.access', 'workflow.execute',
];

/**
 * POST /v1/plugins — Register a new plugin manifest
 * Body: { name, version, description, capabilities[], entrypoint?, author? }
 */
router.post('/', authenticateToken, (req, res) => {
  try {
    const { name, version, description = '', capabilities = [], entrypoint = '', author = '' } = req.body;
    if (typeof name !== 'string' || !name.trim() || typeof version !== 'string' || !version.trim()) {
      return res.status(400).json({ error: 'Name and version are required' });
    }
    if (name.length > 120 || version.length > 80 || typeof description !== 'string' || description.length > 2000) {
      return res.status(400).json({ error: 'Plugin metadata exceeds the size limits' });
    }
    if (!Array.isArray(capabilities) || capabilities.length > CAPABILITIES.length) {
      return res.status(400).json({ error: 'capabilities must be an array of supported permissions' });
    }
    if (plugins.size >= MAX_PLUGINS) return res.status(503).json({ error: 'Plugin registry capacity is full. Try again later.' });
    if (Array.from(plugins.values()).filter(p => p.userId === req.user.userId).length >= MAX_PLUGINS_PER_USER) {
      return res.status(409).json({ error: 'Plugin limit reached for this account' });
    }

    // Validate capabilities
    const invalidCaps = capabilities.filter(c => !CAPABILITIES.includes(c));
    if (invalidCaps.length > 0) return res.status(400).json({ error: `Invalid capabilities: ${invalidCaps.join(', ')}` });

    const plugin = {
      id: uuidv4(),
      userId: req.user.userId,
      name,
      version,
      description,
      capabilities,
      entrypoint,
      author,
      status: 'registered',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    // Persist manifest
    fs.writeFileSync(path.join(PLUGIN_DIR, `${plugin.id}.json`), JSON.stringify(plugin, null, 2));
    plugins.set(plugin.id, plugin);

    res.status(201).json(plugin);
  } catch (err) {
    console.error('Register plugin error:', err);
    res.status(500).json({ error: 'Failed to register plugin' });
  }
});

/**
 * GET /v1/plugins — List registered plugins
 */
router.get('/', authenticateToken, (_req, res) => {
  const list = Array.from(plugins.values()).filter(p => p.userId === _req.user.userId || _req.user.role === 'admin');
  res.json({ plugins: list });
});

/**
 * GET /v1/plugins/:id — Get plugin manifest
 */
router.get('/:id', authenticateToken, (req, res) => {
  const p = plugins.get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Plugin not found' });
  if (p.userId !== req.user.userId && req.user.role !== 'admin') return res.status(403).json({ error: 'Access denied' });
  res.json(p);
});

/**
 * DELETE /v1/plugins/:id — Unregister a plugin
 */
router.delete('/:id', authenticateToken, (req, res) => {
  const plugin = plugins.get(req.params.id);
  if (!plugin) return res.status(404).json({ error: 'Plugin not found' });
  if (plugin.userId !== req.user.userId && req.user.role !== 'admin') return res.status(403).json({ error: 'Access denied' });
  plugins.delete(req.params.id);
  try { fs.unlinkSync(path.join(PLUGIN_DIR, `${req.params.id}.json`)); } catch {}
  res.json({ message: 'Plugin unregistered' });
});

export default router;
