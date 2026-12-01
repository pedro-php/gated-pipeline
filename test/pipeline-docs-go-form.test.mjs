// Fix gate-go-spec-rows — the pipeline docs teach the Go form of the runner (AC-11).
// Rows come from the approved spec. Run: node --test .claude/hooks/pipeline-docs-go-form.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ticks = (cell) => [...cell.matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const TESTS_SLICE = '.claude/skills/_pipeline/stages/tests.md';
const TEST_WRITER = '.claude/agents/test-writer.md';

// Superseded by pipeline-essencial AC-7 (hard cut of the slices): the Go form
// no longer lives in the tests slice; the rule inventory moves "Forma Go" to
// test-writer.md, where rows a/b/f/g still pin it. The slice must point there
// instead (pinned below).
const SUPERSEDED = new Set(['c', 'd', 'e']);

for (const row of specRows('gate-go-spec-rows', 'AC-11')) {
  if (SUPERSEDED.has(row.ex)) continue;
  test(`AC-11.${row.ex}: ${row['arquivo']} contains ${row['esperado: contém']}`, () => {
    const text = readFileSync(join(ROOT, ticks(row['arquivo'])[0]), 'utf8');
    assert.ok(text.includes(ticks(row['esperado: contém'])[0]));
  });
}

// pipeline-essencial AC-7: the tests slice keeps the Go form only as a pointer
// to test-writer.md, which holds the full rule.
test('gate-go-spec-rows AC-11 (pipeline-essencial AC-7): stages/tests.md points the Go form of the runner to test-writer.md', () => {
  const text = readFileSync(join(ROOT, TESTS_SLICE), 'utf8').replace(/\s+/g, ' ');
  const at = text.indexOf('**Go form** of the row runner (`gateway-go`)');
  assert.ok(at >= 0, `${TESTS_SLICE} names the Go form of the row runner`);
  const sentenceEnd = text.indexOf('. ', at);
  const sentence = text.slice(at, sentenceEnd < 0 ? undefined : sentenceEnd);
  assert.ok(sentence.includes(`\`${TEST_WRITER}\``), `${TESTS_SLICE}: Go form points to ${TEST_WRITER} — ${sentence}`);
});

// red-check credits `// <slug> AC-n` only within the 5 lines directly above the
// top-level `func TestX(` (gate-go-spec-rows AC-5): test-writer.md says where it goes
// (the tests slice delegates the Go form to it, pipeline-essencial AC-7).
test('gate-go-spec-rows AC-11: test-writer.md places `// <slug> AC-n` within the 5 lines directly above the top-level `func TestX(`', () => {
  const placement = 'on its own line within the 5 lines directly above the top-level `func TestX(`';
  const text = readFileSync(join(ROOT, TEST_WRITER), 'utf8').replace(/\s+/g, ' ');
  const at = text.indexOf('the comment `// <slug> AC-n`');
  assert.ok(at >= 0, `${TEST_WRITER} offers the comment \`// <slug> AC-n\``);
  const near = text.slice(at, at + 260);
  assert.ok(near.includes(placement), `${TEST_WRITER}: the comment comes with its placement — ${near}`);
  assert.ok(near.includes('inside the test body it credits nothing'), `${TEST_WRITER}: ${near}`);
});
