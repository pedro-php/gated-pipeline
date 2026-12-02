// Fix branch-first-guard-hardening — the possible-branches rule holds for the
// TARGET tree of each git statement (`-C`, `cd … &&`), read from that tree's
// own state and only while it has an active item with `startBranch` and no
// `mainlineWaived`; it holds for every committing verb; `--abort` passes;
// `pull`, a bare `push` and `reset` read the same possible branches, item or not.
//   AC-2  runner over the approved rows (spec-rows/branch-first-guard-hardening.json)
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/branch-first-guard-hardening-targets.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeRepo, git, write, hook } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const tmp = (prefix) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  temps.push(d);
  return d;
};

const SESSION = 's1';
const ITEM_TREE = '<item tree>';
const OTHER_TREE = '<other tree>';

const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);

function itemState({ stage = 'tests', startBranch = null, waivedOn = null }) {
  return {
    item: 'my-item',
    slug: 'my-item',
    type: 'fix',
    flow: 2,
    stage,
    session: SESSION,
    touched: new Date().toISOString(),
    created: new Date().toISOString().slice(0, 10),
    artifacts: { doc: 'docs/fixes/x-my-item.md', tests: [] },
    ...(startBranch ? { startBranch } : {}),
    ...(waivedOn ? { mainlineWaived: { branch: waivedOn, at: new Date().toISOString() } } : {}),
  };
}
const putState = (root, s) => write(root, '.claude/state/current.json', JSON.stringify(s, null, 2) + '\n');

// The item of the item tree, from the row's item cell: "yes", "yes, in done",
// "yes, without `startBranch` (legacy)", "yes, with `mainlineWaived` development",
// "yes, the linked worktree's …". A "none" cell is about the target tree; the
// item tree keeps its item when the command aims elsewhere.
function itemOf(cell) {
  const c = String(cell);
  assert.match(c, /^(yes|none)/, `AC-2: unreadable item cell: ${c}`);
  return {
    stage: c.match(/^yes, in (\w+)/)?.[1] ?? 'tests',
    startBranch: /without `startBranch`/.test(c) ? null : 'feature-a',
    waivedOn: c.match(/`mainlineWaived` ([\w-]+)/)?.[1] ?? null,
  };
}

// "item tree" (on feature-a, created from development) or "linked worktree
// on <branch>, with its own item …" — a linked worktree of the item
// tree, with an item of its own started on its branch.
function setup(row) {
  const [template] = spans(row.command);
  assert.ok(template, `AC-2.${row.ex}: no command in: ${row.command}`);
  const itemCell = String(row['active item in the target tree']);
  const where = String(row['where it runs']);

  const itemTree = makeRepo({ 'a.txt': 'a\n' }, { branch: 'feature-a' });
  temps.push(itemTree);
  // "<other tree>": another repository, on development, without an item.
  let other = null;
  if (template.includes(OTHER_TREE)) {
    other = makeRepo({ 'a.txt': 'a\n' }, { branch: null });
    temps.push(other);
  }
  const aimsAtItemTree = !other;
  if (!(aimsAtItemTree && /^none/.test(itemCell))) putState(itemTree, itemState(itemOf(itemCell)));

  let cwd = itemTree;
  const linked = where.match(/^linked worktree on ([\w-]+), with its own item/);
  if (linked) {
    const branch = linked[1];
    cwd = join(tmp('wt-linked-'), 'tree');
    git(itemTree, ['worktree', 'add', '-q', '-b', branch, cwd]);
    putState(cwd, itemState({ startBranch: spans(where)[0] ?? branch }));
  } else {
    assert.equal(where, 'item tree', `AC-2.${row.ex}: unreadable "where it runs": ${where}`);
  }
  const command = template.replaceAll(ITEM_TREE, itemTree).replaceAll(OTHER_TREE, other ?? OTHER_TREE);
  return { itemTree, cwd, command };
}

const decide = (cwd, command) => hook(cwd, 'guard-stage.mjs', { tool_name: 'Bash', tool_input: { command }, cwd, session_id: SESSION });

for (const row of specRows('branch-first-guard-hardening', 'AC-2')) {
  test(`AC-2.${row.ex}: ${row.command} from ${row['where it runs']} (item on the target: ${row['active item in the target tree']}) → ${row.expected}`, () => {
    const { itemTree, cwd, command } = setup(row);
    const res = decide(cwd, command);
    const e = String(row.expected);
    if (/^deny$/.test(e)) assert.equal(res.decision, 'deny', `must deny: ${command} — ${res.reason}`);
    else {
      assert.match(e, /^allow$/, `AC-2.${row.ex}: unreadable "expected": ${e}`);
      assert.equal(res.decision, 'allow', `must allow: ${command} — ${res.reason}`);
    }
    // The command was only judged: the item tree did not move.
    assert.equal(git(itemTree, ['branch', '--show-current']), 'feature-a');
  });
}
