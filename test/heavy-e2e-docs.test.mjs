// Fix e2e-stack-heavy-queue AC-12 — the docs say the e2e now goes through the queue.
// pipeline-essencial AC-7 cut the card `docs/knowledge/pipeline.md` to <= 2,000 words: the e2e step
// of the queue and its `wait-mem --step e2e` now live in the protocol slice validation-mechanic.md
// (the slice the agents read); the card keeps the queue section without the old sentence.
// Run: node --test .claude/hooks/heavy-e2e-docs.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function section(md, title) {
  const lines = md.split('\n');
  const i = lines.findIndex((l) => /^#{2,4} /.test(l) && l.toLowerCase().includes(title.toLowerCase()));
  if (i === -1) return null;
  const level = lines[i].match(/^#+/)[0].length;
  let j = i + 1;
  while (j < lines.length && !(lines[j].match(/^#+ /) && lines[j].match(/^#+/)[0].length <= level)) j++;
  return lines.slice(i, j).join('\n');
}

const s = section(readFileSync(join(REPO, 'docs/knowledge/pipeline.md'), 'utf8'), 'Fila de passos pesados') ?? '';
const mechanic = readFileSync(join(REPO, '.claude/skills/_pipeline/stages/validation-mechanic.md'), 'utf8');
// The exit-76 paragraph of the slice: from its bold heading to the next blank line.
const exit76 = (mechanic.match(/\*\*Exit 76[\s\S]*?(?:\n\n|$)/) ?? [''])[0];

test('e2e-stack-heavy-queue AC-12: the old "red-check e run.mjs não passam por ela" sentence is gone', () => {
  assert.ok(s.length > 0, 'section "Fila de passos pesados" exists');
  assert.doesNotMatch(s, /não passam por ela/);
});

test('e2e-stack-heavy-queue AC-12: e2e is listed among the queue kinds together with run.mjs', () => {
  assert.ok(exit76.length > 0, 'validation-mechanic.md has the "Exit 76" paragraph');
  assert.match(exit76, /`e2e` for `node scripts\/e2e\/run\.mjs`/, 'the step kind `e2e` is node scripts/e2e/run.mjs');
});

test('e2e-stack-heavy-queue AC-12: wait-mem --step e2e is cited', () => {
  assert.match(exit76, /heavy-slot\.mjs wait-mem --step <step>/);
  assert.match(exit76, /`e2e` for `node scripts\/e2e\/run\.mjs`/);
});
