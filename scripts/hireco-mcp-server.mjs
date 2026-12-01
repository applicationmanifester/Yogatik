#!/usr/bin/env node
/**
 * Hireco stdio MCP Server (`scripts/hireco-mcp-server.mjs`)
 *
 * Zero-dependency MCP server speaking newline-delimited JSON-RPC 2.0 over stdio.
 * Connects Yogatik (or any MCP client) to Hireco (https://hireco-jobs.web.app/).
 *
 * Optional env vars:
 *   HIRECO_API_URL  - Custom Hireco API base URL (e.g. https://us-central1-...cloudfunctions.net/api)
 *   HIRECO_API_KEY  - Personal Hireco API key for authenticated /tracker sync
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'

const HIRECO_BASE_URL = 'https://hireco-jobs.web.app'
const HIRECO_JOBS_JSON_URL = `${HIRECO_BASE_URL}/data/jobs.json`
const CACHE_TTL_MS = 5 * 60 * 1000
const DEFAULT_LIMIT = 10
const MAX_LIMIT = 25
const TRACKER_FILE = path.join(os.homedir(), '.yogatik-hireco-tracker.json')
const VALID_STATUSES = new Set(['Bookmarked', 'Applied', 'Interviewing', 'Offer', 'Rejected'])

let cache = { jobs: null, fetchedAt: 0 }

function normalizeSkills(skills) {
  if (!skills) return []
  const list = Array.isArray(skills) ? skills : String(skills).split(',')
  return [...new Set(list.map(s => String(s || '').trim().toLowerCase()).filter(Boolean))]
}

function extractJobSkills(job) {
  if (Array.isArray(job?.skills)) return job.skills.map(s => String(s).trim()).filter(Boolean)
  if (typeof job?.skills === 'string') return job.skills.split(',').map(s => s.trim()).filter(Boolean)
  return []
}

function stripHtml(text = '') {
  return String(text || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
}

function clampLimit(limit) {
  const n = Number(limit)
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_LIMIT
  return Math.min(Math.floor(n), MAX_LIMIT)
}

function summarizeJob(job, extra = {}) {
  const clean = stripHtml(job.description || '')
  return {
    id: job.id,
    title: job.title,
    company: job.company,
    location: job.location,
    work_mode: job.work_mode || undefined,
    job_type: job.job_type || undefined,
    category: job.category || undefined,
    salary: job.salary || undefined,
    skills: extractJobSkills(job),
    source: job.source || undefined,
    posted_date: job.posted_date || job.first_seen || undefined,
    url: job.url || undefined,
    hireco_url: `${HIRECO_BASE_URL}/?job=${encodeURIComponent(job.id)}`,
    snippet: clean ? (clean.length > 220 ? `${clean.slice(0, 220)}...` : clean) : undefined,
    ...extra,
  }
}

function scoreMatch(job, userSkills, query = '') {
  const jobSkills = extractJobSkills(job).map(s => s.toLowerCase())
  const haystack = `${job.title || ''} ${job.company || ''} ${job.category || ''} ${job.description || ''}`.toLowerCase()
  const matched_skills = []
  const missing_skills = []

  for (const skill of userSkills) {
    const hit = jobSkills.some(js => js === skill || js.includes(skill) || skill.includes(js)) || haystack.includes(skill)
    if (hit) matched_skills.push(skill)
    else missing_skills.push(skill)
  }

  let score = userSkills.length > 0 ? Math.round((matched_skills.length / userSkills.length) * 100) : 0
  if (query) {
    const q = query.toLowerCase().trim()
    if (String(job.title || '').toLowerCase().includes(q)) score += 15
    else if (haystack.includes(q)) score += 5
  }
  return { match_percent: Math.min(100, score), matched_skills, missing_skills }
}

function filterJobs(jobs, { query, location, work_mode, category, source, salary_disclosed, posted_within_days } = {}) {
  const q = String(query || '').trim().toLowerCase()
  const loc = String(location || '').trim().toLowerCase()
  const mode = String(work_mode || '').trim().toLowerCase()
  const cat = String(category || '').trim().toLowerCase()
  const src = String(source || '').trim().toLowerCase()
  const days = Number(posted_within_days)
  const cutoff = Number.isFinite(days) && days > 0 ? Date.now() - days * 86400000 : null

  return jobs.filter(job => {
    if (q) {
      const blob = `${job.title || ''} ${job.company || ''} ${job.category || ''} ${extractJobSkills(job).join(' ')} ${job.description || ''}`.toLowerCase()
      if (!blob.includes(q)) return false
    }
    if (loc && !String(job.location || '').toLowerCase().includes(loc)) return false
    if (mode && !String(job.work_mode || '').toLowerCase().includes(mode)) return false
    if (cat && !String(job.category || '').toLowerCase().includes(cat)) return false
    if (src && !String(job.source || '').toLowerCase().includes(src)) return false
    if (salary_disclosed && !String(job.salary || '').trim()) return false
    if (cutoff !== null) {
      const ts = Date.parse(job.posted_date || job.first_seen || job.last_seen || '')
      if (!Number.isFinite(ts) || ts < cutoff) return false
    }
    return true
  })
}

async function loadJobs(force = false) {
  if (!force && cache.jobs && Date.now() - cache.fetchedAt < CACHE_TTL_MS) return cache.jobs
  const resp = await fetch(HIRECO_JOBS_JSON_URL)
  if (!resp.ok) throw new Error(`Hireco fetch failed (${resp.status})`)
  const data = await resp.json()
  const jobs = Array.isArray(data) ? data : (Array.isArray(data?.jobs) ? data.jobs : [])
  cache = { jobs, fetchedAt: Date.now() }
  return jobs
}

function readLocalTracker() {
  try {
    const raw = fs.readFileSync(TRACKER_FILE, 'utf8')
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function writeLocalTracker(entries) {
  fs.writeFileSync(TRACKER_FILE, JSON.stringify(entries, null, 2))
}

export const TOOLS = [
  {
    name: 'hireco_search_jobs',
    description: 'Search and filter 30,000+ live tech jobs on Hireco.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        skills: { type: 'array', items: { type: 'string' } },
        location: { type: 'string' },
        work_mode: { type: 'string' },
        category: { type: 'string' },
        source: { type: 'string' },
        salary_disclosed: { type: 'boolean' },
        posted_within_days: { type: 'number' },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'hireco_get_job',
    description: 'Get full job description and apply URL for a Hireco job_id.',
    inputSchema: {
      type: 'object',
      properties: { job_id: { type: 'string' } },
      required: ['job_id'],
    },
  },
  {
    name: 'hireco_match_jobs',
    description: 'Rank Hireco jobs by skill overlap against candidate skills.',
    inputSchema: {
      type: 'object',
      properties: {
        skills: { type: 'array', items: { type: 'string' } },
        query: { type: 'string' },
        location: { type: 'string' },
        work_mode: { type: 'string' },
        limit: { type: 'number' },
      },
      required: ['skills'],
    },
  },
  {
    name: 'hireco_stats',
    description: 'Get live Hireco dataset statistics (total jobs, categories, sources, work modes).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'hireco_track_job',
    description: 'Track or list job application statuses (Bookmarked, Applied, Interviewing, Offer, Rejected).',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'string' },
        status: { type: 'string', enum: [...VALID_STATUSES] },
        notes: { type: 'string' },
      },
    },
  },
]

export async function handleToolCall(name, args = {}) {
  const apiUrl = String(process.env.HIRECO_API_URL || '').trim().replace(/\/+$/, '')
  const apiKey = String(process.env.HIRECO_API_KEY || '').trim()

  if (name === 'hireco_track_job') {
    const jobId = String(args.job_id || '').trim()
    const status = String(args.status || 'Bookmarked').trim()
    if (!VALID_STATUSES.has(status)) {
      throw new Error(`Invalid status "${status}".`)
    }
    if (apiUrl && apiKey) {
      const resp = await fetch(`${apiUrl}/tracker`, {
        method: jobId ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: jobId ? JSON.stringify({ job_id: jobId, status, notes: args.notes || '' }) : undefined,
      })
      if (!resp.ok) throw new Error(`Hireco API returned ${resp.status}`)
      return await resp.json()
    }
    const existing = readLocalTracker()
    if (!jobId) return { synced: 'local', entries: existing }
    const entry = {
      job_id: jobId,
      status,
      notes: String(args.notes || '').trim(),
      hireco_url: `${HIRECO_BASE_URL}/?job=${encodeURIComponent(jobId)}`,
      updated_at: new Date().toISOString(),
    }
    writeLocalTracker([entry, ...existing.filter(e => e.job_id !== jobId)])
    return { synced: 'local', entry }
  }

  const jobs = await loadJobs()

  if (name === 'hireco_stats') {
    const byCategory = {}
    const byWorkMode = {}
    let salaryCount = 0
    for (const j of jobs) {
      byCategory[j.category || 'Uncategorized'] = (byCategory[j.category || 'Uncategorized'] || 0) + 1
      byWorkMode[j.work_mode || 'Unspecified'] = (byWorkMode[j.work_mode || 'Unspecified'] || 0) + 1
      if (String(j.salary || '').trim()) salaryCount += 1
    }
    return { total_jobs: jobs.length, salary_disclosed_count: salaryCount, work_modes: byWorkMode, by_category: byCategory }
  }

  if (name === 'hireco_get_job') {
    const id = String(args.job_id || '').trim()
    const job = jobs.find(j => String(j.id) === id)
    if (!job) throw new Error(`No Hireco job found with id "${id}".`)
    return { ...summarizeJob(job), description: stripHtml(job.description || '') }
  }

  const limit = clampLimit(args.limit)
  const filtered = filterJobs(jobs, args)
  const skills = normalizeSkills(args.skills)

  if (name === 'hireco_match_jobs') {
    if (skills.length === 0) throw new Error('skills is required for hireco_match_jobs.')
    const ranked = filtered
      .map(j => ({ j, m: scoreMatch(j, skills, args.query) }))
      .filter(x => x.m.match_percent > 0)
      .sort((a, b) => b.m.match_percent - a.m.match_percent)
      .slice(0, limit)
      .map(({ j, m }) => summarizeJob(j, m))
    return { total_candidates: filtered.length, returned: ranked.length, jobs: ranked }
  }

  if (name === 'hireco_search_jobs') {
    const results = (skills.length > 0
      ? filtered
          .map(j => ({ j, m: scoreMatch(j, skills, args.query) }))
          .sort((a, b) => b.m.match_percent - a.m.match_percent)
          .slice(0, limit)
          .map(({ j, m }) => summarizeJob(j, m))
      : filtered.slice(0, limit).map(j => summarizeJob(j)))
    return { total_dataset: jobs.length, total_matches: filtered.length, returned: results.length, jobs: results }
  }

  throw new Error(`Unknown tool: ${name}`)
}

export async function handleRpcMessage(msg) {
  const { id, method, params } = msg || {}
  if (!method) return null

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'hireco-mcp-server', version: '1.0.0' },
      },
    }
  }
  if (method === 'notifications/initialized') return null
  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: TOOLS } }
  }
  if (method === 'tools/call') {
    try {
      const data = await handleToolCall(params?.name, params?.arguments || {})
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] },
      }
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: { isError: true, content: [{ type: 'text', text: err?.message || String(err) }] },
      }
    }
  }
  if (id !== undefined) {
    return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } }
  }
  return null
}

// Only start stdio loop when executed directly as a CLI/MCP process
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('hireco-mcp-server.mjs')) {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  rl.on('line', async (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    try {
      const msg = JSON.parse(trimmed)
      const reply = await handleRpcMessage(msg)
      if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`)
    } catch {
      // Ignore malformed JSON frames
    }
  })
}
