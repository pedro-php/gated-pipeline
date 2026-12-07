// Fix gateway-go-worktree-precondition — `worktree-env.mjs` checkEnv + CLI.
// Rows come from spec-rows/gateway-go-worktree-precondition.json (specRows).
// Run: node --test .claude/hooks/worktree-env-check.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkEnv, prepareEnv } from './worktree-env.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SLUG = 'gateway-go-worktree-precondition';
const CLI = join(dirname(fileURLToPath(import.meta.url)), 'worktree-env.mjs');

const git = (cwd, ...args) =>
  spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
const put = (file, text = 'x') => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};

// A submodule checkout: content files plus a `.git` marker (which never counts as content).
function fillSub(dir, nested) {
  put(join(dir, 'a.txt'));
  put(join(dir, '.git'), 'gitdir: elsewhere\n');
  if (nested) {
    put(join(dir, '.gitmodules'), '[submodule "gateway-lib"]\n\tpath = gateway-lib\n\turl = https://example.invalid/w.git\n');
    mkdirSync(join(dir, 'gateway-lib'), { recursive: true });
  }
}
// The main checkout's submodule as a real git repo whose content is tracked (`git ls-files`), as
// `prepareEnv` copies only tracked files (AC-2.g); `gateway-lib` is a nested repo, tracked
// by `gateway-go` as a gitlink, like a real nested submodule.
function repoSub(dir, paths) {
  rmSync(join(dir, '.git'), { force: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', ...paths);
  git(dir, 'commit', '-q', '-m', 'init');
}
function fillEvo(root, evo, lib = 'full', repo = false) {
  const dir = join(root, 'gateway-go');
  mkdirSync(dir, { recursive: true });
  evo === 'full' && fillSub(dir, true);
  evo === 'full' && lib === 'full' && fillSub(join(dir, 'gateway-lib'), false);
  if (!repo || evo !== 'full') return;
  lib === 'full' && repoSub(join(dir, 'gateway-lib'), ['a.txt']);
  repoSub(dir, ['a.txt', '.gitmodules', ...(lib === 'full' ? ['gateway-lib'] : [])]);
}
// Real node_modules (entry `a`, `.prisma` in server, plus `extra`) in every module dir of the fixture.
function fillModules(root, { without = {}, extra = [] } = {}) {
  for (const m of ['server', 'socket', 'e2e']) {
    const entries = ['a', ...extra.filter((x) => x.mod === m).map((x) => x.name), ...(m === 'server' ? ['.prisma'] : [])];
    mkdirSync(join(root, m, 'node_modules'), { recursive: true });
    for (const e of entries) (without[m] ?? []).includes(e) || put(join(root, m, 'node_modules', e, 'i.js'));
  }
}

// The main checkout (a real git repo) and, unless `asMain`, a real `git worktree` of it, built from the row's columns.
function build({ treeText, mainText, asMain = false, evoTree, libTree = 'full', evoMain = 'full' }) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wenv-')));
  const main = join(dir, 'main');
  mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  put(join(main, '.gitmodules'), '[submodule "gateway-go"]\n\tpath = gateway-go\n\turl = https://example.invalid/e.git\n');
  for (const m of ['server', 'socket', 'landing', 'e2e']) put(join(main, m, 'package.json'), '{"name":"' + m + '"}');
  git(main, 'add', '.');
  git(main, 'commit', '-q', '-m', 'init');
  const noPrisma = /without `\.prisma`/.test(mainText);
  const hasX = /with `x`/.test(mainText);
  const extra = hasX ? [{ mod: 'socket', name: 'x' }] : [];
  fillEvo(main, asMain ? evoTree : evoMain, asMain ? libTree : 'full', !asMain);
  fillModules(main, { without: noPrisma ? { server: ['.prisma'] } : {}, extra });
  let tree = main;
  if (!asMain) {
    tree = join(dir, 'tree');
    git(main, 'worktree', 'add', '-q', '-b', 'item', tree);
    fillEvo(tree, evoTree, libTree);
    const lacksX = /without the entry `x`/.test(treeText);
    fillModules(tree, { without: { ...(lacksX ? { socket: ['x'] } : {}), ...(noPrisma ? { server: ['.prisma'] } : {}) }, extra });
  }
  return { main, tree, dir };
}

function applyTree(tree, text) {
  if (/module dir `socket` without `node_modules`/.test(text)) rmSync(join(tree, 'socket', 'node_modules'), { recursive: true });
  if (/`server\/node_modules` is a symlink/.test(text)) {
    rmSync(join(tree, 'server', 'node_modules'), { recursive: true });
    symlinkSync(join(tree, '..', 'nowhere-at-all'), join(tree, 'server', 'node_modules'));
  }
  if (/`\.prisma` is a symlink/.test(text)) {
    const p = join(tree, 'server', 'node_modules', '.prisma');
    rmSync(p, { recursive: true });
    mkdirSync(join(tree, '..', 'elsewhere'), { recursive: true });
    symlinkSync(join(tree, '..', 'elsewhere'), p);
  }
  if (/`server\/node_modules` absent, `e2e\/node_modules` absent/.test(text)) {
    rmSync(join(tree, 'server', 'node_modules'), { recursive: true });
    rmSync(join(tree, 'e2e', 'node_modules'), { recursive: true });
  }
}

function evoState(text) {
  return {
    evoTree: /`gateway-go\/` empty/.test(text) ? 'empty' : 'full',
    libTree: /`gateway-lib` empty/.test(text) ? 'empty' : 'full',
  };
}
const isMainTree = (text) => /^tree = main checkout/.test(text);
const scopeOf = (text) => (/scope: "e2e"/.test(text) ? 'e2e' : undefined);

for (const row of specRows('gateway-go-worktree-precondition', 'AC-1')) {
  test(`AC-1.${row.ex}: checkEnv missing — ${row['expected: missing']}`, () => {
    const t = row.tree;
    const { main, tree } = build({ treeText: t, mainText: row['main checkout'], asMain: isMainTree(t), ...evoState(t) });
    applyTree(tree, t);
    const res = checkEnv(tree, { main, scope: scopeOf(t) });
    assert.equal(res.ok, res.missing.length === 0);
    const m = res.missing;
    const e = row['expected: missing'];
    switch (row.ex) {
      case 'a':
        assert.ok(m.includes('gateway-go'), JSON.stringify(m));
        assert.ok(!m.includes('gateway-go/gateway-lib'), JSON.stringify(m));
        break;
      case 'b':
        assert.ok(m.includes('gateway-go/gateway-lib'), JSON.stringify(m));
        assert.ok(!m.includes('gateway-go'), JSON.stringify(m));
        break;
      case 'c':
      case 'j':
        assert.deepEqual(m, []);
        assert.equal(res.ok, true);
        break;
      case 'd':
      case 'f':
      case 'g':
      case 'h':
      case 'k':
        assert.ok(m.includes(e.match(/`([^`]+)`/)[1]), `${e} :: ${JSON.stringify(m)}`);
        break;
      case 'e':
        assert.ok(!m.some((x) => x.includes('landing')), JSON.stringify(m));
        break;
      case 'i':
        assert.ok(!m.some((x) => x.includes('.prisma')), JSON.stringify(m));
        break;
      case 'l':
        assert.ok(!m.some((x) => x.includes('(shared)')), JSON.stringify(m));
        break;
      case 'm':
        assert.deepEqual(m, ['e2e/node_modules']);
        break;
      default:
        assert.fail(`row ${row.ex} has no assertion`);
    }
  });
}

for (const row of specRows('gateway-go-worktree-precondition', 'AC-6')) {
  test(`AC-6.${row.ex}: CLI ${row.argv} → exit ${row['expected: exit']}, ${row['expected: stdout']}`, () => {
    const env = row.environment;
    const prepare = /--prepare/.test(row.argv);
    const { main, tree } = build({
      treeText: env,
      mainText: '',
      asMain: !prepare,
      evoTree: /`gateway-go\/` empty/.test(env) ? 'empty' : 'full',
      evoMain: /main checkout empty/.test(env) ? 'empty' : 'full',
    });
    void main;
    const r = spawnSync(process.execPath, [CLI, ...(prepare ? ['--prepare'] : [])], { cwd: tree, encoding: 'utf8' });
    const detail = `stdout=${r.stdout} stderr=${r.stderr}`;
    assert.equal(r.status, Number(row['expected: exit']), detail);
    let out;
    assert.doesNotThrow(() => (out = JSON.parse(r.stdout)), detail);
    switch (row.ex) {
      case 'a':
        assert.equal(out.ok, true);
        assert.deepEqual(out.missing, []);
        break;
      case 'b':
        assert.ok(out.missing.includes('gateway-go'), detail);
        assert.deepEqual(readdirSync(join(tree, 'gateway-go')), [], 'nothing created');
        break;
      case 'c':
        assert.ok(out.done.includes('gateway-go'), detail);
        break;
      case 'd':
        assert.ok(out.missing.includes('gateway-go'), detail);
        break;
      default:
        assert.fail(`row ${row.ex} has no assertion`);
    }
  });
}

test('R-4: no item of missing/warnings holds the absolute path of the main checkout or of the tree', () => {
  let items = 0;
  const clean = (item, paths, label) => {
    items += 1;
    for (const p of paths) assert.ok(!item.includes(p), `${label}: ${item}`);
  };
  for (const row of specRows('gateway-go-worktree-precondition', 'AC-1')) {
    const t = row.tree;
    const { main, tree, dir } = build({ treeText: t, mainText: row['main checkout'], asMain: isMainTree(t), ...evoState(t) });
    applyTree(tree, t);
    const res = checkEnv(tree, { main, scope: scopeOf(t) });
    for (const item of res.missing) clean(item, [main, tree, dir], row.ex);
  }
  // prepare with a runner that always fails: warnings and missing stay relative too
  const { main, tree, dir } = build({ treeText: '', mainText: '', evoTree: 'empty' });
  rmSync(join(tree, 'socket', 'node_modules'), { recursive: true });
  const res = prepareEnv(tree, { main, run: () => ({ status: 1 }) });
  for (const item of [...res.missing, ...res.warnings]) clean(item, [main, tree, dir], 'prepare');
  assert.ok(items > 0, 'vacuous: no item was checked');
});

// ================================================================ escape-transferir-e-fork-velho-e2e
// AC-3 (checkEnv accuses stale copies), R-4 (tree = main checkout is never stale), R-5 (no leaks).
const S2 = 'escape-transferir-e-fork-velho-e2e';
const A3 = 'a'.repeat(40);
const B3 = 'b'.repeat(40);
const head3 = (dir) => git(dir, 'rev-parse', 'HEAD').stdout.trim();
const ticks3 = (text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);

// A main checkout with a real `gateway-go` repo (commit A, nested lib at L1) and a worktree whose copy
// is built from the row letter. Returns the sha of A and L1 too.
function world3(ex) {
  const asMain = ex === 'i';
  const w = build({
    treeText: asMain ? 'tree = main checkout' : '',
    mainText: '',
    asMain,
    evoTree: ex === 'j' ? 'empty' : 'full',
    libTree: ex === 'j' ? 'empty' : 'full',
  });
  const evoT = join(w.tree, 'gateway-go');
  const evoM = join(w.main, 'gateway-go');
  if (asMain) {
    rmSync(join(evoT, '.git'), { force: true });
    put(join(evoT, 'a.txt'), 'b-head');
    git(evoT, 'init', '-q', '-b', 'main');
    git(evoT, 'add', 'a.txt');
    git(evoT, 'commit', '-q', '-m', 'B');
    git(w.main, 'update-index', '--add', '--cacheinfo', `160000,${A3},gateway-go`);
    return { ...w, A: A3, L1: null, evoT };
  }
  const A = head3(evoM);
  const L1 = head3(join(evoM, 'gateway-lib'));
  if (ex === 'q') rmSync(join(evoM, '.git'), { recursive: true, force: true });
  if (ex !== 'g') git(w.tree, 'update-index', '--add', '--cacheinfo', `160000,${A},gateway-go`);
  if (ex === 'j') return { ...w, A, L1, evoT };
  const lib = join(evoT, 'gateway-lib');
  if (ex !== 'p') {
    rmSync(join(evoT, '.git'), { force: true });
    rmSync(join(lib, '.git'), { force: true });
    put(join(lib, '.worktree-gitlink'), `${ex === 'h' ? 'c'.repeat(40) : L1}\n`);
  }
  if (ex === 'f') {
    rmSync(join(evoT, '.git'), { force: true });
    git(evoT, 'init', '-q', '-b', 'main');
  }
  const markers = {
    a: `${A}\n`, c: `${B3}\n`, d: '', e: '"xyz"', h: `${A}\n`, k: `${B3}\n`, l: `${A.toUpperCase()}\n`,
    m: `${A.slice(0, 7)}\n`, n: `${A}\r\n`, o: A, q: `${B3}\n`,
  };
  if (ex in markers) put(join(evoT, '.worktree-gitlink'), markers[ex]);
  return { ...w, A, L1, evoT };
}

for (const row of specRows('escape-transferir-e-fork-velho-e2e', 'AC-3')) {
  test(`${S2} AC-3.${row.ex}: checkEnv stale copies — ${row['expected: `missing`']} / ok ${row['expected: `ok`']}`, () => {
    const w = world3(row.ex);
    const scope = row.scope.replaceAll('`', '') === 'e2e' ? 'e2e' : undefined;
    const res = checkEnv(row.ex === 'i' ? w.main : w.tree, { main: w.main, scope });
    const m = res.missing;
    const e = row['expected: `missing`'];
    const detail = `${e} :: ${JSON.stringify(m)}`;
    const t = ticks3(e);
    if (/^no item with/.test(e)) assert.ok(!m.some((x) => x.includes('gateway-go')), detail);
    else if (/^no item ends/.test(e)) assert.ok(!m.some((x) => x.endsWith('(outdated)')), detail);
    else {
      assert.ok(m.includes(t[0]), detail);
      if (/does not contain/.test(e)) assert.ok(!m.includes(t[1]), detail);
    }
    assert.equal(res.ok, row['expected: `ok`'] === 'true', `ok :: ${detail}`);
  });
}

test(`${S2} R-4: a tree equal to the main checkout never has an (outdated) item`, () => {
  // not vacuous: the very same copy in a worktree IS accused
  const stale = world3('b');
  assert.ok(checkEnv(stale.tree, { main: stale.main }).missing.includes('gateway-go (outdated)'));
  const variants = [
    () => {},
    (w) => put(join(w.evoT, '.worktree-gitlink'), `${B3}\n`),
    (w) => rmSync(join(w.evoT, '.git'), { recursive: true, force: true }),
    (w) => { rmSync(join(w.evoT, '.git'), { recursive: true, force: true }); put(join(w.evoT, '.worktree-gitlink'), ''); },
    (w) => { rmSync(w.evoT, { recursive: true }); mkdirSync(w.evoT); },
  ];
  for (const [i, mut] of variants.entries()) {
    const w = world3('i');
    mut(w);
    for (const scope of [undefined, 'e2e']) {
      const res = checkEnv(w.main, { main: w.main, scope });
      assert.ok(!res.missing.some((x) => x.endsWith('(outdated)')), `variant ${i}: ${JSON.stringify(res.missing)}`);
    }
  }
});

test(`${S2} R-5: stale labels carry no absolute path, URL, credential or git output`, () => {
  let accused = 0;
  for (const ex of ['b', 'c', 'd', 'h', 'q']) {
    const w = world3(ex);
    const res = checkEnv(w.tree, { main: w.main });
    for (const x of [...res.missing, ...(res.warnings ?? [])]) {
      if (x.endsWith('(outdated)')) accused += 1;
      for (const bad of [w.main, w.tree, w.dir, 'example.invalid', 'fatal:', 'error:', '@']) assert.ok(!x.includes(bad), `${ex}: ${x}`);
    }
  }
  assert.ok(accused >= 5, `only ${accused} stale labels seen`);
});

// ---------------------------------------------------------------- a nested copy across the swap of its stale parent
import { readFileSync, existsSync } from 'node:fs';

const EVO_MODS4 = '[submodule "gateway-go"]\n\tpath = gateway-go\n\turl = https://example.invalid/e.git\n';
const LIB_MODS4 = '[submodule "gateway-lib"]\n\tpath = gateway-lib\n\turl = https://example.invalid/w.git\n';
const commit4 = (cwd, msg, ...paths) => {
  git(cwd, 'add', ...paths);
  git(cwd, 'commit', '-q', '-m', msg);
  return head3(cwd);
};
// The main checkout's gateway-go at A0 (lib at L1), then A (lib at L1, or at L2 with `libMoves`); the tree
// prepared at A0, a local `.env` put in its lib copy, then pointed at A.
function nestedSwapWorld(libMoves) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wenv-nested-')));
  const main = join(dir, 'main');
  const evo = join(main, 'gateway-go');
  const lib = join(evo, 'gateway-lib');
  mkdirSync(lib, { recursive: true });
  for (const d of [main, evo, lib]) git(d, 'init', '-q', '-b', 'main');
  put(join(main, '.gitmodules'), EVO_MODS4);
  commit4(main, 'init', '.gitmodules');
  put(join(lib, 'lib.txt'), 'lib L1');
  const L1 = commit4(lib, 'L1', 'lib.txt');
  put(join(evo, '.gitmodules'), LIB_MODS4);
  put(join(evo, 'v.txt'), 'A0');
  commit4(evo, 'A0', '.gitmodules', 'v.txt', 'gateway-lib');
  const A0 = head3(evo);
  let L2 = null;
  if (libMoves) {
    put(join(lib, 'lib.txt'), 'lib L2');
    L2 = commit4(lib, 'L2', 'lib.txt');
  }
  put(join(evo, 'v.txt'), 'A');
  const A = commit4(evo, 'A', 'v.txt', 'gateway-lib');
  const tree = join(dir, 'tree');
  mkdirSync(join(tree, 'gateway-go'), { recursive: true });
  git(tree, 'init', '-q', '-b', 'item');
  put(join(tree, '.gitmodules'), EVO_MODS4);
  const link = (sha) => git(tree, 'update-index', '--add', '--cacheinfo', `160000,${sha},gateway-go`);
  const prep = (opts = {}) => prepareEnv(tree, { main, run: () => ({ status: 0 }), ...opts });
  link(A0);
  prep();
  const libT = join(tree, 'gateway-go', 'gateway-lib');
  assert.equal(readFileSync(join(libT, '.worktree-gitlink'), 'utf8'), `${L1}\n`);
  put(join(libT, '.env'), 'SECRET=local');
  link(A);
  assert.ok(checkEnv(tree, { main }).missing.includes('gateway-go (outdated)'));
  return { dir, main, tree, libT, prep, L1, L2 };
}
const tmpLeft = (dir) => readdirSync(dir).filter((n) => n.includes('.tmp-'));

test(`${S2} AC-4: swapping a stale parent keeps the local files of its nested copy when the nested gitlink does not change`, () => {
  const w = nestedSwapWorld(false);
  try {
    const res = w.prep({ replaceStale: true });
    assert.ok(res.done.includes('gateway-go'), JSON.stringify(res));
    assert.equal(readFileSync(join(w.tree, 'gateway-go', 'v.txt'), 'utf8'), 'A');
    assert.equal(existsSync(join(w.libT, '.env')) && readFileSync(join(w.libT, '.env'), 'utf8'), 'SECRET=local', JSON.stringify(res));
    assert.equal(readFileSync(join(w.libT, '.worktree-gitlink'), 'utf8'), `${w.L1}\n`);
    assert.ok(!res.warnings.some((x) => x.includes('discarded in the swap')), JSON.stringify(res.warnings));
    assert.deepEqual([...tmpLeft(w.tree), ...tmpLeft(join(w.tree, 'gateway-go'))], []);
    assert.deepEqual(checkEnv(w.tree, { main: w.main }).missing, []);
  } finally {
    rmSync(w.dir, { recursive: true, force: true });
  }
});

test(`${S2} AC-4: swapping a stale parent names the local files of its nested copy when the nested gitlink changes too`, () => {
  const w = nestedSwapWorld(true);
  try {
    const res = w.prep({ replaceStale: true });
    assert.ok(res.done.includes('gateway-go') && res.done.includes('gateway-go/gateway-lib'), JSON.stringify(res));
    assert.equal(readFileSync(join(w.libT, 'lib.txt'), 'utf8'), 'lib L2');
    assert.equal(readFileSync(join(w.libT, '.worktree-gitlink'), 'utf8'), `${w.L2}\n`);
    assert.equal(existsSync(join(w.libT, '.env')), false);
    assert.ok(res.warnings.includes('gateway-go/gateway-lib: discarded in the swap: .env'), JSON.stringify(res.warnings));
    assert.deepEqual([...tmpLeft(w.tree), ...tmpLeft(join(w.tree, 'gateway-go'))], []);
    assert.deepEqual(checkEnv(w.tree, { main: w.main }).missing, []);
  } finally {
    rmSync(w.dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- symlinks of the old copy across a stale swap (R-9, R-1)
import { lstatSync } from 'node:fs';

// The main checkout's gateway-go at A0 (`oldFiles`, plus `oldLinks`: path → absolute link to `<dir>/<to>`),
// then at A, where those are gone and `nested` is a submodule (lib at L1, in A's `.gitmodules`) next to
// `newLinks`. `around` = files written under the temp dir first (the folders the links lead to). The tree
// is prepared at A0, then pointed at A; the swap is the test's.
function linkSwapWorld({ nested, oldLinks = {}, oldFiles = {}, newLinks = {}, around = {} }) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wenv-link-')));
  const main = join(dir, 'main');
  const evo = join(main, 'gateway-go');
  mkdirSync(evo, { recursive: true });
  for (const [rel, text] of Object.entries(around)) put(join(dir, rel), text);
  for (const d of [main, evo]) git(d, 'init', '-q', '-b', 'main');
  put(join(main, '.gitmodules'), EVO_MODS4);
  commit4(main, 'init', '.gitmodules');
  const links = (map) =>
    Object.entries(map).map(([rel, to]) => {
      symlinkSync(join(dir, to), join(evo, rel));
      return rel;
    });
  for (const [rel, text] of Object.entries(oldFiles)) put(join(evo, rel), text);
  put(join(evo, 'v.txt'), 'A0');
  commit4(evo, 'A0', 'v.txt', ...Object.keys(oldFiles), ...links(oldLinks));
  const A0 = head3(evo);
  git(evo, 'rm', '-q', '-r', '--', ...Object.keys(oldFiles), ...Object.keys(oldLinks));
  const lib = join(evo, nested);
  mkdirSync(lib, { recursive: true });
  git(lib, 'init', '-q', '-b', 'main');
  put(join(lib, 'lib.txt'), 'lib L1');
  const L1 = commit4(lib, 'L1', 'lib.txt');
  put(join(evo, '.gitmodules'), `[submodule "${nested}"]\n\tpath = ${nested}\n\turl = https://example.invalid/w.git\n`);
  put(join(evo, 'v.txt'), 'A');
  commit4(evo, 'A', 'v.txt', '.gitmodules', nested, ...links(newLinks));
  const A = head3(evo);
  const tree = join(dir, 'tree');
  mkdirSync(join(tree, 'gateway-go'), { recursive: true });
  git(tree, 'init', '-q', '-b', 'item');
  put(join(tree, '.gitmodules'), EVO_MODS4);
  const link = (sha) => git(tree, 'update-index', '--add', '--cacheinfo', `160000,${sha},gateway-go`);
  const prep = (opts = {}) => prepareEnv(tree, { main, run: () => ({ status: 0 }), ...opts });
  link(A0);
  prep();
  for (const rel of Object.keys(oldLinks)) assert.ok(lstatSync(join(tree, 'gateway-go', rel)).isSymbolicLink(), rel);
  link(A);
  assert.ok(checkEnv(tree, { main }).missing.includes('gateway-go (outdated)'));
  return { dir, main, tree, evoT: join(tree, 'gateway-go'), prep, L1 };
}

test('escape-transferir-e-fork-velho-e2e R-9: a stale swap never moves a folder reached through a symlinked parent of the old copy, outside the tree or in the main checkout', () => {
  for (const to of ['outside/victim', 'main/keep']) {
    const w = linkSwapWorld({ nested: 'a/lib', oldLinks: { a: to }, around: { [`${to}/lib/secret.txt`]: 'keep me' } });
    try {
      const res = w.prep({ replaceStale: true });
      const detail = `${to}: ${JSON.stringify(res)}`;
      assert.equal(readFileSync(join(w.dir, to, 'lib', 'secret.txt'), 'utf8'), 'keep me', detail);
      assert.deepEqual(readdirSync(join(w.dir, to, 'lib')), ['secret.txt'], detail);
      assert.ok(res.done.includes('gateway-go') && res.done.includes('gateway-go/a/lib'), detail);
      assert.ok(lstatSync(join(w.evoT, 'a')).isDirectory(), detail);
      assert.equal(readFileSync(join(w.evoT, 'a', 'lib', 'lib.txt'), 'utf8'), 'lib L1', detail);
      assert.equal(readFileSync(join(w.evoT, 'a', 'lib', '.worktree-gitlink'), 'utf8'), `${w.L1}\n`, detail);
      assert.equal(existsSync(join(w.evoT, 'a', 'lib', 'secret.txt')), false, detail);
      assert.ok(res.warnings.includes('gateway-go: discarded in the swap: a'), detail);
      assert.deepEqual([...tmpLeft(w.tree), ...tmpLeft(w.evoT), ...tmpLeft(join(w.evoT, 'a'))], [], detail);
      assert.deepEqual(checkEnv(w.tree, { main: w.main }).missing, [], detail);
    } finally {
      rmSync(w.dir, { recursive: true, force: true });
    }
  }
});

test('escape-transferir-e-fork-velho-e2e R-9: a symlink of the old copy at a nested submodule path is not carried — the submodule is filled from its gitlink, and what a link replaces or hides is named among the discarded', () => {
  const w = linkSwapWorld({
    nested: 'lib',
    oldLinks: { lib: 'outside/victim' },
    oldFiles: { 'd/x.txt': 'old d' },
    newLinks: { d: 'outside/other' },
    around: { 'outside/victim/lib.txt': 'outside', 'outside/other/x.txt': 'other' },
  });
  try {
    const res = w.prep({ replaceStale: true });
    const detail = JSON.stringify(res);
    assert.ok(res.done.includes('gateway-go') && res.done.includes('gateway-go/lib'), detail);
    assert.ok(lstatSync(join(w.evoT, 'lib')).isDirectory(), detail);
    assert.equal(readFileSync(join(w.evoT, 'lib', 'lib.txt'), 'utf8'), 'lib L1', detail);
    assert.equal(readFileSync(join(w.evoT, 'lib', '.worktree-gitlink'), 'utf8'), `${w.L1}\n`, detail);
    assert.ok(lstatSync(join(w.evoT, 'd')).isSymbolicLink(), detail);
    assert.equal(readFileSync(join(w.dir, 'outside', 'victim', 'lib.txt'), 'utf8'), 'outside', detail);
    assert.equal(readFileSync(join(w.dir, 'outside', 'other', 'x.txt'), 'utf8'), 'other', detail);
    assert.ok(res.warnings.includes('gateway-go: discarded in the swap: d/x.txt, lib'), detail);
    assert.deepEqual([...tmpLeft(w.tree), ...tmpLeft(w.evoT)], [], detail);
    assert.deepEqual(checkEnv(w.tree, { main: w.main }).missing, [], detail);
  } finally {
    rmSync(w.dir, { recursive: true, force: true });
  }
});
