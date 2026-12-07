// Fix test-redundancy-reduce, gate round 1 — regression tests for the test ids
// of a merged Stryker report (AC-27, R-4). Stryker numbers test ids per run
// ("0", "1", …): the OOM split merges chunk reports, and the incremental run
// carries mutants of a previous run, so an id only means a test inside its own
// run. The merged report must give each test (file › name) one id, listed
// once, and every killedBy/coveredBy must go through its own run's id map.
// The split scenarios spawn the real gate-mutate with the fake Stryker of
// gate-mutate-split-kit.mjs, whose reports number test ids per run.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-split-unique.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

import { splitRepo, runSplit, show, mutationJson, cleanupAll } from './gate-mutate-split-kit.mjs';
import { uniqueKillFacts } from './gate-mechanic.mjs';
// A namespace import: the split runs below fail on their result, not on a
// missing export, when gate-mutate has no chunk merge of its own.
import * as gateMutate from './gate-mutate.mjs';
import { killSets } from './test-dedupe.mjs';

after(cleanupAll);

const loc = (line) => ({ start: { line, column: 1 }, end: { line, column: 5 } });
const mutant = (id, line, killedBy) => ({
  id,
  mutatorName: 'ConditionalExpression',
  replacement: 'true',
  status: 'Killed',
  testsCompleted: killedBy.length,
  killedBy,
  coveredBy: killedBy,
  location: loc(line),
});

// One Stryker run: the tests, in run order, get ids "0", "1", … of their own.
function strykerReport(files, testsByFile) {
  const testFiles = {};
  const idOf = {};
  let n = 0;
  for (const [file, names] of testsByFile) {
    testFiles[file] = {
      source: '',
      tests: names.map((name) => {
        idOf[name] = String(n);
        return { id: String(n++), name };
      }),
    };
  }
  const out = { schemaVersion: '1.0', thresholds: { high: 80, low: 60 }, files: {}, testFiles };
  for (const [file, mutants] of Object.entries(files)) {
    out.files[file] = {
      language: 'typescript',
      source: '',
      mutants: mutants.map(([id, line, killers]) => mutant(id, line, killers.map((k) => idOf[k]))),
    };
  }
  return out;
}

// The tests that kill each mutant, by name, through the report's own ids.
function killersByMutant(report) {
  const name = new Map();
  for (const [file, data] of Object.entries(report.testFiles ?? {})) for (const t of data.tests) name.set(t.id, `${file} › ${t.name}`);
  const out = {};
  for (const [file, data] of Object.entries(report.files ?? {})) {
    for (const m of data.mutants) out[`${file}:${m.location.start.line}`] = (m.killedBy ?? []).map((id) => name.get(id) ?? `?${id}`).sort();
  }
  return out;
}

const FILES = [{ rel: 'src/a.ts' }, { rel: 'src/b.ts' }];
const BASE = { 'server/src/a.spec.ts': "it('a old', () => {});\n", 'server/src/b.spec.ts': "it('b old', () => {});\n" };
const CHANGED = ['server/src/a.ts', 'server/src/b.ts', 'server/src/a.spec.ts', 'server/src/b.spec.ts'];
const OOM = { oom: 'stdout' };

function gate(change, plan) {
  const { root } = splitRepo(FILES, { base: BASE, change });
  // Uncapped on purpose: the redundancy verdict only exists on a full report;
  // a line-capped run marks the report "not comparable (line cap)" instead.
  const res = runSplit(root, plan, { env: { GATE_MUTATE_PER_LINE: 'off' } });
  const lines = uniqueKillFacts(root, [...CHANGED, ...Object.keys(change)], 'x');
  return { root, res, lines };
}

// Scenario 1: b.spec.ts gains `b new`, which kills only what `b old` kills, on
// a perms file (the kit's sources read accountId): AC-28's FAIL (perms) line.
const change1 = {
  'server/src/a.spec.ts': "it('a old', () => {});\nit('a new', () => {});\n",
  'server/src/b.spec.ts': "it('b old', () => {});\nit('b new', () => {});\n",
};
const A1 = { 'src/a.ts': [['0', 1, ['a old']], ['1', 2, ['a new']]] };
const B1 = { 'src/b.ts': [['0', 1, ['b old', 'b new']]] };
const chunkA1 = strykerReport(A1, [['src/a.spec.ts', ['a old', 'a new']]]);
const chunkB1 = strykerReport(B1, [['src/b.spec.ts', ['b old', 'b new']]]);
const whole1 = strykerReport({ ...A1, ...B1 }, [
  ['src/a.spec.ts', ['a old', 'a new']],
  ['src/b.spec.ts', ['b old', 'b new']],
]);
const RED_B = /redundant test — FAIL \(perms\): b new/;

test('test-redundancy-reduce AC-27 (control): the unsplit run flags the redundant `b new` on a perms file', () => {
  const { res, lines } = gate(change1, { by: { 'src/a.ts,src/b.ts': { raw: JSON.stringify(whole1) } } });
  assert.equal(res.json?.split, undefined, show(res));
  assert.ok(lines.some((l) => RED_B.test(l)), JSON.stringify(lines));
});

test('test-redundancy-reduce AC-27: the split run (OOM on the whole package) keeps every chunk test and still flags the redundant `b new`', () => {
  const { root, res, lines } = gate(change1, {
    by: { 'src/a.ts,src/b.ts': OOM, 'src/a.ts': { raw: JSON.stringify(chunkA1) }, 'src/b.ts': { raw: JSON.stringify(chunkB1) } },
  });
  assert.ok(res.json?.split, `split path taken: ${show(res)}`);
  const rep = mutationJson(root);
  assert.deepEqual(Object.keys(rep.testFiles).sort(), ['src/a.spec.ts', 'src/b.spec.ts'], 'tests of every clean chunk');
  assert.doesNotThrow(() => killSets(rep), 'one id per test, every cited id listed');
  assert.ok(lines.some((l) => RED_B.test(l)), `false pass, lines: ${JSON.stringify(lines)}`);
});

// Scenario 2: a new shared spec ab.spec.ts runs in both chunks; `ab new` alone
// kills b:2, so it is useful (no redundant line).
const change2 = { 'server/src/ab.spec.ts': "import { a } from './a';\nimport { b } from './b';\nit('ab new', () => {});\n" };
const A2 = { 'src/a.ts': [['0', 1, ['a old', 'ab new']]] };
const B2 = { 'src/b.ts': [['0', 1, ['b old', 'ab new']], ['1', 2, ['ab new']]] };
const chunkA2 = strykerReport(A2, [['src/a.spec.ts', ['a old']], ['src/ab.spec.ts', ['ab new']]]);
const chunkB2 = strykerReport(B2, [['src/ab.spec.ts', ['ab new']], ['src/b.spec.ts', ['b old']]]);
const whole2 = strykerReport({ ...A2, ...B2 }, [
  ['src/a.spec.ts', ['a old']],
  ['src/ab.spec.ts', ['ab new']],
  ['src/b.spec.ts', ['b old']],
]);
const RED_AB = /redundante.*ab new/;

test('test-redundancy-reduce AC-27 (control): the unsplit run does not call the useful `ab new` redundant', () => {
  const { lines } = gate(change2, { by: { 'src/a.ts,src/b.ts': { raw: JSON.stringify(whole2) } } });
  assert.ok(!lines.some((l) => RED_AB.test(l)), JSON.stringify(lines));
});

test('test-redundancy-reduce AC-27: the split run does not call the useful `ab new` redundant (a test in two chunks is listed once)', () => {
  const { root, res, lines } = gate(change2, {
    by: { 'src/a.ts,src/b.ts': OOM, 'src/a.ts': { raw: JSON.stringify(chunkA2) }, 'src/b.ts': { raw: JSON.stringify(chunkB2) } },
  });
  assert.ok(res.json?.split, `split path taken: ${show(res)}`);
  const rep = mutationJson(root);
  assert.equal(rep.testFiles['src/ab.spec.ts'].tests.length, 1, 'ab new listed once');
  assert.ok(!lines.some((l) => RED_AB.test(l)), `false FAIL, lines: ${JSON.stringify(lines)}`);
});

test('test-redundancy-reduce AC-27: mergeChunkReports maps each chunk mutant through its own chunk ids', () => {
  assert.equal(typeof gateMutate.mergeChunkReports, 'function', 'gate-mutate exports mergeChunkReports');
  const { mergeChunkReports } = gateMutate;
  const merged = mergeChunkReports([chunkA2, chunkB2]);
  assert.deepEqual(killersByMutant(merged), {
    'src/a.ts:1': ['src/a.spec.ts › a old', 'src/ab.spec.ts › ab new'],
    'src/b.ts:1': ['src/ab.spec.ts › ab new', 'src/b.spec.ts › b old'],
    'src/b.ts:2': ['src/ab.spec.ts › ab new'],
  });
  const ids = Object.values(merged.testFiles).flatMap((d) => d.tests.map((t) => t.id));
  assert.equal(new Set(ids).size, ids.length, 'one id per test');
  assert.equal(ids.length, 3, 'each test listed once');
  assert.equal(merged.schemaVersion, '1.0');
  assert.equal(mergeChunkReports([]), null);
});

test('test-redundancy-reduce AC-27: mergeCarriedReport maps a carried mutant from the previous run ids to the current ones', () => {
  // previous run: "0" = b old, "1" = b new; current run: "0" = a new, "1" = b old.
  const previous = strykerReport({ 'src/b.ts': [['0', 1, ['b new']], ['1', 2, ['b old']]] }, [['src/b.spec.ts', ['b old', 'b new']]]);
  const current = strykerReport({ 'src/a.ts': [['0', 1, ['a new']]] }, [
    ['src/a.spec.ts', ['a new']],
    ['src/b.spec.ts', ['b old']],
  ]);
  const { mergeCarriedReport } = gateMutate;
  const got = mergeCarriedReport({ previous, current, headers: {}, window: ['src/a.ts:1-1', 'src/b.ts:1-2'] });
  assert.deepEqual(killersByMutant(got), {
    'src/a.ts:1': ['src/a.spec.ts › a new'],
    'src/b.ts:1': ['src/b.spec.ts › b new'],
    'src/b.ts:2': ['src/b.spec.ts › b old'],
  });
  assert.doesNotThrow(() => killSets(got), 'one id per test, every cited id listed');
});
