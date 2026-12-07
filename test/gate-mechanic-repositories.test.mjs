// Fix a1-a2-follow-ups — pins AC-2 (runner over the approved example rows in
// spec-rows/a1-a2-follow-ups.json).
//
// The repositories grep of `conventionGreps` drops the module specifier text
// (the string after `from`, or inside `import(…)` / `require(…)`) from a line
// before testing it; the rest of the line is tested as before. A line that
// only names `prisma.` in a specifier is not flagged; real access, even on the
// same line as an import, still is; a plain string still is.
//
// Each row writes its line into server/src/x/x.module.ts of a throwaway root
// and asks `conventionGreps` for the `repositories` hits of that file.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mechanic-repositories.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { conventionGreps } from './gate-mechanic.mjs';

const require = createRequire(import.meta.url);
const { specRows } = require('../../spec-rows/load.cjs');

const FILE = 'server/src/x/x.module.ts';
const LINE_COL = 'line in `server/src/x/x.module.ts`';
const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

// The code spans of a table cell, in order (a span of N backticks closes on
// the next run of exactly N; a double-backtick span drops one space of padding
// on each side, as markdown does).
function codes(cell) {
  const out = [];
  let i = 0;
  while (i < cell.length) {
    if (cell[i] !== '`') {
      i += 1;
      continue;
    }
    let n = 0;
    while (cell[i + n] === '`') n += 1;
    let j = i + n;
    let close = -1;
    while (j < cell.length) {
      if (cell[j] === '`') {
        let m = 0;
        while (cell[j + m] === '`') m += 1;
        if (m === n) {
          close = j;
          break;
        }
        j += m;
      } else j += 1;
    }
    if (close < 0) break;
    let content = cell.slice(i + n, close);
    if (n > 1 && content.startsWith(' ') && content.endsWith(' ') && content.trim()) content = content.slice(1, -1);
    out.push(content);
    i = close + n;
  }
  return out;
}

// The file a row describes: the row's line, preceded by the head of a
// multi-line import when the cell says the line ends one. Returns the content
// and the 1-based number of the row's line.
function moduleFile(cell) {
  const [line] = codes(cell);
  assert.ok(line, `AC-2: cell without a code span: ${cell}`);
  const head = /multi-line import/.test(cell) ? ['import {', '  PrismaModule,'] : [];
  return { content: [...head, line, ''].join('\n'), lineNo: head.length + 1 };
}

function repositoriesHits(content) {
  const root = mkdtempSync(join(tmpdir(), 'cg-repos-'));
  temps.push(root);
  mkdirSync(dirname(join(root, FILE)), { recursive: true });
  writeFileSync(join(root, FILE), content);
  const out = conventionGreps({ root, files: [FILE], doc: '', tests: [], added: [] });
  assert.ok(Array.isArray(out.repositories), `repositories is a list: ${JSON.stringify(out)}`);
  return out.repositories;
}

for (const row of specRows('a1-a2-follow-ups', 'AC-2')) {
  const cell = row[LINE_COL];
  test(`AC-2.${row.ex}: ${cell} → flagged: ${row['expected: flagged']}`, () => {
    const { content, lineNo } = moduleFile(cell);
    const hits = repositoriesHits(content);
    const ofFile = hits.filter((h) => String(h).startsWith(`${FILE}:`));
    if (row['expected: flagged'] === 'yes') {
      assert.ok(ofFile.includes(`${FILE}:${lineNo}`), `the line is flagged: ${JSON.stringify(hits)}`);
    } else {
      assert.equal(row['expected: flagged'], 'no', `AC-2: unknown expectation ${row['expected: flagged']}`);
      assert.deepEqual(ofFile, [], `nothing in the file is flagged: ${JSON.stringify(hits)}`);
    }
  });
}
