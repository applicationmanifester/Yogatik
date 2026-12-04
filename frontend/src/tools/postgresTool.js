/**
 * PostgreSQL tool — run read-only parameterized SQL queries against PostgreSQL.
 * Requires DATABASE_URL environment variable.
 * Write operations (INSERT/UPDATE/DELETE/DROP/etc.) are blocked by default.
 */
import { Pool } from 'pg';

const pools = new Map();

function getPool(ctx) {
  const key = ctx?.databaseUrl || globalThis.process?.env?.DATABASE_URL;
  if (!key) {
    throw new Error('DATABASE_URL not configured — set DATABASE_URL env var or pass databaseUrl in context');
  }
  if (!pools.has(key)) {
    pools.set(key, new Pool({ connectionString: key }));
  }
  return pools.get(key);
}

export const postgresTool = {
  schema: {
    type: 'function',
    function: {
      name: 'postgres_query',
      description: 'Run a read-only SQL query against PostgreSQL. Returns rows and rowCount.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'SQL SELECT query (parameterized with $1, $2, ... placeholders)' },
          params: { type: 'array', description: 'Query parameter values', items: {}, default: [] },
          readonly: { type: 'boolean', description: 'Enforce read-only mode (default true)', default: true },
        },
        required: ['query'],
      },
    },
  },
  execute: async ({ query, params = [], readonly = true } = {}, ctx) => {
    if (typeof query !== 'string' || !query.trim()) {
      return { success: false, error: 'query is required and must be a non-empty string' }
    }
    if (readonly && /^\s*(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE)\b/i.test(query.trim())) {
      throw new Error('Write operation blocked in readonly mode');
    }

    const pool = getPool(ctx);
    const client = await pool.connect();
    try {
      const res = await client.query(query, params);
      return {
        success: true,
        rows: res.rows,
        rowCount: res.rowCount,
      };
    } finally {
      client.release();
    }
  },
};
