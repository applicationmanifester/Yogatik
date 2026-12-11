/**
 * Yogatik — Browser Agent API (P2-3)
 * Autonomous web navigation agent that can fill forms, click elements,
 * scrape data, and log into portals. Backed by browser_control tooling.
 */

import express from 'express';
import { v4 as uuidv4 } from 'uuid';
import { authenticateToken } from '../auth.js';

const router = express.Router();

const sessions = new Map(); // sessionId -> { id, userId, url, status, actions[], screenshots[], logs[] }

/**
 * POST /v1/browser-agent/sessions — Create a browser agent session
 * Body: { url?, headless? }
 */
router.post('/sessions', authenticateToken, async (_req, res) => {
  try {
    const { url = 'https://example.com', headless = true } = _req.body;
    const sessionId = uuidv4();
    sessions.set(sessionId, {
      id: sessionId,
      userId: _req.user.userId,
      url,
      headless,
      status: 'initialized',
      actions: [],
      screenshots: [],
      logs: [{ message: `Browser session started for ${url}`, timestamp: new Date().toISOString() }],
    });

    // The desktop automation layer will pick up this session and drive Puppeteer/Playwright
    res.status(201).json({ sessionId, status: 'initialized' });
  } catch (err) {
    console.error('Browser agent session error:', err);
    res.status(500).json({ error: 'Failed to start browser agent session' });
  }
});

/**
 * GET /v1/browser-agent/sessions/:id — Get session state & actions
 */
router.get('/sessions/:id', authenticateToken, (_req, res) => {
  const s = sessions.get(_req.params.id);
  if (!s) return res.status(404).json({ error: 'Session not found' });
  if (s.userId !== _req.user.userId) return res.status(403).json({ error: 'Access denied' });
  res.json(s);
});

/**
 * POST /v1/browser-agent/sessions/:id/actions — Queue an action for the agent
 * Body: { type ('navigate|click|type|scroll|screenshot|wait'), selector?, value? }
 */
router.post('/sessions/:id/actions', authenticateToken, async (_req, res) => {
  try {
    const s = sessions.get(_req.params.id);
    if (!s) return res.status(404).json({ error: 'Session not found' });
    if (s.userId !== _req.user.userId) return res.status(403).json({ error: 'Access denied' });

    const { type, selector, value } = _req.body;
    if (!type) return res.status(400).json({ error: 'Action type is required' });

    const action = { id: uuidv4(), type, selector, value: value || '', timestamp: new Date().toISOString(), status: 'queued' };
    s.actions.push(action);
    s.logs.push({ message: `Queued action ${type}${selector ? ` on ${selector}` : ''}`, timestamp: new Date().toISOString() });

    res.json(action);
  } catch (err) {
    console.error('Browser agent action error:', err);
    res.status(500).json({ error: err.message || 'Failed to queue action' });
  }
});

export default router;
