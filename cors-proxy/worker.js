// cloudflare-worker/index.js
const ALLOWED_HOSTS = new Set([
  'api.openai.com',
  'api.groq.com',
  'openrouter.ai',
  'generativelanguage.googleapis.com',
  'api.anthropic.com',
  'integrate.api.nvidia.com',
  'ai.api.nvidia.com',
  'api.search.brave.com',
  'api.crossref.org',
  'export.arxiv.org',
  'news.google.com',
  'api.duckduckgo.com',
  'html.duckduckgo.com',
  'lite.duckduckgo.com',
  'old-search.marginalia.nu',
  'api.elevenlabs.io',
  'api.github.com',
  'raw.githubusercontent.com',
  'api.kite.trade',
  'kite.zerodha.com'
]);

// Hosts that are explicitly allowed to receive Authorization headers
const CREDENTIAL_ALLOWLIST = new Set([
  'api.openai.com',
  'api.groq.com',
  'openrouter.ai',
  'generativelanguage.googleapis.com',
  'api.anthropic.com',
  'integrate.api.nvidia.com',
  'ai.api.nvidia.com',
  'api.search.brave.com',
  'api.elevenlabs.io',
  'api.kite.trade',
  'kite.zerodha.com'
]);

// Rate limiting
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 180;         // per-origin per window; orchestration fans out to several providers
const RATE_LIMIT_MAX_PER_TARGET = 60;        // per-origin per-target per window
const RATE_LIMIT_MAP_MAX_ENTRIES = 2_000;    // cap before eviction
const RATE_LIMIT_EVICT_COUNT = 500;          // how many to evict when over cap

const rateLimitMap = new Map(); // origin -> { count, windowStart, targets: Map<hostname, count> }

const SENSITIVE_HEADERS = ['cookie', 'x-auth-token', 'x-access-token'];

// Named exports for unit tests (corsPolicy.test.js). The default export
// below is the live worker entry point — same behaviour either way.
export {
  ALLOWED_HOSTS,
  CREDENTIAL_ALLOWLIST,
  SENSITIVE_HEADERS,
  RATE_LIMIT_WINDOW_MS,
  RATE_LIMIT_MAX_REQUESTS,
  RATE_LIMIT_MAX_PER_TARGET,
  rateLimitMap,
};

export function isHostAllowed(hostname) {
  return ALLOWED_HOSTS.has(hostname);
}

export function canReceiveCredentials(hostname) {
  return CREDENTIAL_ALLOWLIST.has(hostname);
}

export function resetRateLimits() {
  rateLimitMap.clear();
}

function resolveCorsOrigin(requestOrigin, env) {
  const configured = env?.ALLOWED_ORIGINS;
  if (!configured) return '*';
  const allowlist = String(configured).split(',').map(s => s.trim()).filter(Boolean);
  if (allowlist.length === 0) return '*';
  return allowlist.includes(requestOrigin) ? requestOrigin : null;
}

function corsHeaders(corsOrigin, extra = {}) {
  const headers = new Headers(extra);
  if (corsOrigin) {
    headers.set('Access-Control-Allow-Origin', corsOrigin);
    headers.set('Access-Control-Expose-Headers', '*');
    headers.set('Vary', 'Origin');
  }
  return headers;
}

function corsError(message, status, corsOrigin, extraHeaders = {}) {
  return new Response(message, {
    status,
    headers: corsHeaders(corsOrigin, extraHeaders),
  });
}

function checkRateLimit(origin, targetHostname) {
  const now = Date.now();
  let entry = rateLimitMap.get(origin);

  if (!entry || now - entry.windowStart > RATE_LIMIT_WINDOW_MS) {
    // Evict if over cap before inserting a fresh entry
    if (rateLimitMap.size >= RATE_LIMIT_MAP_MAX_ENTRIES) {
      let removed = 0;
      for (const k of rateLimitMap.keys()) {
        rateLimitMap.delete(k);
        if (++removed >= RATE_LIMIT_EVICT_COUNT) break;
      }
    }
    entry = { count: 0, windowStart: now, targets: new Map() };
    rateLimitMap.set(origin, entry);
  }

  // Per-origin total
  entry.count++;
  if (entry.count > RATE_LIMIT_MAX_REQUESTS) {
    return { allowed: false, reason: 'origin', windowStart: entry.windowStart, now };
  }

  // Per-origin per-target sub-limit
  const targetCount = entry.targets.get(targetHostname) || 0;
  entry.targets.set(targetHostname, targetCount + 1);
  if (targetCount + 1 > RATE_LIMIT_MAX_PER_TARGET) {
    return { allowed: false, reason: 'target', windowStart: entry.windowStart, now };
  }

  return { allowed: true };
}

function preflightResponse(corsOrigin) {
  return new Response(null, {
    status: 204,
    headers: corsHeaders(corsOrigin, {
      "Access-Control-Allow-Methods": "GET, HEAD, POST, PUT, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "*, Content-Type, Authorization, X-API-Key, X-Target-URL, X-Kite-Version",
      "Access-Control-Max-Age": "86400",
    }),
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const target = url.searchParams.get('target') || request.headers.get('x-target-url');
    const origin = request.headers.get('origin') || 'unknown';
    const corsOrigin = resolveCorsOrigin(origin, env);

    if (corsOrigin === null) {
      return new Response('Origin not allowed', { status: 403 });
    }
    
    const isPreflight = request.method === "OPTIONS" && request.headers.has("Access-Control-Request-Method");
    // A browser preflight advertises the X-Target-URL header but omits its value.
    // Validate the destination on the actual request before forwarding it.
    if (isPreflight && !target) return preflightResponse(corsOrigin);

    if (!target) {
      return corsError('Missing target parameter', 400, corsOrigin);
    }
    
    let targetUrl;
    try {
      targetUrl = new URL(target);
    } catch {
      return corsError('Invalid target URL', 400, corsOrigin);
    }

    if (targetUrl.protocol !== 'https:') {
      return corsError('Only HTTPS targets are allowed', 403, corsOrigin);
    }
    
    const isAllowed = ALLOWED_HOSTS.has(targetUrl.hostname);

    // Enforce the host allowlist.
    if (!isAllowed) {
      console.log(`[Proxy] BLOCKED origin=${origin} target=${targetUrl.hostname}`);
      return corsError(`Target host not allowed: ${targetUrl.hostname}`, 403, corsOrigin);
    }
    
    if (isPreflight) return preflightResponse(corsOrigin);

    // Rate limiting: per-origin + per-origin-per-target
    const rateLimit = checkRateLimit(origin, targetUrl.hostname);
    if (!rateLimit.allowed) {
      const retryAfter = Math.ceil((rateLimit.windowStart + RATE_LIMIT_WINDOW_MS - rateLimit.now) / 1000);
      return corsError('Rate limit exceeded', 429, corsOrigin, {
        'Retry-After': String(Math.max(1, retryAfter)),
      });
    }
    
    // Log target for audit (in production, send to logging service)
    console.log(`[Proxy] origin=${origin} target=${targetUrl.hostname} allowed=${isAllowed}`);
    
    const headers = new Headers(request.headers);
    headers.delete('x-target-url');
    
    // Strip sensitive headers unless the target is allowed to receive credentials.
    const canReceiveCredentials = CREDENTIAL_ALLOWLIST.has(targetUrl.hostname);
    if (!canReceiveCredentials) {
      for (const h of SENSITIVE_HEADERS) {
        headers.delete(h);
      }
      headers.delete('authorization');
      headers.delete('x-api-key');
    }
    
    // Forward request
    const body = ['GET', 'HEAD'].includes(request.method) ? undefined : await request.blob();
    
    try {
      const response = await fetch(targetUrl.toString(), {
        method: request.method,
        headers,
        body,
        redirect: 'manual'
      });
      
      // Return with CORS headers
      const responseHeaders = new Headers(response.headers);
      // The shared relay cascade uses this marker to distinguish an upstream
      // provider failure from a Worker failure, so it won't cool down a healthy
      // proxy when the provider itself returns 401/403/503.
      responseHeaders.set('X-Yogatik-Proxy', 'upstream');
      const corsResponseHeaders = corsHeaders(corsOrigin, responseHeaders);
      
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: corsResponseHeaders
      });
    } catch (err) {
      return corsError(`Upstream error: ${err.message}`, 502, corsOrigin);
    }
  }
};
