import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import http from 'node:http';

vi.mock('./auth.js', () => ({
  authenticateToken: (req, _res, next) => {
    req.user = { userId: 'test-user-123', role: 'user' };
    next();
  },
  requireAdmin: (_req, _res, next) => next(),
  JWT_SECRET: 'test-secret',
}));

import atRouter from './routes/agent_templates.js';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/v1/agent-templates', atRouter);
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

describe('Agent Template Routes', () => {
  const app = makeApp();

  it('should list agent templates', async () => {
    const res = await req(app, 'GET', '/v1/agent-templates');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.templates)).toBe(true);
    expect(res.body.templates.length).toBeGreaterThan(0);
  });

  it('should get a single template and spawn a crew', async () => {
    const listRes = await req(app, 'GET', '/v1/agent-templates');
    const firstId = listRes.body.templates[0].id;

    const getRes = await req(app, 'GET', `/v1/agent-templates/${firstId}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.id).toBe(firstId);

    const spawnRes = await req(app, 'POST', `/v1/agent-templates/${firstId}/spawn`, {
      name: 'Test Crew',
      objective: 'Verify tests',
    });
    expect(spawnRes.status).toBe(201);
    expect(spawnRes.body.crewId).toBeDefined();
    expect(spawnRes.body.crew.name).toBe('Test Crew');
  });

  it('should return 404 for unknown template', async () => {
    const res = await req(app, 'GET', '/v1/agent-templates/nonexistent-id');
    expect(res.status).toBe(404);
  });
});
