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

import codeRouter from './routes/code.js';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/v1/code', codeRouter);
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

describe('Code Routes', () => {
  const app = makeApp();

  it('should complete code and return prefix/suffix', async () => {
    const res = await req(app, 'POST', '/v1/code/complete', {
      filePath: 'test.js',
      content: 'const x = 1;',
      cursorPosition: 6,
      language: 'javascript',
    });
    expect(res.status).toBe(200);
    expect(res.body.prefix).toBe('const ');
    expect(res.body.suffix).toBe('x = 1;');
  });

  it('should return refactor suggestions and validate missing instruction', async () => {
    const bad = await req(app, 'POST', '/v1/code/refactor', { files: ['a.js'] });
    expect(bad.status).toBe(400);

    const ok = await req(app, 'POST', '/v1/code/refactor', {
      files: ['a.js'],
      instruction: 'Use const',
    });
    expect(ok.status).toBe(200);
    expect(ok.body.suggestions).toHaveLength(1);
  });
});
