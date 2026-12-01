// Fix merge-refs-heads — merging `refs/heads/<branch>` must keep git's usual
// subject, not "Merge branch 'refs/heads/…'".
// Run: node --test .claude/hooks/merge-refs-heads-subject.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, git, write, commitAll } from './test-kit.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

test("AC-1: the approved merge commit reads \"Merge branch 'fix/b' into development\"", async () => {
  const root = makeRepo({ 'a.txt': 'a\n' }, { branch: 'fix/b' });
  temps.push(root);
  write(root, 'a.txt', 'b\n');
  commitAll(root, 'work');
  const sha = git(root, ['rev-parse', 'refs/heads/fix/b']);
  git(root, ['checkout', '-q', 'development']);
  write(
    root,
    '.claude/state/approvals/fix__b.json',
    JSON.stringify({ branch: 'fix/b', sha, override: null, decision: 'MERGE', at: new Date().toISOString() }),
  );
  const { mergeApproved } = await import(join(root, '.claude/hooks/merge-approved.mjs'));
  const r = mergeApproved({ root, branch: 'fix/b', decision: 'MERGE', runCheck: () => ({ status: 0 }) });
  assert.equal(r.ok, true, r.reason);
  assert.equal(git(root, ['log', '-1', '--format=%s']), "Merge branch 'fix/b' into development");
});
