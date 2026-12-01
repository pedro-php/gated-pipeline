// Fix heavy-step-oom-auto-resume — AC-11 (the protocol tells the agent what to
// do with a memory kill) and AC-12 (guard-stage denies setting HEAVY_MEMINFO).
// Run: node --test .claude/hooks/heavy-mem-protocol.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, hook, write } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const PIPE = join(dirname(fileURLToPath(import.meta.url)), '..', 'skills', '_pipeline');
const MARKER = '**Exit 76 — killed by memory, not failed.**';

// Literal fragments of a cell: ``double`` first (its inner backticks are text), then `single`.
function fragments(cell) {
  return [...cell.matchAll(/``\s*(.+?)\s*``|`([^`]+)`/g)].map((m) => m[1] ?? m[2]);
}
const paragraphOf = (text) => text.split(/\n\s*\n/).find((p) => p.startsWith(MARKER)) ?? '';

// Row d listed the `target` step (`gate-mutate.mjs --target`): superseded by
// pipeline-essencial AC-1.g (the directed hunt and `--target` are gone from the
// gate and from `.claude/skills/**`). Replaced by the AC-11.d test below.
const SUPERSEDED = new Set(['d']);

for (const row of specRows('heavy-step-oom-auto-resume', 'AC-11')) {
  if (SUPERSEDED.has(row.ex)) continue;
  test(`AC-11.${row.ex}: protocol text pins the memory-kill paragraph — ${row.ex}`, () => {
    const wanted = fragments(row['esperado: contém']);
    assert.ok(wanted.length > 0);
    if (row.slice.includes('core')) {
      const core = readFileSync(join(PIPE, 'pipeline.md'), 'utf8');
      const line = core.split('\n').find((l) => wanted.every((w) => l.includes(w)));
      assert.ok(line, `a core line contains ${wanted.join(' and ')}`);
      return;
    }
    const text = readFileSync(join(PIPE, 'stages', 'validation-mechanic.md'), 'utf8');
    const paragraph = paragraphOf(text);
    assert.ok(paragraph, 'a paragraph starts with the Exit 76 marker');
    for (const w of wanted) assert.ok(paragraph.includes(w), `the paragraph contains ${w}`);
  });
}

// Replaces superseded row AC-11 d: the paragraph still names every surviving
// step kind, and no longer the removed `target` step (pipeline-essencial AC-1.g).
test('AC-11.d: memory-kill paragraph names the step kinds without the removed target step', () => {
  const paragraph = paragraphOf(readFileSync(join(PIPE, 'stages', 'validation-mechanic.md'), 'utf8'));
  assert.ok(paragraph, 'a paragraph starts with the Exit 76 marker');
  for (const w of ['`mechanic`', '`premutate`', '`run`', '`e2e`']) assert.ok(paragraph.includes(w), `the paragraph contains ${w}`);
  assert.ok(!paragraph.includes('`target`'), 'the paragraph no longer names a `target` step');
  assert.ok(!paragraph.includes('--target'), 'the paragraph no longer cites gate-mutate --target');
});

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
function repo() {
  const root = makeRepo({ 'a.txt': 'a\n' });
  temps.push(root);
  write(root, '.claude/state/current.json', JSON.stringify({ item: 'x', slug: 'x', type: 'fix', flow: 2, stage: 'implementation', session: 's-1', touched: new Date().toISOString() }));
  return root;
}

for (const row of specRows('heavy-step-oom-auto-resume', 'AC-12')) {
  test(`AC-12.${row.ex}: guard-stage on a Bash command naming HEAVY_MEMINFO — ${row.ex}`, () => {
    const command = row['comando'].replace(/^`|`$/g, '');
    const r = hook(repo(), 'guard-stage.mjs', { session_id: 's-1', tool_name: 'Bash', tool_input: { command } });
    if (row['esperado'].startsWith('negado')) {
      assert.equal(r.decision, 'deny', command);
      assert.ok(r.reason.includes('HEAVY_MEMINFO'), r.reason);
    } else {
      assert.equal(r.decision, 'allow', command);
    }
  });
}
