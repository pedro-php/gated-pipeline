// Fix a1-a2-follow-ups, gate round 1 — AC-3: a Remove bullet is honoured only
// when the approved spec SHOWS it, read from the fingerprinted text alone
// (`## Specifications` + `## Rules`, the bounds `rowsFingerprint` hashes):
// - an unpaired `<!--` or `-->` in `## Rules` leaves no removal (where a
//   renderer stops hiding would depend on text outside the fingerprint);
// - a `## Rules` title that `## Specifications` leaves in code or in a
//   comment is no section start; nor is one that does not come right after
//   `## Specifications` (what sits between is not fingerprinted);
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
const bullet = `- **Remove** \`${A}\` — reason`;

// A spec doc: `above` sits between the title and `## Specifications`, `spec`
// at the end of `## Specifications`, `between` between it and `## Rules`,
// `tail` after `## Interface`.
function specDoc({ rules, spec = [], above = [], between = [], tail = [] }) {
  return [
    '# Fix: x',
    '',
    ...above,
    '## Specifications',
    '- [ ] **AC-1** — sum · **No table:** fixture · **Failure:** the sum comes out wrong',
    '',
    ...spec,
    ...between,
    '## Rules',
    ...rules,
    '',
    '## Interface',
    '- _(none)_',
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
  const doc = specDoc({ rules: [bullet] });
  assert.deepEqual(paths(doc), [A]);
  assert.equal(restoredUnder(doc), false);
});

test('AC-3: an unclosed <!-- in Rules leaves no removal — before or after it — and the test comes back', () => {
  assert.deepEqual(paths(specDoc({ rules: ['<!-- note', bullet] })), []);
  assert.deepEqual(paths(specDoc({ rules: [bullet, '<!-- note'] })), []);
  assert.equal(restoredUnder(specDoc({ rules: ['<!-- note', bullet] })), true);
});

test('AC-3: a --> closing a Rules comment in a later section never switches a removal on after approval', () => {
  const atApproval = specDoc({ rules: ['<!-- note', bullet], tail: ['## Contested rows', '<!-- placeholder -->', ''] });
  const now = specDoc({ rules: ['<!-- note', bullet], tail: ['## Contested rows', '- AC-1.a — contested', ''] });
  assert.equal(rowsFingerprint(now), rowsFingerprint(atApproval), 'the edit is outside the fingerprint');
  assert.deepEqual(paths(atApproval), []);
  assert.deepEqual(paths(now), []);
  assert.equal(restoredUnder(atApproval, now), true);
});

test('AC-3: a stray --> in Rules (no <!-- before it) leaves no removal', () => {
  assert.deepEqual(paths(specDoc({ rules: [bullet, 'the arrow -->'] })), []);
  assert.deepEqual(paths(specDoc({ rules: ['-->', bullet] })), []);
});

test('AC-3: comments that open and close in Rules hide only themselves (the template comment included)', () => {
  assert.deepEqual(paths(specDoc({ rules: ['<!-- note -->', bullet] })), [A]);
  assert.deepEqual(paths(specDoc({ rules: [`${bullet} <!-- note -->`] })), [A]);
  assert.deepEqual(specRemovals(specDoc({ rules: [`${bullet} <!-- note -->`] }))[0].reason, 'reason');
  const template = [
    '<!-- Optional. Invariants that hold for every input, one per bullet: `- **R-n** — <formula>`',
    '     (e.g. `- **R-1** — ∀ order p: total(p) ≥ 0`). Each `R-n` is treated like an AC. -->',
    '- _(no entries)_',
    bullet,
  ];
  assert.deepEqual(paths(specDoc({ rules: template })), [A]);
  // A `<!--` quoted in a code span is prose about comments.
  assert.deepEqual(paths(specDoc({ rules: ['- R-1: an unclosed `<!--` is text', bullet] })), [A]);
});

test('AC-3: a bullet right after a comment on the same line is no list item (the line is an HTML block)', () => {
  assert.deepEqual(paths(specDoc({ rules: [`<!-- note -->${bullet}`] })), []);
});

test('AC-3: a reason hidden in a comment is a blank reason', () => {
  assert.deepEqual(paths(specDoc({ rules: [`- **Remove** \`${A}\` — <!-- reason -->`] })), []);
});

// ------------------------------------------------- the ## Rules title itself

test('AC-3: a ## Rules inside a code fence of Specifications starts no section — no removal, the test comes back', () => {
  const doc = [
    '# Fix: x',
    '',
    '## Specifications',
    '- [ ] **AC-1** — the shape of a removal · **No table:** example · **Failure:** x',
    '',
    FENCE + 'md',
    '## Rules',
    bullet,
    FENCE,
    '',
    '## Rules',
    '- **R-1** — no test is removed',
    '',
    '## Interface',
    '- _(none)_',
    '',
  ].join('\n');
  assert.deepEqual(specRemovals(doc), []);
  assert.equal(restoredUnder(doc), true);
});

test('AC-3: a ## Rules title Specifications leaves inside an open comment is hidden — no removal', () => {
  assert.deepEqual(paths(specDoc({ spec: ['<!-- note'], rules: [bullet] })), []);
  // A comment Specifications opens and closes hides nothing below it.
  assert.deepEqual(paths(specDoc({ spec: ['<!-- note -->'], rules: [bullet] })), [A]);
  // An arrow in Specifications (a closer with no opener) hides nothing.
  assert.deepEqual(paths(specDoc({ spec: ['A --> B'], rules: [bullet] })), [A]);
});

test('AC-3: ## Rules not right after Specifications (unfingerprinted text between) — no removal', () => {
  // A section between the two holds the title in code: the page shows the
  // bullet as code, and the fingerprint does not cover that section.
  assert.deepEqual(paths(specDoc({ between: ['## Notes', FENCE], rules: [bullet, FENCE] })), []);
  assert.deepEqual(paths(specDoc({ between: ['## Notes', '- nothing', ''], rules: [bullet] })), []);
  // A fenced example in Specifications with another heading before the fenced title.
  const fenced = specDoc({ spec: [FENCE + 'md', '## Example'], rules: [bullet, FENCE, '', '## Rules', '- R-1'] });
  assert.deepEqual(paths(fenced), []);
  // No ## Specifications at all.
  assert.deepEqual(paths(['# Fix: x', '', '## Rules', bullet, ''].join('\n')), []);
  // Rules before Specifications.
  const swapped = ['# Fix: x', '', '## Rules', bullet, '', '## Specifications', '- [ ] **AC-1** — x · **No table:** y · **Failure:** z', ''].join('\n');
  assert.deepEqual(paths(swapped), []);
});

test('AC-3: text above ## Specifications is not fingerprinted and never decides a removal', () => {
  // An unclosed fence or comment there would switch a removal on or off with
  // no fingerprint change: it is not read at all.
  assert.deepEqual(paths(specDoc({ above: [FENCE, ''], rules: [bullet] })), [A]);
  assert.deepEqual(paths(specDoc({ above: ['<!-- note', ''], rules: [bullet] })), [A]);
});

// --------------------------------------------- two readings of the fences

test('AC-3: Rules — a fence the comment-blanked reading misses still makes its lines code (raw reading)', () => {
  // `<!--` inside fence 1 is code; fence 2 opens after `-->`; the bullet is
  // code on the page. Blanking `<!--`…`-->` hides fence 1's closer.
  const rules = [FENCE, '<!--', FENCE, 'text -->', FENCE, bullet, FENCE];
  assert.deepEqual(paths(specDoc({ rules })), []);
});

test('AC-3: Rules — a fence the raw reading misses still makes its lines code (comment-blanked reading)', () => {
  // The marker inside the comment opens nothing; the next one opens a fence.
  const rules = ['<!--', FENCE, '-->', FENCE, bullet, FENCE];
  assert.deepEqual(paths(specDoc({ rules })), []);
});

test('AC-3: Specifications — the raw reading alone leaves the ## Rules title in a fence: no removal', () => {
  assert.deepEqual(paths(specDoc({ spec: [FENCE, '<!--', FENCE, 'text -->', FENCE], rules: [bullet] })), []);
});

test('AC-3: Specifications — the comment-blanked reading alone leaves the ## Rules title in a fence: no removal', () => {
  assert.deepEqual(paths(specDoc({ spec: ['<!--', FENCE, '-->', FENCE], rules: [bullet] })), []);
});

// ---------------------------------------------------- how a fence closes

test('AC-3: a fence closes only with the same character — ``` is not closed by ~~~', () => {
  assert.deepEqual(paths(specDoc({ rules: [FENCE, '~~~', bullet, FENCE] })), []);
  assert.deepEqual(paths(specDoc({ rules: ['~~~', FENCE, bullet, '~~~'] })), []);
  assert.deepEqual(paths(specDoc({ rules: ['~~~', 'x', '~~~', bullet] })), [A]);
});

test('AC-3: a fence closes only with a marker at least as long — a longer opener is not closed by a shorter one', () => {
  assert.deepEqual(paths(specDoc({ rules: ['````', FENCE, bullet, '````'] })), []);
  assert.deepEqual(paths(specDoc({ rules: ['~~~~', '~~~', bullet, '~~~~'] })), []);
  assert.deepEqual(paths(specDoc({ rules: [FENCE, 'x', '````', bullet] })), [A]);
  assert.deepEqual(paths(specDoc({ rules: ['````', 'x', '````', bullet] })), [A]);
});
