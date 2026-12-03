// cloudflare-worker/index.js
const ALLOWED_HOSTS = new Set([
  'api.openai.com',
  'api.groq.com',
  'openrouter.ai',
  'generativelanguage.googleapis.com',
  'api.anthropic.com',
  'integrate.api.nvidia.com',
  'api.search.brave.com',
  'api.crossref.org',
  'export.arxiv.org',
  'news.google.com',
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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const target = url.searchParams.get('target') || request.headers.get('x-target-url');
    const origin = request.headers.get('origin') || 'unknown';
    const corsOrigin = resolveCorsOrigin(origin, env);

    if (corsOrigin === null) {
      return new Response('Origin not allowed', { status: 403 });
    }
    
    if (!target) {
      return new Response('Missing target parameter', { status: 400 });
    }
    
    let targetUrl;
    try {
      targetUrl = new URL(target);
    } catch {
      return new Response('Invalid target URL', { status: 400 });
    }

    if (targetUrl.protocol !== 'https:') {
      return new Response('Only HTTPS targets are allowed', { status: 403 });
    }
    
    const isAllowed = ALLOWED_HOSTS.has(targetUrl.hostname);
    const isPreflight = request.method === 'OPTIONS';

    // Enforce the host allowlist.
    if (!isAllowed) {
      console.log(`[Proxy] BLOCKED origin=${origin} target=${targetUrl.hostname}`);
      return new Response(`Target host not allowed: ${targetUrl.hostname}`, { status: 403 });
    }
    
    // Rate limiting: per-origin + per-origin-per-target
    const rateLimit = checkRateLimit(origin, targetUrl.hostname);
    if (!rateLimit.allowed) {
      const retryAfter = Math.ceil((rateLimit.windowStart + RATE_LIMIT_WINDOW_MS - rateLimit.now) / 1000);
      return new Response('Rate limit exceeded', { 
        status: 429,
        headers: {
          'Access-Control-Allow-Origin': corsOrigin,
          'Retry-After': String(Math.max(1, retryAfter))
        }
      });
    }
    
    // Log target for audit (in production, send to logging service)
    console.log(`[Proxy] origin=${origin} target=${targetUrl.hostname} allowed=${isAllowed}`);
    
    const headers = new Headers(request.headers);
    
    // Strip sensitive headers for non-allowlisted hosts OR preflight
    const canReceiveCredentials = CREDENTIAL_ALLOWLIST.has(targetUrl.hostname);
    if (!canReceiveCredentials || isPreflight) {
      for (const h of SENSITIVE_HEADERS) {
        headers.delete(h);
      }
      headers.delete('authorization');
      headers.delete('x-api-key');
    }
    
    // CORS headers for preflight
    if (isPreflight) {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': corsOrigin,
          'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': '*, Content-Type, Authorization, X-API-Key, X-Target-URL, X-Kite-Version',
          'Access-Control-Max-Age': '86400'
        }
      });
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
      responseHeaders.set('Access-Control-Allow-Origin', corsOrigin);
      responseHeaders.set('Access-Control-Expose-Headers', '*');
      
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: responseHeaders
      });
    } catch (err) {
      return new Response(`Upstream error: ${err.message}`, { status: 502 });
    }
  }
};
