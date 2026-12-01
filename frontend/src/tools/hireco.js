/**
 * Hireco Integration Tool (`hireco_jobs`)
 *
 * Connects Yogatik directly to Hireco (https://hireco-jobs.web.app/) for:
 * - Live job search & filtering across 30,000+ aggregated roles
 * - Resume/skill-based job matching & ranking
 * - Full job details & ATS apply links
 * - Dataset & market statistics
 * - Application tracking (syncs to custom Hireco API if configured, or local tracker)
 */

import { proxyJson } from './http'
import { getSetting, setSetting } from '../db'

export const HIRECO_BASE_URL = 'https://hireco-jobs.web.app'
export const HIRECO_JOBS_JSON_URL = `${HIRECO_BASE_URL}/data/jobs.json`

const CACHE_TTL_MS = 5 * 60 * 1000
const DEFAULT_LIMIT = 10
const MAX_LIMIT = 25
const TRACKER_SETTING_KEY = 'hireco_tracker'
const VALID_TRACKER_STATUSES = new Set(['Bookmarked', 'Applied', 'Interviewing', 'Offer', 'Rejected'])

let jobsCache = { data: null, fetchedAt: 0 }

/** Clear the in-memory Hireco jobs cache (useful for force-refresh or tests). */
export function clearHirecoCache() {
  jobsCache = { data: null, fetchedAt: 0 }
}

/** Normalize skills input (array or comma-separated string) into lowercase tokens. */
export function normalizeSkills(skills) {
  if (!skills) return []
  const list = Array.isArray(skills) ? skills : String(skills).split(',')
  return [...new Set(list.map(s => String(s || '').trim().toLowerCase()).filter(Boolean))]
}

/** Normalize a job's skills field into a string array. */
function extractJobSkills(job) {
  if (Array.isArray(job?.skills)) return job.skills.map(s => String(s).trim()).filter(Boolean)
  if (typeof job?.skills === 'string') {
    return job.skills.split(',').map(s => s.trim()).filter(Boolean)
  }
  return []
}

function clampLimit(limit) {
  const n = Number(limit)
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_LIMIT
  return Math.min(Math.floor(n), MAX_LIMIT)
}

function stripHtml(text = '') {
  return String(text || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function buildJobSummary(job, extra = {}) {
  const cleanDesc = stripHtml(job.description || '')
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
    snippet: cleanDesc ? (cleanDesc.length > 220 ? `${cleanDesc.slice(0, 220)}...` : cleanDesc) : undefined,
    ...extra,
  }
}

/** Score a job against normalized user skills and optional search query. */
export function scoreJobMatch(job, userSkills = [], query = '') {
  const jobSkillsLower = extractJobSkills(job).map(s => s.toLowerCase())
  const haystack = `${job.title || ''} ${job.company || ''} ${job.category || ''} ${job.description || ''}`.toLowerCase()

  const matchedSkills = []
  const missingSkills = []

  for (const skill of userSkills) {
    const inSkills = jobSkillsLower.some(js => js === skill || js.includes(skill) || skill.includes(js))
    const inText = !inSkills && haystack.includes(skill)
    if (inSkills || inText) {
      matchedSkills.push(skill)
    } else {
      missingSkills.push(skill)
    }
  }

  let score = userSkills.length > 0 ? Math.round((matchedSkills.length / userSkills.length) * 100) : 0
  if (query) {
    const q = query.toLowerCase().trim()
    if (String(job.title || '').toLowerCase().includes(q)) score += 15
    else if (haystack.includes(q)) score += 5
  }

  return {
    match_percent: Math.min(100, score),
    matched_skills: matchedSkills,
    missing_skills: missingSkills,
  }
}

function filterJobs(jobs, { query, location, work_mode, category, source, salary_disclosed, posted_within_days } = {}) {
  const q = String(query || '').trim().toLowerCase()
  const loc = String(location || '').trim().toLowerCase()
  const mode = String(work_mode || '').trim().toLowerCase()
  const cat = String(category || '').trim().toLowerCase()
  const src = String(source || '').trim().toLowerCase()
  const maxAgeDays = Number(posted_within_days)
  const cutoffMs = Number.isFinite(maxAgeDays) && maxAgeDays > 0
    ? Date.now() - maxAgeDays * 24 * 60 * 60 * 1000
    : null

  return jobs.filter(job => {
    if (q) {
      const skillsText = extractJobSkills(job).join(' ')
      const blob = `${job.title || ''} ${job.company || ''} ${job.category || ''} ${skillsText} ${job.description || ''}`.toLowerCase()
      if (!blob.includes(q)) return false
    }
    if (loc && !String(job.location || '').toLowerCase().includes(loc)) return false
    if (mode && !String(job.work_mode || '').toLowerCase().includes(mode)) return false
    if (cat && !String(job.category || '').toLowerCase().includes(cat)) return false
    if (src && !String(job.source || '').toLowerCase().includes(src)) return false
    if (salary_disclosed && !String(job.salary || '').trim()) return false

    if (cutoffMs !== null) {
      const rawDate = job.posted_date || job.first_seen || job.last_seen
      const ts = rawDate ? Date.parse(rawDate) : NaN
      if (!Number.isFinite(ts) || ts < cutoffMs) return false
    }
    return true
  })
}

async function getHirecoConfig() {
  const apiUrl = String((await getSetting('hireco_api_url')) || '').trim().replace(/\/+$/, '')
  const apiKey = String((await getSetting('hireco_api_key')) || '').trim()
  return { apiUrl, apiKey }
}

async function fetchHirecoApi(path, { method = 'GET', body, apiUrl, apiKey } = {}) {
  const headers = { 'Content-Type': 'application/json' }
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`
  const resp = await fetch(`${apiUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  if (!resp.ok) throw new Error(`Hireco API returned ${resp.status}`)
  return resp.json()
}

async function loadAllJobs({ forceRefresh = false } = {}) {
  if (!forceRefresh && jobsCache.data && Date.now() - jobsCache.fetchedAt < CACHE_TTL_MS) {
    return jobsCache.data
  }
  const payload = await proxyJson(HIRECO_JOBS_JSON_URL)
  const jobs = Array.isArray(payload) ? payload : (Array.isArray(payload?.jobs) ? payload.jobs : [])
  jobsCache = { data: jobs, fetchedAt: Date.now() }
  return jobs
}

function computeStats(jobs) {
  const byCategory = {}
  const bySource = {}
  const byWorkMode = {}
  const byCompany = {}
  let salaryCount = 0

  for (const job of jobs) {
    const cat = job.category || 'Uncategorized'
    const src = job.source || 'Unknown'
    const mode = job.work_mode || 'Unspecified'
    const comp = job.company || 'Unknown'
    byCategory[cat] = (byCategory[cat] || 0) + 1
    bySource[src] = (bySource[src] || 0) + 1
    byWorkMode[mode] = (byWorkMode[mode] || 0) + 1
    byCompany[comp] = (byCompany[comp] || 0) + 1
    if (String(job.salary || '').trim()) salaryCount += 1
  }

  const topEntries = (obj, n = 10) =>
    Object.entries(obj)
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
      .map(([name, count]) => ({ name, count }))

  return {
    total_jobs: jobs.length,
    salary_disclosed_count: salaryCount,
    work_modes: byWorkMode,
    top_categories: topEntries(byCategory, 10),
    top_sources: topEntries(bySource, 10),
    top_companies: topEntries(byCompany, 10),
  }
}

async function handleTrack({ job_id, status = 'Bookmarked', notes = '' } = {}) {
  const cleanId = String(job_id || '').trim()
  const cleanStatus = String(status || 'Bookmarked').trim()

  if (!VALID_TRACKER_STATUSES.has(cleanStatus)) {
    return {
      success: false,
      error: `Invalid status "${cleanStatus}". Use one of: ${[...VALID_TRACKER_STATUSES].join(', ')}.`,
    }
  }

  const { apiUrl, apiKey } = await getHirecoConfig()

  // If no job_id is given, list tracked entries
  if (!cleanId) {
    if (apiUrl && apiKey) {
      const remote = await fetchHirecoApi('/tracker', { apiUrl, apiKey })
      return { success: true, tool: 'hireco_jobs', action: 'track', synced: 'remote', entries: remote }
    }
    const local = (await getSetting(TRACKER_SETTING_KEY)) || []
    return { success: true, tool: 'hireco_jobs', action: 'track', synced: 'local', entries: local }
  }

  // Try remote Hireco API if configured
  if (apiUrl && apiKey) {
    const remote = await fetchHirecoApi('/tracker', {
      method: 'POST',
      body: { job_id: cleanId, status: cleanStatus, notes },
      apiUrl,
      apiKey,
    })
    return {
      success: true,
      tool: 'hireco_jobs',
      action: 'track',
      synced: 'remote',
      entry: remote,
    }
  }

  // Local Yogatik tracker fallback
  const existing = Array.isArray(await getSetting(TRACKER_SETTING_KEY))
    ? await getSetting(TRACKER_SETTING_KEY)
    : []
  const now = new Date().toISOString()
  const entry = {
    job_id: cleanId,
    status: cleanStatus,
    notes: String(notes || '').trim(),
    hireco_url: `${HIRECO_BASE_URL}/?job=${encodeURIComponent(cleanId)}`,
    updated_at: now,
  }
  const next = [entry, ...existing.filter(item => item.job_id !== cleanId)]
  await setSetting(TRACKER_SETTING_KEY, next)

  return {
    success: true,
    tool: 'hireco_jobs',
    action: 'track',
    synced: 'local',
    entry,
    tracker_url: `${HIRECO_BASE_URL}/tracker`,
    note: 'Saved in local Yogatik tracker. Set hireco_api_url and hireco_api_key in settings to sync directly with your Hireco backend.',
  }
}

export const hirecoTool = {
  schema: {
    name: 'hireco_jobs',
    description:
      'Search, match, inspect, and track tech jobs on Hireco (https://hireco-jobs.web.app/). ' +
      'Supports searching 30,000+ live job openings by keyword, skills, location, work mode (remote/hybrid/onsite), ' +
      'category, source, or salary; scoring resume/skill match percentage; fetching full job descriptions and apply URLs; ' +
      'viewing market stats; and tracking job applications (Bookmarked, Applied, Interviewing, Offer).',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['search', 'get', 'match', 'stats', 'track'],
          description:
            'Operation to perform: "search" (filter jobs), "get" (full details for job_id), ' +
            '"match" (rank jobs against user skills), "stats" (live dataset breakdown), or "track" (save/update application status). Defaults to "search".',
        },
        query: {
          type: 'string',
          description: 'Search keywords for job title, company, skills, or description (e.g. "Senior React Engineer").',
        },
        skills: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of candidate skills for matching/ranking (e.g. ["TypeScript", "React", "Node.js"]).',
        },
        location: {
          type: 'string',
          description: 'Location filter (e.g. "Remote", "United States", "India", "Europe").',
        },
        work_mode: {
          type: 'string',
          description: 'Work mode filter (e.g. "remote", "hybrid", "onsite").',
        },
        category: {
          type: 'string',
          description: 'Job category filter (e.g. "Engineering", "AI / ML", "Product", "Design").',
        },
        source: {
          type: 'string',
          description: 'Feed/ATS source filter (e.g. "Greenhouse", "Lever", "RemoteOK", "Remotive").',
        },
        salary_disclosed: {
          type: 'boolean',
          description: 'If true, only return jobs with a disclosed salary.',
        },
        posted_within_days: {
          type: 'number',
          description: 'Only include jobs posted or seen within the last N days.',
        },
        limit: {
          type: 'number',
          description: 'Maximum number of jobs to return (default 10, max 25).',
        },
        job_id: {
          type: 'string',
          description: 'Hireco job ID (required for "get", optional for "track" to update vs list).',
        },
        status: {
          type: 'string',
          enum: ['Bookmarked', 'Applied', 'Interviewing', 'Offer', 'Rejected'],
          description: 'Application status for "track" action.',
        },
        notes: {
          type: 'string',
          description: 'Optional notes for "track" action.',
        },
        force_refresh: {
          type: 'boolean',
          description: 'Bypass the 5-minute in-memory job cache and fetch fresh data from Hireco.',
        },
      },
    },
  },

  async execute(args = {}) {
    const action = String(args.action || 'search').toLowerCase()

    try {
      if (action === 'track') {
        return await handleTrack(args)
      }

      const { apiUrl, apiKey } = await getHirecoConfig()
      if (action === 'search' && apiUrl) {
        try {
          const qs = new URLSearchParams()
          if (args.query) qs.set('q', args.query)
          if (args.location) qs.set('location', args.location)
          if (args.work_mode) qs.set('work_mode', args.work_mode)
          if (args.category) qs.set('category', args.category)
          if (args.source) qs.set('source', args.source)
          if (args.salary_disclosed) qs.set('salary_disclosed', 'true')
          qs.set('limit', String(clampLimit(args.limit)))
          const remote = await fetchHirecoApi(`/jobs?${qs.toString()}`, { apiUrl, apiKey })
          const remoteJobs = Array.isArray(remote?.jobs) ? remote.jobs : (Array.isArray(remote) ? remote : [])
          return {
            success: true,
            tool: 'hireco_jobs',
            action: 'search',
            source: 'hireco_api',
            total_matches: remote?.total ?? remoteJobs.length,
            jobs: remoteJobs.map(j => buildJobSummary(j)),
          }
        } catch {
          // Fall back gracefully to public jobs.json if custom API is unreachable
        }
      }

      const allJobs = await loadAllJobs({ forceRefresh: Boolean(args.force_refresh) })

      if (action === 'stats') {
        return {
          success: true,
          tool: 'hireco_jobs',
          action: 'stats',
          ...computeStats(allJobs),
        }
      }

      if (action === 'get') {
        const id = String(args.job_id || '').trim()
        if (!id) {
          return { success: false, error: 'job_id is required for action "get".' }
        }
        const job = allJobs.find(j => String(j.id) === id)
        if (!job) {
          return { success: false, error: `No Hireco job found with id "${id}".` }
        }
        return {
          success: true,
          tool: 'hireco_jobs',
          action: 'get',
          job: {
            ...buildJobSummary(job),
            description: stripHtml(job.description || ''),
          },
        }
      }

      const limit = clampLimit(args.limit)
      const filtered = filterJobs(allJobs, args)
      const userSkills = normalizeSkills(args.skills)

      if (action === 'match') {
        if (userSkills.length === 0) {
          return { success: false, error: 'Please provide skills (array or comma-separated) for action "match".' }
        }
        const ranked = filtered
          .map(job => {
            const match = scoreJobMatch(job, userSkills, args.query)
            return { job, match }
          })
          .filter(item => item.match.match_percent > 0)
          .sort((a, b) => b.match.match_percent - a.match.match_percent)
          .slice(0, limit)
          .map(({ job, match }) => buildJobSummary(job, match))

        return {
          success: true,
          tool: 'hireco_jobs',
          action: 'match',
          skills_checked: userSkills,
          total_candidates: filtered.length,
          returned: ranked.length,
          jobs: ranked,
        }
      }

      // Default: "search"
      const results = (userSkills.length > 0
        ? filtered
            .map(job => ({ job, match: scoreJobMatch(job, userSkills, args.query) }))
            .sort((a, b) => b.match.match_percent - a.match.match_percent)
            .slice(0, limit)
            .map(({ job, match }) => buildJobSummary(job, match))
        : filtered.slice(0, limit).map(job => buildJobSummary(job)))

      return {
        success: true,
        tool: 'hireco_jobs',
        action: 'search',
        total_dataset: allJobs.length,
        total_matches: filtered.length,
        returned: results.length,
        jobs: results,
      }
    } catch (e) {
      return {
        success: false,
        tool: 'hireco_jobs',
        action,
        error: `Hireco request failed: ${e?.message || e}`,
      }
    }
  },
}
