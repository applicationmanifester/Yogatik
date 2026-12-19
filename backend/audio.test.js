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

import audioRouter from './routes/audio.js';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/v1/audio', audioRouter);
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

describe('Audio Routes', () => {
  const app = makeApp();

  it('should reject generate without prompt', async () => {
    const res = await req(app, 'POST', '/v1/audio/generate', {});
    expect(res.status).toBe(400);
  });

  it('should reject unsupported sfx type with 422', async () => {
    const res = await req(app, 'POST', '/v1/audio/generate', {
      prompt: 'thunder clap',
      type: 'sfx',
    });
    expect(res.status).toBe(422);
  });

  it('should return 404 for unknown audio job and 400 for invalid filename', async () => {
    const statusRes = await req(app, 'GET', '/v1/audio/status/nonexistent-job');
    expect(statusRes.status).toBe(404);

    const outRes = await req(app, 'GET', '/v1/audio/output/not-a-valid-file.txt');
    expect(outRes.status).toBe(400);
  });
});
