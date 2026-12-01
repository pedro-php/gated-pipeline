// Fix merge-refs-heads — ambiguity beyond a tag one commit behind on the branch:
// a top-level `refs/<name>` shadows the branch in the guard, and a tag on the
// development side must not skew the files merge-approved plans checks from.
// Run: node --test .claude/hooks/merge-refs-heads-extra.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, hook, git, write, commitAll } from './test-kit.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

function approve(root, sha, decision = 'MERGE COM CONDIÇÕES') {
  write(
    root,
    '.claude/state/approvals/fix__b.json',
    JSON.stringify({ branch: 'fix/b', sha, override: null, decision, at: new Date().toISOString() }),
  );
}

test('AC-4: a top-level refs/fix/b shadowing the approved branch makes the guard deny the plain merge', () => {
  const root = makeRepo({ 'a.txt': 'a\n' }, { branch: 'fix/b' });
  temps.push(root);
  const base = git(root, ['rev-parse', 'HEAD']);
  write(root, 'a.txt', 'b\n');
  commitAll(root, 'work');
  const sha = git(root, ['rev-parse', 'refs/heads/fix/b']);
  git(root, ['update-ref', 'refs/fix/b', base]);
  git(root, ['checkout', '-q', 'development']);
  approve(root, sha);
  const g = hook(root, 'guard-stage.mjs', { tool_name: 'Bash', tool_input: { command: 'git merge --no-ff fix/b' } });
  assert.equal(g.decision, 'deny');
  assert.match(g.reason, /merge-approved\.mjs fix\/b/);
  assert.doesNotMatch(g.reason, /moved|mudou/i);
});

test('AC-1: a tag fix/b on a development-side commit does not change the files the checks are planned from', async () => {
  const root = makeRepo({ 'a.txt': 'a\n' }, { branch: 'fix/b' });
  temps.push(root);
  write(root, 'server/src/a.ts', 'export const a = 1;\n');
  commitAll(root, 'branch work');
  const sha = git(root, ['rev-parse', 'refs/heads/fix/b']);
  git(root, ['checkout', '-q', 'development']);
  write(root, 'frontend/src/x.ts', 'export const x = 1;\n');
  commitAll(root, 'development moves on');
  git(root, ['tag', 'fix/b']);
  approve(root, sha, 'MERGE');
  const { mergeApproved } = await import(join(root, '.claude/hooks/merge-approved.mjs'));
  const r = mergeApproved({ root, branch: 'fix/b', decision: 'MERGE', runCheck: () => ({ status: 0 }) });
  assert.equal(r.ok, true, r.reason);
  const cmds = r.checks.map((c) => c.cmd);
  assert.ok(cmds.includes('npm --prefix server run typecheck'), cmds.join(' | '));
  assert.ok(!cmds.includes('npm --prefix frontend run build'), `frontend is not in the branch: ${cmds.join(' | ')}`);
});
