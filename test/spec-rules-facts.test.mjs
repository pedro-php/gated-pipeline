// Feature pipeline-exemplos-autonomia — what the rest of the pipeline does
// with the new spec parts: a rule `R-n` of `## Regras` is held like an AC by
// the red check and by the page facts (AC-4), and a contested example row
// becomes a condition of the merge decision (AC-27).
// Run: node --test .claude/hooks/spec-rules-facts.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';

import { makeRepo, wf, write } from './test-kit.mjs';
import { specAcIds, evaluateRed, runItemTests } from './red-check.mjs';
import { decide } from './summary-facts.mjs';
import { checkExamples } from './spec-rows.mjs';

// --- fixtures ----------------------------------------------------------------

const TABLE = ['', '  | ex | entrada | esperado |', '  |---|---|---|', '  | a | um | sim |', '  | b | dois | não |', ''];

function doc({ regras = null, contestadas = null } = {}) {
  return [
    '# Feature: x',
    '',
    '## Especificações',
    '**Critérios de aceitação**',
    '',
    '- [x] **AC-1** — faz a coisa · **Falha:** a coisa não acontece',
    ...TABLE,
    ...(regras ? ['## Regras', ...regras, ''] : []),
    '## Interface',
    '- _(nenhum)_',
    '',
    '## Perguntas das amostras',
    '- _(nenhuma)_',
    '',
    ...(contestadas ? ['## Linhas contestadas', ...contestadas, ''] : []),
    '## Validação',
    '- Escopo: specific · **Nível do gate: reduced** — hook',
    '- Resultado: PASS',
    '',
  ].join('\n');
}

const REGRAS = ['- **R-1** — ∀ x: dobro(x) = 2 · x', '- **R-2** — ∀ x: dobro(x) ≥ x'];

function itemRepo(text) {
  const root = makeRepo();
  const started = wf(root, ['start', 'x', 'feature', 'auto']);
  assert.equal(started.status, 0, started.stderr);
  write(root, started.json.artifacts.doc, text);
  return root;
}

function facts(root) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'summary-facts.mjs')], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '' },
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

const testFile = (...titles) =>
  ["import { test } from 'node:test';", ...titles.map((t) => `test('${t}', () => {});`), ''].join('\n');

// --- AC-4: a rule is held like an AC -----------------------------------------

test('AC-4: the red check takes every R-n of ## Regras as an id to prove, next to the ACs', () => {
  assert.deepEqual([...specAcIds(doc({ regras: REGRAS }))].sort(), ['AC-1', 'R-1', 'R-2']);
  assert.deepEqual([...specAcIds(doc())], ['AC-1'], 'a doc without ## Regras has no rule');
});

test('AC-4: the test that names an R-n must be RED on an assertion — a green one is not RED, a broken import is the wrong reason', () => {
  const root = makeRepo();
  write(
    root,
    'lib/rules.test.mjs',
    [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "test('AC-1: faz a coisa', () => { assert.equal(1, 2); });",
      "test('R-1: dobro(x) = 2x for generated x', () => { assert.equal(1, 2); });",
      "test('R-2: dobro(x) >= x for generated x', () => {});",
      '',
    ].join('\n'),
  );
  const ids = specAcIds(doc({ regras: REGRAS }));
  const r = evaluateRed(ids, runItemTests(root, ['lib/rules.test.mjs']));
  assert.ok(r.okAcs.includes('R-1'), JSON.stringify(r));
  assert.deepEqual(r.notRed, ['R-2']);
  assert.equal(r.ok, false);

  write(root, 'lib/broken.test.mjs', "import { test } from 'node:test';\nimport { dobro } from './missing.mjs';\ntest('R-2: dobro', () => { dobro(1); });\n");
  const w = evaluateRed(['R-2'], runItemTests(root, ['lib/broken.test.mjs']));
  assert.deepEqual(w.wrongReason.map((x) => x.ac), ['R-2']);
  assert.equal(w.ok, false);
  rmSync(root, { recursive: true, force: true });
});

test('AC-4: a rule with no test naming it is a rule the red check refuses', () => {
  const ids = specAcIds(doc({ regras: REGRAS }));
  const results = [{ name: 'AC-1: faz a coisa', status: 'failed', message: 'Expected: 2\nReceived: 1', kind: 'unit' }];
  const r = evaluateRed(ids, results);
  assert.equal(r.ok, false);
  assert.deepEqual(r.okAcs, ['AC-1']);
  assert.ok(!r.okAcs.includes('R-1') && !r.okAcs.includes('R-2'));
});

test('AC-4: a rule needs no example table', () => {
  assert.deepEqual(checkExamples(doc({ regras: REGRAS })), []);
});

test('AC-4: the page facts give NÃO MERGEAR for an R-n that no test names, and cite the rule', () => {
  const root = itemRepo(doc({ regras: REGRAS }));
  write(root, 'lib/a.test.mjs', testFile('AC-1: faz a coisa', 'R-1: dobro(x) = 2x'));
  const f = facts(root);
  assert.equal(f.decision.verdict, 'NÃO MERGEAR');
  assert.ok(f.decision.reasons.some((r) => /\bR-2\b/.test(r)), JSON.stringify(f.decision.reasons));
  assert.ok(!f.decision.reasons.some((r) => /\bR-1\b/.test(r)), `R-1 has its test: ${JSON.stringify(f.decision.reasons)}`);

  // Once a test names R-2 as well, no reason is left about the rules.
  write(root, 'lib/b.test.mjs', testFile('R-2: dobro(x) >= x'));
  const g = facts(root);
  assert.ok(!g.decision.reasons.some((r) => /\bR-\d+\b/.test(r)), JSON.stringify(g.decision.reasons));
  rmSync(root, { recursive: true, force: true });
});

// --- AC-27: a contested row is a condition, never a stop ----------------------

const MOTIVO = 'o esperado contradiz a regra de permissão';
const CONDITION = `linha de exemplo contestada: AC-1.b — ${MOTIVO}`;

// All-green facts, the shape the decision is computed from.
function green(contestedRows) {
  return {
    type: 'fix',
    gate: { verdict: 'PASS', rows: [] },
    acEvidence: [{ id: 'AC-1', text: 'algo', tests: [{ file: 'a.spec.ts', line: 3, name: 'AC-1: algo' }], verified: true }],
    integrity: { weakenedTests: [], focusSkips: [], mutation: null, escapes: { specPageWaived: null } },
    risk: { tags: [], migrations: [] },
    e2e: 'spec criado em e2e/tests/x.spec.ts',
    visual: { frontendTouched: false, candidates: [] },
    prose: { visual: { images: [], declared: null }, notTested: [] },
    missing: [],
    contestedRows,
  };
}

test('AC-27: summary-facts exposes contestedRows — the rows cited in ## Linhas contestadas, with their reason', () => {
  const root = itemRepo(doc({ contestadas: [`- \`AC-1.b\` — ${MOTIVO}`] }));
  write(root, 'lib/a.test.mjs', testFile('AC-1: faz a coisa'));
  const f = facts(root);
  assert.ok(Array.isArray(f.contestedRows), `contestedRows is a list: ${JSON.stringify(f.contestedRows)}`);
  assert.equal(f.contestedRows.length, 1);
  const text = JSON.stringify(f.contestedRows[0]);
  assert.match(text, /AC-1/);
  assert.ok(text.includes(MOTIVO), text);

  const none = itemRepo(doc());
  write(none, 'lib/a.test.mjs', testFile('AC-1: faz a coisa'));
  assert.deepEqual(facts(none).contestedRows, []);
  const placeholder = itemRepo(doc({ contestadas: ['- _(nenhuma)_'] }));
  assert.deepEqual(facts(placeholder).contestedRows, []);
  for (const r of [root, none, placeholder]) rmSync(r, { recursive: true, force: true });
});

test('AC-27: the decision gains the condition `linha de exemplo contestada: AC-n.x — <motivo>` and the run is not stopped', () => {
  const root = itemRepo(doc({ contestadas: [`- \`AC-1.b\` — ${MOTIVO}`] }));
  write(root, 'lib/a.test.mjs', testFile('AC-1: faz a coisa'));
  const f = facts(root);
  assert.ok(f.decision.conditions.includes(CONDITION), JSON.stringify(f.decision.conditions));
  assert.notEqual(f.decision.verdict, 'MERGE');
  assert.ok(!f.decision.reasons.some((r) => /contestada/.test(r)), 'a contested row is a condition, not a reason to refuse');

  const clean = itemRepo(doc());
  write(clean, 'lib/a.test.mjs', testFile('AC-1: faz a coisa'));
  const g = facts(clean);
  assert.ok(!g.decision.conditions.some((c) => /contestada/.test(c)), JSON.stringify(g.decision.conditions));
  assert.deepEqual(
    f.decision.conditions.filter((c) => c !== CONDITION),
    g.decision.conditions,
    'the contested row adds that one condition and nothing else',
  );
  assert.deepEqual(f.decision.reasons, g.decision.reasons);
  rmSync(root, { recursive: true, force: true });
  rmSync(clean, { recursive: true, force: true });
});

test('AC-27: all-green facts with a contested row give MERGE COM CONDIÇÕES, never a plain MERGE', () => {
  const root = itemRepo(doc({ contestadas: [`- \`AC-1.b\` — ${MOTIVO}`, '- `AC-1.a` — outro motivo']} ));
  const { contestedRows } = facts(root);
  assert.ok(Array.isArray(contestedRows) && contestedRows.length === 2, `contestedRows: ${JSON.stringify(contestedRows)}`);

  assert.equal(decide(green([])).verdict, 'MERGE');
  const d = decide(green(contestedRows));
  assert.equal(d.verdict, 'MERGE COM CONDIÇÕES');
  assert.deepEqual(d.conditions, [CONDITION, 'linha de exemplo contestada: AC-1.a — outro motivo']);
  assert.deepEqual(d.reasons, []);
  rmSync(root, { recursive: true, force: true });
});
