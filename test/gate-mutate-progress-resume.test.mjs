// premutate-server-rapido, run RES: AC-12 — the next gate-mutate of the same window resumes from the
// per-mutant progress. Every row: the first command is interrupted mid-pass (the fake Stryker of
// gate-mutate-resume-kit.mjs judges k mutants, writes their progress entries and parks; the test sends the
// signal), then the second command resumes. Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-progress-resume.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { specRows, SLUG, cleanupAll, nameIn, entriesOf, callsOf } from './gate-mutate-static-kit.mjs';
import {
  plan,
  scene,
  mutantsOf,
  universeOf,
  range,
  firstRun,
  interrupt,
  preempt,
  runGate,
  writePlan,
  editEntries,
  progressBytes,
  progressPath,
  instrumented,
  nums,
  resumedOf,
  keySet,
  expectFinal,
  expectAsked,
  callsOfPass,
  askedKeys,
  TESTS,
  TESTS_2,
  KILL,
  survived,
  writeTracer,
  traceOps,
  mutationJson,
  cleanup,
} from './gate-mutate-resume-kit.mjs';

after(() => {
  cleanup();
  cleanupAll();
});

const rows = Object.fromEntries(specRows('premutate-server-rapido', 'AC-12').map((r) => [r.ex, r]));
const A = 'src/a.ts';
const B = 'src/b.ts';
const RESUMED = 'esperado: `progress`';
const STRYKER = 'esperado: Stryker roda';

const mutantsMap = (T, { aLines, bLines = [], over = {}, statics = {}, survive2 = [] }) => ({
  [A]: mutantsOf(aLines, { T, over, statics: statics[A] ?? [], survive2 }),
  ...(bLines.length ? { [B]: mutantsOf(bLines, { T, statics: statics[B] ?? [] }) } : {}),
});

// What the second command printed about the resume.
function expectProgressField(res, row) {
  const want = resumedOf(row[RESUMED]);
  assert.ok(res.json, `the run prints JSON: ${res.stderr.slice(-500)}${res.stdout.slice(0, 300)}`);
  if (want === null) assert.ok(!('progress' in res.json), `no progress field: ${JSON.stringify(res.json.progress)}`);
  else assert.equal(res.json.progress?.resumed, want, `progress.resumed: ${JSON.stringify(res.json.progress)}`);
}
const ended01 = (res) => assert.ok(res.status === 0 || res.status === 1, `the resume ends 0 or 1, not ${res.status}: ${res.stderr.slice(-500)}${res.stdout.slice(0, 300)}`);
const noProgressFile = (root) => assert.ok(!existsSync(progressPath(root)), 'the progress file is deleted at exit 0 or 1');

// The usual pass-1 scene: a.ts with N mutants (b.ts optional), the first command parked after k verdicts.
async function pass1Stop(row, { how, aLines, bLines = [], over1 = {}, plan1Extra = {}, ghost = false, dup = false, counts } = {}) {
  const [N, k] = counts ?? nums(row['progresso gravado']);
  const lines = aLines ?? range(1, N);
  const aN = Math.max(...lines);
  const sc = scene({ a: aN, b: bLines.length ? Math.max(...bLines) : 0 });
  const m1 = mutantsMap(7, { aLines: lines, bLines, over: over1 });
  const m2 = mutantsMap(2, { aLines: lines, bLines });
  const uni = universeOf(m1);
  const held = await firstRun(sc.root, m1, { behaviour: { after: k, hold: true, instrument: A } });
  const ended = await interrupt(held, how);
  assert.ok(ended, 'the first command ended');
  const got = entriesOf(sc.root, 1);
  assert.ok(got.length > 0 || k === 0, `the stopped run left its progress entries on disk (${got.length} of ${k})`);
  if (!dup && !ghost) assert.equal(got.length, k, 'one entry per judged mutant');
  if (k > 0) writePlan(sc.root, uni);
  return { ...sc, uni, m1, m2, k, N, judged: new Set(uni.slice(0, k).map((m) => m.key)), plan2: plan({ mutants: m2, tests: TESTS_2 }) };
}

// The resume of a pass-1 scene: Stryker gets the column ranges of the mutants without verdict, and the final report
// holds all of them.
function checkPass1Resume(res, s, row, { reused = s.judged, rejudged = [] } = {}) {
  const unjudged = s.uni.filter((m) => !s.judged.has(m.key)).map((m) => m.key).concat(rejudged);
  ended01(res);
  expectAsked(res.calls, s.uni, 1, unjudged);
  expectAsked(res.calls, s.uni, 2, []);
  expectAsked(res.calls, s.uni, 3, []);
  expectProgressField(res, row);
  expectFinal(s.root, s.uni, { reused: new Set([...reused].filter((x) => !rejudged.includes(x))) });
  noProgressFile(s.root);
}

const sigRow = (ex, how) =>
  test(`${SLUG} AC-12.${ex}: ${rows[ex]['interrupção']} → ${rows[ex][STRYKER]}`, async () => {
    const row = rows[ex];
    const s = await pass1Stop(row, { how });
    if (how !== 'SIGKILL') assert.ok(!instrumented(s.root), 'the source is put back after the stop');
    const res = runGate(s.root, s.plan2);
    checkPass1Resume(res, s, row);
  });

sigRow('a', 'SIGTERM');
sigRow('b', 'SIGINT');

test(`${SLUG} AC-12.c: ${rows.c['interrupção']} → ${rows.c[STRYKER]}`, async () => {
  const row = rows.c;
  const s = await pass1Stop(row, { how: 'SIGKILL' });
  assert.ok(instrumented(s.root), 'fixture: the source is still instrumented after SIGKILL');
  const before = progressBytes(s.root);
  const message = /`(previous gate-mutate run died mid-Stryker[^`]*)`/.exec(row[STRYKER])[1];
  const first = runGate(s.root, s.plan2);
  assert.equal(first.status, 2, `the 1st command exits 2: ${first.stderr.slice(-400)}${first.stdout.slice(0, 400)}`);
  assert.ok(JSON.stringify(first.json?.errors).includes(message), `the 1st command says ${message}: ${JSON.stringify(first.json?.errors)}`);
  assert.equal(first.calls.length, 0, 'the 1st command runs no Stryker');
  assert.equal(progressBytes(s.root), before, 'the progress is intact after the 1st command');
  const second = runGate(s.root, s.plan2);
  checkPass1Resume(second, s, row);
});

test(`${SLUG} AC-12.d: ${rows.d['interrupção']} → ${rows.d[STRYKER]}`, async () => {
  const row = rows.d;
  const N = Number(/\((\d+)\)/.exec(row['progresso gravado'])[1]);
  const g1 = Number(/\((\d+) estáticos\)/.exec(row['interrupção'])[1]);
  const [done2, all2] = /com (\d+) de (\d+)/.exec(row['interrupção']).slice(1).map(Number);
  const aN = N - all2;
  const statics = { [A]: range(1, g1), [B]: range(1, all2) };
  const sc = scene({ a: aN, b: all2 });
  const m1 = mutantsMap(7, { aLines: range(1, aN), bLines: range(1, all2), statics });
  const m2 = mutantsMap(2, { aLines: range(1, aN), bLines: range(1, all2), statics });
  const uni = universeOf(m1);
  const held = await firstRun(sc.root, m1, { key: 'server:2#2', behaviour: { after: done2, hold: true, instrument: A } });
  await interrupt(held, 'SIGTERM');
  assert.equal(entriesOf(sc.root, 1).length, N, 'pass 1 is whole in the progress');
  assert.equal(entriesOf(sc.root, 2).length, g1 + done2, 'group 1 and the judged part of group 2 are in the progress');
  writePlan(sc.root, uni);
  const res = runGate(sc.root, plan({ mutants: m2, tests: TESTS_2 }));
  ended01(res);
  expectAsked(res.calls, uni, 1, []);
  expectAsked(res.calls, uni, 2, uni.filter((m) => m.file === B && m.static).slice(done2).map((m) => m.key));
  expectAsked(res.calls, uni, 3, []);
  expectProgressField(res, row);
  expectFinal(sc.root, uni, { tc: false });
  noProgressFile(sc.root);
});

// Pass 3 and the gap between passes 2 and 3 share the scene: a.ts with N mutants, the first M of them static.
async function staticStop(row, { key, after, survivors, statics, N }) {
  const sc = scene({ a: N });
  const surv = range(1, survivors);
  const o = { aLines: range(1, N), statics: { [A]: range(1, statics) }, survive2: surv };
  const m1 = mutantsMap(7, o);
  const m2 = mutantsMap(2, o);
  const uni = universeOf(m1);
  const held = await firstRun(sc.root, m1, { key, behaviour: { after, hold: true, instrument: A } });
  await interrupt(held, 'SIGTERM');
  assert.equal(entriesOf(sc.root, 1).length, N, 'pass 1 is whole in the progress');
  assert.equal(entriesOf(sc.root, 2).length, statics, 'pass 2 is whole in the progress');
  writePlan(sc.root, uni);
  return { ...sc, uni, plan2: plan({ mutants: m2, tests: TESTS_2 }), survivors: uni.filter((m) => m.static).slice(0, survivors) };
}

test(`${SLUG} AC-12.e: ${rows.e['interrupção']} → ${rows.e[STRYKER]}`, async () => {
  const row = rows.e;
  const N = Number(/passada 1 \((\d+)\)/.exec(row['progresso gravado'])[1]);
  const statics = Number(/passada 2 \((\d+)\)/.exec(row['progresso gravado'])[1]);
  const [done, survivors] = /(\d+) de (\d+) julgados/.exec(row['interrupção']).slice(1).map(Number);
  const s = await staticStop(row, { key: 'server:3#1', after: done, survivors, statics, N });
  assert.equal(entriesOf(s.root, 3).length, done, 'pass 3 has its judged mutants in the progress');
  const res = runGate(s.root, s.plan2);
  ended01(res);
  expectAsked(res.calls, s.uni, 1, []);
  expectAsked(res.calls, s.uni, 2, []);
  expectAsked(res.calls, s.uni, 3, s.survivors.slice(done).map((m) => m.key));
  expectProgressField(res, row);
  expectFinal(s.root, s.uni, { tc: false });
  noProgressFile(s.root);
});

test(`${SLUG} AC-12.l: ${rows.l['interrupção']} → ${rows.l[STRYKER]}`, async () => {
  const row = rows.l;
  const N = Number(/passada 1 \((\d+),/.exec(row['progresso gravado'])[1]);
  const statics = Number(/passada 2 \((\d+)\)/.exec(row['progresso gravado'])[1]);
  const survivors = Number(/(\d+) sobreviventes/.exec(row['progresso gravado'])[1]);
  const s = await staticStop(row, { key: 'server:3#1', after: 0, survivors, statics, N });
  const res = runGate(s.root, s.plan2);
  ended01(res);
  expectAsked(res.calls, s.uni, 1, []);
  expectAsked(res.calls, s.uni, 2, []);
  expectAsked(res.calls, s.uni, 3, s.survivors.map((m) => m.key));
  expectProgressField(res, row);
  expectFinal(s.root, s.uni, { tc: false });
  noProgressFile(s.root);
});

test(`${SLUG} AC-12.q: ${rows.q['interrupção']} → ${rows.q[STRYKER]}`, async () => {
  const row = rows.q;
  const N = Number(/passada 1 \((\d+)\)/.exec(row['progresso gravado'])[1]);
  const g1 = Number(/grupo 1 \((\d+)\)/.exec(row['progresso gravado'])[1]);
  const g2 = 2;
  const aN = N - g2;
  const statics = { [A]: range(1, g1), [B]: range(1, g2) };
  const sc = scene({ a: aN, b: g2 });
  const m1 = mutantsMap(7, { aLines: range(1, aN), bLines: range(1, g2), statics });
  const m2 = mutantsMap(2, { aLines: range(1, aN), bLines: range(1, g2), statics });
  const uni = universeOf(m1);
  const held = await firstRun(sc.root, m1, { key: 'server:2#2', behaviour: { after: 0, hold: true, instrument: A } });
  await interrupt(held, 'SIGKILL');
  assert.ok(instrumented(sc.root), 'fixture: the source is still instrumented after SIGKILL');
  assert.equal(entriesOf(sc.root, 1).length, N, 'pass 1 is whole in the progress');
  assert.equal(entriesOf(sc.root, 2).length, g1, 'group 1 is in the progress');
  writePlan(sc.root, uni);
  const before = progressBytes(sc.root);
  const message = /`(previous gate-mutate run died mid-Stryker[^`]*)`/.exec(row[STRYKER])[1];
  const p2 = plan({ mutants: m2, tests: TESTS_2 });
  const first = runGate(sc.root, p2);
  assert.equal(first.status, 2, `the 1st command exits 2: ${first.stderr.slice(-400)}${first.stdout.slice(0, 400)}`);
  assert.ok(JSON.stringify(first.json?.errors).includes(message), `the 1st command says ${message}: ${JSON.stringify(first.json?.errors)}`);
  assert.equal(first.calls.length, 0, 'the 1st command runs no Stryker');
  assert.equal(progressBytes(sc.root), before, 'the progress is intact after the 1st command');
  const res = runGate(sc.root, p2);
  ended01(res);
  expectAsked(res.calls, uni, 1, []);
  expectAsked(res.calls, uni, 2, uni.filter((m) => m.file === B && m.static).map((m) => m.key));
  expectAsked(res.calls, uni, 3, []);
  expectProgressField(res, row);
  expectFinal(sc.root, uni, { tc: false });
  noProgressFile(sc.root);
});

test(`${SLUG} AC-12.f: ${rows.f['interrupção']} → ${rows.f[STRYKER]}`, async () => {
  const row = rows.f;
  const [N, k] = nums(row['progresso gravado']);
  const sc = scene({ a: N });
  const m1 = mutantsMap(7, { aLines: range(1, N) });
  const m2 = mutantsMap(2, { aLines: range(1, N) });
  const uni = universeOf(m1);
  const died = runGate(sc.root, plan({ mutants: m1, tests: TESTS, pass: { 'server:1#1': { after: k } } }));
  assert.equal(died.status, 2, `the first command dies with exit 2: ${died.stderr.slice(-400)}${died.stdout.slice(0, 300)}`);
  assert.equal(entriesOf(sc.root, 1).length, k, 'the progress survives the exit 2');
  writePlan(sc.root, uni);
  const s = { root: sc.root, uni, judged: new Set(uni.slice(0, k).map((m) => m.key)) };
  checkPass1Resume(runGate(sc.root, plan({ mutants: m2, tests: TESTS_2 })), s, row);
});

test(`${SLUG} AC-12.g: ${rows.g['interrupção']} → ${rows.g[STRYKER]}`, async () => {
  const row = rows.g;
  const [N, k] = nums(row['progresso gravado']);
  const aN = k + 100;
  const bN = N - aN;
  const sc = scene({ a: aN, b: bN });
  const o = { aLines: range(1, aN), bLines: range(1, bN) };
  const m1 = mutantsMap(7, o);
  const m2 = mutantsMap(2, o);
  const uni = universeOf(m1);
  const died = runGate(sc.root, plan({ mutants: m1, tests: TESTS, pass: { 'server:1#1': { after: k, signal: 'SIGKILL' } } }));
  assert.equal(died.status, 76, `the first command dies out of memory (76): ${died.stderr.slice(-400)}${died.stdout.slice(0, 300)}`);
  assert.equal(entriesOf(sc.root, 1).length, k, 'the progress survives the exit 76');
  writePlan(sc.root, uni);
  const judged = new Set(uni.slice(0, k).map((m) => m.key));
  const res = runGate(sc.root, plan({ mutants: m2, tests: TESTS_2, pass: { 'server:1#1': { after: 0, oom: 'stdout' } } }));
  ended01(res);
  const calls = callsOfPass(res.calls, 1);
  const unjudged = uni.filter((m) => !judged.has(m.key)).map((m) => m.key);
  assert.deepEqual(keySet(askedKeys([calls[0]], uni)), keySet(unjudged), 'the first call asks for the mutants without verdict');
  assert.ok(calls.length >= 3, `an out-of-memory call is halved, as today: ${calls.length} calls`);
  const halves = calls.slice(1);
  assert.ok(halves.every((c) => askedKeys([c], uni).size < unjudged.length), 'each half is smaller than the whole');
  assert.deepEqual(keySet(askedKeys(halves, uni)), keySet(unjudged), 'the halves together ask for exactly the mutants without verdict');
  expectProgressField(res, row);
  expectFinal(sc.root, uni, { reused: judged });
  noProgressFile(sc.root);
});

test(`${SLUG} AC-12.h: ${rows.h['interrupção']} → ${rows.h[STRYKER]}`, async () => {
  const row = rows.h;
  const [N, k] = nums(row['progresso gravado']);
  const sc = scene({ a: N });
  const m1 = mutantsMap(7, { aLines: range(1, N) });
  const m2 = mutantsMap(2, { aLines: range(1, N) });
  const uni = universeOf(m1);
  const held = await firstRun(sc.root, m1, { behaviour: { after: k, hold: true, instrument: A } });
  const ended = await preempt(held);
  assert.equal(ended.code, 75, `the preempted run exits 75: ${held.run.err().slice(-400)}`);
  assert.equal(entriesOf(sc.root, 1).length, k, 'the progress survives the exit 75');
  writePlan(sc.root, uni);
  const s = { root: sc.root, uni, judged: new Set(uni.slice(0, k).map((m) => m.key)) };
  checkPass1Resume(runGate(sc.root, plan({ mutants: m2, tests: TESTS_2 })), s, row);
});

test(`${SLUG} AC-12.i: ${rows.i['interrupção']} → ${rows.i[STRYKER]}`, async () => {
  const row = rows.i;
  const sc = scene({ a: 40 });
  const m1 = mutantsMap(7, { aLines: range(1, 40) });
  const m2 = mutantsMap(2, { aLines: range(1, 40) });
  const uni = universeOf(m1);
  const held = await firstRun(sc.root, m1, { behaviour: { after: 0, hold: true, instrument: A } });
  await interrupt(held, 'SIGTERM');
  assert.ok(callsOf(sc.root).length > 0 && callsOf(sc.root).every((c) => c.progress), 'the stopped run gave Stryker the progress file (GATE_MUTATE_PROGRESS)');
  const res = runGate(sc.root, plan({ mutants: m2, tests: TESTS_2 }));
  ended01(res);
  assert.match(row[STRYKER], /a janela inteira/);
  assert.deepEqual(keySet(askedKeys(callsOfPass(res.calls, 1), uni)), keySet(uni.map((m) => m.key)), 'the whole window runs');
  expectProgressField(res, row);
  expectFinal(sc.root, uni, { reused: new Set() });
  noProgressFile(sc.root);
});

test(`${SLUG} AC-12.j: ${rows.j['interrupção']} → ${rows.j[STRYKER]}`, () => {
  const row = rows.j;
  const sc = scene({ a: 20 });
  const m1 = mutantsMap(7, { aLines: range(1, 20), over: { 5: { p1: survived(7) } } });
  const first = runGate(sc.root, plan({ mutants: m1, tests: TESTS }));
  assert.equal(first.status, 1, `the first command ends with exit 1: ${first.stderr.slice(-400)}${first.stdout.slice(0, 300)}`);
  assert.ok(first.calls.length > 0 && first.calls.every((c) => c.progress), 'the run gave Stryker the progress file (GATE_MUTATE_PROGRESS)');
  assert.ok(!existsSync(progressPath(sc.root)), 'the progress file is deleted at exit 1');
  const res = runGate(sc.root, plan({ mutants: mutantsMap(2, { aLines: range(1, 20), over: { 5: { p1: survived(2) } } }), tests: TESTS_2 }));
  assert.ok(res.json, `the next command prints JSON: ${res.stderr.slice(-400)}`);
  expectProgressField(res, row);
  assert.ok(!existsSync(progressPath(sc.root)), 'no progress file is left');
});

test(`${SLUG} AC-12.k: ${rows.k['interrupção']} → ${rows.k[STRYKER]}`, async () => {
  const row = rows.k;
  const s = await pass1Stop(row, { how: 'SIGTERM' });
  const before = progressBytes(s.root);
  const res = runGate(s.root, s.plan2, { args: ['--pending', '--dry-run'] });
  assert.ok(res.json, `the dry run prints JSON: ${res.stderr.slice(-400)}`);
  assert.equal(res.calls.length, 0, 'a dry run runs no Stryker');
  expectProgressField(res, row);
  assert.equal(progressBytes(s.root), before, 'the progress is intact');
});

test(`${SLUG} AC-12.m: ${rows.m['interrupção']} → ${rows.m[STRYKER]}`, async () => {
  const row = rows.m;
  const [N] = nums(row['progresso gravado']);
  const sc = scene({ a: N });
  const m1 = mutantsMap(7, { aLines: range(1, N) });
  const m2 = mutantsMap(2, { aLines: range(1, N) });
  const uni = universeOf(m1);
  const held = await firstRun(sc.root, m1, { behaviour: { after: N, hold: true, instrument: A } });
  await interrupt(held, 'SIGTERM');
  assert.equal(entriesOf(sc.root, 1).length, N, 'every verdict is in the progress');
  writePlan(sc.root, uni);
  const res = runGate(sc.root, plan({ mutants: m2, tests: TESTS_2 }));
  ended01(res);
  assert.equal(res.calls.length, 0, `nothing is judged again, no Stryker (never an empty --mutate): ${JSON.stringify(res.calls.map((c) => c.args))}`);
  expectProgressField(res, row);
  expectFinal(sc.root, uni, { reused: new Set(uni.map((m) => m.key)) });
  noProgressFile(sc.root);
});

test(`${SLUG} AC-12.n: ${rows.n['interrupção']} → ${rows.n[STRYKER]}`, async () => {
  const row = rows.n;
  const s = await pass1Stop(row, { how: 'SIGTERM', ghost: true });
  const ghost = s.uni[0].key;
  editEntries(s.root, (entries) => entries.map((e) => (e.key === ghost ? { ...e, status: 'Survived', testsCompleted: 0, killedBy: [], coveredBy: [] } : e)));
  const res = runGate(s.root, s.plan2);
  checkPass1Resume(res, s, row, { rejudged: [ghost] });
});

test(`${SLUG} AC-12.o: ${rows.o['interrupção']} → ${rows.o[STRYKER]}`, async () => {
  const row = rows.o;
  // The cell names the plan size (`plano N`) and the verdicts on disk (`K vereditos`); the "2" of the duplicated
  // key are 2 of those K, not the count of verdicts.
  const N = Number(/plano (\d+)/.exec(row['progresso gravado'])[1]);
  const k = Number(/(\d+) vereditos/.exec(row['progresso gravado'])[1]);
  const lines = [1, 1, ...range(2, N - 1)];
  const s = await pass1Stop(row, { how: 'SIGTERM', aLines: lines, dup: true, counts: [N, k] });
  assert.equal(s.judged.size, k - 1, 'fixture: the K judged mutants hold the 2 of the duplicated key');
  const dupKey = s.uni[0].key;
  assert.equal(s.uni[1].key, dupKey, 'fixture: the 2 first mutants have the same key');
  editEntries(s.root, (entries) => {
    const first = entries.find((e) => e.key === dupKey);
    return entries.some((e) => e !== first && e.key === dupKey) ? entries : [...entries, { ...first }];
  });
  const res = runGate(s.root, s.plan2);
  checkPass1Resume(res, s, row, { rejudged: [dupKey] });
});

test(`${SLUG} AC-12.p: ${rows.p['interrupção']} → ${rows.p[STRYKER]}`, async () => {
  const row = rows.p;
  const s = await pass1Stop(row, { how: 'SIGTERM' });
  const res = runGate(s.root, s.plan2);
  checkPass1Resume(res, s, row);
  const name = nameIn(row[STRYKER]);
  const [file, testName] = name.split(' › ');
  const rep = mutationJson(s.root);
  const id = rep.testFiles[file].tests.find((t) => t.name === testName).id;
  const first = rep.files[A].mutants.find((m) => m.location.start.line === 1);
  assert.deepEqual(first.killedBy, [id], 'the reused mutant is killed by the id of the test in the report of now');
});

test(`${SLUG} AC-12.r: ${rows.r['interrupção']} → ${rows.r[RESUMED]}`, () => {
  const row = rows.r;
  const [N] = nums(row['progresso gravado']);
  const sc = scene({ a: N });
  const tracer = writeTracer();
  const res = runGate(sc.root, plan({ mutants: mutantsMap(7, { aLines: range(1, N) }), tests: TESTS }), {
    env: { NODE_OPTIONS: `--require ${tracer.file}`, TRACE_LOG: tracer.log },
  });
  assert.equal(res.status, 0, `the run ends with exit 0: ${res.stderr.slice(-400)}${res.stdout.slice(0, 300)}`);
  const ops = traceOps(tracer.log);
  const at = (suffix, op) => ops.map((o, i) => (o.path.endsWith(suffix) && (op === undefined || o.op === op) ? i : -1)).filter((i) => i >= 0);
  const report = at('reports/mutation/mutation.json', 'write');
  const mark = at('/server/reports/mutation/gate-carry.json', 'write');
  const gone = at('/.claude/state/mutate-progress.json', 'remove');
  assert.ok(report.length > 0 && mark.length > 0, `fixture: the report and the carry mark are written (${ops.length} ops, report ${report.length}, mark ${mark.length}, e.g. ${JSON.stringify(ops.filter((o) => /reports|state/.test(o.path)).slice(-6))})`);
  assert.ok(gone.length > 0, 'the progress file is deleted');
  const lastReport = Math.max(...report);
  const lastMark = Math.max(...mark);
  const removed = Math.min(...gone);
  assert.ok(lastReport < lastMark, `mutation.json is written before the carry mark (${lastReport} < ${lastMark})`);
  assert.ok(lastMark < removed, `the carry mark is written before the progress is deleted (${lastMark} < ${removed})`);
  assert.equal(at('/.claude/state/mutate-progress.json').filter((i) => i > removed).length, 0, 'nothing touches the progress after it is deleted');
  assert.ok(!existsSync(join(sc.root, '.claude/state/mutate-progress.json')), 'the file is gone at the end');
  assert.match(row[RESUMED], /mutation\.json.*marca do carry.*progresso apagado/);
});

test(`${SLUG} AC-12: mergeProgress takes the entry of the highest pass of a mutant, whatever the order of the entries`, async () => {
  const { mergeProgress } = await import('./gate-mutate.mjs');
  const at = (pass, status) => ({
    key: 'k',
    pkg: 'server',
    file: 'src/a.ts',
    location: { start: { line: 1, column: 1 }, end: { line: 1, column: 5 } },
    mutatorName: 'ConditionalExpression',
    replacement: 'true',
    status,
    statusReason: null,
    static: false,
    testsCompleted: 1,
    killedBy: status === 'Killed' ? ['src/a.spec.ts › tag'] : [],
    coveredBy: ['src/a.spec.ts › tag'],
    duration: 1,
    pass,
  });
  const entries = [at(1, 'Survived'), at(2, 'NoCoverage'), at(3, 'Killed')];
  const orders = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];
  for (const order of orders) {
    const merged = mergeProgress({ report: null, progress: { entries: order.map((i) => entries[i]) } });
    const mutants = Object.values(merged.files).flatMap((f) => f.mutants);
    assert.equal(mutants.length, 1, `one mutant for the three entries, order ${order}`);
    assert.equal(mutants[0].status, 'Killed', `the pass-3 verdict wins, order ${order}`);
  }
});
