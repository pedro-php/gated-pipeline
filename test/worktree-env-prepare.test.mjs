// Fix gateway-go-worktree-precondition — `worktree-env.mjs` prepareEnv (AC-2, AC-3, R-1..R-3).
// Rows come from spec-rows/gateway-go-worktree-precondition.json (specRows).
// Run: node --test .claude/hooks/worktree-env-prepare.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  mkdtempSync, mkdirSync, writeFileSync, symlinkSync, readdirSync, realpathSync,
  lstatSync, readlinkSync, readFileSync, existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { checkEnv, prepareEnv } from './worktree-env.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SLUG = 'gateway-go-worktree-precondition';

const git = (cwd, ...args) =>
  spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
const put = (file, text = 'x') => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const ticks = (text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
const isLink = (p) => lstatSync(p).isSymbolicLink();
const isRealDir = (p) => lstatSync(p).isDirectory();
const gone = (p) => { try { lstatSync(p); return false; } catch { return true; } };

// Snapshot without following symlinks; `.git` directories are listed but not entered.
function snap(root) {
  const out = {};
  const walk = (d, rel) => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      const r = rel ? `${rel}/${n}` : n;
      const st = lstatSync(p);
      if (st.isSymbolicLink()) out[r] = `link:${readlinkSync(p)}`;
      else if (st.isDirectory()) {
        out[r] = 'dir';
        n === '.git' || walk(p, r);
      } else out[r] = `file:${readFileSync(p, 'utf8')}`;
    }
  };
  walk(root, '');
  return out;
}

const mkRun = (result = { status: 0 }) => {
  const calls = [];
  const run = (argv, cwd) => {
    calls.push({ argv, cwd });
    if (typeof result === 'function') return result();
    return result;
  };
  return { calls, run };
};

// The main checkout's submodule: a real git repo with tracked files, an ignored `.env`, an untracked file,
// a tracked symlink and a nested submodule `gateway-lib` that is a git repo too.
function mkEvo(dir) {
  const lib = join(dir, 'gateway-lib');
  put(join(lib, 'lib.txt'), 'lib');
  git(lib, 'init', '-q', '-b', 'main');
  git(lib, 'add', '.');
  git(lib, 'commit', '-q', '-m', 'lib');
  put(join(dir, 'a.txt'), 'a');
  put(join(dir, 'docs', 'b.txt'), 'b');
  symlinkSync('../README.md', join(dir, 'docs', 'l'));
  put(join(dir, '.gitignore'), '.env\n');
  put(join(dir, '.gitmodules'), '[submodule "gateway-lib"]\n\tpath = gateway-lib\n\turl = https://example.invalid/w.git\n');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', 'a.txt', 'docs', '.gitignore', '.gitmodules', 'gateway-lib');
  git(dir, 'commit', '-q', '-m', 'evo');
  put(join(dir, '.env'), 'SECRET');
  put(join(dir, 'build', 'x.bin'), 'bin');
  return git(dir, 'rev-parse', 'HEAD').stdout.trim();
}
const DEFAULT_GITLINK = 'b'.repeat(40);

// World: a main checkout (real git repo) and a real `git worktree` of it.
//   evoTree: 'empty' | 'marker' | 'full'; libTree: 'empty' | 'full' (when evoTree is 'full');
//   evoMain: 'full' | 'empty'; gitlink: sha for the tree index (default: the main checkout's HEAD).
function world({ evoTree = 'full', libTree = 'full', evoMain = 'full', gitlink, leftover = false } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'wprep-')));
  const main = join(base, 'main');
  mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  put(join(main, '.gitmodules'), '[submodule "gateway-go"]\n\tpath = gateway-go\n\turl = https://example.invalid/e.git\n');
  put(join(main, 'README.md'), 'r');
  for (const m of ['server', 'socket', 'landing', 'e2e']) put(join(main, m, 'package.json'), `{"name":"${m}"}`);
  git(main, 'add', '.');
  git(main, 'commit', '-q', '-m', 'init');
  const evoMainDir = join(main, 'gateway-go');
  mkdirSync(evoMainDir);
  let head = DEFAULT_GITLINK;
  if (evoMain === 'full') head = mkEvo(evoMainDir);
  const tree = join(base, 'tree');
  git(main, 'worktree', 'add', '-q', '-b', 'item', tree);
  const evo = join(tree, 'gateway-go');
  mkdirSync(evo);
  if (evoTree === 'marker') put(join(evo, 'marker.txt'), 'm');
  if (evoTree === 'full') {
    put(join(evo, 'a.txt'), 'tree-a');
    put(join(evo, 'keep.txt'), 'keep');
    put(join(evo, '.git'), 'gitdir: elsewhere\n');
    put(join(evo, '.gitmodules'), '[submodule "gateway-lib"]\n\tpath = gateway-lib\n\turl = https://example.invalid/w.git\n');
    mkdirSync(join(evo, 'gateway-lib'));
    if (libTree === 'full') {
      put(join(evo, 'gateway-lib', 'lib.txt'), 'tree-lib');
      put(join(evo, 'gateway-lib', '.git'), 'gitdir: elsewhere\n');
    }
  }
  git(tree, 'update-index', '--add', '--cacheinfo', `160000,${gitlink ?? head},gateway-go`);
  if (leftover) put(join(tree, '.gateway-go.tmp-abandoned', 'stale.txt'), 'stale');
  return { base, main, tree, evo, head };
}

// ---------------------------------------------------------------- AC-2
const evoSnapExcept = (s, prefix) => Object.fromEntries(Object.entries(s).filter(([k]) => !k.startsWith(prefix)));

for (const row of specRows('gateway-go-worktree-precondition', 'AC-2')) {
  test(`AC-2.${row.ex}: prepareEnv submodules — ${row['expected: return']}`, () => {
    const t = row['tree'];
    const p = row['main checkout'];
    const w = world({
      evoTree: /^`gateway-go\/` empty/.test(t) ? 'empty' : /marker/.test(t) ? 'marker' : 'full',
      libTree: /`gateway-lib` empty/.test(t) ? 'empty' : 'full',
      evoMain: /^also empty/.test(p) ? 'empty' : 'full',
      gitlink: /gitlink `A`/.test(t) ? 'a'.repeat(40) : undefined,
      leftover: /interrupted/.test(t),
    });
    const before = snap(w.tree);
    const mainBefore = snap(w.main);
    const { run } = mkRun();
    const res = prepareEnv(w.tree, { main: w.main, run });
    const after = snap(w.tree);
    assert.ok(Array.isArray(res.warnings), 'warnings is always an array');
    assert.ok(Array.isArray(res.done) && Array.isArray(res.missing));
    assert.deepEqual(snap(w.main), mainBefore, 'main checkout untouched');
    const evoKeys = Object.keys(after).filter((k) => k.startsWith('gateway-go/'));
    switch (row.ex) {
      case 'a':
        for (const f of ['a.txt', 'docs/b.txt', '.gitignore', '.gitmodules', 'gateway-lib/lib.txt'])
          assert.ok(`gateway-go/${f}` in after, `missing ${f}`);
        assert.equal(after['gateway-go/a.txt'], 'file:a');
        assert.equal(after['gateway-go/gateway-lib/lib.txt'], 'file:lib');
        assert.ok(!evoKeys.some((k) => k.split('/').pop() === '.git'), `a .git was copied: ${evoKeys}`);
        assert.ok(res.done.includes('gateway-go') && res.done.includes('gateway-go/gateway-lib'), JSON.stringify(res.done));
        assert.ok(!res.missing.includes('gateway-go') && !res.missing.includes('gateway-go/gateway-lib'), JSON.stringify(res.missing));
        break;
      case 'b':
        assert.equal(after['gateway-go/marker.txt'], 'file:m');
        assert.deepEqual(evoKeys, ['gateway-go/marker.txt']);
        assert.ok(!res.done.includes('gateway-go'), JSON.stringify(res.done));
        break;
      case 'c':
        assert.equal(after['gateway-go/gateway-lib/lib.txt'], 'file:lib');
        assert.ok(!evoKeys.some((k) => k.split('/').pop() === '.git' && k !== 'gateway-go/.git' && k !== 'gateway-go/gateway-lib/.git'));
        assert.deepEqual(evoSnapExcept(after, 'gateway-go/gateway-lib/'), evoSnapExcept(before, 'gateway-go/gateway-lib/'));
        assert.deepEqual(res.done.filter((d) => d.startsWith('gateway-go')), ['gateway-go/gateway-lib']);
        break;
      case 'd':
        assert.deepEqual(after, before, 'nothing created');
        assert.ok(res.missing.includes('gateway-go'), JSON.stringify(res.missing));
        break;
      case 'e': {
        // Superseded by escape-transferir-e-fork-velho-e2e AC-1/AC-2: the gitlink commit is materialized
        // from git objects, never the main checkout's working tree, and the gitlink × HEAD divergence warning
        // is gone. The fake gitlink `A` does not exist in the main checkout's submodule repo, which has no
        // `origin` → commit unavailable (`no origin remote`), nothing materialized.
        assert.deepEqual(evoKeys, [], 'nothing materialized for an unavailable gitlink commit');
        assert.ok(res.missing.includes('gateway-go'), JSON.stringify(res.missing));
        assert.ok(!res.done.includes('gateway-go'), JSON.stringify(res.done));
        assert.ok(!res.warnings.some((x) => x.includes(w.head.slice(0, 7))), `divergence warning still cites HEAD B: ${JSON.stringify(res.warnings)}`);
        const hit = res.warnings.filter((x) => x.startsWith(`gateway-go: commit ${'a'.repeat(7)} unavailable in the main checkout (no origin remote)`));
        assert.equal(hit.length, 1, JSON.stringify(res.warnings));
        break;
      }
      case 'f':
        assert.deepEqual(after, before);
        assert.ok(!res.done.includes('gateway-go'), JSON.stringify(res.done));
        break;
      case 'g':
        assert.equal(after['gateway-go/a.txt'], 'file:a');
        assert.ok(!('gateway-go/.env' in after), '.env copied');
        assert.ok(!('gateway-go/build/x.bin' in after) && !('gateway-go/build' in after), 'untracked build copied');
        break;
      case 'h':
        assert.ok(isLink(join(w.tree, 'gateway-go', 'docs', 'l')), 'tracked symlink must stay a symlink');
        assert.equal(readlinkSync(join(w.tree, 'gateway-go', 'docs', 'l')), '../README.md');
        break;
      case 'i':
        assert.equal(after['gateway-go/a.txt'], 'file:a');
        assert.ok(!('gateway-go/stale.txt' in after), 'leftover temp content leaked');
        assert.ok(res.done.includes('gateway-go'), JSON.stringify(res.done));
        break;
      default:
        assert.fail(`row ${row.ex} has no assertion`);
    }
  });
}

// ---------------------------------------------------------------- AC-3
const PRISMA = (p) => p.replace(/\/$/, '');
const entry = (nm, name, text = name) => put(join(nm, name, 'i.js'), text);

for (const row of specRows('gateway-go-worktree-precondition', 'AC-3')) {
  test(`AC-3.${row.ex}: prepareEnv node_modules — ${row['expected: tree after']}`, () => {
    const tt = row['tree `<dir>/node_modules`'];
    const pp = row['main checkout `<dir>/node_modules`'];
    const local = /package local/.test(tt) || 'fgjkl'.includes(row.ex);
    const dir = local ? 'server' : 'socket';
    const w = world();
    const mainNm = join(w.main, dir, 'node_modules');
    const treeNm = join(w.tree, dir, 'node_modules');
    const { calls, run } = mkRun(row.ex === 'g' ? { status: 1, stdout: 'SECRET-OUTPUT' } : { status: 0 });
    const t = ticks(pp);
    const argv = ['npm', '--prefix', 'server', 'run', 'prisma:generate'];
    const prismaEntries = () => {
      for (const e of ticks(pp).length ? ticks(pp) : ticks(specRows('gateway-go-worktree-precondition', 'AC-3').find((r) => r.ex === 'f')['main checkout `<dir>/node_modules`'])) entry(mainNm, PRISMA(e));
    };
    switch (row.ex) {
      case 'a': {
        for (const n of t) entry(mainNm, n);
        prepareEnv(w.tree, { main: w.main, run });
        assert.ok(isRealDir(treeNm) && !isLink(treeNm));
        for (const n of t) {
          assert.ok(isLink(join(treeNm, n)), n);
          assert.equal(readlinkSync(join(treeNm, n)), join(mainNm, n));
        }
        break;
      }
      case 'b': {
        const [pkg, rel, other] = t;
        const [scope] = pkg.split('/');
        put(join(w.main, 'packages', 'pkg', 'i.js'));
        put(join(w.tree, 'packages', 'pkg', 'i.js'));
        mkdirSync(join(mainNm, scope), { recursive: true });
        symlinkSync(rel, join(mainNm, pkg));
        entry(mainNm, other);
        prepareEnv(w.tree, { main: w.main, run });
        assert.ok(isRealDir(join(treeNm, scope)) && !isLink(join(treeNm, scope)));
        assert.equal(readlinkSync(join(treeNm, pkg)), rel);
        assert.equal(realpathSync(join(treeNm, pkg)), realpathSync(join(w.tree, 'packages', 'pkg')));
        assert.equal(readlinkSync(join(treeNm, other)), join(mainNm, other));
        break;
      }
      case 'c':
      case 'i': {
        const [name, target] = t;
        mkdirSync(mainNm, { recursive: true });
        symlinkSync(target, join(mainNm, name));
        prepareEnv(w.tree, { main: w.main, run });
        assert.ok(isLink(join(treeNm, name)));
        assert.equal(readlinkSync(join(treeNm, name)), join(mainNm, name));
        break;
      }
      case 'd': {
        entry(mainNm, t[0]);
        symlinkSync(mainNm, treeNm);
        const mainBefore = snap(w.main);
        prepareEnv(w.tree, { main: w.main, run });
        assert.ok(isRealDir(treeNm) && !isLink(treeNm));
        assert.equal(readlinkSync(join(treeNm, t[0])), join(mainNm, t[0]));
        assert.deepEqual(snap(w.main), mainBefore);
        assert.ok(!isLink(mainNm) && !isLink(join(mainNm, t[0])));
        break;
      }
      case 'e': {
        const [z, x] = ticks(tt);
        entry(treeNm, z, 'mine');
        entry(mainNm, x);
        prepareEnv(w.tree, { main: w.main, run });
        assert.equal(readFileSync(join(treeNm, z, 'i.js'), 'utf8'), 'mine');
        assert.ok(!isLink(join(treeNm, z)));
        assert.equal(readlinkSync(join(treeNm, x)), join(mainNm, x));
        break;
      }
      case 'f':
      case 'g': {
        prismaEntries();
        const results = row.ex === 'g'
          ? [{ status: 1, stdout: 'SECRET-OUTPUT' }, { status: null }, () => { throw new Error('SECRET-OUTPUT'); }]
          : [{ status: 0 }];
        const labels = ['exit 1', 'exit null', 'exit ?'];
        const base = ticks(row['expected: tree after']).find((x) => x.includes('failed'));
        for (const [i, result] of results.entries()) {
          const ww = i === 0 ? w : world();
          if (i > 0) for (const e of ticks(specRows('gateway-go-worktree-precondition', 'AC-3').find((r) => r.ex === 'f')['main checkout `<dir>/node_modules`'])) entry(join(ww.main, 'server', 'node_modules'), PRISMA(e));
          const nm = join(ww.tree, 'server', 'node_modules');
          const r = mkRun(result);
          let res;
          assert.doesNotThrow(() => { res = prepareEnv(ww.tree, { main: ww.main, run: r.run }); });
          assert.ok(isRealDir(join(nm, '.prisma')) && !isLink(join(nm, '.prisma')));
          assert.equal(readFileSync(join(nm, '.prisma', 'i.js'), 'utf8'), '.prisma');
          assert.ok(isRealDir(join(nm, '@prisma')) && !isLink(join(nm, '@prisma')));
          assert.ok(isRealDir(join(nm, '@prisma', 'client')) && !isLink(join(nm, '@prisma', 'client')));
          assert.equal(readFileSync(join(nm, '@prisma', 'client', 'i.js'), 'utf8'), '@prisma/client');
          assert.equal(readlinkSync(join(nm, '@prisma', 'engines')), join(ww.main, 'server', 'node_modules', '@prisma', 'engines'));
          assert.equal(r.calls.length, 1);
          assert.deepEqual(r.calls[0].argv, argv);
          assert.equal(r.calls[0].cwd, ww.tree);
          if (row.ex === 'g') {
            const expected = base.replace('exit 1', labels[i]);
            assert.ok(res.warnings.includes(expected), `${expected} :: ${JSON.stringify(res.warnings)}`);
            assert.ok(!res.warnings.some((x) => x.includes('SECRET')), 'command output leaked');
          }
        }
        void calls;
        break;
      }
      case 'h': {
        prismaEntries.call(null);
        for (const e of ticks(specRows('gateway-go-worktree-precondition', 'AC-3').find((r) => r.ex === 'f')['main checkout `<dir>/node_modules`'])) entry(mainNm, PRISMA(e));
        const before = snap(w.main);
        const beforeTree = snap(w.main);
        const r = mkRun();
        prepareEnv(w.main, { main: w.main, run: r.run });
        assert.deepEqual(snap(w.main), before);
        assert.deepEqual(snap(w.main), beforeTree);
        assert.equal(r.calls.length, 0);
        break;
      }
      case 'j': {
        const name = PRISMA(t[0]);
        entry(mainNm, name);
        put(join(w.base, 'elsewhere', 'keep.js'), 'keep');
        mkdirSync(treeNm, { recursive: true });
        symlinkSync(join(w.base, 'elsewhere'), join(treeNm, name));
        prepareEnv(w.tree, { main: w.main, run });
        assert.ok(isRealDir(join(treeNm, name)) && !isLink(join(treeNm, name)));
        assert.equal(readFileSync(join(treeNm, name, 'i.js'), 'utf8'), name);
        assert.equal(readFileSync(join(w.base, 'elsewhere', 'keep.js'), 'utf8'), 'keep');
        assert.equal(calls.length, 1);
        break;
      }
      case 'k': {
        const name = PRISMA(ticks(specRows('gateway-go-worktree-precondition', 'AC-3').find((r) => r.ex === 'j')['main checkout `<dir>/node_modules`'])[0]);
        entry(mainNm, name);
        entry(treeNm, name);
        const before = snap(w.tree);
        prepareEnv(w.tree, { main: w.main, run });
        assert.deepEqual(snap(w.tree), before);
        assert.equal(calls.length, 0);
        break;
      }
      case 'l': {
        const [prisma, client] = ticks(row['expected: tree after']);
        entry(mainNm, client);
        prepareEnv(w.tree, { main: w.main, run });
        assert.ok(gone(join(treeNm, prisma)), '.prisma created');
        assert.ok(isRealDir(join(treeNm, client)) && !isLink(join(treeNm, client)));
        assert.equal(readFileSync(join(treeNm, client, 'i.js'), 'utf8'), client);
        assert.equal(calls.length, 1);
        break;
      }
      default:
        assert.fail(`row ${row.ex} has no assertion`);
    }
  });
}

// ---------------------------------------------------------------- R-1..R-3
const SCENARIOS = [];
for (const evoTree of ['empty', 'marker', 'full'])
  for (const libTree of ['empty', 'full'])
    for (const nm of ['absent', 'partial', 'symlink', 'complete']) SCENARIOS.push({ evoTree, libTree, nm });

function scenario({ evoTree, libTree, nm }) {
  const w = world({ evoTree, libTree, leftover: false });
  for (const dir of ['server', 'socket']) {
    const main = join(w.main, dir, 'node_modules');
    entry(main, 'x');
    entry(main, 'y');
    if (dir === 'server') {
      entry(main, '.prisma');
      entry(main, '@prisma/client');
      entry(main, '@prisma/engines');
    }
    const t = join(w.tree, dir, 'node_modules');
    if (nm === 'partial') entry(t, 'z', 'mine');
    if (nm === 'symlink') symlinkSync(main, t);
    if (nm === 'complete') for (const n of readdirSync(main)) n === '@prisma' ? mkdirSync(t, { recursive: true }) : entry(t, n, 'mine');
  }
  return w;
}

test('R-1: paths of the tree that exist before and are not symlinks keep their content', () => {
  let checked = 0;
  for (const sc of SCENARIOS) {
    const w = scenario(sc);
    const before = snap(w.tree);
    const { run } = mkRun();
    prepareEnv(w.tree, { main: w.main, run });
    const after = snap(w.tree);
    for (const [path, v] of Object.entries(before)) {
      if (v.startsWith('link:')) continue;
      checked += 1;
      assert.equal(after[path], v, `${JSON.stringify(sc)} ${path}`);
    }
  }
  assert.ok(checked > 0);
});

test('R-2: a second prepareEnv has done [], calls no run and leaves the tree as it was', () => {
  for (const sc of SCENARIOS) {
    const w = scenario(sc);
    prepareEnv(w.tree, { main: w.main, run: mkRun().run });
    const mid = snap(w.tree);
    const second = mkRun();
    const res = prepareEnv(w.tree, { main: w.main, run: second.run });
    assert.deepEqual(res.done, [], JSON.stringify(sc));
    assert.equal(second.calls.length, 0, JSON.stringify(sc));
    assert.deepEqual(snap(w.tree), mid, JSON.stringify(sc));
  }
});

test('R-3: no file of the main checkout changes across prepareEnv and checkEnv', () => {
  for (const sc of SCENARIOS) {
    const w = scenario(sc);
    const before = snap(w.main);
    checkEnv(w.tree, { main: w.main });
    assert.deepEqual(snap(w.main), before, `checkEnv ${JSON.stringify(sc)}`);
    prepareEnv(w.tree, { main: w.main, run: mkRun().run });
    assert.deepEqual(snap(w.main), before, `prepareEnv ${JSON.stringify(sc)}`);
    checkEnv(w.tree, { main: w.main, scope: 'e2e' });
    assert.deepEqual(snap(w.main), before, `checkEnv after ${JSON.stringify(sc)}`);
  }
  assert.ok(existsSync(tmpdir()));
});

// ================================================================ escape-transferir-e-fork-velho-e2e
// AC-1 (materialize the gitlink commit), AC-2 (fetch once, safe warnings), AC-16 (fetchEnv), R-1 R-2 R-5 R-9.
import * as env from './worktree-env.mjs';
import { createServer } from 'node:net';
import { statSync, chmodSync, unlinkSync, appendFileSync } from 'node:fs';

const S2 = 'escape-transferir-e-fork-velho-e2e';
const A40 = 'a'.repeat(40);
const sha1 = (cwd, ref = 'HEAD') => git(cwd, 'rev-parse', ref).stdout.trim();
const commitAll = (dir, msg = 'c') => {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', msg);
  return sha1(dir);
};
const initRepo = (dir) => {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
};
const setGitlink = (w, name, g) => git(w.tree, 'update-index', '--add', '--cacheinfo', `160000,${g},${name}`);
const blobOf = (dir, text) => spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: dir, input: text, encoding: 'utf8' }).stdout.trim();
const forgeTree = (dir, entries) => {
  const input = Buffer.concat(entries.map(([m, n, s]) => Buffer.concat([Buffer.from(`${m} ${n}\0`), Buffer.from(s, 'hex')])));
  return spawnSync('git', ['hash-object', '-t', 'tree', '--literally', '-w', '--stdin'], { cwd: dir, input, encoding: 'utf8' }).stdout.trim();
};
const forgeCommit = (dir, tree) => git(dir, 'commit-tree', tree, '-m', 'forged').stdout.trim();
const subState = (dir) => {
  const g = join(dir, '.git');
  return {
    head: readFileSync(join(g, 'HEAD'), 'utf8'),
    index: existsSync(join(g, 'index')) ? readFileSync(join(g, 'index')).toString('hex') : null,
    refs: git(dir, 'for-each-ref').stdout + (existsSync(join(g, 'packed-refs')) ? readFileSync(join(g, 'packed-refs'), 'utf8') : ''),
    config: readFileSync(join(g, 'config'), 'utf8'),
    tree: snap(dir),
  };
};
const hasCommit = (dir, c) => git(dir, 'cat-file', '-e', `${c}^{commit}`).status === 0;
const items = (res) => [...(res.missing ?? []), ...(res.warnings ?? [])];
const unavailable = (res, name) => (res.warnings ?? []).filter((x) => x.includes(name) && x.includes('unavailable in the main checkout'));
const slurp = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null);
const marker = (dir) => slurp(join(dir, '.worktree-gitlink'))?.trim() ?? null;
const isExec = (p) => (statSync(p).mode & 0o111) !== 0;
const sshLogger = (w, name, dir) => {
  const log = join(w.base, `ssh-${name}.log`);
  const script = join(w.base, `ssh-${name}.sh`);
  writeFileSync(script, `#!/bin/sh\necho call >> ${log}\nexit 1\n`);
  chmodSync(script, 0o755);
  git(dir, 'config', 'core.sshCommand', script);
  return () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0);
};

// Main-checkout submodule `name` that lacks the gitlink commit A (A lives only in `scratch`).
// origin: 'with' (remote has A) | 'without' | 'none' | 'url' (use `url`).
function absentSub(w, name, { origin = 'with', url } = {}) {
  const dir = join(w.main, name);
  initRepo(dir);
  put(join(dir, 'base.txt'), 'base');
  commitAll(dir);
  const scratch = join(w.base, `scratch-${name}`);
  git(w.base, 'clone', '-q', dir, scratch);
  put(join(scratch, 'v.txt'), `content A of ${name}`);
  const A = commitAll(scratch);
  const plain = join(w.base, `plain-${name}`);
  git(w.base, 'clone', '-q', dir, plain);
  const target = { with: scratch, without: plain, url }[origin];
  if (origin !== 'none') git(dir, 'remote', 'add', 'origin', target);
  setGitlink(w, name, A);
  return { dir, A, content: `content A of ${name}` };
}
// Main-checkout gateway-go with a nested `gateway-lib` (L1 in the gitlink A, optionally L2 as the lib HEAD).
function libEvo(w, { l1Present }) {
  const dir = join(w.main, 'gateway-go');
  const lib = join(dir, 'gateway-lib');
  initRepo(lib);
  put(join(lib, 'lib.txt'), 'lib base');
  commitAll(lib);
  const libsrc = join(w.base, 'libsrc');
  git(w.base, 'clone', '-q', lib, libsrc);
  put(join(libsrc, 'lib.txt'), 'lib L1');
  const L1 = commitAll(libsrc);
  initRepo(dir);
  put(join(dir, '.gitmodules'), '[submodule "gateway-lib"]\n\tpath = gateway-lib\n\turl = https://example.invalid/w.git\n');
  git(dir, 'add', '.gitmodules');
  git(dir, 'update-index', '--add', '--cacheinfo', `160000,${L1},gateway-lib`);
  git(dir, 'commit', '-q', '-m', 'A');
  const A = sha1(dir);
  if (l1Present) {
    git(lib, 'fetch', '-q', libsrc, 'main');
    git(lib, 'reset', '-q', '--hard', L1);
    put(join(lib, 'lib.txt'), 'lib L2');
    commitAll(lib);
  } else git(lib, 'remote', 'add', 'origin', libsrc);
  return { dir, lib, A, L1 };
}
// A plain main-checkout submodule whose HEAD (= gitlink) holds `files`.
function plainSub(w, files, { name = 'gateway-go', after } = {}) {
  const dir = join(w.main, name);
  initRepo(dir);
  for (const [f, t] of Object.entries(files)) put(join(dir, f), t);
  after?.(dir);
  const A = commitAll(dir);
  setGitlink(w, name, A);
  return { dir, A };
}
const emptyWorld = () => world({ evoTree: 'empty', evoMain: 'empty' });
const prep = (w, opts = {}) => prepareEnv(w.tree, { main: w.main, run: mkRun().run, ...opts });
const noTmp = (w) => readdirSync(w.tree).filter((n) => n.includes('.tmp-'));

// ---------------------------------------------------------------- AC-1
for (const row of specRows('escape-transferir-e-fork-velho-e2e', 'AC-1')) {
  test(`${S2} AC-1.${row.ex}: prepareEnv materializes the gitlink — ${row['expected: return']}`, () => {
    const why = `${row['expected: tree after']} | ${row['expected: return']}`;
    const evo = (w) => join(w.tree, 'gateway-go');
    const refuse = (w, res, prefix) => {
      assert.deepEqual(readdirSync(evo(w)), [], why);
      assert.ok(res.missing.includes('gateway-go'), JSON.stringify(res.missing));
      assert.ok(res.warnings.some((x) => x.startsWith(prefix)), JSON.stringify(res.warnings));
    };
    switch (row.ex) {
      case 'a': {
        const w = emptyWorld();
        const d = join(w.main, 'gateway-go');
        initRepo(d);
        put(join(d, 'v.txt'), 'gitlink-version');
        const A = commitAll(d);
        put(join(d, 'v.txt'), 'head-version');
        const B = commitAll(d);
        setGitlink(w, 'gateway-go', A);
        const res = prep(w);
        assert.equal(slurp(join(evo(w), 'v.txt')), 'gitlink-version', why);
        assert.equal(marker(evo(w)), A);
        assert.ok(res.done.includes('gateway-go'), JSON.stringify(res.done));
        assert.ok(!res.warnings.some((x) => x.includes(B) || x.includes(B.slice(0, 7))), JSON.stringify(res.warnings));
        break;
      }
      case 'b': {
        const w = emptyWorld();
        const { dir } = plainSub(w, { 'a.txt': 'a' });
        put(join(dir, 'a.txt'), 'edited');
        const res = prep(w);
        assert.equal(slurp(join(evo(w), 'a.txt')), 'a', why);
        assert.ok(res.done.includes('gateway-go'), JSON.stringify(res.done));
        break;
      }
      case 'c': {
        const w = emptyWorld();
        const { A, L1 } = libEvo(w, { l1Present: true });
        setGitlink(w, 'gateway-go', A);
        const res = prep(w);
        assert.equal(slurp(join(evo(w), 'gateway-lib', 'lib.txt')), 'lib L1', why);
        assert.equal(marker(join(evo(w), 'gateway-lib')), L1);
        assert.ok(res.done.includes('gateway-go') && res.done.includes('gateway-go/gateway-lib'), JSON.stringify(res.done));
        break;
      }
      case 'd': {
        const w = emptyWorld();
        plainSub(w, { 'run.sh': '#!/bin/sh\n' }, { after: (d) => chmodSync(join(d, 'run.sh'), 0o755) });
        const res = prep(w);
        assert.ok(isExec(join(evo(w), 'run.sh')), why);
        assert.ok(res.done.includes('gateway-go'));
        break;
      }
      case 'e': {
        const w = emptyWorld();
        plainSub(w, { 'README.md': 'r' }, { after: (d) => { mkdirSync(join(d, 'docs')); symlinkSync('../README.md', join(d, 'docs', 'l')); } });
        const res = prep(w);
        assert.ok(isLink(join(evo(w), 'docs', 'l')), why);
        assert.equal(readlinkSync(join(evo(w), 'docs', 'l')), '../README.md');
        assert.ok(res.done.includes('gateway-go'));
        break;
      }
      case 'f': {
        const w = emptyWorld();
        plainSub(w, { '.gitattributes': 'docs export-ignore\n', 'docs/b.txt': 'b' });
        const res = prep(w);
        assert.ok(existsSync(join(evo(w), 'docs', 'b.txt')), why);
        assert.ok(res.done.includes('gateway-go'));
        break;
      }
      case 'g': {
        const w = emptyWorld();
        const { dir } = plainSub(w, { '.gitignore': '.env\n', 'a.txt': 'a' });
        put(join(dir, '.env'), 'SECRET');
        put(join(dir, 'build', 'x.bin'), 'bin');
        const res = prep(w);
        assert.ok(existsSync(join(evo(w), 'a.txt')));
        assert.ok(!existsSync(join(evo(w), '.env')) && !existsSync(join(evo(w), 'build')), why);
        assert.ok(res.done.includes('gateway-go'));
        break;
      }
      case 'h': {
        const w = world({ evoTree: 'full', libTree: 'empty', evoMain: 'empty' });
        const { A } = libEvo(w, { l1Present: true });
        setGitlink(w, 'gateway-go', A);
        const before = snap(w.tree);
        const res = prep(w);
        const after = snap(w.tree);
        assert.equal(slurp(join(evo(w), 'gateway-lib', 'lib.txt')), 'lib L1', why);
        assert.deepEqual(evoSnapExcept(after, 'gateway-go/gateway-lib'), evoSnapExcept(before, 'gateway-go/gateway-lib'));
        assert.deepEqual(res.done.filter((d) => d.startsWith('gateway-go')), ['gateway-go/gateway-lib']);
        break;
      }
      case 'i': {
        const w = world({ evoTree: 'empty', evoMain: 'empty', gitlink: A40 });
        let res;
        assert.doesNotThrow(() => { res = prep(w); });
        assert.deepEqual(readdirSync(evo(w)), [], why);
        assert.ok(res.missing.includes('gateway-go'), JSON.stringify(res.missing));
        assert.ok(!res.warnings.some((x) => x.startsWith('gateway-go:')), JSON.stringify(res.warnings));
        break;
      }
      case 'j': {
        const w = world({ evoTree: 'empty', evoMain: 'empty', gitlink: A40 });
        put(join(w.main, 'gateway-go', 'junk.txt'), 'junk');
        const res = prep(w);
        refuse(w, res, 'gateway-go: no git repository of its own in the main checkout');
        break;
      }
      case 'k': {
        const w = emptyWorld();
        const f1 = 'folder with space/name "quotes".txt';
        const f2 = 'naïve/ü.txt';
        plainSub(w, { [f1]: 'one', [f2]: 'two' });
        const res = prep(w);
        assert.equal(slurp(join(evo(w), f1)), 'one', why);
        assert.equal(slurp(join(evo(w), f2)), 'two');
        assert.ok(res.done.includes('gateway-go'));
        break;
      }
      case 'l':
      case 'm':
      case 'n': {
        const w = emptyWorld();
        const d = join(w.main, 'gateway-go');
        initRepo(d);
        put(join(d, 'base.txt'), 'base');
        commitAll(d);
        const b = blobOf(d, 'forged');
        const target = join(w.base, 'target-outside');
        let entries;
        if (row.ex === 'l') entries = [['100644', '../outside.txt', b]];
        else if (row.ex === 'm') entries = [['120000', 's', blobOf(d, target)], ['040000', 's', forgeTree(d, [['100644', 'f.txt', b]])]];
        else {
          const hooks = forgeTree(d, [['100644', 'post-checkout', b]]);
          const git2 = forgeTree(d, [['040000', 'hooks', hooks]]);
          entries = [['040000', 'sub', forgeTree(d, [['040000', '.GIT', git2]])]];
        }
        setGitlink(w, 'gateway-go', forgeCommit(d, forgeTree(d, entries)));
        const res = prep(w);
        refuse(w, res, 'gateway-go: unsafe path');
        assert.ok(!existsSync(join(w.tree, 'outside.txt')) && !existsSync(join(target, 'f.txt')), why);
        break;
      }
      case 'o': {
        const w = emptyWorld();
        const { dir, A } = plainSub(w, { 'v.txt': 'content' });
        const origin = join(w.base, 'origin-whole');
        git(w.base, 'clone', '-q', '--no-hardlinks', dir, origin);
        git(dir, 'remote', 'add', 'origin', origin);
        const blob = sha1(dir, `${A}:v.txt`);
        unlinkSync(join(dir, '.git', 'objects', blob.slice(0, 2), blob.slice(2)));
        const res = prep(w);
        assert.deepEqual(readdirSync(evo(w)), [], why);
        assert.deepEqual(noTmp(w), []);
        assert.ok(res.missing.includes('gateway-go'), JSON.stringify(res.missing));
        assert.ok(unavailable(res, 'gateway-go').some((x) => x.includes('incomplete object')), JSON.stringify(res.warnings));
        break;
      }
      case 'p': {
        const w = emptyWorld();
        const { dir, A: B } = plainSub(w, { 'v.txt': 'head-B' });
        git(w.tree, 'update-index', '--force-remove', 'gateway-go');
        assert.equal(git(w.tree, 'ls-files', '-s', 'gateway-go').stdout.trim(), '');
        const res = prep(w);
        assert.equal(slurp(join(evo(w), 'v.txt')), 'head-B', why);
        assert.equal(marker(evo(w)), B);
        assert.ok(res.done.includes('gateway-go'));
        assert.ok(res.warnings.some((x) => x.startsWith('gateway-go: unknown gitlink')), JSON.stringify(res.warnings));
        void dir;
        break;
      }
      default:
        assert.fail(`row ${row.ex} has no assertion`);
    }
  });
}

// ---------------------------------------------------------------- AC-2
const freePort = () => new Promise((resolve) => {
  const s = createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

for (const row of specRows('escape-transferir-e-fork-velho-e2e', 'AC-2')) {
  test(`${S2} AC-2.${row.ex}: prepareEnv fetch — ${row['expected: return']}`, async () => {
    const why = `${row['expected: tree after']} | ${row['expected: return']} | ${row['expected: main checkout']}`;
    const w = emptyWorld();
    const evo = join(w.tree, 'gateway-go');
    let sub;
    let opts = {};
    let server;
    const logs = [];
    const checkSame = (dirs, before, { keepConfig = true } = {}) => {
      dirs.forEach((d, i) => {
        const now = subState(d);
        if (!keepConfig) delete now.config;
        assert.deepEqual(now, before[i], `main checkout changed: ${why}`);
      });
    };
    const empty = () => assert.deepEqual(readdirSync(evo), [], why);
    const failed = (res, name = 'gateway-go', motive = 'fetch failed') => {
      assert.ok(res.missing.includes(name), JSON.stringify(res.missing));
      assert.ok(unavailable(res, name).some((x) => x.includes(motive)), `${motive}: ${JSON.stringify(res.warnings)}`);
    };
    try {
      switch (row.ex) {
        case 'e': {
          const p = plainSub(w, { 'v.txt': 'content' });
          sub = p;
          const origin = join(w.base, 'origin-e');
          git(w.base, 'clone', '-q', p.dir, origin);
          git(p.dir, 'remote', 'add', 'origin', origin);
          break;
        }
        case 'f': {
          sub = libEvo(w, { l1Present: false });
          setGitlink(w, 'gateway-go', sub.A);
          break;
        }
        case 'l': {
          sub = absentSub(w, 'gateway-go', { origin: 'none' });
          mkdirSync(join(w.tree, 'other-sub'));
          mkdirSync(join(w.main, 'other-sub'));
          const gm = '[submodule "other-sub"]\n\tpath = other-sub\n\turl = https://example.invalid/o.git\n';
          for (const r of [w.tree, w.main]) {
            appendFileSync(join(r, '.gitmodules'), gm);
            git(r, 'add', '.gitmodules');
            git(r, 'commit', '-q', '-m', 'other');
          }
          sub.other = absentSub(w, 'other-sub', { origin: 'none' });
          for (const s of [sub, sub.other]) {
            git(s.dir, 'remote', 'add', 'origin', 'ssh://example.invalid/x.git');
            logs.push(sshLogger(w, basename2(s.dir), s.dir));
          }
          break;
        }
        default: {
          const origin = { a: 'with', b: 'without', c: 'none', g: 'without' }[row.ex] ?? 'url';
          let url;
          if (row.ex === 'd') url = 'file:///nonexistent-path';
          if (row.ex === 'h') {
            server = createServer(() => {});
            await new Promise((r) => server.listen(0, '127.0.0.1', r));
            url = `https://127.0.0.1:${server.address().port}/x.git`;
            opts = { fetchTimeoutMs: 200 };
          }
          if (row.ex === 'i') url = `ext::sh -c touch% ${join(w.base, 'marker')}`;
          if (row.ex === 'j') url = `https://user:fake-token@127.0.0.1:${await freePort()}/x.git`;
          if (row.ex === 'k') url = 'ssh://example.invalid/x.git';
          sub = absentSub(w, 'gateway-go', { origin, url });
          if (row.ex === 'k') logs.push(sshLogger(w, 'gateway-go', sub.dir));
        }
      }
      const dirs = [sub.dir, ...(sub.other ? [sub.other.dir] : [])];
      const states = dirs.map(subState);
      const libState = row.ex === 'f' ? subState(sub.lib) : null;
      const t0 = Date.now();
      let res;
      assert.doesNotThrow(() => { res = prep(w, opts); });
      const elapsed = Date.now() - t0;
      switch (row.ex) {
        case 'a':
          assert.equal(slurp(join(evo, 'v.txt')), sub.content, why);
          assert.equal(marker(evo), sub.A);
          assert.ok(res.done.includes('gateway-go'), JSON.stringify(res.done));
          assert.ok(hasCommit(sub.dir, sub.A), 'A must exist in the main checkout afterwards');
          break;
        case 'b':
          empty();
          failed(res);
          assert.ok(unavailable(res, 'gateway-go').some((x) => x.includes(sub.A.slice(0, 7))), JSON.stringify(res.warnings));
          break;
        case 'c':
          empty();
          failed(res, 'gateway-go', 'no origin remote');
          break;
        case 'd':
        case 'i':
          empty();
          failed(res);
          if (row.ex === 'i') assert.ok(!existsSync(join(w.base, 'marker')), 'ext transport ran a command');
          break;
        case 'e':
          assert.equal(slurp(join(evo, 'v.txt')), 'content', why);
          assert.ok(res.done.includes('gateway-go'));
          assert.ok(!existsSync(join(sub.dir, '.git', 'FETCH_HEAD')), 'fetch ran although A was present');
          break;
        case 'f':
          assert.equal(slurp(join(evo, 'gateway-lib', 'lib.txt')), 'lib L1', why);
          assert.ok(res.done.includes('gateway-go') && res.done.includes('gateway-go/gateway-lib'), JSON.stringify(res.done));
          break;
        case 'g': {
          assert.deepEqual(noTmp(w), [], why);
          assert.ok(unavailable(res, 'gateway-go').length >= 1, JSON.stringify(res.warnings));
          for (const x of items(res)) for (const p of [w.base, w.main, w.tree]) assert.ok(!x.includes(p), `absolute path in: ${x}`);
          break;
        }
        case 'h':
          empty();
          failed(res, 'gateway-go', 'fetch timed out');
          assert.ok(elapsed < 5000, `took ${elapsed} ms`);
          break;
        case 'j':
          empty();
          assert.ok(unavailable(res, 'gateway-go').length >= 1, JSON.stringify(res.warnings));
          for (const x of items(res)) for (const s of ['fake-token', 'user:', '127.0.0.1']) assert.ok(!x.includes(s), `leak ${s} in: ${x}`);
          break;
        case 'k':
          empty();
          failed(res);
          assert.equal(logs[0](), 1, 'ssh must be called once');
          break;
        case 'l':
          assert.deepEqual(readdirSync(evo), [], why);
          assert.deepEqual(readdirSync(join(w.tree, 'other-sub')), []);
          failed(res, 'gateway-go');
          failed(res, 'other-sub');
          assert.deepEqual(logs.map((l) => l()), [1, 1]);
          break;
        default:
          assert.fail(`row ${row.ex} has no assertion`);
      }
      if (row.ex === 'a' || row.ex === 'e' || row.ex === 'f') {
        // objects / FETCH_HEAD may change; HEAD, index, refs, config and working tree may not.
      }
      checkSame(dirs, states);
      if (libState) assert.deepEqual(subState(sub.lib), libState, `lib changed: ${why}`);
    } finally {
      server?.close();
    }
  });
}
function basename2(p) { return p.split('/').pop(); }

// ---------------------------------------------------------------- AC-16
test(`${S2} AC-16: fetchEnv and FETCH_TIMEOUT_MS are exported`, () => {
  assert.equal(typeof env.fetchEnv, 'function');
  assert.equal(typeof env.FETCH_TIMEOUT_MS, 'number');
});
const lit = (text) => new Function(`return (${text})`)();
for (const row of specRows('escape-transferir-e-fork-velho-e2e', 'AC-16')) {
  test(`${S2} AC-16.${row.ex}: ${row.call}`, () => {
    const expected = lit(ticks(row['expected'])[0]);
    if (row.ex === 'f') {
      assert.equal(env.FETCH_TIMEOUT_MS, expected);
      return;
    }
    assert.equal(typeof env.fetchEnv, 'function', 'fetchEnv must be exported');
    // Evaluate only the argument literal: `fetchEnv({...})` → `{...}` (row e already ticks the bare object).
    const call = ticks(row.call)[0];
    const input = lit(call.replace(/^fetchEnv\(([\s\S]*)\)$/, '$1'));
    const copy = { ...input };
    const out = env.fetchEnv(input);
    if (row.ex === 'e') assert.deepEqual(input, expected);
    else assert.deepEqual(out, expected);
    assert.deepEqual(input, copy, 'input untouched');
    assert.notEqual(out, input, 'a new object');
  });
}

// ---------------------------------------------------------------- R-1, R-2, R-5, R-9
const SCEN = {
  absentWith: () => { const w = emptyWorld(); return { w, s: absentSub(w, 'gateway-go', { origin: 'with' }) }; },
  absentWithout: () => { const w = emptyWorld(); return { w, s: absentSub(w, 'gateway-go', { origin: 'without' }) }; },
  absentNone: () => { const w = emptyWorld(); return { w, s: absentSub(w, 'gateway-go', { origin: 'none' }) }; },
  present: () => { const w = emptyWorld(); return { w, s: plainSub(w, { 'v.txt': 'x' }) }; },
  lib: () => { const w = emptyWorld(); const s = libEvo(w, { l1Present: true }); setGitlink(w, 'gateway-go', s.A); return { w, s }; },
};

test(`${S2} R-1: checkEnv and prepareEnv leave the main checkout and its submodule repos as they were`, () => {
  for (const [name, mk] of Object.entries(SCEN)) {
    const { w, s } = mk();
    const before = { main: snap(w.main), sub: subState(s.dir) };
    const variants = [
      () => env.checkEnv(w.tree, { main: w.main }),
      () => prep(w),
      () => prep(w, { replaceStale: true }),
      () => prep(w, { replaceStale: true, fetchTimeoutMs: 200 }),
    ];
    for (const [i, call] of variants.entries()) {
      call();
      assert.deepEqual(snap(w.main), before.main, `${name}#${i} main checkout`);
      assert.deepEqual(subState(s.dir), before.sub, `${name}#${i} submodule`);
    }
    if (name === 'absentWith') assert.ok(hasCommit(s.dir, s.A), 'the fetch must have brought A');
  }
});

test(`${S2} R-2: a materialized submodule has exactly the files of its gitlink tree`, () => {
  const w = emptyWorld();
  const { dir, A } = plainSub(w, {
    'a.txt': 'a', 'x/y/z.txt': 'zz', 'folder with space/ü "q".txt': 'q', 'run.sh': '#!/bin/sh\n', '.gitignore': '.env\n',
  }, { after: (d) => { chmodSync(join(d, 'run.sh'), 0o755); symlinkSync('../a.txt', join(d, 'x', 'l')); } });
  put(join(dir, 'a.txt'), 'edited-not-committed');
  put(join(dir, '.env'), 'SECRET');
  put(join(dir, 'untracked.txt'), 'u');
  prep(w);
  const root = join(w.tree, 'gateway-go');
  const listed = git(dir, 'ls-tree', '-r', '-z', A).stdout.split('\0').filter(Boolean).map((l) => {
    const [meta, path] = [l.slice(0, l.indexOf('\t')), l.slice(l.indexOf('\t') + 1)];
    return { mode: meta.split(' ')[0], type: meta.split(' ')[1], path };
  }).filter((e) => e.mode !== '160000');
  const got = Object.entries(snap(root)).filter(([k, v]) => v !== 'dir' && k !== '.worktree-gitlink' && !k.startsWith('.git/')).map(([k]) => k).sort();
  assert.deepEqual(got, listed.map((e) => e.path).sort());
  for (const e of listed) {
    const p = join(root, e.path);
    const want = git(dir, 'cat-file', 'blob', `${A}:${e.path}`).stdout;
    if (e.mode === '120000') assert.equal(readlinkSync(p), want);
    else {
      assert.equal(readFileSync(p, 'utf8'), want, e.path);
      assert.equal(isExec(p), e.mode === '100755', `${e.path} mode`);
    }
  }
});

const SECRETS = ['fake-token', 'user:', '127.0.0.1', 'file://', 'ssh://', 'example.invalid', 'nonexistent-path', 'fatal:', 'error:', 'Permission denied'];
test(`${S2} R-5: no missing/warning item leaks a path, remote URL, credential or git output`, async () => {
  const port = await freePort();
  const cases = [
    { origin: 'url', url: `https://user:fake-token@127.0.0.1:${port}/x.git` },
    { origin: 'url', url: 'file:///nonexistent-path' },
    { origin: 'url', url: 'ssh://example.invalid/x.git' },
    { origin: 'without' },
    { origin: 'none' },
  ];
  for (const c of cases) {
    const w = emptyWorld();
    absentSub(w, 'gateway-go', c);
    const res = prep(w);
    const chk = env.checkEnv(w.tree, { main: w.main });
    assert.ok(unavailable(res, 'gateway-go').length >= 1, JSON.stringify(res.warnings));
    for (const x of [...items(res), ...items(chk)])
      for (const bad of [w.base, w.main, w.tree, ...SECRETS]) assert.ok(!x.includes(bad), `${JSON.stringify(c)} leaks ${bad}: ${x}`);
  }
});

test(`${S2} R-9: a forged commit never writes outside the temporary folder`, () => {
  const variants = [
    (d, b) => [['100644', '../outside.txt', b]],
    (d, b, target) => [['120000', 's', blobOf(d, target)], ['040000', 's', forgeTree(d, [['100644', 'f.txt', b]])]],
    (d, b) => [['040000', 'sub', forgeTree(d, [['040000', '.GIT', forgeTree(d, [['100644', 'config', b]])]])]],
    (d, b) => [['100644', '.git', b]],
    (d, b) => [['100644', 'a/../../outside2.txt', b]],
  ];
  for (const [i, mkEntries] of variants.entries()) {
    const w = emptyWorld();
    const d = join(w.main, 'gateway-go');
    initRepo(d);
    put(join(d, 'base.txt'), 'base');
    commitAll(d);
    const target = join(w.base, 'target-outside');
    mkdirSync(target);
    setGitlink(w, 'gateway-go', forgeCommit(d, forgeTree(d, mkEntries(d, blobOf(d, 'forged'), target))));
    const before = snap(w.base);
    const res = prep(w);
    assert.deepEqual(snap(w.base), before, `variant ${i} changed something under the base folder`);
    assert.ok(res.missing.includes('gateway-go'), `variant ${i}: ${JSON.stringify(res)}`);
  }
});

// ---------------------------------------------------------------- AC-4, R-3, R-1/R-5 (replaceStale)
import { renameSync, rmSync } from 'node:fs';
import { basename } from 'node:path';

const STALE = 'gateway-go (outdated)';
const B40 = 'b'.repeat(40);
// A world whose tree copy of gateway-go is an old copy: `old` files (+ marker `mark` when given), no `.git`.
function staleWorld({ old = { 'a.txt': 'old' }, mark = B40, files = { 'a.txt': 'a' }, absent = false } = {}) {
  const w = emptyWorld();
  const s = plainSub(w, files);
  const evo = join(w.tree, 'gateway-go');
  for (const [f, t] of Object.entries(old)) put(join(evo, f), t);
  if (mark !== null) put(join(evo, '.worktree-gitlink'), `${mark}\n`);
  if (absent) rmSync(evo, { recursive: true });
  return { w, ...s, evo };
}
const failRename = (pred) => (from, to) => {
  if (pred(basename(from), basename(to))) throw Object.assign(new Error('EACCES: simulated'), { code: 'EACCES' });
  renameSync(from, to);
};
const topNames = (dir) => readdirSync(dir).sort();
const stripMarker = (dir) => Object.fromEntries(Object.entries(snap(dir)).filter(([k]) => k !== '.worktree-gitlink'));

for (const row of specRows('escape-transferir-e-fork-velho-e2e', 'AC-4')) {
  test(`${S2} AC-4.${row.ex}: prepareEnv replaceStale — ${row['expected: return']}`, () => {
    const why = `${row['tree before']} | ${row['option']} | ${row['expected: tree after']} | ${row['expected: return']}`;
    const rs = { replaceStale: true };
    const intact = (w, evo, before, res) => {
      assert.deepEqual(snap(evo), before, why);
      assert.deepEqual(noTmp(w), [], why);
      return res;
    };
    switch (row.ex) {
      case 'a': {
        const { w, A, evo } = staleWorld();
        put(join(evo, 'x.txt'), 'local');
        const res = prep(w, rs);
        assert.deepEqual(stripMarker(evo), { 'a.txt': 'file:a' }, why);
        assert.equal(marker(evo), A, why);
        assert.ok(!existsSync(join(evo, 'x.txt')), why);
        assert.ok(res.done.includes('gateway-go'), JSON.stringify(res.done));
        assert.ok(!res.missing.some((x) => x.includes('gateway-go')), JSON.stringify(res.missing));
        break;
      }
      case 'b': {
        const { w, evo } = staleWorld({ mark: null });
        const res = prep(w, rs);
        assert.deepEqual(stripMarker(evo), { 'a.txt': 'file:a' }, why);
        assert.ok(res.done.includes('gateway-go'), JSON.stringify(res.done));
        break;
      }
      case 'c': {
        const { w, evo } = staleWorld();
        put(join(evo, 'x.txt'), 'local');
        const before = snap(evo);
        const res = prep(w);
        intact(w, evo, before);
        assert.ok(existsSync(join(evo, 'x.txt')), why);
        assert.ok(!res.done.includes('gateway-go'), JSON.stringify(res.done));
        assert.ok(res.missing.includes(STALE), JSON.stringify(res.missing));
        break;
      }
      case 'd': {
        const w = emptyWorld();
        absentSub(w, 'gateway-go', { origin: 'without' });
        const evo = join(w.tree, 'gateway-go');
        put(join(evo, 'a.txt'), 'old');
        put(join(evo, '.worktree-gitlink'), `${B40}\n`);
        const before = snap(evo);
        const res = prep(w, rs);
        intact(w, evo, before);
        assert.ok(res.missing.includes(STALE), JSON.stringify(res.missing));
        assert.ok(unavailable(res, 'gateway-go').length >= 1, JSON.stringify(res.warnings));
        break;
      }
      case 'e': {
        const { w, evo } = staleWorld({ mark: null });
        rmSync(evo, { recursive: true });
        put(join(evo, 'a.txt'), 'real');
        git(evo, 'init', '-q', '-b', 'main');
        const before = snap(evo);
        const res = prep(w, rs);
        intact(w, evo, before);
        assert.ok(!res.done.includes('gateway-go'), JSON.stringify(res.done));
        break;
      }
      case 'f': {
        const w = emptyWorld();
        const { A } = plainSub(w, { 'a.txt': 'a' });
        const evo = join(w.tree, 'gateway-go');
        put(join(evo, 'a.txt'), 'same');
        put(join(evo, '.worktree-gitlink'), `${A}\n`);
        const before = snap(evo);
        const res = prep(w, rs);
        intact(w, evo, before);
        assert.ok(!res.done.includes('gateway-go'), JSON.stringify(res.done));
        break;
      }
      case 'g': {
        const w = emptyWorld();
        const { A, L1 } = libEvo(w, { l1Present: true });
        setGitlink(w, 'gateway-go', A);
        const evo = join(w.tree, 'gateway-go');
        put(join(evo, 'keep.txt'), 'keep');
        put(join(evo, '.worktree-gitlink'), `${A}\n`);
        put(join(evo, '.gitmodules'), '[submodule "gateway-lib"]\n\tpath = gateway-lib\n\turl = https://example.invalid/w.git\n');
        put(join(evo, 'gateway-lib', 'old.txt'), 'old');
        put(join(evo, 'gateway-lib', '.worktree-gitlink'), `${'c'.repeat(40)}\n`);
        const before = snap(w.tree);
        const res = prep(w, rs);
        const after = snap(w.tree);
        assert.deepEqual(evoSnapExcept(after, 'gateway-go/gateway-lib'), evoSnapExcept(before, 'gateway-go/gateway-lib'), why);
        assert.deepEqual(stripMarker(join(evo, 'gateway-lib')), { 'lib.txt': 'file:lib L1' }, why);
        assert.equal(marker(join(evo, 'gateway-lib')), L1, why);
        assert.deepEqual(res.done.filter((d) => d.startsWith('gateway-go')), ['gateway-go/gateway-lib'], JSON.stringify(res.done));
        break;
      }
      case 'h': {
        const { w, A, evo } = staleWorld();
        const left = join(w.tree, '.gateway-go.tmp-1-aa0000');
        put(join(left, 'stale.txt'), 'other call');
        const leftBefore = snap(left);
        const res = prep(w, rs);
        assert.equal(marker(evo), A, why);
        assert.deepEqual(stripMarker(evo), { 'a.txt': 'file:a' }, why);
        assert.deepEqual(snap(left), leftBefore, why);
        assert.deepEqual(noTmp(w), ['.gateway-go.tmp-1-aa0000'], why);
        assert.ok(res.done.includes('gateway-go'), JSON.stringify(res.done));
        break;
      }
      case 'i': {
        const { w, evo } = staleWorld();
        put(join(evo, 'x.txt'), 'local');
        put(join(evo, '.env'), 'SECRET');
        const res = prep(w, rs);
        assert.deepEqual(stripMarker(evo), { 'a.txt': 'file:a' }, why);
        assert.ok(res.warnings.some((x) => x.includes('gateway-go: discarded in the swap: .env, x.txt')), JSON.stringify(res.warnings));
        break;
      }
      case 'j': {
        const old = { 'a.txt': 'old' };
        for (let n = 1; n <= 25; n++) old[`f${String(n).padStart(2, '0')}.txt`] = 'l';
        const { w, evo } = staleWorld({ old });
        const res = prep(w, rs);
        assert.deepEqual(stripMarker(evo), { 'a.txt': 'file:a' }, why);
        const line = res.warnings.find((x) => x.includes('discarded in the swap'));
        assert.ok(line, JSON.stringify(res.warnings));
        for (let n = 1; n <= 20; n++) assert.ok(line.includes(`f${String(n).padStart(2, '0')}.txt`), line);
        assert.ok(!line.includes('f21.txt'), line);
        assert.ok(line.endsWith('(+5)'), line);
        break;
      }
      case 'k':
      case 'l': {
        const { w, evo } = staleWorld();
        const before = snap(evo);
        const renameFn = row.ex === 'k'
          ? failRename((from, to) => from === 'gateway-go' && to.includes('.tmp-old-'))
          : failRename((from, to) => to === 'gateway-go' && from.includes('.tmp-'));
        const res = prep(w, { ...rs, renameFn });
        intact(w, evo, before);
        assert.ok(res.missing.includes(STALE), JSON.stringify(res.missing));
        assert.ok(res.warnings.includes('gateway-go: swap failed — old copy kept'), JSON.stringify(res.warnings));
        break;
      }
      case 'm':
      case 'n': {
        const { w, A, evo } = staleWorld({ absent: true });
        const old = join(w.tree, '.gateway-go.tmp-old-999-ab12cd');
        put(join(old, 'a.txt'), 'old');
        put(join(old, '.worktree-gitlink'), `${B40}\n`);
        const res = prep(w, row.ex === 'm' ? rs : {});
        assert.deepEqual(noTmp(w), [], why);
        if (row.ex === 'm') {
          assert.equal(marker(evo), A, why);
          assert.deepEqual(stripMarker(evo), { 'a.txt': 'file:a' }, why);
          assert.ok(res.done.includes('gateway-go'), JSON.stringify(res.done));
        } else {
          assert.equal(marker(evo), B40, why);
          assert.equal(slurp(join(evo, 'a.txt')), 'old', why);
          assert.ok(res.missing.includes(STALE), JSON.stringify(res.missing));
        }
        break;
      }
      case 'o': {
        const w = world({ evoTree: 'full', evoMain: 'empty' });
        plainSub(w, { 'a.txt': 'a' });
        const evo = join(w.tree, 'gateway-go');
        const before = snap(evo);
        const res = prep(w, rs);
        intact(w, evo, before);
        assert.ok(!res.done.includes('gateway-go'), JSON.stringify(res.done));
        break;
      }
      default:
        assert.fail(`row ${row.ex} has no assertion`);
    }
  });
}

test(`${S2} R-3: after any replacement and any injected rename failure, p is wholly old or wholly new, with no leftover temp folder`, () => {
  const points = [
    ['none', null],
    ['first', failRename((from, to) => from === 'gateway-go' && to.includes('.tmp-old-'))],
    ['second', failRename((from, to) => to === 'gateway-go' && from.includes('.tmp-') && !from.includes('.tmp-old-'))],
  ];
  let replaced = 0;
  for (const [name, fn] of points) {
    const { w, A, evo } = staleWorld({ old: { 'a.txt': 'old', 'x.txt': 'local', 'd/y.txt': 'y' } });
    const oldSnap = snap(evo);
    prep(w, { replaceStale: true, ...(fn ? { renameFn: fn } : {}) });
    assert.ok(existsSync(evo), `${name}: p vanished`);
    const isOld = JSON.stringify(snap(evo)) === JSON.stringify(oldSnap);
    const isNew = marker(evo) === A && JSON.stringify(stripMarker(evo)) === JSON.stringify({ 'a.txt': 'file:a' });
    assert.ok(isOld !== isNew, `${name}: neither wholly old nor wholly new: ${JSON.stringify(snap(evo))}`);
    assert.deepEqual(noTmp(w), [], `${name}: leftover ${noTmp(w)}`);
    if (isNew) replaced += 1;
  }
  assert.equal(replaced, 1, 'only the call without an injected failure replaces');
  // a crash between the two renames: the next call restores `.tmp-old-*` into p before anything else
  for (const opts of [{}, { replaceStale: true }]) {
    const { w, evo } = staleWorld({ absent: true });
    const crashed = join(w.tree, '.gateway-go.tmp-old-77-cd34ef');
    put(join(crashed, 'a.txt'), 'old');
    put(join(crashed, '.worktree-gitlink'), `${B40}\n`);
    prep(w, { ...opts, renameFn: failRename(() => false) });
    assert.ok(existsSync(evo), 'restored');
    assert.deepEqual(noTmp(w), []);
  }
});

test(`${S2} R-1 R-5: replaceStale (swap, failure, discarded list) leaves the main checkout untouched and leaks no path`, () => {
  const cases = [{}, { renameFn: failRename((from) => from === 'gateway-go') }];
  let seen = 0;
  for (const extra of cases) {
    const { w, evo, dir } = staleWorld();
    put(join(evo, 'x.txt'), 'local');
    const mainBefore = snap(w.main);
    const subBefore = subState(dir);
    const res = prep(w, { replaceStale: true, ...extra });
    assert.deepEqual(snap(w.main), mainBefore, 'main checkout');
    assert.deepEqual(subState(dir), subBefore, 'submodule repo');
    for (const x of items(res)) {
      seen += 1;
      for (const bad of [w.base, w.main, w.tree, 'fatal:', 'error:', 'EACCES']) assert.ok(!x.includes(bad), `leak ${bad}: ${x}`);
    }
    assert.ok(items(res).some((x) => x.includes('discarded in the swap') || x.includes('swap failed')), JSON.stringify(items(res)));
  }
  assert.ok(seen >= 2);
});

// ---------------------------------------------------------------- nested gitlink and list read from the parent's commit
// The main checkout's gateway-go moves on to B, which pins the lib at L2 (its HEAD); the tree pins A (lib at L1).
function libEvoMovedOn(w) {
  const s = libEvo(w, { l1Present: true });
  const L2 = sha1(s.lib);
  git(s.dir, 'update-index', '--cacheinfo', `160000,${L2},gateway-lib`);
  git(s.dir, 'commit', '-q', '-m', 'B');
  setGitlink(w, 'gateway-go', s.A);
  return { ...s, L2 };
}

test(`${S2} AC-3: a nested copy materialized at the gitlink of its parent's commit is not stale when the main checkout's parent pins another`, () => {
  const w = emptyWorld();
  const { L1 } = libEvoMovedOn(w);
  const lib = join(w.tree, 'gateway-go', 'gateway-lib');
  const res = prep(w);
  assert.equal(marker(lib), L1, JSON.stringify(res));
  assert.equal(slurp(join(lib, 'lib.txt')), 'lib L1');
  assert.ok(res.done.includes('gateway-go/gateway-lib'), JSON.stringify(res.done));
  assert.deepEqual(res.missing.filter((x) => x.startsWith('gateway-go')), [], JSON.stringify(res.missing));
  assert.deepEqual(env.checkEnv(w.tree, { main: w.main }).missing.filter((x) => x.startsWith('gateway-go')), []);
});

test(`${S2} AC-4: replaceStale keeps a nested copy at the gitlink of its parent's commit, never the main checkout parent's`, () => {
  const w = emptyWorld();
  const { L1 } = libEvoMovedOn(w);
  const lib = join(w.tree, 'gateway-go', 'gateway-lib');
  prep(w);
  const res = prep(w, { replaceStale: true });
  assert.equal(marker(lib), L1, JSON.stringify(res));
  assert.equal(slurp(join(lib, 'lib.txt')), 'lib L1', JSON.stringify(res));
  assert.ok(!res.done.includes('gateway-go/gateway-lib'), JSON.stringify(res.done));
});

test(`${S2} AC-1: the nested submodules of a materialized copy are those of its gitlink commit's .gitmodules, not the main checkout's`, () => {
  const w = emptyWorld();
  const { dir, A } = libEvo(w, { l1Present: true });
  const extra = join(dir, 'extra-lib');
  initRepo(extra);
  put(join(extra, 'e.txt'), 'E1');
  commitAll(extra);
  appendFileSync(join(dir, '.gitmodules'), '[submodule "extra-lib"]\n\tpath = extra-lib\n\turl = https://example.invalid/x.git\n');
  git(dir, 'add', '.gitmodules', 'extra-lib');
  git(dir, 'commit', '-q', '-m', 'B');
  setGitlink(w, 'gateway-go', A);
  const res = prep(w);
  assert.ok(res.done.includes('gateway-go') && res.done.includes('gateway-go/gateway-lib'), JSON.stringify(res));
  assert.ok(!existsSync(join(w.tree, 'gateway-go', 'extra-lib')), 'A has no extra-lib');
  assert.deepEqual(res.missing, [], JSON.stringify(res));
  assert.deepEqual(prep(w, { replaceStale: true }).missing, []);
  assert.equal(env.checkEnv(w.tree, { main: w.main }).ok, true);
});

test(`${S2} AC-3: a materialized copy whose commit the main checkout cannot read lists the nested submodules of its own .gitmodules`, () => {
  const w = emptyWorld();
  plainSub(w, { 'a.txt': 'a' });
  const evo = join(w.tree, 'gateway-go');
  put(join(evo, 'a.txt'), 'old');
  put(join(evo, '.worktree-gitlink'), `${'c'.repeat(40)}\n`);
  put(join(evo, '.gitmodules'), '[submodule "gateway-lib"]\n\tpath = gateway-lib\n\turl = https://example.invalid/w.git\n');
  mkdirSync(join(evo, 'gateway-lib'));
  const res = env.checkEnv(w.tree, { main: w.main });
  assert.deepEqual(res.missing.filter((x) => x.startsWith('gateway-go')), ['gateway-go (outdated)', 'gateway-go/gateway-lib'], JSON.stringify(res.missing));
});

test(`${S2} R-9: a forged tree listing one path twice (a symlink out, then a blob) is refused and writes nothing through the link`, () => {
  const w = emptyWorld();
  const d = join(w.main, 'gateway-go');
  initRepo(d);
  put(join(d, 'base.txt'), 'base');
  commitAll(d);
  const outside = join(w.base, 'outside');
  mkdirSync(outside);
  const victim = join(outside, 'pwn.txt');
  setGitlink(w, 'gateway-go', forgeCommit(d, forgeTree(d, [['120000', 's', blobOf(d, victim)], ['100644', 's', blobOf(d, 'pwned\n')]])));
  const before = snap(w.base);
  const res = prep(w);
  assert.equal(existsSync(victim), false, `written through the link: ${JSON.stringify(res)}`);
  assert.deepEqual(snap(w.base), before);
  assert.ok(res.missing.includes('gateway-go'), JSON.stringify(res));
  assert.ok(res.warnings.some((x) => x.startsWith('gateway-go: unsafe path')), JSON.stringify(res.warnings));
});

// ---------------------------------------------------------------- e2e-rabbitmq-porta-por-worktree AC-4
const PORT_SLUG = 'e2e-rabbitmq-porta-por-worktree';
const envWarnings = (res) => res.warnings.filter((x) => x.includes('.env'));
const PORT_KEYS = ['APP_PORT', 'FRONTEND_PORT', 'SOCKET_PORT', 'POSTGRES_PORT', 'REDIS_PORT', 'RABBITMQ_PORT', 'RABBITMQ_MGMT_PORT', 'EVOLUTION_PORT', 'LANDING_PORT'];

function portWorld() {
  const w = world();
  const example = PORT_KEYS.map((k, i) => `${k}=${3000 + i}`).join('\n') + '\nJWT_SECRET=example\n';
  put(join(w.tree, '.env.example'), example);
  put(join(w.main, '.env.example'), example);
  return w;
}
function checkPortsRow(row, res) {
  const done = row['expected: done'];
  const warns = row['expected: warnings'];
  if (/^contains `\.env`/.test(done)) assert.ok(res.done.includes('.env'), `done: ${JSON.stringify(res.done)}`);
  else assert.ok(!res.done.includes('.env'), `done: ${JSON.stringify(res.done)}`);
  if (/^no `\.env` warning/.test(warns)) assert.deepEqual(envWarnings(res), [], JSON.stringify(res.warnings));
  else assert.ok(envWarnings(res).length > 0, `warnings: ${JSON.stringify(res.warnings)}`);
}

for (const row of specRows('e2e-rabbitmq-porta-por-worktree', 'AC-4')) {
  if (row.ex === 'a') {
    test('e2e-rabbitmq-porta-por-worktree AC-4.a: worktree without .env — done contains .env, no .env warning', () => {
      const w = portWorld();
      const { run } = mkRun();
      const res = prepareEnv(w.tree, { main: w.main, run });
      checkPortsRow(row, res);
      const text = readFileSync(join(w.tree, '.env'), 'utf8');
      for (const k of PORT_KEYS) assert.match(text, new RegExp(`^${k}=2\\d{4}$`, 'm'));
    });
  }
  if (row.ex === 'b') {
    test('e2e-rabbitmq-porta-por-worktree AC-4.b: worktree with the 9 derived ones — done without .env, no .env warning', () => {
      const w = portWorld();
      const { run } = mkRun();
      prepareEnv(w.tree, { main: w.main, run });
      assert.ok(existsSync(join(w.tree, '.env')), 'first prepareEnv wrote the ports');
      const bytes = readFileSync(join(w.tree, '.env'));
      const res = prepareEnv(w.tree, { main: w.main, run });
      checkPortsRow(row, res);
      assert.ok(readFileSync(join(w.tree, '.env')).equals(bytes));
    });
  }
  if (row.ex === 'c') {
    test('e2e-rabbitmq-porta-por-worktree AC-4.c: .env symlink — done without .env, warning names .env', () => {
      const w = portWorld();
      const target = join(w.base, 'target.env');
      writeFileSync(target, 'APP_PORT=3000\n');
      symlinkSync(target, join(w.tree, '.env'));
      const { run } = mkRun();
      const res = prepareEnv(w.tree, { main: w.main, run });
      checkPortsRow(row, res);
      assert.equal(readFileSync(target, 'utf8'), 'APP_PORT=3000\n');
    });
  }
  if (row.ex === 'd') {
    test('e2e-rabbitmq-porta-por-worktree AC-4.d: main checkout — done without .env, no .env warning, .env not created', () => {
      const w = portWorld();
      const { run } = mkRun();
      const res = prepareEnv(w.main, { main: w.main, run });
      checkPortsRow(row, res);
      assert.ok(!existsSync(join(w.main, '.env')));
    });
  }
}

test('e2e-rabbitmq-porta-por-worktree AC-4: a thrown port-writer exception becomes a warning and prepareEnv still returns', () => {
  const w = portWorld();
  const { run } = mkRun();
  const res = prepareEnv(w.tree, { main: w.main, run, writePorts: () => { throw new Error('boom'); } });
  assert.ok(!res.done.includes('.env'));
  assert.equal(envWarnings(res).length, 1);
  assert.ok(Array.isArray(res.missing));
});
