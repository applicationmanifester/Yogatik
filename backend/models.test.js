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

import modelsRouter from './routes/models.js';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/v1/models', modelsRouter);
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

describe('Models Routes', () => {
  const app = makeApp();

  it('should list catalog models and install one', async () => {
    const listRes = await req(app, 'GET', '/v1/models');
    expect(listRes.status).toBe(200);
    expect(Array.isArray(listRes.body.models)).toBe(true);
    const firstId = listRes.body.models[0].id;

    const installRes = await req(app, 'POST', `/v1/models/models/${firstId}/install`);
    expect(installRes.status).toBe(200);
    expect(installRes.body.modelId).toBe(firstId);

    const installedRes = await req(app, 'GET', '/v1/models/models/installed');
    expect(installedRes.status).toBe(200);
    expect(installedRes.body.installedModels.some((m) => m.id === firstId)).toBe(true);
  });

  it('should return 404 when installing unknown model', async () => {
    const res = await req(app, 'POST', '/v1/models/models/nonexistent/install');
    expect(res.status).toBe(404);
  });
});
