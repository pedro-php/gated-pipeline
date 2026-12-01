// Preflight regressions of escape-transferir-e-fork-velho-e2e: AC-4 R-3 (nested checkout survives a swap)
// and AC-1 R-9 (a `.worktree-gitlink` entry in the commit is an unsafe path).
// Run: node --test .claude/hooks/worktree-env-preflight.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, realpathSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { prepareEnv } from './worktree-env.mjs';

const git = (cwd, ...args) =>
  spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
const put = (file, text = 'x') => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const run = () => ({ status: 0 });

function mkEvo(dir) {
  const lib = join(dir, 'gateway-lib');
  put(join(lib, 'lib.txt'), 'lib');
  git(lib, 'init', '-q', '-b', 'main');
  git(lib, 'add', '.');
  git(lib, 'commit', '-q', '-m', 'lib');
  put(join(dir, 'a.txt'), 'a');
  put(join(dir, '.gitmodules'), '[submodule "gateway-lib"]\n\tpath = gateway-lib\n\turl = https://example.invalid/w.git\n');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', 'a.txt', '.gitmodules', 'gateway-lib');
  git(dir, 'commit', '-q', '-m', 'evo');
}

function world({ evoFull }) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'wpf-')));
  const main = join(base, 'main');
  mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  put(join(main, '.gitmodules'), '[submodule "gateway-go"]\n\tpath = gateway-go\n\turl = https://example.invalid/e.git\n');
  put(join(main, 'README.md'), 'r');
  git(main, 'add', '.');
  git(main, 'commit', '-q', '-m', 'init');
  const em = join(main, 'gateway-go');
  mkdirSync(em);
  if (evoFull) mkEvo(em);
  const tree = join(base, 'tree');
  git(main, 'worktree', 'add', '-q', '-b', 'item', tree);
  mkdirSync(join(tree, 'gateway-go'));
  return { base, main, tree, em, evo: join(tree, 'gateway-go') };
}
const head = (dir) => git(dir, 'rev-parse', 'HEAD').stdout.trim();
const prep = (w) => prepareEnv(w.tree, { main: w.main, run, replaceStale: true });

test('AC-4 R-3: a stale swap keeps the old copy whole when a nested submodule folder has its own .git', () => {
  const w = world({ evoFull: true });
  git(w.tree, 'update-index', '--add', '--cacheinfo', `160000,${head(w.em)},gateway-go`);
  put(join(w.evo, 'a.txt'), 'old');
  put(join(w.evo, '.worktree-gitlink'), `${'b'.repeat(40)}\n`);
  put(join(w.evo, 'gateway-lib', '.git'), 'gitdir: elsewhere\n');
  put(join(w.evo, 'gateway-lib', 'WORK.txt'), 'local work');
  const res = prep(w);
  assert.equal(readFileSync(join(w.evo, 'gateway-lib', 'WORK.txt'), 'utf8'), 'local work');
  assert.equal(readFileSync(join(w.evo, 'a.txt'), 'utf8'), 'old');
  assert.equal(readFileSync(join(w.evo, '.worktree-gitlink'), 'utf8').trim(), 'b'.repeat(40));
  assert.ok(!res.done.includes('gateway-go'), JSON.stringify(res));
  assert.ok(res.warnings.includes('gateway-go: troca falhou — cópia antiga mantida'), JSON.stringify(res.warnings));
  assert.deepEqual(readdirSync(w.tree).filter((n) => n.includes('.tmp-')), []);
});

test('AC-1 R-9: an entry named .worktree-gitlink in the commit refuses the submodule and writes nothing outside', () => {
  const w = world({ evoFull: false });
  const victim = join(w.base, 'victim.txt');
  writeFileSync(victim, 'precious');
  put(join(w.em, 'a.txt'), 'a');
  symlinkSync(victim, join(w.em, '.worktree-gitlink'));
  git(w.em, 'init', '-q', '-b', 'main');
  git(w.em, 'add', 'a.txt', '.worktree-gitlink');
  git(w.em, 'commit', '-q', '-m', 'x');
  const h = head(w.em);
  git(w.tree, 'update-index', '--add', '--cacheinfo', `160000,${h},gateway-go`);
  const res = prepareEnv(w.tree, { main: w.main, run });
  assert.equal(readFileSync(victim, 'utf8'), 'precious');
  assert.ok(res.warnings.includes(`gateway-go: caminho inseguro no commit ${h.slice(0, 7)} — nada materializado`), JSON.stringify(res.warnings));
  assert.ok(!res.done.includes('gateway-go'));
  assert.ok(!existsSync(join(w.evo, 'a.txt')), 'nothing materialized');
  rmSync(w.base, { recursive: true, force: true });
});
