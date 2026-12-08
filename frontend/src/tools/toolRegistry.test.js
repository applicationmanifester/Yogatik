import { describe, it, expect } from 'vitest'
import ALL_TOOLS, { TOOL_ALIASES, MAX_TOOLS_PER_REQUEST, DESKTOP_ONLY_TOOLS } from './index'

/**
 * This test used to assert the OLD behaviour — that spawnSubagentTool ran its
 * workers itself and aggregated their output. It passed while the tool was
 * incapable of doing its own job: `opts.provider` is never supplied by
 * executeTool, so every worker went to the `local` provider, and the workers had
 * no tools at all. The mock hid both. Same class as TerminalPanel.test.jsx
 * encoding the broken PTY contract.
 *
 * What is worth pinning now is the retirement itself.
 */
describe('spawn_subagent retirement', () => {
  it('is an alias, not a second registered tool', () => {
    expect(ALL_TOOLS.spawn_subagent).toBeUndefined()
    expect(ALL_TOOLS.parallel_agents).toBeUndefined()
    expect(TOOL_ALIASES.spawn_subagent).toBe('spawn_agents')
    expect(TOOL_ALIASES.parallel_agents).toBe('spawn_agents')
  })

  it('the alias target is a real registered tool', () => {
    // An alias pointing at a name nothing registers resolves to "Unknown tool".
    expect(ALL_TOOLS.spawn_agents).toBeTruthy()
    expect(typeof ALL_TOOLS.spawn_agents.execute).toBe('function')
  })

  it('no alias shadows a registered tool', () => {
    // `watch` was once both, so the model read one description and reached a
    // different tool. executeTool prefers the registered name, which makes a
    // shadowing alias silently unreachable rather than wrong — either way it is
    // a lie in the schema list.
    const shadowed = Object.keys(TOOL_ALIASES).filter(a => ALL_TOOLS[a])
    expect(shadowed).toEqual([])
  })

  it('the schema budget stays under the provider function limit', () => {
    // Stay under the most restrictive supported provider's 128-function cap
    // while still allowing the ranker to select from the full registry.
    expect(MAX_TOOLS_PER_REQUEST).toBeGreaterThan(0)
    expect(MAX_TOOLS_PER_REQUEST).toBeLessThanOrEqual(128)
  })

  it('registers searchable tool and agent discovery entry points', () => {
    expect(typeof ALL_TOOLS.tool_discovery?.execute).toBe('function')
    expect(typeof ALL_TOOLS.agent_discovery?.execute).toBe('function')
  })
})

describe('fs_codebase_map registration', () => {
  it('is a real registered tool with a schema and an execute function', () => {
    expect(ALL_TOOLS.fs_codebase_map).toBeTruthy()
    expect(typeof ALL_TOOLS.fs_codebase_map.execute).toBe('function')
    expect(ALL_TOOLS.fs_codebase_map.schema?.description).toMatch(/map/i)
  })

  it('every documented alias resolves to the real tool', () => {
    for (const alias of ['codebase_map', 'repo_map', 'map_codebase', 'understand_codebase', 'explore_codebase']) {
      expect(TOOL_ALIASES[alias]).toBe('fs_codebase_map')
    }
  })
})

describe('fs_skim registration', () => {
  it('is a real registered tool with a schema and an execute function', () => {
    expect(ALL_TOOLS.fs_skim).toBeTruthy()
    expect(typeof ALL_TOOLS.fs_skim.execute).toBe('function')
    expect(ALL_TOOLS.fs_skim.schema?.description).toMatch(/shape/i)
  })

  it('every documented alias resolves to the real tool', () => {
    for (const alias of ['skim_file', 'skim', 'file_skeleton', 'read_skeleton', 'outline_body']) {
      expect(TOOL_ALIASES[alias]).toBe('fs_skim')
    }
  })

  it('is excluded from the web build, same as every other fs_* tool', () => {
    expect(DESKTOP_ONLY_TOOLS.has('fs_skim')).toBe(true)
  })
})
