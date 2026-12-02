/**
 * Dynamic SKILL.md Loader & Project-Aware Master Router
 *
 * Inspired by awesome-gamedev-agent-skills:
 * - Parses portable SKILL.md bundles (YAML frontmatter + Markdown instructions)
 * - Detects project/engine context from workspace files (Godot, Unity, Unreal,
 *   Phaser, PixiJS, Three.js, Bevy, Pygame, LOVE2D, Roblox, etc.)
 * - Routes & lazy-loads only the relevant skills on demand so base system
 *   prompts stay lightweight (critical for local/prompted models).
 */

const ENGINE_SIGNATURES = [
  { engine: 'godot', files: ['project.godot'], extensions: ['.gd', '.tscn', '.tres'] },
  { engine: 'unity', files: ['ProjectSettings/ProjectVersion.txt'], dirs: ['Assets', 'ProjectSettings'], extensions: ['.cs', '.unity'] },
  { engine: 'unreal', extensions: ['.uproject', '.uasset'] },
  { engine: 'bevy', files: ['Cargo.toml'], deps: ['bevy'] },
  { engine: 'phaser', deps: ['phaser'] },
  { engine: 'pixijs', deps: ['pixi.js', '@pixi/'] },
  { engine: 'threejs', deps: ['three', '@react-three/fiber'] },
  { engine: 'roblox', extensions: ['.rbxl', '.rbxlx', '.luau'] },
  { engine: 'pygame', deps: ['pygame'], files: ['requirements.txt'] },
  { engine: 'love2d', files: ['conf.lua', 'main.lua'] },
  { engine: 'defold', files: ['game.project'] },
  { engine: 'ebitengine', files: ['go.mod'], deps: ['github.com/hajimehoshi/ebiten'] },
]

const skillCache = new Map()

/**
 * Parse a SKILL.md string into { meta, body }.
 * Supports simple YAML frontmatter delimited by `---`.
 * @param {string} raw
 * @returns {{ meta: Record<string, any>, body: string }}
 */
export function parseSkillMarkdown(raw) {
  if (!raw || typeof raw !== 'string') {
    return { meta: {}, body: '' }
  }

  const trimmed = raw.trimStart()
  if (!trimmed.startsWith('---')) {
    return { meta: {}, body: raw.trim() }
  }

  const endIdx = trimmed.indexOf('\n---', 3)
  if (endIdx === -1) {
    return { meta: {}, body: raw.trim() }
  }

  const frontmatter = trimmed.slice(3, endIdx).trim()
  const body = trimmed.slice(endIdx + 4).trim()
  const meta = {}

  for (const line of frontmatter.split(/\r?\n/)) {
    const colonIdx = line.indexOf(':')
    if (colonIdx === -1) continue
    const key = line.slice(0, colonIdx).trim()
    let val = line.slice(colonIdx + 1).trim()
    if (!key) continue

    if (val.startsWith('[') && val.endsWith(']')) {
      meta[key] = val
        .slice(1, -1)
        .split(',')
        .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
        .filter(Boolean)
    } else {
      meta[key] = val.replace(/^['"]|['"]$/g, '')
    }
  }

  return { meta, body }
}

/**
 * Detect game engines / frameworks from a workspace file list and optional package.json.
 * @param {string[]} fileList
 * @param {string|Record<string, any>} [packageJson]
 * @returns {string[]}
 */
export function detectProjectContext(fileList = [], packageJson = null) {
  const normalizedFiles = (fileList || []).map((f) => String(f).replace(/\\/g, '/'))
  const detected = new Set()

  let depText = ''
  if (packageJson) {
    try {
      const pkg = typeof packageJson === 'string' ? JSON.parse(packageJson) : packageJson
      const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) }
      depText = Object.keys(allDeps).join(' ').toLowerCase()
    } catch {
      depText = String(packageJson).toLowerCase()
    }
  }

  for (const sig of ENGINE_SIGNATURES) {
    const hasFile = sig.files?.some((f) => normalizedFiles.some((nf) => nf === f || nf.endsWith(`/${f}`)))
    const hasDir = sig.dirs?.some((d) => normalizedFiles.some((nf) => nf.startsWith(`${d}/`) || nf.includes(`/${d}/`)))
    const hasExt = sig.extensions?.some((ext) => normalizedFiles.some((nf) => nf.endsWith(ext)))
    const hasDep = sig.deps?.some((d) => depText.includes(d.toLowerCase()))

    if (hasFile || hasDir || hasExt || hasDep) {
      detected.add(sig.engine)
    }
  }

  return Array.from(detected)
}

/**
 * Score and route the top matching skills for a user query + project context.
 * @param {Object} params
 * @param {string} params.query
 * @param {Array<Object>} params.skills - Array of { id, name, description, engine?, tags?, system? }
 * @param {string[]} [params.files]
 * @param {string|Object} [params.packageJson]
 * @param {number} [params.maxSkills=3]
 * @returns {Array<Object>}
 */
export function routeSkills({ query = '', skills = [], files = [], packageJson = null, maxSkills = 3 }) {
  const q = String(query).toLowerCase()
  const tokens = q.split(/\W+/).filter((t) => t.length > 2)
  const detectedEngines = detectProjectContext(files, packageJson)

  const scored = skills.map((skill) => {
    let score = 0
    const haystack = [
      skill.id,
      skill.name,
      skill.description,
      skill.engine,
      ...(Array.isArray(skill.tags) ? skill.tags : []),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()

    for (const token of tokens) {
      if (haystack.includes(token)) score += 2
    }

    if (skill.engine && detectedEngines.includes(skill.engine.toLowerCase())) {
      score += 5
    }

    return { skill, score }
  })

  return scored
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxSkills)
    .map((item) => item.skill)
}

/**
 * Lazy-load and cache a SKILL.md bundle on demand.
 * @param {string} skillId
 * @param {(id: string) => Promise<string>|string} resolver
 * @returns {Promise<{ id: string, meta: Record<string, any>, body: string }>}
 */
export async function loadSkillOnDemand(skillId, resolver) {
  if (skillCache.has(skillId)) {
    return skillCache.get(skillId)
  }
  const raw = await resolver(skillId)
  const parsed = parseSkillMarkdown(raw)
  const entry = { id: skillId, ...parsed }
  skillCache.set(skillId, entry)
  return entry
}

export function clearSkillCache() {
  skillCache.clear()
}
