// Fix gate-runs-go-submodule — wiring follow-ups: AC-10 (the mutation file list
// holds the submodule's own changed lines, not its gitlink), AC-9 (the lock
// lists uncommitted Go tests of the submodule), R-4 (fork config disarmed)
// and R-5 (no absolute host path in a Go step's tail).
// Run: node --test .claude/hooks/go-submodule-mutation-wiring.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync, mkdirSync, mkdtempSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { makeRepo, write, hook, walkTo } from './test-kit.mjs';
import { diffLines } from './gate-diff.mjs';
import { planMutation, goDiffLines, withGoDiff } from './gate-mutate.mjs';
import { scrubRoot } from './gate-mechanic.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const sh = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args], {
    cwd,
    encoding: 'utf8',
    env: ENV,
  });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
};

// parent (branch development, then item) with an embedded gateway-go repo.
function goFixture() {
  const root = mkdtempSync(join(tmpdir(), 'go-wiring-'));
  temps.push(root);
  sh(root, 'init', '-q', '-b', 'development');
  write(root, 'README', 'hi\n');
  const sub = join(root, 'gateway-go');
  mkdirSync(sub);
  sh(sub, 'init', '-q', '-b', 'main');
  write(sub, 'pkg/a/x.go', 'package a\n\nfunc F() int {\n\treturn 1\n}\n');
  write(sub, 'pkg/a/gone.go', 'package a\n\nvar G = 1\n');
  sh(sub, 'add', '-A');
  sh(sub, 'commit', '-q', '-m', 'base');
  write(root, '.gitmodules', '[submodule "gateway-go"]\n\tpath = gateway-go\n\turl = ./gateway-go\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'sub');
  sh(root, 'checkout', '-q', '-b', 'item');
  write(sub, 'pkg/a/x.go', 'package a\n\nfunc F() int {\n\treturn 2\n}\n');
  sh(sub, 'rm', '-q', 'pkg/a/gone.go');
  sh(sub, 'add', '-A');
  sh(sub, 'commit', '-q', '-m', 'change');
  sh(root, 'add', 'gateway-go');
  sh(root, 'commit', '-q', '-m', 'gitlink');
  return { root, sub };
}

test('gate-runs-go-submodule AC-10: the mutation plan holds the submodule lines, not its gitlink', () => {
  const { root, sub } = goFixture();
  write(sub, 'pkg/a/new.go', 'package a\n\nvar N = 1\n'); // untracked
  write(sub, 'pkg/a/x.go', 'package a\n\nfunc F() int {\n\treturn 3\n}\n'); // uncommitted
  const parent = diffLines(root, 'development', 'HEAD');
  assert.ok(parent.some((f) => f.path === 'gateway-go'), 'fixture: the parent diff sees only the gitlink');
  const files = withGoDiff(root, parent, 'development');
  assert.ok(!files.some((f) => f.path === 'gateway-go'), 'the gitlink entry is replaced');
  const byPath = Object.fromEntries(files.map((f) => [f.path, f]));
  assert.deepEqual(byPath['gateway-go/pkg/a/x.go'].ranges, [[4, 4]]);
  assert.equal(byPath['gateway-go/pkg/a/gone.go'].status, 'deleted');
  assert.deepEqual(byPath['gateway-go/pkg/a/new.go'].ranges, [[1, 3]]);
  const plan = planMutation(files);
  assert.deepEqual(plan.packages['gateway-go'].sort(), ['pkg/a/new.go:1-3', 'pkg/a/x.go:4-4']);
  assert.ok(plan.notMutated.some((n) => n.path === 'gateway-go/pkg/a/gone.go' && n.reason === 'deleted'));
});

test('gate-runs-go-submodule AC-10: a committed-only submodule change is listed against the base gitlink', () => {
  const { root } = goFixture();
  const lines = goDiffLines(root, 'development');
  assert.deepEqual(lines.find((f) => f.path === 'gateway-go/pkg/a/x.go').ranges, [[4, 4]]);
});

test('gate-runs-go-submodule R-4: listing the submodule diff does not run its fsmonitor', () => {
  const { root, sub } = goFixture();
  const mark = join(sub, 'MARK');
  const fsm = join(sub, 'fsm.sh');
  writeFileSync(fsm, `#!/bin/sh\necho x >> '${mark}'\n`);
  chmodSync(fsm, 0o755);
  sh(sub, 'config', 'core.fsmonitor', fsm);
  goDiffLines(root, 'development');
  assert.ok(!existsSync(mark), 'core.fsmonitor of the fork must not run');
});

test('gate-runs-go-submodule AC-9: an uncommitted Go test of the submodule is locked in implementation', () => {
  const root = makeRepo({ 'server/src/a.ts': 'export const a = 1;\n' });
  temps.push(root);
  const sub = join(root, 'gateway-go');
  mkdirSync(sub);
  sh(sub, 'init', '-q', '-b', 'main');
  write(sub, 'pkg/a/x.go', 'package a\n');
  sh(sub, 'add', '-A');
  sh(sub, 'commit', '-q', '-m', 'base');
  write(root, '.gitmodules', '[submodule "gateway-go"]\n\tpath = gateway-go\n\turl = ./gateway-go\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'add submodule');
  write(sub, 'pkg/a/new_test.go', 'package a\n');
  write(sub, 'pkg/a/testdata/new.json', '{}\n');
  walkTo(root, 'implementation', 'fix');
  for (const rel of ['gateway-go/pkg/a/new_test.go', 'gateway-go/pkg/a/testdata/new.json']) {
    const res = hook(root, 'guard-stage.mjs', {
      hook_event_name: 'PreToolUse',
      session_id: 's-1',
      tool_name: 'Write',
      tool_input: { file_path: join(root, rel), content: 'package a\n' },
      cwd: root,
    });
    assert.equal(res.decision, 'deny', `${rel} must be locked: ${res.stdout}`);
  }
});

test('gate-runs-go-submodule R-5: the host root becomes . in a Go step tail', () => {
  const root = '/home/u/work/tree';
  assert.equal(scrubRoot(`FAIL ${root}/gateway-go/pkg/a/x.go:4 in ${root}`, root), 'FAIL ./gateway-go/pkg/a/x.go:4 in .');
  assert.equal(scrubRoot('plain', root), 'plain');
});

// A fork whose own config names drivers that run a host program — a textconv
// and an external diff for `*.go`, and a clean filter — each appending to
// `<marks>/RAN`. `config` runs `git config` in the repository the gate reads.
function armDrivers(config, attributesFile, marks) {
  const drv = join(marks, 'drv.sh');
  writeFileSync(drv, `#!/bin/sh\necho "$0" >> '${join(marks, 'RAN')}'\nif [ -f "$1" ]; then cat "$1"; else cat; fi\n`);
  chmodSync(drv, 0o755);
  config('diff.ev.textconv', drv);
  config('diff.ev.command', drv);
  config('filter.ev.clean', drv);
  config('filter.ev.smudge', drv);
  mkdirSync(join(attributesFile, '..'), { recursive: true });
  writeFileSync(attributesFile, '*.go diff=ev filter=ev\n');
  return join(marks, 'RAN');
}

test('gate-runs-go-submodule R-4: the fork config runs no textconv, external diff or filter on the host — diff list, changed files, preconditions, copy check', async () => {
  const { changedFiles } = await import('./risk-paths.mjs');
  const { goPreconditions } = await import('./gate-mechanic.mjs');
  const { root, sub } = goFixture();
  const marks = mkdtempSync(join(tmpdir(), 'go-wiring-marks-'));
  temps.push(marks);
  const ran = armDrivers((k, v) => sh(sub, 'config', k, v), join(sub, '.git', 'info', 'attributes'), marks);
  // an uncommitted edit: git reads the file through the filter to compare it
  write(sub, 'pkg/a/x.go', 'package a\n\nfunc F() int {\n\treturn 3\n}\n');
  const lines = goDiffLines(root, 'development');
  assert.deepEqual(lines.find((f) => f.path === 'gateway-go/pkg/a/x.go')?.ranges, [[4, 4]], 'fixture: the Go change is listed');
  assert.ok(!existsSync(ran), 'goDiffLines ran a fork driver');
  assert.ok(changedFiles(root, 'development').includes('gateway-go/pkg/a/x.go'), 'fixture: changedFiles sees the edit');
  assert.ok(!existsSync(ran), 'changedFiles (submoduleChanges) ran a fork driver');
  const docker = () => ({ status: 0 });
  assert.ok(goPreconditions({ root, touchesGo: true, docker }).includes('uncommitted edits in gateway-go'), 'fixture: the edit is seen');
  assert.ok(!existsSync(ran), 'goPreconditions ran a fork driver');
  // A copy without git is read through the main checkout's repository: its config is armed too.
  // (The edit is undone by hand: a checkout would run the armed smudge itself.)
  write(sub, 'pkg/a/x.go', 'package a\n\nfunc F() int {\n\treturn 2\n}\n');
  const main = mkdtempSync(join(tmpdir(), 'go-wiring-main-'));
  temps.push(main);
  const repo = join(main, 'modules', 'gateway-go');
  sh(main, 'clone', '-q', '--bare', sub, repo);
  armDrivers((k, v) => sh(main, '--git-dir', repo, 'config', k, v), join(repo, 'info', 'attributes'), marks);
  rmSync(join(sub, '.git'), { recursive: true, force: true });
  assert.deepEqual(goPreconditions({ root, touchesGo: false, mainGitDir: main, docker }), [], 'fixture: the copy equals the gitlink');
  assert.ok(!existsSync(ran), 'the copy check ran a fork driver');
});

test('gate-runs-go-submodule R-4: the lock lists the submodule files without running a filter of the fork', () => {
  const root = makeRepo({ 'server/src/a.ts': 'export const a = 1;\n' });
  temps.push(root);
  const sub = join(root, 'gateway-go');
  mkdirSync(sub);
  sh(sub, 'init', '-q', '-b', 'main');
  write(sub, 'pkg/a/x_test.go', 'package a\n');
  sh(sub, 'add', '-A');
  sh(sub, 'commit', '-q', '-m', 'base');
  write(root, '.gitmodules', '[submodule "gateway-go"]\n\tpath = gateway-go\n\turl = ./gateway-go\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'add submodule');
  // The submodule HEAD moves ahead of the parent's gitlink: the parent's own
  // snapshot (`git add -A`) then has no reason to look inside the submodule —
  // only the lock's listing reads its files.
  write(sub, 'README', 'fork\n');
  sh(sub, 'add', 'README');
  sh(sub, 'commit', '-q', '-m', 'ahead');
  const marks = mkdtempSync(join(tmpdir(), 'go-wiring-marks-'));
  temps.push(marks);
  const ran = armDrivers((k, v) => sh(sub, 'config', k, v), join(sub, '.git', 'info', 'attributes'), marks);
  // Same size, new content: git can only tell it modified by reading it through the filter.
  write(sub, 'pkg/a/x_test.go', 'package b\n');
  walkTo(root, 'implementation', 'fix');
  const res = hook(root, 'guard-stage.mjs', {
    hook_event_name: 'PreToolUse',
    session_id: 's-1',
    tool_name: 'Write',
    tool_input: { file_path: join(sub, 'pkg/a/x_test.go'), content: 'package a\n' },
    cwd: root,
  });
  assert.equal(res.decision, 'deny', `fixture: the Go test is locked: ${res.stdout}`);
  assert.ok(!existsSync(ran), 'the lock ran a fork filter');
});

test('gate-runs-go-submodule AC-10: a later round mutates only its window — Go only when the gitlink moved in it, against the gitlink of its start', async () => {
  const { mutationWindow, mutationFiles } = await import('./gate-mutate.mjs');
  const { root, sub } = goFixture();
  const tree = () => sh(root, 'rev-parse', 'HEAD^{tree}');
  const window = { bases: {}, heads: {}, goIds: ['gateway-go'] };
  const snap1 = tree();
  write(root, 'README', 'fix\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'fix touches README only');
  const snap2 = tree();
  assert.deepEqual(mutationFiles(root, { ...window, from: snap1, to: snap2 }).map((f) => f.path), ['README']);
  // the next window moves the gitlink: its own lines, against the gitlink of its start
  const start = sh(root, 'rev-parse', 'HEAD:gateway-go');
  write(sub, 'pkg/a/y.go', 'package a\n\nvar Y = 1\n');
  sh(sub, 'add', '-A');
  sh(sub, 'commit', '-q', '-m', 'y');
  sh(root, 'add', 'gateway-go');
  sh(root, 'commit', '-q', '-m', 'gitlink y');
  const { files, gitlinks } = mutationWindow(root, { ...window, from: snap2, to: tree() });
  assert.deepEqual(files.map((f) => f.path), ['gateway-go/pkg/a/y.go']);
  assert.deepEqual(files[0].ranges, [[1, 3]]);
  assert.deepEqual(gitlinks, { 'gateway-go': start });
});

test('gate-runs-go-submodule AC-6 AC-10: a copy of gateway-go without git, equal to the gitlink the item moved, fails the preconditions and stays listed in notMutated', async () => {
  const { mutationFiles } = await import('./gate-mutate.mjs');
  const { goPreconditions } = await import('./gate-mechanic.mjs');
  const { changedFiles } = await import('./risk-paths.mjs');
  const { root, sub } = goFixture();
  write(sub, 'Dockerfile', 'FROM golang:1.25.0-alpine AS build\n');
  sh(sub, 'add', '-A');
  sh(sub, 'commit', '-q', '-m', 'dockerfile');
  sh(root, 'add', 'gateway-go');
  sh(root, 'commit', '-q', '-m', 'gitlink dockerfile');
  const main = mkdtempSync(join(tmpdir(), 'go-wiring-main-'));
  temps.push(main);
  mkdirSync(join(main, 'modules'));
  sh(main, 'clone', '-q', '--bare', sub, join(main, 'modules', 'gateway-go'));
  rmSync(join(sub, '.git'), { recursive: true, force: true });
  assert.ok(changedFiles(root, 'development').includes('gateway-go'), 'fixture: the item moved the gitlink');
  const opts = { root, mainGitDir: main, docker: () => ({ status: 0 }) };
  assert.deepEqual(goPreconditions({ ...opts, touchesGo: false }), [], 'AC-6.h: a copy equal to the gitlink of an item that does not touch Go passes');
  assert.deepEqual(goPreconditions({ ...opts, touchesGo: true }), ['gateway-go is a copy without git and the item changes Go — initialize the real submodule']);
  const files = mutationFiles(root, { from: 'development', to: 'HEAD', bases: {}, heads: {}, goIds: ['gateway-go'] });
  assert.ok(planMutation(files).notMutated.some((n) => n.path === 'gateway-go'), `the moved gitlink stays listed: ${JSON.stringify(files)}`);
});

test('gate-runs-go-submodule R-5: a Go step tail keeps no host path — Go cache, go-run dir, the parent git dir, a home dir', () => {
  const root = '/home/u/work/tree';
  const cases = [
    ['/home/u/.cache/gated-go/mod/github.com/x/y@v1.2.3/z.go:3:2: undefined: Q', '<go-cache>/mod/github.com/x/y@v1.2.3/z.go:3:2: undefined: Q'],
    ['open /tmp/gated-go-run-Ab12Cd/gremlins.json: permission denied', 'open <go-run>/gremlins.json: permission denied'],
    ['fatal: not a git repository: /srv/main/.git/modules/gateway-go', 'fatal: not a git repository: <git>/modules/gateway-go'],
    ['bind source path does not exist: /Users/sam/x', 'bind source path does not exist: ~/x'],
    ['GOMODCACHE=/root/.cache/gated-go/mod', 'GOMODCACHE=<go-cache>/mod'],
    [`FAIL ${root}/gateway-go/pkg/a/x.go:4\n\t${root}/gateway-go/pkg/a/x_test.go:9`, 'FAIL ./gateway-go/pkg/a/x.go:4\n\t./gateway-go/pkg/a/x_test.go:9'],
  ];
  for (const [tail, want] of cases) {
    const got = scrubRoot(tail, root);
    assert.equal(got, want);
    assert.doesNotMatch(got, /(^|[\s'"(=:])\/(home|Users|root|tmp|srv)\//, got);
  }
});

// goFixture plus a nested repo `gateway-lib` committed inside the fork, whose
// own config names a clean filter for `*.go` and whose n.go is then edited: a
// status or diff that walks into it would run that driver on the host.
function nestedFixture() {
  const { root, sub } = goFixture();
  const nested = join(sub, 'gateway-lib');
  mkdirSync(nested);
  sh(nested, 'init', '-q', '-b', 'main');
  write(nested, 'n.go', 'package n\n');
  sh(nested, 'add', '-A');
  sh(nested, 'commit', '-q', '-m', 'n');
  sh(sub, 'add', '-A');
  sh(sub, 'commit', '-q', '-m', 'nested');
  sh(root, 'add', 'gateway-go');
  sh(root, 'commit', '-q', '-m', 'gitlink nested');
  const marks = mkdtempSync(join(tmpdir(), 'go-wiring-marks-'));
  temps.push(marks);
  const ran = join(marks, 'RAN');
  const driver = join(marks, 'driver.sh');
  writeFileSync(driver, `#!/bin/sh\ntouch '${ran}'\ncat\n`);
  chmodSync(driver, 0o755);
  sh(nested, 'config', 'filter.nx.clean', driver);
  write(nested, '.git/info/attributes', '*.go filter=nx\n');
  write(nested, 'n.go', 'package m\n');
  return { root, sub, ran };
}

test('gate-runs-go-submodule R-4: no git call inside the fork runs the filter driver of the nested gateway-lib', async () => {
  const { changedFiles, forkGit } = await import('./risk-paths.mjs');
  const { goPreconditions } = await import('./gate-mechanic.mjs');
  const callers = {
    goDiffLines: ({ root }) => {
      const lines = goDiffLines(root, 'development');
      assert.ok(lines.some((l) => l.path === 'gateway-go/pkg/a/x.go'), JSON.stringify(lines));
    },
    changedFiles: ({ root }) => {
      const files = changedFiles(root, 'development');
      assert.ok(files.includes('gateway-go/pkg/a/x.go'), JSON.stringify(files));
    },
    goPreconditions: ({ root }) => goPreconditions({ root, base: 'development', touchesGo: true, docker: () => ({ status: 0 }) }),
    forkGit: ({ sub }) => assert.equal(forkGit(sub)(['diff', '--no-renames', '--name-only', '-z', 'HEAD']).status, 0),
  };
  for (const [name, call] of Object.entries(callers)) {
    const f = nestedFixture();
    call(f);
    assert.ok(!existsSync(f.ran), `${name} ran the nested submodule's filter driver on the host`);
    // Fixture sanity: a plain status of the fork does run it.
    spawnSync('git', ['status', '--porcelain'], { cwd: f.sub, env: ENV });
    assert.ok(existsSync(f.ran), `fixture: the nested driver fires on a plain git status of the fork (${name})`);
  }
});
