import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// True when this module is the one the process was started with. Node loads the main module from its real path
// (`import.meta.url`) while `argv[1]` keeps the spelling it was given, so through a symlinked checkout the two
// differ; compare real paths. An `argv[1]` that is no file is not this one. Never throws.
export function runAsMain(argv1, url) {
  if (!argv1) return false;
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(url));
  } catch {
    return false;
  }
}
