// `worktree-env.mjs`: a nested submodule's expected gitlink when its parent is a real checkout.
// A parent copy turned into a real checkout (its own `.git`) may keep the `.worktree-gitlink`
// marker of its copy days. That marker names an older parent commit: trusting it made
// `prepareEnv --replace-stale` swap the nested copy back to that commit's (older) gitlink.
// A real checkout answers from its own index; its marker is ignored.
// Run: node --test .claude/hooks/worktree-env-parent-checkout.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { checkEnv, prepareEnv } from './worktree-env.mjs';

const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const put = (file, text) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const commit = (dir, msg) => {
  git(dir, 'commit', '-q', '-m', msg);
  return git(dir, 'rev-parse', 'HEAD');
};
const LIB_MODULES = '[submodule "gateway-lib"]\n\tpath = gateway-lib\n\turl = https://example.invalid/w.git\n';

// Main checkout: gateway-go (A → lib L1, B → lib L2, HEAD B) holding gateway-lib (L1, L2).
// Tree: a worktree whose gateway-go gitlink is B, gateway-go a real clone at B (own `.git`)
// that still holds a stale marker naming A, gateway-lib a copy of L2 with the marker L2.
function world({ staleParentMarker = true } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'wparent-')));
  const main = join(base, 'main');
  mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  put(join(main, '.gitmodules'), '[submodule "gateway-go"]\n\tpath = gateway-go\n\turl = https://example.invalid/e.git\n');
  git(main, 'add', '.');
  commit(main, 'init');

  const evoMain = join(main, 'gateway-go');
  const libMain = join(evoMain, 'gateway-lib');
  mkdirSync(libMain, { recursive: true });
  git(libMain, 'init', '-q', '-b', 'main');
  put(join(libMain, 'lib.txt'), 'lib L1');
  git(libMain, 'add', '.');
  const L1 = commit(libMain, 'L1');
  put(join(libMain, 'lib.txt'), 'lib L2');
  git(libMain, 'add', '.');
  const L2 = commit(libMain, 'L2');

  git(evoMain, 'init', '-q', '-b', 'main');
  put(join(evoMain, '.gitmodules'), LIB_MODULES);
  put(join(evoMain, 'v.txt'), 'A');
  git(evoMain, 'add', '.gitmodules', 'v.txt');
  git(evoMain, 'update-index', '--add', '--cacheinfo', `160000,${L1},gateway-lib`);
  const A = commit(evoMain, 'A');
  put(join(evoMain, 'v.txt'), 'B');
  git(evoMain, 'add', 'v.txt');
  git(evoMain, 'update-index', '--add', '--cacheinfo', `160000,${L2},gateway-lib`);
  const B = commit(evoMain, 'B');

  const tree = join(base, 'tree');
  git(main, 'worktree', 'add', '-q', '-b', 'item', tree);
  git(tree, 'update-index', '--add', '--cacheinfo', `160000,${B},gateway-go`);
  const evo = join(tree, 'gateway-go');
  git(base, 'clone', '-q', evoMain, evo);
  if (staleParentMarker) put(join(evo, '.worktree-gitlink'), `${A}\n`);
  const lib = join(evo, 'gateway-lib');
  put(join(lib, 'lib.txt'), 'lib L2');
  put(join(lib, '.worktree-gitlink'), `${L2}\n`);
  return { main, tree, evo, lib, A, B, L1, L2 };
}

const outdated = 'gateway-go/gateway-lib (outdated)';

test('a real-checkout parent with a stale marker: checkEnv takes its own index, the nested copy is current', () => {
  const w = world();
  const res = checkEnv(w.tree, { main: w.main });
  assert.ok(!res.missing.includes(outdated), JSON.stringify(res.missing));
});

test('a real-checkout parent with a stale marker: prepareEnv --replace-stale keeps the nested copy at the parent index gitlink', () => {
  const w = world();
  const res = prepareEnv(w.tree, { main: w.main, run: () => ({ status: 0 }), replaceStale: true, writePorts: () => ({}) });
  assert.equal(readFileSync(join(w.lib, '.worktree-gitlink'), 'utf8').trim(), w.L2);
  assert.equal(readFileSync(join(w.lib, 'lib.txt'), 'utf8'), 'lib L2');
  assert.ok(!res.done.includes('gateway-go/gateway-lib'), JSON.stringify(res.done));
  assert.ok(!res.missing.includes(outdated), JSON.stringify(res.missing));
});

test('a real-checkout parent without a marker: the nested copy is current (control)', () => {
  const w = world({ staleParentMarker: false });
  assert.ok(!checkEnv(w.tree, { main: w.main }).missing.includes(outdated));
});

test('a real-checkout parent whose index moves on: the nested copy is outdated against the new gitlink, not the marker', () => {
  const w = world();
  // The marker names B (lib L2) while the real checkout goes back to A (lib L1): its index wins.
  put(join(w.evo, '.worktree-gitlink'), `${w.B}\n`);
  git(w.evo, 'checkout', '-q', w.A);
  const res = prepareEnv(w.tree, { main: w.main, run: () => ({ status: 0 }), replaceStale: true, writePorts: () => ({}) });
  assert.equal(readFileSync(join(w.lib, '.worktree-gitlink'), 'utf8').trim(), w.L1);
  assert.equal(readFileSync(join(w.lib, 'lib.txt'), 'utf8'), 'lib L1');
  assert.ok(res.done.includes('gateway-go/gateway-lib'), JSON.stringify(res.done));
});
