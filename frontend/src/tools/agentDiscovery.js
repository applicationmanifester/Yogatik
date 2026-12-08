/** Read-only discovery for the agents currently available to this profile. */
export const agentDiscoveryTool = {
  schema: {
    description: 'Search or list available Yogatik agents, including built-in, custom, and enabled plugin agents. Returns IDs, roles, and descriptions that can be passed to spawn_agents. It never returns private system prompts. Use when you need to choose a specialist or inspect the available agent roster.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional specialty, task, name, or role to search for. Leave empty to list the roster.' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum agents to return (default 100).' },
        include_tools: { type: 'boolean', description: 'Include each agent’s tool allowlist so its capabilities and scope are clear (default false).' },
      },
    },
  },

  async execute({ query = '', limit = 100, include_tools = false } = {}) {
    try {
      const { getAgents } = await import('../agents')
      const agents = await getAgents()
      const terms = String(query).toLowerCase().split(/[^a-z0-9_-]+/).filter(Boolean)
      const ranked = agents.map(agent => {
        const haystack = `${agent.id} ${agent.name} ${agent.role || ''} ${agent.description || ''} ${(agent.tools || []).join(' ')}`.toLowerCase()
        const score = terms.reduce((total, term) => total + (haystack.includes(term) ? (agent.name?.toLowerCase().includes(term) || agent.role?.toLowerCase().includes(term) ? 4 : 1) : 0), 0)
        return { agent, score }
      }).filter(item => !terms.length || item.score > 0)
        .sort((a, b) => b.score - a.score || String(a.agent.name).localeCompare(String(b.agent.name)))

      const max = Math.max(1, Math.min(100, Math.floor(Number(limit) || 100)))
      const selected = ranked.slice(0, max).map(({ agent }) => ({
        id: agent.id,
        name: agent.name,
        role: agent.role || '',
        description: agent.description || '',
        ...(include_tools ? { tools: Array.isArray(agent.tools) ? agent.tools : [], tool_scope: agent.tools?.length ? 'allowlist' : 'all enabled tools' } : {}),
        ...(agent.fromPlugin ? { source: 'plugin' } : agent.builtin ? { source: 'built-in' } : { source: 'custom' }),
        canDelegate: Boolean(agent.canDelegate),
      }))
      return {
        success: true,
        tool: 'agent_discovery',
        query: String(query),
        total: ranked.length,
        returned: selected.length,
        truncated: ranked.length > selected.length,
        agents: selected,
        message: `Found ${ranked.length} available agents${ranked.length > selected.length ? `; showing ${selected.length}` : ''}.`,
      }
    } catch (error) {
      return { success: false, tool: 'agent_discovery', error: error?.message || String(error) }
    }
  },
}
