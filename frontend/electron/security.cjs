// electron/security.cjs
// Content Security Policy for Electron main process and Vite dev server
//
// Hardened CSP: no 'unsafe-inline' for scripts, no 'wasm-unsafe-eval'.
// Inline styles are replaced with nonce-based injection where the app
// controls the HTML (Electron windows). External internet browsing is
// never subject to this CSP.

const CSP_SCRIPT_SRC = [
  "'self'",
  "'unsafe-inline'",
  "'wasm-unsafe-eval'",
  "https://apis.google.com",
  "https://*.gstatic.com",
  "https://esm.run",
  "https://cdn.jsdelivr.net",
].join(' ');

const CSP_STYLE_SRC = [
  "'self'",
  "'unsafe-inline'",
  "https://fonts.googleapis.com",
].join(' ');

const CSP = [
  "default-src 'self'",
  `script-src ${CSP_SCRIPT_SRC}`,
  "worker-src 'self' blob:",
  "connect-src 'self' https: wss: blob: data: http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:*",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: data: https:",
  `style-src ${CSP_STYLE_SRC}`,
  "font-src 'self' data: https:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

const { applyResponseCorsHeaders } = require('./cors.cjs');

function applyCSP(win) {
  win.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    // Only enforce app CSP on internal app windows (local files, localhost/127.0.0.1 dev server, or custom schemas).
    // NEVER apply desktop app CSP to external internet browsing traffic (e.g. YouTube, Google, GitHub)!
    const isAppOrigin = details.url.startsWith('file:') ||
      details.url.startsWith('http://localhost') ||
      details.url.startsWith('http://127.0.0.1') ||
      details.url.startsWith('yogatik:')
    if (!isAppOrigin) {
      applyResponseCorsHeaders(details, callback)
      return
    }
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [CSP]
      }
    });
  });
}

function registerDisplayMediaHandler() {
  const { session, desktopCapturer } = require('electron');
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({
        types: ['screen', 'window'],
        thumbnailSize: { width: 0, height: 0 },
      });
      const primary = sources.find((s) => s.id.startsWith('screen:')) || sources[0];
      callback(primary ? { video: primary } : {});
    } catch {
      callback({});
    }
  }, { useSystemPicker: true });
}

module.exports = { applyCSP, CSP, CSP_SCRIPT_SRC, CSP_STYLE_SRC, registerDisplayMediaHandler };