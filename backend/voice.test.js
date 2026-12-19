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

import voiceRouter from './routes/voice.js';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/v1/voice', voiceRouter);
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

describe('Voice Routes', () => {
  const app = makeApp();

  it('should list built-in voices and handle SFX 501', async () => {
    const voicesRes = await req(app, 'GET', '/v1/voice/voices');
    expect(voicesRes.status).toBe(200);
    expect(Array.isArray(voicesRes.body.voices)).toBe(true);
    expect(voicesRes.body.voices.some((v) => v.id === 'default')).toBe(true);

    const sfxRes = await req(app, 'POST', '/v1/voice/audio/sfx', { prompt: 'whoosh' });
    expect(sfxRes.status).toBe(501);
  });

  it('should return 404 for unknown voice job', async () => {
    const res = await req(app, 'GET', '/v1/voice/status/nonexistent');
    expect(res.status).toBe(404);
  });
});
