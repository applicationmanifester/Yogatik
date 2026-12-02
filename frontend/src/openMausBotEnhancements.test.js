import { describe, it, expect } from 'vitest';
import { assessToolRisk, createPermissionBroker, RISK_LEVELS } from './permissionBroker';
import { createBotRoster, DEFAULT_BOTS } from './botRoster';
import { createOAuthMarketplace } from './oauthMarketplace';
import { buildSandboxedCommand, EXECUTION_TIERS } from './sandboxTier';

describe('Permission Broker', () => {
  it('classifies tool risk levels accurately', () => {
    expect(assessToolRisk('read_file', { path: 'a.txt' })).toBe(RISK_LEVELS.SAFE);
    expect(assessToolRisk('write_file', { path: 'a.txt' })).toBe(RISK_LEVELS.MODERATE);
    expect(assessToolRisk('run_command', { cmd: 'ls -la' })).toBe(RISK_LEVELS.HIGH);
    expect(assessToolRisk('run_command', { cmd: 'rm -rf /' })).toBe(RISK_LEVELS.CRITICAL);
  });

  it('auto-approves safe tools and queues/resolves risky tools', async () => {
    const broker = createPermissionBroker({ autoApproveSafe: true });
    const safeRes = await broker.requestApproval({ toolName: 'read_file', args: { path: 'x' } });
    expect(safeRes.approved).toBe(true);
    expect(safeRes.scope).toBe('auto');

    const pendingPromise = broker.requestApproval({ toolName: 'run_command', args: { cmd: 'npm test' } });
    const pending = broker.listPending();
    expect(pending).toHaveLength(1);

    broker.decide(pending[0].id, 'allow_session');
    const res = await pendingPromise;
    expect(res.approved).toBe(true);
    expect(res.scope).toBe('session');
    expect(broker.isSessionAllowed('run_command')).toBe(true);
  });
});

describe('Bot Roster', () => {
  it('manages bot selection, unread counts, and upserts', () => {
    const roster = createBotRoster(DEFAULT_BOTS);
    expect(roster.listBots().length).toBeGreaterThanOrEqual(3);
    expect(roster.getActiveBot().id).toBe('bot_architect');

    roster.incrementUnread('bot_coder');
    expect(roster.getBot('bot_coder').unreadCount).toBe(1);

    roster.selectBot('bot_coder');
    expect(roster.getActiveBot().id).toBe('bot_coder');
    expect(roster.getBot('bot_coder').unreadCount).toBe(0);

    roster.upsertBot({ id: 'bot_custom', name: 'Custom', engine: 'grok' });
    expect(roster.getBot('bot_custom').engine).toBe('grok');
  });
});

describe('OAuth Marketplace', () => {
  it('connects, filters, and disconnects OAuth apps', () => {
    const market = createOAuthMarketplace();
    expect(market.isConnected('github')).toBe(false);

    market.connect('github', { accountLabel: 'work' });
    expect(market.isConnected('github')).toBe(true);
    expect(market.listConnectedIds()).toEqual(['github']);

    const devApps = market.listConnectors({ category: 'Developer' });
    expect(devApps.some((a) => a.id === 'github' && a.connected)).toBe(true);

    market.disconnect('github');
    expect(market.isConnected('github')).toBe(false);
  });
});

describe('Sandboxed Execution Tier', () => {
  it('builds docker, wsl2, and host commands safely', () => {
    const dockerCmd = buildSandboxedCommand(EXECUTION_TIERS.DOCKER, 'npm test', {
      workspaceDir: '/repo',
      network: false,
    });
    expect(dockerCmd.bin).toBe('docker');
    expect(dockerCmd.args).toContain('--network');
    expect(dockerCmd.args).toContain('none');
    expect(dockerCmd.args).toContain('/repo:/workspace');

    const wslCmd = buildSandboxedCommand(EXECUTION_TIERS.WSL2, 'ls -la', { distro: 'Ubuntu' });
    expect(wslCmd.bin).toBe('wsl.exe');
    expect(wslCmd.args).toEqual(['-d', 'Ubuntu', '--', 'sh', '-lc', 'ls -la']);

    const hostCmd = buildSandboxedCommand(EXECUTION_TIERS.HOST, 'echo hi');
    expect(hostCmd).toEqual({ bin: 'sh', args: ['-lc', 'echo hi'] });
  });
});
