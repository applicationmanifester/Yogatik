/**
 * Desktop development tools: git, background processes, file watching.
 *
 * All three run in the Electron main process, scoped to the calling chat\'s
 * working folders. In the browser (and under the Tauri shell, which does not
 * implement these commands) they return an honest "desktop only" note.
 */

import { isDesktop, getWorkspaceCtx } from './localFs'

const DESKTOP_ONLY = {
  success: false,
  error: 'This tool runs only in the Yogatik desktop app (Electron build).',
}

function ok(extra) { return { success: true, ...extra } }
function fail(e) { return { success: false, error: typeof e === 'string' ? e : (e?.message || String(e)) } }

// `ctx` is the chat that issued the call, threaded down from executeTool. It
// must be explicit: two chats stream concurrently, and the ambient slot holds
// whichever entered last — so reading it here started chat A's dev server, and
// read chat A's git status, inside chat B's folder.
async function invoke(cmd, args, ctx) {
  const core = window.__TAURI__?.core
  if (!core?.invoke) throw new Error('Desktop bridge unavailable')
  return core.invoke(cmd, { ...(args || {}), ctx: getWorkspaceCtx(ctx) })
}

async function guard(fn) {
  if (!isDesktop()) return DESKTOP_ONLY
  try { return await fn() } catch (e) { return fail(e) }
}

// ── git ─────────────────────────────────────────────────────────────────────

export const gitStatusTool = {
  schema: {
    description:
      'Show git status for this chat’s working folder: current branch, and which files are ' +
      'staged, modified or untracked. Use it before editing to see what has already changed, ' +
      'and after editing to confirm what you touched. Read-only. Desktop app only.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  async execute(_args = {}, opts = {}) {
    return guard(async () => {
      const r = await invoke('git_status', {}, opts?.ctx)
      return r?.success ? ok({ tool: 'git_status', ...r }) : fail(r?.error || 'git status failed')
    })
  },
}

export const gitLogTool = {
  schema: {
    description: 'Show recent git commits (hash, author, date, subject) for this chat’s working folder. Read-only. Desktop app only.',
    parameters: {
      type: 'object',
      properties: { limit: { type: 'number', description: 'How many commits (default 20, max 200).' } },
      required: [],
    },
  },
  async execute({ limit = 20 } = {}, opts = {}) {
    return guard(async () => {
      const r = await invoke('git_log', { limit }, opts?.ctx)
      return r?.success ? ok({ tool: 'git_log', ...r }) : fail(r?.error || 'git log failed')
    })
  },
}

export const gitDiffTool = {
  schema: {
    description:
      'Show the git diff for this chat’s working folder — what has actually changed, line by line. ' +
      'Read-only. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        staged: { type: 'boolean', description: 'Diff staged changes instead of unstaged (default false).' },
        path: { type: 'string', description: 'Optional single file to diff.' },
      },
      required: [],
    },
  },
  async execute({ staged = false, path } = {}, opts = {}) {
    return guard(async () => {
      const r = await invoke('git_diff', { staged, path }, opts?.ctx)
      return r?.success ? ok({ tool: 'git_diff', diff: r.diff || '(no changes)' }) : fail(r?.error || 'git diff failed')
    })
  },
}


// ── git worktree (parallel agent isolation) ──────────────────────────────────
export const gitWorktreeListTool = {
  schema: {
    description:
      'List all git worktrees for this chat\'s working folder. Use to see existing isolated workspaces. Read-only. Desktop app only.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  async execute(_args = {}, opts = {}) {
    return guard(async () => {
      const r = await invoke('git_worktree_list', {}, opts?.ctx)
      return r?.success ? ok({ tool: 'git_worktree_list', ...r }) : fail(r?.error || 'git worktree list failed')
    })
  },
}

export const gitWorktreeAddTool = {
  schema: {
    description:
      'Create a new git worktree at the given path, optionally creating a new branch. ' +
      'Each worktree is an isolated checkout — perfect for parallel agent tasks. ' +
      'The worktree path should be outside the main repo (e.g., ../repo-worktree-feature). Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path for the new worktree (relative to repo root or absolute).' },
        branch: { type: 'string', description: 'Branch to check out (or new branch name with createBranch).' },
        createBranch: { type: 'boolean', description: 'Create a new branch with this name (implies -b).' },
        detach: { type: 'boolean', description: 'Detach HEAD at current commit instead of checking out a branch.' },
      },
      required: ['path'],
    },
  },
  async execute({ path, branch, createBranch = false, detach = false } = {}, opts = {}) {
    if (!path) return fail('path is required')
    return guard(async () => {
      const r = await invoke('git_worktree_add', { path, branch, createBranch, detach }, opts?.ctx)
      return r?.success ? ok({ tool: 'git_worktree_add', ...r }) : fail(r?.error || 'git worktree add failed')
    })
  },
}

export const gitWorktreeRemoveTool = {
  schema: {
    description:
      'Remove a git worktree. Use --force if the worktree has uncommitted changes. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path of the worktree to remove.' },
        force: { type: 'boolean', description: 'Force removal even with uncommitted changes.' },
      },
      required: ['path'],
    },
  },
  async execute({ path, force = false } = {}, opts = {}) {
    if (!path) return fail('path is required')
    return guard(async () => {
      const r = await invoke('git_worktree_remove', { path, force }, opts?.ctx)
      return r?.success ? ok({ tool: 'git_worktree_remove', ...r }) : fail(r?.error || 'git worktree remove failed')
    })
  },
}

export const gitWorktreePruneTool = {
  schema: {
    description: 'Prune stale worktree administrative files. Desktop app only.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  async execute(_args = {}, opts = {}) {
    return guard(async () => {
      const r = await invoke('git_worktree_prune', {}, opts?.ctx)
      return r?.success ? ok({ tool: 'git_worktree_prune', ...r }) : fail(r?.error || 'git worktree prune failed')
    })
  },
}

// ── background processes ────────────────────────────────────────────────────



export const procStartTool = {
  schema: {
    description:
      'Start a LONG-RUNNING command in the background (dev server, watch-mode tests, a build that ' +
      'streams output) and return immediately with a process id. Use terminal_run instead for ' +
      'commands that finish quickly. Read the output later with proc_output. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'The command line to run.' },
        cwd: { type: 'string', description: 'Optional working directory inside this chat’s folders.' },
      },
      required: ['command'],
    },
  },
  async execute({ command, cwd } = {}, opts = {}) {
    if (!command) return fail('command is required')
    return guard(async () => {
      const r = await invoke('proc_start', { command, cwd }, opts?.ctx)
      return r?.success
        ? ok({ tool: 'proc_start', id: r.id, command: r.command, message: `Started ${r.id}. Read output with proc_output.` })
        : fail(r?.error || 'Could not start the process.')
    })
  },
}

export const procOutputTool = {
  schema: {
    description:
      'Read the output of a background process started with proc_start, and whether it is still ' +
      'running. Pass the cursor from a previous call to get only what is new. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Process id from proc_start.' },
        cursor: { type: 'number', description: 'Optional cursor from a previous proc_output call.' },
      },
      required: ['id'],
    },
  },
  async execute({ id, cursor } = {}, opts = {}) {
    if (!id) return fail('id is required')
    return guard(async () => {
      const r = await invoke('proc_output', { id, cursor }, opts?.ctx)
      return r?.success ? ok({ tool: 'proc_output', ...r }) : fail(r?.error || 'No such process.')
    })
  },
}

export const procStopTool = {
  schema: {
    description: 'Stop a background process started with proc_start. Desktop app only.',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Process id to stop.' } },
      required: ['id'],
    },
  },
  async execute({ id } = {}, opts = {}) {
    if (!id) return fail('id is required')
    return guard(async () => {
      const r = await invoke('proc_stop', { id }, opts?.ctx)
      return r?.success ? ok({ tool: 'proc_stop', id, message: `Stopped ${id}` }) : fail(r?.error || 'No such process.')
    })
  },
}

export const procListTool = {
  schema: {
    description: 'List the background processes running for this chat. Desktop app only.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  async execute(_args = {}, opts = {}) {
    return guard(async () => {
      const list = await invoke('proc_list', {}, opts?.ctx)
      return ok({ tool: 'proc_list', count: (list || []).length, processes: list || [] })
    })
  },
}

// ── file watching ───────────────────────────────────────────────────────────

export const watchTool = {
  schema: {
    description:
      'Watch this chat’s working folders for changes made outside the app, or read which files ' +
      'have changed since the last check. action: "start" | "changes" | "stop". Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', description: '"start", "changes" (default) or "stop".' },
      },
      required: [],
    },
  },
  async execute({ action = 'changes' } = {}, opts = {}) {
    return guard(async () => {
      const cmd = action === 'start' ? 'watch_start' : action === 'stop' ? 'watch_stop' : 'watch_changes'
      const r = await invoke(cmd, {}, opts?.ctx)
      return r?.success ? ok({ tool: 'watch', action, ...r }) : fail(r?.error || 'Watch failed.')
    })
  },
}

// ── hidden-ref turn checkpoints & repo project config (.yogatik/config.json) ─

export const gitCheckpointCaptureTool = {
  schema: {
    description: 'Capture a hidden Git ref snapshot of the workspace before or after edits without adding commits to user branches. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        turnId: { type: 'string', description: 'Unique turn or checkpoint identifier.' },
        label: { type: 'string', description: 'Short human-readable checkpoint description.' },
      },
      required: [],
    },
  },
  async execute({ turnId, label } = {}, opts = {}) {
    return guard(async () => {
      const r = await invoke('git_checkpoint_capture', { turnId, label }, opts?.ctx)
      return r?.success ? ok({ tool: 'git_checkpoint_capture', ...r }) : fail(r?.error || 'Checkpoint capture failed.')
    })
  },
}

export const gitCheckpointListTool = {
  schema: {
    description: 'List hidden Git turn checkpoints recorded for this workspace. Desktop app only.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  async execute(_args = {}, opts = {}) {
    return guard(async () => {
      const r = await invoke('git_checkpoint_list', {}, opts?.ctx)
      return r?.success ? ok({ tool: 'git_checkpoint_list', ...r }) : fail(r?.error || 'Failed to list checkpoints.')
    })
  },
}

export const gitCheckpointDiffTool = {
  schema: {
    description: 'Diff between two hidden turn checkpoint refs (turn-scoped diff without pull/rebase noise). Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        fromRef: { type: 'string', description: 'Starting checkpoint ref.' },
        toRef: { type: 'string', description: 'Ending checkpoint ref.' },
      },
      required: ['fromRef', 'toRef'],
    },
  },
  async execute({ fromRef, toRef } = {}, opts = {}) {
    if (!fromRef || !toRef) return fail('fromRef and toRef are required')
    return guard(async () => {
      const r = await invoke('git_checkpoint_diff', { fromRef, toRef }, opts?.ctx)
      return r?.success ? ok({ tool: 'git_checkpoint_diff', ...r }) : fail(r?.error || 'Checkpoint diff failed.')
    })
  },
}

export const gitProjectConfigTool = {
  schema: {
    description: 'Read .yogatik/config.json (or t3.json) project actions/scripts and discover nested repositories in the workspace. Desktop app only.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  async execute(_args = {}, opts = {}) {
    return guard(async () => {
      const r = await invoke('git_project_config', {}, opts?.ctx)
      return r?.success ? ok({ tool: 'git_project_config', ...r }) : fail(r?.error || 'Failed to inspect project config.')
    })
  },
}
