import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import http from 'node:http';

vi.mock('./auth.js', () => ({
  authenticateToken: (req, _res, next) => {
    const uid = req.headers['x-test-user'] || 'test-user-123';
    req.user = { userId: String(uid), role: 'user' };
    next();
  },
  requireAdmin: (_req, _res, next) => next(),
  JWT_SECRET: 'test-secret',
}));

import autoRouter from './routes/automation.js';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/v1/automation', autoRouter);
  return app;
}

function req(app, method, url, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url, 'http://localhost');
    const server = app.listen(0, () => {
      const r = http.request(
        {
          hostname: 'localhost',
          port: server.address().port,
          path: urlObj.pathname + urlObj.search,
          method,
          headers: {
            ...(body ? { 'Content-Type': 'application/json' } : {}),
            ...headers,
          },
        },
        (res) => {
          let data = '';
          res.on('data', (c) => (data += c));
          res.on('end', () => {
            server.close(() => {
              let parsed = {};
              try { parsed = data ? JSON.parse(data) : {}; } catch { parsed = { raw: data }; }
              resolve({ status: res.statusCode, body: parsed });
            });
          });
        }
      );
      r.on('error', (err) => server.close(() => reject(err)));
      if (body) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

describe('Automation Routes', () => {
  const app = makeApp();

  it('should create, list, and delete a macro', async () => {
    const createRes = await req(app, 'POST', '/v1/automation/macros', {
      name: 'Demo Macro',
      steps: [{ type: 'terminal_run', command: 'echo hello' }],
      description: 'A test macro',
    });
    expect(createRes.status).toBe(201);
    expect(createRes.body.id).toBeDefined();
    expect(createRes.body.name).toBe('Demo Macro');

    const listRes = await req(app, 'GET', '/v1/automation/macros');
    expect(listRes.status).toBe(200);
    expect(listRes.body.macros.some((m) => m.id === createRes.body.id)).toBe(true);

    const delOther = await req(app, 'DELETE', `/v1/automation/macros/${createRes.body.id}`, null, { 'x-test-user': 'other-user' });
    expect(delOther.status).toBe(403);

    const delRes = await req(app, 'DELETE', `/v1/automation/macros/${createRes.body.id}`);
    expect(delRes.status).toBe(200);
  });

  it('should reject macro creation without a name', async () => {
    const res = await req(app, 'POST', '/v1/automation/macros', {
      steps: [{ type: 'terminal_run', command: 'echo hi' }],
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('Name is required');
  });

  it('should dispatch mixed-step macro for agent execution and expose executionId', async () => {
    const createRes = await req(app, 'POST', '/v1/automation/macros', {
      name: 'Mixed Macro',
      steps: [
        { type: 'screen_inspect' },
        { type: 'computer_control', action: 'click', x: 100, y: 200 },
        { type: 'terminal_run', command: 'echo done' },
        { type: 'browser_control', action: 'navigate', url: 'https://example.com' },
        { type: 'desktop_action', action: 'hotkey', keys: 'ctrl+c' },
      ],
    });
    const execRes = await req(app, 'POST', `/v1/automation/macros/${createRes.body.id}/execute`);
    expect(execRes.status).toBe(200);
    expect(execRes.body.executionId).toBeDefined();
    expect(execRes.body.status).toBe('requires_agent_execution');
    expect(execRes.body.logs).toHaveLength(5);
    expect(execRes.body.logs.map((l) => l.type)).toEqual([
      'screen_inspect',
      'computer_control',
      'terminal_run',
      'browser_control',
      'desktop_action',
    ]);
    expect(execRes.body.logs.every((l) => l.status === 'requires_agent_execution')).toBe(true);
  });

  it('should return 404 for executing a non-existent macro', async () => {
    const res = await req(app, 'POST', '/v1/automation/macros/does-not-exist/execute');
    expect(res.status).toBe(404);
  });

  it('should handle unknown step type gracefully', async () => {
    const createRes = await req(app, 'POST', '/v1/automation/macros', {
      name: 'Unknown Step Macro',
      steps: [{ type: 'unknown_tool', payload: {} }],
    });
    const execRes = await req(app, 'POST', `/v1/automation/macros/${createRes.body.id}/execute`);
    expect(execRes.status).toBe(200);
    expect(execRes.body.status).toBe('completed_with_skips');
    expect(execRes.body.logs[0].status).toBe('skipped');
  });

  it('should enforce ownership on cron jobs and browser sessions', async () => {
    const macroRes = await req(app, 'POST', '/v1/automation/macros', {
      name: 'Cron Macro',
      steps: [{ type: 'screen_inspect' }],
    });
    const cronRes = await req(app, 'POST', '/v1/automation/cron', {
      macroId: macroRes.body.id,
      cronPattern: '0 * * * *',
    });
    expect(cronRes.status).toBe(201);

    const otherCronDel = await req(app, 'DELETE', `/v1/automation/cron/${cronRes.body.id}`, null, { 'x-test-user': 'other-user' });
    expect(otherCronDel.status).toBe(403);

    const sessRes = await req(app, 'POST', '/v1/automation/browser/session', { url: 'https://example.com' });
    expect(sessRes.status).toBe(201);

    const otherSessGet = await req(app, 'GET', `/v1/automation/browser/session/${sessRes.body.sessionId}`, null, { 'x-test-user': 'other-user' });
    expect(otherSessGet.status).toBe(403);
  });
});
