// Fix a1-a2-follow-ups, gate round 1 — AC-3 × `gate-diff.mjs weakened`: the
// deletion of a locked test the approved spec removes (the decision
// `restoreLocked` leaves it deleted by, `removedBySpec` of state.mjs) comes
// out `justified`, with justification `removido pela spec: <motivo>` — not an
// unjustified `file-deleted` that FAILs the gate on the first real use of
// `- **Remove**`. Everything else is judged as before: a spec changed since
// the approval, a path not in `testLock.files`, or any other weakening of the
// listed file stays unjustified.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-diff-remove.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync, unlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, write } from './test-kit.mjs';
import { snapshotTree } from './gate-diff.mjs';
import { rowsFingerprint } from './spec-rows.mjs';
import { restoreLocked } from './state.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const A = 'lib/a.test.mjs';
const A_OLD = "test('a', () => {\n  assert.equal(1, 1);\n});\n";
const DOC = 'docs/fixes/2026-10-05-x.md';
const STATE_FILE = '.claude/state/current.json';
const REASON = 'o AC-9 foi aposentado pela spec';

function specDoc({ regras = [`- **Remove** \`${A}\` — ${REASON}`], ac = 'soma' } = {}) {
  return [
    '# Fix: x',
    '',
    '## Especificações',
    `- [ ] **AC-1** — ${ac} · **Sem tabela:** fixture · **Falha:** a conta sai errada`,
    '',
    '## Regras',
    '- R-1: x',
    ...regras,
    '',
    '## Interface',
    '- _(nenhum)_',
    '',
  ].join('\n');
}

// A repo with A locked and photographed, `docAtApproval` approved and
// `docNow` on disk; `change(root, state)` plays the row on the tree, then
// round 1 is photographed and `gate-diff.mjs weakened` runs in the repo.
function weakened({ docNow = specDoc(), docAtApproval = docNow, locked = [A], change }) {
  const root = makeRepo({ [A]: A_OLD, 'lib/a.mjs': 'export const a = 1;\n' });
  temps.push(root);
  write(root, DOC, docNow);
  const state = {
    item: 'x',
    slug: 'x',
    type: 'fix',
    flow: 2,
    stage: 'implementation',
    session: 's-1',
    created: '2026-10-05',
    artifacts: { doc: DOC, tests: [] },
    testLock: { files: locked, snapshot: snapshotTree(root) },
    specApproved: { fingerprint: rowsFingerprint(docAtApproval), interface: '0'.repeat(64) },
  };
  change(root, state);
  state.stage = 'validation';
  state.gate = { round: 1, snapshots: [snapshotTree(root)] };
  write(root, STATE_FILE, JSON.stringify(state, null, 2) + '\n');
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'gate-diff.mjs'), 'weakened'], { cwd: root, encoding: 'utf8' });
  let out = null;
  try {
    out = JSON.parse(r.stdout);
  } catch {
    assert.fail(`gate-diff printed no JSON (exit ${r.status}): ${r.stderr}`);
  }
  return { status: r.status, out };
}

const deleteA = (root) => unlinkSync(join(root, A));
const fileDeleted = { path: A, kind: 'file-deleted', line: null, text: '' };

test('AC-3: removido pela spec — the deletion lock-restore leaves in place is a justified weakening', () => {
  const { status, out } = weakened({
    change(root, state) {
      deleteA(root);
      assert.deepEqual(restoreLocked(root, state, 'Bash'), { restored: [], failed: [] });
      assert.equal(existsSync(join(root, A)), false, 'lock-restore leaves the spec removal deleted');
    },
  });
  assert.deepEqual(out.hits, [fileDeleted]);
  assert.deepEqual(out.unjustified, []);
  assert.deepEqual(out.justified, [{ ...fileDeleted, justification: `removido pela spec: ${REASON}`, newThisRound: false }]);
  assert.equal(status, 0);
});

test('AC-3: removido pela spec — a path listed twice is justified by its first reason', () => {
  const docNow = specDoc({ regras: [`- **Remove** \`${A}\` — primeiro`, `- **Remove** \`${A}\` — segundo`] });
  const { status, out } = weakened({ docNow, change: deleteA });
  assert.deepEqual(out.justified.map((h) => h.justification), ['removido pela spec: primeiro']);
  assert.equal(status, 0);
});

test('AC-3: spec changed after the approval — the deletion stays an unjustified weakening', () => {
  const { status, out } = weakened({ docAtApproval: specDoc({ ac: 'subtrai' }), change: deleteA });
  assert.deepEqual(out.justified, []);
  assert.deepEqual(out.unjustified, [fileDeleted]);
  assert.equal(status, 1);
});

test('AC-3: a listed path that is not in testLock.files justifies nothing', () => {
  const { status, out } = weakened({ locked: ['lib/b.test.mjs'], change: deleteA });
  assert.deepEqual(out.justified, []);
  assert.deepEqual(out.unjustified, [fileDeleted]);
  assert.equal(status, 1);
});

test('AC-3: a listed locked test that was changed, not deleted — its weakening is judged as before', () => {
  const { status, out } = weakened({
    change: (root) => write(root, A, "test('a', () => {\n});\n"),
  });
  assert.deepEqual(out.justified, []);
  assert.deepEqual(
    out.unjustified.map((h) => h.kind),
    ['assertion-removed']
  );
  assert.equal(status, 1);
});

test('AC-3: a deleted locked test the spec does not list stays an unjustified weakening', () => {
  const { status, out } = weakened({ docNow: specDoc({ regras: [] }), change: deleteA });
  assert.deepEqual(out.justified, []);
  assert.deepEqual(out.unjustified, [fileDeleted]);
  assert.equal(status, 1);
});
