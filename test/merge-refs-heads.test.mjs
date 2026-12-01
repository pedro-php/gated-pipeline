// Fix merge-refs-heads — merge-approved and the guard must resolve a branch by
// refs/heads/<name> and read the current branch with `git branch --show-current`,
// so a tag of the same name never changes a decision.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/merge-refs-heads.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, hook, git, write, commitAll } from './test-kit.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const guard = (root, command) => hook(root, 'guard-stage.mjs', { cwd: root, tool_name: 'Bash', tool_input: { command } });

function approve(root, branch, sha, decision) {
  write(
    root,
    `.claude/state/approvals/${branch.replace(/\//g, '__')}.json`,
    JSON.stringify({ branch, sha, override: null, decision, at: new Date().toISOString() }),
  );
}

// development = base; fix/b = base -> c1 (server file) -> c2 (new e2e spec).
// With `tagBehind`, a tag `fix/b` points at c1 — one commit behind the branch
// head the user approved. Returns with development checked out.
function branchRepo({ tagBehind = false } = {}) {
  const root = makeRepo({ 'server/src/a.ts': 'a\n', 'e2e/tests/old.spec.ts': 'x\n' }, { branch: 'fix/b' });
  temps.push(root);
  write(root, 'server/src/a.ts', 'b\n');
  commitAll(root, 'c1');
  if (tagBehind) git(root, ['tag', 'fix/b']);
  write(root, 'e2e/tests/branch-only.spec.ts', 'y\n');
  commitAll(root, 'c2');
  const head = git(root, ['rev-parse', 'refs/heads/fix/b']);
  git(root, ['checkout', '-q', 'development']);
  return { root, head };
}

const isAncestor = (root, a, b) => {
  try {
    git(root, ['merge-base', '--is-ancestor', a, b]);
    return true;
  } catch {
    return false;
  }
};

// --- AC-1 ---------------------------------------------------------------------

test('AC-1: mergeApproved merges the branch head, not a same-named tag one commit behind, and plans checks from the branch files', async () => {
  const { root, head } = branchRepo({ tagBehind: true });
  approve(root, 'fix/b', head, 'MERGE');
  const { mergeApproved } = await import(join(root, '.claude/hooks/merge-approved.mjs'));
  const ran = [];
  const r = mergeApproved({ root, branch: 'fix/b', decision: 'MERGE', runCheck: (c) => (ran.push(c), { status: 0 }) });
  assert.equal(r.ok, true, r.reason);
  assert.equal(isAncestor(root, 'refs/heads/fix/b', 'refs/heads/development'), true, 'branch HEAD must be in development');
  assert.ok(
    ran.some((c) => c.startsWith('node scripts/e2e/run.mjs -- ') && c.includes('tests/branch-only.spec.ts')),
    `check plan must come from the branch (the spec exists only past the tag): ${JSON.stringify(ran)}`,
  );
  assert.ok(ran.includes('npm --prefix server run typecheck'), JSON.stringify(ran));
});

// --- AC-2 ---------------------------------------------------------------------

test('AC-2: mergeApproved on development is not refused because a tag `development` exists', async () => {
  const { root, head } = branchRepo();
  git(root, ['tag', 'development']);
  approve(root, 'fix/b', head, 'MERGE');
  const { mergeApproved } = await import(join(root, '.claude/hooks/merge-approved.mjs'));
  const r = mergeApproved({ root, branch: 'fix/b', decision: 'MERGE', runCheck: () => ({ status: 0 }) });
  assert.doesNotMatch(String(r.reason ?? ''), /heads\/development/);
  assert.equal(r.ok, true, r.reason);
  assert.equal(isAncestor(root, 'refs/heads/fix/b', 'refs/heads/development'), true);
});

// --- AC-3 ---------------------------------------------------------------------

test('AC-3: on development with a tag `development`, the guard denies an unapproved git merge', () => {
  const { root } = branchRepo();
  git(root, ['tag', 'development']);
  for (const command of ['git merge fix/b', 'git merge --no-ff fix/b']) {
    assert.equal(guard(root, command).decision, 'deny', command);
  }
});

// --- AC-4 ---------------------------------------------------------------------

test('AC-4: an approved plain git merge is allowed without a same-named tag, and denied (pointing to merge-approved.mjs) when a tag one commit behind exists', () => {
  const { root, head } = branchRepo();
  approve(root, 'fix/b', head, 'MERGE COM CONDIÇÕES');
  assert.equal(guard(root, 'git merge --no-ff fix/b').decision, 'allow', 'no ambiguity: approved merge passes');
  git(root, ['tag', 'fix/b', 'refs/heads/fix/b~1']);
  const g = guard(root, 'git merge --no-ff fix/b');
  assert.equal(g.decision, 'deny', 'git would merge the tag');
  assert.match(g.reason, /merge-approved\.mjs fix\/b/);
  // The branch did not move: the refusal is about the ambiguous name, not a stale approval.
  assert.doesNotMatch(g.reason, /moved|mudou/i);
});

test('AC-4: with a same-named tag one commit behind, a plain approved git merge is denied and the reason names merge-approved.mjs <branch>', () => {
  const { root, head } = branchRepo({ tagBehind: true });
  approve(root, 'fix/b', head, 'MERGE COM CONDIÇÕES');
  const g = guard(root, 'git merge fix/b');
  assert.equal(g.decision, 'deny');
  assert.match(g.reason, /merge-approved\.mjs fix\/b/);
  // The branch did not move: the refusal is about the ambiguous name, not a stale approval.
  assert.doesNotMatch(g.reason, /moved|mudou/i);
});

// --- AC-5 ---------------------------------------------------------------------

for (const command of ['git push', 'git pull', 'git reset --hard HEAD~1']) {
  test(`AC-5: on development with a tag \`development\`, the guard denies \`${command}\``, () => {
    const { root } = branchRepo();
    git(root, ['tag', 'development']);
    assert.equal(guard(root, command).decision, 'deny', command);
  });
}
