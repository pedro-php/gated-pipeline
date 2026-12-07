// Feature: published-summary-decision — the computed merge decision.
// The verdict on the page must come from facts only; these tests pin every
// rule of AC-5/AC-6 on a hand-built facts object, one signal at a time.
// Run: node --test .claude/hooks/summary-decision.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide } from './summary-facts.mjs';

// All-green facts: every rule below flips exactly one field of this.
function green(over = {}) {
  const f = {
    type: 'feature',
    gate: { verdict: 'PASS', rows: [] },
    acEvidence: [{ id: 'AC-1', text: 'something', tests: [{ file: 'a.spec.ts', line: 3, name: 'AC-1: something' }], verified: true }],
    integrity: { weakenedTests: [], focusSkips: [], mutation: null, escapes: { specPageWaived: null } },
    risk: { tags: [], migrations: [] },
    e2e: 'spec created in e2e/tests/x.spec.ts',
    visual: { frontendTouched: false, candidates: [] },
    prose: { visual: { images: [], declared: null }, notTested: [] },
    missing: [],
  };
  return over(f) ?? f;
}
const withF = (fn) => green((f) => (fn(f), f));

test('AC-5 AC-6: all-green facts give MERGE and the action is to merge', () => {
  const d = decide(green(() => {}));
  assert.equal(d.verdict, 'MERGE');
  assert.deepEqual(d.conditions, []);
  assert.match(d.action, /merge/i);
});

test('AC-5: missing or FAIL gate verdict gives DO NOT MERGE', () => {
  assert.equal(decide(withF((f) => (f.gate.verdict = null))).verdict, 'DO NOT MERGE');
  assert.equal(decide(withF((f) => (f.gate.verdict = 'FAIL'))).verdict, 'DO NOT MERGE');
});

test('AC-5: a verdict that is neither PASS nor ROUND CAP is not a pass', () => {
  const d = decide(withF((f) => (f.gate.verdict = '_(pending)_')));
  assert.equal(d.verdict, 'DO NOT MERGE');
  assert.ok(d.reasons.some((r) => /pending/.test(r)));
  assert.equal(decide(withF((f) => (f.gate.verdict = 'PASS (validator)'))).verdict, 'MERGE');
});

test('AC-5 (F2): a PASS that tells its FAIL history is still a PASS', () => {
  const d = decide(withF((f) => (f.gate.verdict = 'PASS in round 3 of 3 (round 1 FAIL with 13 findings)')));
  assert.equal(d.verdict, 'MERGE');
  assert.equal(decide(withF((f) => (f.gate.verdict = 'ROUND CAP REACHED (round 3 FAIL)'))).verdict, 'MERGE WITH CONDITIONS');
});

test('AC-5: an AC without a test gives DO NOT MERGE and names the AC', () => {
  const d = decide(
    withF((f) => f.acEvidence.push({ id: 'AC-2', text: 'another', tests: [], verified: false }))
  );
  assert.equal(d.verdict, 'DO NOT MERGE');
  assert.ok(d.reasons.some((r) => /AC-2/.test(r)), JSON.stringify(d.reasons));
  assert.ok(d.action.length > 0);
});

test('AC-5: a deferred [blocker] row gives DO NOT MERGE; a deferred [major] only a condition', () => {
  const blocker = decide(
    withF((f) => f.gate.rows.push({ round: 3, finding: '[blocker] a.ts:1 — loses data', lens: 'adversarial', category: 'A', redTest: '—', result: 'deferred' }))
  );
  assert.equal(blocker.verdict, 'DO NOT MERGE');
  const major = decide(
    withF((f) => f.gate.rows.push({ round: 3, finding: '[major] a.ts:1 — text', lens: 'adversarial', category: 'A', redTest: '—', result: 'deferred' }))
  );
  assert.equal(major.verdict, 'MERGE WITH CONDITIONS');
  // A fixed blocker is history, not a blocker.
  const fixed = decide(
    withF((f) => f.gate.rows.push({ round: 1, finding: '[blocker] a.ts:1 — x', lens: 'adversarial', category: 'A', redTest: 't', result: 'CONFIRMED' }))
  );
  assert.equal(fixed.verdict, 'MERGE');
});

test('AC-5: an added .only gives DO NOT MERGE; an added skip is a condition', () => {
  const only = decide(withF((f) => f.integrity.focusSkips.push({ file: 'a.spec.ts', line: 4, kind: 'only', text: 'it.only(' })));
  assert.equal(only.verdict, 'DO NOT MERGE');
  const skip = decide(withF((f) => f.integrity.focusSkips.push({ file: 'a.spec.ts', line: 4, kind: 'skip', text: 'it.skip(' })));
  assert.equal(skip.verdict, 'MERGE WITH CONDITIONS');
});

test('AC-5: ROUND CAP REACHED never yields a plain MERGE', () => {
  const d = decide(withF((f) => (f.gate.verdict = 'ROUND CAP REACHED')));
  assert.equal(d.verdict, 'MERGE WITH CONDITIONS');
  assert.ok(d.conditions.some((c) => /cap|ROUND CAP/i.test(c)));
});

test('AC-5 AC-6: a migration is a condition and the action names it; irreversible adds another', () => {
  const path = 'server/prisma/migrations/2026_x/migration.sql';
  const rev = decide(withF((f) => f.risk.migrations.push({ path, irreversible: false, statements: [] })));
  assert.equal(rev.verdict, 'MERGE WITH CONDITIONS');
  assert.match(rev.action, /2026_x/);
  const irr = decide(
    withF((f) => f.risk.migrations.push({ path, irreversible: true, statements: ['ALTER TYPE "t" ADD VALUE \'b\''] }))
  );
  assert.ok(irr.conditions.length > rev.conditions.length, 'irreversibility is its own condition');
  assert.ok(irr.conditions.some((c) => /irrevers/i.test(c)));
});

test('AC-5: a feature without e2e is a condition; a fix is not held to it', () => {
  assert.equal(decide(withF((f) => (f.e2e = 'NO — reason'))).verdict, 'MERGE WITH CONDITIONS');
  assert.equal(decide(withF((f) => (f.e2e = null))).verdict, 'MERGE WITH CONDITIONS');
  assert.equal(decide(withF((f) => ((f.type = 'fix'), (f.e2e = null)))).verdict, 'MERGE');
});

test('AC-5: an unjustified surviving mutant is a condition; a justified one is not', () => {
  const report = (justified) => ({
    server: { killed: 3, survived: 1, noCoverage: 0, timeout: 0, scoreCovered: 0.75, scoreTotal: 0.75, reportDate: '2026-09-21', survivors: [{ file: 'server/src/a.ts', line: 9, mutator: 'EqualityOperator', replacement: '<=', justified }] },
  });
  assert.equal(decide(withF((f) => (f.integrity.mutation = report(false)))).verdict, 'MERGE WITH CONDITIONS');
  assert.equal(decide(withF((f) => (f.integrity.mutation = report(true)))).verdict, 'MERGE');
});

test('AC-5: a spec-page escape, missing visual proof, not-tested items and gaps are conditions', () => {
  assert.equal(decide(withF((f) => (f.integrity.escapes.specPageWaived = 'short spec'))).verdict, 'MERGE WITH CONDITIONS');
  assert.equal(decide(withF((f) => (f.visual.frontendTouched = true))).verdict, 'MERGE WITH CONDITIONS');
  assert.equal(
    decide(withF((f) => ((f.visual.frontendTouched = true), f.prose.visual.images.push({ caption: 'screen', url: 'https://x/y.png' })))).verdict,
    'MERGE'
  );
  assert.equal(decide(withF((f) => f.prose.notTested.push('live third-party API'))).verdict, 'MERGE WITH CONDITIONS');
  assert.equal(decide(withF((f) => f.missing.push('no gate verdict'))).verdict, 'MERGE WITH CONDITIONS');
});

test('AC-5: DO NOT MERGE wins over every condition', () => {
  const d = decide(
    withF((f) => {
      f.gate.verdict = 'ROUND CAP REACHED';
      f.risk.migrations.push({ path: 'm.sql', irreversible: true, statements: [] });
      f.acEvidence[0].verified = false;
      f.acEvidence[0].tests = [];
    })
  );
  assert.equal(d.verdict, 'DO NOT MERGE');
});
