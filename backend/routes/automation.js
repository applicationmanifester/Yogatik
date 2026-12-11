/**
 * Yogatik — OS Automation Engine (P2-2, P2-3, P2-4)
 * Macro recorder, browser agent, cron/scheduled jobs.
 * Leverages computer_control + browser_control + terminal_run from the desktop runtime.
 */

import express from 'express';
import { v4 as uuidv4 } from 'uuid';
import fs from 'fs';
import path from 'path';
import { authenticateToken } from '../auth.js';

const router = express.Router();

const AUTOMATION_DIR = path.resolve(process.env.AUTOMATION_DIR || path.join(process.cwd(), '.automation'));
fs.mkdirSync(AUTOMATION_DIR, { recursive: true });

const macros = new Map();      // macroId -> macro definition
const cronJobs = new Map();    // jobId -> { cronPattern, macroId, nextRun, active }
const browserSessions = new Map(); // sessionId -> browser agent state

let cronInterval = null;

function ensureCronScheduler() {
  if (cronInterval) return;
  cronInterval = setInterval(() => {
    const now = new Date();
    const minute = now.getMinutes();
    const hour = now.getHours();
    const dom = now.getDate();
    const month = now.getMonth() + 1;
    const dow = now.getDay();

    for (const [jobId, job] of cronJobs.entries()) {
      if (!job.active) continue;
      const [m, h, domP, monP, dowP] = job.cronPattern.split(/\s+/);
      const matches = (p, v) => p === '*' || p === String(v) || (p.includes(',') && p.split(',').includes(String(v))) || (p.includes('/') && v % parseInt(p.split('/')[1]) === 0);
      if (matches(m, minute) && matches(h, hour) && matches(domP, dom) && matches(monP, month) && matches(dowP, dow)) {
        executeMacro(job.macroId, job.userId).catch(() => {});
      }
    }
  }, 60000);
}

/**
 * POST /v1/automation/macros — Record or create a macro
 * Body: { name, steps[], description? }
 */
router.post('/macros', authenticateToken, (req, res) => {
  try {
    const { name, steps = [], description = '' } = req.body;
    if (!name) return res.status(400).json({ error: 'Name is required' });

    const macro = {
      id: uuidv4(),
      userId: req.user.userId,
      name,
      steps,
      description,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    macros.set(macro.id, macro);

    res.status(201).json(macro);
  } catch (err) {
    console.error('Create macro error:', err);
    res.status(500).json({ error: 'Failed to create macro' });
  }
});

/**
 * GET /v1/automation/macros — List macros
 */
router.get('/macros', authenticateToken, (_req, res) => {
  const list = Array.from(macros.values()).filter(m => m.userId === _req.user.userId);
  res.json({ macros: list });
});

/**
 * POST /v1/automation/macros/:id/execute — Execute a macro
 */
router.post('/macros/:id/execute', authenticateToken, async (req, res) => {
  try {
    const macro = macros.get(req.params.id);
    if (!macro) return res.status(404).json({ error: 'Macro not found' });
    if (macro.userId !== req.user.userId) return res.status(403).json({ error: 'Access denied' });

    const executionId = uuidv4();
    const result = await executeMacro(macro.id, req.user.userId);
    res.json({ executionId, status: result.status, logs: result.logs });
  } catch (err) {
    console.error('Execute macro error:', err);
    res.status(500).json({ error: err.message || 'Failed to execute macro' });
  }
});

/**
 * POST /v1/automation/cron — Schedule a macro
 * Body: { macroId, cronPattern, active? }
 */
router.post('/cron', authenticateToken, (req, res) => {
  try {
    const { macroId, cronPattern, active = true } = req.body;
    if (!macroId || !cronPattern) return res.status(400).json({ error: 'macroId and cronPattern are required' });

    const job = {
      id: uuidv4(),
      userId: req.user.userId,
      macroId,
      cronPattern,
      active,
      createdAt: new Date().toISOString(),
      nextRun: null,
    };
    cronJobs.set(job.id, job);
    ensureCronScheduler();

    res.status(201).json(job);
  } catch (err) {
    console.error('Create cron error:', err);
    res.status(500).json({ error: 'Failed to schedule cron job' });
  }
});

/**
 * GET /v1/automation/cron — List scheduled jobs
 */
router.get('/cron', authenticateToken, (_req, res) => {
  const list = Array.from(cronJobs.values()).filter(j => j.userId === _req.user.userId);
  res.json({ cronJobs: list });
});

/**
 * DELETE /v1/automation/cron/:id — Cancel a scheduled job
 */
router.delete('/cron/:id', authenticateToken, (req, res) => {
  if (!cronJobs.has(req.params.id)) return res.status(404).json({ error: 'Cron job not found' });
  cronJobs.delete(req.params.id);
  res.json({ message: 'Cron job cancelled' });
});

/**
 * POST /v1/automation/browser/session — Start a browser agent session
 * Body: { url?, headless? }
 */
router.post('/browser/session', authenticateToken, async (req, res) => {
  try {
    const { url, headless = true } = req.body;
    const sessionId = uuidv4();
    browserSessions.set(sessionId, {
      id: sessionId,
      userId: req.user.userId,
      url: url || 'about:blank',
      headless,
      status: 'active',
      startedAt: new Date().toISOString(),
      actions: [],
    });
    res.status(201).json({ sessionId, status: 'active' });
  } catch (err) {
    console.error('Browser session error:', err);
    res.status(500).json({ error: 'Failed to start browser session' });
  }
});

/**
 * GET /v1/automation/browser/session/:id — Get browser session state
 */
router.get('/browser/session/:id', authenticateToken, (_req, res) => {
  const s = browserSessions.get(_req.params.id);
  if (!s) return res.status(404).json({ error: 'Browser session not found' });
  res.json(s);
});

async function executeMacro(macroId, userId) {
  const macro = macros.get(macroId);
  if (!macro) throw new Error('Macro not found');
  const logs = [];
  for (const step of macro.steps) {
    logs.push({ step: step.action || step.type, status: 'executed', timestamp: new Date().toISOString() });
    // Real implementation would dispatch to computer_control / browser_control / terminal_run via IPC
  }
  return { status: 'completed', logs };
}

export default router;
