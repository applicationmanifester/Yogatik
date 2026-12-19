// Keep TypeScript consumers on the same fail-closed JWT implementation as the
// JavaScript server. This compatibility module must never accept arbitrary
// non-empty bearer tokens or define its own fallback secret.
export { authenticateToken, requireAdmin, JWT_SECRET } from './auth.js';
