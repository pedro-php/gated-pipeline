// Fix branch-first-mainline AC-4 (preflight defect) — `guard-stage` read the
// target tree's branch once, before the command ran, so a compound command
// that first moves the tree onto development/main and then commits slipped
// through. A `git switch`/`git checkout` earlier in the same command line
// moves the tree for every git statement after it.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/branch-first-mainline-switch.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeRepo, git, write, hook } from './test-kit.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const SESSION = 's1';

// A tree on `feature-a` (created from development, so `@{-1}` is development)
// whose active item started there, without a mainline waiver.
function itemTree() {
  const root = makeRepo({ 'a.txt': 'a\n' }, { branch: 'feature-a' });
  temps.push(root);
  const state = {
    item: 'meu-item',
    slug: 'meu-item',
    type: 'fix',
    flow: 2,
    stage: 'tests',
    session: SESSION,
    touched: new Date().toISOString(),
    created: new Date().toISOString().slice(0, 10),
    artifacts: { doc: 'docs/fixes/x-meu-item.md', tests: [] },
    startBranch: 'feature-a',
  };
  write(root, '.claude/state/current.json', JSON.stringify(state, null, 2) + '\n');
  return root;
}

const decide = (cwd, command) => hook(cwd, 'guard-stage.mjs', { tool_name: 'Bash', tool_input: { command }, cwd, session_id: SESSION });

const DENIED = [
  'git switch development && git commit -m x',
  'git checkout development; git commit -m x',
  'git switch development && git merge --squash feature-a && git commit -m x',
  'git checkout main && git cherry-pick abc1234',
  'git switch -q development && git -c user.name=x commit -m x',
  'git switch - && git commit -m x',
  '(git switch development) && git commit -m x',
  'git checkout development && git checkout a.txt && git commit -m x',
  'git switch development && git switch --detach main && git switch main && git commit -m x',
  'git switch -t origin/development && git commit -m x',
  'git checkout --track origin/main && git commit -m x',
  'git rebase outra development',
  'git rebase --onto outra base main',
];
for (const command of DENIED) {
  test(`AC-4 switch: \`${command}\` from feature-a commits on the mainline → denied`, () => {
    const root = itemTree();
    const res = decide(root, command);
    assert.equal(res.decision, 'deny', `must deny: ${command} — ${res.reason}`);
    assert.ok(res.reason.includes('merge-approved.mjs'), res.reason);
    // The command was only judged: the tree is still on feature-a.
    assert.equal(git(root, ['branch', '--show-current']), 'feature-a');
  });
}

const ALLOWED = [
  'git switch other-branch && git commit -m x',
  'git switch development && git status',
  'git commit -m x && git switch development',
  'git rebase development',
  'git rebase development feature-a',
  'git checkout development -- a.txt && git commit -m x',
];
for (const command of ALLOWED) {
  test(`AC-4 switch: \`${command}\` from feature-a commits off the mainline → allowed`, () => {
    const root = itemTree();
    const res = decide(root, command);
    assert.equal(res.decision, 'allow', `must allow: ${command} — ${res.reason}`);
  });
}

// Fail closed (pipeline.md, "Falha fechada na linha de comando"): the guard
// does not predict where each move leaves the tree. A line that passes
// through development makes development a possible branch, and a later move
// away never discards it — the commit is denied even though it would land off
// the mainline. Over-blocking by design: move in one command, commit in another.
const OVER_DENIED = [
  'git switch development && git switch -c fix-y && git commit -m x',
  'git checkout development && git checkout -b fix-y && git commit -m x',
  'git checkout development && git checkout feature-a && git commit -m x',
  'git switch development && git switch --detach && git commit -m x',
];
for (const command of OVER_DENIED) {
  test(`AC-4 switch: \`${command}\` from feature-a passes through development → denied (fail-closed over-block, by design)`, () => {
    const root = itemTree();
    const res = decide(root, command);
    assert.equal(res.decision, 'deny', `must deny: ${command} — ${res.reason}`);
    assert.ok(res.reason.includes('merge-approved.mjs'), res.reason);
    assert.equal(git(root, ['branch', '--show-current']), 'feature-a');
  });
}

// The switch aims at another tree with `-C` / `cd`: that tree moves, and a
// commit aimed at it after the switch is judged on its new branch.
function twoTrees() {
  const main = itemTree();
  const other = join(mkdtempSync(join(tmpdir(), 'wt-other-')), 'tree');
  temps.push(other);
  git(main, ['worktree', 'add', '-q', '-b', 'worktree-y', other]);
  return { main, other };
}

test('AC-4 switch: `git -C <tree> switch development && git -C <tree> commit` from another worktree → denied', () => {
  const { main, other } = twoTrees();
  const res = decide(other, `git -C ${main} switch development && git -C ${main} commit -m x`);
  assert.equal(res.decision, 'deny', res.reason);
});

test('AC-4 switch: `cd <tree> && git checkout main && git commit` from another worktree → denied', () => {
  const { main, other } = twoTrees();
  const res = decide(other, `cd ${main} && git checkout main && git commit -m x`);
  assert.equal(res.decision, 'deny', res.reason);
});

test('AC-4 switch: `git -C <tree> switch development && git commit` from another worktree → the other tree did not move → allowed', () => {
  const { main, other } = twoTrees();
  const res = decide(other, `git -C ${main} switch development && git commit -m x`);
  assert.equal(res.decision, 'allow', res.reason);
});

// The same move counts for the mainline checks that read the branch (pull,
// a bare push): they too judged the branch from before the command.
test('AC-4 switch neighbour: `git switch development && git pull` from feature-a → denied', () => {
  const root = itemTree();
  const res = decide(root, 'git switch development && git pull');
  assert.equal(res.decision, 'deny', res.reason);
});

test('AC-4 switch neighbour: `git checkout main && git push` from feature-a → denied', () => {
  const root = itemTree();
  const res = decide(root, 'git checkout main && git push');
  assert.equal(res.decision, 'deny', res.reason);
});
