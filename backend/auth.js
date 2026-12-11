import jwt from 'jsonwebtoken';
import dotenv from 'dotenv';

// Load the backend .env before reading the secret. server.js uses static imports,
// whose dependencies are evaluated before its dotenv.config() call.
dotenv.config();

const configuredSecret = process.env.JWT_SECRET?.trim();
const unsafeProductionSecrets = new Set([
  'dev-secret-change-me',
  'your-super-secret-jwt-change-in-production',
]);

const isTestEnvironment = process.env.NODE_ENV === 'test';
if ((!configuredSecret || unsafeProductionSecrets.has(configuredSecret)) && !isTestEnvironment) {
  throw new Error('Set a non-default JWT_SECRET before starting Yogatik.');
}

const JWT_SECRET = configuredSecret || 'test-only-secret';

/**
 * Express middleware that verifies a Bearer JWT and attaches the decoded
 * user payload to `req.user`. Returns 401 if no token, 403 if invalid.
 */
export function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'Access token required' });
  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) return res.status(403).json({ error: 'Invalid or expired token' });
    req.user = user;
    next();
  });
}

/**
 * Express middleware that requires the authenticated user to have the admin role.
 */
export function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
}

export { JWT_SECRET };
