/**
 * toolCache.js
 *
 * TTL-based result cache for Yogatik AI agent tools.
 * Caches results of idempotent / expensive tool calls keyed by
 * toolName + stable JSON serialization of arguments.
 *
 * Features:
 *   - Configurable TTL per tool
 *   - Max cache size with LRU eviction
 *   - Cache hit/miss statistics
 *   - Cache invalidation per tool or globally
 */

const DEFAULT_TTL_MS = 300000; // 5 minutes
const DEFAULT_MAX_SIZE = 500;

class CacheEntry {
  constructor(value, ttlMs) {
    this.value = value;
    this.createdAt = Date.now();
    this.ttlMs = ttlMs;
    this.accessCount = 0;
    this.lastAccessedAt = Date.now();
  }

  get isExpired() {
    return Date.now() - this.createdAt > this.ttlMs;
  }

  touch() {
    this.accessCount++;
    this.lastAccessedAt = Date.now();
  }
}

class ToolCache {
  constructor(options = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.maxSize = options.maxSize ?? DEFAULT_MAX_SIZE;
    // Per-tool TTL overrides: toolName -> ttlMs
    this.toolTtl = new Map();
    // Main cache: key -> CacheEntry
    this.cache = new Map();
    // Order tracking for LRU: key -> timestamp (accessed)
    this.accessOrder = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  /**
   * Set TTL override for a specific tool.
   */
  setTtlForTool(toolName, ttlMs) {
    this.toolTtl.set(toolName, ttlMs);
  }

  /**
   * Generate a stable cache key from tool name + args.
   */
  _key(toolName, args) {
    try {
      const stable = JSON.stringify(args, Object.keys(args || {}).sort());
      return `${toolName}:${stable}`;
    } catch {
      return `${toolName}:${String(args)}`;
    }
  }

  /**
   * Get a cached result if present and not expired.
   * @returns {object|null} { hit: true, value } or { hit: false }
   */
  get(toolName, args) {
    const key = this._key(toolName, args);
    const entry = this.cache.get(key);

    if (!entry) {
      this.misses++;
      return { hit: false };
    }

    if (entry.isExpired) {
      this.cache.delete(key);
      this.accessOrder.delete(key);
      this.misses++;
      return { hit: false };
    }

    entry.touch();
    this.accessOrder.set(key, Date.now());
    this.hits++;
    return { hit: true, value: entry.value };
  }

  /**
   * Store a result in the cache.
   */
  set(toolName, args, value) {
    const key = this._key(toolName, args);
    const ttl = this.toolTtl.get(toolName) ?? this.ttlMs;

    // Evict if at capacity
    if (this.cache.size >= this.maxSize && !this.cache.has(key)) {
      this._evictLru();
    }

    const entry = new CacheEntry(value, ttl);
    this.cache.set(key, entry);
    this.accessOrder.set(key, Date.now());
  }

  /**
   * Evict least recently used entry.
   */
  _evictLru() {
    let lruKey = null;
    let lruTime = Infinity;
    for (const [key, time] of this.accessOrder) {
      if (time < lruTime) {
        lruTime = time;
        lruKey = key;
      }
    }
    if (lruKey !== null) {
      this.cache.delete(lruKey);
      this.accessOrder.delete(lruKey);
    }
  }

  /**
   * Invalidate all cache entries for a specific tool.
   * @returns {number} count of invalidated entries
   */
  invalidateTool(toolName) {
    let count = 0;
    const prefix = `${toolName}:`;
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) {
        this.cache.delete(key);
        this.accessOrder.delete(key);
        count++;
      }
    }
    return count;
  }

  /**
   * Clear the entire cache.
   */
  clear() {
    this.cache.clear();
    this.accessOrder.clear();
    this.hits = 0;
    this.misses = 0;
  }

  /**
   * Get cache statistics.
   */
  getStats() {
    const total = this.hits + this.misses;
    return {
      size: this.cache.size,
      maxSize: this.maxSize,
      hits: this.hits,
      misses: this.misses,
      hitRate: total > 0 ? (this.hits / total) * 100 : 0,
      ttlMs: this.ttlMs,
    };
  }
}

// Singleton instance shared across all tools
const sharedCache = new ToolCache();

/**
 * Wrap a tool's execute function with caching.
 * Only caches results that look like { success: true } objects.
 * @param {Function} execute - original tool.execute(args, ctx)
 * @param {string} toolName - canonical tool name
 * @param {object} options - { ttlMs, skipCache (fn), forceCache (fn) }
 * @returns {Function} wrapped execute
 */
export function wrapExecuteWithCache(execute, toolName, options = {}) {
  return async function cachedExecute(args, ctx) {
    const skipCache = options.skipCache ? options.skipCache(args, ctx) : false;
    const forceCache = options.forceCache ? options.forceCache(args, ctx) : false;

    // Check cache first (unless skipped)
    if (!skipCache) {
      const cached = sharedCache.get(toolName, args);
      if (cached.hit) {
        return { ...cached.value, _cached: true };
      }
    }

    // Execute the tool
    const result = await execute.call(this, args, ctx);

    // Cache successful results (unless forced off)
    if (!forceCache && result && result.success === true) {
      sharedCache.set(toolName, args, result);
    } else if (forceCache && result) {
      sharedCache.set(toolName, args, result);
    }

    return result;
  };
}

/**
 * Invalidate cache for a specific tool.
 * @param {string} toolName
 * @returns {number}
 */
export function invalidateToolCache(toolName) {
  return sharedCache.invalidateTool(toolName);
}

/**
 * Clear entire cache.
 */
export function clearToolCache() {
  sharedCache.clear();
}

/**
 * Get cache statistics.
 */
export function getCacheStats() {
  return sharedCache.getStats();
}

/**
 * Set TTL override for a specific tool.
 * @param {string} toolName
 * @param {number} ttlMs
 */
export function setToolCacheTtl(toolName, ttlMs) {
  sharedCache.setTtlForTool(toolName, ttlMs);
}

export default {
  wrapExecuteWithCache,
  invalidateToolCache,
  clearToolCache,
  getCacheStats,
  setToolCacheTtl,
};