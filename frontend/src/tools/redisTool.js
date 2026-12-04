/**
 * Redis tool — cache, pub/sub, and key-value operations against Redis.
 * Requires REDIS_URL environment variable.
 * Supports get, set, del, exists, expire, ttl, hget, hset, hgetall, publish, subscribe (single), lpush, rpush, lrange.
 */
import Redis from 'ioredis';

const clients = new Map();

function getClient(ctx) {
  const url = ctx?.redisUrl || globalThis.process?.env?.REDIS_URL;
  if (!url) {
    throw new Error('REDIS_URL not configured — set REDIS_URL env var or pass redisUrl in context');
  }
  if (!clients.has(url)) {
    clients.set(url, new Redis(url));
  }
  return clients.get(url);
}

export const redisTool = {
  schema: {
    type: 'function',
    function: {
      name: 'redis_command',
      description: 'Run a Redis command. Supported actions: get, set, del, exists, expire, ttl, hget, hset, hgetall, hdel, publish, lpush, rpush, lrange, llen, sadd, smembers, incr, decr.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'Redis action: get | set | del | exists | expire | ttl | hget | hset | hgetall | hdel | publish | lpush | rpush | lrange | llen | sadd | smembers | incr | decr' },
          key: { type: 'string', description: 'Redis key' },
          value: { type: 'string', description: 'Value to set (for set/hset)' },
          field: { type: 'string', description: 'Hash field (for hget/hset/hdel)' },
          seconds: { type: 'number', description: 'Expiry seconds (for expire)' },
          channel: { type: 'string', description: 'Pub/Sub channel (for publish)' },
          message: { type: 'string', description: 'Message to publish (for publish)' },
          start: { type: 'number', description: 'List start index (for lrange)', default: 0 },
          stop: { type: 'number', description: 'List stop index (for lrange)', default: -1 },
          member: { type: 'string', description: 'Set member (for sadd)' },
        },
        required: ['action', 'key'],
      },
    },
  },
  execute: async ({ action, key, value, field, seconds, channel, message, start = 0, stop = -1, member }, ctx) => {
    const client = getClient(ctx);

    switch (action) {
      case 'get': {
        const val = await client.get(key);
        return { success: true, value: val };
      }
      case 'set': {
        if (value === undefined) throw new Error('value is required for set');
        const opts = seconds ? { EX: seconds } : {};
        await client.set(key, value, opts);
        return { success: true };
      }
      case 'del': {
        const count = await client.del(key);
        return { success: true, deletedCount: count };
      }
      case 'exists': {
        const count = await client.exists(key);
        return { success: true, exists: count > 0 };
      }
      case 'expire': {
        if (!seconds) throw new Error('seconds is required for expire');
        const result = await client.expire(key, seconds);
        return { success: true, set: result === 1 };
      }
      case 'ttl': {
        const ttl = await client.ttl(key);
        return { success: true, ttl };
      }
      case 'hget': {
        if (!field) throw new Error('field is required for hget');
        const val = await client.hget(key, field);
        return { success: true, value: val };
      }
      case 'hset': {
        if (!field || value === undefined) throw new Error('field and value are required for hset');
        await client.hset(key, field, value);
        return { success: true };
      }
      case 'hgetall': {
        const hash = await client.hgetall(key);
        return { success: true, hash };
      }
      case 'hdel': {
        if (!field) throw new Error('field is required for hdel');
        const count = await client.hdel(key, field);
        return { success: true, deletedCount: count };
      }
      case 'publish': {
        if (!channel || message === undefined) throw new Error('channel and message are required for publish');
        const receivers = await client.publish(channel, message);
        return { success: true, receivers };
      }
      case 'lpush': {
        if (value === undefined) throw new Error('value is required for lpush');
        const len = await client.lpush(key, value);
        return { success: true, length: len };
      }
      case 'rpush': {
        if (value === undefined) throw new Error('value is required for rpush');
        const len = await client.rpush(key, value);
        return { success: true, length: len };
      }
      case 'lrange': {
        const items = await client.lrange(key, start, stop);
        return { success: true, items };
      }
      case 'llen': {
        const len = await client.llen(key);
        return { success: true, length: len };
      }
      case 'sadd': {
        if (!member) throw new Error('member is required for sadd');
        const count = await client.sadd(key, member);
        return { success: true, addedCount: count };
      }
      case 'smembers': {
        const members = await client.smembers(key);
        return { success: true, members };
      }
      case 'incr': {
        const val = await client.incr(key);
        return { success: true, value: val };
      }
      case 'decr': {
        const val = await client.decr(key);
        return { success: true, value: val };
      }
      default:
        throw new Error(`Unknown Redis action: ${action}`);
    }
  },
};
