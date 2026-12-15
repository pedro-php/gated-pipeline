// Item gate-mutate-reuse-speedup, run t2: AC-5, AC-6 (rows via specRows) and
// R-3, R-5 (hand-written properties) of the per-package `timing` of
// gate-mutate.mjs and its pure `mutationTiming({ reports, logs })`.
//
// Pure rows call mutationTiming; the rows about a whole run (carried-only
// package, dry run failing, a report without `duration`, a carried mutant, the
// Go module) drive gate-mutate.mjs with a fake Stryker that also writes
// `duration` and prints a log line. No row value is copied here: the cells are
// read clause by clause and a clause no helper understands fails the test.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { write } from './test-kit.mjs';
import { childEnv } from './heavy-kit.mjs';
import {
  specRows,
  fn,
  call,
  mutateLib,
  diffLib,
  FAKE,
  newItem,
  record,
  applyChange,
  runPending,
  cleanup,
  mulberry32,
  int,
  pick,
  code,
  spans,
  HOOKS,
} from './mutate-incremental-kit.test.mjs';
import { fakeSitesLines } from './go-sites-kit.mjs';

const SLUG = 'gate-mutate-reuse-speedup';
const temps = [];
after(() => {
  cleanup();
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

// -------------------------------------------------------------- fake Stryker

// The kit's fake, plus: a per-line `duration` (`dur: { <line>: ms }`) and a log
// line printed to stdout (`log`).
const patch = (text, from, to) => {
  assert.ok(text.includes(from), `kit fake still holds: ${from}`);
  return text.replace(from, to);
};
const TIMED_FAKE = patch(
  patch(FAKE, 'status: st,', 'status: st, ...(mine.dur && mine.dur[n] !== undefined ? { duration: mine.dur[n] } : {}),'),
  'if (process.env.FAKE_HOLD) {',
  'if (mine && mine.log) console.log(mine.log);\nif (process.env.FAKE_HOLD) {'
);
const item = (opts = {}) => newItem({ ...opts, extra: { 'fake-stryker.mjs': TIMED_FAKE, ...(opts.extra ?? {}) } });

// ------------------------------------------------------------- cell reading

const TIMING_ABSENT = (cell) => /absent/.test(String(cell));

// Reports of a "reports of this run" cell: one report per Stryker call.
function reportsOf(cell) {
  const text = String(cell);
  const all = /\(all `(\w+)`\)/.exec(text)?.[1];
  const noMutator = /without `mutatorName`/.test(text);
  const repl = /`replacement` `("[^`]*")`/.exec(text);
  const mutant = (line, status, duration, mutatorName) => ({
    id: `${line}-${status}`,
    ...(noMutator ? {} : { mutatorName: mutatorName ?? all ?? 'ConditionalExpression' }),
    replacement: repl ? JSON.parse(repl[1]) : 'true',
    status,
    ...(duration === undefined ? {} : { duration }),
    location: { start: { line, column: 1 }, end: { line, column: 5 } },
  });
  const put = (files, path, m) => ((files[path] ??= { language: 'typescript', source: '', mutants: [] }).mutants.push(m), files);

  const bulk = /(\d+) (\w+) mutants of ([\d, and]+) ms at `([^:`]+):(\d+)` to `[^:`]+:(\d+)`, all `(\w+)`/.exec(text);
  if (bulk) {
    const ms = bulk[3].match(/\d+/g).map(Number);
    assert.equal(ms.length, Number(bulk[1]), 'bulk cell: count matches the durations');
    const files = {};
    ms.forEach((d, i) => put(files, bulk[4], mutant(Number(bulk[5]) + i, bulk[2], d, bulk[7])));
    return [{ files }];
  }
  const slice = /^two chunks:/.test(text);
  const segs = text.replace(/^two chunks:\s*/, '').split(';');
  const groups = slice ? segs.map((s) => [s]) : [segs];
  return groups.map((group) => {
    const files = {};
    for (const seg of group) {
      const m = /`([^`:]+):(\d+)`\s+(\w+)\s+(?:`?(-?[\d.]+)`?\s*ms|without `duration`)(?:\s+`(\w+)`)?/.exec(seg);
      assert.ok(m, `report segment understood: ${seg}`);
      put(files, m[1], mutant(Number(m[2]), m[3], m[4] === undefined ? undefined : Number(m[4]), m[5]));
    }
    return { files };
  });
}

// Logs of a "Stryker output" cell: one text per Stryker call.
function logsOf(cell) {
  const text = String(cell);
  const all = spans(text);
  const init = all.filter((s) => s.startsWith('Initial test run succeeded'));
  if (init.length) return init;
  const nets = all.filter((s) => s.startsWith('(net'));
  if (nets.length) return nets.map((s) => `Initial test run succeeded. Ran 3 tests in 1 second ${s}.`);
  if (/failed/.test(text)) return ['Error: the initial test run failed'];
  return [];
}

// ------------------------------------------------------------------- AC-5

for (const row of specRows('gate-mutate-reuse-speedup', 'AC-5')) {
  const pureRow = !['f', 'g', 'h', 'i', 'j'].includes(row.ex);
  const label = `${SLUG} AC-5.${row.ex}: ${pureRow ? 'mutationTiming' : 'gate-mutate run'} — ${String(row['reports of this run (package `server`)']).slice(0, 60)}`;
  const want = {
    mutants: row['expected: `mutants`'],
    ms: row['expected: `mutantsMs`'],
    slowest: row['expected: `slowest`'],
  };
  const expectTiming = (t, rowWhere) => {
    assert.ok(t && typeof t === 'object', `${rowWhere} carries the timing: ${JSON.stringify(t)}`);
    assert.equal(t.mutants, Number(code(want.mutants)), 'mutants');
    assert.equal(t.mutantsMs, Number(code(want.ms)), 'mutantsMs');
    assert.deepEqual(t.slowest, JSON.parse(spans(want.slowest)[0]), 'slowest');
    for (const banned of /no item contains `([^`]+)`/.exec(want.slowest)?.slice(1) ?? []) {
      assert.ok(!JSON.stringify(t.slowest).includes(banned), `slowest holds no ${banned}`);
    }
  };

  if (pureRow) {
    test(label, async () => {
      const mutationTiming = await fn(mutateLib, 'mutationTiming');
      const out = call('mutationTiming', mutationTiming, { reports: reportsOf(row['reports of this run (package `server`)']), logs: [] });
      if (TIMING_ABSENT(want.mutants)) {
        assert.equal(out, null, 'a counted mutant without a valid duration leaves the timing out');
        return;
      }
      expectTiming(out, 'mutationTiming');
    });
    continue;
  }

  if (row.ex === 'j') {
    test(label, async () => {
      await fn(mutateLib, 'mutationTiming');
      const f = await goFixture();
      f.setRound(1, [f.snap()]);
      const r = goRun(f, { FAKE_GREMLINS: JSON.stringify({ files: [{ file_name: 'pkg/a/x.go', mutations: [{ line: 4, status: 'LIVED', type: 'ARITHMETIC_BASE' }] }] }) });
      assert.ok(r.json, r.log);
      assert.ok(TIMING_ABSENT(want.mutants));
      assert.ok(!('gateway-go' in (r.json.timing ?? {})), `no timing for the Go module: ${JSON.stringify(r.json.timing)}`);
    });
    continue;
  }

  test(label, async () => {
    await fn(mutateLib, 'mutationTiming');
    let res;
    if (row.ex === 'f') {
      // Carried only: the premutate proved the whole tree, nothing changed since.
      const ctx = item();
      record(ctx, { default: 'Killed', dur: { 8: 500 }, log: 'Initial test run succeeded. Ran 1 tests in 1 second (net 1 ms, overhead 2 ms).' });
      res = runPending(ctx, { default: 'Killed', dur: { 8: 500 } });
    } else if (row.ex === 'g') {
      const ctx = item();
      res = runPending(ctx, { exit: 2, log: 'Error: the initial test run failed' });
    } else if (row.ex === 'h') {
      // A 10.0.0 report: mutants without `duration`.
      const ctx = item();
      res = runPending(ctx, { default: 'Killed' });
    } else {
      // i: line 8 was proved by the premutate (500 ms); line 3 runs now (20 ms).
      const ctx = item();
      record(ctx, { default: 'Killed', dur: { 8: 500 } });
      applyChange(ctx, 'line 3 of `a.ts` rewritten');
      res = runPending(ctx, { default: 'Killed', dur: { 3: 20 } });
    }
    assert.ok(res.json, `the run prints JSON: ${res.stderr}${res.stdout}`);
    if (TIMING_ABSENT(want.mutants)) {
      assert.ok(!('server' in (res.json.timing ?? {})), `timing.server absent: ${JSON.stringify(res.json.timing)}`);
      return;
    }
    expectTiming(res.json.timing?.server, 'timing.server');
  });
}

// ------------------------------------------------------------------- AC-6

for (const row of specRows('gate-mutate-reuse-speedup', 'AC-6')) {
  test(`${SLUG} AC-6.${row.ex}: dryRunMs from the Stryker output — ${String(row["package's Stryker output in this run"]).slice(0, 60)}`, async () => {
    const mutationTiming = await fn(mutateLib, 'mutationTiming');
    const out = call('mutationTiming', mutationTiming, { reports: [], logs: logsOf(row["package's Stryker output in this run"]) });
    assert.ok(out && typeof out === 'object', `a run without mutants still has a timing: ${JSON.stringify(out)}`);
    assert.equal(out.dryRunMs, Number(code(row['expected: `dryRunMs`'])));
  });
}

// -------------------------------------------------------------------- R-3

test(`${SLUG} R-3: exit and output without the timing key are the same with and without the timing calculation`, async () => {
  await fn(mutateLib, 'mutationTiming');
  const rnd = mulberry32(3003);
  for (let k = 0; k < 4; k++) {
    const lines = {};
    for (let i = int(rnd, 0, 4); i > 0; i--) lines[int(rnd, 1, 100)] = pick(rnd, ['Survived', 'Timeout', 'NoCoverage', 'Killed']);
    const dur = {};
    for (let n = 1; n <= 100; n++) dur[n] = int(rnd, 0, 900);
    const base = { default: pick(rnd, ['Killed', 'Timeout']), lines, log: 'Initial test run succeeded. Ran 2 tests in 1 second (net 10 ms, overhead 20 ms).' };
    const timed = runPending(item(), { ...base, dur });
    const bare = runPending(item(), base);
    assert.ok(timed.json && bare.json, `both runs print JSON: ${timed.stderr}${bare.stderr}`);
    assert.ok(timed.json.timing && typeof timed.json.timing === 'object', `the run with durations carries timing (case ${k})`);
    assert.equal(timed.status, bare.status, `exit (case ${k})`);
    // The two runs live in two fixture repos: their base commit sha (`from`)
    // differs by commit time alone. Each run's own base sha becomes one
    // placeholder wherever it appears; every other value is compared as is.
    const strip = (o) => {
      const { timing: _t, ...rest } = o;
      assert.match(String(rest.from), /^[0-9a-f]{40}$/, `the run names its base commit (case ${k})`);
      return JSON.parse(JSON.stringify(rest).split(rest.from).join('<base>'));
    };
    assert.deepEqual(strip(timed.json), strip(bare.json), `output without timing (case ${k})`);
  }
});

// -------------------------------------------------------------------- R-5

test(`${SLUG} R-5: every slowest item is "<path>:<line> <mutatorName or ?> <integer ms>" and leaks no replacement or description`, async () => {
  const mutationTiming = await fn(mutateLib, 'mutationTiming');
  const rnd = mulberry32(5005);
  const MUTATORS = ['ConditionalExpression', 'BooleanLiteral', 'StringLiteral', 'EqualityOperator', 'BlockStatement'];
  for (let c = 0; c < 80; c++) {
    const counted = [];
    const reports = [];
    let serial = 0;
    for (let r = int(rnd, 1, 3); r > 0; r--) {
      const files = {};
      for (let i = int(rnd, 1, 12); i > 0; i--) {
        const path = `src/${pick(rnd, ['a', 'b', 'c'])}.ts`;
        const line = int(rnd, 10, 99);
        const status = pick(rnd, ['Killed', 'Survived', 'Timeout', 'NoCoverage', 'CompileError']);
        const duration = int(rnd, 0, 400);
        const named = rnd() < 0.8;
        const m = {
          id: `m${serial}`,
          replacement: `SECRET-REPLACEMENT-${c}-${serial}`,
          description: `SECRET-DESCRIPTION-${c}-${serial}`,
          status,
          duration,
          location: { start: { line, column: 1 }, end: { line, column: 4 } },
        };
        if (named) m.mutatorName = pick(rnd, MUTATORS);
        else if (rnd() < 0.5) m.mutatorName = 42;
        serial++;
        (files[path] ??= { language: 'typescript', source: 'const SECRET_SOURCE = 1;', mutants: [] }).mutants.push(m);
        if (['Killed', 'Survived', 'Timeout'].includes(status)) counted.push({ path, line, mutator: typeof m.mutatorName === 'string' ? m.mutatorName : '?', ms: duration });
      }
      reports.push({ files });
    }
    const out = call('mutationTiming', mutationTiming, { reports, logs: [] });
    assert.ok(out && Array.isArray(out.slowest), `case ${c}: a timing`);
    assert.ok(out.slowest.length <= 5, `case ${c}: at most 5 items`);
    const want = [...counted]
      .sort((x, y) => y.ms - x.ms || (x.path < y.path ? -1 : x.path > y.path ? 1 : 0) || x.line - y.line)
      .slice(0, 5)
      .map((s) => `${s.path}:${s.line} ${s.mutator} ${s.ms}`);
    assert.deepEqual(out.slowest, want, `case ${c}: the items, in order`);
    for (const s of out.slowest) {
      assert.match(s, /^\S+:\d+ \S+ \d+$/, `case ${c}: item shape`);
      assert.ok(!/SECRET/.test(s), `case ${c}: no replacement, description or source in ${s}`);
    }
  }
});

// ---------------------------------------------------- Go module fixture (AC-5.j)

const sh = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
};
const FAKE_GO_RUN = [
  "import { writeFileSync } from 'node:fs';",
  'writeFileSync(process.env.GO_RUN_REPORT_FILE, process.env.FAKE_GREMLINS);',
  ...fakeSitesLines(),
  '',
].join('\n');

// An item that moves the gateway-go gitlink; gate-mutate runs the module
// through the fixture's go-run stand-in.
async function goFixture() {
  const { snapshotTree } = await diffLib();
  const root = mkdtempSync(join(tmpdir(), 'reuse-t2-go-'));
  temps.push(root);
  sh(root, 'init', '-q', '-b', 'development');
  write(root, '.gitignore', '.claude/state/\n');
  write(root, '.claude/hooks/go-run.mjs', FAKE_GO_RUN);
  const sub = join(root, 'gateway-go');
  mkdirSync(sub);
  sh(sub, 'init', '-q', '-b', 'main');
  write(sub, 'Dockerfile', 'FROM golang:1.25.0-alpine AS build\n');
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
  const ctl = mkdtempSync(join(tmpdir(), 'reuse-t2-ctl-'));
  temps.push(ctl);
  return {
    root,
    ctl,
    snap: () => snapshotTree(root),
    setRound: (round, snapshots) => write(root, '.claude/state/current.json', JSON.stringify({ gate: { round, snapshots } })),
  };
}

function goRun(f, env = {}) {
  const r = spawnSync(process.execPath, [join(HOOKS, 'gate-mutate.mjs')], {
    cwd: f.root,
    encoding: 'utf8',
    timeout: 180000,
    env: childEnv({ HEAVY_SLOT_DIR: join(f.ctl, 'slots'), HEAVY_SLOTS: '1', XDG_CACHE_HOME: join(f.ctl, 'cache'), ...env }),
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* asserted by the caller */
  }
  return { status: r.status, json, log: `${r.stdout}\n${r.stderr}` };
}
