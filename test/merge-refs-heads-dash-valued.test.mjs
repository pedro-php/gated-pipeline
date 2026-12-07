// Fix merge-refs-heads, gate round 2 (depth + spec-blind) — a bare `-` whose
// previous token is itself an option VALUE (`-m -m -`) is still the
// previous-branch operand; and `-m -` (message "-") must not block an
// approved merge.
// Run: node --test .claude/hooks/merge-refs-heads-dash-valued.test.mjs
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

test('AC-3: an unapproved `-` after an option whose value is an option name is denied', () => {
  const root = leftItemBranch();
  for (const command of ['git merge -m -m -', 'git merge -X -m -', 'git merge --no-ff -m -s -'])
    assert.equal(guard(root, command).decision, 'deny', command);
});

test('AC-4: an approved `git merge -m - fix/b` (message "-") is allowed', () => {
  const root = leftItemBranch();
  const sha = git(root, ['rev-parse', 'refs/heads/fix/b']);
  write(
    root,
    '.claude/state/approvals/fix__b.json',
    JSON.stringify({ branch: 'fix/b', sha, override: null, decision: 'MERGE WITH CONDITIONS', at: new Date().toISOString() }),
  );
  assert.equal(guard(root, 'git merge --no-ff -m - fix/b').decision, 'allow');
});
