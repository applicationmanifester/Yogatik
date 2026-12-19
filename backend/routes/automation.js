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

const AUTOMATION_STATE_FILE = path.join(AUTOMATION_DIR, 'automation-state.json');

function loadAutomationState() {
  try {
    const state = JSON.parse(fs.readFileSync(AUTOMATION_STATE_FILE, 'utf8'));
    for (const macro of state.macros || []) if (macro?.id && macro?.userId) macros.set(macro.id, macro);
    for (const job of state.cronJobs || []) if (job?.id && job?.userId && job?.macroId) cronJobs.set(job.id, job);
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('[automation] Failed to load saved state:', err.message);
  }
}

function persistAutomationState() {
  const tmpPath = `${AUTOMATION_STATE_FILE}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify({
    macros: Array.from(macros.values()),
    cronJobs: Array.from(cronJobs.values()),
  }, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, AUTOMATION_STATE_FILE);
}

loadAutomationState();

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
      if (!job.active || typeof job.cronPattern !== 'string') continue;
      const parts = job.cronPattern.trim().split(/\s+/);
      if (parts.length < 5) continue;
      const [m, h, domP, monP, dowP] = parts;
      const matches = (p, v) => p === '*' || p === String(v) || (p.includes(',') && p.split(',').includes(String(v))) || (p.includes('/') && v % parseInt(p.split('/')[1]) === 0);
      if (matches(m, minute) && matches(h, hour) && matches(domP, dom) && matches(monP, month) && matches(dowP, dow)) {
        executeMacro(job.macroId, job.userId).catch(() => {});
      }
    }
  }, 60000);
  cronInterval.unref?.();
}

/**
 * POST /v1/automation/macros — Record or create a macro
 * Body: { name, steps[], description? }
 */
router.post('/macros', authenticateToken, (req, res) => {
  try {
    const { name, steps = [], description = '' } = req.body;
    if (!name) return res.status(400).json({ error: 'Name is required' });
    if (!Array.isArray(steps)) return res.status(400).json({ error: 'steps must be an array' });
    if (steps.length > 200) return res.status(400).json({ error: 'A macro cannot contain more than 200 steps' });
    if (steps.some(step => !step || typeof step !== 'object' || Array.isArray(step))) {
      return res.status(400).json({ error: 'Each macro step must be an object' });
    }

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
    persistAutomationState();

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
 * DELETE /v1/automation/macros/:id — Delete a macro
 */
router.delete('/macros/:id', authenticateToken, (req, res) => {
  const macro = macros.get(req.params.id);
  if (!macro) return res.status(404).json({ error: 'Macro not found' });
  if (macro.userId !== req.user.userId) return res.status(403).json({ error: 'Access denied' });
  macros.delete(req.params.id);
  persistAutomationState();
  res.json({ message: 'Macro deleted' });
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
    const macro = macros.get(macroId);
    if (!macro) return res.status(404).json({ error: 'Macro not found' });
    if (macro.userId !== req.user.userId) return res.status(403).json({ error: 'Access denied' });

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
    persistAutomationState();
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
  const job = cronJobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Cron job not found' });
  if (job.userId !== req.user.userId) return res.status(403).json({ error: 'Access denied' });
  cronJobs.delete(req.params.id);
  persistAutomationState();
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
  if (s.userId !== _req.user.userId) return res.status(403).json({ error: 'Access denied' });
  res.json(s);
});

/**
 * Step types supported by the macro executor:
 *   terminal_run     -> return a shell command as a pending trusted-agent action
 *   computer_control -> mouse/keyboard action dispatched to Yogatik's computer_control tool
 *   screen_inspect   -> screenshot + OCR + accessibility-tree capture of the active window
 *   browser_control  -> drive a real browser session (navigate, click, type, assert, etc.)
 *   desktop_action   -> OS-level action (launch app, hotkey, clipboard, open URL)
 *
 * computer_control / screen_inspect / browser_control / desktop_action steps are returned
 * as structured pending actions (status: 'requires_agent_execution') so the Yogatik AI agent
 * can pick them up and execute them through its real desktop-control tools, forming a
 * Codex-style CUA loop: inspect screen -> decide action -> execute -> inspect again.
 */
function dispatchComputerControlStep(step) {
  const { action, keys, x, y, ref, text, amount } = step.params || step;
  return {
    type: 'computer_control',
    action,
    ...(keys !== undefined && { keys }),
    ...(x !== undefined && { x }),
    ...(y !== undefined && { y }),
    ...(ref !== undefined && { ref }),
    ...(text !== undefined && { text }),
    ...(amount !== undefined && { amount }),
    status: 'requires_agent_execution',
    note: 'Execute via Yogatik computer_control tool',
  };
}

function dispatchScreenInspectStep(step) {
  return {
    type: 'screen_inspect',
    includeOcr: (step.params || step).includeOcr !== false,
    status: 'requires_agent_execution',
    note: 'Execute via Yogatik screen_inspect tool to capture current window state',
  };
}

function dispatchBrowserControlStep(step) {
  const { action, url, ref, text, value, selector, submit, confirmed, keys, type, target, expected, timeout } = step.params || step;
  return {
    type: 'browser_control',
    action,
    ...(url !== undefined && { url }),
    ...(ref !== undefined && { ref }),
    ...(text !== undefined && { text }),
    ...(value !== undefined && { value }),
    ...(selector !== undefined && { selector }),
    ...(submit !== undefined && { submit }),
    ...(confirmed !== undefined && { confirmed }),
    ...(keys !== undefined && { keys }),
    ...(type !== undefined && { type }),
    ...(target !== undefined && { target }),
    ...(expected !== undefined && { expected }),
    ...(timeout !== undefined && { timeout }),
    status: 'requires_agent_execution',
    note: 'Execute via Yogatik browser_control tool',
  };
}

function dispatchDesktopActionStep(step) {
  const { action: act, targetApp, targetUrl, keys: hotkeyKeys, text: clipText } = step.params || step;
  return {
    type: 'desktop_action',
    action: act,
    ...(targetApp !== undefined && { targetApp }),
    ...(targetUrl !== undefined && { targetUrl }),
    ...(hotkeyKeys !== undefined && { keys: hotkeyKeys }),
    ...(clipText !== undefined && { text: clipText }),
    status: 'requires_agent_execution',
    note: 'Execute via Yogatik desktop_action tool',
  };
}

function dispatchTerminalRunStep(step) {
  const { command, cwd, timeout = 30000 } = step.params || step;
  if (typeof command !== 'string' || !command.trim()) {
    return { type: 'terminal_run', status: 'failed', error: 'terminal_run step missing command', timestamp: new Date().toISOString() };
  }
  return {
    type: 'terminal_run',
    command,
    ...(typeof cwd === 'string' && { cwd }),
    ...(Number.isFinite(Number(timeout)) && { timeout: Math.max(1, Math.min(Number(timeout), 30000)) }),
    status: 'requires_agent_execution',
    note: 'Execute through the trusted desktop agent; the remote automation API does not run shell commands.',
    timestamp: new Date().toISOString(),
  };
}

async function executeMacro(macroId, userId) {
  const macro = macros.get(macroId);
  if (!macro) throw new Error('Macro not found');
  if (macro.userId !== userId) throw new Error('Access denied');
  if (!Array.isArray(macro.steps)) throw new Error('Macro steps must be an array');
  const logs = [];
  for (const step of macro.steps) {
    const stepType = step.type || step.action;
    let result;
    switch (stepType) {
      case 'terminal_run':
        result = dispatchTerminalRunStep(step);
        break;
      case 'computer_control':
        result = dispatchComputerControlStep(step);
        break;
      case 'screen_inspect':
        result = dispatchScreenInspectStep(step);
        break;
      case 'browser_control':
        result = dispatchBrowserControlStep(step);
        break;
      case 'desktop_action':
        result = dispatchDesktopActionStep(step);
        break;
      default:
        result = {
          type: stepType,
          status: 'skipped',
          error: `Unknown step type: ${stepType}`,
          timestamp: new Date().toISOString(),
        };
    }
    logs.push(result);
  }
  const overall = logs.some(log => log.status === 'failed')
    ? 'completed_with_errors'
    : logs.some(log => log.status === 'requires_agent_execution')
      ? 'requires_agent_execution'
      : logs.some(log => log.status === 'skipped')
        ? 'completed_with_skips'
        : 'completed';
  return { status: overall, logs };
}

export default router;
