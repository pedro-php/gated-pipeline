// Fix gate-mutate-repeat-skips-gremlins: a run that carries the previous
// premutate (a `--pending` repeat after a docs-only change, or a round run
// that reuses the premutate) never leaves a Go module without a gremlins
// verdict. Gremlins' verdicts were never recorded, so nothing about Go can be
// carried: gremlins runs again, and a record with no Go verdict is not reused.
// Run: node scripts/run-tests.mjs go-mutate-repeat.test.mjs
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

// A go-run stand-in: logs its argv to FAKE_GO_ARGV and hands FAKE_GREMLINS back as the report.
const FAKE_GO_RUN = [
  "import { appendFileSync, writeFileSync } from 'node:fs';",
  "appendFileSync(process.env.FAKE_GO_ARGV, JSON.stringify(process.argv.slice(2)) + '\\n');",
  'writeFileSync(process.env.GO_RUN_REPORT_FILE, process.env.FAKE_GREMLINS);',
  ...fakeSitesLines(),
  '',
].join('\n');

// An item whose only change is the gateway-go gitlink (one changed Go line, 4).
async function fixture() {
  const { snapshotTree } = await import('./gate-diff.mjs');
  const root = mkdtempSync(join(tmpdir(), 'go-repeat-'));
  temps.push(root);
  sh(root, 'init', '-q', '-b', 'development');
  write(root, '.gitignore', '.claude/state/\n');
  write(root, '.claude/hooks/go-run.mjs', FAKE_GO_RUN);
  write(root, 'docs/notes.md', '# Notes\n');
  const sub = join(root, 'gateway-go');
  mkdirSync(sub);
  sh(sub, 'init', '-q', '-b', 'main');
  write(sub, 'pkg/a/x.go', 'package a\n\nfunc F() int {\n\treturn 1\n}\n');
  sh(sub, 'add', '-A');
  sh(sub, 'commit', '-q', '-m', 'base');
  write(root, '.gitmodules', '[submodule "gateway-go"]\n\tpath = gateway-go\n\turl = ./gateway-go\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'sub');
  sh(root, 'checkout', '-q', '-b', 'item');
  write(sub, 'pkg/a/x.go', 'package a\n\nfunc F() int {\n\treturn 2\n}\n');
  sh(sub, 'add', '-A');
  sh(sub, 'commit', '-q', '-m', 'change');
  sh(root, 'add', 'gateway-go');
  sh(root, 'commit', '-q', '-m', 'gitlink');
  const ctl = mkdtempSync(join(tmpdir(), 'go-repeat-ctl-'));
  temps.push(ctl);
  return {
    root,
    ctl,
    snap: () => snapshotTree(root),
    setState: (gate) => write(root, '.claude/state/current.json', JSON.stringify({ item: 'go-item', gate })),
    commitDoc: () => {
      write(root, 'docs/notes.md', '# Notes\n\nA spec line.\n');
      sh(root, 'add', '-A');
      sh(root, 'commit', '-q', '-m', 'docs only');
    },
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

const gremlinsRuns = (f) => {
  const file = join(f.ctl, 'argv');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').length : 0;
};

const report = (mutations) => JSON.stringify({ files: [{ file_name: 'pkg/a/x.go', mutations }] });
const KILLED = report([{ line: 4, status: 'KILLED', type: 'ARITHMETIC_BASE' }]);
const LIVED = report([{ line: 4, status: 'LIVED', type: 'ARITHMETIC_BASE' }]);

// The record `wf round premutate` keeps of a `--pending` run.
const record = (r, round = 0) => ({ round, tree: r.json.tree, exit: r.status, rewinds: 0, result: r.json });

// A record as 0.5.8 left it: the Go module planned, no verdict stored, nothing survived.
const blindRecord = (r, round = 0) => {
  const { gremlins: _g, ...result } = r.json;
  return { round, tree: r.json.tree, exit: 0, rewinds: 0, result: { ...result, survivors: [], unjustified: [], notMutated: [] } };
};

test('a --pending repeat (only docs/ changed since the previous premutate) runs gremlins again and its verdicts reach the output', async () => {
  const f = await fixture();
  f.setState({ round: 0, snapshots: [] });
  const first = await runMutate(f, ['--pending'], { FAKE_GREMLINS: KILLED });
  assert.ok(first.json, first.log);
  assert.equal(first.status, 0, first.log);
  assert.equal(gremlinsRuns(f), 1, first.log);

  f.setState({ round: 0, snapshots: [], premutate: record(first) });
  f.commitDoc();
  const second = await runMutate(f, ['--pending'], { FAKE_GREMLINS: LIVED });
  assert.ok(second.json, second.log);
  assert.ok(second.json.incremental, `the run carries the record: ${second.log}`);
  assert.equal(gremlinsRuns(f), 2, `gremlins ran on the repeat: ${second.log}`);
  assert.deepEqual(second.json.survivors.map((s) => `${s.path}:${s.line}`), ['gateway-go/pkg/a/x.go:4'], second.log);
  assert.deepEqual(second.json.gremlins, { 'gateway-go': { killed: 0, survived: 1, notRun: 0, noMutants: 0 } }, second.log);
  assert.equal(second.status, 1, second.log);
});

test('a --pending repeat over a record with no stored Go verdict never reports the Go module clean by silence', async () => {
  const f = await fixture();
  f.setState({ round: 0, snapshots: [] });
  const first = await runMutate(f, ['--pending'], { FAKE_GREMLINS: KILLED });
  assert.ok(first.json, first.log);

  f.setState({ round: 0, snapshots: [], premutate: blindRecord(first) });
  f.commitDoc();
  const second = await runMutate(f, ['--pending'], { FAKE_GREMLINS: KILLED });
  assert.ok(second.json, second.log);
  const goSaid =
    second.json.errors.some((e) => e.pkg === 'gateway-go') ||
    second.json.survivors.some((s) => s.path.startsWith('gateway-go/')) ||
    Boolean(second.json.gremlins?.['gateway-go']);
  assert.ok(goSaid, `a Go verdict or an error for gateway-go: ${second.log}`);
  assert.deepEqual(second.json.gremlins?.['gateway-go'], { killed: 1, survived: 0, notRun: 0, noMutants: 0 }, second.log);
});

test('a repeat keeps no Go survivor of the record: gremlins judges the Go lines again', async () => {
  const f = await fixture();
  f.setState({ round: 0, snapshots: [] });
  const first = await runMutate(f, ['--pending'], { FAKE_GREMLINS: LIVED });
  assert.equal(first.status, 1, first.log);

  f.setState({ round: 0, snapshots: [], premutate: record(first, 0) });
  f.commitDoc();
  const second = await runMutate(f, ['--pending'], { FAKE_GREMLINS: KILLED });
  assert.ok(second.json, second.log);
  assert.deepEqual(second.json.survivors, [], `the old Go survivor is not replayed: ${second.log}`);
  assert.equal(second.status, 0, second.log);
});

test('a round run does not reuse a premutate that holds no Go verdict: gremlins runs', async () => {
  const f = await fixture();
  f.setState({ round: 0, snapshots: [] });
  const pre = await runMutate(f, ['--pending'], { FAKE_GREMLINS: KILLED });
  assert.ok(pre.json, pre.log);
  const t1 = f.snap();
  f.setState({ round: 1, snapshots: [t1], premutate: blindRecord(pre) });
  const r = await runMutate(f, [], { FAKE_GREMLINS: LIVED });
  assert.ok(r.json, r.log);
  assert.notEqual(r.json.reused, 'premutate', r.log);
  assert.equal(gremlinsRuns(f), 2, r.log);
  assert.equal(r.status, 1, r.log);
});

test('a round run reuses a premutate whose Go verdicts were stored', async () => {
  const f = await fixture();
  f.setState({ round: 0, snapshots: [] });
  const pre = await runMutate(f, ['--pending'], { FAKE_GREMLINS: KILLED });
  assert.ok(pre.json, pre.log);
  const t1 = f.snap();
  f.setState({ round: 1, snapshots: [t1], premutate: record(pre) });
  const r = await runMutate(f, [], { FAKE_GREMLINS: LIVED });
  assert.ok(r.json, r.log);
  assert.equal(r.json.reused, 'premutate', r.log);
  assert.equal(gremlinsRuns(f), 1, r.log);
  assert.deepEqual(r.json.gremlins, { 'gateway-go': { killed: 1, survived: 0, notRun: 0, noMutants: 0 } }, r.log);
  assert.equal(r.status, 0, r.log);
});

test('gate-mechanic FACTS: a Go package in scope with no gremlins verdict and no error is a FAIL on the Mutants line, never clean', async () => {
  const { HOOKS } = await import('./heavy-kit.mjs');
  const { summarizeMutants } = await import(join(HOOKS, 'gate-mechanic.mjs'));
  const json = { packages: { 'gateway-go': ['pkg/a/x.go:4-4'] }, survivors: [], unjustified: [], justified: [], arid: [], warnings: [], notMutated: [], errors: [] };
  const silent = summarizeMutants({ exit: 0, json });
  assert.match(silent, /^FAIL — no gremlins verdict: gateway-go/, silent);
  const judged = summarizeMutants({ exit: 0, json: { ...json, gremlins: { 'gateway-go': { killed: 1, survived: 0, notRun: 0, noMutants: 0 } } } });
  assert.equal(judged, 'clean');
  const stryker = summarizeMutants({ exit: 0, json: { ...json, packages: { web: ['src/a.ts:1-2'] } } });
  assert.equal(stryker, 'clean');
});
