import jwt from 'jsonwebtoken';
import dotenv from 'dotenv';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';
import { applicationDefault, cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth as getFirebaseAdminAuth } from 'firebase-admin/auth';
import db from './db.js';

// Load the backend .env before reading the secret. server.js uses static imports,
// whose dependencies are evaluated before its dotenv.config() call.
dotenv.config();

const configuredSecret = process.env.JWT_SECRET?.trim();
const isTestEnvironment = process.env.NODE_ENV === 'test';
const unsafeSecrets = new Set([
  'dev-secret-change-me',
  'your-super-secret-jwt-change-in-production',
  'yogatik-dev-fallback-secret-change-in-production',
]);
if ((!configuredSecret || unsafeSecrets.has(configuredSecret)) && !isTestEnvironment) {
  throw new Error('[auth] Set a unique JWT_SECRET before starting the backend.');
}

const JWT_SECRET = configuredSecret || 'test-only-yogatik-secret';

export class FirebaseAuthConfigurationError extends Error {
  constructor(message = 'Firebase Admin credentials are not configured on the backend.') {
    super(message);
    this.name = 'FirebaseAuthConfigurationError';
  }
}

function getConfiguredFirebaseAuth() {
  let app = getApps()[0];
  if (!app) {
    const projectId = process.env.FIREBASE_PROJECT_ID?.trim();
    const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
    const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n').trim();
    const hasServiceAccount = projectId && clientEmail && privateKey?.includes('PRIVATE KEY') && !projectId.startsWith('your-');
    const hasApplicationCredentials = Boolean(
      process.env.GOOGLE_APPLICATION_CREDENTIALS || process.env.K_SERVICE || process.env.GCLOUD_PROJECT
    );

    if (hasServiceAccount) {
      app = initializeApp({
        credential: cert({ projectId, clientEmail, privateKey }),
        projectId,
      });
    } else if (projectId && hasApplicationCredentials) {
      app = initializeApp({ credential: applicationDefault(), projectId });
    } else {
      throw new FirebaseAuthConfigurationError();
    }
  }
  return getFirebaseAdminAuth(app);
}

/** Verify a Firebase ID token and map the verified identity to a local account. */
export async function resolveFirebaseIdentity(idToken) {
  if (!idToken) throw new Error('Firebase ID token is required.');
  let firebaseAuth;
  try {
    firebaseAuth = getConfiguredFirebaseAuth();
  } catch (err) {
    if (err instanceof FirebaseAuthConfigurationError) throw err;
    throw new FirebaseAuthConfigurationError('Firebase Admin credentials could not be loaded. Check the backend service-account configuration.');
  }
  const decoded = await firebaseAuth.verifyIdToken(idToken, true);
  const uid = String(decoded.uid || '').trim();
  const email = String(decoded.email || '').trim().toLowerCase();
  if (!uid || !email || decoded.email_verified !== true) {
    throw new Error('A verified Firebase email account is required.');
  }

  const findUser = db.prepare(
    'SELECT id, email, name, role, firebase_uid FROM users WHERE firebase_uid = ? OR LOWER(email) = ? LIMIT 1'
  );
  let user = findUser.get(uid, email);
  if (!user) {
    const passwordHash = await bcrypt.hash(randomBytes(32).toString('hex'), 10);
    const now = Date.now();
    const ensureUser = db.transaction(() => {
      user = findUser.get(uid, email);
      if (!user) {
        db.prepare(
          'INSERT INTO users (id, email, password_hash, name, firebase_uid, settings, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).run(uid, email, passwordHash, String(decoded.name || ''), uid, '{}', 'user', now, now);
      } else if (user.firebase_uid && user.firebase_uid !== uid) {
        throw new Error('This email is already linked to another Firebase account.');
      } else {
        db.prepare('UPDATE users SET firebase_uid = ?, updated_at = ? WHERE id = ? AND firebase_uid IS NULL')
          .run(uid, now, user.id);
      }
      return findUser.get(uid, email);
    });
    user = ensureUser();
  } else if (user.firebase_uid && user.firebase_uid !== uid) {
    throw new Error('This email is already linked to another Firebase account.');
  } else if (!user.firebase_uid) {
    db.prepare('UPDATE users SET firebase_uid = ?, updated_at = ? WHERE id = ? AND firebase_uid IS NULL')
      .run(uid, Date.now(), user.id);
    user = findUser.get(uid, email);
  }

  if (!user) throw new Error('Could not create the local user account.');
  return { id: user.id, email: user.email, name: user.name || String(decoded.name || ''), role: user.role || 'user' };
}

/**
 * Express middleware that verifies a Bearer JWT and attaches the decoded
 * user payload to `req.user`. Returns 401 if no token, 403 if invalid.
 */
export function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const [scheme, token] = String(authHeader || '').trim().split(/\s+/, 2);
  if (scheme?.toLowerCase() !== 'bearer') return res.status(401).json({ error: 'Access token required' });
  if (!token) return res.status(401).json({ error: 'Access token required' });
  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) return res.status(403).json({ error: 'Invalid or expired token' });
    if (!isTestEnvironment) {
      try {
        const activeSession = db.prepare(
          'SELECT id FROM user_sessions WHERE token = ? AND user_id = ? AND expires_at > ?'
        ).get(token, user.userId, Date.now());
        if (!activeSession) return res.status(403).json({ error: 'Session is no longer active' });
      } catch (_dbError) {
        return res.status(503).json({ error: 'Authentication service unavailable' });
      }
    }
    req.token = token;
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
