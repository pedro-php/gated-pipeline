// Feature gate-mutate-reuse-speedup (run t1) — AC-3 (the mark and the result keep
// the Stryker version) and R-4 (mark.report = sha256(mutation.json) and
// mark.strykerVersion = strykerVersion at write time, after exit 0 or 1).
// Runs the real gate-mutate.mjs against the fake Stryker of the mutate kit.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-reuse-t1-run.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  specRows,
  spans,
  newItem,
  record,
  recordFirst,
  runPending,
  gateMutate,
  wfRun,
  ok,
  mark,
  markJson,
  premutate,
  patchState,
  body,
  sha256,
  write,
  HOOKS,
  temps,
  cleanup,
  childEnv,
  tmp,
  FAKE,
  FIXTURE_WAIVER,
  REPORT_PATH,
  strykerCalls,
} from './mutate-incremental-kit.test.mjs';
import { strykerEnv } from './test-kit.mjs';
import { fakeSitesLines } from './go-sites-kit.mjs';

const SLUG = 'gate-mutate-reuse-speedup';
after(cleanup);

const CORE = 'node_modules/@stryker-mutator/core/package.json';
// Installs the (fake) Stryker core of a package in the fixture; null leaves it absent.
const install = (root, pkg, version) => {
  if (version !== null) write(root, `${pkg}/${CORE}`, JSON.stringify({ name: '@stryker-mutator/core', version }));
};
// A cell like "`"10.1.1"`" or "absent" → "10.1.1" | null.
const installed = (cell) => {
  const s = spans(cell)[0];
  return s === undefined ? null : JSON.parse(s);
};
const expected = (cell) => JSON.parse(spans(cell)[0]);
// "`strykerVersion` `"10.1.1"`" → "10.1.1".
const markVersion = (cell) => JSON.parse(spans(cell)[1]);

const KILLED = { default: 'Killed' };
const SURVIVED = { default: 'Survived' };
const assertMark = (root, pkg, version, what) => {
  const m = markJson(root, pkg);
  assert.ok(m, `${what}: the mark of ${pkg} is on disk`);
  assert.ok('strykerVersion' in m, `${what}: the mark of ${pkg} has the key strykerVersion: ${JSON.stringify(m)}`);
  assert.strictEqual(m.strykerVersion, version, `${what}: mark ${pkg}.strykerVersion`);
};

for (const row of specRows('gate-mutate-reuse-speedup', 'AC-3')) {
  test(`AC-3.${row.ex}: ${row['run']} → ${row['expected: `strykerVersions`']}`, async () => {
    const exec = String(row['run']);
    const version = installed(row['installed version']);

    if (row.ex === 'a' || row.ex === 'b') {
      const ctx = newItem();
      install(ctx.root, 'server', version);
      const res = runPending(ctx, KILLED);
      assert.equal(res.status, 0, `the full run exits 0: ${res.stderr}`);
      assertMark(ctx.root, 'server', markVersion(row['expected: `server` mark']), row.ex);
      assert.deepEqual(res.json?.strykerVersions, expected(row['expected: `strykerVersions`']));
      return;
    }

    if (row.ex === 'c') {
      // The round run: a premutate with an unjustified survivor (exit 1), waived,
      // then the round's own run.
      const ctx = newItem({ file: 'r' });
      install(ctx.root, 'server', version);
      recordFirst(ctx, SURVIVED);
      ok(wfRun(ctx.root, ['model', 'preflight', 'fixture-model']), 'model preflight');
      ok(wfRun(ctx.root, ['stage', 'validation', '--survivors', FIXTURE_WAIVER]), 'stage validation');
      record(ctx, SURVIVED);
      ok(wfRun(ctx.root, ['round', 'start', '--survivors', FIXTURE_WAIVER]), 'round start');
      const res = gateMutate(ctx.root, [], { spec: { server: SURVIVED } });
      assert.equal(res.status, 1, `the round run exits 1: ${res.stderr}${res.stdout}`);
      assertMark(ctx.root, 'server', markVersion(row['expected: `server` mark']), row.ex);
      assert.deepEqual(res.json?.strykerVersions, expected(row['expected: `strykerVersions`']));
      return;
    }

    if (row.ex === 'd') {
      const ctx = newItem({ extra: { 'socket/src/s.spec.ts': "it('s', () => {});\n" }, more: { 'socket/src/s.ts': body(10) } });
      install(ctx.root, 'server', version);
      install(ctx.root, 'socket', version);
      record(ctx, KILLED, { others: { socket: KILLED } });
      patchState(ctx.root, (s) => delete s.gate.premutate);
      // Only the server changes: its source gets new lines.
      write(ctx.root, ctx.src, body(100).replace('export const v1 = 1;', 'export const w1 = 2;'));
      const res = gateMutate(ctx.root, ['--pending'], { spec: { server: KILLED, socket: KILLED } });
      assert.ok(res.status === 0, `the run exits 0: ${res.stderr}${res.stdout}`);
      assertMark(ctx.root, 'server', version, row.ex);
      assertMark(ctx.root, 'socket', version, row.ex);
      assert.deepEqual(res.json?.strykerVersions, expected(row['expected: `strykerVersions`']));
      return;
    }

    if (row.ex === 'e' || row.ex === 'f') {
      // A clean first execution leaves a mark; the version then changes and the
      // tree moves, so a run that wrote anything would show it.
      const ctx = newItem();
      install(ctx.root, 'server', version);
      record(ctx, KILLED);
      const before = mark(ctx.root);
      assert.ok(before, 'fixture: the first execution left a mark');
      assertMark(ctx.root, 'server', version, `${row.ex} (mark of before)`);
      install(ctx.root, 'server', '10.2.0');
      write(ctx.root, ctx.src, body(100).replace('export const v1 = 1;', 'export const w1 = 2;'));
      if (row.ex === 'e') {
        const res = wfRun(ctx.root, ['round', 'premutate'], { spec: { server: { default: 'Killed', exit: 2 } } });
        assert.equal(res.status, 2, `the execution exits 2: ${res.stderr}${res.stdout}`);
        assert.ok(!('strykerVersions' in (premutate(ctx.root)?.result ?? {})), 'a failed execution records no strykerVersions');
      } else {
        const res = gateMutate(ctx.root, ['--pending', '--dry-run'], { spec: { server: KILLED } });
        assert.ok(res.json, `the dry run prints JSON: ${res.stderr}`);
        assert.ok(!('strykerVersions' in res.json), `no strykerVersions in a dry run: ${JSON.stringify(res.json)}`);
      }
      assert.equal(mark(ctx.root), before, 'the mark keeps the same bytes');
      return;
    }

    assert.equal(row.ex, 'g', `AC-3 row understood: ${exec}`);
    // The Go module `gateway-go` runs gremlins (a stand-in go-run) beside `server`.
    // Its report judges the changed line: an empty one is an error since 0.5.10.
    const root = mkdtempSync(join(tmpdir(), 'reuse-go-'));
    temps.push(root);
    const sh = (cwd, ...args) => {
      const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args], {
        cwd,
        encoding: 'utf8',
        env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
      });
      assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
    };
    sh(root, 'init', '-q', '-b', 'development');
    write(root, '.gitignore', '.claude/state/\nnode_modules/\nreports/\n.stryker-tmp/\nfake-stryker.mjs\nfake.log\n');
    write(root, '.claude/hooks/go-run.mjs', "import { writeFileSync } from 'node:fs';\nwriteFileSync(process.env.GO_RUN_REPORT_FILE, JSON.stringify({ files: [{ file_name: 'pkg/a/x.go', mutations: [{ line: 4, status: 'KILLED', type: 'ARITHMETIC_BASE' }] }] }));\n" + fakeSitesLines().join('\n') + '\n');
    write(root, 'fake-stryker.mjs', FAKE);
    write(root, 'server/src/a.spec.ts', "it('guard', () => {});\n");
    const sub = join(root, 'gateway-go');
    mkdirSync(sub);
    sh(sub, 'init', '-q', '-b', 'main');
    write(sub, 'Dockerfile', 'FROM golang:1.25.0-alpine AS build\n');
    write(sub, 'pkg/a/x.go', 'package a\n\nfunc F() int {\n\treturn 1\n}\n');
    sh(sub, 'add', '-A');
    sh(sub, 'commit', '-q', '-m', 'base');
    write(root, '.gitmodules', '[submodule "gateway-go"]\n\tpath = gateway-go\n\turl = ./gateway-go\n');
    sh(root, 'add', '-A');
    sh(root, 'commit', '-q', '-m', 'base');
    sh(root, 'checkout', '-q', '-b', 'item');
    write(sub, 'pkg/a/x.go', 'package a\n\nfunc F() int {\n\treturn 2\n}\n');
    sh(sub, 'add', '-A');
    sh(sub, 'commit', '-q', '-m', 'change');
    sh(root, 'add', 'gateway-go');
    write(root, 'server/src/a.ts', body(20));
    sh(root, 'add', '-A');
    sh(root, 'commit', '-q', '-m', 'item');
    install(root, 'server', version);
    write(root, ['.claude', 'state', 'current.json'].join('/'), JSON.stringify({ gate: {} }));
    const queue = tmp('reuse-go-q-');
    temps.push(queue);
    writeFileSync(join(queue, 'fake-spec.json'), JSON.stringify({ server: KILLED }));
    const r = spawnSync(process.execPath, [join(HOOKS, 'gate-mutate.mjs'), '--pending'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 240000,
      env: childEnv({ HEAVY_SLOT_DIR: queue, HEAVY_SLOTS: '1', CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '', ...strykerEnv(root), FAKE_SPEC_FILE: join(queue, 'fake-spec.json') }),
    });
    let out = null;
    try {
      out = JSON.parse(r.stdout);
    } catch {
      /* asserted below */
    }
    assert.ok(out, `the run prints JSON: ${r.stderr}${r.stdout}`);
    assert.deepEqual(out.strykerVersions, expected(row['expected: `strykerVersions`']));
    assertMark(root, 'server', markVersion(row['expected: `server` mark']), row.ex);
    assert.ok(!('gateway-go' in (out.strykerVersions ?? {})), 'no gateway-go in strykerVersions');
  });
}

// ----------------------------------------------------------------------- R-4

// ∀ package p with a mark after a run that exits 0 or 1:
// m.report = sha256(mutation.json of p) ∧ m.strykerVersion = strykerVersion(root, p).
const VERSIONS = ['10.1.1', '10.0.0', '10.2.0-beta.1', null];
for (const file of ['a', 'r']) {
  for (const version of VERSIONS) {
    test(`R-4: after a --pending run (${file === 'a' ? 'exit 0' : 'exit 1'}) the mark holds sha256(mutation.json) and the installed version ${JSON.stringify(version)}`, () => {
      const ctx = newItem({ file });
      install(ctx.root, 'server', version);
      const res = runPending(ctx, file === 'a' ? KILLED : SURVIVED);
      assert.equal(res.status, file === 'a' ? 0 : 1, `exit code: ${res.stderr}${res.stdout}`);
      assert.ok(strykerCalls(ctx.root).length > 0, 'Stryker ran');
      const m = markJson(ctx.root, 'server');
      assert.ok(m, 'the mark is on disk');
      assert.equal(m.report, sha256(join(ctx.root, 'server', REPORT_PATH)), 'mark.report = sha256(mutation.json)');
      assert.ok('strykerVersion' in m, `the mark has strykerVersion: ${JSON.stringify(m)}`);
      assert.strictEqual(m.strykerVersion, version);
    });
  }
}
