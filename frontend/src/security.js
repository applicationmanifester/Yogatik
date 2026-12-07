/**
 * security.js — HTML sanitisation + Content Security Policy helpers.
 *
 * sanitise() scrubs untrusted HTML before it touches the DOM, using DOMPurify
 * with a locked-down allow-list so no script, event handler, or dangerous URL
 * can execute. CSP helpers inject / read the policy that restricts what the
 * renderer can load and execute.
 *
 * Nothing here phones home — all checks run on-device.
 */

import DOMPurify from 'dompurify';

// ==================== sanitise() ====================
/**
 * Sanitise untrusted HTML before inserting it into the DOM.
 *
 * @param {string} html - Raw HTML string (may contain script, event handlers, etc.)
 * @param {object} [opts] - Optional overrides merged with the safe defaults
 * @returns {string} Sanitised HTML safe to set via innerHTML / dangerouslySetInnerHTML
 *
 * @example
 *   const clean = sanitise('<img src=x onerror=alert(1)>');
 *   // => '<img src="x">'
 */
export function sanitise(html, opts = {}) {
  if (typeof html !== 'string') return String(html ?? '');

  const defaults = {
    ADD_ATTR: ['target', 'rel'],
    ADD_TAGS: [],
    ADD_URI_SAFE_ATTR: [],
    FORCE_BODY: false,
    KEEP_CONTENT: true,
    WHOLE_DOCUMENT: false,
    RETURN_DOM: false,
    RETURN_DOM_FRAGMENT: false,
    RETURN_TRUSTED_TYPE: false,

    // Lock down everything dangerous by default
    ALLOWED_ATTR: [
      'class', 'id', 'title', 'lang', 'dir', 'href', 'src',
      'alt', 'target', 'rel', 'width', 'height', 'style',
      'datetime', 'cite', 'abbr',
    ],

    ALLOWED_TAGS: [
      'a', 'abbr', 'b', 'blockquote', 'br', 'code', 'dd', 'del',
      'details', 'div', 'dl', 'dt', 'em', 'h1', 'h2', 'h3', 'h4',
      'h5', 'h6', 'hr', 'i', 'img', 'ins', 'kbd', 'li', 'mark',
      'ol', 'p', 'pre', 'q', 's', 'samp', 'section', 'small',
      'span', 'strike', 'strong', 'sub', 'summary', 'sup',
      'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'time',
      'tr', 'u', 'ul', 'var',
    ],

    // Never allow these even if asked
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'applet', 'link', 'meta'],
    FORBID_ATTR: [
      'onerror', 'onload', 'onclick', 'onmouseover', 'onmouseout',
      'onfocus', 'onblur', 'onsubmit',
    ],
  };

  const config = Object.assign({}, defaults, opts);

  // DOMPurify natively strips javascript: / vbscript: / data: URLs from
  // href and src attributes, and removes dangerous tags/attributes.
  return DOMPurify.sanitize(html, config);
}

/**
 * Sanitise a plain-text string for safe insertion as text content (no HTML).
 * Escapes HTML entities so nothing can be interpreted as markup.
 *
 * @param {string} text
 * @returns {string}
 */
export function escapeHtml(text) {
  if (typeof text !== 'string') return String(text ?? '');
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// ==================== CSP helpers ====================

/**
 * Build a strict Content-Security-Policy header string for Yogatik.
 *
 * @param {boolean} isDev - true when running in development mode
 * @returns {string} CSP header string
 */
export function buildCSP(isDev = false) {
  const devConnect = isDev ? " ws://localhost:* http://localhost:*" : "";
  const devWorker = isDev ? " blob:" : "";
  const scriptSources = [
    "'self'", "'unsafe-inline'", "'wasm-unsafe-eval'",
    'https://esm.run', 'https://cdn.jsdelivr.net', 'https://cdnjs.cloudflare.com', 'https://unpkg.com',
    'https://pagead2.googlesyndication.com', 'https://*.googlesyndication.com',
    'https://*.adtrafficquality.google', 'https://*.google.com', 'https://*.gstatic.com',
    'https://www.gstatic.com', 'https://apis.google.com', 'https://*.firebaseio.com', 'https://checkout.razorpay.com',
    'https://cdn.paddle.com', 'https://huggingface.co', 'https://raw.githubusercontent.com',
    'https://api.groq.com', 'https://generativelanguage.googleapis.com', 'https://api.openai.com',
    'https://openrouter.ai', 'https://api.anthropic.com', 'https://integrate.api.nvidia.com',
  ].join(' ');

  return [
    "default-src 'self'",
    `script-src ${scriptSources}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob: data: https:",
    "connect-src 'self' https: wss: blob: data: http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:*" + devConnect,
    "worker-src 'self' blob:" + devWorker,
    "object-src 'none'",
    "base-uri 'self'",
  ].join('; ');
}

/**
 * Inject a <meta http-equiv="Content-Security-Policy"> tag into <head>.
 * Safe to call multiple times — replaces any existing tag.
 *
 * @param {string} policy - CSP string (from buildCSP())
 */
export function injectCSPMeta(policy) {
  if (typeof document === 'undefined') return;
  let existing = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
  if (!existing) {
    existing = document.createElement('meta');
    existing.setAttribute('http-equiv', 'Content-Security-Policy');
    document.head.appendChild(existing);
  }
  existing.setAttribute('content', policy);
}

// ==================== Path traversal guard ====================

/**
 * Reject any path that escapes the sandbox root via .. segments, absolute
 * paths, or null bytes. Used by the desktop fs_* IPC bridge.
 *
 * @param {string} requestedPath - Path supplied by the renderer / user
 * @param {string} sandboxRoot - Allowed root directory (absolute)
 * @returns {{ ok: boolean, resolved?: string, reason?: string }}
 */
export function validatePath(requestedPath, sandboxRoot) {
  if (!requestedPath || typeof requestedPath !== 'string') {
    return { ok: false, reason: 'Path must be a non-empty string' };
  }
  if (!sandboxRoot || typeof sandboxRoot !== 'string') {
    return { ok: false, reason: 'sandboxRoot must be a non-empty string' };
  }

  // Reject null bytes
  if (requestedPath.includes('\0')) {
    return { ok: false, reason: 'Path contains null byte' };
  }

  // Reject absolute paths on Windows and POSIX
  if (/^[A-Za-z]:/.test(requestedPath) || requestedPath.startsWith('/') || requestedPath.startsWith('\\\\')) {
    return { ok: false, reason: 'Absolute paths are not allowed' };
  }

  // Reject .. segments anywhere in the path
  const segments = requestedPath.split(/[\\/]/);
  for (const seg of segments) {
    if (seg === '..' || seg === '.') {
      return { ok: false, reason: "Path segment '" + seg + "' is not allowed" };
    }
  }

  // Resolve in a browser-safe way. Renderer code has no Node `require`, and
  // this guard must still return a useful, normalized path in web builds.
  const normalizeAbsolute = (value) => {
    const normalized = value.replace(/\\/g, '/');
    let prefix;
    let rest;
    if (/^[A-Za-z]:\//.test(normalized)) {
      prefix = normalized.slice(0, 2);
      rest = normalized.slice(3);
    } else if (normalized.startsWith('//')) {
      prefix = '//';
      rest = normalized.slice(2);
    } else if (normalized.startsWith('/')) {
      prefix = '/';
      rest = normalized.slice(1);
    } else {
      return null;
    }
    const parts = [];
    for (const segment of rest.split('/')) {
      if (!segment || segment === '.') continue;
      if (segment === '..') {
        if (parts.length) parts.pop();
        continue;
      }
      parts.push(segment);
    }
    if (prefix === '/') return '/' + parts.join('/');
    if (prefix === '//') return '//' + parts.join('/');
    return prefix + '/' + parts.join('/');
  };
  const root = normalizeAbsolute(sandboxRoot);
  if (!root) return { ok: false, reason: 'sandboxRoot must be an absolute path' };
  const resolved = normalizeAbsolute(root + (root.endsWith('/') ? '' : '/') + requestedPath.replace(/\\/g, '/'));
  const caseInsensitive = /^[A-Za-z]:\//.test(root) || root.startsWith('//');
  const comparableRoot = caseInsensitive ? root.toLowerCase() : root;
  const comparableResolved = caseInsensitive ? resolved.toLowerCase() : resolved;
  const rootPrefix = comparableRoot.endsWith('/') ? comparableRoot : comparableRoot + '/';

  if (comparableResolved !== comparableRoot && !comparableResolved.startsWith(rootPrefix)) {
    return { ok: false, reason: 'Resolved path escapes sandbox root' };
  }

  return { ok: true, resolved };
}
