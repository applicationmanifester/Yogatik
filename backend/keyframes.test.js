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

import keyframesRouter from './routes/keyframes.js';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/v1/keyframes', keyframesRouter);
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

describe('Keyframes Routes', () => {
  const app = makeApp();

  it('should return 501 when video continuation is not configured', async () => {
    const res = await req(app, 'POST', '/v1/keyframes/extend', {
      videoPath: 'clip.mp4',
      extendSeconds: 3,
    });
    expect(res.status).toBe(501);
  });

  it('should return 404 for unknown keyframe job or invalid output', async () => {
    const statusRes = await req(app, 'GET', '/v1/keyframes/status/missing');
    expect(statusRes.status).toBe(404);

    const outRes = await req(app, 'GET', '/v1/keyframes/output/bad.txt');
    expect(outRes.status).toBe(404);
  });
});
