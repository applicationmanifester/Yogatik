import fs from 'node:fs';
import path from 'node:path';

const configuredRoots = (process.env.YOGATIK_WORKSPACE_ROOTS || process.env.YOGATIK_WORKSPACE_ROOT || process.cwd())
  .split(path.delimiter)
  .map(root => root.trim())
  .filter(Boolean)
  .map(root => path.resolve(root));

function isWithin(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

// Resolve symlinks in the existing portion of a path, then append any not-ye
// created suffix. This prevents a path that lexically sits in a workspace from
// escaping through an existing symlink.
function resolveExistingPrefix(target) {
  let current = target;
  const suffix = [];
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) throw new Error('Unable to resolve workspace path');
    suffix.unshift(path.basename(current));
    current = parent;
  }
  return path.resolve(fs.realpathSync(current), ...suffix);
}

function pathError(message, statusCode = 403) {
  return Object.assign(new Error(message), { statusCode });
}

export function resolveWorkspacePath(input) {
  if (typeof input !== 'string' || !input.trim()) {
    throw pathError('A non-empty workspace path is required', 400);
  }

  const absoluteRoots = configuredRoots.map(root => path.resolve(root));
  const base = absoluteRoots[0] || path.resolve(process.cwd());
  const target = path.resolve(path.isAbsolute(input) ? input : path.join(base, input));
  const canonicalTarget = resolveExistingPrefix(target);
  const allowed = absoluteRoots.some(root => {
    try {
      return isWithin(resolveExistingPrefix(root), canonicalTarget);
    } catch {
      return false;
    }
  });

  if (!allowed) throw pathError('Path is outside the configured Yogatik workspace roots');
  return target;
}
