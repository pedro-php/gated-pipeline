// premutate-server-rapido: fixes found by the preflight review.
//   AC-11.j  the gate-mutate output carries the note `progress write failed: <code>`
//   AC-12.o  the reporter keeps a key that appears twice in the plan, so gate-mutate never reuses it
//   AC-18    a resume with nothing left to judge marks a hybrid from the entry (pass + coveredBy) against the guard
//   AC-5.j   a pass-2 phantom of a group with strictly smaller guards is not retried: it goes to pass 3
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-preflight-fixes.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SLUG, mut, plan, runStatic, reportMutants, cleanupAll, show, callsOf, passCalls, colRanges } from './gate-mutate-static-kit.mjs';
import { outRepo, runAgain } from './gate-mutate-out-kit.mjs';
import { strykerPlugins, mutantIdentity } from './stryker-progress-reporter.mjs';

const temps = [];
after(() => {
  cleanupAll();
  temps.forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const A_TAG = 'src/a.spec.ts › tag';
const B_NEG = 'src/b.spec.ts › neg';
const TESTS = { 'src/a.spec.ts': ['tag'], 'src/b.spec.ts': ['neg'] };
const FILES = [{ rel: 'src/a.ts', lines: 6 }, { rel: 'src/b.ts' }];

test(`${SLUG} AC-11.j: a failed progress write shows as a note in the gate-mutate output`, () => {
  const { root } = outRepo(FILES);
  const mutants = { 'src/a.ts': [mut({ line: 1, kills: [A_TAG] })] };
  const res = runStatic(root, plan({ mutants, tests: TESTS, pass: { 1: { stderr: 'progress write failed: ENOSPC' } } }));
  assert.ok(res.json, show(res));
  assert.equal(res.json.notes.filter((n) => n === 'progress write failed: ENOSPC').length, 1, JSON.stringify(res.json.notes));
});

test(`${SLUG} AC-12.o: the reporter writes a key that appears twice in the plan twice`, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gp-fix-'));
  temps.push(dir);
  const file = join(dir, 'mutate-progress.json');
  const saved = process.env.GATE_MUTATE_PROGRESS;
  process.env.GATE_MUTATE_PROGRESS = file;
  try {
    const Reporter = strykerPlugins.find((p) => p.name === 'gate-progress').injectableClass;
    const logger = { warn() {}, debug() {}, info() {}, error() {}, trace() {} };
    const mutant = { fileName: 'src/a.ts', mutatorName: 'M', replacement: 'x', location: { start: { line: 1, column: 1 }, end: { line: 1, column: 5 } } };
    const other = { ...mutant, replacement: 'y' };
    new Reporter(logger).onMutationTestingPlanReady({ mutantPlans: [{ mutant }, { mutant: { ...mutant } }, { mutant: other }] });
    const [keys] = Object.values(JSON.parse(readFileSync(file, 'utf8')).plan);
    assert.deepEqual(keys, [mutantIdentity(mutant), mutantIdentity(mutant), mutantIdentity(other)]);
  } finally {
    if (saved === undefined) delete process.env.GATE_MUTATE_PROGRESS;
    else process.env.GATE_MUTATE_PROGRESS = saved;
  }
});

test(`${SLUG} AC-18 resume with nothing left: a hybrid killed in pass 1 whose coveredBy lacks a guard test is marked`, () => {
  const { root } = outRepo(FILES);
  const mutants = {
    'src/a.ts': [mut({ line: 1, static: true, hybrid: true, p1: { status: 'Killed', testsCompleted: 1, killedBy: [A_TAG], coveredBy: [A_TAG] } })],
  };
  // The fake reports only a.spec.ts tests, while the pass-1 guard holds a.spec.ts and b.spec.ts: the
  // rebuilt report lists only the entry's test, so only the guard (not "a test is missing") can mark.
  const only = { 'src/a.spec.ts': ['tag'] };
  const first = runStatic(root, plan({ mutants, tests: only, pass: { 1: { exit: 1 } } }));
  assert.equal(first.status, 2, show(first));
  const before = callsOf(root).length;
  const res = runAgain(root, plan({ mutants, tests: only }));
  assert.equal(res.status, 0, show(res));
  assert.equal(callsOf(root).length, before, 'nothing left to judge: Stryker is not called again');
  const m = reportMutants(root).find((x) => x.file === 'src/a.ts' && x.location.start.line === 1);
  assert.equal(m?.partialKilledBy, true, JSON.stringify(m));
});

test(`${SLUG} AC-5.j: a pass-2 phantom with smaller own guards is not retried; pass 3 judges it and the phantom is exit 2`, () => {
  const { root } = outRepo(FILES);
  const phantom = { status: 'Survived', testsCompleted: 0 };
  const mutants = { 'src/a.ts': [mut({ line: 1, static: true, p2: phantom, p3: phantom })] };
  const res = runStatic(root, plan({ mutants, tests: TESTS }));
  assert.equal(res.status, 2, show(res));
  assert.equal(res.json.phantoms.length, 1, show(res));
  const calls = callsOf(root);
  assert.equal(calls.filter((c) => c.retry && colRanges(c).length).length, 0, 'no phantom retry of the static');
  assert.ok(passCalls(calls, 3).length >= 1, 'pass 3 ran');
});
