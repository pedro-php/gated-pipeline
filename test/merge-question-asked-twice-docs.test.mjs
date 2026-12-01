// Fix merge-question-asked-twice — AC-5: the merge docs state the new flow.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/merge-question-asked-twice-docs.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const tick = (cell) => /`([^`]+)`/.exec(cell)[1];

// pipeline-essencial AC-7 cut the merge slice; its inventory row "Corrigir conflito na worktree
// ANTES da aprovação; nunca merge de development após aprovar" keeps the rule in the same file,
// reworded ("BEFORE the approval — never merge development into the branch after it").
// Re-anchored per row: same rule, new wording, still an exact substring.
const REANCHORED = {
  a: 'never merge development into the branch after it',
};

for (const row of specRows('merge-question-asked-twice', 'AC-5')) {
  test(`AC-5.${row.ex}: ${tick(row.arquivo)} states the phrase and cites okfResolved`, () => {
    const text = readFileSync(join(ROOT, tick(row.arquivo)), 'utf8');
    const phrase = REANCHORED[row.ex] ?? tick(row['esperado: frase']);
    assert.ok(text.includes(phrase), `phrase: ${phrase}`);
    if (row.ex in REANCHORED) assert.match(text, /BEFORE the approval/, 'fix comes before approval');
    assert.ok(text.includes('okfResolved'), 'cites okfResolved');
  });
}
