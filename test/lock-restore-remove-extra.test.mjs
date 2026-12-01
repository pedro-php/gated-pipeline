// Fix a1-a2-follow-ups — AC-3, the cases the example table leaves implicit:
// several Remove bullets all count ("vários bullets valem"), only TOP-LEVEL
// bullets count, a bullet in an HTML comment (text the published spec page
// never shows) or in a `~~~` fence does not, and `## Regras` spans what the
// rows fingerprint spans (a `###` sub-title stays inside it).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/lock-restore-remove-extra.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, unlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, write } from './test-kit.mjs';
import { snapshotTree } from './gate-diff.mjs';
import { rowsFingerprint } from './spec-rows.mjs';
import { restoreLocked, specRemovals } from './state.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const A = 'lib/a.test.mjs';
const B = 'lib/b.test.mjs';
const A_OLD = "test('a', () => {});\n";
const B_OLD = "test('b', () => {});\n";
const DOC = 'docs/fixes/2026-10-05-x.md';

function specDoc(regras) {
  return [
    '# Fix: x',
    '',
    '## Especificações',
    '- [ ] **AC-1** — soma · **Sem tabela:** fixture · **Falha:** a conta sai errada',
    '',
    '## Regras',
    ...regras,
    '',
    '## Interface',
    '- _(nenhum)_',
    '',
  ].join('\n');
}

const paths = (doc) => specRemovals(doc).map((r) => r.path);

test('AC-3: several Remove bullets — each one is a removal, with its own reason', () => {
  const doc = specDoc(['- R-1: x', `- **Remove** \`${A}\` — motivo a`, `- **Remove** \`${B}\` - motivo b`]);
  assert.deepEqual(specRemovals(doc), [
    { path: A, reason: 'motivo a' },
    { path: B, reason: 'motivo b' },
  ]);
});

test('AC-3: only top-level bullets of ## Regras count — an indented one does not', () => {
  assert.deepEqual(paths(specDoc(['- R-1: x', `  - **Remove** \`${A}\` — motivo`])), []);
});

test('AC-3: a bullet inside an HTML comment is not a removal (the spec page never shows it)', () => {
  assert.deepEqual(paths(specDoc(['- R-1: x', '<!--', `- **Remove** \`${A}\` — motivo`, '-->'])), []);
  assert.deepEqual(paths(specDoc([`<!-- - **Remove** \`${A}\` — motivo -->`])), []);
});

test('AC-3: a bullet inside a ~~~ fence, or a fence an indented marker does not close, is not a removal', () => {
  assert.deepEqual(paths(specDoc(['~~~', `- **Remove** \`${A}\` — motivo`, '~~~'])), []);
  assert.deepEqual(paths(specDoc(['```', '    ```', `- **Remove** \`${A}\` — motivo`, '```'])), []);
  // After the fence closes, a bullet counts again.
  assert.deepEqual(paths(specDoc(['```', 'x', '```', `- **Remove** \`${A}\` — motivo`])), [A]);
});

test('AC-3: a ### sub-title inside ## Regras stays in it (the fingerprint covers it)', () => {
  assert.deepEqual(paths(specDoc(['- R-1: x', '### Remoções', `- **Remove** \`${A}\` — motivo`])), [A]);
});

test('AC-3: two listed locked tests deleted under the approved spec both stay deleted', () => {
  const root = makeRepo({ [A]: A_OLD, [B]: B_OLD });
  temps.push(root);
  const doc = specDoc(['- R-1: x', `- **Remove** \`${A}\` — motivo a`, `- **Remove** \`${B}\` — motivo b`]);
  write(root, DOC, doc);
  const state = {
    item: 'x',
    slug: 'x',
    type: 'fix',
    flow: 2,
    stage: 'implementation',
    session: 's-1',
    artifacts: { doc: DOC, tests: [] },
    testLock: { files: [A, B], snapshot: snapshotTree(root) },
    specApproved: { fingerprint: rowsFingerprint(doc), interface: '0'.repeat(64) },
  };
  unlinkSync(join(root, A));
  unlinkSync(join(root, B));

  const result = restoreLocked(root, state, 'Bash');

  assert.equal(existsSync(join(root, A)), false);
  assert.equal(existsSync(join(root, B)), false);
  assert.deepEqual(result, { restored: [], failed: [] });
});
