// Fix esc-funil-followups, run `hooks` — AC-5/AC-6/R-1: the summary page joins the
// justified new test files in one line, so the doc's bullets keep their room.
// Run: node --test .claude/hooks/summary-page.justificados.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import { justifiedFilesLine, renderPage, visibleText, ACHADOS_TEXT_MAX } from './summary-page.mjs';
import { decide } from './summary-facts.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const NONE = /^\((none|empty)\)$/;
const isNone = (cell) => NONE.test(String(cell).trim());
const asLines = (v) => (Array.isArray(v) ? v : v ? String(v).split('\n') : []);

// "frontend/x — m1 · (empty file) — m2" | "11 files, each with a 200-character reason"
// | "11 (a 200-character reason each)" | "1 (a 40-character reason)"
function justifiedFrom(cell) {
  if (isNone(cell)) return [];
  const gen = /^(\d+)\D+?(\d+)-character/.exec(cell);
  if (gen) {
    return Array.from({ length: Number(gen[1]) }, (_, i) => ({
      file: `src/gen/file-${i}.test.ts`,
      reason: 'm'.repeat(Number(gen[2])),
    }));
  }
  return cell.split(' · ').map((c) => {
    const [file, reason] = c.split(' — ');
    return { file: /^\(empty file\)$/.test(file) ? '' : file, reason };
  });
}

for (const row of specRows('esc-funil-followups', 'AC-5')) {
  test(`esc-funil-followups AC-5.${row.ex}: justified ${row.justified} → lines`, () => {
    const want = isNone(row['expected: lines']) ? [] : [row['expected: lines']];
    assert.deepEqual(asLines(justifiedFilesLine({ justifiedFiles: justifiedFrom(row.justified) })), want);
  });
}

const baseFacts = () => ({
  type: 'fix',
  base: { ref: 'development' },
  gate: { verdict: 'PASS', scope: 'all', rows: [] },
  acEvidence: [],
  missing: [],
  testLock: { blocked: 0, unlocks: [], appends: [] },
});

function findingsText(html) {
  const start = html.indexOf('<h2>Findings and next steps</h2>');
  assert.ok(start >= 0, 'the findings section is on the page');
  const end = html.indexOf('</section>', start);
  return visibleText(html.slice(start, end));
}

const bulletOf = (i, len) => `B${i}`.padEnd(len, 'x');

for (const row of specRows('esc-funil-followups', 'AC-6')) {
  test(`esc-funil-followups AC-6.${row.ex}: justified ${row.justified}, bullets ${row['doc bullets']}`, () => {
    const [, n, len] = /^(\d+) × (\d+) characters/.exec(row['doc bullets']);
    const findings = Array.from({ length: Number(n) }, (_, i) => bulletOf(i + 1, Number(len)));
    const f = { ...baseFacts(), justifiedFiles: justifiedFrom(row.justified) };
    const html = renderPage(
      { ...f, item: 'x', flow: 2, decision: decide(f), prose: { summary: 'summary', changed: ['changed'], findings }, integrity: {} },
      '',
    );
    const text = findingsText(html);
    const whole = findings.filter((b) => text.includes(b)).length;
    const want = row['expected: whole bullets'];
    const all = /^all (\d+)$/.exec(want);
    if (all) assert.equal(whole, Number(all[1]), `all ${all[1]} bullets whole`);
    else {
      assert.equal(whole, 2, 'the 1st and the 2nd whole, the 3rd cut');
      assert.ok(text.includes(findings[0]) && text.includes(findings[1]));
      assert.ok(!text.includes(findings[2]), 'the 3rd is cut');
    }
    assert.equal(row['expected: section text ≤ 1000'], 'yes');
    assert.ok(Array.from(text).length <= ACHADOS_TEXT_MAX, `section text ${Array.from(text).length} <= ${ACHADOS_TEXT_MAX}`);
  });
}

// R-1 — a fixed set of lists, written by hand.
const ok = (file, reason = 'm') => ({ file, reason });
const LISTS = [
  undefined,
  null,
  'not an array',
  { file: 'a' },
  42,
  [],
  [ok('a')],
  [ok('a'), ok('a')],
  [ok('a'), ok('b'), ok('c')],
  [null, undefined, 'x', 7, ok('a')],
  [null, undefined, 'x', 7, ok('a'), ok('b')],
  [ok(''), ok('a')],
  [{ file: 5 }, { file: null }, { file: ['a'] }, ok('a'), ok('b')],
  [{ file: 'a' }, { file: 'b' }],
  Array.from({ length: 30 }, (_, i) => ok(`f${i}`, 'z'.repeat(300))),
];

test('R-1: justifiedFilesLine gives at most one line; N>=2 carries the count of non-empty string files', () => {
  for (const j of LISTS) {
    const got = justifiedFilesLine({ justifiedFiles: j });
    assert.ok(got.length <= 1, `at most one line for ${JSON.stringify(j)}`);
    const n = Array.isArray(j) ? j.filter((x) => x && typeof x.file === 'string' && x.file).length : 0;
    if (n >= 2) {
      assert.deepEqual(got, [`New test files justified: ${n} (files and reasons in "New test files" in the doc)`]);
    } else assert.equal(got.length, n);
  }
  assert.deepEqual(justifiedFilesLine({}), []);
  assert.deepEqual(justifiedFilesLine(undefined), []);
});
