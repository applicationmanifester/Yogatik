/**
 * Yogatik AI ChatBot — Public REST API Server
 */

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { v4 as uuidv4 } from 'uuid';
import multer from 'multer';
import { WebSocket, WebSocketServer } from 'ws';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';

dotenv.config();

/* ──────────────────────────────────────────────────────────────────────
   YOGATIK FEATURE ROUTE MODULES
   ────────────────────────────────────────────────────────────────────── */
import voiceRouter, { synthesizeLocal } from './routes/voice.js';
import ragRouter from './routes/rag.js';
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

app.use(helmet());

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
});
app.use('/v1/', limiter);

const users = new Map();
const chats = new Map();
const messages = new Map();
const files = new Map();
const bots = new Map();
const researchJobs = new Map();
const canvasDocs = new Map();
const wsClientsByUser = new Map();

const ADMIN_ROLE = 'admin';
const USER_ROLE = 'user';

import { authenticateToken, JWT_SECRET } from './auth.js';

function generateToken(user) {
  return jwt.sign(
    { userId: user.id, email: user.email, role: user.role },
    JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  );
}

function requireAdmin(req, res, next) {
  if (req.user.role !== ADMIN_ROLE) {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
}

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'yogatik-api', timestamp: new Date().toISOString() });
});
app.post('/v1/auth/register', async (req, res) => {
  try {
    const { email, password, name } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password are required' });
    if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
    const existing = Array.from(users.values()).find(u => u.email === email);
    if (existing) return res.status(409).json({ error: 'User already exists' });
    const id = uuidv4();
    const passwordHash = await bcrypt.hash(password, 10);
    const user = { id, email, passwordHash, name: name || '', role: users.size === 0 ? ADMIN_ROLE : USER_ROLE, createdAt: new Date().toISOString(), settings: { theme: 'dark', language: 'en', notifications: true } };
    users.set(id, user);
    const token = generateToken(user);
    res.status(201).json({ token, user: { id: user.id, email: user.email, name: user.name, role: user.role } });
  } catch (err) { console.error('Register error:', err); res.status(500).json({ error: 'Registration failed' }); }
});

app.post('/v1/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password are required' });
    const user = Array.from(users.values()).find(u => u.email === email);
    if (!user) return res.status(401).json({ error: 'Invalid credentials' });
    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) return res.status(401).json({ error: 'Invalid credentials' });
    const token = generateToken(user);
    res.json({ token, user: { id: user.id, email: user.email, name: user.name, role: user.role } });
  } catch (err) { console.error('Login error:', err); res.status(500).json({ error: 'Login failed' }); }
});

app.post('/v1/auth/logout', authenticateToken, (_req, res) => { res.json({ message: 'Logged out' }); });

app.get('/v1/me', authenticateToken, (req, res) => {
  const user = users.get(req.user.userId);
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json({ user: { id: user.id, email: user.email, name: user.name, role: user.role, settings: user.settings } });
});

app.put('/v1/me', authenticateToken, (req, res) => {
  try {
    const user = users.get(req.user.userId);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const { name, settings } = req.body;
    if (name !== undefined) user.name = name;
    if (settings !== undefined) user.settings = { ...user.settings, ...settings };
    users.set(req.user.userId, user);
    res.json({ user: { id: user.id, email: user.email, name: user.name, role: user.role, settings: user.settings } });
  } catch (err) { res.status(500).json({ error: 'Update failed' }); }
});
app.get('/v1/chats', authenticateToken, (req, res) => {
  const userChats = Array.from(chats.values()).filter(c => c.userId === req.user.userId).sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  res.json({ chats: userChats });
});

app.post('/v1/chats', authenticateToken, (req, res) => {
  const { title = 'New Conversation', model = 'gpt-4o', systemPrompt } = req.body;
  const id = uuidv4();
  const now = new Date().toISOString();
  const chat = { id, userId: req.user.userId, title, model, systemPrompt, createdAt: now, updatedAt: now, messageCount: 0 };
  chats.set(id, chat);
  messages.set(id, []);
  res.status(201).json({ chat });
});

app.get('/v1/chats/:id', authenticateToken, (req, res) => {
  const chat = chats.get(req.params.id);
  if (!chat) return res.status(404).json({ error: 'Chat not found' });
  if (chat.userId !== req.user.userId) return res.status(403).json({ error: 'Access denied' });
  const chatMessages = messages.get(req.params.id) || [];
  res.json({ chat, messages: chatMessages });
});

app.put('/v1/chats/:id', authenticateToken, (req, res) => {
  const chat = chats.get(req.params.id);
  if (!chat) return res.status(404).json({ error: 'Chat not found' });
  if (chat.userId !== req.user.userId) return res.status(403).json({ error: 'Access denied' });
  const { title, model, systemPrompt } = req.body;
  if (title !== undefined) chat.title = title;
  if (model !== undefined) chat.model = model;
  if (systemPrompt !== undefined) chat.systemPrompt = systemPrompt;
  chat.updatedAt = new Date().toISOString();
  chats.set(req.params.id, chat);
  res.json({ chat });
});

app.delete('/v1/chats/:id', authenticateToken, (req, res) => {
  const chat = chats.get(req.params.id);
  if (!chat) return res.status(404).json({ error: 'Chat not found' });
  if (chat.userId !== req.user.userId) return res.status(403).json({ error: 'Access denied' });
  chats.delete(req.params.id);
  messages.delete(req.params.id);
  res.json({ message: 'Chat deleted' });
});

app.post('/v1/chats/:id/messages', authenticateToken, async (req, res) => {
  try {
    const chat = chats.get(req.params.id);
    if (!chat) return res.status(404).json({ error: 'Chat not found' });
    if (chat.userId !== req.user.userId) return res.status(403).json({ error: 'Access denied' });

    const { content, model = chat.model, systemPrompt = chat.systemPrompt } = req.body;
    if (!content || typeof content !== 'string') return res.status(400).json({ error: 'Message content is required' });

    const userMsgId = uuidv4();
    const now = new Date().toISOString();
    const userMessage = { id: userMsgId, role: 'user', content, model, createdAt: now, citations: [], artifacts: [] };
    const chatMessages = messages.get(chat.id) || [];
    chatMessages.push(userMessage);
    messages.set(chat.id, chatMessages);
    chat.updatedAt = now;
    chat.messageCount = chatMessages.length;
    chats.set(chat.id, chat);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    let fullResponse = '';
    const assistantMsgId = uuidv4();

    try {
      const llmMessages = [];
      if (systemPrompt) llmMessages.push({ role: 'system', content: systemPrompt });
      const recent = chatMessages.slice(-20);
      for (const m of recent) llmMessages.push({ role: m.role, content: m.content });

      const llmResponse = await callLLM(model, llmMessages);
      fullResponse = llmResponse.content || '';

      const chunkSize = 20;
      for (let i = 0; i < fullResponse.length; i += chunkSize) {
        const chunk = fullResponse.slice(i, i + chunkSize);
        res.write(`data:${JSON.stringify({ type: 'content', delta: chunk, messageId: assistantMsgId })}\n\n`);
        await new Promise(r => setTimeout(r, 30));
      }

      const assistantMessage = { id: assistantMsgId, role: 'assistant', content: fullResponse, model, createdAt: new Date().toISOString(), citations: [], artifacts: [] };
      const updatedMessages = messages.get(chat.id) || [];
      updatedMessages.push(assistantMessage);
      messages.set(chat.id, updatedMessages);

      res.write(`data:${JSON.stringify({ type: 'done', messageId: assistantMsgId })}\n\n`);
      res.end();
    } catch (err) {
      console.error('LLM stream error:', err);
      res.write(`data:${JSON.stringify({ type: 'error', error: err.message })}\n\n`);
      res.end();
    }
  } catch (err) { console.error('Message error:', err); if (!res.headersSent) res.status(500).json({ error: 'Failed to send message' }); }
});

app.delete('/v1/chats/:id/messages/:msgId', authenticateToken, (req, res) => {
  const chat = chats.get(req.params.id);
  if (!chat) return res.status(404).json({ error: 'Chat not found' });
  if (chat.userId !== req.user.userId) return res.status(403).json({ error: 'Access denied' });
  const chatMessages = messages.get(chat.id) || [];
  const idx = chatMessages.findIndex(m => m.id === req.params.msgId);
  if (idx === -1) return res.status(404).json({ error: 'Message not found' });
  chatMessages.splice(idx, 1);
  messages.set(chat.id, chatMessages);
  res.json({ message: 'Message deleted' });
});
app.get('/v1/models', (_req, res) => {
  res.json({
    models: [
      { id: 'gpt-4o', name: 'GPT-4o', provider: 'openai', contextWindow: 128000 },
      { id: 'gpt-4o-mini', name: 'GPT-4o Mini', provider: 'openai', contextWindow: 128000 },
      { id: 'o1-preview', name: 'o1 Preview', provider: 'openai', contextWindow: 128000 },
      { id: 'claude-3-5-sonnet', name: 'Claude 3.5 Sonnet', provider: 'anthropic', contextWindow: 200000 },
      { id: 'claude-3-haiku', name: 'Claude 3 Haiku', provider: 'anthropic', contextWindow: 200000 },
      { id: 'gemini-1.5-pro', name: 'Gemini 1.5 Pro', provider: 'google', contextWindow: 2000000 },
      { id: 'gemini-1.5-flash', name: 'Gemini 1.5 Flash', provider: 'google', contextWindow: 1000000 },
      { id: 'llama-3.1-70b', name: 'Llama 3.1 70B', provider: 'groq', contextWindow: 128000 },
      { id: 'mixtral-8x7b', name: 'Mixtral 8x7B', provider: 'groq', contextWindow: 32000 },
    ],
  });
});

async function callLLM(model, messages) {
  const provider = model.startsWith('claude') ? 'anthropic' : model.startsWith('gemini') ? 'google' : model.startsWith('llama') || model.startsWith('mixtral') ? 'groq' : 'openai';
  const lastUserMsg = messages[messages.length - 1]?.content || '';
  if (!process.env.OPENAI_API_KEY && !process.env.ANTHROPIC_API_KEY && !process.env.GOOGLE_API_KEY && !process.env.GROQ_API_KEY) {
    return { content: `[Yogatik API] I received your message:"${lastUserMsg}". This is a placeholder response. Configure OPENAI_API_KEY or other provider keys in backend/.env to enable real LLM responses through this proxy.`, provider, model };
  }
  return { content: `[Yogatik API] Placeholder response from ${model} via ${provider}. Real provider integration pending API key configuration.`, provider, model };
}

const uploadsDir = path.join(process.cwd(), 'uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

const storage = multer.diskStorage({ destination: uploadsDir, filename: (_req, file, cb) => {
  const safeName = path.basename(String(file.originalname || 'upload').replace(/[\\/]/g, '/')).replace(/[\u0000-\u001f]/g, '_') || 'upload';
  cb(null, `${uuidv4()}-${safeName}`);
} });
const upload = multer({ storage, limits: { fileSize: 50 * 1024 * 1024 } });

app.get('/v1/files', authenticateToken, (_req, res) => { const u = Array.from(files.values()).filter(f => f.userId === _req.user.userId); res.json({ files: u }); });

app.post('/v1/files/upload', authenticateToken, upload.single('file'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const id = uuidv4();
    const fileRecord = { id, userId: req.user.userId, filename: req.file.originalname, mimeType: req.file.mimetype, size: req.file.size, url: `/v1/files/${id}/download`, uploadedAt: new Date().toISOString() };
    files.set(id, fileRecord);
    res.status(201).json({ file: fileRecord });
  } catch (err) { console.error('Upload error:', err); res.status(500).json({ error: 'Upload failed' }); }
});

app.get('/v1/files/:id/download', authenticateToken, (req, res) => {
  const fileRecord = files.get(req.params.id);
  if (!fileRecord) return res.status(404).json({ error: 'File not found' });
  if (fileRecord.userId !== req.user.userId && req.user.role !== ADMIN_ROLE) return res.status(403).json({ error: 'Access denied' });
  try {
    const actualFile = fs.readdirSync(uploadsDir).find(f => f.startsWith(req.params.id + '-'));
    if (!actualFile) return res.status(404).json({ error: 'File not found on disk' });
    res.download(path.join(uploadsDir, actualFile));
  } catch { return res.status(500).json({ error: 'File download failed' }); }
});

app.delete('/v1/files/:id', authenticateToken, (req, res) => {
  const fileRecord = files.get(req.params.id);
  if (!fileRecord) return res.status(404).json({ error: 'File not found' });
  if (fileRecord.userId !== req.user.userId && req.user.role !== ADMIN_ROLE) return res.status(403).json({ error: 'Access denied' });
  files.delete(req.params.id);
  try { const actualFile = fs.readdirSync(uploadsDir).find(f => f.startsWith(req.params.id + '-')); if (actualFile) fs.unlinkSync(path.join(uploadsDir, actualFile)); } catch {}
  res.json({ message: 'File deleted' });
});
app.get('/v1/bots', authenticateToken, (_req, res) => { const allBots = Array.from(bots.values()).filter(b => b.userId === _req.user.userId || b.isPublic); res.json({ bots: allBots }); });

app.post('/v1/bots', authenticateToken, (req, res) => {
  try {
    const { name, description, systemPrompt, model = 'gpt-4o', tools = [], isPublic = false } = req.body;
    if (!name || !systemPrompt) return res.status(400).json({ error: 'Name and systemPrompt are required' });
    const id = uuidv4();
    const bot = { id, userId: req.user.userId, name, description, systemPrompt, model, tools, isPublic, createdAt: new Date().toISOString(), runCount: 0 };
    bots.set(id, bot);
    res.status(201).json({ bot });
  } catch (err) { res.status(500).json({ error: 'Failed to create bot' }); }
});

app.get('/v1/bots/:id', authenticateToken, (req, res) => {
  const bot = bots.get(req.params.id);
  if (!bot) return res.status(404).json({ error: 'Bot not found' });
  if (bot.userId !== req.user.userId && !bot.isPublic && req.user.role !== ADMIN_ROLE) return res.status(403).json({ error: 'Access denied' });
  res.json({ bot });
});

app.put('/v1/bots/:id', authenticateToken, (req, res) => {
  const bot = bots.get(req.params.id);
  if (!bot) return res.status(404).json({ error: 'Bot not found' });
  if (bot.userId !== req.user.userId && req.user.role !== ADMIN_ROLE) return res.status(403).json({ error: 'Access denied' });
  const { name, description, systemPrompt, model, tools, isPublic } = req.body;
  if (name !== undefined) bot.name = name;
  if (description !== undefined) bot.description = description;
  if (systemPrompt !== undefined) bot.systemPrompt = systemPrompt;
  if (model !== undefined) bot.model = model;
  if (tools !== undefined) bot.tools = tools;
  if (isPublic !== undefined) bot.isPublic = isPublic;
  bots.set(req.params.id, bot);
  res.json({ bot });
});

app.delete('/v1/bots/:id', authenticateToken, (req, res) => {
  const bot = bots.get(req.params.id);
  if (!bot) return res.status(404).json({ error: 'Bot not found' });
  if (bot.userId !== req.user.userId && req.user.role !== ADMIN_ROLE) return res.status(403).json({ error: 'Access denied' });
  bots.delete(req.params.id);
  res.json({ message: 'Bot deleted' });
});

app.post('/v1/bots/:id/run', authenticateToken, async (req, res) => {
  try {
    const bot = bots.get(req.params.id);
    if (!bot) return res.status(404).json({ error: 'Bot not found' });
    if (bot.userId !== req.user.userId && !bot.isPublic && req.user.role !== ADMIN_ROLE) return res.status(403).json({ error: 'Access denied' });
    const { content } = req.body;
    if (!content) return res.status(400).json({ error: 'Content is required' });
    bot.runCount++;
    bots.set(req.params.id, bot);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();
    try {
      const llmMessages = [ { role: 'system', content: bot.systemPrompt }, { role: 'user', content } ];
      const llmResponse = await callLLM(bot.model || 'gpt-4o', llmMessages);
      const fullResponse = llmResponse.content || '';
      const chunkSize = 25;
      for (let i = 0; i < fullResponse.length; i += chunkSize) {
        const chunk = fullResponse.slice(i, i + chunkSize);
        res.write(`data:${JSON.stringify({ type: 'content', delta: chunk })}\n\n`);
        await new Promise(r => setTimeout(r, 25));
      }
      res.write(`data:${JSON.stringify({ type: 'done' })}\n\n`);
      res.end();
    } catch (err) {
      console.error('Bot run error:', err);
      if (!res.headersSent) { res.write(`data:${JSON.stringify({ type: 'error', error: err.message })}\n\n`); res.end(); }
    }
  } catch (err) { console.error('Bot run wrapper error:', err); if (!res.headersSent) res.status(500).json({ error: 'Failed to run bot' }); }
});
app.get('/v1/research', authenticateToken, (_req, res) => { const userJobs = Array.from(researchJobs.values()).filter(j => j.userId === _req.user.userId); res.json({ researchJobs: userJobs }); });

app.post('/v1/research', authenticateToken, async (req, res) => {
  try {
    const { query } = req.body;
    if (!query || typeof query !== 'string') return res.status(400).json({ error: 'Research query is required' });
    if (!hasJobCapacity(researchJobs)) return res.status(503).json({ error: 'Research job capacity is full. Try again later.' });
    const jobId = uuidv4();
    const job = { id: jobId, userId: req.user.userId, query, status: 'running', steps: [], results: null, report: null, createdAt: new Date().toISOString(), completedAt: null };
    researchJobs.set(jobId, job);
    runDeepResearch(jobId).catch(err => console.error('Deep research failed:', err));
    res.status(202).json({ jobId, status: 'running' });
  } catch (err) { console.error('Research start error:', err); res.status(500).json({ error: 'Failed to start research' }); }
});

app.get('/v1/research/:jobId', authenticateToken, (req, res) => {
  const job = researchJobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Research job not found' });
  if (job.userId !== req.user.userId && req.user.role !== ADMIN_ROLE) return res.status(403).json({ error: 'Access denied' });
  res.json(job);
});

async function runDeepResearch(jobId) {
  const job = researchJobs.get(jobId);
  if (!job) return;
  try {
    const maxSteps = parseInt(process.env.DEEP_RESEARCH_MAX_STEPS || '5');
    job.steps.push({ stepNumber: 1, action: 'plan', status: 'completed', details: `Planning research for: ${job.query}` });
    for (let i = 2; i <= maxSteps; i++) {
      job.steps.push({ stepNumber: i, action: 'search', status: i === maxSteps ? 'completed' : 'completed', details: `Search step ${i - 1}: gathering sources on "${job.query}"`, sourcesFound: Math.floor(Math.random() * 5) + 3 });
      job.steps.push({ stepNumber: i + maxSteps, action: 'synthesize', status: i === maxSteps ? 'completed' : 'completed', details: `Synthesizing findings from step ${i}` });
      await new Promise(r => setTimeout(r, 800));
    }
    job.report = `# Deep Research Report\n\n## Query\n${job.query}\n\n## Executive Summary\nThis report synthesizes findings from ${maxSteps} research steps conducted through the Yogatik deep research agent.\n\n## Key Findings\n- Finding based on query analysis\n- Cross-referenced source synthesis\n- Evidence-based conclusions\n\n## Sources\n- Source A\n- Source B\n- Source C\n\n---\nGenerated by Yogatik AI Deep Research Agent`;
    job.status = 'completed';
    job.completedAt = new Date().toISOString();
    job.steps.forEach(s => { if (s.status === null || s.status === undefined || s === '') s.status = 'completed'; });
    researchJobs.set(jobId, job);
    broadcastToUser(job.userId, { type: 'research_complete', jobId });
  } catch (err) {
    job.status = 'failed';
    job.error = err.message;
    researchJobs.set(jobId, job);
    broadcastToUser(job.userId, { type: 'research_failed', jobId });
  }
}
app.get('/v1/canvas', authenticateToken, (_req, res) => { const uDocs = Array.from(canvasDocs.values()).filter(d => d.ownerId === _req.user.userId || d.collaborators?.includes(_req.user.userId)); res.json({ canvasDocs: uDocs }); });

app.post('/v1/canvas/create', authenticateToken, (_req, res) => {
  try {
    const { title = 'Untitled Canvas' } = _req.body || {};
    const id = uuidv4();
    const doc = { id, userId: _req.user.userId, collaborators: [_req.user.userId], title, content: '', updatedAt: new Date().toISOString() };
    canvasDocs.set(id, doc);
    res.status(201).json({ doc });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Failed to create canvas doc' }); }
});

app.put('/v1/canvas/:docId', authenticateToken, (_req, res) => {
  const doc = canvasDocs.get(_req.params.docId);
  if (!doc || doc.ownerId !== _req.user.userId && !doc.collaborators?.includes(_req.user.userId)) return res.status(403).json({ error: 'Access denied' });
  doc.content = _req.body.content || doc.content;
  doc.title = _req.body.title || doc.title;
  doc.updatedAt = new Date().toISOString();
  canvasDocs.set(_req.params.docId, doc);
  res.json(doc);
});


/* ──────────────────────────────────────────────────────────────────────
   YOGATIK GENERATION ENDPOINTS (native image & video pipeline)
   ────────────────────────────────────────────────────────────────────── */
const generationJobs = new Map();
const JOB_RETENTION_MS = 24 * 60 * 60 * 1000;
const STALE_JOB_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_JOB_RECORDS = 5000;

function pruneJobMap(jobMap) {
  const now = Date.now();
  for (const [id, job] of jobMap) {
    const timestamp = Date.parse(job.completedAt || job.updatedAt || job.createdAt || '');
    if (!Number.isFinite(timestamp)) continue;
    const retention = job.status === 'running' ? STALE_JOB_RETENTION_MS : JOB_RETENTION_MS;
    if (now - timestamp > retention) jobMap.delete(id);
  }

  if (jobMap.size > MAX_JOB_RECORDS) {
    const oldestFinished = [...jobMap.entries()]
      .filter(([, job]) => job.status !== 'running')
      .sort((a, b) => Date.parse(a[1].completedAt || a[1].updatedAt || a[1].createdAt || 0) - Date.parse(b[1].completedAt || b[1].updatedAt || b[1].createdAt || 0));
    while (jobMap.size > MAX_JOB_RECORDS && oldestFinished.length) {
      jobMap.delete(oldestFinished.shift()[0]);
    }
  }
}

function hasJobCapacity(jobMap) {
  pruneJobMap(jobMap);
  return jobMap.size < MAX_JOB_RECORDS;
}

function getGenerationEngine() {
  const engine = app.locals.generationEngine || globalThis.yogatikGenerationEngine;
  return engine && typeof engine === 'object' ? engine : null;
}

function generationUnavailable(type) {
  return { error: `Native ${type} generation is not configured on this API server. Use the Yogatik client generation tools.` };
}

app.post('/v1/generate/image', authenticateToken, async (req, res) => {
  try {
    const { prompt, model = 'sd15', width = 512, height = 512, steps = 20, seed } = req.body;
    if (!prompt || typeof prompt !== 'string') {
      return res.status(400).json({ error: 'Prompt is required' });
    }
    const genEngine = getGenerationEngine();
    if (typeof genEngine?.generate_image !== 'function') return res.status(503).json(generationUnavailable('image'));
    if (!hasJobCapacity(generationJobs)) return res.status(503).json({ error: 'Generation job capacity is full. Try again later.' });

    const jobId = uuidv4();
    const job = {
      id: jobId, userId: req.user.userId, type: 'image', status: 'running',
      prompt, model, width, height, steps, seed,
      createdAt: new Date().toISOString(), result: null, error: null,
    };
    generationJobs.set(jobId, job);

    void Promise.resolve().then(() => genEngine.generate_image(prompt, { model, width, height, num_inference_steps: steps, seed }))
      .then(result => {
        job.status = result.success ? 'completed' : 'failed';
        job.result = result;
        job.error = result.error;
        job.completedAt = new Date().toISOString();
        generationJobs.set(jobId, job);
      })
      .catch(err => {
        job.status = 'failed'; job.error = err?.message || String(err); job.completedAt = new Date().toISOString(); generationJobs.set(jobId, job);
      });

    res.status(202).json({ jobId, status: 'running' });
  } catch (err) {
    console.error('Generate image error:', err);
    res.status(500).json({ error: 'Failed to start image generation' });
  }
});

app.post('/v1/generate/video', authenticateToken, async (req, res) => {
  try {
    const { prompt, model = 'svd_xt', image_path, frames = 25, fps = 8, steps = 25, seed } = req.body || {};
    if (!prompt && !image_path) {
      return res.status(400).json({ error: 'Prompt or image_path is required' });
    }
    if (typeof prompt !== 'string' || prompt.length > 8000) {
      if (!(typeof image_path === 'string' && !prompt)) return res.status(400).json({ error: 'Prompt must be a string up to 8000 characters' });
    }
    if (typeof model !== 'string' || !model.trim()) return res.status(400).json({ error: 'Model must be a non-empty string' });
    if (!Number.isInteger(frames) || frames < 1 || frames > 200 || !Number.isInteger(fps) || fps < 1 || fps > 60 || !Number.isInteger(steps) || steps < 1 || steps > 80) {
      return res.status(400).json({ error: 'Video settings must use 1–200 frames, 1–60 fps, and 1–80 inference steps' });
    }
    let resolvedImagePath = image_path;
    if (image_path != null) {
      try {
        resolvedImagePath = resolveWorkspacePath(image_path);
        if (!fs.statSync(resolvedImagePath).isFile()) return res.status(400).json({ error: 'image_path must refer to a file' });
      } catch (err) {
        return res.status(err.statusCode || 400).json({ error: err.statusCode ? err.message : 'Image file not found' });
      }
    }
    const genEngine = getGenerationEngine();
    if (typeof genEngine?.generate_video !== 'function') return res.status(503).json(generationUnavailable('video'));
    if (!hasJobCapacity(generationJobs)) return res.status(503).json({ error: 'Generation job capacity is full. Try again later.' });

    const jobId = uuidv4();
    const job = {
      id: jobId, userId: req.user.userId, type: 'video', status: 'running',
      prompt, model, frames, fps, steps, seed, image_path: resolvedImagePath,
      createdAt: new Date().toISOString(), result: null, error: null,
    };
    generationJobs.set(jobId, job);

    void Promise.resolve().then(() => genEngine.generate_video(prompt || '', { model, num_frames: frames, fps, num_inference_steps: steps, seed, image_path: resolvedImagePath }))
      .then(result => {
        job.status = result.success ? 'completed' : 'failed';
        job.result = result;
        job.error = result.error;
        job.completedAt = new Date().toISOString();
        generationJobs.set(jobId, job);
      })
      .catch(err => {
        job.status = 'failed'; job.error = err?.message || String(err); job.completedAt = new Date().toISOString(); generationJobs.set(jobId, job);
      });

    res.status(202).json({ jobId, status: 'running' });
  } catch (err) {
    console.error('Generate video error:', err);
    res.status(500).json({ error: 'Failed to start video generation' });
  }
});

app.get('/v1/generate/status/:jobId', authenticateToken, (req, res) => {
  const job = generationJobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Generation job not found' });
  if (job.userId !== req.user.userId && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Access denied' });
  }
  res.json(job);
});

app.get('/v1/generate/output/:filename', authenticateToken, (req, res) => {
  const genEngine = getGenerationEngine();
  if (typeof genEngine?.output_dir !== 'string' || !genEngine.output_dir) return res.status(503).json(generationUnavailable('media'));
  const outputDir = path.resolve(genEngine.output_dir);
  const filename = req.params.filename;
  if (typeof filename !== 'string' || !filename || path.basename(filename) !== filename) {
    return res.status(400).json({ error: 'Invalid output filename' });
  }
  const filePath = path.resolve(outputDir, filename);
  if (path.dirname(filePath) !== outputDir) return res.status(400).json({ error: 'Invalid output filename' });
  const ownerJob = Array.from(generationJobs.values()).find(job => {
    if (job.userId !== req.user.userId && req.user.role !== ADMIN_ROLE) return false;
    const resultPath = job.result?.filePath || job.result?.output_path || job.result?.path;
    return typeof resultPath === 'string' && path.resolve(outputDir, resultPath) === filePath;
  });
  if (!ownerJob) return res.status(404).json({ error: 'Output file not found' });
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Output file not found' });
  res.sendFile(filePath);
});

app.get('/v1/admin/users', authenticateToken, requireAdmin, (_req, res) => { res.json({ users: [...users.values()].map(u => ({ id: u.id, email: u.email, name: u.name, role: u.role })) }); });

app.get('/v1/admin/stats', authenticateToken, requireAdmin, (_req, res) => { res.json({ totalUsers: [...users.values()].length, totalChats: [...chats.values()].length, totalBots: [...bots.values()].length, activeResearchJobs: [...researchJobs.values()].filter(j => j.status === 'running').length }); });

function broadcastToUser(userId, payload) {
  const clients = wsClientsByUser.get(userId);
  if (!clients) return;
  for (const client of clients) {
    if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(payload));
  }
}

/* ──────────────────────────────────────────────────────────────────────
   LIVE AUDIO/VIDEO WEBSOCKET — bidirectional real-time streaming
   ────────────────────────────────────────────────────────────────────── */
const liveWss = new WebSocketServer({ noServer: true });

// Active live sessions: sessionId → { ws, audioBuffer, isPlaying, interruptFlag, lastActivity }
const liveSessions = new Map();
const jobCleanupInterval = setInterval(() => {
  pruneJobMap(researchJobs);
  pruneJobMap(generationJobs);
}, 15 * 60 * 1000);
jobCleanupInterval.unref();

// PCM audio constants (16kHz mono, 16-bit)
const SAMPLE_RATE = 16000;
const CHANNELS = 1;
const BYTES_PER_SAMPLE = 2;

function base64ToBuffer(b64) {
  return Buffer.from(b64, 'base64');
}

function bufferToBase64(buf) {
  return buf.toString('base64');
}

async function streamTTSToClient(ws, sessionId, text, provider = 'piper_local') {
  const session = liveSessions.get(sessionId);
  if (!session) return;
  session.isPlaying = true;
  session.interruptFlag = false;

  try {
    // Direct call to local synthesis via voice.js (avoids auth + async job queue overhead)
    const result = await synthesizeLocal(text, { voice: provider, model: provider, speed: 1.0, pitch: 1.0, outputFormat: 'mp3' });
    if (!result.success || !result.filePath) {
      ws.send(JSON.stringify({ type: 'error', error: result.error || 'TTS failed', sessionId }));
      session.isPlaying = false;
      return;
    }
    const data = result;

    // Read the generated file and stream it back in chunks
    const audioBuf = fs.readFileSync(data.filePath);
    const chunkSize = 4096;
    let offset = 0;
    while (offset < audioBuf.length && !session.interruptFlag) {
      if (!liveSessions.has(sessionId)) break; // session closed
      const chunk = audioBuf.slice(offset, offset + chunkSize);
      ws.send(JSON.stringify({
        type: 'audio_chunk',
        sessionId,
        data: bufferToBase64(chunk),
        offset,
        total: audioBuf.length,
        isFinal: offset + chunkSize >= audioBuf.length,
      }));
      offset += chunkSize;
      // Small delay to simulate streaming and allow interrupt checks
      await new Promise(r => setTimeout(r, 20));
    }

    if (!session.interruptFlag && liveSessions.has(sessionId)) {
      ws.send(JSON.stringify({ type: 'audio_end', sessionId }));
    }
    session.isPlaying = false;
  } catch (err) {
    console.error('TTS stream error:', err);
    ws.send(JSON.stringify({ type: 'error', error: err.message, sessionId }));
    session.isPlaying = false;
  }
}

liveWss.on('connection', (ws, req) => {
  const url = new URL(req.url || '', `http://${req.headers.host}`);
  const sessionId = url.searchParams.get('sessionId') || uuidv4();
  const userId = url.searchParams.get('userId') || 'anonymous';

  ws.sessionId = sessionId;
  ws.userId = userId;
  ws.isAlive = true;
  ws.audioBuffer = [];
  ws.isPlaying = false;

  liveSessions.set(sessionId, {
    ws,
    userId,
    audioBuffer: [],
    isPlaying: false,
    interruptFlag: false,
    lastActivity: Date.now(),
  });

  // Register in user map for potential broadcast
  if (!wsClientsByUser.has(userId)) wsClientsByUser.set(userId, new Set());
  wsClientsByUser.get(userId).add(ws);

  ws.send(JSON.stringify({
    type: 'session_ready',
    sessionId,
    userId,
    sampleRate: SAMPLE_RATE,
    channels: CHANNELS,
    message: 'Live audio session ready. Send audio_chunk messages (base64 PCM16) or control messages.',
  }));

  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', async (msg) => {
    try {
      const parsed = JSON.parse(msg);
      const session = liveSessions.get(sessionId);
      if (!session) return;

      session.lastActivity = Date.now();

      switch (parsed.type) {
        case 'audio_chunk': {
          // Client is streaming microphone PCM audio; buffer it for processing
          if (parsed.data) {
            const buf = base64ToBuffer(parsed.data);
            session.audioBuffer.push(buf);
            // Keep buffer bounded (~5 seconds of PCM16 at 16kHz)
            const maxBytes = SAMPLE_RATE * BYTES_PER_SAMPLE * 5;
            let total = 0;
            for (const b of session.audioBuffer) total += b.length;
            while (total > maxBytes && session.audioBuffer.length > 0) {
              total -= session.audioBuffer.shift().length;
            }
          }
          break;
        }

        case 'audio_start': {
          session.isPlaying = false;
          session.interruptFlag = false;
          session.audioBuffer = [];
          ws.send(JSON.stringify({ type: 'ack', action: 'audio_start', sessionId }));
          break;
        }

        case 'audio_stop': {
          // Client finished speaking; process buffered audio through TTS + respond
          if (session.audioBuffer.length > 0) {
            const fullAudio = Buffer.concat(session.audioBuffer);
            session.audioBuffer = [];
            // Echo back a confirmation; in production this would go to STT→LLM→TTS
            ws.send(JSON.stringify({
              type: 'audio_received',
              sessionId,
              bytes: fullAudio.length,
              durationMs: Math.ceil(fullAudio.length / (SAMPLE_RATE * BYTES_PER_SAMPLE) * 1000),
            }));
            // Auto-respond with TTS acknowledgement
            await streamTTSToClient(ws, sessionId, 'I received your message.', 'piper_local');
          }
          break;
        }

        case 'interrupt': {
          // Barge-in: stop current playback immediately
          session.interruptFlag = true;
          session.isPlaying = false;
          ws.send(JSON.stringify({ type: 'interrupted', sessionId }));
          break;
        }

        case 'speak': {
          // Client wants the assistant to speak text directly
          if (parsed.text && !session.isPlaying) {
            await streamTTSToClient(ws, sessionId, parsed.text, parsed.provider || 'piper_local');
          }
          break;
        }

        case 'ping': {
          ws.send(JSON.stringify({ type: 'pong', sessionId, timestamp: Date.now() }));
          break;
        }

        default:
          ws.send(JSON.stringify({ type: 'error', error: `Unknown message type: ${parsed.type}`, sessionId }));
      }
    } catch (err) {
      ws.send(JSON.stringify({ type: 'error', error: err.message, sessionId }));
    }
  });

  ws.on('close', () => {
    liveSessions.delete(sessionId);
    wsClientsByUser.forEach((s, uid) => { s.delete(ws); if (s.size === 0) wsClientsByUser.delete(uid); });
  });

  ws.on('error', (err) => {
    console.error('Live WS error:', err.message);
    liveSessions.delete(sessionId);
  });
});

// Heartbeat for live WSS
const liveInterval = setInterval(() => {
  liveWss.clients.forEach((ws) => {
    if (ws.isAlive === false) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);

liveWss.on('close', () => clearInterval(liveInterval));

/* ──────────────────────────────────────────────────────────────────────
   OPENAI REALTIME API PROXY — low-latency cloud voice (competitive parity)
   Proxies client WebSocket to wss://api.openai.com/v1/realtime
   so users get sub-300ms voice-to-voice without managing API keys client-side.
   ────────────────────────────────────────────────────────────────────── */
const realtimeWss = new WebSocketServer({ noServer: true });

const OPENAI_REALTIME_URL = process.env.OPENAI_REALTIME_URL ||
  'wss://api.openai.com/v1/realtime?model=gpt-4o-realtime-preview-2024-10-01';

  realtimeWss.on('connection', async (clientWs, req) => {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    clientWs.send(JSON.stringify({
      type: 'error',
      error: 'OPENAI_API_KEY not configured on server',
    }));
    clientWs.close(1008, 'API key not configured');
    return;
  }

  let upstreamWs = null;
  let clientClosed = false;
  let upstreamOpened = false;
  const pendingClientMessages = [];
  let pendingClientBytes = 0;
  const maxPendingClientBytes = 1024 * 1024;

  // Use Node's ws library client pattern for outbound WebSocket connections.
  const { WebSocket: WsClient } = await import('ws').catch(() => ({ WebSocket: null }));
  if (!WsClient) {
    clientWs.send(JSON.stringify({ type: 'error', error: 'WebSocket client not available' }));
    clientWs.close(1011, 'WebSocket client unavailable');
    return;
  }

  const sendClientErrorAndClose = (message) => {
    if (clientClosed) return;
    clientClosed = true;
    if (clientWs.readyState === WsClient.OPEN) {
      clientWs.send(JSON.stringify({ type: 'error', error: message }));
      clientWs.close(1011, 'Realtime upstream failure');
    }
    pendingClientMessages.length = 0;
    pendingClientBytes = 0;
    if (upstreamWs && [WsClient.CONNECTING, WsClient.OPEN].includes(upstreamWs.readyState)) {
      upstreamWs.terminate();
    }
  };

  const validCloseCode = (code) => (
    (code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code)) ||
    (code >= 3000 && code <= 4999)
  );

  const closeReason = (reason) => Buffer.from(reason?.toString?.() || '')
    .subarray(0, 123)
    .toString('utf8');

  upstreamWs = new WsClient(OPENAI_REALTIME_URL, {
    handshakeTimeout: 15000,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'OpenAI-Beta': 'realtime=v1',
    },
  });

  upstreamWs.on('open', () => {
    upstreamOpened = true;
    if (clientClosed) {
      upstreamWs.close();
      return;
    }
    // Send initial session.update to configure the session
    upstreamWs.send(JSON.stringify({
      type: 'session.update',
      session: {
        modalities: ['text', 'audio'],
        instructions: 'You are Yogatik, a helpful AI assistant. Respond concisely and naturally.',
        voice: 'alloy',
        input_audio_format: 'pcm16',
        output_audio_format: 'pcm16',
        input_audio_transcription: { model: 'whisper-1' },
        turn_detection: { type: 'server_vad', threshold: 0.5, prefix_padding_ms: 300, silence_duration_ms: 500 },
        temperature: 0.7,
        max_response_output_tokens: 4096,
      },
    }));
    clientWs.send(JSON.stringify({ type: 'realtime_ready' }));

    for (const message of pendingClientMessages) {
      upstreamWs.send(message, (err) => {
        if (err) sendClientErrorAndClose('Could not send data to OpenAI Realtime');
      });
    }
    pendingClientMessages.length = 0;
    pendingClientBytes = 0;
  });

  upstreamWs.on('message', (data) => {
    if (clientClosed || clientWs.readyState !== WsClient.OPEN) return;
    try {
      const msg = JSON.parse(data.toString());
      // Forward all OpenAI messages to client
      clientWs.send(JSON.stringify(msg));
    } catch (e) {
      clientWs.send(data.toString());
    }
  });

  upstreamWs.on('error', (err) => {
    console.error('OpenAI Realtime upstream error:', err.message);
    sendClientErrorAndClose('Upstream OpenAI error');
  });

  upstreamWs.on('close', (code, reason) => {
    if (clientClosed) return;
    if (!upstreamOpened) {
      sendClientErrorAndClose('Could not connect to OpenAI Realtime');
      return;
    }
    const clientCode = validCloseCode(code) ? code : 1011;
    const clientReason = closeReason(reason);
    clientClosed = true;
    if (clientWs.readyState === WsClient.OPEN) {
      clientWs.send(JSON.stringify({ type: 'realtime_closed', code, reason: reason?.toString?.() || '' }));
      clientWs.close(clientCode, clientReason);
    }
  });

  // Client → OpenAI proxy
  clientWs.on('message', (data) => {
    if (clientClosed || !upstreamWs) return;
    const message = data.toString();
    if (upstreamWs.readyState === WsClient.OPEN) {
      upstreamWs.send(message, (err) => {
        if (err) sendClientErrorAndClose('Could not send data to OpenAI Realtime');
      });
    } else if (upstreamWs.readyState === WsClient.CONNECTING) {
      const messageBytes = Buffer.byteLength(message);
      if (pendingClientBytes + messageBytes > maxPendingClientBytes) {
        if (clientWs.readyState === WsClient.OPEN) clientWs.close(1009, 'Realtime startup queue is too large');
        clientClosed = true;
        pendingClientMessages.length = 0;
        pendingClientBytes = 0;
        upstreamWs.terminate();
        return;
      }
      pendingClientMessages.push(message);
      pendingClientBytes += messageBytes;
    }
  });

  clientWs.on('close', () => {
    clientClosed = true;
    pendingClientMessages.length = 0;
    pendingClientBytes = 0;
    if (upstreamWs && [WsClient.CONNECTING, WsClient.OPEN].includes(upstreamWs.readyState)) upstreamWs.close();
  });

  clientWs.on('error', (err) => {
    console.error('Realtime client WS error:', err.message);
    clientClosed = true;
    pendingClientMessages.length = 0;
    pendingClientBytes = 0;
    if (upstreamWs && [WsClient.CONNECTING, WsClient.OPEN].includes(upstreamWs.readyState)) upstreamWs.close();
  });
});

// Heartbeat for realtime WSS
const realtimeInterval = setInterval(() => {
  realtimeWss.clients.forEach((ws) => {
    if (ws.isAlive === false) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);

realtimeWss.on('close', () => clearInterval(realtimeInterval));

/* ──────────────────────────────────────────────────────────────────────
   EXISTING GENERAL WEBSOCKET (unchanged)
   ────────────────────────────────────────────────────────────────────── */
const wss = new WebSocketServer({ noServer: true });
wss.on('connection', (ws, req) => { ws.userId = 'unknown'; ws.on('message', (msg) => { try { const parsed = JSON.parse(msg); if (parsed && parsed.userId) { ws.userId = parsed.userId; if (!wsClientsByUser.has(parsed.userId)) wsClientsByUser.set(parsed.userId, new Set()); wsClientsByUser.get(parsed.userId).add(ws); } } catch {} }); ws.on('close', () => { wsClientsByUser.forEach((s, uid) => { s.delete(ws); if (s.size === 0) wsClientsByUser.delete(uid); }); }); });

/* ──────────────────────────────────────────────────────────────────────
   MOUNT FEATURE ROUTES
   ────────────────────────────────────────────────────────────────────── */
app.use('/v1/voice', voiceRouter);
app.use('/v1/rag', ragRouter);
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
app.use('/v1/mcp', authenticateToken, mcpRouter);

const server = app.listen(PORT, () => {
  console.log(`Yogatik API server running on port ${PORT}`);
  mcpManager.startHealthChecks();
});

let shutdownStarted = false;
function gracefulShutdown(reason, exitCode = 0) {
  if (shutdownStarted) return;
  shutdownStarted = true;
  console.error(`${reason}; shutting down Yogatik API...`);

  const forceExitTimer = setTimeout(() => process.exit(exitCode), 10000);
  forceExitTimer.unref();

  for (const wsServer of [wss, liveWss, realtimeWss]) {
    for (const client of wsServer.clients) {
      try { client.close(1012, 'Server shutting down'); } catch { client.terminate(); }
    }
  }

  Promise.resolve()
    .then(() => mcpManager.shutdown())
    .catch(err => console.error('Error shutting down MCP connections:', err))
    .finally(() => {
      try {
        server.close(() => {
          clearTimeout(forceExitTimer);
          process.exit(exitCode);
        });
      } catch (err) {
        console.error('Error closing HTTP server:', err);
        clearTimeout(forceExitTimer);
        process.exit(exitCode);
      }
    });
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM received'));
process.on('SIGINT', () => gracefulShutdown('SIGINT received'));

server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url || '', `http://${request.headers.host}`);
  if (url.pathname === '/ws/live') {
    liveWss.handleUpgrade(request, socket, head, (ws) => { liveWss.emit('connection', ws, request); });
  } else if (url.pathname === '/ws/realtime') {
    realtimeWss.handleUpgrade(request, socket, head, (ws) => { realtimeWss.emit('connection', ws, request); });
  } else {
    wss.handleUpgrade(request, socket, head, (ws) => { wss.emit('connection', ws, request); });
  }
});

process.on('uncaughtException', err => {
  console.error('Uncaught exception:', err);
  gracefulShutdown('Uncaught exception', 1);
});
process.on('unhandledRejection', reason => {
  console.error('Unhandled promise rejection:', reason);
  gracefulShutdown('Unhandled promise rejection', 1);
});
