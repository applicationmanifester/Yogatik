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

import collabRouter from './routes/collab.js';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/v1/collab', collabRouter);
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

describe('Collab Routes', () => {
  const app = makeApp();

  it('should create a room, post a message, and read messages', async () => {
    const roomRes = await req(app, 'POST', '/v1/collab/rooms', { name: 'Design Sync' });
    expect(roomRes.status).toBe(201);
    expect(roomRes.body.id).toBeDefined();

    const msgRes = await req(app, 'POST', `/v1/collab/rooms/${roomRes.body.id}/messages`, {
      text: 'Hello room',
    });
    expect(msgRes.status).toBe(201);

    const listRes = await req(app, 'GET', `/v1/collab/rooms/${roomRes.body.id}/messages`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.messages.some((m) => m.text === 'Hello room')).toBe(true);
  });
});
