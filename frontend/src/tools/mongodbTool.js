/**
 * MongoDB tool — run queries/aggregations against MongoDB.
 * Requires MONGODB_URI environment variable.
 * Supports find, insertOne, insertMany, updateOne, updateMany, deleteOne, deleteMany, aggregate, countDocuments.
 */
import { MongoClient } from 'mongodb';

const clients = new Map();

function getClient(ctx) {
  const uri = ctx?.mongodbUri || globalThis.process?.env?.MONGODB_URI;
  if (!uri) {
    throw new Error('MONGODB_URI not configured — set MONGODB_URI env var or pass mongodbUri in context');
  }
  if (!clients.has(uri)) {
    clients.set(uri, new MongoClient(uri));
  }
  return clients.get(uri);
}

export const mongodbTool = {
  schema: {
    type: 'function',
    function: {
      name: 'mongodb_query',
      description: 'Run a MongoDB operation. Supported actions: find, insertOne, insertMany, updateOne, updateMany, deleteOne, deleteMany, aggregate, countDocuments, distinct.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'MongoDB operation: find | insertOne | insertMany | updateOne | updateMany | deleteOne | deleteMany | aggregate | countDocuments | distinct' },
          database: { type: 'string', description: 'Database name' },
          collection: { type: 'string', description: 'Collection name' },
          filter: { type: 'object', description: 'Query filter (for find/update/delete/countDocuments/distinct)', default: {} },
          document: { type: 'object', description: 'Document to insert (for insertOne/updateOne/replaceOne)', default: {} },
          documents: { type: 'array', description: 'Documents to insert (for insertMany)', items: {}, default: [] },
          update: { type: 'object', description: 'Update operations (for updateOne/updateMany)', default: {} },
          pipeline: { type: 'array', description: 'Aggregation pipeline stages (for aggregate)', items: {}, default: [] },
          options: { type: 'object', description: 'Additional options (limit, sort, projection, upsert, etc.)', default: {} },
          key: { type: 'string', description: 'Field name for distinct operation' },
        },
        required: ['action', 'database', 'collection'],
      },
    },
  },
  execute: async ({ action, database, collection, filter = {}, document = {}, documents = [], update = {}, pipeline = [], options = {}, key }, ctx) => {
    const client = getClient(ctx);
    await client.connect();
    try {
      const db = client.db(database);
      const coll = db.collection(collection);

      switch (action) {
        case 'find': {
          const cursor = coll.find(filter, options);
          const results = await cursor.toArray();
          return { success: true, results, count: results.length };
        }
        case 'insertOne': {
          const res = await coll.insertOne(document);
          return { success: true, insertedId: res.insertedId, acknowledged: res.acknowledged };
        }
        case 'insertMany': {
          const res = await coll.insertMany(documents);
          return { success: true, insertedIds: res.insertedIds, acknowledged: res.acknowledged };
        }
        case 'updateOne': {
          const res = await coll.updateOne(filter, update, options);
          return { success: true, matchedCount: res.matchedCount, modifiedCount: res.modifiedCount, upsertedId: res.upsertedId };
        }
        case 'updateMany': {
          const res = await coll.updateMany(filter, update, options);
          return { success: true, matchedCount: res.matchedCount, modifiedCount: res.modifiedCount };
        }
        case 'deleteOne': {
          const res = await coll.deleteOne(filter);
          return { success: true, deletedCount: res.deletedCount };
        }
        case 'deleteMany': {
          const res = await coll.deleteMany(filter);
          return { success: true, deletedCount: res.deletedCount };
        }
        case 'aggregate': {
          const results = await coll.aggregate(pipeline, options).toArray();
          return { success: true, results, count: results.length };
        }
        case 'countDocuments': {
          const count = await coll.countDocuments(filter, options);
          return { success: true, count };
        }
        case 'distinct': {
          if (!key) throw new Error('key is required for distinct action');
          const results = await coll.distinct(key, filter, options);
          return { success: true, results, count: results.length };
        }
        default:
          throw new Error(`Unknown MongoDB action: ${action}`);
      }
    } finally {
      // Keep connection open for reuse; don't close
    }
  },
};
