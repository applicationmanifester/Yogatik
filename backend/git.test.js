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

import gitRouter from './routes/git.js';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/v1/git', gitRouter);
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

describe('Git Routes', () => {
  const app = makeApp();

  it('should reject empty commit message and invalid staging input', async () => {
    const commitRes = await req(app, 'POST', '/v1/git/commit', { message: '   ' });
    expect(commitRes.status).toBe(400);

    const addRes = await req(app, 'POST', '/v1/git/add', { files: 'not-an-array' });
    expect(addRes.status).toBe(400);
  });

  it('should reject repoPath escaping the workspace root', async () => {
    const res = await req(app, 'GET', '/v1/git/status?repoPath=/../../../outside');
    expect(res.status).toBeGreaterThanOrEqual(400);
  });
});
