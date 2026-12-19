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

import cronRouter from './routes/cron.js';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/v1/cron', cronRouter);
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

describe('Cron Routes', () => {
  const app = makeApp();

  it('should create, list, toggle, and delete a scheduled job', async () => {
    const createRes = await req(app, 'POST', '/v1/cron/jobs', {
      name: 'Daily Digest',
      cronPattern: '0 9 * * *',
    });
    expect(createRes.status).toBe(201);
    expect(createRes.body.active).toBe(true);

    const listRes = await req(app, 'GET', '/v1/cron/jobs');
    expect(listRes.status).toBe(200);
    expect(listRes.body.scheduledJobs.some((j) => j.id === createRes.body.id)).toBe(true);

    const toggleRes = await req(app, 'PATCH', `/v1/cron/jobs/${createRes.body.id}/toggle`);
    expect(toggleRes.status).toBe(200);
    expect(toggleRes.body.active).toBe(false);

    const delRes = await req(app, 'DELETE', `/v1/cron/jobs/${createRes.body.id}`);
    expect(delRes.status).toBe(200);
  });
});
