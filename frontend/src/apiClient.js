/**
 * Yogatik — Frontend API Client for Backend Feature Routes
 * Calls the Express backend at VITE_API_BASE (default http://localhost:3001)
 * Falls back to browser-native api.js when offline or backend unavailable.
 */

const API_BASE = import.meta.env.VITE_API_BASE || 'http://localhost:3001';

async function request(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...opts.headers };
  const token = typeof localStorage !== 'undefined' ? localStorage.getItem('yogatik_token') : null;
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${API_BASE}${path}`, {
    ...opts,
    headers,
    credentials: 'include',
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(errText || `Request failed: ${res.status}`);
  }

  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) return res.json();
  return res.text();
}

async function requestBlob(path) {
  const headers = {}
  const token = typeof localStorage !== 'undefined' ? localStorage.getItem('yogatik_token') : null
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(`${API_BASE}${path}`, { headers, credentials: 'include' })
  if (!res.ok) throw new Error((await res.text().catch(() => '')) || `Request failed: ${res.status}`)
  return res.blob()
}

// ═══════════════════════════════════════════════════════════════════
// VOICE / TTS (P0-3, P0-5)
// ═════════════════════════════════════════════════════════════════

export const voiceAPI = {
  synthesize: (body) => request('/v1/voice/synthesize', { method: 'POST', body: JSON.stringify(body) }),
  clone: (body) => request('/v1/voice/clone', { method: 'POST', body: JSON.stringify(body) }),
  status: (jobId) => request(`/v1/voice/status/${jobId}`),
  listVoices: () => request('/v1/voice/voices'),
  generateSFX: (body) => request('/v1/audio/sfx', { method: 'POST', body: JSON.stringify(body) }),
  listAudio: () => request('/v1/audio/library'),
  getAudioOutput: (filename) => `${API_BASE}/v1/voice/audio/output/${filename}`,
};

// ════════════════════════════════════════════════════════════════
// RAG / DOCUMENT INDEXING (P1-3, P1-4)
// ═══════════════╦────────────────────────────────────────────────

export const ragAPI = {
  indexDocument: (body) => request('/v1/rag/index', { method: 'POST', body: JSON.stringify(body) }),
  search: (body) => request('/v1/rag/search', { method: 'POST', body: JSON.stringify(body) }),
  listDocuments: () => request('/v1/rag/documents'),
  deleteDocument: (docId) => request(`/v1/rag/documents/${docId}`, { method: 'DELETE' }),
};

// ════╦────────────────────────────────────────────────────────────
// NODE WORKFLOWS (P2-1)
// ║

export const workflowAPI = {
  list: () => request('/v1/workflows'),
  create: (body) => request('/v1/workflows', { method: 'POST', body: JSON.stringify(body) }),
  get: (id) => request(`/v1/workflows/${id}`),
  update: (id, body) => request(`/v1/workflows/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  delete: (id) => request(`/v1/workflows/${id}`, { method: 'DELETE' }),
  execute: (id, inputs = {}) => request(`/v1/workflows/${id}/execute`, { method: 'POST', body: JSON.stringify({ inputs }) }),
};

// ╦─── AUTOMATION / MACROS / CRON / BROWSER AGENT (P2-2, P2-3, P2-4)

export const automationAPI = {
  listMacros: () => request('/v1/automation/macros'),
  createMacro: (body) => request('/v1/automation/macros', { method: 'POST', body: JSON.stringify(body) }),
  executeMacro: (id) => request(`/v1/automation/macros/${id}/execute`, { method: 'POST' }),
  listCron: () => request('/v1/automation/cron'),
  createCron: (body) => request('/v1/automation/cron', { method: 'POST', body: JSON.stringify(body) }),
  deleteCron: (id) => request(`/v1/automation/cron/${id}`, { method: 'DELETE' }),
  createBrowserSession: (body) => request('/v1/automation/browser/session', { method: 'POST', body: JSON.stringify(body) }),
  getBrowserSession: (id) => request(`/v1/automation/browser/session/${id}`),
  queueBrowserAction: (id, body) => request(`/v1/automation/browser/session/${id}/actions`, { method: 'POST', body: JSON.stringify(body) }),
};

// ║──── COLLABORATION ROOMS (P3-1)

export const collabAPI = {
  listRooms: () => request('/v1/collab/rooms'),
  createRoom: (body) => request('/v1/collab/rooms', { method: 'POST', body: JSON.stringify(body) }),
  joinRoom: (id) => request(`/v1/collab/rooms/${id}/join`, { method: 'POST' }),
  getMessages: (id) => request(`/v1/collab/rooms/${id}/messages`),
  sendMessage: (id, body) => request(`/v1/collab/rooms/${id}/messages`, { method: 'POST', body: JSON.stringify(body) }),
};

// ║──── PLUGIN REGISTRY (P3-4)

export const pluginAPI = {
  listPlugins: () => request('/v1/plugins'),
  registerPlugin: (body) => request('/v1/plugins', { method: 'POST', body: JSON.stringify(body) }),
  getPlugin: (id) => request(`/v1/plugins/${id}`),
  deletePlugin: (id) => request(`/v1/plugins/${id}`, { method: 'DELETE' }),
};

// ║──── MODEL MARKETPLACE (P1-6)

export const modelAPI = {
  listModels: () => request('/v1/models'),
  installModel: (id) => request(`/v1/models/${id}/install`, { method: 'POST' }),
  listInstalledModels: () => request('/v1/models/installed'),
};

// ║──── GIT INTEGRATION (P1-5)

export const gitAPI = {
  getStatus: (repoPath) => request(`/v1/git/status?repoPath=${encodeURIComponent(repoPath || '')}`),
  commit: (body) => request('/v1/git/commit', { method: 'POST', body: JSON.stringify(body) }),
  addFiles: (body) => request('/v1/git/add', { method: 'POST', body: JSON.stringify(body) }),
  getLog: (repoPath) => request(`/v1/git/log?repoPath=${encodeURIComponent(repoPath || '')}`),
};

// ║──── SCHEDULED JOBS (P2-4 standalone cron)

export const cronAPI = {
  listJobs: () => request('/v1/cron/jobs'),
  createJob: (body) => request('/v1/cron/jobs', { method: 'POST', body: JSON.stringify(body) }),
  toggleJob: (id) => request(`/v1/cron/jobs/${id}/toggle`, { method: 'PATCH' }),
  deleteJob: (id) => request(`/v1/cron/jobs/${id}`, { method: 'DELETE' }),
};

// ║──── BROWSER AGENT (standalone browser_agent routes)

export const browserAgentAPI = {
  createSession: (body) => request('/v1/browser-agent/sessions', { method: 'POST', body: JSON.stringify(body) }),
  getSession: (id) => request(`/v1/browser-agent/sessions/${id}`),
  queueAction: (id, body) => request(`/v1/browser-agent/sessions/${id}/actions`, { method: 'POST', body: JSON.stringify(body) }),
};

// ║──── AGENT TEMPLATES (P2-5)

export const agentTemplateAPI = {
  listTemplates: () => request('/v1/agent-templates'),
  getTemplate: (id) => request(`/v1/agent-templates/${id}`),
  spawnCrew: (id, body = {}) => request(`/v1/agent-templates/${id}/spawn`, { method: 'POST', body: JSON.stringify(body) }),
};

// ║──── CODE INTELLIGENCE (P1-1)

export const codeAPI = {
  complete: (body) => request('/v1/code/complete', { method: 'POST', body: JSON.stringify(body) }),
  refactor: (body) => request('/v1/code/refactor', { method: 'POST', body: JSON.stringify(body) }),
  getSymbols: (filePath) => request(`/v1/code/symbols?filePath=${encodeURIComponent(filePath)}`),
};

// ║──── AGENTIC CODING (P1-2)

export const agenticCodeAPI = {
  createSession: (body) => request('/v1/agentic-code/sessions', { method: 'POST', body: JSON.stringify(body) }),
  getSession: (id) => request(`/v1/agentic-code/sessions/${id}`),
  runStep: (id) => request(`/v1/agentic-code/sessions/${id}/step`, { method: 'POST' }),
};

// ║──── LIP-SYNC / AVATARS (P0-4)

export const lipsyncAPI = {
  generate: (body) => request('/v1/lipsync/generate', { method: 'POST', body: JSON.stringify(body) }),
  getStatus: (jobId) => request(`/v1/lipsync/status/${jobId}`),
  getOutput: (filename) => `${API_BASE}/v1/lipsync/output/${filename}`,
};

// ║──── AUDIO STUDIO / SFX / MUSIC (P0-5)

export const audioStudioAPI = {
  generateAudio: (body) => request('/v1/audio/generate', { method: 'POST', body: JSON.stringify(body) }),
  getStatus: (jobId) => request(`/v1/audio/status/${jobId}`),
  getOutput: (filename) => `${API_BASE}/v1/audio/output/${filename}`,
  downloadOutput: (outputUrl) => {
    if (typeof outputUrl !== 'string' || !/^\/v1\/audio\/output\/[A-Za-z0-9._-]+$/.test(outputUrl)) {
      throw new Error('Invalid audio output path.')
    }
    return requestBlob(outputUrl)
  },
};

// ║──── KEYFRAME / VIDEO EXTEND (P0-7)

export const keyframeAPI = {
  extendVideo: (body) => request('/v1/keyframes/extend', { method: 'POST', body: JSON.stringify(body) }),
  getStatus: (jobId) => request(`/v1/keyframes/status/${jobId}`),
  getOutput: (filename) => `${API_BASE}/v1/keyframes/output/${filename}`,
};

// ║──── CLOUD SYNC (P3-2)

export const syncAPI = {
  getStatus: () => request('/v1/sync/status'),
  toggleSync: (enabled) => request('/v1/sync/toggle', { method: 'POST', body: JSON.stringify({ enabled }) }),
};

// ║──── ENTERPRISE / AUDIT / RBAC (P3-5)

export const enterpriseAPI = {
  getAuditLogs: () => request('/v1/enterprise/audit-logs'),
  getRBAC: () => request('/v1/enterprise/rbac'),
};

// ║──── PROJECT TEMPLATES (P4-2)

export const templateAPI = {
  listTemplates: () => request('/v1/templates'),
  scaffoldProject: (id, body = {}) => request(`/v1/templates/${id}/scaffold`, { method: 'POST', body: JSON.stringify(body) }),
};

export default {
  voiceAPI,
  ragAPI,
  workflowAPI,
  automationAPI,
  collabAPI,
  pluginAPI,
  modelAPI,
  gitAPI,
  cronAPI,
  browserAgentAPI,
  agentTemplateAPI,
  codeAPI,
  agenticCodeAPI,
  lipsyncAPI,
  audioStudioAPI,
  keyframeAPI,
  syncAPI,
  enterpriseAPI,
  templateAPI,
};
