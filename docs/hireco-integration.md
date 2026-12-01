# Hireco ↔ Yogatik Integration Guide

This repository now includes full client-side, deep-link, and MCP integration with **Hireco** (`https://hireco-jobs.web.app/`).

---

## 1. Built-in Yogatik Tool (`hireco_jobs`)

Located in `frontend/src/tools/hireco.js` and registered in `frontend/src/tools/index.js`:

- **`search`**: Filter 30,000+ live Hireco jobs by `query`, `skills`, `location`, `work_mode`, `category`, `source`, `salary_disclosed`, and `posted_within_days`.
- **`match`**: Rank Hireco jobs against a candidate's `skills` array with `match_percent`, `matched_skills`, and `missing_skills`.
- **`get`**: Fetch full job description and ATS apply URL for a `job_id`.
- **`stats`**: View live dataset breakdowns (work modes, top categories, top sources, top companies).
- **`track`**: Save/update application status (`Bookmarked`, `Applied`, `Interviewing`, `Offer`, `Rejected`) locally or sync to your Hireco backend when `hireco_api_url` + `hireco_api_key` are set in Yogatik settings.

---

## 2. Standalone stdio MCP Server (`scripts/hireco-mcp-server.mjs`)

You can also run Hireco as a standard stdio MCP server in Yogatik's MCP settings (or any MCP-compatible client):

```json
{
  "command": "node",
  "args": ["scripts/hireco-mcp-server.mjs"],
  "env": {
    "HIRECO_API_URL": "https://your-region-your-project.cloudfunctions.net/api",
    "HIRECO_API_KEY": "your-personal-api-key"
  }
}
```

---

## 3. Deep Link: "Open in Yogatik" from Hireco Job Cards

Yogatik handles `yogatik://hireco?...` in `frontend/src/App.jsx` (via `frontend/electron/deepLink.cjs`).

Add an **"Open in Yogatik"** button to your Hireco job card component:

```html
<a
  href="yogatik://hireco?jobId={{job.id}}&intent=tailor"
  class="hireco-yogatik-btn"
>
  Tailor &amp; Apply in Yogatik
</a>
```

Supported query parameters:
- `jobId` — Hireco job ID (loads `hireco_jobs` with `action: "get"`).
- `intent` — `"tailor"` (default: evaluate fit, tailor resume, draft cover letter) or `"apply"` (prepare & submit application + update tracker).
- `query` — fallback search query if `jobId` is omitted.

---

## 4. Hireco Backend API Contract (Drop-in for Your Hireco Repo)

To enable remote server-filtered search and persistent `/tracker` sync, expose these endpoints in your Hireco Firebase Functions / backend:

```js
// Example Firebase Function (Express) for your Hireco repo
app.get('/jobs', async (req, res) => {
  // Filter jobs by req.query: q, location, work_mode, category, source, salary_disclosed, limit
  res.json({ jobs: filteredJobs, total: totalCount })
})

app.get('/tracker', requireApiKey, async (req, res) => {
  // Return user's tracked jobs from Firestore/Supabase for req.user.uid
  res.json(entries)
})

app.post('/tracker', requireApiKey, async (req, res) => {
  const { job_id, status, notes } = req.body
  // Upsert { job_id, status, notes, updated_at } for req.user.uid
  res.json(savedEntry)
})
```

Then configure `hireco_api_url` and `hireco_api_key` in Yogatik settings (`app_settings`).

---

## 5. Automated Daily Job Digest (Yogatik Scheduler)

Use Yogatik's `scheduler` tool in Desktop mode to run a daily matching digest:

> *"Schedule a daily job at 9:00 AM named 'Hireco Daily Digest' that runs `hireco_jobs` with `action: 'match'`, `posted_within_days: 1`, `work_mode: 'remote'`, and my target skills, then summarizes the top 5 matches."*
