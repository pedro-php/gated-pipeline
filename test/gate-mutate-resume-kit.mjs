// premutate-server-rapido, run RES: harness of the resume tests (AC-12, AC-13, R-2). Not a test file
// itself. Built on gate-mutate-static-kit.mjs (run P; not edited here).
//
// HOLD_STRYKER is the static kit's fake with two extras, both driven by FAKE_PLAN `pass`:
//   - per-call behaviours: the key `server:1#2` is the 2nd call of pass 1 in package `server` (pass 0, the
//     unrestricted legacy call, counts as pass 1); `server:2` is every pass-2 call; `2` (kit style) every call
//     of that pass. A key with `#n` wins.
//   - `hold: true` (with `after: k`): the call judges k mutants (the fake writes their progress entries as the
//     reporter would), then parks until the test stops the gate; `instrument: 'src/a.ts'` appends a
//     `stryMutAct_` marker to that file of the package first (a Stryker killed mid-run leaves the source so).
// Nothing here reads gate-mutate.mjs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  STATIC_STRYKER,
  mut,
  plan,
  staticRepo,
  progressOf,
  reportMutants,
  PROGRESS_REL,
  tmp,
  childEnv,
  strykerEnv,
  write,
} from './gate-mutate-static-kit.mjs';
import { runSplit, mutationJson } from './gate-mutate-split-kit.mjs';
import { requestPreempt, waitingRequester, until, readQueueFile } from './heavy-preempt-kit.mjs';
import { read } from './test-kit.mjs';

export { mut, plan, staticRepo, progressOf, reportMutants, PROGRESS_REL, strykerEnv, write, read, mutationJson };

const FROM_B = "const b = (plan.pass || {})[String(pass)] || {};";
const FROM_FINISH = 'const finish = () => {';
export const HOLD_STRYKER = STATIC_STRYKER.replace(
  FROM_B,
  [
    'const pkgPass = pass === 0 ? 1 : pass;',
    'let nth = 1;',
    "if (env.FAKE_LOG && existsSync(env.FAKE_LOG)) nth = readFileSync(env.FAKE_LOG, 'utf8').split('\\n').filter(Boolean).map((l) => JSON.parse(l)).filter((c) => basename(c.cwd) === pkg && (c.pass === 0 ? 1 : c.pass) === pkgPass).length + 1;",
    'const P = plan.pass || {};',
    "const b = P[pkg + ':' + pkgPass + '#' + nth] ?? P[pkg + ':' + pkgPass] ?? P[String(pass)] ?? {};",
  ].join('\n')
).replace(
  FROM_FINISH,
  [
    'const finish = () => {',
    '  if (b.hold) {',
    "    if (b.instrument) appendFileSync(b.instrument, '// stryMutAct_0\\n');",
    "    writeFileSync(env.FAKE_HOLD + '.started', String(process.pid));",
    "    while (!existsSync(env.FAKE_HOLD + '.release')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);",
    '  }',
  ].join('\n')
);
assert.notEqual(HOLD_STRYKER, STATIC_STRYKER, 'fixture: the hold fake differs from the static kit fake');
assert.ok(HOLD_STRYKER.includes('P[pkg') && HOLD_STRYKER.includes('b.hold'), 'fixture: both hooks are in place');

// ----------------------------------------------------------------- scenes
export const KILL = 'src/a.spec.ts › tag';
export const TESTS = { 'src/a.spec.ts': ['tag', 'neg', 'x'], 'src/b.spec.ts': ['t'] };
// The second run lists the names in another order: an id copied from the first run points at another test.
export const TESTS_2 = { 'src/a.spec.ts': ['neg', 'x', 'tag'], 'src/b.spec.ts': ['t'] };
export const keyOf = (file, m) => `server/${file}:${m.line}:${m.col ?? 1}:${m.mutatorName ?? 'ConditionalExpression'}:${m.replacement ?? 'true'}`;

export const killed = (T) => ({ status: 'Killed', testsCompleted: T, killedBy: [KILL], coveredBy: [KILL] });
export const survived = (T) => ({ status: 'Survived', testsCompleted: T, killedBy: [], coveredBy: [KILL] });

// The mutants of one file for `lines` (one per line, col 1..5). `T` marks the run that judges them (the
// testsCompleted every verdict carries). `statics`: lines of static mutants (judged by pass 2 and 3);
// `survive2`: statics that survive pass 2; `over`: { line: { p1 } } for explicit pass-1 verdicts.
export function mutantsOf(lines, { T, statics = [], survive2 = [], over = {} } = {}) {
  return lines.map((line) => {
    const base = { line, col: 1, endLine: line, endCol: 5 };
    if (statics.includes(line)) {
      return mut({
        ...base,
        static: true,
        p2: survive2.includes(line) ? survived(T) : killed(T),
        p3: killed(T),
        ...(over[line] ?? {}),
      });
    }
    return mut({ ...base, p1: killed(T), ...(over[line] ?? {}) });
  });
}
export const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

// The scene: a.ts (and b.ts) with `n` lines each. Returns { root }.
export function scene({ a = 100, b = 0, base, change } = {}) {
  const files = [{ rel: 'src/a.ts', lines: a }];
  if (b > 0) files.push({ rel: 'src/b.ts', lines: b });
  else files.push({ rel: 'src/b.ts', lines: 3 });
  const made = staticRepo(files, { base, change });
  write(made.root, 'fake-stryker.mjs', HOLD_STRYKER);
  return made;
}

// ---------------------------------------------------------------- positions
// [{ file, line, col, endLine, endCol, key }] of a mutants map { file: [mut] }.
export function universeOf(mutants) {
  return Object.entries(mutants).flatMap(([file, list]) =>
    list.map((m) => ({ file, line: m.line, col: m.col ?? 1, endLine: m.endLine ?? m.line, endCol: m.endCol ?? (m.col ?? 1) + 4, key: keyOf(file, m), static: Boolean(m.static) }))
  );
}
const cmp = (a, b) => a[0] - b[0] || a[1] - b[1];
// Does the --mutate range cover the mutant (as Stryker reads it: lines, or 0-based columns)?
export function covers(rng, m) {
  const cols = /^(.+):(\d+):(\d+)-(\d+):(\d+)$/.exec(rng);
  if (cols) {
    if (cols[1] !== m.file) return false;
    return cmp([m.line, m.col], [Number(cols[2]), Number(cols[3]) + 1]) >= 0 && cmp([m.endLine, m.endCol], [Number(cols[4]), Number(cols[5]) + 1]) <= 0;
  }
  const lines = /^(.+):(\d+)-(\d+)$/.exec(rng);
  if (lines) return lines[1] === m.file && m.line >= Number(lines[2]) && m.endLine <= Number(lines[3]);
  return rng === m.file;
}
// The keys of the mutants the calls ask Stryker for (a call without --mutate asks for every one).
export function askedKeys(calls, uni) {
  const out = new Set();
  for (const c of calls) {
    for (const m of uni) if (c.ranges.length === 0 || c.ranges.some((r) => covers(r, m))) out.add(m.key);
  }
  return out;
}
export const isColumnRange = (r) => /:\d+:\d+-\d+:\d+$/.test(r);
export const passOf = (c) => (c.pass === 0 ? 1 : c.pass);
export const callsOfPass = (calls, pass, pkg = 'server') => calls.filter((c) => !c.retry && passOf(c) === pass && c.cwd.endsWith(`/${pkg}`));

// ---------------------------------------------------------------- the runs
const running = [];
const temps = [];
export function cleanup() {
  for (const c of running.splice(0)) {
    for (const target of [-c.pid, c.pid]) {
      try {
        process.kill(target, 'SIGKILL');
      } catch {
        /* gone */
      }
    }
  }
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
}

// gate-mutate in the background with the hold fake: its own process group, its own queue.
export function spawnGate(root, args, planObj, { env = {} } = {}) {
  const queue = tmp('res-slot-');
  const holdDir = tmp('res-hold-');
  temps.push(queue, holdDir);
  const hold = join(holdDir, 'hold');
  const child = spawn(process.execPath, [join(root, '.claude', 'hooks', 'gate-mutate.mjs'), ...args], {
    cwd: root,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: childEnv({
      HEAVY_SLOT_DIR: queue,
      HEAVY_SLOT_KILL_GRACE_MS: '300',
      GATE_MUTATE_SAMPLE: undefined,
      CLAUDE_CODE_SESSION_ID: 's-1',
      CLAUDE_CODE_CHILD_SESSION: '',
      ...strykerEnv(root),
      FAKE_PLAN: JSON.stringify(planObj),
      FAKE_HOLD: hold,
      ...env,
    }),
  });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  const exited = new Promise((r) => child.once('exit', (code, signal) => r({ code, signal })));
  running.push(child);
  return { child, queue, hold, exited, err: () => err, out: () => out };
}

// Runs the gate until the fake parks (judged `after` mutants); returns the handle and the fake's pid.
export async function parkedGate(root, args, planObj, opts) {
  const run = spawnGate(root, args, planObj, opts);
  let ended = null;
  run.exited.then((e) => (ended = e));
  const end = Date.now() + 120000;
  while (!existsSync(`${run.hold}.started`)) {
    assert.ok(!ended, `fixture: the gate ended (${JSON.stringify(ended)}) before the fake Stryker parked: ${run.err().slice(-600)}${run.out().slice(0, 600)}`);
    assert.ok(Date.now() < end, 'fixture: the fake Stryker parked in time');
    await new Promise((r) => setTimeout(r, 30));
  }
  return { run, fakePid: Number(readFileSync(`${run.hold}.started`, 'utf8')) };
}

const killQuiet = (pid, sig) => {
  try {
    process.kill(pid, sig);
  } catch {
    /* gone */
  }
};

// Stops the parked gate: SIGTERM / SIGINT (the gate dies by itself) or SIGKILL (nobody restores anything).
export async function interrupt(held, how) {
  const { run, fakePid } = held;
  if (how === 'SIGKILL') {
    for (const t of [-run.child.pid, run.child.pid, fakePid]) killQuiet(t, 'SIGKILL');
  } else {
    killQuiet(run.child.pid, how);
  }
  const ended = await Promise.race([run.exited, new Promise((r) => setTimeout(() => r(null), 30000))]);
  assert.ok(ended, `the gate ends after ${how}: ${run.err().slice(-600)}`);
  killQuiet(fakePid, 'SIGKILL');
  return ended;
}

// A hotfix asks for the slot while the run is parked: the run ends with exit 75.
export async function preempt(held) {
  const e = await until(() => (readQueueFile(held.run.queue)?.entries ?? []).find((x) => x.state === 'running'), { owners: [], what: 'the run holds a slot' });
  const req = waitingRequester();
  await requestPreempt(held.run.queue, e.id, req.e ?? req);
  const ended = await Promise.race([held.run.exited, new Promise((r) => setTimeout(() => r(null), 30000))]);
  assert.ok(ended, 'the gate ends when preempted');
  killQuiet(held.fakePid, 'SIGKILL');
  if (req.s?.kill) await req.s.kill();
  return ended;
}

// The synchronous run (the fake's log is cleared first). `--pending` unless told.
export const runGate = (root, planObj, opts = {}) => runSplit(root, planObj, opts);

// ----------------------------------------------------------------- progress
export const progressPath = (root) => join(root, PROGRESS_REL);
export const progressBytes = (root) => (existsSync(progressPath(root)) ? readFileSync(progressPath(root), 'utf8') : null);

// What the real reporter adds and the fake does not: the plan (every key) of the package. Keeps the rest.
export function writePlan(root, uni) {
  const doc = progressOf(root);
  assert.ok(doc, 'the interrupted run left a progress file');
  doc.plan = { ...(doc.plan ?? {}), server: uni.map((m) => m.key) };
  writeFileSync(progressPath(root), JSON.stringify(doc));
}
export function editEntries(root, fn) {
  const doc = progressOf(root);
  assert.ok(doc, 'the interrupted run left a progress file');
  doc.entries = fn(doc.entries);
  writeFileSync(progressPath(root), JSON.stringify(doc));
}

// The interrupted first command: the plan makes pass-1 call 1 judge `k` mutants and park. Returns the held run.
export async function firstRun(root, mutants, { tests = TESTS, behaviour, key = 'server:1#1', args = ['--pending'], env } = {}) {
  const passPlan = { [key]: behaviour };
  return parkedGate(root, args, plan({ mutants, tests, pass: passPlan }), { env });
}

// Each distinct final mutant of the merged report by file and line (a Map of `file:line` → [mutant]).
export function finalByPosition(root) {
  const out = new Map();
  for (const m of reportMutants(root)) {
    const k = `${m.file}:${m.location.start.line}`;
    out.set(k, [...(out.get(k) ?? []), m]);
  }
  return out;
}
export const instrumented = (root, rel = 'server/src/a.ts') => (read(root, rel) ?? '').includes('stryMutAct_');

// ------------------------------------------------------------ write tracer
// A CommonJS preload that logs every fs write / rename / removal (path = destination) to TRACE_LOG, so a test
// reads the ORDER the gate wrote its files in.
export const TRACER = String.raw`
const fs = require('fs');
const log = process.env.TRACE_LOG;
const orig = fs.appendFileSync.bind(fs);
// Re-entrancy guard: appendFileSync calls the wrapped writeFileSync on Node 24; one logical write = one record.
let busy = false;
const rec = (op, p) => { busy = true; try { orig(log, JSON.stringify({ op, path: String(p), pid: process.pid }) + '\n'); } catch {} finally { busy = false; } };
const wrap = (obj, name, pathArg, op) => {
  const f = obj[name];
  if (typeof f !== 'function') return;
  obj[name] = function (...a) {
    if (busy) return f.apply(this, a);
    busy = true;
    let r;
    try { r = f.apply(this, a); } finally { busy = false; }
    rec(op, a[pathArg]);
    return r;
  };
};
for (const [n, i, op] of [['writeFileSync', 0, 'write'], ['appendFileSync', 0, 'write'], ['renameSync', 1, 'write'], ['copyFileSync', 1, 'write'], ['rmSync', 0, 'remove'], ['unlinkSync', 0, 'remove']]) {
  if (n !== 'appendFileSync') wrap(fs, n, i, op);
}
const pr = fs.promises;
for (const [n, i, op] of [['writeFile', 0, 'write'], ['rename', 1, 'write'], ['copyFile', 1, 'write'], ['rm', 0, 'remove'], ['unlink', 0, 'remove']]) {
  const f = pr[n];
  if (typeof f !== 'function') continue;
  pr[n] = async function (...a) { const r = await f.apply(this, a); rec(op, a[i]); return r; };
}
require('module').syncBuiltinESMExports();
`;
export function writeTracer() {
  const dir = tmp('res-trace-');
  temps.push(dir);
  const file = join(dir, 'tracer.cjs');
  writeFileSync(file, TRACER);
  return { file, log: join(dir, 'trace.log') };
}
export function traceOps(log) {
  return existsSync(log)
    ? readFileSync(log, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
}
export { appendFileSync };

// ------------------------------------------------------------ shared checks
export const nums = (cell) => [...String(cell).matchAll(/\d+/g)].map((m) => Number(m[0]));
// `{ "resumed": 300 }` → 300; a cell without the field → null.
export const resumedOf = (cell) => {
  const m = /"resumed":\s*(\d+)/.exec(String(cell));
  return m ? Number(m[1]) : null;
};
const keyOfFinal = (file, m) => `server/${file}:${m.location.start.line}:${m.location.start.column}:${m.mutatorName}:${m.replacement}`;
export const keySet = (list) => [...new Set(list)].sort();

// The merged report holds every mutant of the plan, each Killed one by the test ids of THIS report, the
// ones reused from the interrupted run (`reused`: keys) carrying the first run's testsCompleted (T1) and
// the ones judged now T2 (checked only when `tc` is true, that is for pass-1 mutants).
export function expectFinal(root, uni, { reused = new Set(), T1 = 7, T2 = 2, tc = true, status = 'Killed' } = {}) {
  const rep = mutationJson(root);
  assert.ok(rep, 'the package report exists');
  const name = new Map();
  for (const [f, d] of Object.entries(rep.testFiles ?? {})) for (const t of d.tests ?? []) name.set(t.id, `${f} › ${t.name}`);
  const all = Object.entries(rep.files ?? {}).flatMap(([file, d]) => (d.mutants ?? []).map((m) => ({ file, ...m })));
  assert.equal(all.length, uni.length, `the report holds every mutant of the plan (${all.length} of ${uni.length})`);
  assert.deepEqual(
    all.map((m) => keyOfFinal(m.file, m)).sort(),
    uni.map((m) => m.key).sort(),
    'the report holds exactly the mutants of the plan'
  );
  for (const m of all) {
    const key = keyOfFinal(m.file, m);
    if (status === 'Killed') {
      assert.equal(m.status, 'Killed', `${key}: ${m.status}`);
      assert.deepEqual((m.killedBy ?? []).map((id) => name.get(id)), [KILL], `${key}: killedBy is the id of the test of this report`);
      assert.deepEqual((m.coveredBy ?? []).map((id) => name.get(id)), [KILL], `${key}: coveredBy is the id of the test of this report`);
    }
    if (tc) assert.equal(m.testsCompleted, reused.has(key) ? T1 : T2, `${key}: ${reused.has(key) ? 'reused from the interrupted run' : 'judged now'}`);
  }
  return all;
}

// The pass-`pass` calls of the resume ask Stryker for exactly `keys` (and none when `keys` is empty).
export function expectAsked(calls, uni, pass, keys, { columns = true } = {}) {
  const mine = callsOfPass(calls, pass);
  if (keys.length === 0) {
    assert.equal(mine.length, 0, `no pass-${pass} call: ${JSON.stringify(mine.map((c) => c.ranges.slice(0, 3)))}`);
    return;
  }
  assert.ok(mine.length > 0, `a pass-${pass} call runs`);
  assert.deepEqual(keySet(askedKeys(mine, uni)), keySet(keys), `pass ${pass} asks Stryker for exactly the mutants without a verdict`);
  if (columns) for (const c of mine) assert.ok(c.ranges.length > 0 && c.ranges.every(isColumnRange), `pass ${pass} gets column ranges: ${c.ranges.slice(0, 2)}`);
}
