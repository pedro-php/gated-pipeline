// Fix heavy-queue-hotfix-priority-preempt — guard-stage.mjs denies Edit, Write
// and NotebookEdit on every file under an `gated-heavy/` directory (queue,
// tickets, mutex, limits), with or without an item in the tree; other files
// are left as they are today (AC-20).
// Run: node --test .claude/hooks/heavy-preempt-guard.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, hook, write } from './test-kit.mjs';
import { tmp } from './heavy-kit.mjs';
import { specRows, unticked } from './heavy-preempt-kit.mjs';

const setItem = (root, stage) =>
  write(
    root,
    '.claude/state/current.json',
    JSON.stringify({ item: 'x', slug: 'x', type: 'fix', mode: 'auto', stage, touched: new Date().toISOString() }, null, 2)
  );

function pathOf(root, scratch, cell) {
  const t = unticked(cell);
  if (t.startsWith('<git-common-dir>/')) return join(root, '.git', t.slice('<git-common-dir>/'.length));
  if (t.startsWith('<scratchpad>/')) return join(scratch, t.slice('<scratchpad>/'.length));
  if (/ da worktree$/.test(cell.trim())) return join(root, t);
  throw new Error(`AC-20: no setup for path "${cell}"`);
}

function payload(tool, file) {
  if (tool === 'Write') return { tool_name: 'Write', tool_input: { file_path: file, content: '{"tickets":[]}' } };
  if (tool === 'Edit') return { tool_name: 'Edit', tool_input: { file_path: file, old_string: '[]', new_string: '[1]' } };
  if (tool === 'NotebookEdit') return { tool_name: 'NotebookEdit', tool_input: { notebook_path: file, new_source: 'x' } };
  throw new Error(`AC-20: no setup for tool "${tool}"`);
}

const DECISION = { negado: 'deny', permitido: 'allow' };

for (const row of specRows('heavy-queue-hotfix-priority-preempt', 'AC-20')) {
  test(`AC-20.${row.ex}: ${row.ferramenta} on ${row.caminho} → ${row['esperado']}, with and without an item in the tree`, () => {
    const want = DECISION[row['esperado'].trim()];
    assert.ok(want, `AC-20.${row.ex}: no check for "${row['esperado']}"`);
    const root = makeRepo();
    const scratch = tmp('heavy-guard-scratch-');
    const file = pathOf(root, scratch, row.caminho);
    try {
      // No item: the queue is one per machine, not per item.
      const free = hook(root, 'guard-stage.mjs', payload(row.ferramenta, file));
      assert.equal(free.status, 0, free.stderr);
      assert.equal(free.decision, want, `no item: ${free.reason}`);
      setItem(root, 'implementation');
      const live = hook(root, 'guard-stage.mjs', payload(row.ferramenta, file));
      assert.equal(live.status, 0, live.stderr);
      assert.equal(live.decision, want, `item in implementation: ${live.reason}`);
      if (want === 'deny') {
        // NotebookEdit on the same path is denied as well.
        const nb = hook(root, 'guard-stage.mjs', payload('NotebookEdit', file));
        assert.equal(nb.decision, 'deny', `NotebookEdit: ${nb.reason}`);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(scratch, { recursive: true, force: true });
    }
  });
}
