// Fix gate-followups — Defect 3, the conditional idiom of the db-specs in
// `gate-diff.mjs weakened` (`weakenedHits`):
//   AC-6  a line of a `*.db-spec.ts` that, read as code, is exactly
//         `const <name> = dbTestsEnabled() ? describe : describe.skip` (`;`
//         optional) is not flagged — new or existing file, renamed idiom
//   AC-7  every other variation is still `skip-added`
//   AC-8  the idiom's names are aliases: `<alias>.skip(` / `.only(` /
//         `.todo(` added is `skip-added`; calling it or `.each` is not
//
// Runners over the approved rows (spec-rows/gate-followups.json). Each row is
// a window of two photographs (snapshotTree) of a throwaway repo: the file as
// it was (`before`) and with the row's line added.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-followups-idiom.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rmSync } from 'node:fs';
import { makeRepo, write } from './test-kit.mjs';
import { snapshotTree, weakenedHits } from './gate-diff.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
// The text of a cell that is one code span (markdown `\|` is a literal `|`).
const lineOf = (cell) => {
  const s = spans(cell);
  assert.ok(s.length >= 1, `a code span in the cell: ${cell}`);
  return s[0].replaceAll('\\|', '|');
};

const LINE = 'added line';
// The idiom as the approved table writes it: the first AC-6 row whose added
// line is a plain code span.
const IDIOM = lineOf(specRows('gate-followups', 'AC-6').find((r) => /^`[^`]+`$/.test(String(r[LINE]).trim()))[LINE]);

// The body every fixture db-spec carries (nothing in it is weakened).
const BODY = ["describe('order', () => {", "  it('reads', () => {", '    expect(1).toBe(1);', '  });', '});', ''];
const HEAD = ["import { dbTestsEnabled } from '../../test/db/test-prisma';", ''];

// One window: the file `before` (null = absent) → `after`. Returns the hits
// of `path` and the 1-based number of `focus` (a line of `after`).
function window(path, before, after) {
  const root = makeRepo({ 'server/src/o/other.ts': 'export const o = 1;\n' });
  temps.push(root);
  if (before !== null) write(root, path, before);
  const from = snapshotTree(root);
  write(root, path, after);
  const to = snapshotTree(root);
  return weakenedHits(root, from, to).filter((h) => h.path === path);
}

const lines = (list, eol = '\n') => list.join(eol);

// The "before" cell of AC-6 → the file before, and how the row's line goes in.
function ac6Files(before, added) {
  const c = String(before).trim();
  if (c === 'did not exist') return { before: null, after: lines([...HEAD, added, ...BODY]) };
  if (c === 'existed without the line') return { before: lines([...HEAD, ...BODY]), after: lines([...HEAD, added, ...BODY]) };
  const renamed = /^existed with `const (\w+) = …`, renamed to `(\w+)`$/.exec(c);
  if (renamed) {
    const old = IDIOM.replace(/^const \w+ /, `const ${renamed[1]} `);
    assert.ok(added.startsWith(`const ${renamed[2]} `), `fixture: the added line is the renamed idiom: ${added}`);
    return { before: lines([...HEAD, old, ...BODY]), after: lines([...HEAD, added, ...BODY]) };
  }
  return assert.fail(`"before" not understood: ${before}`);
}

// The "added line" cell → the added line, or the idiom in a described form.
function addedLine(cell) {
  const c = String(cell).trim();
  if (/^`[^`]+`$/.test(c)) return { line: lineOf(c), eol: '\n' };
  if (c === 'the idiom separated by tabs') return { line: IDIOM.split(' ').join('\t'), eol: '\n' };
  if (c === 'the idiom with a CRLF line ending') return { line: IDIOM, eol: '\r\n' };
  return assert.fail(`added line not understood: ${cell}`);
}

const kinds = (hits) => [...new Set(hits.map((h) => h.kind))].sort();
function expectHits(hits, cell, lineNo) {
  const want = String(cell).trim();
  if (want === 'none') return assert.deepEqual(hits, [], 'no hit of any kind');
  const kind = spans(want)[0];
  assert.ok(kind, `expected kind in a code span: ${cell}`);
  assert.ok(
    hits.some((h) => h.kind === kind && h.line === lineNo),
    `${kind} on line ${lineNo}: ${JSON.stringify(hits)}`,
  );
}

// ---------------------------------------------------------------------- AC-6

for (const row of specRows('gate-followups', 'AC-6')) {
  test(`AC-6.${row.ex}: ${row.file}, before ${row.before}, + ${row[LINE]} → ${row['expected: flags']}`, () => {
    const [path] = spans(row.file);
    const { line, eol } = addedLine(row[LINE]);
    const files = ac6Files(row.before, line);
    const after = eol === '\n' ? files.after : files.after.split('\n').join(eol);
    const before = files.before === null || eol === '\n' ? files.before : files.before.split('\n').join(eol);
    const hits = window(path, before, after);
    expectHits(hits, row['expected: flags'], HEAD.length + 1);
  });
}

// ---------------------------------------------------------------------- AC-7

// "(the idiom split over 3 lines)": the idiom split before `?` and `:`; the
// row's span is its last line.
function ac7Added(cell) {
  const c = String(cell).trim();
  const line = lineOf(c);
  if (/split over (\d+) lines/.test(c)) {
    const n = Number(/split over (\d+) lines/.exec(c)[1]);
    const parts = IDIOM.split(/ (?=[?:] )/);
    assert.equal(parts.length, n, `fixture: the idiom splits in ${n} lines`);
    const split = parts.map((p, i) => (i === 0 ? p : `  ${p}`));
    assert.equal(split[split.length - 1], line, `fixture: the row's span is the last line of the split idiom: ${line}`);
    return { added: split, focus: split.length - 1 };
  }
  return { added: [line], focus: 0 };
}

for (const row of specRows('gate-followups', 'AC-7')) {
  test(`AC-7.${row.ex}: ${row.file} + ${row[LINE]} → ${row['expected: flags']}`, () => {
    const [path] = spans(row.file);
    const { added, focus } = ac7Added(row[LINE]);
    const hits = window(path, null, lines([...HEAD, ...added, ...BODY]));
    expectHits(hits, row['expected: flags'], HEAD.length + 1 + focus);
  });
}

// ---------------------------------------------------------------------- AC-8

const ALIASES = 'idioms in the file';
function aliasesOf(cell) {
  const c = String(cell).trim();
  if (c === 'none') return [];
  const names = spans(c);
  assert.ok(names.length >= 1, `alias names in code spans: ${cell}`);
  return names;
}

for (const row of specRows('gate-followups', 'AC-8')) {
  test(`AC-8.${row.ex}: idioms ${row[ALIASES]} + ${row[LINE]} → ${row['expected: flags']}`, () => {
    const path = 'server/src/o/order.db-spec.ts';
    const idioms = aliasesOf(row[ALIASES]).map((n) => IDIOM.replace(/^const \w+ /, `const ${n} `));
    const before = [...HEAD, ...idioms, '', ...BODY];
    const line = lineOf(row[LINE]);
    const after = [...before.slice(0, -1), line, ''];
    const hits = window(path, lines(before), lines(after));
    expectHits(hits, row['expected: flags'], after.length - 1);
  });
}
