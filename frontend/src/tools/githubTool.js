/**
 * GitHub API tool — create issues, PRs, comments, list repos, get file contents.
 * Requires GITHUB_TOKEN env var (Personal Access Token with repo scope).
 */
import { Octokit } from '@octokit/rest';

const clients = new Map();

function toBase64Utf8(value) {
  const bytes = new TextEncoder().encode(String(value));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function getClient(ctx) {
  const token = ctx?.githubToken || globalThis.process?.env?.GITHUB_TOKEN;
  if (!token) {
    throw new Error('GITHUB_TOKEN not configured — set GITHUB_TOKEN env var or pass githubToken in context');
  }
  if (!clients.has(token)) {
    clients.set(token, new Octokit({ auth: token }));
  }
  return clients.get(token);
}

export const githubTool = {
  schema: {
    type: 'function',
    function: {
      name: 'github_api',
      description: 'GitHub REST API operations: create issue, create PR, add comment, list repos, get contents, create file, list issues.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'GitHub action: create_issue | create_pr | add_comment | list_repos | get_contents | create_file | list_issues | list_pulls' },
          owner: { type: 'string', description: 'Repository owner (user or org)' },
          repo: { type: 'string', description: 'Repository name' },
          title: { type: 'string', description: 'Issue/PR title' },
          body: { type: 'string', description: 'Issue/PR/comment/file content' },
          head: { type: 'string', description: 'Source branch for PR' },
          base: { type: 'string', description: 'Target branch for PR', default: 'main' },
          path: { type: 'string', description: 'File path in repo (for get_contents/create_file)' },
          branch: { type: 'string', description: 'Branch name (for create_file/get_contents)', default: 'main' },
          message: { type: 'string', description: 'Commit message (for create_file)', default: 'Update file via AI agent' },
          state: { type: 'string', description: 'Issue/PR state filter (open/closed/all)', default: 'open' },
          perPage: { type: 'number', description: 'Results per page', default: 30 },
        },
        required: ['action'],
      },
    },
  },
  execute: async ({ action, owner, repo, title, body, head, base = 'main', path, branch = 'main', message = 'Update file via AI agent', state = 'open', perPage = 30 }, ctx) => {
    const octokit = getClient(ctx);

    switch (action) {
      case 'create_issue': {
        if (!owner || !repo || !title) throw new Error('owner, repo, title required for create_issue');
        const res = await octokit.issues.create({ owner, repo, title, body });
        return { success: true, number: res.data.number, url: res.data.html_url };
      }
      case 'create_pr': {
        if (!owner || !repo || !title || !head) throw new Error('owner, repo, title, head required for create_pr');
        const res = await octokit.pulls.create({ owner, repo, title, head, base, body });
        return { success: true, number: res.data.number, url: res.data.html_url };
      }
      case 'add_comment': {
        if (!owner || !repo || !body) throw new Error('owner, repo, body required for add_comment');
        // body could be issue number or PR number; use issue_number
        const issueNumber = parseInt(body.split('|')[0], 10);
        const commentBody = body.split('|').slice(1).join('|').trim();
        const res = await octokit.issues.createComment({ owner, repo, issue_number: issueNumber, body: commentBody });
        return { success: true, commentId: res.data.id, url: res.data.html_url };
      }
      case 'list_repos': {
        const res = await octokit.repos.listForAuthenticatedUser({ per_page: perPage });
        return { success: true, repos: res.data.map(r => ({ name: r.name, fullName: r.full_name, private: r.private, url: r.html_url })) };
      }
      case 'get_contents': {
        if (!owner || !repo || !path) throw new Error('owner, repo, path required for get_contents');
        const res = await octokit.repos.getContent({ owner, repo, path, ref: branch });
        return { success: true, content: res.data.content, encoding: res.data.encoding, size: res.data.size };
      }
      case 'create_file': {
        if (!owner || !repo || !path || !body) throw new Error('owner, repo, path, body required for create_file');
        const res = await octokit.repos.createOrUpdateFileContents({ owner, repo, path, message, content: toBase64Utf8(body), branch });
        return { success: true, commit: res.data.commit.sha, url: res.data.content.html_url };
      }
      case 'list_issues': {
        if (!owner || !repo) throw new Error('owner, repo required for list_issues');
        const res = await octokit.issues.listForRepo({ owner, repo, state, per_page: perPage });
        return { success: true, issues: res.data.map(i => ({ number: i.number, title: i.title, state: i.state, url: i.html_url })) };
      }
      case 'list_pulls': {
        if (!owner || !repo) throw new Error('owner, repo required for list_pulls');
        const res = await octokit.pulls.list({ owner, repo, state, per_page: perPage });
        return { success: true, pulls: res.data.map(p => ({ number: p.number, title: p.title, state: p.state, url: p.html_url })) };
      }
      default:
        throw new Error(`Unknown GitHub action: ${action}`);
    }
  },
};
