/**
 * Yogatik — Git Integration (P1-5)
 * Diff viewer, commit, branch operations inside the app.
 * Shells out to the system `git` binary inside the workspace.
 */

import express from 'express';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { authenticateToken } from '../auth.js';

const router = express.Router();
const configuredGitRoots = process.env.YOGATIK_GIT_ROOTS
  ? process.env.YOGATIK_GIT_ROOTS.split(path.delimiter).map(root => path.resolve(root.trim())).filter(Boolean)
  : [path.resolve(process.cwd()), path.resolve(process.cwd(), '..')];

function resolveRepoDir(candidate) {
  if (candidate != null && typeof candidate !== 'string') {
    throw Object.assign(new Error('repoPath must be a string'), { statusCode: 400 });
  }
  const repoDir = path.resolve(candidate || configuredGitRoots[0]);
  let realRepoDir;
  try { realRepoDir = fs.realpathSync(repoDir); }
  catch { throw Object.assign(new Error('Repository path does not exist'), { statusCode: 400 }); }
  const allowed = configuredGitRoots.some(root => {
    try {
      const relative = path.relative(fs.realpathSync(root), realRepoDir);
      return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
    } catch { return false; }
  });
  if (!allowed) {
    throw Object.assign(new Error('Repository path is outside the configured Git roots'), { statusCode: 403 });
  }
  return realRepoDir;
}

function git(repoDir, ...args) {
  try {
    return execFileSync('git', args, { cwd: repoDir, encoding: 'utf-8', timeout: 30000, maxBuffer: 10 * 1024 * 1024 });
  } catch (err) {
    throw new Error(err.stderr || err.message || 'Git command failed');
  }
}

/**
 * GET /v1/git/status — Working tree status
 * Query: { repoPath }
 */
router.get('/status', authenticateToken, (_req, res) => {
  try {
    const repoPath = resolveRepoDir(_req.query.repoPath);
    const status = git(repoPath, 'status', '--porcelain');
    const branch = git(repoPath, 'branch', '--show-current').trim();
    res.json({ repoPath, branch, changedFiles: status.trim().split('\n').filter(Boolean).map(l => ({ raw: l })), isClean: status.trim() === '' });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

/**
 * POST /v1/git/commit — Commit staged changes
 * Body: { repoPath, message }
 */
router.post('/commit', authenticateToken, (_req, res) => {
  try {
    const { repoPath, message } = _req.body;
    if (typeof message !== 'string' || !message.trim()) return res.status(400).json({ error: 'Commit message is required' });
    if (message.length > 1000) return res.status(400).json({ error: 'Commit message is too long' });
    git(resolveRepoDir(repoPath), 'commit', '-m', message);
    res.json({ message: 'Committed successfully' });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

/**
 * POST /v1/git/add — Stage files
 * Body: { repoPath, files[] }
 */
router.post('/add', authenticateToken, (_req, res) => {
  try {
    const { repoPath, files = ['.'] } = _req.body;
    if (!Array.isArray(files) || files.length > 100 || files.some(file => typeof file !== 'string' || !file.trim())) {
      return res.status(400).json({ error: 'files must be an array of at most 100 non-empty paths' });
    }
    git(resolveRepoDir(repoPath), 'add', '--', ...files);
    res.json({ message: `Staged ${files.length} file(s)` });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

/**
 * GET /v1/git/log — Commit history
 * Query: { repoPath }
 */
router.get('/log', authenticateToken, (_req, res) => {
  try {
    const repoPath = resolveRepoDir(_req.query.repoPath);
    const log = git(repoPath, 'log', '--oneline', '-n', '20');
    res.json({ commits: log.trim().split('\n').filter(Boolean).map(l => l.split(/\s+(.+)/s)) });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

export default router;
