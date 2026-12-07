// Fix a1-a2-follow-ups — pins AC-3 (runner over the approved example rows in
// spec-rows/a1-a2-follow-ups.json).
//
// `restoreLocked` leaves a deleted locked test ABSENT when the approved spec
// lists its path under `## Rules` as `- **Remove** `<path>` — <reason>` AND
// the doc's current `rowsFingerprint` equals `state.specApproved.fingerprint`.
// Format (`specRemovals`, new export of state.mjs): one bullet per file,
// separator `—` or `-`, a reason with at least one non-blank character, the
// path compared EXACTLY with the `testLock.files` entry. Every other case is
// today's behaviour: the test comes back. A listed test that was CHANGED
// (exists with other content) comes back too.
//
// Each row builds a throwaway repo with two locked tests photographed by
// `snapshotTree`, a spec doc at `state.artifacts.doc`, plays the row's file
// state on disk and calls `restoreLocked(root, state)` in-process.
// `specRemovals` is read through the module namespace so that its absence is
// an assertion failure, never a TypeError.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/lock-restore-remove.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rmSync, unlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, write, read } from './test-kit.mjs';
import { snapshotTree } from './gate-diff.mjs';
import { rowsFingerprint } from './spec-rows.mjs';
import * as stateModule from './state.mjs';

const require = createRequire(import.meta.url);
const { specRows } = require('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const A = 'lib/a.test.mjs';
const B = 'lib/b.test.mjs';
const A_OLD = "import { test } from 'node:test';\ntest('a', () => {});\n";
const B_OLD = "import { test } from 'node:test';\ntest('b', () => {});\n";
const DOC = 'docs/fixes/2026-10-05-x.md';
const STATE = '.claude/state/current.json';
const REASON = 'AC-9 was retired by the spec';

// The `## Rules` / `## Decisions` bodies a row's "path listed in Rules"
// cell describes. An unknown cell throws: a typo never runs a vacuous case.
function listingOf(cell) {
  const bullet = (path, sep = '—', reason = REASON) => `- **Remove** \`${path}\` ${sep} ${reason}`;
  const plainRule = '- R-1: addition is commutative';
  if (cell === 'yes, with a reason') return { rules: [plainRule, bullet(A)], decisions: [] };
  if (cell === 'no') return { rules: [plainRule], decisions: [] };
  if (cell.includes('reason with only spaces')) return { rules: [plainRule, bullet(A, '—', '   ')], decisions: [] };
  if (cell.includes('outside Rules')) return { rules: [plainRule], decisions: [bullet(A)] };
  if (cell === 'another file listed') return { rules: [plainRule, bullet(B)], decisions: [] };
  if (cell.includes('`./`')) return { rules: [plainRule, bullet(`./${A}`)], decisions: [] };
  if (cell.includes('`-` separator')) return { rules: [plainRule, bullet(A, '-')], decisions: [] };
  if (cell.includes('code block')) return { rules: [plainRule, '```text', bullet(A), '```'], decisions: [] };
  throw new Error(`AC-3: unknown listing cell: ${cell}`);
}

// A spec doc with one AC example table (`cell` is one of its cells, so the
// rows fingerprint can be made to differ) and the row's Rules / Decisions.
function specDoc({ rules, decisions }, cell = '3') {
  return [
    '# Fix: x',
    '',
    '## Specifications',
    '**Acceptance criteria**',
    '- [ ] **AC-1** — adds two numbers · **Failure:** the sum comes out wrong',
    '',
    '  | ex | a | b | expected |',
    '  |---|---|---|---|',
    `  | a | 1 | 2 | ${cell} |`,
    '  | b | 2 | 2 | 4 |',
    '',
    '## Rules',
    ...rules,
    '',
    '## Interface',
    '- _(none)_',
    '',
    '## Decisions',
    ...(decisions.length ? decisions : ['- _(no entries)_']),
    '',
  ].join('\n');
}

// The approval a row's "spec" cell describes, for the doc as it is now.
function approvalOf(cell, listing, doc) {
  if (cell === 'approved, unchanged') return { fingerprint: rowsFingerprint(doc), interface: '0'.repeat(64) };
  if (cell === 'not approved') return undefined;
  if (cell === 'changed after approval') {
    const approved = rowsFingerprint(specDoc(listing, '99'));
    assert.notEqual(approved, rowsFingerprint(doc), 'fixture: the approved doc and the current doc have different fingerprints');
    return { fingerprint: approved, interface: '0'.repeat(64) };
  }
  throw new Error(`AC-3: unknown spec cell: ${cell}`);
}

// Plays the row's "file state" on A.
function playFileState(root, cell) {
  if (cell === 'deleted' || cell === 'this one deleted') {
    unlinkSync(join(root, A));
    return;
  }
  if (cell === 'modified') {
    write(root, A, "test('a', () => { /* weakened */ });\n");
    return;
  }
  throw new Error(`AC-3: unknown file-state cell: ${cell}`);
}

function lockedItem(doc, specApproved) {
  const root = makeRepo({ [A]: A_OLD, [B]: B_OLD, 'lib/a.mjs': 'export const a = 1;\n' });
  temps.push(root);
  write(root, DOC, doc);
  const state = {
    item: 'x',
    slug: 'x',
    type: 'fix',
    flow: 2,
    stage: 'implementation',
    session: 's-1',
    created: '2026-10-05',
    artifacts: { doc: DOC, tests: [] },
    touched: new Date().toISOString(),
    testLock: { files: [A, B], snapshot: snapshotTree(root) },
    ...(specApproved ? { specApproved } : {}),
  };
  write(root, STATE, JSON.stringify(state, null, 2) + '\n');
  return { root, state };
}

// The rows whose listing is a well-formed Remove of A inside `## Rules`.
const LISTS_A = new Set(['yes, with a reason', 'yes, `-` separator']);

for (const row of specRows('a1-a2-follow-ups', 'AC-3')) {
  const listingCell = row['path listed in Rules'];
  test(`AC-3.${row.ex}: listed ${listingCell} · file ${row['file state']} · spec ${row['spec']} → ${row['expected: file']}`, () => {
    const listing = listingOf(listingCell);
    const doc = specDoc(listing);
    const { root, state } = lockedItem(doc, approvalOf(row['spec'], listing, doc));
    playFileState(root, row['file state']);

    stateModule.restoreLocked(root, state, 'Bash');

    const expected = row['expected: file'];
    if (expected === 'stays deleted') {
      assert.equal(existsSync(join(root, A)), false, `${A} stays deleted: the approved spec removed it`);
    } else {
      assert.equal(expected, 'restored', `AC-3: unknown expectation ${expected}`);
      assert.equal(read(root, A), A_OLD, `${A} is back to its locked content`);
    }
    assert.equal(read(root, B), B_OLD, `${B} (untouched) stays as it was`);

    // The parse behind the decision: `specRemovals(doc)` of state.mjs.
    assert.equal(typeof stateModule.specRemovals, 'function', 'state.mjs exports specRemovals(doc) (## Interface)');
    const removals = stateModule.specRemovals(doc);
    assert.ok(Array.isArray(removals), `specRemovals returns a list: ${JSON.stringify(removals)}`);
    const ofA = removals.filter((r) => r?.path === A);
    if (LISTS_A.has(listingCell)) {
      assert.equal(ofA.length, 1, `the Remove bullet of ${A} is parsed: ${JSON.stringify(removals)}`);
      assert.equal(String(ofA[0].reason).trim(), REASON);
    } else {
      assert.deepEqual(ofA, [], `no valid Remove of ${A}: ${JSON.stringify(removals)}`);
    }
  });
}
