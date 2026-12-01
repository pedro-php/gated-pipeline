// Fix merge-refs-heads, gate round 1 (depth + spec-blind) — `git merge -` is
// git's shorthand for the previous branch: the guard must not let it through
// just because the token starts with "-".
// Run: node --test .claude/hooks/merge-refs-heads-dash.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { makeRepo, hook, git, write, commitAll } from './test-kit.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

function leftItemBranch() {
  const root = makeRepo({ 'a.txt': 'a\n' }, { branch: 'fix/b' });
  temps.push(root);
  write(root, 'a.txt', 'b\n');
  commitAll(root, 'work');
  git(root, ['checkout', '-q', 'development']);
  return root;
}
const guard = (root, command) => hook(root, 'guard-stage.mjs', { cwd: root, tool_name: 'Bash', tool_input: { command } });

test('AC-3: on development, an unapproved `git merge -` (previous branch) is denied', () => {
  const root = leftItemBranch();
  assert.equal(guard(root, 'git merge -').decision, 'deny');
  assert.equal(guard(root, 'git merge --no-ff -').decision, 'deny');
});

test('AC-3: with a tag named development, an unapproved `git merge -` is still denied', () => {
  const root = leftItemBranch();
  git(root, ['tag', 'development']);
  assert.equal(guard(root, 'git merge --no-ff -').decision, 'deny');
});
