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

import mcpRouter from './routes/mcp.js';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/v1/mcp', mcpRouter);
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

describe('MCP Routes', () => {
  const app = makeApp();

  it('should add, list, fetch, and delete an MCP connector', async () => {
    const createRes = await req(app, 'POST', '/v1/mcp/connectors', {
      name: 'Local Stdio MCP',
      transport: 'stdio',
      command: 'node',
      args: ['--version'],
    });
    expect(createRes.status).toBe(201);
    expect(createRes.body.id).toBeDefined();

    const listRes = await req(app, 'GET', '/v1/mcp/connectors');
    expect(listRes.status).toBe(200);
    expect(listRes.body.count).toBeGreaterThanOrEqual(1);

    const getRes = await req(app, 'GET', `/v1/mcp/connectors/${createRes.body.id}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.name).toBe('Local Stdio MCP');

    const delRes = await req(app, 'DELETE', `/v1/mcp/connectors/${createRes.body.id}`);
    expect(delRes.status).toBe(200);
  });

  it('should validate transport and url requirements', async () => {
    const badTransport = await req(app, 'POST', '/v1/mcp/connectors', {
      name: 'Invalid',
      transport: 'grpc',
    });
    expect(badTransport.status).toBe(400);

    const missingUrl = await req(app, 'POST', '/v1/mcp/connectors', {
      name: 'SSE No URL',
      transport: 'sse',
    });
    expect(missingUrl.status).toBe(400);
  });
});
