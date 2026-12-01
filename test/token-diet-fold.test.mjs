// Feature token-diet — the fold in the gate: decided once by `wf.mjs round
// start` of round 1 and frozen in `gate.fold` (AC-18), read (never decided)
// by `gate-mechanic.mjs` for `Lenses:` / `Folded:` / `foldedLenses` (AC-19),
// and carried to the summary facts and page (AC-20).
//
// Fixtures: git repos in os.tmpdir() with hooks, the real protocol slices, a
// passing server package and the fake Stryker; the ledger at its default
// place (`<root>/.git/gated-gate/lens-runs.jsonl`); the window's item docs
// committed on `development`.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/token-diet-fold.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { appendFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { lensesFor } from './gate-mechanic.mjs';
import { featureDoc, write } from './test-kit.mjs';
import {
  REPO,
  absent,
  cleanup,
  fixtureEnv,
  fixtureRepo,
  ledgerFile,
  list,
  mechanicRun,
  ok,
  openRoundChecked,
  patchState,
  roundsDoc,
  runHook,
  scratch,
  state,
  unwrap,
  walkItem,
  wfx,
  writeAbs,
} from './token-diet-kit.test.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
after(cleanup);

// "`contract` (12 runs) · …" → [{ lens, runs, soloConfirmed: 0 }].
const foldedOf = (cell) => [...String(cell).matchAll(/`([\w-]+)` \((\d+) runs\)/g)].map((m) => ({ lens: m[1], runs: Number(m[2]), soloConfirmed: 0 }));

// ------------------------------------------------------------------ AC-18

// A full, clean window of 20 reduced items: contract ran in 12 of them, with
// no finding; the other 8 ran depth. Ledger lines first, docs committed.
const WINDOW = Array.from({ length: 20 }, (_, i) => `item-${String(i + 1).padStart(2, '0')}`);
function windowFiles() {
  const files = {};
  WINDOW.forEach((slug, i) => {
    files[`docs/features/2026-01-${String(i + 1).padStart(2, '0')}-${slug}.md`] = roundsDoc(slug, []);
  });
  return files;
}
function ledgerLine(slug, lens, i) {
  return JSON.stringify({ slug, round: 1, lens, tier: 'reduced', at: new Date(Date.parse('2026-02-01T00:00:00.000Z') + i * 1000).toISOString() });
}
function writeWindowLedger(root) {
  writeAbs(ledgerFile(root), `${WINDOW.map((s, i) => ledgerLine(s, i < 12 ? 'contract' : 'depth', i)).join('\n')}\n`);
}
// The ledger grows during the item: a newer item where contract alone
// confirmed a finding — a recalculation would no longer fold contract. The
// new doc is kept out of git's view (info/exclude): only the window changes,
// not the item's tree.
function growLedger(root) {
  appendFileSync(join(root, '.git', 'info', 'exclude'), '/docs/features/2026-01-21-item-21.md\n');
  write(root, 'docs/features/2026-01-21-item-21.md', roundsDoc('item-21', [{ achado: '[major] c.ts:1 — contrato quebrado', lente: 'contract', resultado: 'CONFIRMED' }]));
  appendFileSync(ledgerFile(root), `${ledgerLine('item-21', 'contract', 100)}\n`);
}

function foldItem({ full = false, noLedger = false } = {}) {
  const root = fixtureRepo(windowFiles());
  const env = fixtureEnv(root);
  writeWindowLedger(root);
  walkItem(root, { stage: 'validation', env });
  if (full) {
    write(root, '.claude/hooks/zz-fixture-change.mjs', 'export const changed = true;\n');
    const t = ok(wfx(root, ['tier'], env), 'wf tier');
    assert.equal(t.json?.tier, 'full', 'fixture: the diff is on the full tier');
    assert.ok(t.json?.axes?.includes('pipeline'), 'fixture: the diff has the pipeline axis');
  }
  if (noLedger) rmSync(ledgerFile(root), { force: true });
  return { root, env };
}

for (const row of specRows('token-diet', 'AC-18')) {
  test(`AC-18.${row.ex}: ${row.momento} — ${row['tier e eixos do diff']} · ${row['estatística']} · preflight ${row.preflight} → folded ${row['esperado: `gate.fold.folded`']}, recalculou ${row['esperado: recalculou']}`, () => {
    assert.equal(unwrap(row.preflight), 'ran', 'every row has the preflight recorded (walkItem runs wf model preflight)');
    const tierCell = String(row['tier e eixos do diff']);
    const full = /`full`/.test(tierCell);
    const noLedger = /sem ledger/.test(String(row['estatística']));
    const { root, env } = foldItem({ full, noLedger });
    const momento = String(row.momento);
    const startRound = /^`round start` rodada (\d)/.exec(momento);
    const retry = /^`round retry "([^"]+)"` na rodada 1$/.exec(momento);
    assert.ok(startRound || retry, `momento understood: ${momento}`);
    const n = startRound ? Number(startRound[1]) : 1;

    // Round 1 decides; the rounds before the one under test open first.
    if (n >= 2 || retry) ok(openRoundChecked(root, env), 'round start 1');
    for (let k = 2; k < n; k++) {
      write(root, 'server/src/a.ts', `export const a = ${k};\n`);
      ok(openRoundChecked(root, env), `round start ${k}`);
    }
    const before = state(root)?.gate?.fold;
    if (/ledger mudou/.test(momento) || retry) growLedger(root);
    if (startRound && n >= 2) write(root, 'server/src/a.ts', `export const a = ${n + 10};\n`);

    const r = retry ? wfx(root, ['round', 'retry', retry[1]], env) : openRoundChecked(root, env);
    ok(r, momento);
    const fold = state(root)?.gate?.fold;
    assert.ok(fold && Array.isArray(fold.folded), `gate.fold recorded: ${JSON.stringify(state(root)?.gate)?.slice(0, 300)}`);
    if (!retry) assert.deepEqual(r.json?.fold, fold, 'the round start reply carries fold');
    const recalc = row['esperado: recalculou'];
    if (recalc === 'sim') {
      assert.equal(before, undefined, 'no decision before round 1');
      assert.equal(fold.round, 1, 'decided at round 1');
    } else {
      assert.equal(recalc, 'não', `recalculou understood: ${recalc}`);
      assert.ok(before, 'a decision was recorded at round 1');
      assert.deepEqual(fold, before, 'gate.fold reused, not recalculated');
    }
    const want = String(row['esperado: `gate.fold.folded`']).trim();
    if (want === 'igual ao gravado') assert.deepEqual(fold, before);
    else assert.deepEqual(fold.folded.map((f) => f.lens), list(want));
  });
}

// ------------------------------------------------------------------ AC-19

// Changed files whose routing (lensesFor) is exactly `routed`.
const ROUTE_CANDIDATES = [
  { 'server/src/a.ts': 'export const a = 2;\n' },
  { 'server/src/a/dto/a.dto.ts': 'export class ADto {}\n' },
  { 'socket/src/events/a.ts': 'export const a = 1;\n' },
  { 'packages/contracts/src/a.ts': 'export const a = 1;\n' },
];
const PERMS = { 'server/src/a/a.service.ts': 'export class AService {\n  find(contaId: string) {\n    return contaId;\n  }\n}\n' };

function routeFor(routed, axes, docRel) {
  const tier = axes.length ? 'full' : 'reduced';
  for (const cand of ROUTE_CANDIDATES) {
    const extra = axes.includes('perms') ? PERMS : {};
    const files = [...Object.keys(cand), ...Object.keys(extra), docRel, 'spec-rows/x.json'];
    if (JSON.stringify(lensesFor({ axes, files, tier })) === JSON.stringify(routed)) return { ...cand, ...extra };
  }
  return assert.fail(`no fixture diff routes exactly ${routed.join(', ')} with axes ${JSON.stringify(axes)}`);
}

for (const row of specRows('token-diet', 'AC-19')) {
  test(`AC-19.${row.ex}: gate.fold ${row['`gate.fold.folded`']} · routed ${row['lentes roteadas']} · axes ${row['eixos agora']} → ${row['esperado: linha `Lenses:`']} · ${row['esperado: linha `Folded:`']}`, () => {
    const root = fixtureRepo();
    const env = fixtureEnv(root);
    const docRel = walkItem(root, { stage: 'validation', env });
    const routed = list(row['lentes roteadas']);
    const axes = list(row['eixos agora']);
    for (const [rel, content] of Object.entries(routeFor(routed, axes, docRel))) write(root, rel, content);
    ok(openRoundChecked(root, env), 'round start');
    const folded = absent(row['`gate.fold.folded`']) ? null : foldedOf(row['`gate.fold.folded`']);
    patchState(root, (s) => {
      if (folded) s.gate.fold = { round: 1, folded };
      else delete s.gate.fold;
    });

    const text = mechanicRun(root, [], env);
    const lines = text.stdout.split('\n');
    assert.ok(lines.some((l) => l.startsWith('Tier:') || l.includes('Tier:')), `FACTS printed: ${text.stderr.slice(-300)}`);
    assert.deepEqual(lines.filter((l) => l.startsWith('Lenses:')), [unwrap(row['esperado: linha `Lenses:`'])]);
    const foldedLines = lines.filter((l) => l.startsWith('Folded:'));
    const wantFolded = row['esperado: linha `Folded:`'];
    if (absent(wantFolded)) assert.deepEqual(foldedLines, []);
    else assert.deepEqual(foldedLines, [unwrap(wantFolded)]);

    const facts = mechanicRun(root, ['--json'], env).json;
    assert.ok(facts, 'gate-mechanic --json prints the facts');
    if (absent(wantFolded)) assert.ok(!(facts.foldedLenses?.length > 0), `no foldedLenses: ${JSON.stringify(facts.foldedLenses)}`);
    else {
      assert.deepEqual(facts.foldedLenses, folded.filter((f) => routed.includes(f.lens)));
    }
    assert.equal(state(root)?.gate?.fold?.folded?.length ?? 0, folded?.length ?? 0, 'the mechanic never writes the fold');
  });
}

// ------------------------------------------------------------------ AC-20

const PROSE = `
## Em resumo
O portão dobra uma lente sem achado no tier reduced.

## O que mudou
- a lente contract não roda quando a janela mostra 0 achados só dela

## Pré-mortem
- lente dobrada esconde achado → o mecânico e a mutação continuam

## Reversão
- **Sinal:** achado de contrato depois do merge
- **Limiar:** 1

## Achados e próximos passos
- medir o ganho nos próximos itens
`;

const visible = (html) => html.replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');

const AC20 = specRows('token-diet', 'AC-20');
// The fixed head of the generated line, from the row that shows it.
const HEAD = unwrap(AC20.find((r) => !absent(r['esperado: trecho na página']))?.['esperado: trecho na página'] ?? '').split(':')[0];

for (const row of AC20) {
  test(`AC-20.${row.ex}: gate.fold.folded ${row['`gate.fold.folded` no estado']} → facts gate.folded ${row['esperado: `gate.folded` nos fatos']}, page ${row['esperado: trecho na página']}`, () => {
    const root = fixtureRepo({ 'docs/templates/artifact-pagina.html': readFileSync(join(REPO, 'docs', 'templates', 'artifact-pagina.html'), 'utf8') }, { protocol: false, mutation: false });
    const started = ok(wfx(root, ['start', 'x', 'fix']), 'wf start');
    write(root, started.json?.artifacts?.doc ?? state(root).artifacts.doc, featureDoc({ extra: PROSE }));
    const cell = String(row['`gate.fold.folded` no estado']).trim();
    patchState(root, (s) => {
      s.gate = { ...(s.gate ?? {}) };
      if (cell === 'ausente') delete s.gate.fold;
      else s.gate.fold = { round: 1, folded: unwrap(cell) === '[]' ? [] : foldedOf(cell) };
    });
    const f = runHook(root, 'summary-facts.mjs');
    assert.equal(f.status, 0, f.stderr);
    const got = f.json?.gate?.folded;
    assert.ok(Array.isArray(got), `facts gate.folded is a list: ${JSON.stringify(f.json?.gate)?.slice(0, 200)}`);
    assert.deepEqual(got.map((x) => (typeof x === 'string' ? x : x?.lens)), list(row['esperado: `gate.folded` nos fatos']));

    const out = join(scratch('token-diet-page-'), 'resumo.html');
    const p = runHook(root, 'summary-page.mjs', ['--out', out]);
    assert.equal(p.status, 0, p.stderr);
    const text = visible(readFileSync(out, 'utf8'));
    const want = row['esperado: trecho na página'];
    if (absent(want)) {
      assert.ok(HEAD.length > 0, 'the generated head is known from the table');
      assert.ok(!text.includes(HEAD), `no "${HEAD}" on the page`);
    } else assert.ok(text.includes(unwrap(want)), `page shows: ${unwrap(want)}`);
  });
}
