// Fix a1-a2-follow-ups — pins AC-4 (runner over the approved example rows in
// spec-rows/a1-a2-follow-ups.json).
//
// summary-facts.mjs recomputes on the spot (no recorded state): every path of
// `specRemovals(doc)` that is in `testLock.files` and absent from disk becomes
// the condition `teste removido pela spec: <path> — <reason>` in `decide()`,
// so the decision is at most MERGE COM CONDIÇÕES.
//
// Each row builds a throwaway repo with a started item, a doc whose
// `## Regras` lists the row's Remove bullet, a lock over `a.spec.ts`, plays the
// row's disk state, then runs `collectFacts` + `decide` in-process.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/summary-facts-remove.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rmSync, unlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, write, read, wf } from './test-kit.mjs';
import { snapshotTree } from './gate-diff.mjs';
import { collectFacts, decide } from './summary-facts.mjs';

const require = createRequire(import.meta.url);
const { specRows } = require('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const STATE = '.claude/state/current.json';
const LOCKED = 'a.spec.ts';
const NEVER_LOCKED = 'b.spec.ts';
const FIXTURE_REASON = 'o AC-9 foi aposentado';
const PREFIX = 'teste removido pela spec:';

const codes = (cell) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);

// What a row's "Regras lista" cell lists: the path and its reason, or null.
function listedOf(cell) {
  if (cell === 'nada') return null;
  const [path, reason] = codes(cell);
  assert.ok(path, `AC-4: cell without a path: ${cell}`);
  return { path, reason: reason ?? FIXTURE_REASON };
}

function specDoc(listed) {
  return [
    '# Fix: x',
    '',
    '## Especificações',
    '**Critérios de aceitação**',
    '- [ ] **AC-1** — o botão diz Salvar · **Sem tabela:** texto de UI · **Falha:** o botão fica sem rótulo',
    '',
    '## Regras',
    '- R-1: o rótulo nunca fica vazio',
    ...(listed ? [`- **Remove** \`${listed.path}\` — ${listed.reason}`] : []),
    '',
    '## Interface',
    '- _(nenhum)_',
    '',
  ].join('\n');
}

function item(listed) {
  const root = makeRepo({
    [LOCKED]: "it('AC-9: velho', () => {});\n",
    [NEVER_LOCKED]: "it('AC-8: outro', () => {});\n",
  });
  temps.push(root);
  const s = wf(root, ['start', 'x', 'fix', 'auto']);
  assert.equal(s.status, 0, `fixture: wf start: ${s.stderr}`);
  const state = JSON.parse(read(root, STATE));
  write(root, state.artifacts.doc, specDoc(listed));
  state.stage = 'docs';
  state.testLock = { files: [LOCKED], snapshot: snapshotTree(root) };
  write(root, STATE, JSON.stringify(state, null, 2) + '\n');
  return root;
}

// Plays the row's "arquivo no disco": `ausente` deletes the listed file (the
// locked one when nothing is listed), `presente` and `—` keep it.
function playDisk(root, cell, listed) {
  const target = listed?.path ?? LOCKED;
  if (cell === 'ausente') {
    unlinkSync(join(root, target));
    assert.equal(existsSync(join(root, target)), false, 'fixture: the file is gone');
    return;
  }
  if (cell === 'presente' || cell === '—') return;
  throw new Error(`AC-4: unknown disk cell: ${cell}`);
}

for (const row of specRows('a1-a2-follow-ups', 'AC-4')) {
  test(`AC-4.${row.ex}: Regras lista ${row['Regras lista']} · disco ${row['arquivo no disco']} → condição ${row['esperado: condição']}`, () => {
    const listed = listedOf(row['Regras lista']);
    const root = item(listed);
    playDisk(root, row['arquivo no disco'], listed);

    const decision = decide(collectFacts({ cwd: root }));
    assert.ok(Array.isArray(decision.conditions), JSON.stringify(decision));
    const removals = decision.conditions.filter((c) => String(c).startsWith(PREFIX));

    const esperado = row['esperado: condição'];
    if (esperado === 'nenhuma') {
      assert.deepEqual(removals, [], `no removal condition: ${JSON.stringify(decision.conditions)}`);
    } else {
      const [condition] = codes(esperado);
      assert.deepEqual(removals, [condition], `the removal is a merge condition: ${JSON.stringify(decision.conditions)}`);
      assert.notEqual(decision.verdict, 'MERGE', 'a removed test never merges unconditionally');
    }
  });
}
