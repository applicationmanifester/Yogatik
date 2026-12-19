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

import acRouter from './routes/agentic_code.js';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/v1/agentic-code', acRouter);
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

describe('Agentic Code Routes', () => {
  const app = makeApp();

  it('should require objective when creating a session', async () => {
    const res = await req(app, 'POST', '/v1/agentic-code/sessions', {});
    expect(res.status).toBe(400);
  });

  it('should create, fetch, and step an agentic code session', async () => {
    const createRes = await req(app, 'POST', '/v1/agentic-code/sessions', {
      objective: 'Fix failing unit test',
    });
    expect(createRes.status).toBe(201);
    expect(createRes.body.sessionId).toBeDefined();

    const getRes = await req(app, 'GET', `/v1/agentic-code/sessions/${createRes.body.sessionId}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.objective).toBe('Fix failing unit test');

    const stepRes = await req(app, 'POST', `/v1/agentic-code/sessions/${createRes.body.sessionId}/step`, {});
    expect(stepRes.status).toBe(200);
    expect(stepRes.body.status).toBe('running');
  });
});
