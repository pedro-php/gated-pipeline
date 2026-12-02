// Fix gate-go-spec-rows — the SPEC_ROWS_JSON bridge is retired (AC-9).
// Rows come from the approved spec. Rows d to j checked the source repository's own Go
// files, not the engine, so only a, b and c run here.
// Run: node --test .claude/hooks/go-bridge-retired.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { specRows } = require('../../spec-rows/load.cjs');
const ROOT = fileURLToPath(new URL('../../', import.meta.url));

// Backtick-quoted tokens of a cell, in order.
const ticks = (cell) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);

function walk(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}
const read = (p) => readFileSync(p, 'utf8');
const goFiles = (dir) => walk(join(ROOT, dir)).filter((p) => p.endsWith('.go'));

const count = (text, needle) => text.split(needle).length - 1;
const rows = specRows('gate-go-spec-rows', 'AC-9').filter((r) => ['a', 'b', 'c'].includes(r.ex));

for (const row of rows) {
  const cell = row['what is checked'];
  const want = row['expected'];
  test(`AC-9.${row.ex}: ${cell}`, () => {
    const t = ticks(cell);
    switch (row.ex) {
      case 'a':
        assert.equal(want, 'absent');
        assert.equal(existsSync(join(ROOT, t[0])), false, `${t[0]} still exists`);
        break;
      case 'b':
      case 'c': {
        let total = 0;
        for (const d of [t[1], t[2]]) for (const f of goFiles(d)) total += count(read(f), t[0]);
        assert.equal(total, Number(want), `${t[0]} occurrences in ${t[1]} and ${t[2]}`);
        break;
      }
      default:
        assert.fail(`row ${row.ex} has no interpretation`);
    }
  });
}
