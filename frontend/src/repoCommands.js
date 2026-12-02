/**
 * Repo-defined commands — skills that live in the project instead of the
 * database.
 *
 * Skills and workflows were per-device Dexie rows, so a team convention could
 * not be versioned, diffed or shared by cloning. `.yogatik/commands/*.md` fixes
 * that: the file IS the command, exactly as CLAUDE.md-style guidance is the
 * project's instructions.
 *
 * Command files come from a repository, i.e. untrusted content. They are merged
 * as SKILLS (prompt text the user chooses to activate), never auto-executed,
 * and a stored skill with the same id always wins so a repo cannot silently
 * overwrite something the user edited.
 */

import { isDesktop, listRoots } from './tools/localFs'

const COMMANDS_DIR = '.yogatik/commands'
const SKILL_BUNDLE_DIRS = ['.yogatik/skills', '.claude/skills', 'skills']

function unwrapReadText(raw) {
  return typeof raw === 'string' ? raw : (raw?.content || '')
}

/** Minimal frontmatter reader — enough for name/description/tools, no YAML dep. */
function readFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  if (!m) return { meta: {}, body: text }
  const meta = {}
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line.trim())
    if (kv) meta[kv[1].toLowerCase()] = kv[2].trim()
  }
  return { meta, body: text.slice(m[0].length) }
}

export function parseCommandFile(filename, text) {
  const { meta, body } = readFrontmatter(String(text ?? ''))
  const system = body.trim()
  if (!system) return null

  const base = String(filename).replace(/\.md$/i, '')
  return {
    name: meta.name || base,
    description: meta.description || '',
    system,
    tools: meta.tools ? meta.tools.split(',').map(s => s.trim()).filter(Boolean) : [],
    file: filename,
  }
}

/** Stable id from root + filename, so the same file keeps its identity. */
export function commandToSkill(cmd, rootPath) {
  if (!cmd) return null
  let hash = 0
  const key = `${rootPath}|${cmd.file}`
  for (let i = 0; i < key.length; i++) hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0
  return {
    id: `repo:${cmd.file.replace(/\.md$/i, '')}:${(hash >>> 0).toString(36)}`,
    name: cmd.name,
    description: cmd.description,
    system: cmd.system,
    tools: cmd.tools,
    starters: [],
    fromRepo: true,
    source: rootPath,
  }
}

/** Stored skills win on id collision — never clobber a user's own edit. */
export function mergeRepoCommands(stored = [], repo = []) {
  const s = Array.isArray(stored) ? stored : []
  const r = Array.isArray(repo) ? repo : []
  const taken = new Set(s.map(x => x.id))
  return [...s, ...r.filter(x => x && !taken.has(x.id))]
}

/**
 * Parse a standard SKILL.md bundle directory (SKILL.md + optional references/,
 * schemas/, scripts/ metadata). Scripts are NEVER auto-executed.
 */
export function parseSkillBundle(dirName, skillMdText, { references = [], schemas = [], scripts = [] } = {}) {
  const parsed = parseCommandFile(`${dirName}.md`, skillMdText)
  if (!parsed) return null

  const extras = []
  if (references.length) {
    extras.push(`References: ${references.map(r => r.name || r).join(', ')}`)
  }
  if (schemas.length) {
    extras.push(`Schemas: ${schemas.map(s => s.name || s).join(', ')}`)
  }
  if (scripts.length) {
    extras.push(`Validators/Scripts (inspect before running): ${scripts.map(s => s.name || s).join(', ')}`)
  }

  const system = extras.length
    ? `${parsed.system}\n\n[Skill Bundle Assets]\n${extras.join('\n')}`
    : parsed.system

  return {
    ...parsed,
    system,
    file: `${dirName}/SKILL.md`,
    bundle: { references, schemas, scripts },
  }
}

async function listDirSafe(core, dirPath, ctx) {
  try {
    const entries = await core.invoke('fs_list', { path: dirPath, ctx })
    return Array.isArray(entries) ? entries : []
  } catch {
    return []
  }
}

/** Read `.yogatik/commands/*.md` and `SKILL.md` bundles from every folder bound to the active chat. */
export async function loadRepoCommands() {
  if (!isDesktop()) return []
  try {
    const core = window.__TAURI__?.core
    if (!core?.invoke) return []
    const { getWorkspaceCtx } = await import('./tools/localFs')
    const ctx = getWorkspaceCtx()

    const roots = await listRoots()
    const out = []
    for (const root of roots) {
      // 1. Flat .yogatik/commands/*.md
      const entries = await listDirSafe(core, `${root.path}/${COMMANDS_DIR}`, ctx)
      for (const e of entries) {
        if (e.is_dir || !/\.md$/i.test(e.name)) continue
        try {
          const text = unwrapReadText(await core.invoke('fs_read', { path: e.path, maxBytes: 40000, ctx }))
          const skill = commandToSkill(parseCommandFile(e.name, text), root.path)
          if (skill) out.push(skill)
        } catch { /* skip unreadable file */ }
      }

      // 2. Standard SKILL.md bundles (.yogatik/skills/*, .claude/skills/*, skills/*)
      for (const baseDir of SKILL_BUNDLE_DIRS) {
        const skillDirs = await listDirSafe(core, `${root.path}/${baseDir}`, ctx)
        for (const d of skillDirs) {
          if (!d.is_dir) continue
          try {
            const skillMdRaw = await core.invoke('fs_read', { path: `${d.path}/SKILL.md`, maxBytes: 60000, ctx })
            const skillMdText = unwrapReadText(skillMdRaw)
            if (!skillMdText.trim()) continue

            const [refs, schemas, scripts] = await Promise.all([
              listDirSafe(core, `${d.path}/references`, ctx),
              listDirSafe(core, `${d.path}/schemas`, ctx),
              listDirSafe(core, `${d.path}/scripts`, ctx),
            ])
            const bundle = parseSkillBundle(d.name, skillMdText, {
              references: refs.filter(x => !x.is_dir).map(x => x.name),
              schemas: schemas.filter(x => !x.is_dir).map(x => x.name),
              scripts: scripts.filter(x => !x.is_dir).map(x => x.name),
            })
            const skill = commandToSkill(bundle, root.path)
            if (skill) out.push(skill)
          } catch { /* skip directories without readable SKILL.md */ }
        }
      }
    }
    return out
  } catch {
    return []
  }
}
