// Feature: resumo-publicado-decisao — the computed merge decision.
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
    acEvidence: [{ id: 'AC-1', text: 'algo', tests: [{ file: 'a.spec.ts', line: 3, name: 'AC-1: algo' }], verified: true }],
    integrity: { weakenedTests: [], focusSkips: [], mutation: null, escapes: { specPageWaived: null } },
    risk: { tags: [], migrations: [] },
    e2e: 'spec criado em e2e/tests/x.spec.ts',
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
  assert.match(d.action, /mergear/i);
});

test('AC-5: missing or FAIL gate verdict gives NÃO MERGEAR', () => {
  assert.equal(decide(withF((f) => (f.gate.verdict = null))).verdict, 'NÃO MERGEAR');
  assert.equal(decide(withF((f) => (f.gate.verdict = 'FAIL'))).verdict, 'NÃO MERGEAR');
});

test('AC-5: a verdict that is neither PASS nor ROUND CAP is not a pass', () => {
  const d = decide(withF((f) => (f.gate.verdict = '_(pendente)_')));
  assert.equal(d.verdict, 'NÃO MERGEAR');
  assert.ok(d.reasons.some((r) => /pendente/.test(r)));
  assert.equal(decide(withF((f) => (f.gate.verdict = 'PASS (validator)'))).verdict, 'MERGE');
});

test('AC-5 (F2): a PASS that tells its FAIL history is still a PASS', () => {
  const d = decide(withF((f) => (f.gate.verdict = 'PASS na rodada 3 de 3 (rodada 1 FAIL com 13 achados)')));
  assert.equal(d.verdict, 'MERGE');
  assert.equal(decide(withF((f) => (f.gate.verdict = 'ROUND CAP REACHED (rodada 3 FAIL)'))).verdict, 'MERGE COM CONDIÇÕES');
});

test('AC-5: an AC without a test gives NÃO MERGEAR and names the AC', () => {
  const d = decide(
    withF((f) => f.acEvidence.push({ id: 'AC-2', text: 'outra', tests: [], verified: false }))
  );
  assert.equal(d.verdict, 'NÃO MERGEAR');
  assert.ok(d.reasons.some((r) => /AC-2/.test(r)), JSON.stringify(d.reasons));
  assert.ok(d.action.length > 0);
});

test('AC-5: a deferred [blocker] row gives NÃO MERGEAR; a deferred [major] only a condition', () => {
  const blocker = decide(
    withF((f) => f.gate.rows.push({ rodada: 3, achado: '[blocker] a.ts:1 — perde dado', lente: 'adversarial', categoria: 'A', testeRed: '—', resultado: 'adiado' }))
  );
  assert.equal(blocker.verdict, 'NÃO MERGEAR');
  const major = decide(
    withF((f) => f.gate.rows.push({ rodada: 3, achado: '[major] a.ts:1 — texto', lente: 'adversarial', categoria: 'A', testeRed: '—', resultado: 'adiado' }))
  );
  assert.equal(major.verdict, 'MERGE COM CONDIÇÕES');
  // A fixed blocker is history, not a blocker.
  const fixed = decide(
    withF((f) => f.gate.rows.push({ rodada: 1, achado: '[blocker] a.ts:1 — x', lente: 'adversarial', categoria: 'A', testeRed: 't', resultado: 'CONFIRMED' }))
  );
  assert.equal(fixed.verdict, 'MERGE');
});

test('AC-5: an added .only gives NÃO MERGEAR; an added skip is a condition', () => {
  const only = decide(withF((f) => f.integrity.focusSkips.push({ file: 'a.spec.ts', line: 4, kind: 'only', text: 'it.only(' })));
  assert.equal(only.verdict, 'NÃO MERGEAR');
  const skip = decide(withF((f) => f.integrity.focusSkips.push({ file: 'a.spec.ts', line: 4, kind: 'skip', text: 'it.skip(' })));
  assert.equal(skip.verdict, 'MERGE COM CONDIÇÕES');
});

test('AC-5: ROUND CAP REACHED never yields a plain MERGE', () => {
  const d = decide(withF((f) => (f.gate.verdict = 'ROUND CAP REACHED')));
  assert.equal(d.verdict, 'MERGE COM CONDIÇÕES');
  assert.ok(d.conditions.some((c) => /teto|ROUND CAP/i.test(c)));
});

test('AC-5 AC-6: a migration is a condition and the action names it; irreversible adds another', () => {
  const path = 'server/prisma/migrations/2026_x/migration.sql';
  const rev = decide(withF((f) => f.risk.migrations.push({ path, irreversible: false, statements: [] })));
  assert.equal(rev.verdict, 'MERGE COM CONDIÇÕES');
  assert.match(rev.action, /2026_x/);
  const irr = decide(
    withF((f) => f.risk.migrations.push({ path, irreversible: true, statements: ['ALTER TYPE "t" ADD VALUE \'b\''] }))
  );
  assert.ok(irr.conditions.length > rev.conditions.length, 'irreversibility is its own condition');
  assert.ok(irr.conditions.some((c) => /irrevers/i.test(c)));
});

test('AC-5: a feature without e2e is a condition; a fix is not held to it', () => {
  assert.equal(decide(withF((f) => (f.e2e = 'NÃO ganhou — motivo'))).verdict, 'MERGE COM CONDIÇÕES');
  assert.equal(decide(withF((f) => (f.e2e = null))).verdict, 'MERGE COM CONDIÇÕES');
  assert.equal(decide(withF((f) => ((f.type = 'fix'), (f.e2e = null)))).verdict, 'MERGE');
});

test('AC-5: an unjustified surviving mutant is a condition; a justified one is not', () => {
  const report = (justified) => ({
    server: { killed: 3, survived: 1, noCoverage: 0, timeout: 0, scoreCovered: 0.75, scoreTotal: 0.75, reportDate: '2026-09-21', survivors: [{ file: 'server/src/a.ts', line: 9, mutator: 'EqualityOperator', replacement: '<=', justified }] },
  });
  assert.equal(decide(withF((f) => (f.integrity.mutation = report(false)))).verdict, 'MERGE COM CONDIÇÕES');
  assert.equal(decide(withF((f) => (f.integrity.mutation = report(true)))).verdict, 'MERGE');
});

test('AC-5: a spec-page escape, missing visual proof, not-tested items and gaps are conditions', () => {
  assert.equal(decide(withF((f) => (f.integrity.escapes.specPageWaived = 'spec curta'))).verdict, 'MERGE COM CONDIÇÕES');
  assert.equal(decide(withF((f) => (f.visual.frontendTouched = true))).verdict, 'MERGE COM CONDIÇÕES');
  assert.equal(
    decide(withF((f) => ((f.visual.frontendTouched = true), f.prose.visual.images.push({ caption: 'tela', url: 'https://x/y.png' })))).verdict,
    'MERGE'
  );
  assert.equal(decide(withF((f) => f.prose.notTested.push('WABA real'))).verdict, 'MERGE COM CONDIÇÕES');
  assert.equal(decide(withF((f) => f.missing.push('no gate verdict'))).verdict, 'MERGE COM CONDIÇÕES');
});

test('AC-5: NÃO MERGEAR wins over every condition', () => {
  const d = decide(
    withF((f) => {
      f.gate.verdict = 'ROUND CAP REACHED';
      f.risk.migrations.push({ path: 'm.sql', irreversible: true, statements: [] });
      f.acEvidence[0].verified = false;
      f.acEvidence[0].tests = [];
    })
  );
  assert.equal(d.verdict, 'NÃO MERGEAR');
});
