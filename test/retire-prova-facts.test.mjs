// Fix retire-r1-prova-por-clean — pins AC-2 (runner over the approved example rows in
// spec-rows/retire-r1-prova-por-clean.json).
//
// `collectFacts` of a `retire` item whose `retireProblems` call throws does not throw: it records
// `retireProblems: ["retire.mjs check falhou"]` (a fixed text, never the error message) and the
// decision is NÃO MERGEAR with the rules unproved. Only that call is guarded.
//
// Each row builds a throwaway git repo with a started retire and a doc with rule R-1, then runs
// `collectFacts` in-process; row a swaps `retireDeps.git` for a function that throws an error whose
// message carries an absolute-path marker.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/retire-prova-facts.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { retireRepo, startRetire, retireDoc, retireDocPath } from './retire-lane-kit.mjs';
import { write } from './test-kit.mjs';
import { retireDeps, retireEvidencePath } from './retire.mjs';
import { collectFacts } from './summary-facts.mjs';
import { specRows, codes, isRuleReason } from './retire-prova-kit.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const MARKER = '/tmp/marcador-absoluto';

// A started retire whose doc has rule R-1, on a branch with no change against its base. The plan's
// candidate (P-1, untouched in its test file) is recorded in `kept`, as `restore` leaves it: a
// present candidate out of `kept` is accused by the check (retire-restore-completo AC-4), so a clean
// check with no change against the base is the kept candidate (AC-4.c).
function retireItem() {
  const root = retireRepo();
  temps.push(root);
  const s = startRetire(root);
  assert.equal(s.status, 0, `fixture: wf start retire: ${s.stderr}`);
  write(root, retireDocPath(), `${retireDoc()}\n## Regras\n- **R-1** — a faixa só apaga testes\n`);
  writeFileSync(
    retireEvidencePath(root),
    JSON.stringify({ slug: 'limpa-demo', batches: {}, verdicts: {}, kept: [{ id: 'P-1', reason: 'portão' }], testLines: {} }),
  );
  return root;
}

// Runs `fn` with `retireDeps.git` replaced by `git`, and puts the real one back.
function withGit(git, fn) {
  const real = retireDeps.git;
  retireDeps.git = git;
  try {
    return fn();
  } finally {
    retireDeps.git = real;
  }
}

// `collectFacts` of the item; a throw is the failure (the class only: the message may carry a path).
function collect(root) {
  try {
    return collectFacts({ cwd: root });
  } catch (e) {
    return assert.fail(`collectFacts threw ${e?.constructor?.name}: it must record the failed check instead`);
  }
}

for (const row of specRows('retire-r1-prova-por-clean', 'AC-2')) {
  test(`AC-2.${row.ex}: ${row['situação do check']} → ${row['esperado: `retireProblems`']}`, () => {
    const root = retireItem();
    const throws = /lança/.test(row['situação do check']);
    const facts = throws
      ? withGit(() => {
          throw new Error(`git quebrou em ${MARKER}/x`);
        }, () => collect(root))
      : collect(root);

    // `esperado: retireProblems` is a JSON list in one code span.
    assert.deepEqual(facts.retireProblems, JSON.parse(codes(row['esperado: `retireProblems`'])[0]));
    assert.match(row['esperado: texto do erro na saída'], throws ? /marcador ausente/ : /^—$/);

    const reasons = facts.decision.reasons;
    if (throws) {
      const wanted = codes(row['esperado: motivos']);
      assert.ok(wanted.length >= 2, 'fixture: the row names the reasons');
      for (const reason of wanted) assert.ok(reasons.includes(reason), `${reason} in ${JSON.stringify(reasons)}`);
      assert.equal(facts.decision.verdict, 'NÃO MERGEAR');
      // The error text never reaches the facts that become the published page.
      assert.ok(!JSON.stringify(facts).includes('marcador-absoluto'), 'the absolute path of the error is not in the facts');
    } else {
      assert.deepEqual(reasons.filter(isRuleReason), [], JSON.stringify(reasons));
    }
  });
}

test('AC-2: only the retireProblems call is guarded — retireFacts still runs and its facts stay', () => {
  const root = retireItem();
  // A readable evidence file, so retireFacts has facts to give (it gives null with no evidence).
  writeFileSync(
    retireEvidencePath(root),
    JSON.stringify({ slug: 'limpa-demo', batches: {}, verdicts: {}, kept: [], testLines: { before: 10, after: 7 } }),
  );
  const facts = withGit(() => {
    throw new Error(MARKER);
  }, () => collect(root));
  assert.equal(facts.type, 'retire');
  assert.ok(facts.retire && typeof facts.retire === 'object', 'retireFacts still ran');
  assert.deepEqual(facts.retire.testLines, { before: 10, after: 7 }, 'the retire facts come from the evidence');
  assert.deepEqual(facts.retireProblems, ['retire.mjs check falhou']);
});
