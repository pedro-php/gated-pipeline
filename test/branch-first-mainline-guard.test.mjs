// Fix branch-first-mainline — `guard-stage` denies, on the mainline of the
// TARGET tree, the git commands that commit, while that tree has an active
// item with `startBranch` and without `mainlineWaived`.
//   AC-4  runner over the approved rows (spec-rows/branch-first-mainline.json)
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/branch-first-mainline-guard.test.mjs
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

const STATE = '.claude/state/current.json';
const MAIN_TREE = '<main tree>';
const SESSION = 's1';

const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);

// The item state the guard reads. `startBranch: null` = a legacy item.
function itemState({ stage, startBranch, waivedOn }) {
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
const putState = (root, s) => write(root, STATE, JSON.stringify(s, null, 2) + '\n');

// "yes, in implementation, `startBranch` worktree-x" → { stage, startBranch };
// "none…" → null. "yes, in the main tree" names no stage (tests).
function itemOf(cell) {
  const c = String(cell);
  if (/^none/.test(c)) return null;
  assert.match(c, /^yes/, `AC-4: unreadable item cell: ${c}`);
  const stage = c.match(/, in (?!the )(\w+)/)?.[1] ?? 'tests';
  let startBranch = 'worktree-x';
  if (/no `startBranch`/.test(c)) startBranch = null;
  else if (/`startBranch` ([\w-]+)/.test(c)) startBranch = c.match(/`startBranch` ([\w-]+)/)[1];
  return { stage, startBranch };
}

const decision = (cwd, command) => hook(cwd, 'guard-stage.mjs', { tool_name: 'Bash', tool_input: { command }, cwd, session_id: SESSION });

for (const row of specRows('branch-first-mainline', 'AC-4')) {
  test(`AC-4.${row.ex}: ${row.command} on ${row['branch of the target tree']} (item ${row['active item in the target tree']}, waived ${row['waiver on the item']}) → ${row.expected}`, () => {
    const branch = row['branch of the target tree'];
    // The target tree: the main checkout, on the row's branch.
    const target = makeRepo({ 'a.txt': 'a\n' }, { branch: branch === 'development' ? null : branch });
    temps.push(target);
    const item = itemOf(row['active item in the target tree']);
    const waived = row['waiver on the item'] === 'yes';
    assert.ok(['yes', 'no', '—'].includes(row['waiver on the item']), `AC-4: unknown waiver cell: ${row['waiver on the item']}`);
    if (item) putState(target, itemState({ ...item, waivedOn: waived ? branch : null }));

    // Where the command runs from: the target itself, or another worktree of
    // the same repo ("run from another worktree" / "cwd in a worktree …").
    const where = String(row.command);
    let cwd = target;
    if (/run from another worktree|cwd in a worktree/.test(where)) {
      cwd = join(mkdtempSync(join(tmpdir(), 'wt-other-')), 'tree');
      temps.push(cwd);
      git(target, ['worktree', 'add', '-q', '-b', 'worktree-y', cwd]);
      if (/cwd in a worktree with an active item/.test(where)) putState(cwd, itemState({ stage: 'tests', startBranch: 'worktree-y' }));
    }
    const [template] = spans(where);
    assert.ok(template, `AC-4: no command in: ${where}`);
    const command = template.replaceAll(MAIN_TREE, target);

    const res = decision(cwd, command);
    const expected = String(row.expected);
    if (/^denies/.test(expected)) {
      assert.equal(res.decision, 'deny', `must deny: ${command}`);
      for (const s of spans(expected)) assert.ok(res.reason.includes(s), `the denial names \`${s}\`: ${res.reason}`);
    } else {
      assert.match(expected, /^allows/, `AC-4: unknown "expected": ${expected}`);
      assert.equal(res.decision, 'allow', `must allow: ${command} — ${res.reason}`);
    }

    // Control: the same target, put in the state the AC gates (on its
    // mainline, an active item with `startBranch` and no waiver), denies a
    // plain commit aimed at it the same way — so the row's outcome comes from
    // the row's difference, and the gate is alive for this target.
    if (branch !== 'development' && branch !== 'main') git(target, ['checkout', '-q', 'development']);
    putState(target, itemState({ stage: 'tests', startBranch: 'worktree-x' }));
    const aim = /^git -C /.test(template) ? `git -C ${target} commit -m x` : /^cd /.test(template) ? `cd ${target} && git commit -m x` : 'git commit -m x';
    const control = decision(cwd, aim);
    assert.equal(control.decision, 'deny', `control: ${aim} on the gated mainline must deny`);
  });
}
