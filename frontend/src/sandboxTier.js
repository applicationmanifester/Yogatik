/**
 * Sandboxed Execution Tier abstraction (host, wsl2, docker).
 * Wraps commands into isolated execution environments with workspace mounting and optional network isolation.
 */

export const EXECUTION_TIERS = {
  HOST: 'host',
  WSL2: 'wsl2',
  DOCKER: 'docker',
};

/**
 * Builds a command + args tuple for the requested execution tier.
 * @param {'host'|'wsl2'|'docker'} tier
 * @param {string} command
 * @param {object} options
 */
export function buildSandboxedCommand(tier, command, options = {}) {
  if (!command || typeof command !== 'string') {
    throw new Error('Command must be a non-empty string');
  }
  const {
    workspaceDir = globalThis.process?.cwd?.() || '.',
    image = 'alpine:3.20',
    network = false,
    distro = '',
  } = options;

  if (tier === EXECUTION_TIERS.DOCKER) {
    const args = ['run', '--rm', '-i'];
    if (!network) args.push('--network', 'none');
    args.push('-v', `${workspaceDir}:/workspace`, '-w', '/workspace', image, 'sh', '-lc', command);
    return { bin: 'docker', args };
  }

  if (tier === EXECUTION_TIERS.WSL2) {
    const args = [];
    if (distro) args.push('-d', distro);
    args.push('--', 'sh', '-lc', command);
    return { bin: 'wsl.exe', args };
  }

  if (tier === EXECUTION_TIERS.HOST) {
    return { bin: 'sh', args: ['-lc', command] };
  }

  throw new Error(`Unsupported execution tier: ${tier}`);
}
