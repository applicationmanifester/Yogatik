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

import browserAgentRouter from './routes/browser_agent.js';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/v1/browser-agent', browserAgentRouter);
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

describe('Browser Agent Routes', () => {
  const app = makeApp();

  it('should create a session, queue an action, and fetch state', async () => {
    const createRes = await req(app, 'POST', '/v1/browser-agent/sessions', {
      url: 'https://example.com',
      headless: true,
    });
    expect(createRes.status).toBe(201);
    expect(createRes.body.sessionId).toBeDefined();

    const actRes = await req(app, 'POST', `/v1/browser-agent/sessions/${createRes.body.sessionId}/actions`, {
      type: 'click',
      selector: '#submit',
    });
    expect(actRes.status).toBe(200);
    expect(actRes.body.status).toBe('queued');

    const getRes = await req(app, 'GET', `/v1/browser-agent/sessions/${createRes.body.sessionId}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.actions).toHaveLength(1);
  });
});
