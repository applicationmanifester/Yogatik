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

import syncRouter from './routes/sync.js';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/v1/sync', syncRouter);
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

describe('Sync Routes', () => {
  const app = makeApp();

  it('should get initial status and toggle cloud sync', async () => {
    const initRes = await req(app, 'GET', '/v1/sync/status');
    expect(initRes.status).toBe(200);
    expect(initRes.body.syncEnabled).toBe(false);
    expect(initRes.body.encrypted).toBe(true);

    const toggleRes = await req(app, 'POST', '/v1/sync/toggle', { enabled: true });
    expect(toggleRes.status).toBe(200);
    expect(toggleRes.body.syncEnabled).toBe(true);
    expect(toggleRes.body.lastSync).toBeTruthy();
  });
});
