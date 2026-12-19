import { describe, it, expect, vi, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpWorkflowDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yogatik-wf-test-'));
process.env.WORKFLOW_DIR = tmpWorkflowDir;

vi.mock('./auth.js', () => ({
  authenticateToken: (req, _res, next) => {
    req.user = { userId: 'test-user-123', role: 'user' };
    next();
  },
  requireAdmin: (_req, _res, next) => next(),
  JWT_SECRET: 'test-secret',
}));

import workflowRouter from './routes/workflows.js';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/v1/workflows', workflowRouter);
  return app;
}

function req(app, method, url, body) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url, 'http://localhost');
    const server = app.listen(0, () => {
      const r = http.request(
        {
          hostname: 'localhost',
          port: server.address().port,
          path: urlObj.pathname + urlObj.search,
          method,
          headers: body ? { 'Content-Type': 'application/json' } : {},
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

describe('Workflow Routes', () => {
  const app = makeApp();

  afterAll(() => {
    try { fs.rmSync(tmpWorkflowDir, { recursive: true, force: true }); } catch {}
  });

  it('should reject missing workflow name', async () => {
    const res = await req(app, 'POST', '/v1/workflows', { nodes: [], edges: [] });
    expect(res.status).toBe(400);
  });

  it('should create, list, update, execute, and delete a workflow', async () => {
    const createRes = await req(app, 'POST', '/v1/workflows', {
      name: 'Test Workflow',
      nodes: [{ id: 'n1', type: 'llm_chat', data: {} }],
      edges: [],
    });
    expect(createRes.status).toBe(201);
    expect(createRes.body.id).toBeDefined();

    const listRes = await req(app, 'GET', '/v1/workflows');
    expect(listRes.status).toBe(200);
    expect(listRes.body.workflows.some((w) => w.id === createRes.body.id)).toBe(true);

    const updRes = await req(app, 'PUT', `/v1/workflows/${createRes.body.id}`, {
      name: 'Updated Workflow',
    });
    expect(updRes.status).toBe(200);
    expect(updRes.body.name).toBe('Updated Workflow');

    const execRes = await req(app, 'POST', `/v1/workflows/${createRes.body.id}/execute`, {
      inputs: { hello: 'world' },
    });
    expect(execRes.status).toBe(200);
    expect(execRes.body.executionId).toBeDefined();

    const delRes = await req(app, 'DELETE', `/v1/workflows/${createRes.body.id}`);
    expect(delRes.status).toBe(200);
  });
});
