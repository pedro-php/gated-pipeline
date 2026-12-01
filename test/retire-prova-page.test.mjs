// Fix retire-r1-prova-por-clean — pins AC-3 (runner over the approved example rows in
// spec-rows/retire-r1-prova-por-clean.json).
//
// `retireRuleLines(f)` (summary-page.mjs) gives one `R-n provado por retire.mjs check` line per
// `R-n` entry of `f.acEvidence`, in its order, when `f.type === "retire"` and `f.retireProblems` is
// empty or absent; `[]` otherwise. `renderPage(f)` shows them in "Achados e próximos passos", paid by
// the same budget; they are information and never enter `decide(f).conditions` nor `.reasons`.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/retire-prova-page.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide } from './summary-facts.mjs';
import * as page from './summary-page.mjs';
import { specRows, codes, idsIn, problemsOf, typeOf, factsOf } from './retire-prova-kit.mjs';

const { renderPage, visibleText, ACHADOS_TEXT_MAX } = page;
const PROVED = / provado por retire\.mjs check/;
const FINDINGS = 'Achados e próximos passos';

// `retireRuleLines(f)`; the missing export is an assertion failure, not a TypeError.
function ruleLines(f) {
  assert.equal(typeof page.retireRuleLines, 'function', 'summary-page.mjs exports retireRuleLines');
  return page.retireRuleLines(f);
}

// The visible text of the findings section of the page.
function findingsText(f) {
  const text = visibleText(renderPage({ ...f, decision: decide(f) }));
  const at = text.indexOf(FINDINGS);
  assert.ok(at >= 0, `the page has the findings section: ${text}`);
  return text.slice(at);
}

for (const row of specRows('retire-r1-prova-por-clean', 'AC-3')) {
  test(`AC-3.${row.ex}: ${row.tipo} · regras ${row['regras no doc']} · problemas ${row['problemas do retire']} → ${row['esperado: linhas']}`, () => {
    const f = factsOf({
      type: typeOf(row.tipo.split(',')[0]),
      ids: idsIn(row['regras no doc']),
      named: /nomeado/.test(row['regras no doc']) ? idsIn(row['regras no doc']) : [],
      problems: problemsOf(row['problemas do retire']),
      verdict: /portão FAIL/.test(row.tipo) ? 'FAIL' : 'PASS',
    });
    const want = codes(row['esperado: linhas']);

    assert.deepEqual(ruleLines(f), want);

    // Information only: not a condition (`esperado: condições de decide` is "nenhuma") nor a reason.
    const d = decide(f);
    assert.equal(row['esperado: condições de `decide`'], 'nenhuma');
    assert.deepEqual(d.conditions, [], JSON.stringify(d));
    assert.deepEqual(d.reasons.filter((r) => PROVED.test(r)), []);

    const shown = findingsText(f);
    for (const line of want) assert.ok(shown.includes(line), `${line} is on the page: ${shown}`);
    if (!want.length) assert.ok(!PROVED.test(visibleText(renderPage({ ...f, decision: d }))), 'no proof line on the page');
  });
}

test('AC-3: the lines follow f.acEvidence order and skip the AC-n entries', () => {
  const f = factsOf({ type: 'retire', ids: ['R-2', 'AC-1', 'R-1'], problems: [] });
  assert.deepEqual(ruleLines(f), ['R-2 provado por retire.mjs check', 'R-1 provado por retire.mjs check']);
});

test('AC-3: a retire without the retireProblems key is proved; a non-retire is not', () => {
  assert.deepEqual(ruleLines(factsOf({ type: 'retire', ids: ['R-1'] })), ['R-1 provado por retire.mjs check']);
  assert.deepEqual(ruleLines(factsOf({ type: 'fix', ids: ['R-1'], problems: [] })), []);
  assert.deepEqual(ruleLines(factsOf({ ids: ['R-1'], problems: [] })), []);
});

test('AC-3: the lines are paid from the findings budget, which stays within ACHADOS_TEXT_MAX', () => {
  const bullets = Array.from({ length: 30 }, (_, i) => `achado ${i} ${'texto '.repeat(12)}`.trim());
  const withProof = factsOf({ type: 'retire', ids: ['R-1', 'R-2', 'R-3'], problems: [] });
  withProof.prose.findings = bullets;
  const without = factsOf({ type: 'retire', ids: ['R-1', 'R-2', 'R-3'], problems: ['base não encontrada'] });
  without.prose.findings = bullets;

  const a = findingsText(withProof);
  const b = findingsText(without);
  for (const id of ['R-1', 'R-2', 'R-3']) assert.ok(a.includes(`${id} provado por retire.mjs check`), `${id} line kept: ${a}`);
  assert.ok(a.length <= ACHADOS_TEXT_MAX, `findings within the budget: ${a.length}`);
  assert.ok(a.split('achado ').length < b.split('achado ').length, 'the proof lines took room from the agent bullets');
});
