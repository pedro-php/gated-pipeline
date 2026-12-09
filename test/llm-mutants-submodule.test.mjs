// llm-mutants over a diff that holds a submodule (a gitlink, mode 160000):
// on disk it is a directory, and the plan's state hash read every path of the
// diff as a file (EISDIR). A submodule stands for its checked-out commit.
// Run: node scripts/run-tests.mjs llm-mutants-submodule.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { staticRepo, tmp, cleanupAll } from './gate-mutate-static-kit.mjs';
import { write } from './test-kit.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const MODULE = join(HERE, 'llm-mutants.mjs');
const SUB = 'vendor/lib';
const temps = [];
after(() => {
  cleanupAll();
  temps.forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const git = (cwd, args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

// A nested repository with one commit: `git add -A` records it as a gitlink.
function nestedRepo(root) {
  const dir = join(root, SUB);
  mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q']);
  write(dir, 'main.go', 'package lib\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'one']);
  return dir;
}

test('buildPlan reads a submodule of the diff by its commit, not as a file', async () => {
  const { root } = staticRepo([{ rel: 'src/a.ts' }]);
  temps.push(tmp('llm-sub-'));
  const sub = nestedRepo(root);
  const { buildPlan } = await import(pathToFileURL(MODULE).href);

  const first = buildPlan(root);
  assert.equal(first.needed, true);
  const hash = [...first.context.values()][0];
  assert.match(String(hash), /^[0-9a-f]{64}$/);

  // Only the submodule's commit moves: what the verdicts were judged against moves too.
  write(sub, 'main.go', 'package lib\n\nconst x = 1\n');
  git(sub, ['commit', '-q', '-am', 'two']);
  const moved = [...buildPlan(root).context.values()][0];
  assert.notEqual(moved, hash);
});
