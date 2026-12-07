// Item merge-approved-checks-first, AC-6 and R-2 — the temporary merge tree: created under the OS
// tmpdir as `gated-merge-check-<pid>-<random>`, registered as a detached worktree, removed on every
// way out (green, red, a throwing check, SIGTERM of the CLI), and the start of a run sweeps only the
// leftovers it may (real dir, current uid, numeric dead pid). Rows are the cases (specRows).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/merge-approved-tree.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, lstatSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as M from './merge-approved.mjs';
import { makeRepo, git, write, commitAll } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SLUG = 'merge-approved-checks-first';
const need = (n) =>
  M[n] ??
  (() => {
    throw new Error(`NotImplemented: ${n}`);
  });
const PREFIX = M.MERGE_TREE_PREFIX ?? 'gated-merge-check-';
const BRANCH = 'fix/b';

const temps = [];
const lives = [];
after(() => {
  for (const p of lives) p.kill();
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const tempDir = (p = 'mt-') => {
  const d = mkdtempSync(join(tmpdir(), p));
  temps.push(d);
  return d;
};

// Main checkout on development; fix/b changes packages/p. `slow.js` holds a check open on demand.
function fixture() {
  const root = makeRepo(
    {
      'a.txt': 'a\n',
      'packages/p/package.json': JSON.stringify({ name: 'p', scripts: { typecheck: 'node slow.js', build: 'node slow.js' } }),
      // Minimal lockfile so the pre-merge `npm ci --ignore-scripts` of packages/p passes offline.
      'packages/p/package-lock.json': JSON.stringify({ name: 'p', lockfileVersion: 3, requires: true, packages: { '': { name: 'p' } } }),
      'packages/p/slow.js':
        "const fs = require('fs');\nif (process.env.CHECK_PIDFILE) fs.writeFileSync(process.env.CHECK_PIDFILE, String(process.pid));\nsetInterval(() => {}, 1000);\n",
    },
    { branch: BRANCH },
  );
  temps.push(root);
  write(root, 'packages/p/src/x.ts', 'export const x = 1;\n');
  commitAll(root, 'branch work');
  const sha = git(root, ['rev-parse', `refs/heads/${BRANCH}`]);
  git(root, ['checkout', '-q', 'development']);
  write(
    root,
    '.claude/state/approvals/fix__b.json',
    JSON.stringify({ branch: BRANCH, sha, override: null, decision: 'MERGE', at: new Date().toISOString() }),
  );
  return { root, sha, tmp: tempDir('mt-tmp-'), devBefore: git(root, ['rev-parse', 'refs/heads/development']) };
}

const trees = (tmp) => readdirSync(tmp).filter((n) => n.startsWith(PREFIX));
const worktrees = (root) => git(root, ['worktree', 'list', '--porcelain']);
const dev = (root) => git(root, ['rev-parse', 'refs/heads/development']);
const exitOf = (r) => (r ? need('mergeExitCode')(r) : 1);
const deadPid = () => spawnSync('node', ['-e', '0']).pid;
const isDead = (pid) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return e.code === 'ESRCH';
  }
};

// Runs mergeApproved; an escaping exception is the CLI's exit 1.
function run(fx, opts) {
  try {
    return { r: need('mergeApproved')({ root: fx.root, branch: BRANCH, decision: 'MERGE', tmp: fx.tmp, ...opts }), threw: null };
  } catch (e) {
    return { r: null, threw: e };
  }
}
const ok = () => ({ status: 0, tail: '' });
const red = () => ({ status: 2, tail: 'boom' });
const boom = () => {
  throw new Error('check exploded');
};

const ROWS = specRows('merge-approved-checks-first', 'AC-6');
const TREE = 'expected: temporary tree';
const DEVCOL = 'expected: development';
const EXIT = 'expected: exit';
const expectAdvance = (row) => !/does not move/.test(row[DEVCOL]);

// --- AC-6 a-c: execution outcomes -------------------------------------------------------------

const RUNS = { a: ok, b: red, c: boom };
for (const row of ROWS.filter((r) => RUNS[r.ex])) {
  test(`${SLUG} AC-6.${row.ex}: ${row.situation} → tree gone at the end, development ${row[DEVCOL]}, exit ${row[EXIT]}`, () => {
    const fx = fixture();
    const seen = [];
    const runCheck = (cmd, o) => {
      seen.push({ cwd: o.cwd, exists: existsSync(o.cwd), listed: worktrees(fx.root).includes(o.cwd) });
      return RUNS[row.ex](cmd, o);
    };
    const { r } = run(fx, { runCheck });
    assert.ok(seen.length > 0, 'a check ran in a tree');
    const first = seen[0];
    assert.equal(join(first.cwd, '..'), fx.tmp, 'tree lives directly under the injected tmpdir');
    const name = first.cwd.slice(fx.tmp.length + 1);
    assert.match(name, new RegExp(`^${PREFIX}${process.pid}-[^/]+$`), 'prefix + this pid + random');
    assert.ok(first.exists, 'tree exists while the check runs');
    assert.ok(first.listed, 'tree is a registered worktree while the check runs');
    assert.deepEqual(trees(fx.tmp), [], `${row[TREE]}: nothing left in tmp`);
    assert.ok(!worktrees(fx.root).includes(first.cwd), 'git worktree list no longer cites it');
    assert.equal(exitOf(r), Number(row[EXIT]));
    assert.equal(dev(fx.root) !== fx.devBefore, expectAdvance(row), row[DEVCOL]);
  });
}

// --- AC-6 d: SIGTERM to the real CLI during a check ---------------------------------------------

for (const row of ROWS.filter((r) => r.ex === 'd')) {
  test(`${SLUG} AC-6.d: ${row.situation} → child check ended, tree gone, development ${row[DEVCOL]}, exit ${row[EXIT]}`, async () => {
    const fx = fixture();
    const pidfile = join(fx.tmp, 'check.pid');
    const cli = spawn('node', [join(fx.root, '.claude/hooks/merge-approved.mjs'), BRANCH], {
      cwd: fx.root,
      env: { ...process.env, TMPDIR: fx.tmp, CHECK_PIDFILE: pidfile },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    cli.stdout.on('data', (d) => (out += d));
    cli.stderr.on('data', (d) => (out += d));
    const closed = new Promise((res) => cli.on('close', (code, signal) => res({ code, signal })));
    try {
      const deadline = Date.now() + 20000;
      while (!existsSync(pidfile) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
      assert.ok(existsSync(pidfile), `the check started: ${out}`);
      const checkPid = Number(readFileSync(pidfile, 'utf8'));
      assert.ok(trees(fx.tmp).length === 1, 'a tree exists during the check');
      cli.kill('SIGTERM');
      const { code } = await closed;
      for (let i = 0; i < 100 && !isDead(checkPid); i++) await new Promise((r) => setTimeout(r, 50));
      assert.ok(isDead(checkPid), 'the child check was ended');
      assert.deepEqual(trees(fx.tmp), [], row[TREE]);
      assert.ok(!worktrees(fx.root).includes(PREFIX), 'git worktree list does not cite a merge tree');
      assert.equal(code, Number(row[EXIT]));
    } finally {
      cli.kill('SIGKILL');
      if (existsSync(pidfile)) {
        try {
          process.kill(Number(readFileSync(pidfile, 'utf8')), 'SIGKILL');
        } catch {}
      }
    }
    assert.equal(dev(fx.root), fx.devBefore, row[DEVCOL]);
  });
}

// --- AC-6 e-j: the sweep at the start of a run --------------------------------------------------

// seed(tmp) → { path, extra? } ; the entry is whatever the row plants in the tmpdir.
function plant(ex, tmp) {
  const outside = tempDir('mt-outside-');
  writeFileSync(join(outside, 'precious'), 'keep');
  const file = (p) => {
    mkdirSync(p);
    writeFileSync(join(p, 'f'), 'x');
    return p;
  };
  if (ex === 'e') return { path: file(join(tmp, `${PREFIX}${deadPid()}-x`)), removed: true };
  if (ex === 'f') {
    const live = spawn('node', ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
    lives.push(live);
    live.unref();
    return { path: file(join(tmp, `${PREFIX}${live.pid}-y`)), removed: false };
  }
  if (ex === 'g') return { path: file(join(tmp, 'other-prefix-1-z')), removed: false };
  if (ex === 'h') {
    const p = join(tmp, `${PREFIX}${deadPid()}-s`);
    symlinkSync(outside, p);
    return { path: p, removed: false, target: outside };
  }
  if (ex === 'i') return { path: file(join(tmp, `${PREFIX}abc-z`)), removed: false };
  // j: pid 1 belongs to someone else — kill(1, 0) answers EPERM (alive) for a non-root uid.
  return { path: file(join(tmp, `${PREFIX}1-w`)), removed: false };
}

for (const row of ROWS.filter((r) => 'efghij'.includes(r.ex))) {
  test(`${SLUG} AC-6.${row.ex}: ${row.situation} → ${row[TREE]}`, (t) => {
    if (row.ex === 'j' && process.getuid?.() === 0) return t.skip('root: kill(1, 0) is not EPERM');
    const fx = fixture();
    const planted = plant(row.ex, fx.tmp);
    run(fx, { runCheck: ok });
    if (planted.removed) assert.ok(!existsSync(planted.path), 'dead-pid leftover removed');
    else {
      assert.ok(lstatSync(planted.path, { throwIfNoEntry: false }), 'entry untouched');
      if (!lstatSync(planted.path).isSymbolicLink()) assert.ok(existsSync(join(planted.path, 'f')), 'content untouched');
    }
    if (planted.target) assert.ok(existsSync(join(planted.target, 'precious')), 'symlink target untouched');
  });
}

test(`${SLUG} AC-6.e: pruneMergeTrees reports what it removed and runs with an injected alive`, () => {
  const fx = fixture();
  const dead = join(fx.tmp, `${PREFIX}4242-x`);
  const live = join(fx.tmp, `${PREFIX}4343-y`);
  mkdirSync(dead);
  mkdirSync(live);
  const r = need('pruneMergeTrees')(fx.root, { tmp: fx.tmp, alive: (pid) => pid === 4343 });
  assert.ok(!existsSync(dead));
  assert.ok(existsSync(live));
  assert.deepEqual(r.removed.map((p) => p.split('/').pop()), [`${PREFIX}4242-x`]);
  assert.deepEqual(r.warnings, []);
});

// --- AC-6 k: the removal at the end fails -------------------------------------------------------

for (const row of ROWS.filter((r) => r.ex === 'k')) {
  test(`${SLUG} AC-6.k: ${row.situation} → ${row[TREE]}`, () => {
    const fx = fixture();
    let treeDir = null;
    const prepareTree = (root, commit) => {
      const real = need('prepareMergeTree')(root, commit);
      treeDir = real.dir;
      return {
        dir: real.dir,
        cleanup: () => {
          throw new Error('EBUSY: cannot remove');
        },
      };
    };
    const captured = [];
    const orig = { out: process.stdout.write, err: process.stderr.write };
    process.stdout.write = (c, ...a) => (captured.push(String(c)), true);
    process.stderr.write = (c, ...a) => (captured.push(String(c)), true);
    let r;
    try {
      r = run(fx, { runCheck: ok, prepareTree }).r;
    } finally {
      process.stdout.write = orig.out;
      process.stderr.write = orig.err;
    }
    assert.ok(treeDir, 'a tree was prepared');
    assert.ok(existsSync(treeDir), row[TREE]);
    const text = captured.join('') + JSON.stringify(r);
    assert.ok(text.includes(`warning: temporary tree not removed: ${treeDir}`), text);
    assert.equal(exitOf(r), Number(row[EXIT]));
    assert.equal(dev(fx.root) !== fx.devBefore, expectAdvance(row), row[DEVCOL]);
    spawnSync('git', ['worktree', 'remove', '--force', treeDir], { cwd: fx.root });
    rmSync(treeDir, { recursive: true, force: true });
  });
}

// --- R-2: any execution that ends leaves no tree of its pid --------------------------------------

test(`${SLUG} R-2: after green, red, throwing and repeated executions no tree of this pid is left in tmp or in git worktree list`, () => {
  const kinds = [ok, red, boom, ok, boom, red];
  const fx = fixture();
  for (const [i, runCheck] of kinds.entries()) {
    // each execution on a fresh repo sharing the tmpdir: the property is per execution
    const f = i === 0 ? fx : { ...fixture(), tmp: fx.tmp };
    let prepared = 0;
    run(f, { runCheck: (c, o) => ((prepared += o.cwd.startsWith(fx.tmp) ? 1 : 0), runCheck(c, o)) });
    assert.ok(prepared > 0, `execution ${i}: the checks ran in a tree under tmp`);
    assert.deepEqual(trees(fx.tmp).filter((n) => n.startsWith(`${PREFIX}${process.pid}-`)), [], `execution ${i}`);
    assert.ok(!worktrees(f.root).includes(`${PREFIX}${process.pid}-`), `execution ${i}: git worktree list`);
  }
});

test(`${SLUG} AC-6.l: a leftover directory of another uid with a dead pid is left untouched and not reported removed`, (t) => {
  const fx = fixture();
  const dir = join(fx.tmp, `${PREFIX}${deadPid()}-u`);
  mkdirSync(dir);
  writeFileSync(join(dir, 'f'), 'x');
  const owner = lstatSync(dir).uid;
  t.mock.method(process, 'getuid', () => owner + 1);
  const r = need('pruneMergeTrees')(fx.root, { tmp: fx.tmp, alive: () => false });
  assert.ok(existsSync(join(dir, 'f')), 'content untouched');
  assert.deepEqual(r.removed, []);
  assert.deepEqual(r.warnings, []);
});

// --- AC-6 d: a signal between the last check and the merge ----------------------------------------

// The last pre-merge check of the fixture below (`npm --prefix packages/p run build`): fills its tree with junk, so the
// removal of the tree takes a while, leaves a detached helper that SIGTERMs the CLI as soon as the check's npm process
// (the CLI's child) is gone, and exits 0.
const LAST_CHECK_JS = String.raw`
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const cli = Number(fs.readFileSync(process.env.CLI_PIDFILE, "utf8"));
const junk = path.join(process.cwd(), "junk");
fs.mkdirSync(junk, { recursive: true });
for (let i = 0; i < Number(process.env.JUNK_N || 0); i++) fs.writeFileSync(path.join(junk, "f" + i), "x");
const ppidOf = (pid) => {
  try {
    const s = fs.readFileSync("/proc/" + pid + "/stat", "utf8");
    return Number(s.slice(s.lastIndexOf(")") + 2).split(" ")[1]);
  } catch {
    return 0;
  }
};
let top = process.pid;
for (let p = ppidOf(top); p > 1 && p !== cli; p = ppidOf(p)) top = p;
const helper = [
  'const fs = require("fs");',
  "const [top, cli] = process.argv.slice(1).map(Number);",
  'const gone = () => { try { const s = fs.readFileSync("/proc/" + top + "/stat", "utf8"); return s.slice(s.lastIndexOf(")") + 2)[0] === "Z"; } catch { return true; } };',
  'const fire = () => { try { process.kill(cli, "SIGTERM"); } catch {} };',
  "const tick = () => (gone() ? fire() : setImmediate(tick));",
  "tick();",
].join("\n");
spawn(process.execPath, ["-e", helper, String(top), String(cli)], { detached: true, stdio: "ignore" }).unref();
process.exit(0);
`;

// Main checkout on development; fix/b changes packages/p, whose only checks are its `ci` and the build above.
function lastCheckFixture() {
  const root = makeRepo(
    {
      'a.txt': 'a\n',
      'packages/p/package.json': JSON.stringify({ name: 'p', scripts: { build: 'node last.js' } }),
      'packages/p/package-lock.json': JSON.stringify({ name: 'p', lockfileVersion: 3, requires: true, packages: { '': { name: 'p' } } }),
      'packages/p/last.js': LAST_CHECK_JS,
    },
    { branch: BRANCH },
  );
  temps.push(root);
  write(root, 'packages/p/src/x.ts', 'export const x = 1;\n');
  commitAll(root, 'branch work');
  const sha = git(root, ['rev-parse', `refs/heads/${BRANCH}`]);
  git(root, ['checkout', '-q', 'development']);
  write(
    root,
    '.claude/state/approvals/fix__b.json',
    JSON.stringify({ branch: BRANCH, sha, override: null, decision: 'MERGE', at: new Date().toISOString() }),
  );
  return { root, tmp: tempDir('mt-sig-'), devBefore: dev(root) };
}

// Runs the real CLI on the fixture; `signal: false` points the helper at a pid that does not exist.
async function cliAfterLastCheck(fx, { signal = true } = {}) {
  const pidfile = join(fx.tmp, signal ? 'cli.pid' : 'nobody.pid');
  if (!signal) writeFileSync(pidfile, '999999999');
  const cli = spawn('node', [join(fx.root, '.claude/hooks/merge-approved.mjs'), BRANCH], {
    cwd: fx.root,
    env: { ...process.env, TMPDIR: fx.tmp, CLI_PIDFILE: pidfile, JUNK_N: '3000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (signal) writeFileSync(pidfile, String(cli.pid));
  let out = '';
  cli.stdout.on('data', (d) => (out += d));
  cli.stderr.on('data', (d) => (out += d));
  const { code, sig } = await new Promise((res) => cli.on('close', (c, s) => res({ code: c, sig: s })));
  // A git the CLI left behind (a merge started as it ended) finishes before development is read.
  await new Promise((r) => setTimeout(r, 1000));
  return { code, sig, out: out.slice(-600), moved: dev(fx.root) !== fx.devBefore, left: trees(fx.tmp) };
}

test('merge-approved-checks-first AC-6.d: SIGTERM just after the last green pre-merge check leaves development where it was', async (t) => {
  if (!existsSync('/proc/self/stat')) return t.skip('the helper reads /proc');
  const control = await cliAfterLastCheck(lastCheckFixture(), { signal: false });
  assert.equal(control.code, 0, `without the signal the fixture merges: ${control.out}`);
  assert.ok(control.moved, 'without the signal development moves');
  for (let i = 0; i < 3; i++) {
    const fx = lastCheckFixture();
    const r = await cliAfterLastCheck(fx);
    const said = `run ${i}: exit ${r.code}, signal ${r.sig}: ${r.out}`;
    assert.equal(r.moved, false, `development where it was — ${said}`);
    assert.equal(r.code, 1, `nothing merged, exit 1 — ${said}`);
    assert.deepEqual(r.left, [], `no temporary tree left — ${said}`);
    assert.ok(!worktrees(fx.root).includes(PREFIX), `git worktree list does not cite a merge tree — ${said}`);
  }
});

// --- AC-6 d, in process: where a run meets the signal (`stop`: the seam the CLI's worker gets) ------

// A fake of the CLI's signal state; `at` is where the signal lands: 'before' the checks start, during the 'first'
// check (which still exits 0), or 'after' the last green check, before the point of no return (`decide`).
function signalAt(at) {
  let sig = null;
  const calls = [];
  const stop = {
    startChecks: () => {
      if (at === 'before') sig = 'SIGINT';
      return sig === null;
    },
    stopped: () => sig,
    decide: () => {
      if (at === 'after') sig = 'SIGTERM';
      return sig === null;
    },
  };
  const runCheck = (cmd) => {
    calls.push(cmd);
    if (at === 'first') sig = 'SIGTERM';
    return { status: 0, tail: '' };
  };
  return { stop, runCheck, calls };
}

function interruptedRun(at) {
  const fx = fixture();
  const s = signalAt(at);
  const { r, threw } = run(fx, { runCheck: s.runCheck, stop: s.stop });
  assert.ok(r, `mergeApproved returned: ${threw?.message}`);
  assert.equal(exitOf(r), 1, String(r.reason));
  assert.match(String(r.reason), /interrupted by SIG(INT|TERM)/);
  assert.equal(dev(fx.root), fx.devBefore, 'development stays where it was');
  assert.deepEqual(trees(fx.tmp), [], 'no temporary tree left');
  assert.ok(!existsSync(need('checksRefusalPath')(fx.root, BRANCH)), 'an interrupted run records no refusal of the checks');
  return { fx, calls: s.calls };
}

test('merge-approved-checks-first AC-6.d: a signal before the pre-merge checks start runs none of them and refuses', () => {
  assert.deepEqual(interruptedRun('before').calls, []);
});

test('merge-approved-checks-first AC-6.d: a signal during a pre-merge check starts no further check and refuses', () => {
  assert.equal(interruptedRun('first').calls.length, 1);
});

test('merge-approved-checks-first AC-6.d: a signal after the last green pre-merge check, before the merge, refuses', () => {
  const { fx, calls } = interruptedRun('after');
  const reg = need('mergedRegistry')(fx.root);
  const plan = need('preMergePlan')(['packages/p/src/x.ts'], { dev: reg, merged: reg, exists: () => true }).plan;
  assert.ok(plan.length > 1, `the fixture plans more than one check: ${plan}`);
  assert.deepEqual(calls, plan, 'every check ran, green');
});

test('merge-approved-checks-first AC-6.d: the signal ends the check processes below the CLI, never a git process or what it runs', () => {
  const ps = ['  100     1 node', '  101   100 npm', '  102   101 sh', '  103   102 node', '  104   100 git', '  105   104 sh', '  200     1 node', '  201   200 npm', ''].join('\n');
  assert.deepEqual([...need('checkProcesses')(ps, 100)].sort((a, b) => a - b), [101, 102, 103]);
});

test('merge-approved-checks-first AC-6.d: a signal before the pre-merge checks start makes no temporary tree', () => {
  const fx = fixture();
  const s = signalAt('before');
  let made = 0;
  const prepareTree = (...a) => (made++, need('prepareMergeTree')(...a));
  const { r, threw } = run(fx, { runCheck: s.runCheck, stop: s.stop, prepareTree });
  assert.ok(r, `mergeApproved returned: ${threw?.message}`);
  assert.equal(exitOf(r), 1, String(r.reason));
  assert.equal(made, 0, 'no tree is made once the signal came');
});

test('merge-approved-checks-first AC-6.d: SIGINT to the CLI during a check prints the refusal naming the signal, exit 1', async () => {
  const fx = fixture();
  const pidfile = join(fx.tmp, 'check.pid');
  const cli = spawn('node', [join(fx.root, '.claude/hooks/merge-approved.mjs'), BRANCH], {
    cwd: fx.root,
    env: { ...process.env, TMPDIR: fx.tmp, CHECK_PIDFILE: pidfile },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  cli.stdout.on('data', (d) => (out += d));
  const closed = new Promise((res) => cli.on('close', (code) => res(code)));
  try {
    const deadline = Date.now() + 20000;
    while (!existsSync(pidfile) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    assert.ok(existsSync(pidfile), 'the check started');
    cli.kill('SIGINT');
    assert.equal(await closed, 1, `nothing merged, exit 1: ${out}`);
    const res = JSON.parse(out);
    assert.equal(res.ok, false);
    assert.match(res.reason, /interrupted by SIGINT before the merge \(nothing was merged\)/);
  } finally {
    cli.kill('SIGKILL');
    if (existsSync(pidfile)) {
      try {
        process.kill(Number(readFileSync(pidfile, 'utf8')), 'SIGKILL');
      } catch {}
    }
  }
  assert.equal(dev(fx.root), fx.devBefore, 'development where it was');
  assert.deepEqual(trees(fx.tmp), [], 'no temporary tree left');
});
