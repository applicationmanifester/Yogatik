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

import templatesRouter from './routes/templates.js';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/v1/templates', templatesRouter);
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

describe('Template Routes', () => {
  const app = makeApp();

  it('should list available project templates', async () => {
    const res = await req(app, 'GET', '/v1/templates');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.templates)).toBe(true);
    expect(res.body.templates.length).toBeGreaterThan(0);
  });

  it('should return 404 for unknown template and block path traversal', async () => {
    const notFound = await req(app, 'POST', '/v1/templates/does-not-exist/scaffold', {
      projectName: 'App',
    });
    expect(notFound.status).toBe(404);

    const listRes = await req(app, 'GET', '/v1/templates');
    const firstId = listRes.body.templates[0].id;
    const traversal = await req(app, 'POST', `/v1/templates/${firstId}/scaffold`, {
      projectName: 'App',
      targetPath: '/../../../outside-workspace',
    });
    expect(traversal.status).toBeGreaterThanOrEqual(400);
  });
});
