// Fix gate-followups — Defect 4, AC-13: `summary-facts.mjs` ›
// `integrity.weakening` (from `testLock.snapshot` to the current tree) uses the
// base rule of AC-10, with `testLock.base` at the origin and, at the
// destination, the merge-base of the moment. A file only the merge changed is
// not in `weakening.files`, nor is the db-spec idiom of AC-6.
//
// Runner over the approved rows (spec-rows/gate-followups.json). The item is
// walked by `wf.mjs` to `implementation` (the lock photograph); `testLock.base`
// holds the fork point of that moment (the value AC-9 records — written here
// so this file pins summary-facts alone).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-followups-facts-window.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  newItem,
  mergeBase,
  advanceDev,
  mergeDev,
  factsCli,
  write,
  state,
  patchState,
  spans,
  onlyCode,
  cleanup,
  SPEC_BASE,
  dropLine,
} from './gate-followups-kit.test.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
after(cleanup);

const IDIOM = onlyCode(specRows('gate-followups', 'AC-6').find((r) => /^`[^`]+`$/.test(String(r['added line']).trim()))['added line']);
// Tests on `development` before the item: one the merge will touch, one the item owns.
const MERGED = 'server/src/o/other.spec.ts';
const OWN = 'server/src/i/own.spec.ts';

function devRemovesAssertion(root, path) {
  advanceDev(root, (r) => {
    dropLine(r, path, 'expect(1)');
    write(r, 'docs/development-note.md', '# note\n');
  });
  mergeDev(root);
}

// "what changed since `testLock.snapshot`" → the change, applied after the lock.
function apply(root, cell) {
  const c = String(cell).trim();
  if (/^only tests brought by a merge of `development` \(assertions removed there\)$/.test(c)) return devRemovesAssertion(root, MERGED);
  if (/^new item db-spec with the idiom$/.test(c)) {
    return write(root, 'server/src/i/new.db-spec.ts', [IDIOM, "suite('x', () => {", "  it('y', () => {", '    expect(1).toBe(1);', '  });', '});', ''].join('\n'));
  }
  const merged = /^merge of `development` and, after it, the item removed an `expect\(` from `([^`]+)`$/.exec(c);
  if (merged) {
    devRemovesAssertion(root, merged[1]);
    return dropLine(root, merged[1], 'expect(2)');
  }
  const own = /^the item removed an `expect\(` from `([^`]+)`$/.exec(c);
  if (own) return dropLine(root, own[1], 'expect(1)');
  return assert.fail(`"what changed" not understood: ${cell}`);
}

const COL = 'what changed since `testLock.snapshot`';
for (const row of specRows('gate-followups', 'AC-13')) {
  test(`AC-13.${row.ex}: ${row[COL]} → files ${row['expected: `weakening.files`']}, applies ${row['expected: `weakening.applies`']}`, { timeout: 300000 }, () => {
    const { root } = newItem({ [MERGED]: SPEC_BASE, [OWN]: SPEC_BASE });
    const st = state(root);
    assert.ok(st?.testLock?.snapshot, 'fixture: the lock photograph exists');
    const lockBase = mergeBase(root);
    patchState(root, (s) => (s.testLock.base = lockBase));
    apply(root, row[COL]);
    const r = factsCli(root);
    const w = r.json?.integrity?.weakening;
    assert.ok(w, `summary-facts prints integrity.weakening: ${r.stderr}${(r.stdout ?? '').slice(0, 400)}`);
    assert.deepEqual(w.files, JSON.parse(onlyCode(row['expected: `weakening.files`'])), `weakening.files: ${JSON.stringify(w)}`);
    assert.equal(w.applies, JSON.parse(spans(row['expected: `weakening.applies`'])[0]), `weakening.applies: ${JSON.stringify(w)}`);
  });
}
