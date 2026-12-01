// Fix merge-refs-heads, gate round 1 (input-validation) — `-S[<keyid>]` only
// takes an ATTACHED key id: in `git merge -S fix/b` the branch is the operand
// and the guard must check it.
// Run: node --test .claude/hooks/merge-refs-heads-gpgsign.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { makeRepo, hook, git, write, commitAll } from './test-kit.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

test('AC-3: on development, an unapproved `git merge -S fix/b` is denied', () => {
  const root = makeRepo({ 'a.txt': 'a\n' }, { branch: 'fix/b' });
  temps.push(root);
  write(root, 'a.txt', 'b\n');
  commitAll(root, 'work');
  git(root, ['checkout', '-q', 'development']);
  for (const command of ['git merge -S fix/b', 'git merge --no-ff -S fix/b', 'git merge -Sdeadbeef fix/b'])
    assert.equal(hook(root, 'guard-stage.mjs', { cwd: root, tool_name: 'Bash', tool_input: { command } }).decision, 'deny', command);
});
