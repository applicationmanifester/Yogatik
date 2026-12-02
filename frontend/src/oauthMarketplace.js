/**
 * One-Click OAuth App Marketplace (Composio-style connector registry).
 * Manages connector catalog, OAuth connection state, and scoped tool exposure.
 */

export const OAUTH_CONNECTORS = [
  { id: 'github', name: 'GitHub', category: 'Developer', scopes: ['repo', 'read:user'], description: 'Issues, PRs, commits, and repository search' },
  { id: 'slack', name: 'Slack', category: 'Communication', scopes: ['channels:read', 'chat:write'], description: 'Send messages and read workspace channels' },
  { id: 'gmail', name: 'Gmail', category: 'Communication', scopes: ['gmail.readonly', 'gmail.send'], description: 'Read threads, draft replies, and search mail' },
  { id: 'notion', name: 'Notion', category: 'Productivity', scopes: ['read_content', 'update_content'], description: 'Query databases and update workspace pages' },
  { id: 'linear', name: 'Linear', category: 'Developer', scopes: ['read', 'write'], description: 'Manage issues, cycles, and project roadmaps' },
  { id: 'gdrive', name: 'Google Drive', category: 'Productivity', scopes: ['drive.readonly'], description: 'Search and read docs, sheets, and files' },
];

export function createOAuthMarketplace(initialConnections = {}) {
  const connections = new Map(Object.entries(initialConnections));

  return {
    listConnectors: ({ category = 'all', query = '' } = {}) => {
      const q = query.trim().toLowerCase();
      return OAUTH_CONNECTORS.filter((c) => {
        if (category !== 'all' && c.category !== category) return false;
        if (q && !c.name.toLowerCase().includes(q) && !c.description.toLowerCase().includes(q)) return false;
        return true;
      }).map((c) => ({
        ...c,
        connected: Boolean(connections.get(c.id)?.connected),
        accountLabel: connections.get(c.id)?.accountLabel || null,
      }));
    },
    connect: (connectorId, { accountLabel = 'default', accessToken = '' } = {}) => {
      const connector = OAUTH_CONNECTORS.find((c) => c.id === connectorId);
      if (!connector) throw new Error(`Unknown connector: ${connectorId}`);
      const record = {
        connectorId,
        connected: true,
        accountLabel,
        accessToken,
        connectedAt: Date.now(),
      };
      connections.set(connectorId, record);
      return record;
    },
    disconnect: (connectorId) => {
      return connections.delete(connectorId);
    },
    isConnected: (connectorId) => Boolean(connections.get(connectorId)?.connected),
    listConnectedIds: () => Array.from(connections.keys()),
  };
}
