// Item premutate-server-rapido — AC-17: the protocol stages describe the 3 static passes, the partial
// progress and the worktree lock, without breaking today's pins. One test per row; the files are docs,
// read as text. Each file also stays within the 8192 bytes of a protocol slice. Row d
// (`docs/knowledge/pipeline.md`) checked a card of the source repository, not this plugin, so it is
// left out.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-static-protocol.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { HOOKS } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const REPO = join(HOOKS, '..', '..');
const SLUG = 'premutate-server-rapido';
const SLICE_LIMIT = 8192;
const spans = (cell) => [...String(cell).matchAll(/`([^`]+)`/g)].map((m) => m[1]);

for (const row of specRows('premutate-server-rapido', 'AC-17').filter((r) => r.ex !== 'd')) {
  test(`${SLUG} AC-17.${row.ex}: ${row['file']} says the 3 passes, the progress and the lock`, () => {
    const rel = spans(row['file'])[0];
    assert.ok(rel, `"file" names a file: ${row['file']}`);
    const abs = join(REPO, rel);
    assert.ok(existsSync(abs), `${rel} exists`);
    const text = readFileSync(abs, 'utf8');
    const withs = spans(row['expected: contains']);
    const without = spans(row['expected: does not contain']);
    assert.ok(withs.length > 0 && without.length > 0, 'the row names what the file holds and what it lacks');
    for (const s of withs) assert.ok(text.includes(s), `${rel} says "${s}"`);
    for (const s of without) assert.ok(!text.includes(s), `${rel} does not say "${s}"`);
    for (const s of ['--target', '--exact']) assert.ok(!text.includes(s), `${rel} cites neither --target nor --exact (found ${s})`);
  });
}

// "each slice stays within 8192 bytes": the three protocol stages are slices.
for (const row of specRows('premutate-server-rapido', 'AC-17').filter((r) => spans(r['file'])[0].startsWith('.claude/skills/'))) {
  test(`${SLUG} AC-17.${row.ex}: ${row['file']} stays within ${SLICE_LIMIT} bytes`, () => {
    const rel = spans(row['file'])[0];
    const size = Buffer.byteLength(readFileSync(join(REPO, rel), 'utf8'));
    assert.ok(size > 0 && size <= SLICE_LIMIT, `${rel} has ${size} bytes`);
  });
}
