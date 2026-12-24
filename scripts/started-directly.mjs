import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Whether the module at `moduleUrl` (its `import.meta.url`) is the script Node
 * was started with, and not only imported, by a test for one. Compared by real
 * path: Node resolves the symlinks of the script it starts, so a comparison
 * with the path as typed is false in a symlinked directory, and a gate would
 * pass without having run. `import.meta.main` is no substitute: a Node without
 * it gives `undefined`, with the same silent pass.
 */
export function startedDirectly(moduleUrl) {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}
