// Feature pipeline-exemplos-autonomia AC-50 — an item that was already running
// when the new flow landed keeps working (rows a–c: the fixed legacy state of
// fixtures/legacy-state.json), and a new item (`flow: 2`) never falls back to
// the old rules (rows d–e).
// Run: node --test .claude/hooks/auto-legacy.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, wf, read, write, featureDoc, approveSpec, walkTo, writeLegacyState, LEGACY_STATE, recordLots } from './test-kit.mjs';

const STATE_DIR = '.claude/state';
const state = (root) => JSON.parse(read(root, `${STATE_DIR}/current.json`));
const rm = (root) => rmSync(root, { recursive: true, force: true });
const APPROVAL = `${STATE_DIR}/spec-approval.json`;

test('AC-50: the legacy fixture is a fixed state of the old flow — mode, specMutants, specPageWaived, no flow', () => {
  assert.equal(LEGACY_STATE.mode, 'auto');
  assert.equal(LEGACY_STATE.stage, 'implementation');
  assert.deepEqual(LEGACY_STATE.specMutants.killed, ['1', '3']);
  assert.equal(typeof LEGACY_STATE.specPageWaived, 'string');
  assert.ok(!('flow' in LEGACY_STATE), 'an old item has no flow');
  assert.ok(!('specApproved' in LEGACY_STATE));
  // …while an item started today is of the new flow.
  const root = makeRepo();
  const started = wf(root, ['start', 'x', 'feature']);
  assert.equal(started.status, 0, started.stderr);
  assert.equal(state(root).flow, 2);
  rm(root);
});

test('AC-50.a: old state, mode auto, implementation, with specMutants — wf get exits 0 and shows the state', () => {
  const root = makeRepo();
  const written = writeLegacyState(root);
  const r = wf(root, ['get']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.item, 'x');
  assert.equal(r.json.stage, 'implementation');
  assert.equal(r.json.mode, 'auto');
  assert.deepEqual(r.json.specMutants, written.specMutants);
  assert.equal(r.json.specPageWaived, written.specPageWaived);
  assert.equal(existsSync(join(root, APPROVAL)), false, 'fixture: no spec approval on disk');
  rm(root);
});

test('AC-50.b: old state at validation — stage docs advances without asking for a spec approval', () => {
  const root = makeRepo();
  writeLegacyState(root, { stage: 'validation' });
  const r = wf(root, ['stage', 'docs']);
  assert.equal(r.status, 0, r.stderr);
  const st = state(root);
  assert.equal(st.stage, 'docs');
  assert.equal(st.mode, 'auto', 'the old mode is kept');
  assert.ok(!('flow' in st), 'advancing does not turn an old item into a new one');
  rm(root);
});

const PROSE = `
## Em resumo
O atendente passa a ver o valor do Pix antes de mandar a cobrança.

## O que mudou
- o atendente vê o valor antes de mandar

## Pré-mortem
- valor errado → reclamação de cobrança

## Reversão
- **Sinal:** 5xx em /pix
- **Limiar:** 1% por 10 min

## Achados e próximos passos
- medir a conversão do Pix depois do merge

## Resumo publicado
- https://claude.ai/public/artifacts/fixture-summary
`;

test('AC-50.c: old state with the page published and the prose complete — finish concludes', () => {
  const root = makeRepo();
  // The old doc: no `## Spec publicada`, no `## Avisos do teto`, no `## Testes enfraquecidos`.
  const st = writeLegacyState(root, { stage: 'docs' }, featureDoc({ specPage: null, extra: PROSE }));
  assert.doesNotMatch(read(root, st.artifacts.doc), /Spec publicada|Avisos do teto|Testes enfraquecidos/);
  const r = wf(root, ['finish']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.finished, 'x');
  rm(root);
});

test('AC-50.d: flow 2 — with spec-approval.json deleted after stage tests, stage implementation over a changed spec is refused (the freeze reads the state)', () => {
  const root = makeRepo();
  const doc = walkTo(root, 'tests', 'feature');
  const st = state(root);
  assert.equal(st.flow, 2);
  assert.equal(typeof st.specApproved?.fingerprint, 'string', 'stage tests copied the approval into the state');
  rmSync(join(root, APPROVAL), { force: true });
  write(root, doc, read(root, doc).replace('faz X', 'faz Y'));
  const r = wf(root, ['stage', 'implementation', '--no-red-check', 'fixture']);
  assert.equal(r.status, 1, `a changed spec must not advance: ${r.stdout}`);
  assert.match(r.stderr, /a spec mudou depois da aprovação/);
  assert.equal(state(root).stage, 'tests');
  rm(root);
});

test('AC-50.d: flow 2 — deleting spec-approval.json alone neither blocks nor frees the item: an unchanged spec still advances', () => {
  const root = makeRepo();
  const doc = walkTo(root, 'tests', 'feature');
  // agent-split-token-cut AC-7: a flow-2 item needs the test-writer runs plan.
  recordLots((args) => wf(root, args), 'test-writer', read(root, doc));
  rmSync(join(root, APPROVAL), { force: true });
  const r = wf(root, ['stage', 'implementation', '--no-red-check', 'fixture']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(state(root).stage, 'implementation');
  assert.equal(state(root).flow, 2);
  rm(root);
});

for (const type of ['feature', 'fix']) {
  test(`AC-50.e: flow 2 — a ${type} in specs without the spec approval cannot enter tests`, () => {
    const root = makeRepo();
    const started = wf(root, ['start', 'x', type]);
    assert.equal(started.status, 0, started.stderr);
    write(root, started.json.artifacts.doc, featureDoc());
    const r = wf(root, ['stage', 'tests']);
    assert.equal(r.status, 1, `stage tests without approval must be refused: ${r.stdout}`);
    assert.equal(state(root).stage, 'specs');
    // Control: the same item, once the user approved its spec, advances.
    assert.equal(approveSpec(root).approved, true, 'wf spec-question printed the question');
    const after = wf(root, ['stage', 'tests']);
    assert.equal(after.status, 0, after.stderr);
    assert.equal(state(root).stage, 'tests');
    rm(root);
  });
}
