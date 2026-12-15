// Fix gate-runs-go-submodule — wiring of AC-10: the list `main` mutates comes from
// `mutationFiles`, which must hold the submodule's own lines, not its gitlink.
// Run: node --test .claude/hooks/go-submodule-mutation-main.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { write } from './test-kit.mjs';
import { mutationFiles } from './gate-mutate.mjs';
import { fakeSitesLines } from './go-sites-kit.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const sh = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
};

test('gate-runs-go-submodule AC-10: mutationFiles (the list main mutates) holds the submodule lines, not the gitlink', () => {
  const root = mkdtempSync(join(tmpdir(), 'go-main-'));
  temps.push(root);
  sh(root, 'init', '-q', '-b', 'development');
  write(root, 'README', 'hi\n');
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

  const files = mutationFiles(root, { from: 'development', to: 'HEAD', bases: {}, heads: {}, goIds: ['gateway-go'] });
  assert.ok(!files.some((f) => f.path === 'gateway-go'), 'no bare gitlink entry');
  const x = files.find((f) => f.path === 'gateway-go/pkg/a/x.go');
  assert.ok(x, 'the submodule file is listed');
  assert.deepEqual(x.ranges, [[4, 4]]);
});

// ---- gate-mutate's own run (main) over an item that moves the gateway-go gitlink.
// The fixture's `.claude/hooks/go-run.mjs` is what the plan's command runs, with
// cwd = the fixture root; the report comes back through GO_RUN_REPORT_FILE.

const gitOut = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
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

async function mutateFixture(goRun = FAKE_GO_RUN) {
  const { snapshotTree } = await import('./gate-diff.mjs');
  const root = mkdtempSync(join(tmpdir(), 'go-main-run-'));
  temps.push(root);
  sh(root, 'init', '-q', '-b', 'development');
  write(root, '.gitignore', '.claude/state/\n');
  write(root, '.claude/hooks/go-run.mjs', goRun);
  const sub = join(root, 'gateway-go');
  mkdirSync(sub);
  sh(sub, 'init', '-q', '-b', 'main');
  write(sub, 'Dockerfile', 'FROM golang:1.25.0-alpine AS build\n');
  write(sub, 'pkg/a/x.go', 'package a\n\nfunc F() int {\n\treturn 1\n}\n');
  sh(sub, 'add', '-A');
  sh(sub, 'commit', '-q', '-m', 'base');
  const base = gitOut(sub, 'rev-parse', 'HEAD');
  write(root, '.gitmodules', '[submodule "gateway-go"]\n\tpath = gateway-go\n\turl = ./gateway-go\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'sub');
  sh(root, 'checkout', '-q', '-b', 'item');
  write(sub, 'pkg/a/x.go', 'package a\n\nfunc F() int {\n\treturn 2\n}\n');
  sh(sub, 'add', '-A');
  sh(sub, 'commit', '-q', '-m', 'change');
  const item = gitOut(sub, 'rev-parse', 'HEAD');
  sh(root, 'add', 'gateway-go');
  sh(root, 'commit', '-q', '-m', 'gitlink');
  const ctl = mkdtempSync(join(tmpdir(), 'go-main-ctl-'));
  temps.push(ctl);
  return {
    root,
    sub,
    base,
    item,
    ctl,
    snap: () => snapshotTree(root),
    setRound: (round, snapshots) => write(root, '.claude/state/current.json', JSON.stringify({ gate: { round, snapshots } })),
  };
}

async function runMutate(f, env = {}) {
  const { childEnv, HOOKS } = await import('./heavy-kit.mjs');
  const r = spawnSync(process.execPath, [join(HOOKS, 'gate-mutate.mjs')], {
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

const argvLog = async (f) => {
  const { existsSync, readFileSync } = await import('node:fs');
  const file = join(f.ctl, 'argv');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
};

const report = (mutations) => JSON.stringify({ files: mutations.length ? [{ file_name: 'pkg/a/x.go', mutations }] : [] });

test('gate-runs-go-submodule AC-11: gate-mutate run — a LIVED Go mutant on pkg/ is an unjustified survivor and the run exits 1; go-run mutates against the base gitlink', async () => {
  const f = await mutateFixture();
  f.setRound(1, [f.snap()]);
  const r = await runMutate(f, { FAKE_GREMLINS: report([{ line: 4, status: 'LIVED', type: 'ARITHMETIC_BASE' }]) });
  assert.ok(r.json, r.log);
  assert.deepEqual(await argvLog(f), [['mutate', f.base]], 'one gremlins run, against the gitlink of the base');
  assert.deepEqual(r.json.unjustified.map((s) => `${s.path}:${s.line}`), ['gateway-go/pkg/a/x.go:4'], r.log);
  assert.equal(r.status, 1, r.log);
});

test('gate-runs-go-submodule AC-11: gate-mutate run — a RUNNABLE Go mutant goes to notMutated not-run with its status, not to the survivors', async () => {
  const f = await mutateFixture();
  f.setRound(1, [f.snap()]);
  const r = await runMutate(f, {
    FAKE_GREMLINS: report([
      { line: 4, status: 'KILLED', type: 'ARITHMETIC_BASE' },
      { line: 4, status: 'RUNNABLE', type: 'INCREMENT_DECREMENT' },
    ]),
  });
  assert.ok(r.json, r.log);
  assert.deepEqual(
    r.json.notMutated.filter((n) => n.path.startsWith('gateway-go/')),
    [{ path: 'gateway-go/pkg/a/x.go:4', reason: 'not-run (RUNNABLE)' }],
    r.log,
  );
  assert.deepEqual(r.json.survivors, []);
  assert.deepEqual(r.json.errors, []);
  assert.equal(r.status, 0, r.log);
});

// An empty run is never proof: mutants on the changed lines that gremlins did
// not judge (none KILLED, none LIVED) are an error, not a pass.
test('gate-mutate run — gremlins judging no changed line (only RUNNABLE) is an error, not a pass', async () => {
  const f = await mutateFixture();
  f.setRound(1, [f.snap()]);
  const r = await runMutate(f, { FAKE_GREMLINS: report([{ line: 4, status: 'RUNNABLE', type: 'ARITHMETIC_BASE' }]) });
  assert.ok(r.json, r.log);
  assert.deepEqual(r.json.errors, [{ pkg: 'gateway-go', reason: 'gremlins judged no changed line' }], r.log);
  assert.notEqual(r.status, 0, r.log);
});

// SKIPPED is gremlins' "outside --diff": on a line the plan says changed, that
// line was never mutated.
test('gate-mutate run — a changed line gremlins SKIPPED is an error, not a pass', async () => {
  const f = await mutateFixture();
  f.setRound(1, [f.snap()]);
  const r = await runMutate(f, {
    FAKE_GREMLINS: JSON.stringify({
      files: [
        { file_name: 'pkg/a/x.go', mutations: [{ line: 4, status: 'SKIPPED', type: 'ARITHMETIC_BASE' }] },
        { file_name: 'pkg/b/untouched.go', mutations: [{ line: 9, status: 'SKIPPED', type: 'CONDITIONALS_NEGATION' }] },
      ],
    }),
  });
  assert.ok(r.json, r.log);
  assert.deepEqual(r.json.errors, [{ pkg: 'gateway-go', reason: 'gremlins skipped 1 changed line as outside its --diff' }], r.log);
  assert.ok(!r.json.notMutated.some((n) => n.path.includes('untouched.go')), 'an out-of-diff SKIPPED mutant is not listed');
  assert.notEqual(r.status, 0, r.log);
});

test('gate-mutate run — SKIPPED mutants outside the changed lines are not listed', async () => {
  const f = await mutateFixture();
  f.setRound(1, [f.snap()]);
  const r = await runMutate(f, {
    FAKE_GREMLINS: JSON.stringify({
      files: [
        { file_name: 'pkg/a/x.go', mutations: [{ line: 4, status: 'KILLED', type: 'ARITHMETIC_BASE' }, { line: 2, status: 'SKIPPED', type: 'T' }] },
        { file_name: 'pkg/b/untouched.go', mutations: [{ line: 9, status: 'SKIPPED', type: 'T' }] },
      ],
    }),
  });
  assert.ok(r.json, r.log);
  assert.deepEqual(r.json.notMutated.filter((n) => n.path.startsWith('gateway-go/')), [], r.log);
  assert.deepEqual(r.json.errors, [], r.log);
  assert.equal(r.status, 0, r.log);
});

test('gate-runs-go-submodule AC-10: gate-mutate run — a planned Go file the report lists only off its changed lines goes to notMutated no-mutants', async () => {
  const f = await mutateFixture();
  f.setRound(1, [f.snap()]);
  const r = await runMutate(f, { FAKE_GREMLINS: report([{ line: 3, status: 'SKIPPED', type: 'ARITHMETIC_BASE' }]) });
  assert.ok(r.json, r.log);
  assert.deepEqual(r.json.packages['gateway-go'], ['pkg/a/x.go:4-4']);
  assert.deepEqual(
    r.json.notMutated.filter((n) => n.path.startsWith('gateway-go/')),
    [{ path: 'gateway-go/pkg/a/x.go', reason: 'no-mutants' }],
    r.log,
  );
  assert.equal(r.status, 0, r.log);
});

// Fix go-full-run-coverage (D): before 0.5.10 an empty report was no-mutants.
// Fix gate-mutate-go-no-mutable-sites: it is again when gremlins-sites proves
// the planned file holds no token gremlins mutates — never otherwise.
test('gate-runs-go-submodule AC-10: an empty gremlins report over a planned Go file with a mutable token is an error — gremlins judged nothing', async () => {
  const f = await mutateFixture();
  write(f.sub, 'pkg/a/x.go', 'package a\n\nfunc F() int {\n\treturn 2 * 1\n}\n');
  sh(f.sub, 'commit', '-q', '-am', 'operator');
  sh(f.root, 'add', 'gateway-go');
  sh(f.root, 'commit', '-q', '-m', 'gitlink operator');
  f.setRound(1, [f.snap()]);
  const r = await runMutate(f, { FAKE_GREMLINS: report([]) });
  assert.ok(r.json, r.log);
  assert.deepEqual(
    r.json.errors,
    [{ pkg: 'gateway-go', reason: 'gremlins reported nothing of gateway-go/pkg/a/x.go: it never ran on its changed lines', unreached: ['gateway-go/pkg/a/x.go'] }],
    r.log,
  );
  assert.ok(!r.json.notMutated.some((n) => n.reason === 'no-mutants'), r.log);
  assert.equal(r.status, 2, r.log);
});

test('gate-mutate-go-no-mutable-sites: an empty gremlins report over a planned Go file with no mutable token is no-mutants', async () => {
  const f = await mutateFixture();
  f.setRound(1, [f.snap()]);
  const r = await runMutate(f, { FAKE_GREMLINS: report([]) });
  assert.ok(r.json, r.log);
  assert.deepEqual(r.json.errors, [], r.log);
  assert.deepEqual(r.json.notMutated, [{ path: 'gateway-go/pkg/a/x.go', reason: 'no-mutants' }], r.log);
  assert.deepEqual(r.json.gremlins, { 'gateway-go': { killed: 0, survived: 0, notRun: 0, noMutants: 1 } }, r.log);
  assert.equal(r.status, 0, r.log);
});

test('gate-runs-go-submodule AC-10: gate-mutate round 2 mutates the Go lines of its window only, against the gitlink of the window start', async () => {
  const f = await mutateFixture();
  const t1 = f.snap();
  write(f.sub, 'pkg/a/y.go', 'package a\n\nvar Y = 1\n');
  sh(f.sub, 'add', '-A');
  sh(f.sub, 'commit', '-q', '-m', 'y');
  sh(f.root, 'add', 'gateway-go');
  sh(f.root, 'commit', '-q', '-m', 'gitlink y');
  f.setRound(2, [t1, f.snap()]);
  const r = await runMutate(f, { FAKE_GREMLINS: report([]) });
  assert.ok(r.json, r.log);
  assert.deepEqual(r.json.packages['gateway-go'], ['pkg/a/y.go:1-3'], r.log);
  assert.deepEqual(await argvLog(f), [['mutate', f.item]], 'gremlins diffs from the gitlink of the window start');
});

test('gate-runs-go-submodule AC-10 AC-11: through go-run, a gremlins run with no mutant (exit 0, no report) is no-mutants only beside the site list of the same run; a failed one without a report stays `gremlins wrote no report`', async () => {
  const { writeFileSync, chmodSync } = await import('node:fs');
  const goRunUrl = new URL('./go-run.mjs', import.meta.url).href;
  // The real runGo, with the fixture as its root — the CLI's own call.
  const wrapper = [
    `const { runGo } = await import(${JSON.stringify(goRunUrl)});`,
    'const [sub, ...rest] = process.argv.slice(2);',
    'process.exitCode = await runGo(sub, rest, { root: process.cwd() });',
    '',
  ].join('\n');
  const f = await mutateFixture(wrapper);
  f.setRound(1, [f.snap()]);
  // gremlins v0.6.0 with zero mutants prints this, writes no --output file and
  // exits 0. With FAKE_SITES, gremlins-sites wrote its list to <runDir>/sites.json first.
  const bin = join(f.ctl, 'bin');
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'docker'),
    [
      '#!/bin/sh',
      'if [ "$1" != run ]; then exit 0; fi',
      'prev=; for a in "$@"; do if [ "$prev" = -v ]; then case "$a" in */gated-go-run-*) run="${a%%:*}";; esac; fi; prev="$a"; done',
      'if [ -n "$FAKE_SITES" ]; then printf "%s" "$FAKE_SITES" > "$run/sites.json"; fi',
      'echo "No results to report."',
      'exit "${FAKE_DOCKER_EXIT:-0}"',
      '',
    ].join('\n'),
  );
  chmodSync(join(bin, 'docker'), 0o755);
  const PATH = `${bin}:${process.env.PATH}`;
  const { goSites } = await import('./go-sites-kit.mjs');
  const sites = goSites(f.sub);

  const proven = await runMutate(f, { PATH, FAKE_DOCKER_EXIT: '0', FAKE_SITES: sites });
  assert.ok(proven.json, proven.log);
  assert.deepEqual(proven.json.errors, [], proven.log);
  assert.deepEqual(proven.json.notMutated, [{ path: 'gateway-go/pkg/a/x.go', reason: 'no-mutants' }], proven.log);
  assert.equal(proven.status, 0, proven.log);

  const unproven = await runMutate(f, { PATH, FAKE_DOCKER_EXIT: '0' });
  assert.ok(unproven.json, unproven.log);
  assert.deepEqual(unproven.json.errors, [{ pkg: 'gateway-go', reason: 'gremlins-sites wrote no site list' }], unproven.log);
  assert.ok(!unproven.json.notMutated.some((n) => n.reason === 'no-mutants'), unproven.log);
  assert.equal(unproven.status, 2, unproven.log);

  // A failed run hands back neither the report nor the sites it may have written.
  const failed = await runMutate(f, { PATH, FAKE_DOCKER_EXIT: '1', FAKE_SITES: sites });
  assert.ok(failed.json, failed.log);
  assert.deepEqual(failed.json.errors, [{ pkg: 'gateway-go', reason: 'gremlins wrote no report' }], failed.log);
  assert.equal(failed.status, 2, failed.log);
});
