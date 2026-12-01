// Fix gateway-go-worktree-precondition — gate findings, pinned:
//   - a `worktreeLocal.copy` entry counts for completeness like any other entry,
//     and is the tree's own only when no component of its path is a link
//     (`@prisma` linked to the principal makes `@prisma/client` shared);
//   - prepareEnv fixes exactly what checkEnv reports: the first link on the
//     path of a gap is replaced, and `after` runs only once the copies are own;
//   - a principal submodule dir that is not a repo of its own copies nothing;
//   - `wf start` reports what is missing even when prepareEnv crashes;
//   - the temp dirs prepare builds beside a target are ignored by git;
//   - `run.mjs` on the principal points at `git submodule update`, not `--prepare`.
// Run: node --test .claude/hooks/worktree-env.gateway-go-worktree-precondition.gate.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkEnv, prepareEnv } from './worktree-env.mjs';
import { makeRepo, wf, write } from './test-kit.mjs';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');
const GENERATE = ['npm', '--prefix', 'server', 'run', 'prisma:generate'];
const J = JSON.stringify;

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const base = (label) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `wenvgate-${label}-`)));
  temps.push(d);
  return d;
};
const git = (cwd, ...args) =>
  spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
const put = (file, text = 'x') => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const isLink = (p) => lstatSync(p).isSymbolicLink();
const isRealDir = (p) => lstatSync(p).isDirectory();
// prepareEnv's result without the `.env` port-block warnings (e2e-rabbitmq-porta-por-worktree
// AC-3.i/AC-4: a fixture tree without `.env`/`.env.example` warns) — out of these tests' concern.
const withoutEnvWarnings = (res) => ({ ...res, warnings: res.warnings.filter((x) => !x.includes('.env')) });
// A runner that records each call and what `look()` saw at that moment.
const recorder = (look = () => null) => {
  const calls = [];
  return { calls, run: (argv, cwd) => (calls.push({ argv, cwd, seen: look() }), { status: 0 }) };
};

// Principal and tree as plain dirs (`main` passed explicitly: no submodule, no
// git needed); `server` is the module dir whose registry `worktreeLocal` copies
// `.prisma` and `@prisma/client`. The principal holds a Prisma layout that loads.
function prismaWorld(label) {
  const dir = base(label);
  const main = join(dir, 'main');
  const tree = join(dir, 'tree');
  for (const r of [main, tree]) put(join(r, 'server', 'package.json'), '{"name":"server"}');
  const mainNm = join(main, 'server', 'node_modules');
  put(join(mainNm, 'a', 'index.js'), 'module.exports = 1;');
  put(join(mainNm, '@prisma', 'engines', 'index.js'), 'module.exports = 1;');
  put(join(mainNm, '@prisma', 'client', 'package.json'), '{"name":"@prisma/client","main":"index.js"}');
  put(join(mainNm, '@prisma', 'client', 'index.js'), 'module.exports = require(".prisma/client/default");');
  put(join(mainNm, '.prisma', 'client', 'default.js'), 'module.exports = "generated";');
  return { main, tree, mainNm, treeNm: join(tree, 'server', 'node_modules') };
}
// What the tree's server loads as `@prisma/client`, and from which file. Called
// once per tree: Node caches what it resolved.
const prismaOf = (tree) => {
  const req = createRequire(join(tree, 'server', 'x.js'));
  return { value: req('@prisma/client'), file: req.resolve('@prisma/client') };
};
// The tree's server/node_modules built by prepareEnv itself, complete.
function preparedPrisma(label) {
  const w = prismaWorld(label);
  const res = prepareEnv(w.tree, { main: w.main, run: recorder().run });
  assert.deepEqual(res.missing, [], `the fixture: prepare leaves a complete tree: ${J(res)}`);
  return w;
}

// ------------------------------------------------------------------ AC-1.h

test('AC-1.h: a real server/node_modules without @prisma/client, which the principal has, is (incompleto)', () => {
  const w = preparedPrisma('noclient');
  rmSync(join(w.treeNm, '@prisma', 'client'), { recursive: true });
  assert.throws(() => prismaOf(w.tree), /Cannot find module .@prisma\/client./, 'the fixture: the tree has no Prisma client');
  assert.deepEqual(checkEnv(w.tree, { main: w.main }), { ok: false, missing: ['server/node_modules (incompleto)'] });
});

test('AC-1.h: a real server/node_modules without .prisma, which the principal has, is (incompleto)', () => {
  const w = preparedPrisma('nogenerated');
  rmSync(join(w.treeNm, '.prisma'), { recursive: true });
  assert.throws(() => prismaOf(w.tree), /Cannot find module .\.prisma\/client\/default./, 'the fixture: no generated client');
  assert.deepEqual(checkEnv(w.tree, { main: w.main }), { ok: false, missing: ['server/node_modules (incompleto)'] });
});

test('AC-1.h: a linked entry the principal has, missing from a real server/node_modules, is still (incompleto)', () => {
  const w = preparedPrisma('noplain');
  rmSync(join(w.treeNm, 'a'));
  assert.deepEqual(checkEnv(w.tree, { main: w.main }), { ok: false, missing: ['server/node_modules (incompleto)'] });
});

// ------------------------------------------------------------------ AC-1.g / AC-3.j: a linked scope

// Tree server/node_modules real: `a` linked, `.prisma` its own, `@prisma` a link
// to the principal's scope — so `@prisma/client` is the principal's.
function linkedScope(label, { linkPrisma = false } = {}) {
  const w = prismaWorld(label);
  mkdirSync(w.treeNm, { recursive: true });
  symlinkSync(join(w.mainNm, 'a'), join(w.treeNm, 'a'));
  if (linkPrisma) symlinkSync(join(w.mainNm, '.prisma'), join(w.treeNm, '.prisma'));
  else put(join(w.treeNm, '.prisma', 'client', 'default.js'), 'module.exports = "own";');
  symlinkSync(join(w.mainNm, '@prisma'), join(w.treeNm, '@prisma'));
  return w;
}

test('AC-1.g: a real server/node_modules whose @prisma scope links to the principal reports @prisma/client (compartilhado)', () => {
  const w = linkedScope('scope-check');
  assert.ok(prismaOf(w.tree).file.startsWith(w.main + sep), 'the fixture: the tree loads the principal client');
  assert.deepEqual(checkEnv(w.tree, { main: w.main }), {
    ok: false,
    missing: ['server/node_modules/@prisma/client (compartilhado)'],
  });
});

test('AC-3.j: prepareEnv replaces a linked @prisma scope by a real dir — @prisma/client copied, @prisma/engines linked — before after runs', () => {
  const w = linkedScope('scope-prepare');
  const scope = join(w.treeNm, '@prisma');
  const r = recorder(() => isLink(scope));
  const res = prepareEnv(w.tree, { main: w.main, run: r.run });
  assert.ok(isRealDir(scope) && !isLink(scope), `@prisma still a link: ${J(res)}`);
  assert.ok(isRealDir(join(scope, 'client')) && !isLink(join(scope, 'client')));
  assert.equal(readFileSync(join(scope, 'client', 'index.js'), 'utf8'), 'module.exports = require(".prisma/client/default");');
  assert.equal(readlinkSync(join(scope, 'engines')), join(w.mainNm, '@prisma', 'engines'));
  assert.equal(readFileSync(join(w.treeNm, '.prisma', 'client', 'default.js'), 'utf8'), 'module.exports = "own";', 'R-1: own .prisma kept');
  assert.deepEqual(r.calls, [{ argv: GENERATE, cwd: w.tree, seen: false }], 'after runs once, with the scope already own');
  assert.ok(res.done.includes('server/node_modules'), J(res));
  assert.deepEqual(res.missing, [], J(res));
  const loaded = prismaOf(w.tree);
  assert.equal(loaded.value, 'own');
  assert.ok(loaded.file.startsWith(w.tree + sep), loaded.file);
  assert.ok(isRealDir(join(w.mainNm, '@prisma')) && !isLink(join(w.mainNm, '@prisma', 'client')), 'R-3: principal intact');
  const again = recorder();
  assert.deepEqual(prepareEnv(w.tree, { main: w.main, run: again.run }).done, [], 'R-2');
  assert.equal(again.calls.length, 0, 'R-2');
});

test('AC-3.j: .prisma and the @prisma scope both linked — both become own before after runs', () => {
  const w = linkedScope('scope-both', { linkPrisma: true });
  const r = recorder(() => [isLink(join(w.treeNm, '.prisma')), isLink(join(w.treeNm, '@prisma'))]);
  const res = prepareEnv(w.tree, { main: w.main, run: r.run });
  assert.deepEqual(r.calls, [{ argv: GENERATE, cwd: w.tree, seen: [false, false] }], J(res));
  assert.deepEqual(res.missing, [], J(res));
  const loaded = prismaOf(w.tree);
  assert.equal(loaded.value, 'generated');
  assert.ok(loaded.file.startsWith(w.tree + sep), loaded.file);
});

// ------------------------------------------------------------------ AC-1.h / AC-3.e: scopes without a copy entry

// `socket` (no worktreeLocal): the principal has `b` and the scope `@s` with `p`, `q`.
function socketWorld(label) {
  const dir = base(label);
  const main = join(dir, 'main');
  const tree = join(dir, 'tree');
  for (const r of [main, tree]) put(join(r, 'socket', 'package.json'), '{"name":"socket"}');
  const mainNm = join(main, 'socket', 'node_modules');
  for (const e of ['b', '@s/p', '@s/q']) put(join(mainNm, e, 'i.js'), e);
  const treeNm = join(tree, 'socket', 'node_modules');
  put(join(treeNm, 'b', 'i.js'), 'own');
  return { main, tree, mainNm, treeNm };
}

test('AC-1.h: a broken link at a scope hides its entries — (incompleto); prepareEnv replaces it by a real scope of links', () => {
  const w = socketWorld('broken-scope');
  symlinkSync(join(w.tree, '..', 'nowhere'), join(w.treeNm, '@s'));
  assert.deepEqual(checkEnv(w.tree, { main: w.main }), { ok: false, missing: ['socket/node_modules (incompleto)'] });
  const r = recorder();
  const res = prepareEnv(w.tree, { main: w.main, run: r.run });
  assert.ok(isRealDir(join(w.treeNm, '@s')) && !isLink(join(w.treeNm, '@s')), J(res));
  for (const e of ['@s/p', '@s/q']) assert.equal(readlinkSync(join(w.treeNm, e)), join(w.mainNm, e));
  assert.equal(readFileSync(join(w.treeNm, 'b', 'i.js'), 'utf8'), 'own', 'R-1');
  assert.deepEqual(withoutEnvWarnings(res), { done: ['socket/node_modules'], warnings: [], missing: [] });
  assert.equal(r.calls.length, 0, 'no worktreeLocal: nothing to run');
});

test('AC-1.c: a scope linked to the principal one, with no copy entry beneath, is complete and left as it is', () => {
  const w = socketWorld('linked-scope');
  symlinkSync(join(w.mainNm, '@s'), join(w.treeNm, '@s'));
  assert.deepEqual(checkEnv(w.tree, { main: w.main }), { ok: true, missing: [] });
  assert.deepEqual(withoutEnvWarnings(prepareEnv(w.tree, { main: w.main, run: recorder().run })), { done: [], warnings: [], missing: [] });
  assert.equal(readlinkSync(join(w.treeNm, '@s')), join(w.mainNm, '@s'));
});

// ------------------------------------------------------------------ R-2: principal submodule dir without a repo of its own

test('R-2: a principal submodule dir that is not a repo of its own copies nothing, is never done, and warns', () => {
  const dir = base('norepo');
  const main = join(dir, 'main');
  mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  put(join(main, '.gitmodules'), '[submodule "gateway-go"]\n\tpath = gateway-go\n\turl = https://example.invalid/e.git\n');
  put(join(main, 'README.md'), 'r');
  git(main, 'add', '.');
  git(main, 'commit', '-q', '-m', 'init');
  git(main, 'update-index', '--add', '--cacheinfo', `160000,${'c'.repeat(40)},gateway-go`);
  git(main, 'commit', '-q', '-m', 'gitlink');
  // Content, but no `.git`: git answers for the enclosing repo there.
  put(join(main, 'gateway-go', 'junk.txt'), 'untracked');
  const tree = join(dir, 'tree');
  assert.equal(git(main, 'worktree', 'add', '-q', '-b', 'item', tree).status, 0);
  mkdirSync(join(tree, 'gateway-go'), { recursive: true });
  for (const call of ['first', 'second']) {
    const res = prepareEnv(tree, { main, run: recorder().run });
    assert.ok(!res.done.includes('gateway-go'), `${call}: ${J(res)}`);
    assert.ok(res.missing.includes('gateway-go'), `${call}: ${J(res)}`);
    assert.ok(res.warnings.some((x) => x.startsWith('gateway-go: ')), `${call}: ${J(res)}`);
    assert.deepEqual(readdirSync(join(tree, 'gateway-go')), [], `${call}: nothing copied`);
    assert.deepEqual(readdirSync(tree).filter((n) => n.includes('.tmp-')), [], `${call}: no temp dir left`);
  }
});

test('AC-1.a: a .gitmodules path naming the tree itself (`.`, `./x`) is no submodule — checkEnv neither recurses nor reports it', () => {
  const dir = base('dotpath');
  const main = join(dir, 'main');
  const tree = join(dir, 'tree');
  const modules = '[submodule "self"]\n\tpath = .\n[submodule "x"]\n\tpath = ./x\n[submodule "y"]\n\tpath = y\n';
  for (const r of [main, tree]) put(join(r, '.gitmodules'), modules);
  mkdirSync(join(tree, 'y'));
  assert.deepEqual(checkEnv(tree, { main }), { ok: false, missing: ['y'] });
});

// ------------------------------------------------------------------ AC-4.d: env.missing when prepare crashes

function startWithStub(checkBody) {
  const root = makeRepo({ 'server/package.json': '{}\n' });
  temps.push(root);
  write(
    root,
    join('.claude', 'hooks', 'worktree-env.mjs'),
    `export function checkEnv() { ${checkBody} }\n` + "export function prepareEnv() { throw new Error('boom-prepare-env'); }\n"
  );
  const r = wf(root, ['start', 'x', 'fix']);
  assert.equal(r.status, 0, r.stderr);
  return r.json?.env;
}

test('AC-4.d: wf start whose prepareEnv throws still reports, in env.missing, what checkEnv finds missing', () => {
  assert.deepEqual(startWithStub("return { ok: false, missing: ['gateway-go'] };"), {
    done: [],
    warnings: ['boom-prepare-env'],
    missing: ['gateway-go'],
  });
});

test('AC-4.d: wf start whose prepareEnv and checkEnv both throw reports env.missing []', () => {
  assert.deepEqual(startWithStub("throw new Error('boom-check-env');"), {
    done: [],
    warnings: ['boom-prepare-env'],
    missing: [],
  });
});

// ------------------------------------------------------------------ AC-2.i: temp dirs ignored

test('AC-2.i: the temp dirs prepare builds beside a target (.<name>.tmp-<pid>-<hex>) are ignored by git', () => {
  for (const p of ['.gateway-go.tmp-4242-a1b2c3', 'server/.node_modules.tmp-4242-a1b2c3', 'e2e/.node_modules.tmp-7-ffffff']) {
    const r = spawnSync('git', ['check-ignore', '-q', '--no-index', p], { cwd: REPO, encoding: 'utf8' });
    assert.equal(r.status, 0, `${p} is not ignored: ${r.stderr}`);
  }
  const tracked = spawnSync('git', ['ls-files', '-ci', '--exclude-standard'], { cwd: REPO, encoding: 'utf8' });
  assert.equal(tracked.status, 0, tracked.stderr);
  assert.deepEqual(tracked.stdout.split('\n').filter((l) => /\.tmp-/.test(l)), [], 'the pattern hides nothing tracked');
});

// ------------------------------------------------------------------ AC-7.a on the principal

test('AC-7.a: run.mjs refusing on the principal cites git submodule update --init --recursive, not --prepare', () => {
  const dir = base('runmain');
  const main = join(dir, 'main');
  mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  put(join(main, '.gitmodules'), '[submodule "gateway-go"]\n\tpath = gateway-go\n\turl = https://example.invalid/e.git\n');
  put(join(main, 'e2e', 'package.json'), '{"name":"e2e"}');
  git(main, 'add', '.');
  git(main, 'commit', '-q', '-m', 'init');
  mkdirSync(join(main, 'gateway-go'));
  put(join(main, 'e2e', 'node_modules', 'a', 'i.js'));
  mkdirSync(join(main, 'scripts', 'e2e'), { recursive: true });
  cpSync(join(REPO, 'scripts', 'e2e', 'run.mjs'), join(main, 'scripts', 'e2e', 'run.mjs'));
  cpSync(HOOKS, join(main, '.claude', 'hooks'), { recursive: true });
  const bin = join(dir, 'bin');
  const log = join(dir, 'docker.log');
  put(join(bin, 'docker'), `#!/bin/sh\necho "$@" >> "${log}"\nexit 1\n`);
  chmodSync(join(bin, 'docker'), 0o755);
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  delete env.E2E_IMAGE_REGISTRY;
  const r = spawnSync(process.execPath, ['scripts/e2e/run.mjs'], { cwd: main, env, encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /gateway-go/);
  assert.match(r.stderr, /git submodule update --init --recursive/);
  assert.doesNotMatch(r.stderr, /--prepare/);
  assert.ok(!existsSync(log), 'docker never ran');
});
