// Fix retire-r1-prova-por-clean — pins AC-1 (runner over the approved example rows in
// spec-rows/retire-r1-prova-por-clean.json).
//
// `decide(f)` of a `retire` item asks no test to name its `R-n` rules: with no `retireProblems`
// no rule is a reason; with problems each rule gets one `R-n not proven: retire has a problem`,
// next to the `retire has a problem: …` reason that already exists. `AC-n` entries of a retire and
// every other type keep today's rule. The reasons are compared as sets, with no order.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/retire-prova-decide.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide } from './summary-facts.mjs';
import { specRows, codes, idsIn, sorted, isRuleReason, problemsOf, typeOf, factsOf } from './retire-prova-kit.mjs';

for (const row of specRows('retire-r1-prova-por-clean', 'AC-1')) {
  test(`AC-1.${row.ex}: ${row.kind} · rules ${row['rules in the doc']} · named ${row['naming test']} · problems ${row['retire problems']}`, () => {
    const f = factsOf({
      type: typeOf(row.kind),
      ids: idsIn(row['rules in the doc']),
      named: idsIn(row['naming test']),
      problems: problemsOf(row['retire problems']),
    });
    const { reasons } = decide(f);

    // The reasons of the rules: full sentences ("R-1 not proven: …"), not the bare id a cell may cite.
    const wantRules = codes(row['expected: rule reasons']).filter(isRuleReason);
    // Everything else: the other column, plus an `AC-n` sentence the rules column may carry (row i).
    const wantOthers = [
      ...codes(row['expected: other reasons']),
      ...codes(row['expected: rule reasons']).filter((c) => /^AC-\d+ /.test(c)),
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

test('AC-1: a retire with a problem is DO NOT MERGE and names each rule once, however many the problems', () => {
  const d = decide(factsOf({ type: 'retire', ids: ['R-1', 'R-2'], named: ['R-1', 'R-2'], problems: ['outside the lane: a.ts', 'outside the lane: b.ts', 'base not found'] }));
  assert.equal(d.verdict, 'DO NOT MERGE');
  assert.deepEqual(sorted(d.reasons.filter(isRuleReason)), ['R-1 not proven: retire has a problem', 'R-2 not proven: retire has a problem']);
});
