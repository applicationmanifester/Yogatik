import { describe, it, expect, vi } from 'vitest'

vi.mock('../agents', () => ({
  getAgents: vi.fn(async () => [
    { id: 'agent_coder', name: 'Coder', role: 'coder', description: 'Implements software changes.', tools: ['fs_read', 'fs_edit'], builtin: true },
    { id: 'custom_audio', name: 'Audio Specialist', role: 'audio', description: 'Creates and edits audio.', tools: ['audio_edit'], canDelegate: false },
    { id: 'plugin_video', name: 'Video Researcher', role: 'video', description: 'Researches video models.', tools: ['web_search'], fromPlugin: true },
  ]),
}))

const { agentDiscoveryTool } = await import('./agentDiscovery')

describe('agent_discovery', () => {
  it('lists the current built-in, custom, and plugin agents without exposing system prompts', async () => {
    const res = await agentDiscoveryTool.execute({})

    expect(res.success).toBe(true)
    expect(res.total).toBe(3)
    expect(res.agents.map(agent => agent.id)).toEqual(expect.arrayContaining(['agent_coder', 'custom_audio', 'plugin_video']))
    expect(res.agents.every(agent => !('system' in agent))).toBe(true)
  })

  it('searches agent specialties and can include their actual tool scope', async () => {
    const res = await agentDiscoveryTool.execute({ query: 'audio', include_tools: true })

    expect(res.returned).toBe(1)
    expect(res.agents[0]).toMatchObject({ id: 'custom_audio', tools: ['audio_edit'], tool_scope: 'allowlist', source: 'custom' })
  })
})
