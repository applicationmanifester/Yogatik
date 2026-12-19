import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import http from 'node:http';

vi.mock('./auth.js', () => ({
  authenticateToken: (req, _res, next) => {
    req.user = { userId: 'test-user-123', role: 'admin', permissions: ['chat', 'generate'] };
    next();
  },
  requireAdmin: (_req, _res, next) => next(),
  JWT_SECRET: 'test-secret',
}));

import entRouter from './routes/enterprise.js';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/v1/enterprise', entRouter);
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

describe('Enterprise Routes', () => {
  const app = makeApp();

  it('should return RBAC profile and audit logs', async () => {
    const rbacRes = await req(app, 'GET', '/v1/enterprise/rbac');
    expect(rbacRes.status).toBe(200);
    expect(rbacRes.body.role).toBe('admin');

    const auditRes = await req(app, 'GET', '/v1/enterprise/audit-logs');
    expect(auditRes.status).toBe(200);
    expect(Array.isArray(auditRes.body.auditLogs)).toBe(true);
    expect(auditRes.body.auditLogs.length).toBeGreaterThan(0);
  });
});
