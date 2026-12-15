// Fix go-full-run-coverage (0.5.10): in a full run, every changed Go source of
// a submodule ends up with gremlins verdicts of its own or in notMutated with a
// reason — never silently out of the output. Before 0.5.10 a Go file whose
// mutants were all KILLED left no trace (gremlins verdicts were counted per
// module only), and a planned file gremlins never reported was `no-mutants`
// even when gremlins had not run on its package at all.
// Run: node scripts/run-tests.mjs go-full-run-coverage.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync, mkdirSync, mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { write } from './test-kit.mjs';
import { fakeSitesLines } from './go-sites-kit.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const sh = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', env: GIT_ENV });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
};

// A go-run stand-in: logs its argv to FAKE_GO_ARGV and hands FAKE_GREMLINS back
// as the report; with no FAKE_GREMLINS it writes none and fails (gremlins did not run).
const FAKE_GO_RUN = [
  "import { appendFileSync, writeFileSync } from 'node:fs';",
  "appendFileSync(process.env.FAKE_GO_ARGV, JSON.stringify(process.argv.slice(2)) + '\\n');",
  "if (process.env.FAKE_GREMLINS === undefined) process.exit(1);",
  'writeFileSync(process.env.GO_RUN_REPORT_FILE, process.env.FAKE_GREMLINS);',
  ...fakeSitesLines(),
  '',
].join('\n');

const C0_BASE = 'package core\n\nfunc Allowed(path string) bool {\n\treturn path == "/health"\n}\n';
const C0_ITEM = 'package core\n\nfunc Allowed(path string) bool {\n\treturn path == "/health" || path == "/status"\n}\n';
const C0_TEST =
  'package core\n\nimport "testing"\n\nfunc TestAllowed(t *testing.T) {\n\tif !Allowed("/status") || Allowed("/x") {\n\t\tt.Fatal("allow list")\n\t}\n}\n';
const MAIN_BASE = 'package main\n\nimport "fmt"\n\nfunc main() {\n\t// start\n\tfmt.Println(1 + 1)\n}\n';
const MAIN_ITEM = 'package main\n\nimport "fmt"\n\nfunc main() {\n\t// start the app\n\tfmt.Println(1 + 1)\n}\n';

// An item that changes, inside the gateway-go submodule, one Go function
// (pkg/core/c0.go line 4, killed by c0_test.go), a comment of cmd/app/main.go
// (line 6: no mutant) and a README — the shape of a fork fix.
async function fixture() {
  const { snapshotTree } = await import('./gate-diff.mjs');
  const root = mkdtempSync(join(tmpdir(), 'go-full-'));
  temps.push(root);
  sh(root, 'init', '-q', '-b', 'development');
  write(root, '.gitignore', '.claude/state/\n');
  write(root, '.claude/hooks/go-run.mjs', FAKE_GO_RUN);
  const sub = join(root, 'gateway-go');
  mkdirSync(sub);
  sh(sub, 'init', '-q', '-b', 'main');
  write(sub, 'Dockerfile', 'FROM golang:1.25.0-alpine AS build\n');
  write(sub, 'README.md', '# gateway\n');
  write(sub, 'pkg/core/c0.go', C0_BASE);
  write(sub, 'cmd/app/main.go', MAIN_BASE);
  sh(sub, 'add', '-A');
  sh(sub, 'commit', '-q', '-m', 'base');
  const baseSha = sh(sub, 'rev-parse', 'HEAD');
  write(root, '.gitmodules', '[submodule "gateway-go"]\n\tpath = gateway-go\n\turl = ./gateway-go\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'sub');
  sh(root, 'checkout', '-q', '-b', 'item');
  write(sub, 'pkg/core/c0.go', C0_ITEM);
  write(sub, 'pkg/core/c0_test.go', C0_TEST);
  write(sub, 'cmd/app/main.go', MAIN_ITEM);
  write(sub, 'README.md', '# gateway\n\nOffline license.\n');
  sh(sub, 'add', '-A');
  sh(sub, 'commit', '-q', '-m', 'fix');
  sh(root, 'add', 'gateway-go');
  sh(root, 'commit', '-q', '-m', 'gitlink');
  const ctl = mkdtempSync(join(tmpdir(), 'go-full-ctl-'));
  temps.push(ctl);
  return {
    root,
    ctl,
    baseSha,
    snap: () => snapshotTree(root),
    setState: (gate) => write(root, '.claude/state/current.json', JSON.stringify({ item: 'go-item', gate })),
  };
}

async function runMutate(f, args, env = {}) {
  const { childEnv, HOOKS } = await import('./heavy-kit.mjs');
  const r = spawnSync(process.execPath, [join(HOOKS, 'gate-mutate.mjs'), ...args], {
    cwd: f.root,
    encoding: 'utf8',
    timeout: 180000,
    env: childEnv({ HEAVY_SLOT_DIR: join(f.ctl, 'slots'), HEAVY_SLOTS: '1', XDG_CACHE_HOME: join(f.ctl, 'cache'), FAKE_GO_ARGV: join(f.ctl, 'argv'), ...env }),
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* asserted by the caller */
  }
  return { status: r.status, json, log: `${r.stdout}\n${r.stderr}` };
}

const goRuns = (f) => {
  const file = join(f.ctl, 'argv');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
};

// gremlins v0.6.0 reports, module-relative, every mutant it found: those
// outside `--diff` as SKIPPED. Shape of a real run on a fork fix.
const C0_KILLED = { file_name: 'pkg/core/c0.go', mutations: [{ line: 4, status: 'KILLED', type: 'CONDITIONALS_NEGATION' }, { line: 4, status: 'KILLED', type: 'CONDITIONALS_NEGATION' }] };
const MAIN_SKIPPED = { file_name: 'cmd/app/main.go', mutations: [{ line: 7, status: 'SKIPPED', type: 'ARITHMETIC_BASE' }] };
const gremlins = (...files) => JSON.stringify({ files });

// Round 1 as the item had it: round 0's premutate judged the whole change, then
// the round-1 premutate ran on the (empty) fix diff and replaced it. The round
// run that follows is a full run (other-round) of the whole item window.
async function roundOneAfterEmptyPremutate(env) {
  const f = await fixture();
  const t1 = f.snap();
  f.setState({ round: 1, snapshots: [t1] });
  const empty = await runMutate(f, ['--pending'], env);
  assert.ok(empty.json, empty.log);
  assert.deepEqual(empty.json.packages, {}, `the round-1 fix diff holds no source: ${empty.log}`);
  const premutate = { round: 1, tree: empty.json.tree, exit: empty.status, rewinds: 0, result: empty.json };
  f.setState({ round: 1, snapshots: [t1], premutate });
  const r = await runMutate(f, [], env);
  return { f, r };
}

test('B: a Go source changed between the base and head gitlink gets gremlins verdicts of its own in a full run', async () => {
  const { f, r } = await roundOneAfterEmptyPremutate({ FAKE_GREMLINS: gremlins(C0_KILLED, MAIN_SKIPPED) });
  assert.ok(r.json, r.log);
  assert.equal(r.status, 0, r.log);
  assert.deepEqual(r.json.fullRun, { reason: 'other-round' }, r.log);
  assert.deepEqual(goRuns(f), [['mutate', f.baseSha]], `gremlins ran once, against the base gitlink: ${r.log}`);
  assert.deepEqual(r.json.mutated, { 'gateway-go/pkg/core/c0.go': { killed: 2, survived: 0, notRun: 0 } }, r.log);
});

test('B: FACTS names the Go file gremlins killed, never leaving it out of the Mutants line', async () => {
  const { r } = await roundOneAfterEmptyPremutate({ FAKE_GREMLINS: gremlins(C0_KILLED, MAIN_SKIPPED) });
  const { HOOKS } = await import('./heavy-kit.mjs');
  const { summarizeMutants } = await import(join(HOOKS, 'gate-mechanic.mjs'));
  const line = summarizeMutants({ exit: r.status, json: r.json });
  assert.match(line, /gremlins gateway-go\/pkg\/core\/c0\.go — 2 killed/, line);
  assert.match(line, /gateway-go\/cmd\/app\/main\.go — no-mutants/, line);
});

test('C: a round-N premutate with an empty fix diff does not take round 0\'s item-wide Go coverage out of the round-N full run', async () => {
  const { r } = await roundOneAfterEmptyPremutate({ FAKE_GREMLINS: gremlins(C0_KILLED, MAIN_SKIPPED) });
  assert.ok(r.json, r.log);
  assert.notEqual(r.json.reused, 'premutate', r.log);
  assert.deepEqual(r.json.packages['gateway-go'], ['cmd/app/main.go:6-6', 'pkg/core/c0.go:4-4'], r.log);
  assert.deepEqual(r.json.gremlins, { 'gateway-go': { killed: 2, survived: 0, notRun: 0, noMutants: 1 } }, r.log);
});

test('A: every changed source of the full run is mutated or in notMutated with a reason', async () => {
  const { r } = await roundOneAfterEmptyPremutate({ FAKE_GREMLINS: gremlins(C0_KILLED, MAIN_SKIPPED) });
  assert.ok(r.json, r.log);
  const accounted = new Set([...Object.keys(r.json.mutated ?? {}), ...r.json.notMutated.map((n) => n.path)]);
  for (const p of ['gateway-go/pkg/core/c0.go', 'gateway-go/cmd/app/main.go', 'gateway-go/README.md'])
    assert.ok(accounted.has(p), `${p} accounted for: ${r.log}`);
  for (const n of r.json.notMutated) assert.ok(typeof n.reason === 'string' && n.reason.length, JSON.stringify(n));
});

test('A: unaccountedSources names a changed source neither mutated nor in notMutated', async () => {
  const { HOOKS } = await import('./heavy-kit.mjs');
  const { unaccountedSources } = await import(join(HOOKS, 'gate-mutate.mjs'));
  const files = [
    { path: 'gateway-go/pkg/core/c0.go', class: 'src', status: 'modified', ranges: [[4, 4]] },
    { path: 'gateway-go/cmd/app/main.go', class: 'src', status: 'modified', ranges: [[6, 6]] },
    { path: 'server/src/a.ts', class: 'src', status: 'modified', ranges: [[1, 2]] },
    { path: 'gateway-go/README.md', class: 'other', status: 'modified', ranges: [[3, 3]] },
    { path: 'docs/x.md', class: 'docs', status: 'modified', ranges: [[1, 1]] },
  ];
  const strykerPlanned = { server: ['src/a.ts:1-2'] };
  assert.deepEqual(
    unaccountedSources(files, { stryker: strykerPlanned, mutated: { 'gateway-go/pkg/core/c0.go': { killed: 1, survived: 0, notRun: 0 } }, notMutated: [{ path: 'gateway-go/cmd/app/main.go', reason: 'no-mutants' }] }),
    [],
  );
  assert.deepEqual(unaccountedSources(files, { stryker: strykerPlanned, mutated: {}, notMutated: [{ path: 'gateway-go/cmd/app/main.go', reason: 'no-mutants' }] }), ['gateway-go/pkg/core/c0.go']);
  // A not-run entry is `<path>:<line>`: it accounts for its file.
  assert.deepEqual(unaccountedSources(files, { stryker: strykerPlanned, mutated: {}, notMutated: [{ path: 'gateway-go/pkg/core/c0.go:4', reason: 'not-run (RUNNABLE)' }, { path: 'gateway-go/cmd/app/main.go', reason: 'no-mutants' }] }), []);
  assert.deepEqual(unaccountedSources(files, { stryker: {}, mutated: {}, notMutated: [] }), ['gateway-go/pkg/core/c0.go', 'gateway-go/cmd/app/main.go', 'server/src/a.ts']);
});

test('D: a planned Go file gremlins never reported, in a package it never reported either, is an error — not no-mutants', async () => {
  const { r } = await roundOneAfterEmptyPremutate({ FAKE_GREMLINS: gremlins(C0_KILLED) });
  assert.ok(r.json, r.log);
  assert.equal(r.status, 2, r.log);
  assert.ok(!r.json.notMutated.some((n) => n.path === 'gateway-go/cmd/app/main.go' && n.reason === 'no-mutants'), r.log);
  assert.ok(r.json.errors.some((e) => e.pkg === 'gateway-go' && e.reason.includes('cmd/app/main.go')), r.log);
});

test('D: an empty gremlins report over changed Go code is an error — gremlins judged nothing', async () => {
  const { r } = await roundOneAfterEmptyPremutate({ FAKE_GREMLINS: gremlins() });
  assert.ok(r.json, r.log);
  assert.equal(r.status, 2, r.log);
  assert.ok(!r.json.notMutated.some((n) => n.reason === 'no-mutants'), r.log);
  assert.ok(r.json.errors.some((e) => e.pkg === 'gateway-go'), r.log);
});

test('D: gremlins not running at all (no report) surfaces as an error, never as no-mutants', async () => {
  const { r } = await roundOneAfterEmptyPremutate({});
  assert.ok(r.json, r.log);
  assert.equal(r.status, 2, r.log);
  assert.ok(!r.json.notMutated.some((n) => n.reason === 'no-mutants'), r.log);
  assert.ok(r.json.errors.some((e) => e.pkg === 'gateway-go'), r.log);
});

test('D: a file gremlins analysed (only SKIPPED mutants, none on its changed lines) is no-mutants', async () => {
  const { r } = await roundOneAfterEmptyPremutate({ FAKE_GREMLINS: gremlins(C0_KILLED, MAIN_SKIPPED) });
  assert.ok(r.json, r.log);
  assert.ok(r.json.notMutated.some((n) => n.path === 'gateway-go/cmd/app/main.go' && n.reason === 'no-mutants'), r.log);
});

test('a round run does not reuse a premutate whose Go files have no per-file verdicts (0.5.9 records)', async () => {
  const f = await fixture();
  f.setState({ round: 0, snapshots: [] });
  const env = { FAKE_GREMLINS: gremlins(C0_KILLED, MAIN_SKIPPED) };
  const pre = await runMutate(f, ['--pending'], env);
  assert.ok(pre.json, pre.log);
  const { mutated: _m, ...old } = pre.json;
  const t1 = f.snap();
  f.setState({ round: 1, snapshots: [t1], premutate: { round: 0, tree: pre.json.tree, exit: pre.status, rewinds: 0, result: old } });
  const r = await runMutate(f, [], env);
  assert.ok(r.json, r.log);
  assert.notEqual(r.json.reused, 'premutate', r.log);
  assert.deepEqual(r.json.mutated, { 'gateway-go/pkg/core/c0.go': { killed: 2, survived: 0, notRun: 0 } }, r.log);
});
