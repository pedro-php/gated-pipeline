// Fix retire-r1-prova-por-clean — pins AC-1 (runner over the approved example rows in
// spec-rows/retire-r1-prova-por-clean.json).
//
// `decide(f)` of a `retire` item asks no test to name its `R-n` rules: with no `retireProblems`
// no rule is a reason; with problems each rule gets one `R-n não provado: retire com problema`,
// next to the `retire com problema: …` reason that already exists. `AC-n` entries of a retire and
// every other type keep today's rule. The reasons are compared as sets, with no order.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/retire-prova-decide.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide } from './summary-facts.mjs';
import { specRows, codes, idsIn, sorted, isRuleReason, problemsOf, typeOf, factsOf } from './retire-prova-kit.mjs';

for (const row of specRows('retire-r1-prova-por-clean', 'AC-1')) {
  test(`AC-1.${row.ex}: ${row.tipo} · regras ${row['regras no doc']} · nomeado ${row['teste que nomeia']} · problemas ${row['problemas do retire']}`, () => {
    const f = factsOf({
      type: typeOf(row.tipo),
      ids: idsIn(row['regras no doc']),
      named: idsIn(row['teste que nomeia']),
      problems: problemsOf(row['problemas do retire']),
    });
    const { reasons } = decide(f);

    // The reasons of the rules: full sentences ("R-1 não provado: …"), not the bare id a cell may cite.
    const wantRules = codes(row['esperado: motivos das regras']).filter(isRuleReason);
    // Everything else: the other column, plus an `AC-n` sentence the rules column may carry (row i).
    const wantOthers = [
      ...codes(row['esperado: outros motivos']),
      ...codes(row['esperado: motivos das regras']).filter((c) => /^AC-\d+ /.test(c)),
    ];
    assert.deepEqual(sorted(reasons.filter(isRuleReason)), sorted(wantRules), `rule reasons: ${JSON.stringify(reasons)}`);
    assert.deepEqual(sorted(reasons.filter((r) => !isRuleReason(r))), sorted(wantOthers), `other reasons: ${JSON.stringify(reasons)}`);
  });
}

test('AC-1: a retire without any problem and a rule nobody names merges on the rule alone', () => {
  const d = decide(factsOf({ type: 'retire', ids: ['R-1'], problems: [] }));
  assert.deepEqual(d.reasons, []);
  assert.equal(d.verdict, 'MERGE');
});

test('AC-1: a retire with a problem is NÃO MERGEAR and names each rule once, however many the problems', () => {
  const d = decide(factsOf({ type: 'retire', ids: ['R-1', 'R-2'], named: ['R-1', 'R-2'], problems: ['fora da faixa: a.ts', 'fora da faixa: b.ts', 'base não encontrada'] }));
  assert.equal(d.verdict, 'NÃO MERGEAR');
  assert.deepEqual(sorted(d.reasons.filter(isRuleReason)), ['R-1 não provado: retire com problema', 'R-2 não provado: retire com problema']);
});
