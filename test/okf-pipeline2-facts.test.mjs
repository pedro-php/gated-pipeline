// Feature pipeline-escreve-okf — the OKF state in the gate FACTS
// (gate-mechanic: okfFact, the `- OKF (structure):` line, mechanicFailed —
// AC-15) and on the summary page (summary-facts: okfBundle,
// escapesPl.okfWaived, decide; merge-approved: pageDecision — AC-19).
// Fixtures: git repositories in os.tmpdir() with a valid bundle (unless the
// row drops it) and the hooks and scripts copied in.
// Run: node --test .claude/hooks/okf-pipeline2-facts.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { childEnv, tmp as heavyTmp } from './heavy-kit.mjs';
import {
  code,
  commitItem,
  docWithLines,
  get,
  git,
  gitFixture,
  gateMechanic,
  itemDoc,
  mergeApproved,
  okDoc,
  phoneInCell,
  provisional,
  put,
  rm,
  runNode,
  setField,
  specRows,
  spans,
  stampFixture,
  stripFm,
  writeState,
} from './okf-pipeline2-kit.test.mjs';

const A = 'knowledge/a.md';
const appendBody = (root, rel) => put(root, rel, `${get(root, rel)}\nParágrafo novo escrito no item.\n`);
const objectOf = (s) => JSON.parse(s.replace(/([{,]\s*)(\w+):/g, '$1"$2":'));

// ------------------------------------------------------------------- AC-15

// FACTS of a clean round as collectMechanicFacts returns them.
function baseFacts() {
  return {
    scope: 'specific',
    round: 1,
    tier: 'reduced',
    axes: [],
    files: ['docs/knowledge/a.md'],
    commands: [],
    greps: { acCoverage: { covered: ['AC-1'], uncovered: [] }, repositories: [], swagger: [], asyncApi: [], pinned: [], docsLanguage: [], sourceText: [] },
    db: { run: false, reason: 'no repository changed' },
    weakened: 'clean',
    mutants: 'clean',
    specRows: 'clean',
    registry: 'clean',
    lenses: ['input-validation'],
  };
}

// The gate mechanic run in a fixture (`gate-mechanic.mjs --json`).
function mechanicFacts(dir) {
  const r = runNode(dir, '.claude/hooks/gate-mechanic.mjs', ['--json'], childEnv({ HEAVY_SLOT_DIR: heavyTmp('okf2-queue-'), CLAUDE_CODE_SESSION_ID: 's-1' }));
  assert.ok(r.json, `gate-mechanic --json printed the facts (exit ${r.status}): ${r.stderr.slice(-400)}`);
  return r.json;
}

const AC15 = specRows('pipeline-escreve-okf', 'AC-15');
const COL15 = 'estado do bundle ou dos fatos';
const AC13_I = specRows('pipeline-escreve-okf', 'AC-13').find((r) => r.ex === 'i')['estado (resto do bundle válido)'];

// Package stubs in the base commit whose scripts pass: a change under
// docs/knowledge/** makes the gate plan the whole server and socket suites
// (readsKnowledge), and without them those commands exit 254 — a non-OKF
// mechanic failure that would mask what the row asserts.
const PASSING = 'node -e 0';
const pkgStub = (name) => `${JSON.stringify({ name, version: '0.0.0', private: true, scripts: { test: PASSING, lint: PASSING, build: PASSING, typecheck: PASSING } }, null, 2)}\n`;
const PKG_STUBS = { 'server/package.json': pkgStub('server'), 'socket/package.json': pkgStub('socket') };

// The bundle of an AC-15 row in a git fixture with an item in validation.
async function ac15Fixture(cell) {
  const fx = await gitFixture({ hooks: true, scripts: true, extra: PKG_STUBS, bundle: !/sem `docs\/index\.md`/.test(cell) });
  const { dir, root } = fx;
  const state = writeState(dir, { type: 'fix', stage: 'validation' });
  const docRel = state.artifacts.doc;
  // The item doc, so the spec-rows fact of the round is clean.
  put(dir, docRel, itemDoc(docRel.slice('docs/'.length)));
  if (/sem frontmatter/.test(cell)) put(root, A, stripFm(get(root, A)));
  else if (/`description` de `knowledge\/a\.md` mudada/.test(cell)) put(root, A, setField(get(root, A), 'description', JSON.stringify('Outra descrição escrita à mão.')));
  else if (/corpo de `knowledge\/a\.md` mudou/.test(cell)) appendBody(root, A);
  else if (/doc do item com `description` = o texto provisório/.test(cell)) put(dir, docRel, itemDoc(docRel.slice('docs/'.length), { description: await provisional() }));
  else if (/o bundle de AC-13 i/.test(cell)) {
    const n = Number(/linha (\d+)/.exec(AC13_I)[1]);
    put(root, A, docWithLines(A, { [n]: `Ver [x](./${phoneInCell(AC13_I)}.md) aqui.` }));
  } else if (!/^válido$|sem `docs\/index\.md`/.test(cell.trim())) assert.fail(`AC-15: no fixture for ${cell}`);
  return fx;
}

for (const row of AC15) {
  const cell = row[COL15];
  const wantLine = row['esperado: linha OKF do FACTS'];
  const wantFailed = row['esperado: `mechanicFailed`'];
  test(`AC-15.${row.ex}: ${cell} → ${wantLine}; mechanicFailed ${wantFailed}`, async () => {
    const mech = await gateMechanic();
    assert.equal(typeof mech.okfFact, 'function', 'gate-mechanic.mjs exports okfFact()');
    let facts;
    let fx = null;
    try {
      const n = /os (\d+) problemas `p1` a `p\d+`/.exec(cell);
      if (n) facts = { ...baseFacts(), okfBundle: mech.okfFact({ skipped: null, ok: false, problems: Array.from({ length: Number(n[1]) }, (_, i) => `p${i + 1}`) }) };
      else if (/sem a chave `okfBundle`/.test(cell)) facts = baseFacts();
      else {
        fx = await ac15Fixture(cell);
        facts = mechanicFacts(fx.dir);
        assert.equal(typeof facts.okfBundle, 'string', `collectMechanicFacts carries okfBundle: ${JSON.stringify(facts.okfBundle)}`);
      }
      const lines = mech.renderFacts(facts).split('\n');
      const okf = lines.filter((l) => l.startsWith('- OKF'));
      if (/nenhuma linha que começa por/.test(wantLine)) assert.deepEqual(okf, []);
      else {
        assert.equal(okf.length, 1, `one OKF line:\n${lines.join('\n')}`);
        const at = lines.indexOf(okf[0]);
        assert.ok(lines[at - 1].startsWith('- Source-text tests:'), 'the OKF line comes right after - Source-text tests:');
        const line = okf[0];
        if (/^começa por/.test(wantLine)) {
          const [head, part] = spans(wantLine);
          assert.ok(line.startsWith(head), `${line} starts with ${head}`);
          assert.ok(line.includes(part), `${line} has ${part}`);
        } else if (/^contém/.test(wantLine)) {
          assert.ok(line.includes(code(wantLine)), `${line} has ${code(wantLine)}`);
          const sub = /assinante `([^`]+)`/.exec(AC13_I)[1];
          assert.ok(!line.includes(sub) && !line.includes(phoneInCell(AC13_I)), `no digit of the phone in ${line}`);
        } else assert.equal(line, code(wantLine));
      }
      assert.equal(mech.mechanicFailed(facts), JSON.parse(code(wantFailed)));
    } finally {
      if (fx) rm(fx.dir);
    }
  });
}

// ------------------------------------------------------------------- AC-19

// The doc of an item whose page decides plain MERGE: a test names AC-1, the
// gate passed, every page section is written.
function itemDoc19(rel) {
  return okDoc(rel, {
    title: 'x',
    description: 'A página cita a base certa.',
    body: `# Fix: x

## Especificações
- [x] **AC-1** — a página cita a base certa · **Sem tabela:** texto de página · **Falha:** base errada

## Validação
- Escopo: specific · **Nível do gate: reduced** — só hook
- Resultado: PASS

### Rodadas do portão

| rodada | achado | lente | categoria | teste RED | resultado |
|---|---|---|---|---|---|

## Testes alterados entre rodadas
- _(nenhum)_

## Mutantes equivalentes
- _(nenhum)_

## Em resumo
A página cita a base certa.

## O que mudou
- a base é a branch

## Achados e próximos passos
- nenhum achado; próximo passo: publicar a página

## Pré-mortem
- tag velha → base errada

## Reversão
- **Sinal:** página com base errada
- **Limiar:** uma ocorrência

## Não testado
- _(nenhum)_

## Decisões
- ref por refs/heads — tag homônima — nenhuma

## Resultado e próximos passos
- **Cobertura e2e:** NÃO ganhou — mudança de pipeline

## Resumo publicado
- https://claude.ai/public/artifacts/fixture-resumo
`,
  });
}

const STATE19 = { type: 'fix', stage: 'docs', flow: undefined, created: '2026-01-01', artifacts: { doc: 'docs/fixes/2026-01-01-x.md', tests: [] } };

// An item worktree-like checkout `dir`: the doc and a test naming AC-1,
// committed on the item branch.
function writeItem(dir) {
  put(dir, STATE19.artifacts.doc, itemDoc19(STATE19.artifacts.doc.slice('docs/'.length)));
  put(dir, 'tools/a.test.mjs', "test('AC-1: cita a base', () => {});\n");
  commitItem(dir);
}

const AC19 = specRows('pipeline-escreve-okf', 'AC-19');
const okfMention = (s) => /OKF/.test(s);

for (const row of AC19) {
  const estado = row.estado;
  const wantBundle = row['esperado: `okfBundle`'];
  const wantDecision = row['esperado: decisão'];
  test(`AC-19.${row.ex}: ${estado} → okfBundle ${wantBundle}; ${wantDecision}`, async () => {
    if (/`pageDecision`/.test(wantDecision)) return pageDecisionRow(row);
    const fx = await gitFixture({ hooks: true, scripts: !/sem `scripts\/okf-migrate\.mjs`/.test(estado), bundle: !/sem `docs\/index\.md`/.test(estado) });
    const { dir, root } = fx;
    try {
      writeItem(dir);
      const waived = /`okfWaived` = `([^`]+)`/.exec(estado)?.[1] ?? null;
      writeState(dir, { ...STATE19, ...(waived ? { okfWaived: waived } : {}) });
      if (/regenerado e carimbado|só a `description`/.test(estado)) stampFixture(dir);
      if (/`knowledge\/a\.md` sem frontmatter/.test(estado)) put(root, A, stripFm(get(root, A)));
      if (/só a `description` de `knowledge\/a\.md` mudada/.test(estado)) put(root, A, setField(get(root, A), 'description', JSON.stringify('Outra descrição escrita à mão.')));

      const r = runNode(dir, '.claude/hooks/summary-facts.mjs');
      assert.equal(r.status, 0, `summary-facts: ${r.stderr.slice(0, 300)}`);
      const f = r.json;
      assert.ok(f && 'okfBundle' in f, 'collectFacts carries okfBundle');
      assert.equal(f.escapesPl?.okfWaived ?? null, waived, 'escapesPl.okfWaived is the okfWaived of the state');
      if (/^`\{/.test(wantBundle.trim())) assert.deepEqual(f.okfBundle, objectOf(code(wantBundle)));
      if (/`ok: false`/.test(wantBundle)) assert.equal(f.okfBundle?.ok, false);
      const has = /`problems` contém `([^`]+)`/.exec(wantBundle)?.[1];
      if (has) assert.ok(f.okfBundle?.problems?.includes(has), `problems has ${has}: ${JSON.stringify(f.okfBundle)}`);

      const d = f.decision;
      if (/nenhum motivo nem condição sobre OKF/.test(wantDecision)) {
        assert.deepEqual(d.reasons.filter(okfMention), []);
        assert.deepEqual(d.conditions.filter(okfMention), []);
      }
      if (/nada sobre OKF/.test(wantDecision)) {
        assert.deepEqual(d.reasons.filter(okfMention), []);
        assert.deepEqual(d.conditions.filter(okfMention), []);
        assert.deepEqual((f.missing ?? []).filter(okfMention), []);
      }
      if (/^`NÃO MERGEAR`/.test(wantDecision)) {
        assert.equal(d.verdict, 'NÃO MERGEAR');
        assert.ok(d.reasons.some((x) => x.startsWith('bundle OKF inválido: ')), `a reason starts with bundle OKF inválido: ${JSON.stringify(d.reasons)}`);
      }
      const prefix = /começa por `([^`]+)`/.exec(wantDecision)?.[1];
      if (prefix && /com um motivo/.test(wantDecision)) assert.ok(d.reasons.some((x) => x.startsWith(prefix)), JSON.stringify(d.reasons));
      const cond = /condição `([^`]+)`/.exec(wantDecision)?.[1];
      if (cond) assert.ok(d.conditions.includes(cond), `condition ${cond}: ${JSON.stringify(d.conditions)}`);
      const noReason = /nenhum motivo que começa por `([^`]+)`/.exec(wantDecision)?.[1];
      if (noReason) assert.ok(!d.reasons.some((x) => x.startsWith(noReason)), JSON.stringify(d.reasons));
    } finally {
      rm(dir);
    }
  });
}

// AC-19 f: the main checkout on development plus the item's worktree on
// fix/b, whose state is archived with okfWaived.
async function pageDecisionRow(row) {
  const fx = await gitFixture({ hooks: true, scripts: true, branch: null });
  const { dir } = fx;
  try {
    const wt = join(dir, '.claude', 'worktrees', 'item');
    git(dir, ['worktree', 'add', '-q', '-b', 'fix/b', wt]);
    writeItem(wt);
    put(wt, `docs/${A}`, stripFm(get(wt, `docs/${A}`)));
    const waived = /`okfWaived` = `([^`]+)`/.exec(row.estado)[1];
    const state = { item: 'x', slug: 'x', ...STATE19, stage: 'done', touched: new Date().toISOString(), okfWaived: waived };
    put(wt, '.claude/state/archive/2026-01-01-x.json', `${JSON.stringify(state, null, 2)}\n`);
    const { pageDecision } = await mergeApproved();
    assert.equal(pageDecision(dir, 'fix/b'), /devolve `([^`]+)`/.exec(row['esperado: decisão'])[1]);
  } finally {
    rm(dir);
  }
}

test('AC-15: okfStatus in structure mode never runs okf-migrate — a bundle without scripts/okf-migrate.mjs is clean', async () => {
  const m = await import('./okf-check.mjs');
  assert.equal(typeof m.okfStatus, 'function', 'okf-check.mjs exports okfStatus()');
  const fx = await gitFixture({ hooks: true, scripts: false });
  try {
    assert.deepEqual(m.okfStatus(fx.dir, { mode: 'structure' }), { skipped: null, ok: true, problems: [] });
    assert.ok(m.okfStatus(fx.dir).problems.includes('okf-migrate exit 1'), 'the full mode runs it');
  } finally {
    rm(fx.dir);
  }
});
