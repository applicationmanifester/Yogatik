/**
 * MySQL tool — run parameterized SQL queries against MySQL.
 * Requires MYSQL_URL or MYSQL_HOST/MYSQL_USER/MYSQL_PASSWORD/MYSQL_DATABASE env vars.
 * Write operations blocked by default in readonly mode.
 */
import mysql from 'mysql2/promise';

const pools = new Map();

function getPool(ctx) {
  const url = ctx?.mysqlUrl || globalThis.process?.env?.MYSQL_URL;
  const host = ctx?.mysqlHost || globalThis.process?.env?.MYSQL_HOST;
  const user = ctx?.mysqlUser || globalThis.process?.env?.MYSQL_USER;
  const password = ctx?.mysqlPassword || globalThis.process?.env?.MYSQL_PASSWORD;
  const database = ctx?.mysqlDatabase || globalThis.process?.env?.MYSQL_DATABASE;
  const port = ctx?.mysqlPort || globalThis.process?.env?.MYSQL_PORT || 3306;

  let key;
  if (url) {
    key = url;
  } else if (host && user && database) {
    key = `${host}:${port}/${database}/${user}`;
  } else {
    throw new Error('MySQL credentials not configured — set MYSQL_URL or MYSQL_HOST/MYSQL_USER/MYSQL_PASSWORD/MYSQL_DATABASE');
  }

  if (!pools.has(key)) {
    const config = url ? { uri: url } : { host, port, user, password, database };
    pools.set(key, mysql.createPool(config));
  }
  return pools.get(key);
}

export const mysqlTool = {
  schema: {
    type: 'function',
    function: {
      name: 'mysql_query',
      description: 'Run a parameterized SQL query against MySQL. Returns rows and rowCount. Supports SELECT, INSERT, UPDATE, DELETE (unless readonly is true).',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'SQL query (parameterized with ? placeholders)' },
          params: { type: 'array', description: 'Query parameter values', items: {}, default: [] },
          readonly: { type: 'boolean', description: 'Enforce read-only mode (default true)', default: true },
        },
        required: ['query'],
      },
    },
  },
  execute: async ({ query, params = [], readonly = true }, ctx) => {
    if (readonly && /^\s*(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|REPLACE)\b/i.test(query.trim())) {
      throw new Error('Write operation blocked in readonly mode');
    }

    const pool = getPool(ctx);
    const connection = await pool.getConnection();
    try {
      const [rows] = await connection.query(query, params);
      return {
        success: true,
        rows,
        rowCount: Array.isArray(rows) ? rows.length : 0,
      };
    } finally {
      connection.release();
    }
  },
};
