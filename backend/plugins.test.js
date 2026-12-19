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

import pluginsRouter from './routes/plugins.js';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/v1/plugins', pluginsRouter);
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

describe('Plugin Routes', () => {
  const app = makeApp();

  it('should register, list, fetch, and unregister a plugin', async () => {
    const createRes = await req(app, 'POST', '/v1/plugins', {
      name: 'Test Plugin',
      version: '1.0.0',
      capabilities: ['fs.read'],
    });
    expect(createRes.status).toBe(201);
    expect(createRes.body.id).toBeDefined();

    const listRes = await req(app, 'GET', '/v1/plugins');
    expect(listRes.status).toBe(200);
    expect(listRes.body.plugins.some((p) => p.id === createRes.body.id)).toBe(true);

    const getRes = await req(app, 'GET', `/v1/plugins/${createRes.body.id}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.name).toBe('Test Plugin');

    const delRes = await req(app, 'DELETE', `/v1/plugins/${createRes.body.id}`);
    expect(delRes.status).toBe(200);
  });

  it('should reject invalid plugin capabilities', async () => {
    const res = await req(app, 'POST', '/v1/plugins', {
      name: 'Bad Plugin',
      version: '1.0.0',
      capabilities: ['root.shell'],
    });
    expect(res.status).toBe(400);
  });
});
