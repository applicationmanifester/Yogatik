import { describe, it, expect, beforeEach, vi } from 'vitest'

const mockSettings = new Map()

vi.mock('./http', () => ({
  proxyJson: vi.fn(),
}))

vi.mock('../db', () => ({
  getSetting: vi.fn(async (key) => mockSettings.get(key)),
  setSetting: vi.fn(async (key, val) => { mockSettings.set(key, val) }),
}))

import { proxyJson } from './http'
import { hirecoTool, clearHirecoCache, normalizeSkills, scoreJobMatch } from './hireco'

const SAMPLE_JOBS = [
  {
    id: 'job-1',
    title: 'Senior React Engineer',
    company: 'Acme AI',
    location: 'Remote - Worldwide',
    work_mode: 'Remote',
    job_type: 'Full-time',
    category: 'Engineering',
    salary: '$160,000 - $190,000',
    skills: ['React', 'TypeScript', 'Node.js'],
    source: 'Greenhouse',
    posted_date: new Date().toISOString(),
    url: 'https://boards.greenhouse.io/acme/jobs/1',
    description: '<p>Build modern React and TypeScript interfaces for AI workflows.</p>',
  },
  {
    id: 'job-2',
    title: 'Backend Python Engineer',
    company: 'DataFlow',
    location: 'London, UK',
    work_mode: 'Hybrid',
    job_type: 'Full-time',
    category: 'Engineering',
    salary: '',
    skills: ['Python', 'FastAPI', 'PostgreSQL'],
    source: 'Lever',
    posted_date: '2025-01-01T00:00:00Z',
    url: 'https://jobs.lever.co/dataflow/2',
    description: 'Scale distributed Python APIs and Postgres pipelines.',
  },
  {
    id: 'job-3',
    title: 'Product Designer',
    company: 'PixelCraft',
    location: 'United States',
    work_mode: 'Remote',
    job_type: 'Contract',
    category: 'Design',
    salary: '$120/hr',
    skills: ['Figma', 'Design Systems'],
    source: 'RemoteOK',
    posted_date: new Date().toISOString(),
    url: 'https://remoteok.com/3',
    description: 'Lead product design and design systems.',
  },
]

describe('hirecoTool', () => {
  beforeEach(() => {
    clearHirecoCache()
    mockSettings.clear()
    vi.clearAllMocks()
    proxyJson.mockResolvedValue({ jobs: SAMPLE_JOBS, total: SAMPLE_JOBS.length })
  })

  it('normalizes comma-separated and array skills', () => {
    expect(normalizeSkills('React, TypeScript , react')).toEqual(['react', 'typescript'])
    expect(normalizeSkills(['Python', ' python ', ''])).toEqual(['python'])
  })

  it('scores job match accurately', () => {
    const score = scoreJobMatch(SAMPLE_JOBS[0], ['react', 'typescript', 'graphql'], 'React')
    expect(score.matched_skills).toEqual(['react', 'typescript'])
    expect(score.missing_skills).toEqual(['graphql'])
    expect(score.match_percent).toBeGreaterThan(60)
  })

  it('searches and filters jobs from Hireco dataset', async () => {
    const res = await hirecoTool.execute({
      action: 'search',
      work_mode: 'remote',
      salary_disclosed: true,
      query: 'React',
    })
    expect(res.success).toBe(true)
    expect(res.total_matches).toBe(1)
    expect(res.jobs[0].id).toBe('job-1')
    expect(res.jobs[0].hireco_url).toBe('https://hireco-jobs.web.app/?job=job-1')
  })

  it('returns full job details for a valid job_id', async () => {
    const res = await hirecoTool.execute({ action: 'get', job_id: 'job-2' })
    expect(res.success).toBe(true)
    expect(res.job.company).toBe('DataFlow')
    expect(res.job.description).toContain('Postgres pipelines')
  })

  it('returns an error when job_id is missing or not found', async () => {
    const missing = await hirecoTool.execute({ action: 'get' })
    expect(missing.success).toBe(false)

    const notFound = await hirecoTool.execute({ action: 'get', job_id: 'nonexistent' })
    expect(notFound.success).toBe(false)
  })

  it('ranks jobs by skill match for action "match"', async () => {
    const res = await hirecoTool.execute({
      action: 'match',
      skills: ['Python', 'PostgreSQL'],
    })
    expect(res.success).toBe(true)
    expect(res.jobs[0].id).toBe('job-2')
    expect(res.jobs[0].match_percent).toBe(100)
  })

  it('computes dataset stats', async () => {
    const res = await hirecoTool.execute({ action: 'stats' })
    expect(res.success).toBe(true)
    expect(res.total_jobs).toBe(3)
    expect(res.salary_disclosed_count).toBe(2)
    expect(res.work_modes.Remote).toBe(2)
  })

  it('tracks applications locally and lists them when no job_id is given', async () => {
    const saved = await hirecoTool.execute({
      action: 'track',
      job_id: 'job-1',
      status: 'Applied',
      notes: 'Submitted via Greenhouse',
    })
    expect(saved.success).toBe(true)
    expect(saved.synced).toBe('local')
    expect(saved.entry.status).toBe('Applied')

    const list = await hirecoTool.execute({ action: 'track' })
    expect(list.success).toBe(true)
    expect(list.entries).toHaveLength(1)
    expect(list.entries[0].job_id).toBe('job-1')
  })

  it('rejects invalid tracker statuses', async () => {
    const bad = await hirecoTool.execute({
      action: 'track',
      job_id: 'job-1',
      status: 'InvalidStatus',
    })
    expect(bad.success).toBe(false)
  })
})
