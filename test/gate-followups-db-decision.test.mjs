// Fix gate-followups — Defect 1, AC-1: `dbTestDecision` runs `test:db` when
// the item's diff holds a `*.repository.ts`, a `*.db-spec.ts` under `server/`,
// anything under `server/prisma/` or under `server/test/db/` (deleted files
// included); otherwise `no repository changed`.
//
// Runner over the approved rows (spec-rows/gate-followups.json): each row is
// one changed file (or none) handed to `dbTestDecision` with a reachable DB.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-followups-db-decision.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dbTestDecision } from './gate-mechanic.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
// "`a`" → "a"; "`true`"/"`null`" → JSON value.
const value = (cell) => {
  const [raw] = spans(cell);
  assert.ok(raw !== undefined, `cell has a code span: ${cell}`);
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
};

// The "changed file" cell: one path in a code span (a deleted file is still
// a path of the diff), or no file at all.
function changedFiles(cell) {
  if (/no file/.test(cell)) return [];
  const paths = spans(cell);
  assert.equal(paths.length, 1, `one path in the cell: ${cell}`);
  return paths;
}

for (const row of specRows('gate-followups', 'AC-1')) {
  const cell = row['changed file'];
  test(`AC-1.${row.ex}: ${cell} → run ${row['expected: run']}, reason ${row['expected: reason']}`, () => {
    const files = changedFiles(cell);
    const got = dbTestDecision({ files, dbReachable: true });
    assert.equal(got.run, value(row['expected: run']), `run: ${JSON.stringify(got)}`);
    assert.equal(got.reason, value(row['expected: reason']), `reason: ${JSON.stringify(got)}`);
  });
}
