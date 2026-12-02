const { execFile } = require('child_process');

/**
 * Probes whether a sandbox runtime (docker or wsl.exe) is available on the host.
 * @param {'docker'|'wsl2'} tier
 * @returns {Promise<{ available: boolean, version?: string, error?: string }>}
 */
function probeSandboxRuntime(tier) {
  const bin = tier === 'docker' ? 'docker' : 'wsl.exe';
  const args = tier === 'docker' ? ['--version'] : ['--status'];

  return new Promise((resolve) => {
    execFile(bin, args, { timeout: 3000 }, (err, stdout) => {
      if (err) {
        resolve({ available: false, error: err.message });
        return;
      }
      resolve({ available: true, version: String(stdout || '').trim() });
    });
  });
}

module.exports = {
  probeSandboxRuntime,
};
