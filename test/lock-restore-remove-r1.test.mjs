// Fix a1-a2-follow-ups, gate round 1 — AC-3: a Remove bullet is honoured only
// when the approved spec SHOWS it, read from the fingerprinted text alone
// (`## Especificações` + `## Regras`, the bounds `rowsFingerprint` hashes):
// - an unpaired `<!--` or `-->` in `## Regras` leaves no removal (where a
//   renderer stops hiding would depend on text outside the fingerprint);
// - a `## Regras` title that `## Especificações` leaves in code or in a
//   comment is no section start; nor is one that does not come right after
//   `## Especificações` (what sits between is not fingerprinted);
// - fences are read as written AND with the comments blanked, and a line
//   either reading puts in code is code;
// - a fence closes only with the same character, at least as long.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/lock-restore-remove-r1.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, unlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, write, read } from './test-kit.mjs';
import { snapshotTree } from './gate-diff.mjs';
import { rowsFingerprint } from './spec-rows.mjs';
import { restoreLocked, specRemovals } from './state.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const A = 'lib/a.test.mjs';
const A_OLD = "test('a', () => {});\n";
const DOC = 'docs/fixes/2026-10-05-x.md';
const FENCE = '```';
const bullet = `- **Remove** \`${A}\` — motivo`;

// A spec doc: `above` sits between the title and `## Especificações`, `spec`
// at the end of `## Especificações`, `between` between it and `## Regras`,
// `tail` after `## Interface`.
function specDoc({ regras, spec = [], above = [], between = [], tail = [] }) {
  return [
    '# Fix: x',
    '',
    ...above,
    '## Especificações',
    '- [ ] **AC-1** — soma · **Sem tabela:** fixture · **Falha:** a conta sai errada',
    '',
    ...spec,
    ...between,
    '## Regras',
    ...regras,
    '',
    '## Interface',
    '- _(nenhum)_',
    '',
    ...tail,
  ].join('\n');
}

const paths = (doc) => specRemovals(doc).map((r) => r.path);

// Locks A, approves `docAtApproval`, writes `docNow`, deletes A and runs
// restoreLocked. Whether A came back.
function restoredUnder(docAtApproval, docNow = docAtApproval) {
  const root = makeRepo({ [A]: A_OLD });
  temps.push(root);
  write(root, DOC, docNow);
  const state = {
    item: 'x',
    slug: 'x',
    type: 'fix',
    flow: 2,
    stage: 'implementation',
    session: 's-1',
    artifacts: { doc: DOC, tests: [] },
    testLock: { files: [A], snapshot: snapshotTree(root) },
    specApproved: { fingerprint: rowsFingerprint(docAtApproval), interface: '0'.repeat(64) },
  };
  unlinkSync(join(root, A));
  restoreLocked(root, state, 'Bash');
  const back = existsSync(join(root, A));
  if (back) assert.equal(read(root, A), A_OLD);
  return back;
}

// ------------------------------------------------------------ HTML comments

test('AC-3: control — a listed locked test deleted under the approved spec stays deleted', () => {
  const doc = specDoc({ regras: [bullet] });
  assert.deepEqual(paths(doc), [A]);
  assert.equal(restoredUnder(doc), false);
});

test('AC-3: an unclosed <!-- in Regras leaves no removal — before or after it — and the test comes back', () => {
  assert.deepEqual(paths(specDoc({ regras: ['<!-- nota', bullet] })), []);
  assert.deepEqual(paths(specDoc({ regras: [bullet, '<!-- nota'] })), []);
  assert.equal(restoredUnder(specDoc({ regras: ['<!-- nota', bullet] })), true);
});

test('AC-3: a --> closing a Regras comment in a later section never switches a removal on after approval', () => {
  const atApproval = specDoc({ regras: ['<!-- nota', bullet], tail: ['## Linhas contestadas', '<!-- placeholder -->', ''] });
  const now = specDoc({ regras: ['<!-- nota', bullet], tail: ['## Linhas contestadas', '- AC-1.a — contestada', ''] });
  assert.equal(rowsFingerprint(now), rowsFingerprint(atApproval), 'the edit is outside the fingerprint');
  assert.deepEqual(paths(atApproval), []);
  assert.deepEqual(paths(now), []);
  assert.equal(restoredUnder(atApproval, now), true);
});

test('AC-3: a stray --> in Regras (no <!-- before it) leaves no removal', () => {
  assert.deepEqual(paths(specDoc({ regras: [bullet, 'a seta -->'] })), []);
  assert.deepEqual(paths(specDoc({ regras: ['-->', bullet] })), []);
});

test('AC-3: comments that open and close in Regras hide only themselves (the template comment included)', () => {
  assert.deepEqual(paths(specDoc({ regras: ['<!-- nota -->', bullet] })), [A]);
  assert.deepEqual(paths(specDoc({ regras: [`${bullet} <!-- nota -->`] })), [A]);
  assert.deepEqual(specRemovals(specDoc({ regras: [`${bullet} <!-- nota -->`] }))[0].reason, 'motivo');
  const template = [
    '<!-- Opcional. Invariantes que valem para toda entrada, uma por bullet: `- **R-n** — <fórmula>`',
    '     (ex.: `- **R-1** — ∀ pedido p: total(p) ≥ 0`). Cada `R-n` é tratado como um AC. -->',
    '- _(nenhuma)_',
    bullet,
  ];
  assert.deepEqual(paths(specDoc({ regras: template })), [A]);
  // A `<!--` quoted in a code span is prose about comments.
  assert.deepEqual(paths(specDoc({ regras: ['- R-1: um `<!--` sem fechamento é texto', bullet] })), [A]);
});

test('AC-3: a bullet right after a comment on the same line is no list item (the line is an HTML block)', () => {
  assert.deepEqual(paths(specDoc({ regras: [`<!-- nota -->${bullet}`] })), []);
});

test('AC-3: a reason hidden in a comment is a blank reason', () => {
  assert.deepEqual(paths(specDoc({ regras: [`- **Remove** \`${A}\` — <!-- motivo -->`] })), []);
});

// ------------------------------------------------- the ## Regras title itself

test('AC-3: a ## Regras inside a code fence of Especificações starts no section — no removal, the test comes back', () => {
  const doc = [
    '# Fix: x',
    '',
    '## Especificações',
    '- [ ] **AC-1** — o formato de uma remoção · **Sem tabela:** exemplo · **Falha:** x',
    '',
    FENCE + 'md',
    '## Regras',
    bullet,
    FENCE,
    '',
    '## Regras',
    '- **R-1** — nenhum teste é removido',
    '',
    '## Interface',
    '- _(nenhum)_',
    '',
  ].join('\n');
  assert.deepEqual(specRemovals(doc), []);
  assert.equal(restoredUnder(doc), true);
});

test('AC-3: a ## Regras title Especificações leaves inside an open comment is hidden — no removal', () => {
  assert.deepEqual(paths(specDoc({ spec: ['<!-- nota'], regras: [bullet] })), []);
  // A comment Especificações opens and closes hides nothing below it.
  assert.deepEqual(paths(specDoc({ spec: ['<!-- nota -->'], regras: [bullet] })), [A]);
  // An arrow in Especificações (a closer with no opener) hides nothing.
  assert.deepEqual(paths(specDoc({ spec: ['A --> B'], regras: [bullet] })), [A]);
});

test('AC-3: ## Regras not right after Especificações (unfingerprinted text between) — no removal', () => {
  // A section between the two holds the title in code: the page shows the
  // bullet as code, and the fingerprint does not cover that section.
  assert.deepEqual(paths(specDoc({ between: ['## Notas', FENCE], regras: [bullet, FENCE] })), []);
  assert.deepEqual(paths(specDoc({ between: ['## Notas', '- nada', ''], regras: [bullet] })), []);
  // A fenced example in Especificações with another heading before the fenced title.
  const fenced = specDoc({ spec: [FENCE + 'md', '## Exemplo'], regras: [bullet, FENCE, '', '## Regras', '- R-1'] });
  assert.deepEqual(paths(fenced), []);
  // No ## Especificações at all.
  assert.deepEqual(paths(['# Fix: x', '', '## Regras', bullet, ''].join('\n')), []);
  // Regras before Especificações.
  const swapped = ['# Fix: x', '', '## Regras', bullet, '', '## Especificações', '- [ ] **AC-1** — x · **Sem tabela:** y · **Falha:** z', ''].join('\n');
  assert.deepEqual(paths(swapped), []);
});

test('AC-3: text above ## Especificações is not fingerprinted and never decides a removal', () => {
  // An unclosed fence or comment there would switch a removal on or off with
  // no fingerprint change: it is not read at all.
  assert.deepEqual(paths(specDoc({ above: [FENCE, ''], regras: [bullet] })), [A]);
  assert.deepEqual(paths(specDoc({ above: ['<!-- nota', ''], regras: [bullet] })), [A]);
});

// --------------------------------------------- two readings of the fences

test('AC-3: Regras — a fence the comment-blanked reading misses still makes its lines code (raw reading)', () => {
  // `<!--` inside fence 1 is code; fence 2 opens after `-->`; the bullet is
  // code on the page. Blanking `<!--`…`-->` hides fence 1's closer.
  const regras = [FENCE, '<!--', FENCE, 'texto -->', FENCE, bullet, FENCE];
  assert.deepEqual(paths(specDoc({ regras })), []);
});

test('AC-3: Regras — a fence the raw reading misses still makes its lines code (comment-blanked reading)', () => {
  // The marker inside the comment opens nothing; the next one opens a fence.
  const regras = ['<!--', FENCE, '-->', FENCE, bullet, FENCE];
  assert.deepEqual(paths(specDoc({ regras })), []);
});

test('AC-3: Especificações — the raw reading alone leaves the ## Regras title in a fence: no removal', () => {
  assert.deepEqual(paths(specDoc({ spec: [FENCE, '<!--', FENCE, 'texto -->', FENCE], regras: [bullet] })), []);
});

test('AC-3: Especificações — the comment-blanked reading alone leaves the ## Regras title in a fence: no removal', () => {
  assert.deepEqual(paths(specDoc({ spec: ['<!--', FENCE, '-->', FENCE], regras: [bullet] })), []);
});

// ---------------------------------------------------- how a fence closes

test('AC-3: a fence closes only with the same character — ``` is not closed by ~~~', () => {
  assert.deepEqual(paths(specDoc({ regras: [FENCE, '~~~', bullet, FENCE] })), []);
  assert.deepEqual(paths(specDoc({ regras: ['~~~', FENCE, bullet, '~~~'] })), []);
  assert.deepEqual(paths(specDoc({ regras: ['~~~', 'x', '~~~', bullet] })), [A]);
});

test('AC-3: a fence closes only with a marker at least as long — a longer opener is not closed by a shorter one', () => {
  assert.deepEqual(paths(specDoc({ regras: ['````', FENCE, bullet, '````'] })), []);
  assert.deepEqual(paths(specDoc({ regras: ['~~~~', '~~~', bullet, '~~~~'] })), []);
  assert.deepEqual(paths(specDoc({ regras: [FENCE, 'x', '````', bullet] })), [A]);
  assert.deepEqual(paths(specDoc({ regras: ['````', 'x', '````', bullet] })), [A]);
});
