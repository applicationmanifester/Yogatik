/**
 * Yogatik AI ChatBot — Public REST API Server
 * With SQLite persistence, global error handling, scheduled pruning,
 * JWT expiration, input validation, and security hardening.
 */

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { v4 as uuidv4 } from 'uuid';
import multer from 'multer';
import { WebSocketServer } from 'ws';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { timingSafeEqual } from 'crypto';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import { runMigrations, pruneExpiredData, closeDb } from './db.js';
import db from './db.js';

const require = createRequire(import.meta.url);

dotenv.config();

/* ──────────────────────────────────────────────────────────────────────
   YOGATIK FEATURE ROUTE MODULES
   ────────────────────────────────────────────────────────────────────── */
import voiceRouter, { synthesizeLocal } from './routes/voice.js';
const ragModule = require('./routes/rag.cjs');
const { setupRagRoutes } = ragModule;
import workflowsRouter from './routes/workflows.js';
import automationRouter from './routes/automation.js';
import collabRouter from './routes/collab.js';
import pluginsRouter from './routes/plugins.js';
import modelsRouter from './routes/models.js';
import gitRouter from './routes/git.js';
import cronRouter from './routes/cron.js';
import browserAgentRouter from './routes/browser_agent.js';
import agentTemplatesRouter from './routes/agent_templates.js';
import codeRouter from './routes/code.js';
import agenticCodeRouter from './routes/agentic_code.js';
import lipsyncRouter from './routes/lipsync.js';
import audioRouter from './routes/audio.js';
import keyframesRouter from './routes/keyframes.js';
import syncRouter from './routes/sync.js';
import enterpriseRouter from './routes/enterprise.js';
import templatesRouter from './routes/templates.js';
import mcpRouter from './routes/mcp.js';
import { resolveWorkspacePath } from './workspacePaths.js';

const app = express();
const PORT = parseInt(process.env.PORT || '3001', 10);
const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || path.join(SERVER_DIR, 'data', 'uploads'));
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const fileUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, callback) => callback(null, UPLOAD_DIR),
    filename: (_req, file, callback) => {
      const extension = path.extname(file.originalname).slice(0, 20);
      callback(null, `${uuidv4()}${extension}`);
    },
  }),
  limits: { fileSize: 50 * 1024 * 1024 },
}).single('file');

/* ──────────────────────────────────────────────────────────────────────
   MIDDLEWARE
   ────────────────────────────────────────────────────────────────────── */

app.use(helmet());

// Restrict CSP to prevent inline scripts (helmet default is permissive)
app.use(helmet.contentSecurityPolicy({
  directives: {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'"],
    styleSrc: ["'self'", "'unsafe-inline'"],
    imgSrc: ["'self'", 'data:'],
    connectSrc: ["'self'", 'ws:', 'wss:'],
  },
}));

const corsOriginRaw = typeof process.env.CORS_ORIGIN === 'string' ? process.env.CORS_ORIGIN : 'http://localhost';
const corsOrigin = corsOriginRaw.includes(',') ? corsOriginRaw.split(',').map(s => s.trim()) : [corsOriginRaw];

// The API authenticates with explicit Bearer tokens, not cookies. Do not allow
// ambient cross-origin credentials; this also prevents cookie-based CSRF.
app.use(cors({ origin: corsOrigin, credentials: false }));
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

const limiter = rateLimit({
  windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS) || 900000,
  max: parseInt(process.env.RATE_LIMIT_MAX) || 100,
  message: { error: 'Too many requests, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});
app.use('/v1/', limiter);

/* ──────────────────────────────────────────────────────────────────────
   DATABASE INITIALIZATION
   ────────────────────────────────────────────────────────────────────── */

runMigrations();

// Scheduled pruning of expired sessions and old jobs — runs every hour
const PRUNE_INTERVAL_MS = 60 * 60 * 1000;
const pruneTimer = setInterval(pruneExpiredData, PRUNE_INTERVAL_MS);
// Allow process to exit even if the prune timer is still active
pruneTimer.unref();

/* ──────────────────────────────────────────────────────────────────────
   AUTH HELPERS
   ────────────────────────────────────────────────────────────────────── */

import { authenticateToken, FirebaseAuthConfigurationError, JWT_SECRET, resolveFirebaseIdentity } from './auth.js';

const ADMIN_ROLE = 'admin';
const USER_ROLE = 'user';

function generateToken(user) {
  // Shorter default expiration: 15 minutes. Override via JWT_EXPIRES_IN env.
  return jwt.sign(
    { userId: user.id, email: user.email, role: user.role },
    JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '15m' }
  );
}

function storeUserSession(userId, token) {
  const payload = jwt.decode(token);
  const expiresAt = payload?.exp ? payload.exp * 1000 : Date.now() + 15 * 60 * 1000;
  db.prepare(
    'INSERT INTO user_sessions (id, user_id, token, expires_at, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(uuidv4(), userId, token, expiresAt, Date.now());
}

function matchesSetupToken(provided, configured) {
  if (!provided || !configured) return false;
  const providedBytes = Buffer.from(String(provided));
  const configuredBytes = Buffer.from(String(configured));
  return providedBytes.length === configuredBytes.length && timingSafeEqual(providedBytes, configuredBytes);
}

function requireAdmin(req, res, next) {
  if (req.user.role !== ADMIN_ROLE) {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
}

/* ──────────────────────────────────────────────────────────────────────
   HEALTH
   ────────────────────────────────────────────────────────────────────── */

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'yogatik-api', timestamp: new Date().toISOString() });
});

/* ──────────────────────────────────────────────────────────────────────
   AUTH ROUTES
   ────────────────────────────────────────────────────────────────────── */

app.post('/v1/auth/firebase', async (req, res) => {
  const [scheme, idToken] = String(req.headers.authorization || '').trim().split(/\s+/, 2);
  if (scheme?.toLowerCase() !== 'bearer' || !idToken) {
    return res.status(401).json({ error: 'Firebase sign-in token is required' });
  }
  try {
    const user = await resolveFirebaseIdentity(idToken);
    const token = generateToken(user);
    storeUserSession(user.id, token);
    res.json({ token, user: { id: user.id, email: user.email, name: user.name, role: user.role } });
  } catch (err) {
    if (err instanceof FirebaseAuthConfigurationError) {
      return res.status(503).json({ error: err.message });
    }
    res.status(401).json({ error: 'Firebase sign-in token is invalid or the account is not verified' });
  }
});

app.post('/v1/auth/register', async (req, res) => {
  try {
    const { email, password, name } = req.body;
    const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!normalizedEmail || typeof password !== 'string') return res.status(400).json({ error: 'Email and password are required' });
    if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });

    const existing = db.prepare('SELECT id FROM users WHERE LOWER(email) = ?').get(normalizedEmail);
    if (existing) return res.status(409).json({ error: 'User already exists' });

    const id = uuidv4();
    const now = Date.now();
    const passwordHash = await bcrypt.hash(password, 10);
    const userCount = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
    let role = USER_ROLE;
    if (userCount === 0) {
      if (process.env.NODE_ENV === 'production') {
        const setupToken = process.env.INITIAL_ADMIN_SETUP_TOKEN;
        const providedToken = req.headers['x-admin-setup-token'] || req.body.adminSetupToken;
        if (!setupToken || !matchesSetupToken(providedToken, setupToken)) {
          return res.status(403).json({ error: 'Initial admin setup token is required before registration can begin' });
        }
      }
      role = ADMIN_ROLE;
    }

    db.prepare(
      'INSERT INTO users (id, email, password_hash, name, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(id, normalizedEmail, passwordHash, typeof name === 'string' ? name : '', role, now, now);

    const token = generateToken({ id, email: normalizedEmail, role });
    storeUserSession(id, token);
    res.status(201).json({
      token,
      user: { id, email: normalizedEmail, name: typeof name === 'string' ? name : '', role },
    });
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ error: 'Registration failed' });
  }
});

app.post('/v1/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!normalizedEmail || typeof password !== 'string') return res.status(400).json({ error: 'Email and password are required' });

    const user = db.prepare('SELECT * FROM users WHERE LOWER(email) = ?').get(normalizedEmail);
    if (!user) return res.status(401).json({ error: 'Invalid credentials' });

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) return res.status(401).json({ error: 'Invalid credentials' });

    const token = generateToken({ id: user.id, email: user.email, role: user.role });

    // Record session
    storeUserSession(user.id, token);

    res.json({
      token,
      user: { id: user.id, email: user.email, name: user.name || '', role: user.role },
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Login failed' });
  }
});

app.post('/v1/auth/logout', authenticateToken, (req, res) => {
  db.prepare('DELETE FROM user_sessions WHERE token = ? AND user_id = ?').run(req.token, req.user.userId);
  res.json({ message: 'Logged out' });
});

app.get('/v1/me', authenticateToken, (req, res) => {
  const user = db.prepare('SELECT id, email, name, role, settings, created_at FROM users WHERE id = ?').get(req.user.userId);
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json({
    user: {
      id: user.id,
      email: user.email,
      name: user.name || '',
      role: user.role,
      settings: (() => { try { return JSON.parse(user.settings || '{}'); } catch { return {}; } })(),
    },
  });
});

app.post('/v1/chat/completions', authenticateToken, async (req, res) => {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return res.status(503).json({ error: 'Chat completion requires OPENAI_API_KEY on the backend' });
  const messages = Array.isArray(req.body?.messages) ? req.body.messages : [];
  if (!messages.length || messages.length > 100) return res.status(400).json({ error: 'Provide between 1 and 100 chat messages' });
  const safeMessages = messages.map(message => ({
    role: ['system', 'user', 'assistant'].includes(message?.role) ? message.role : 'user',
    content: typeof message?.content === 'string' ? message.content.slice(0, 24_000) : '',
  })).filter(message => message.content);
  if (!safeMessages.some(message => message.role === 'user')) return res.status(400).json({ error: 'At least one user message is required' });

  try {
    const baseUrl = String(process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const upstream = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(90_000),
      body: JSON.stringify({ model: process.env.EXTENSION_CHAT_MODEL || 'gpt-4o-mini', messages: safeMessages, stream: false }),
    });
    const payload = await upstream.json().catch(() => ({}));
    if (!upstream.ok) return res.status(502).json({ error: payload?.error?.message || `Provider request failed (${upstream.status})` });
    res.json(payload);
  } catch (err) {
    res.status(502).json({ error: err.message || 'Chat provider request failed' });
  }
});

app.get('/v1/admin/stats', authenticateToken, requireAdmin, (_req, res) => {
  const totalUsers = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
  const totalChats = db.prepare('SELECT COUNT(*) AS count FROM chats').get().count;
  const totalBots = db.prepare('SELECT COUNT(*) AS count FROM bots').get().count;
  res.json({ stats: { totalUsers, totalChats, totalBots } });
});

app.get('/v1/admin/users', authenticateToken, requireAdmin, (_req, res) => {
  const users = db.prepare('SELECT id, email, name, role, created_at FROM users ORDER BY created_at DESC').all();
  res.json({ users: users.map(user => ({
    id: user.id,
    email: user.email,
    name: user.name || '',
    role: user.role,
    createdAt: user.created_at,
  })) });
});

app.put('/v1/me', authenticateToken, (req, res) => {
  try {
    const { name, settings } = req.body;
    const updates = [];
    const params = [];
    if (name !== undefined) {
      updates.push('name = ?');
      params.push(name);
    }
    if (settings !== undefined) {
      updates.push('settings = ?');
      params.push(typeof settings === 'string' ? settings : JSON.stringify(settings));
    }
    if (updates.length === 0) return res.status(400).json({ error: 'No fields to update' });
    updates.push('updated_at = ?');
    params.push(Date.now());
    params.push(req.user.userId);

    db.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`).run(...params);
    res.json({ message: 'Profile updated' });
  } catch (err) {
    console.error('Update profile error:', err);
    res.status(500).json({ error: 'Profile update failed' });
  }
});

/* ──────────────────────────────────────────────────────────────────────
   CHAT ROUTES
   ────────────────────────────────────────────────────────────────────── */

app.get('/v1/chats', authenticateToken, (req, res) => {
  const rows = db.prepare(
    'SELECT * FROM chats WHERE user_id = ? ORDER BY updated_at DESC'
  ).all(req.user.userId);
  res.json({
    chats: rows.map((r) => ({
      ...r,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    })),
  });
});

app.post('/v1/chats', authenticateToken, (req, res) => {
  try {
    const { title } = req.body;
    const id = uuidv4();
    const now = Date.now();
    db.prepare(
      'INSERT INTO chats (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
    ).run(id, req.user.userId, title || 'New Chat', now, now);
    res.status(201).json({
      chat: { id, userId: req.user.userId, title: title || 'New Chat', createdAt: now, updatedAt: now },
    });
  } catch (err) {
    console.error('Create chat error:', err);
    res.status(500).json({ error: 'Failed to create chat' });
  }
});

app.get('/v1/chats/:id', authenticateToken, (req, res) => {
  const chat = db.prepare('SELECT * FROM chats WHERE id = ? AND user_id = ?').get(req.params.id, req.user.userId);
  if (!chat) return res.status(404).json({ error: 'Chat not found' });
  res.json({ chat: { ...chat, createdAt: chat.created_at, updatedAt: chat.updated_at } });
});

app.put('/v1/chats/:id', authenticateToken, (req, res) => {
  const { title } = req.body;
  const now = Date.now();
  const result = db.prepare(
    'UPDATE chats SET title = COALESCE(?, title), updated_at = ? WHERE id = ? AND user_id = ?'
  ).run(title, now, req.params.id, req.user.userId);
  if (result.changes === 0) return res.status(404).json({ error: 'Chat not found' });
  res.json({ message: 'Chat updated' });
});

app.delete('/v1/chats/:id', authenticateToken, (req, res) => {
  const result = db.prepare(
    'DELETE FROM chats WHERE id = ? AND user_id = ?'
  ).run(req.params.id, req.user.userId);
  if (result.changes === 0) return res.status(404).json({ error: 'Chat not found' });
  res.json({ message: 'Chat deleted' });
});

/* ──────────────────────────────────────────────────────────────────────
   MESSAGE ROUTES
   ────────────────────────────────────────────────────────────────────── */

app.get('/v1/chats/:chatId/messages', authenticateToken, (req, res) => {
  // Verify chat ownership
  const chat = db.prepare('SELECT id FROM chats WHERE id = ? AND user_id = ?').get(req.params.chatId, req.user.userId);
  if (!chat) return res.status(404).json({ error: 'Chat not found' });

  const rows = db.prepare(
    'SELECT * FROM chat_messages WHERE chat_id = ? ORDER BY created_at ASC'
  ).all(req.params.chatId);
  res.json({
    messages: rows.map(r => ({
      id: r.id,
      role: r.role,
      content: r.content,
      createdAt: r.created_at,
    })),
  });
});

app.post('/v1/chats/:chatId/messages', authenticateToken, (req, res) => {
  try {
    const { role, content } = req.body;
    if (!role || !content) return res.status(400).json({ error: 'Role and content are required' });

    const chat = db.prepare('SELECT id FROM chats WHERE id = ? AND user_id = ?').get(req.params.chatId, req.user.userId);
    if (!chat) return res.status(404).json({ error: 'Chat not found' });

    const id = uuidv4();
    const now = Date.now();
    db.prepare(
      'INSERT INTO chat_messages (id, chat_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run(id, req.params.chatId, role, content, now);

    // Update chat updated_at
    db.prepare('UPDATE chats SET updated_at = ? WHERE id = ?').run(now, req.params.chatId);

    res.status(201).json({
      message: { id, role, content, createdAt: now },
    });
  } catch (err) {
    console.error('Create message error:', err);
    res.status(500).json({ error: 'Failed to create message' });
  }
});

/* ──────────────────────────────────────────────────────────────────────
   BOT ROUTES
   ────────────────────────────────────────────────────────────────────── */

app.get('/v1/bots', authenticateToken, (req, res) => {
  const rows = db.prepare(
    'SELECT * FROM bots WHERE user_id = ? ORDER BY updated_at DESC'
  ).all(req.user.userId);
  res.json({
    bots: rows.map(r => ({
      id: r.id,
      userId: r.user_id,
      name: r.name,
      description: r.description,
      systemPrompt: r.system_prompt,
      model: r.model,
      temperature: r.temperature,
      maxTokens: r.max_tokens,
      isActive: r.is_active === 1,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    })),
  });
});

app.post('/v1/bots', authenticateToken, (req, res) => {
  try {
    const { name, description, systemPrompt, model, temperature, maxTokens } = req.body;
    if (!name) return res.status(400).json({ error: 'Bot name is required' });

    const id = uuidv4();
    const now = Date.now();
    db.prepare(
      'INSERT INTO bots (id, user_id, name, description, system_prompt, model, temperature, max_tokens, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      id, req.user.userId, name, description || '', systemPrompt || '',
      model || 'gpt-4o-mini', temperature !== undefined ? temperature : 0.7,
      maxTokens !== undefined ? maxTokens : 2000, 1, now, now
    );

    res.status(201).json({
      bot: {
        id, userId: req.user.userId, name, description: description || '',
        systemPrompt: systemPrompt || '', model: model || 'gpt-4o-mini',
        temperature: temperature !== undefined ? temperature : 0.7,
        maxTokens: maxTokens !== undefined ? maxTokens : 2000,
        isActive: true, createdAt: now, updatedAt: now,
      },
    });
  } catch (err) {
    console.error('Create bot error:', err);
    res.status(500).json({ error: 'Failed to create bot' });
  }
});

app.get('/v1/bots/:id', authenticateToken, (req, res) => {
  const bot = db.prepare('SELECT * FROM bots WHERE id = ? AND user_id = ?').get(req.params.id, req.user.userId);
  if (!bot) return res.status(404).json({ error: 'Bot not found' });
  res.json({
    bot: {
      id: bot.id,
      userId: bot.user_id,
      name: bot.name,
      description: bot.description,
      systemPrompt: bot.system_prompt,
      model: bot.model,
      temperature: bot.temperature,
      maxTokens: bot.max_tokens,
      isActive: bot.is_active === 1,
      createdAt: bot.created_at,
      updatedAt: bot.updated_at,
    },
  });
});

app.put('/v1/bots/:id', authenticateToken, (req, res) => {
  const { name, description, systemPrompt, model, temperature, maxTokens, isActive } = req.body;
  const updates = [];
  const params = [];
  if (name !== undefined) { updates.push('name = ?'); params.push(name); }
  if (description !== undefined) { updates.push('description = ?'); params.push(description); }
  if (systemPrompt !== undefined) { updates.push('system_prompt = ?'); params.push(systemPrompt); }
  if (model !== undefined) { updates.push('model = ?'); params.push(model); }
  if (temperature !== undefined) { updates.push('temperature = ?'); params.push(temperature); }
  if (maxTokens !== undefined) { updates.push('max_tokens = ?'); params.push(maxTokens); }
  if (isActive !== undefined) { updates.push('is_active = ?'); params.push(isActive ? 1 : 0); }
  if (updates.length === 0) return res.status(400).json({ error: 'No fields to update' });
  updates.push('updated_at = ?');
  params.push(Date.now());
  params.push(req.params.id, req.user.userId);

  const result = db.prepare(`UPDATE bots SET ${updates.join(', ')} WHERE id = ? AND user_id = ?`).run(...params);
  if (result.changes === 0) return res.status(404).json({ error: 'Bot not found' });
  res.json({ message: 'Bot updated' });
});

app.delete('/v1/bots/:id', authenticateToken, (req, res) => {
  const result = db.prepare(
    'DELETE FROM bots WHERE id = ? AND user_id = ?'
  ).run(req.params.id, req.user.userId);
  if (result.changes === 0) return res.status(404).json({ error: 'Bot not found' });
  res.json({ message: 'Bot deleted' });
});

/* ──────────────────────────────────────────────────────────────────────
   FILE ROUTES
   ────────────────────────────────────────────────────────────────────── */

app.get('/v1/files', authenticateToken, (req, res) => {
  const rows = db.prepare(
    'SELECT * FROM file_docs WHERE user_id = ? ORDER BY created_at DESC'
  ).all(req.user.userId);
  res.json({
    files: rows.map(r => ({
      id: r.id,
      userId: r.user_id,
      filename: r.filename,
      mimeType: r.mime_type,
      size: r.size,
      url: r.url,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    })),
  });
});

app.post('/v1/files', authenticateToken, fileUpload, (req, res) => {
  const file = req.file;
  try {
    if (!file) return res.status(400).json({ error: 'No file uploaded' });

    const id = uuidv4();
    const now = Date.now();
    db.prepare(
      'INSERT INTO file_docs (id, user_id, filename, mime_type, size, url, file_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, req.user.userId, file.originalname, file.mimetype, file.size, `/v1/files/${id}/download`, file.path, now, now);

    res.status(201).json({
      file: {
        id, userId: req.user.userId, filename: file.originalname,
        mimeType: file.mimetype, size: file.size, url: `/v1/files/${id}/download`,
        createdAt: now, updatedAt: now,
      },
    });
  } catch (err) {
    if (file?.path && fs.existsSync(file.path)) {
      try { fs.unlinkSync(file.path); } catch (cleanupError) {
        console.warn('[files] Could not remove unrecorded upload:', cleanupError.message);
      }
    }
    console.error('Upload file error:', err);
    res.status(500).json({ error: 'File upload failed' });
  }
});

app.get('/v1/files/:id/download', authenticateToken, (req, res) => {
  const file = db.prepare('SELECT filename, file_path FROM file_docs WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.user.userId);
  if (!file?.file_path) return res.status(404).json({ error: 'File not found' });
  const absolutePath = path.resolve(file.file_path);
  if (!absolutePath.startsWith(`${UPLOAD_DIR}${path.sep}`) && absolutePath !== UPLOAD_DIR) {
    return res.status(404).json({ error: 'File not found' });
  }
  if (!fs.existsSync(absolutePath)) return res.status(404).json({ error: 'File content is unavailable' });
  res.download(absolutePath, path.basename(file.filename));
});

app.delete('/v1/files/:id', authenticateToken, (req, res) => {
  const file = db.prepare('SELECT file_path FROM file_docs WHERE id = ? AND user_id = ?').get(req.params.id, req.user.userId);
  if (!file) return res.status(404).json({ error: 'File not found' });
  db.prepare('DELETE FROM file_docs WHERE id = ? AND user_id = ?').run(req.params.id, req.user.userId);
  if (file.file_path && fs.existsSync(file.file_path)) {
    try { fs.unlinkSync(file.file_path); } catch (err) { console.warn('[files] Could not remove stored file:', err.message); }
  }
  res.json({ message: 'File deleted' });
});

/* ──────────────────────────────────────────────────────────────────────
   CANVAS ROUTES
   ────────────────────────────────────────────────────────────────────── */

app.get('/v1/canvas', authenticateToken, (req, res) => {
  const rows = db.prepare(
    'SELECT * FROM canvas_docs WHERE user_id = ? ORDER BY updated_at DESC'
  ).all(req.user.userId);
  const canvas = rows.map(r => ({
      id: r.id,
      userId: r.user_id,
      title: r.title,
      content: r.content,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  res.json({ canvas, canvasDocs: canvas });
});

app.post(['/v1/canvas', '/v1/canvas/create'], authenticateToken, (req, res) => {
  try {
    const { title, content } = req.body;
    const id = uuidv4();
    const now = Date.now();
    db.prepare(
      'INSERT INTO canvas_docs (id, user_id, title, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(id, req.user.userId, title || 'Untitled Canvas', content || '{}', now, now);

    const canvas = { id, userId: req.user.userId, title: title || 'Untitled Canvas', content: content || '{}', createdAt: now, updatedAt: now };
    res.status(201).json({ canvas, doc: canvas });
  } catch (err) {
    console.error('Create canvas error:', err);
    res.status(500).json({ error: 'Failed to create canvas' });
  }
});

app.get('/v1/canvas/:id', authenticateToken, (req, res) => {
  const doc = db.prepare('SELECT * FROM canvas_docs WHERE id = ? AND user_id = ?').get(req.params.id, req.user.userId);
  if (!doc) return res.status(404).json({ error: 'Canvas not found' });
  res.json({
    canvas: {
      id: doc.id,
      userId: doc.user_id,
      title: doc.title,
      content: doc.content,
      createdAt: doc.created_at,
      updatedAt: doc.updated_at,
    },
  });
});

app.put('/v1/canvas/:id', authenticateToken, (req, res) => {
  const { title, content } = req.body;
  const now = Date.now();
  const result = db.prepare(
    'UPDATE canvas_docs SET title = COALESCE(?, title), content = COALESCE(?, content), updated_at = ? WHERE id = ? AND user_id = ?'
  ).run(title, content, now, req.params.id, req.user.userId);
  if (result.changes === 0) return res.status(404).json({ error: 'Canvas not found' });
  res.json({ message: 'Canvas updated' });
});

app.delete('/v1/canvas/:id', authenticateToken, (req, res) => {
  const result = db.prepare(
    'DELETE FROM canvas_docs WHERE id = ? AND user_id = ?'
  ).run(req.params.id, req.user.userId);
  if (result.changes === 0) return res.status(404).json({ error: 'Canvas not found' });
  res.json({ message: 'Canvas deleted' });
});

/* ──────────────────────────────────────────────────────────────────────
   TASK DOC ROUTES
   ────────────────────────────────────────────────────────────────────── */

app.get('/v1/tasks', authenticateToken, (req, res) => {
  const rows = db.prepare(
    'SELECT * FROM task_docs WHERE user_id = ? ORDER BY updated_at DESC'
  ).all(req.user.userId);
  res.json({
    tasks: rows.map(r => ({
      id: r.id,
      userId: r.user_id,
      title: r.title,
      content: r.content,
      status: r.status,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    })),
  });
});

app.post('/v1/tasks', authenticateToken, (req, res) => {
  try {
    const { title, content, status } = req.body;
    const id = uuidv4();
    const now = Date.now();
    db.prepare(
      'INSERT INTO task_docs (id, user_id, title, content, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(id, req.user.userId, title || 'Untitled Task', content || '{}', status || 'todo', now, now);

    res.status(201).json({
      task: { id, userId: req.user.userId, title: title || 'Untitled Task', content: content || '{}', status: status || 'todo', createdAt: now, updatedAt: now },
    });
  } catch (err) {
    console.error('Create task error:', err);
    res.status(500).json({ error: 'Failed to create task' });
  }
});

app.put('/v1/tasks/:id', authenticateToken, (req, res) => {
  const { title, content, status } = req.body;
  const now = Date.now();
  const result = db.prepare(
    'UPDATE task_docs SET title = COALESCE(?, title), content = COALESCE(?, content), status = COALESCE(?, status), updated_at = ? WHERE id = ? AND user_id = ?'
  ).run(title, content, status, now, req.params.id, req.user.userId);
  if (result.changes === 0) return res.status(404).json({ error: 'Task not found' });
  res.json({ message: 'Task updated' });
});

app.delete('/v1/tasks/:id', authenticateToken, (req, res) => {
  const result = db.prepare(
    'DELETE FROM task_docs WHERE id = ? AND user_id = ?'
  ).run(req.params.id, req.user.userId);
  if (result.changes === 0) return res.status(404).json({ error: 'Task not found' });
  res.json({ message: 'Task deleted' });
});

/* ──────────────────────────────────────────────────────────────────────
   SESSION DOC ROUTES
   ────────────────────────────────────────────────────────────────────── */

app.get('/v1/sessions/:sessionId/docs', authenticateToken, (req, res) => {
  const rows = db.prepare(
    'SELECT * FROM session_docs WHERE user_id = ? AND session_id = ? ORDER BY updated_at DESC'
  ).all(req.user.userId, req.params.sessionId);
  res.json({
    docs: rows.map(r => ({
      id: r.id,
      userId: r.user_id,
      sessionId: r.session_id,
      content: r.content,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    })),
  });
});

app.post('/v1/sessions/:sessionId/docs', authenticateToken, (req, res) => {
  try {
    const { content } = req.body;
    const id = uuidv4();
    const now = Date.now();
    db.prepare(
      'INSERT INTO session_docs (id, user_id, session_id, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(id, req.user.userId, req.params.sessionId, content || '{}', now, now);

    res.status(201).json({
      doc: { id, userId: req.user.userId, sessionId: req.params.sessionId, content: content || '{}', createdAt: now, updatedAt: now },
    });
  } catch (err) {
    console.error('Create session doc error:', err);
    res.status(500).json({ error: 'Failed to create session doc' });
  }
});

/* ──────────────────────────────────────────────────────────────────────
   WEB DOC ROUTES
   ────────────────────────────────────────────────────────────────────── */

app.get('/v1/web-docs', authenticateToken, (req, res) => {
  const rows = db.prepare(
    'SELECT * FROM web_docs WHERE user_id = ? ORDER BY created_at DESC'
  ).all(req.user.userId);
  res.json({
    webDocs: rows.map(r => ({
      id: r.id,
      userId: r.user_id,
      url: r.url,
      title: r.title,
      content: r.content,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    })),
  });
});

app.post('/v1/web-docs', authenticateToken, (req, res) => {
  try {
    const { url, title, content } = req.body;
    if (!url) return res.status(400).json({ error: 'URL is required' });

    const id = uuidv4();
    const now = Date.now();
    db.prepare(
      'INSERT INTO web_docs (id, user_id, url, title, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(id, req.user.userId, url, title || '', content || '', now, now);

    res.status(201).json({
      webDoc: { id, userId: req.user.userId, url, title: title || '', content: content || '', createdAt: now, updatedAt: now },
    });
  } catch (err) {
    console.error('Create web doc error:', err);
    res.status(500).json({ error: 'Failed to create web doc' });
  }
});

/* ──────────────────────────────────────────────────────────────────────
   GENERATION JOB ROUTES
   ────────────────────────────────────────────────────────────────────── */

app.get('/v1/generation-jobs', authenticateToken, (req, res) => {
  const rows = db.prepare(
    'SELECT * FROM generation_jobs WHERE user_id = ? ORDER BY created_at DESC'
  ).all(req.user.userId);
  res.json({
    jobs: rows.map(r => ({
      id: r.id,
      userId: r.user_id,
      status: r.status,
      result: r.result,
      error: r.error,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      completedAt: r.completed_at,
    })),
  });
});

app.post('/v1/generation-jobs', authenticateToken, (req, res) => {
  try {
    const id = uuidv4();
    const now = Date.now();
    db.prepare(
      'INSERT INTO generation_jobs (id, user_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
    ).run(id, req.user.userId, 'pending', now, now);

    res.status(201).json({
      job: { id, userId: req.user.userId, status: 'pending', createdAt: now, updatedAt: now },
    });
  } catch (err) {
    console.error('Create generation job error:', err);
    res.status(500).json({ error: 'Failed to create generation job' });
  }
});

app.get('/v1/generation-jobs/:id', authenticateToken, (req, res) => {
  const job = db.prepare('SELECT * FROM generation_jobs WHERE id = ? AND user_id = ?').get(req.params.id, req.user.userId);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  res.json({
    job: {
      id: job.id,
      userId: job.user_id,
      status: job.status,
      result: job.result,
      error: job.error,
      createdAt: job.created_at,
      updatedAt: job.updated_at,
      completedAt: job.completed_at,
    },
  });
});

app.put('/v1/generation-jobs/:id', authenticateToken, (req, res) => {
  const { status, result, error } = req.body;
  const updates = [];
  const params = [];
  if (status !== undefined) { updates.push('status = ?'); params.push(status); }
  if (result !== undefined) { updates.push('result = ?'); params.push(result); }
  if (error !== undefined) { updates.push('error = ?'); params.push(error); }
  if (status === 'completed' || status === 'failed' || status === 'cancelled') {
    updates.push('completed_at = ?');
    params.push(Date.now());
  }
  if (updates.length === 0) return res.status(400).json({ error: 'No fields to update' });
  updates.push('updated_at = ?');
  params.push(Date.now());
  params.push(req.params.id, req.user.userId);

  const result_ = db.prepare(`UPDATE generation_jobs SET ${updates.join(', ')} WHERE id = ? AND user_id = ?`).run(...params);
  if (result_.changes === 0) return res.status(404).json({ error: 'Job not found' });
  res.json({ message: 'Job updated' });
});

/* ──────────────────────────────────────────────────────────────────────
   RESEARCH JOB ROUTES
   ────────────────────────────────────────────────────────────────────── */

app.get('/v1/research-jobs', authenticateToken, (req, res) => {
  const rows = db.prepare(
    'SELECT * FROM research_jobs WHERE user_id = ? ORDER BY created_at DESC'
  ).all(req.user.userId);
  res.json({
    jobs: rows.map(r => ({
      id: r.id,
      userId: r.user_id,
      status: r.status,
      result: r.result,
      error: r.error,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      completedAt: r.completed_at,
    })),
  });
});

app.post('/v1/research-jobs', authenticateToken, (req, res) => {
  res.status(501).json({
    error: 'Server-side research jobs are not configured. Use the browser research agent in the app.',
  });
});

app.get('/v1/research-jobs/:id', authenticateToken, (req, res) => {
  const job = db.prepare('SELECT * FROM research_jobs WHERE id = ? AND user_id = ?').get(req.params.id, req.user.userId);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  res.json({
    job: {
      id: job.id,
      userId: job.user_id,
      status: job.status,
      result: job.result,
      error: job.error,
      createdAt: job.created_at,
      updatedAt: job.updated_at,
      completedAt: job.completed_at,
    },
  });
});

app.put('/v1/research-jobs/:id', authenticateToken, (req, res) => {
  const { status, result, error } = req.body;
  const updates = [];
  const params = [];
  if (status !== undefined) { updates.push('status = ?'); params.push(status); }
  if (result !== undefined) { updates.push('result = ?'); params.push(result); }
  if (error !== undefined) { updates.push('error = ?'); params.push(error); }
  if (status === 'completed' || status === 'failed' || status === 'cancelled') {
    updates.push('completed_at = ?');
    params.push(Date.now());
  }
  if (updates.length === 0) return res.status(400).json({ error: 'No fields to update' });
  updates.push('updated_at = ?');
  params.push(Date.now());
  params.push(req.params.id, req.user.userId);

  const result_ = db.prepare(`UPDATE research_jobs SET ${updates.join(', ')} WHERE id = ? AND user_id = ?`).run(...params);
  if (result_.changes === 0) return res.status(404).json({ error: 'Job not found' });
  res.json({ message: 'Job updated' });
});

/* ──────────────────────────────────────────────────────────────────────
   SSE BOT RUN ENDPOINT
   ────────────────────────────────────────────────────────────────────── */

app.post('/v1/bots/:botId/run', authenticateToken, async (req, res) => {
  const bot = db.prepare('SELECT * FROM bots WHERE id = ? AND user_id = ?').get(req.params.botId, req.user.userId);
  if (!bot) return res.status(404).json({ error: 'Bot not found' });
  const content = String(req.body?.content || '').trim();
  if (!content) return res.status(400).json({ error: 'Bot input is required' });
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return res.status(503).json({ error: 'Bot execution requires OPENAI_API_KEY on the backend' });

  try {
    const baseUrl = String(process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const upstream = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(90_000),
      body: JSON.stringify({
        model: bot.model || 'gpt-4o-mini',
        messages: [
          { role: 'system', content: bot.system_prompt || 'You are a helpful assistant.' },
          { role: 'user', content: content.slice(0, 24_000) },
        ],
        temperature: Math.max(0, Math.min(2, Number(bot.temperature) || 0.7)),
        max_tokens: Math.max(1, Math.min(16_000, Number(bot.max_tokens) || 2000)),
      }),
    });
    const payload = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      return res.status(502).json({ error: payload?.error?.message || `Provider request failed (${upstream.status})` });
    }
    const result = payload?.choices?.[0]?.message?.content;
    if (typeof result !== 'string') return res.status(502).json({ error: 'Provider returned no bot response' });
    res.json({ botId: bot.id, result });
  } catch (err) {
    res.status(502).json({ error: err.message || 'Bot provider request failed' });
  }
});

/* ──────────────────────────────────────────────────────────────────────
   MOUNT FEATURE ROUTERS
   ────────────────────────────────────────────────────────────────────── */

app.use('/v1/voice', voiceRouter);
setupRagRoutes(app, authenticateToken);
app.use('/v1/workflows', workflowsRouter);
app.use('/v1/automation', automationRouter);
app.use('/v1/collab', collabRouter);
app.use('/v1/plugins', pluginsRouter);
app.use('/v1/models', modelsRouter);
app.use('/v1/git', gitRouter);
app.use('/v1/cron', cronRouter);
app.use('/v1/browser-agent', browserAgentRouter);
app.use('/v1/agent-templates', agentTemplatesRouter);
app.use('/v1/code', codeRouter);
app.use('/v1/agentic-code', agenticCodeRouter);
app.use('/v1/lipsync', lipsyncRouter);
app.use('/v1/audio', audioRouter);
app.use('/v1/keyframes', keyframesRouter);
app.use('/v1/sync', syncRouter);
app.use('/v1/enterprise', enterpriseRouter);
app.use('/v1/templates', templatesRouter);
app.use('/v1/mcp', mcpRouter);

/* ──────────────────────────────────────────────────────────────────────
   GLOBAL ERROR HANDLER (must be last)
   ────────────────────────────────────────────────────────────────────── */

app.use((err, _req, res, _next) => {
  console.error('Unhandled error:', err);
  res.status(err.status || 500).json({
    error: err.message || 'Internal server error',
    ...(process.env.NODE_ENV === 'development' && { stack: err.stack }),
  });
});

/* ──────────────────────────────────────────────────────────────────────
   WEBSOCKET SERVERS
   ────────────────────────────────────────────────────────────────────── */

const server = app.listen(PORT, () => {
  console.log(`Yogatik API server listening on http://localhost:${PORT}`);
});

const liveWss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });

function authenticateWebSocket(request) {
  const protocols = String(request.headers['sec-websocket-protocol'] || '').split(',').map(value => value.trim());
  const tokenProtocol = protocols.find(value => value.startsWith('bearer.'));
  const token = tokenProtocol?.slice('bearer.'.length);
  if (!token) return null;
  try {
    const user = jwt.verify(token, JWT_SECRET);
    if (process.env.NODE_ENV === 'test') return { user, token };
    const session = db.prepare(
      'SELECT id FROM user_sessions WHERE token = ? AND user_id = ? AND expires_at > ?'
    ).get(token, user.userId, Date.now());
    return session ? { user, token } : null;
  } catch {
    return null;
  }
}

liveWss.on('connection', (ws, request) => {
  const sessionId = new URL(request.url || '', `http://${request.headers.host}`).searchParams.get('sessionId') || uuidv4();
  let receivedAudioBytes = 0;
  let speakGeneration = 0;
  ws.send(JSON.stringify({ type: 'session_ready', sessionId }));

  ws.on('message', async raw => {
    let message;
    try { message = JSON.parse(raw.toString()); }
    catch { ws.send(JSON.stringify({ type: 'error', error: 'Live messages must be JSON.' })); return; }

    if (message.type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong' }));
      return;
    }
    if (message.type === 'audio_chunk') {
      const byteLength = typeof message.data === 'string' ? Math.floor(message.data.length * 0.75) : 0;
      receivedAudioBytes += byteLength;
      if (!byteLength || receivedAudioBytes > 10 * 1024 * 1024) {
        ws.send(JSON.stringify({ type: 'error', error: 'Live audio input exceeded the 10 MB session limit.' }));
        return;
      }
      ws.send(JSON.stringify({ type: 'audio_received', bytes: byteLength }));
      return;
    }
    if (message.type === 'audio_stop') {
      ws.send(JSON.stringify({ type: 'error', error: 'Live microphone transcription is not configured on this backend. Use Yogatik LiveView for on-device transcription.' }));
      receivedAudioBytes = 0;
      return;
    }
    if (message.type === 'interrupt') {
      speakGeneration += 1;
      ws.send(JSON.stringify({ type: 'interrupted' }));
      return;
    }
    if (message.type === 'speak') {
      const text = String(message.text || '').trim();
      if (!text) { ws.send(JSON.stringify({ type: 'error', error: 'Text to speak is required.' })); return; }
      if (text.length > 5_000) { ws.send(JSON.stringify({ type: 'error', error: 'Text to speak exceeds 5,000 characters.' })); return; }
      const generation = ++speakGeneration;
      try {
        const output = await synthesizeLocal(text, {
          model: ['piper_local', 'piper', 'elevenlabs', 'openai'].includes(message.provider) ? message.provider : 'piper_local',
          outputFormat: 'mp3',
        });
        if (generation !== speakGeneration || ws.readyState !== 1) return;
        if (!output?.success || !output.filePath || !fs.existsSync(output.filePath)) {
          throw new Error(output?.error || 'Speech synthesis failed.');
        }
        const audio = fs.readFileSync(output.filePath);
        try { fs.unlinkSync(output.filePath); } catch {}
        if (audio.length > 10 * 1024 * 1024) throw new Error('Generated speech exceeds the 10 MB response limit.');
        ws.send(JSON.stringify({ type: 'audio_chunk', data: audio.toString('base64'), isFinal: true }));
      } catch (err) {
        if (generation === speakGeneration && ws.readyState === 1) ws.send(JSON.stringify({ type: 'error', error: err.message || 'Speech synthesis failed.' }));
      }
      return;
    }
    ws.send(JSON.stringify({ type: 'error', error: `Unsupported live message type: ${String(message.type || '')}` }));
  });

  ws.on('close', () => { speakGeneration += 1; });
});

server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url || '', `http://${request.headers.host}`);
  const reject = (status, reason) => {
    socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  };
  if (url.pathname !== '/ws/live') return reject(404, 'Not Found');
  const auth = authenticateWebSocket(request);
  if (!auth) return reject(401, 'Unauthorized');
  request.authUser = auth.user;
  liveWss.handleUpgrade(request, socket, head, ws => liveWss.emit('connection', ws, request));
});

/* ──────────────────────────────────────────────────────────────────────
   GRACEFUL SHUTDOWN
   ────────────────────────────────────────────────────────────────────── */

let forceExitTimer;

function gracefulShutdown(reason, exitCode = 0) {
  console.log(`Graceful shutdown initiated: ${reason}`);
  clearInterval(pruneTimer);

  // Close all WebSocket connections
  liveWss.close();

  forceExitTimer = setTimeout(() => {
    console.log('Force exit timer expired');
    process.exit(exitCode);
  }, 10000).unref();

  server.close(() => {
    clearTimeout(forceExitTimer);
    closeDb();
    process.exit(exitCode);
  });
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM received'));
process.on('SIGINT', () => gracefulShutdown('SIGINT received'));
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception:', err);
  gracefulShutdown('Uncaught exception', 1);
});
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
  gracefulShutdown('Unhandled promise rejection', 1);
});
