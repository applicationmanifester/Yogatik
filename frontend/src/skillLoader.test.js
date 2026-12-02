import { describe, it, expect, beforeEach } from 'vitest'
import {
  parseSkillMarkdown,
  detectProjectContext,
  routeSkills,
  loadSkillOnDemand,
  clearSkillCache,
} from './skillLoader'
import { GAMEDEV_SKILLS, resolveBuiltinGamedevSkill } from './gamedevSkills'

describe('skillLoader', () => {
  beforeEach(() => {
    clearSkillCache()
  })

  it('parses YAML frontmatter and markdown body from SKILL.md', () => {
    const raw = `---
name: godot-gdscript
description: Godot 4 GDScript patterns
engine: godot
version: 4.3
tags: [gdscript, physics, shaders]
---
# Godot 4 Guidelines
Use typed GDScript.`

    const { meta, body } = parseSkillMarkdown(raw)
    expect(meta.name).toBe('godot-gdscript')
    expect(meta.engine).toBe('godot')
    expect(meta.version).toBe('4.3')
    expect(meta.tags).toEqual(['gdscript', 'physics', 'shaders'])
    expect(body).toContain('# Godot 4 Guidelines')
  })

  it('detects game engines from workspace files and package.json', () => {
    const engines = detectProjectContext(
      ['project.godot', 'src/player.gd', 'Assets/Scene.unity'],
      JSON.stringify({ dependencies: { phaser: '^3.80.0', three: '^0.168.0' } }),
    )
    expect(engines).toContain('godot')
    expect(engines).toContain('unity')
    expect(engines).toContain('phaser')
    expect(engines).toContain('threejs')
  })

  it('routes top matching skills based on query and detected engine', () => {
    const skills = [
      { id: 'godot-physics', name: 'Godot Physics', description: 'CharacterBody2D movement', engine: 'godot', tags: ['physics'] },
      { id: 'phaser-scenes', name: 'Phaser Scenes', description: 'Scene lifecycle', engine: 'phaser', tags: ['web'] },
      { id: 'sql-tuning', name: 'SQL Tuning', description: 'Database indexes', tags: ['postgres'] },
    ]

    const routed = routeSkills({
      query: 'Fix player physics movement',
      skills,
      files: ['project.godot'],
      maxSkills: 2,
    })

    expect(routed.length).toBe(1)
    expect(routed[0].id).toBe('godot-physics')
  })

  it('lazy-loads and caches SKILL.md on demand', async () => {
    let calls = 0
    const resolver = async (id) => {
      calls += 1
      return `---\nname: ${id}\n---\nBody for ${id}`
    }

    const first = await loadSkillOnDemand('phaser-core', resolver)
    const second = await loadSkillOnDemand('phaser-core', resolver)

    expect(calls).toBe(1)
    expect(first.meta.name).toBe('phaser-core')
    expect(second.body).toBe('Body for phaser-core')
  })

  it('routes and lazy-loads built-in gamedevSkills offline', async () => {
    const routed = routeSkills({
      query: 'Build a Phaser 3 arcade physics scene',
      skills: GAMEDEV_SKILLS,
      packageJson: JSON.stringify({ dependencies: { phaser: '^3.80.0' } }),
      maxSkills: 1,
    })

    expect(routed).toHaveLength(1)
    expect(routed[0].id).toBe('phaser-3-web')

    const loaded = await loadSkillOnDemand(routed[0].id, resolveBuiltinGamedevSkill)
    expect(loaded.meta.engine).toBe('phaser')
    expect(loaded.body).toContain('Phaser.Scene')
  })
})
