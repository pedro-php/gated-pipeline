// Shared by the in-place plugin tests: a plugin "installed" into a fake HOME's
// plugin cache, a project outside it, and runners that call the cache's copy.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const FIXTURE_CONFIG = join(PLUGIN, 'test', 'fixtures', 'gated.config.json');

// `tests`: copy test/ too (an install from the marketplace is a clone of the
// whole repository; `gated hook-tests` lays its kits beside the project's tests).
export function install({ tests = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'gp-home-'));
  const cache = join(home, '.claude', 'plugins', 'cache', 'pedro-php-gated', 'gated-pipeline', '0.5.11');
  const dirs = ['scripts', 'protocol', 'agents', 'templates', 'skills', 'cli', 'hooks', '.claude-plugin', ...(tests ? ['test'] : [])];
  for (const d of dirs) cpSync(join(PLUGIN, d), join(cache, d), { recursive: true });
  const project = join(home, 'work', 'proj');
  mkdirSync(project, { recursive: true });
  const git = (...a) => spawnSync('git', a, { cwd: project, encoding: 'utf8' });
  git('init', '-q', '-b', 'development');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  writeFileSync(join(project, '.gitignore'), '.claude/state/\n');
  git('add', '-A');
  git('commit', '-qm', 'base');
  git('checkout', '-qb', 'feature/x');
  return { home, cache, project };
}

export function run(t, cmd, args, { cwd = t.project, input, env = {} } = {}) {
  const e = { ...process.env, HOME: t.home, PATH: `${join(t.cache, 'cli')}:${process.env.PATH}`, CLAUDE_CODE_SESSION_ID: 's-1' };
  // Only what the install itself sets: nothing of the session running the suite.
  for (const k of ['NODE_TEST_CONTEXT', 'GATED_DEFAULT_CONFIG', 'CLAUDE_PLUGIN_DATA', 'GATED_ENGINE', 'CLAUDE_ENV_FILE', 'GATED_LOCALE']) delete e[k];
  Object.assign(e, env);
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', input, env: e });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* not JSON */
  }
  return { ...r, json };
}
export const hook = (t, name, payload) => run(t, 'node', [join(t.cache, 'scripts', `${name}.mjs`)], { input: JSON.stringify({ cwd: t.project, session_id: 's-1', ...payload }) });
export const decision = (r) => r.json?.hookSpecificOutput?.permissionDecision ?? 'allow';
