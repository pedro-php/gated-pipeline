// Item gate-mutate-reuse-speedup (run t6) — AC-21: the protocol stages and the pipeline card say
// the new rule. One test per example row; the files are docs, read as text.
// Run: node --test .claude/hooks/gate-mutate-reuse-t6-protocol.test.mjs
import { specRows } from './mutate-incremental-kit.test.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { rowsOf, spans } from './gate-mutate-reuse-t6-kit.test.mjs';
import { HOOKS } from './test-kit.mjs';

const REPO = join(HOOKS, '..', '..');

// Code spans of a cell; a span written with double backticks (`` text with `ticks` ``) is one span.
function needles(cell) {
  const text = String(cell);
  const doubles = [...text.matchAll(/``\s*([\s\S]*?)\s*``/g)].map((m) => m[1]);
  return doubles.length ? doubles : spans(text);
}

for (const row of specRows('gate-mutate-reuse-speedup', 'AC-21')) {
  test(`AC-21.${row.ex}: ${row['arquivo']} says the new rule`, () => {
    const rel = spans(row['arquivo'])[0];
    assert.ok(rel, `"arquivo" names a file: ${row['arquivo']}`);
    const abs = join(REPO, rel);
    assert.ok(existsSync(abs), `${rel} exists`);
    const text = readFileSync(abs, 'utf8');
    const without = needles(row['esperado: não contém']);
    const withs = needles(row['esperado: contém']);
    assert.ok(without.length > 0 && withs.length > 0, 'the row names what it holds and what it lacks');
    for (const s of without) assert.ok(!text.includes(s), `${rel} no longer says "${s}"`);
    for (const s of withs) assert.ok(text.includes(s), `${rel} says "${s}"`);
  });
}
