// Feature pipeline-pl-1-33 — pins for the behaviour the gate-round-2 fixes
// added beyond the confirmed findings' own regression tests (pl-round2).
// Run: node --test .claude/hooks/pl-round2-extra.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, wf, write, read, hook, git, walkTo } from './test-kit.mjs';

const nowIso = () => new Date().toISOString();
const gd = (root, command) => hook(root, 'guard-stage.mjs', { cwd: root, tool_name: 'Bash', tool_input: { command } }).decision;
function onDevelopment() {
  const root = makeRepo({ 'a.txt': 'a\n' });
  write(root, 'a.txt', 'b\n');
  git(root, ['commit', '-qam', 'feature']);
  git(root, ['checkout', '-q', 'development']);
  return root;
}

test('AC-27: pull, reset, update-ref, branch -f, checkout -B and fetch into development/main are denied', () => {
  const root = onDevelopment();
  for (const command of [
    'git pull',
    'git pull origin development',
    'git reset --hard feature/x',
    'git reset feature/x',
    'git update-ref refs/heads/development feature/x',
    'git branch -f main feature/x',
    'git checkout -B development feature/x',
    'git fetch origin feature/x:development',
    'git fetch . +feature/x:refs/heads/main',
  ]) {
    assert.equal(gd(root, command), 'deny', command);
  }
  rmSync(root, { recursive: true, force: true });
});

test('AC-27: harmless git on development stays allowed', () => {
  const root = onDevelopment();
  for (const command of ['git status', 'git reset a.txt', 'git reset', 'git checkout development', 'git fetch origin', 'git branch feature/y']) {
    assert.equal(gd(root, command), 'allow', command);
  }
  // On a feature branch, pull and reset are the item's own business.
  git(root, ['checkout', '-q', 'feature/x']);
  assert.equal(gd(root, 'git pull'), 'allow');
  assert.equal(gd(root, 'git reset --hard HEAD'), 'allow');
  rmSync(root, { recursive: true, force: true });
});

test('AC-27: a merge message value is not read as the branch to merge', () => {
  const root = onDevelopment();
  const sha = git(root, ['rev-parse', 'feature/x']);
  write(root, '.claude/state/approvals/feature__x.json', JSON.stringify({ branch: 'feature/x', sha, override: null, decision: 'MERGE' }));
  assert.equal(gd(root, 'git merge -m "merge feature" --no-ff feature/x'), 'allow');
  assert.equal(gd(root, 'git merge -m feature/y feature/x'), 'allow');
  rmSync(root, { recursive: true, force: true });
});

test('AC-27: merge-approved honours the decision recorded with the approval and refuses an empty merge', async () => {
  const root = onDevelopment();
  const sha = git(root, ['rev-parse', 'feature/x']);
  write(root, '.claude/state/approvals/feature__x.json', JSON.stringify({ branch: 'feature/x', sha, override: null, decision: 'MERGE' }));
  const { mergeApproved } = await import(join(root, '.claude/hooks/merge-approved.mjs'));
  const first = mergeApproved({ root, branch: 'feature/x', decision: null, runCheck: () => ({ status: 0 }) });
  assert.equal(first.ok, true, first.reason);
  const again = mergeApproved({ root, branch: 'feature/x', decision: null, runCheck: () => ({ status: 0 }) });
  assert.equal(again.ok, false);
  assert.match(again.reason, /nothing was merged/);
  rmSync(root, { recursive: true, force: true });
});

test('AC-27: approvals resolve to the main checkout from any worktree', async () => {
  const root = makeRepo({ 'a.txt': 'a\n' });
  const wt = join(root, '.claude/worktrees/w');
  git(root, ['worktree', 'add', '-q', '-b', 'feature/w', wt]);
  const { approvalPath } = await import(join(root, '.claude/hooks/merge-approved.mjs'));
  assert.equal(approvalPath(wt, 'feature/w'), join(root, '.claude/state/approvals/feature__w.json'));
  assert.equal(approvalPath(root, 'feature/w'), join(root, '.claude/state/approvals/feature__w.json'));
  rmSync(root, { recursive: true, force: true });
});

function locked() {
  const root = makeRepo({ 'lib/a.test.mjs': 'x\n', 'lib/other.mjs': 'y\n' });
  write(
    root,
    '.claude/state/current.json',
    JSON.stringify({ item: 'x', slug: 'x', type: 'feature', mode: 'auto', stage: 'implementation', touched: nowIso(), testLock: { files: ['lib/a.test.mjs'], snapshot: 's0' } }),
  );
  return root;
}

// pipeline-examples-autonomy: Bash is no longer denied for the test lock (the
// PostToolUse hook restores a locked test); a state file is still off limits.
test('AC-16: an inline script is denied when it names a state file, not for reading or running other files', () => {
  const root = locked();
  assert.equal(gd(root, "node -e \"console.log(require('fs').readFileSync('lib/other.mjs','utf8'))\""), 'allow');
  assert.equal(gd(root, "node -e \"require('fs').writeFileSync('.claude/state/current.json','{}')\""), 'deny');
  assert.equal(gd(root, 'node --test lib/a.test.mjs'), 'allow', 'running a locked test is not writing it');
  rmSync(root, { recursive: true, force: true });
});

test('AC-15: git apply and patch are allowed when no test lock is active', () => {
  const root = makeRepo();
  assert.equal(gd(root, 'git apply p.diff'), 'allow');
  assert.equal(gd(root, 'patch -p1 < p.diff'), 'allow');
  rmSync(root, { recursive: true, force: true });
});

test('AC-15: git checkout of a branch is not a file rewrite', () => {
  const root = locked();
  assert.equal(gd(root, 'git checkout development'), 'allow');
  rmSync(root, { recursive: true, force: true });
});

test('AC-15: a stale item in ANOTHER tree does not lock this session', () => {
  const root = locked();
  write(
    root,
    '.claude/state/current.json',
    JSON.stringify({ item: 'x', stage: 'implementation', touched: new Date(Date.now() - 13 * 3600 * 1000).toISOString(), testLock: { files: ['lib/a.test.mjs'] } }),
  );
  const other = makeRepo();
  const r = hook(root, 'guard-stage.mjs', {
    cwd: other,
    tool_name: 'Edit',
    tool_input: { file_path: join(root, 'lib/a.test.mjs'), old_string: 'x', new_string: 'y' },
  });
  assert.equal(r.decision, 'allow');
  rmSync(root, { recursive: true, force: true });
  rmSync(other, { recursive: true, force: true });
});

test('AC-15: a rewind keeps the test lock snapshot and weighs on the page', async () => {
  const root = makeRepo({ 'lib/a.test.mjs': 'x\n' });
  walkTo(root, 'implementation');
  const snap = JSON.parse(read(root, '.claude/state/current.json')).testLock.snapshot;
  write(root, 'lib/b.test.mjs', 'new\n');
  assert.equal(wf(root, ['stage', 'tests', '--rewind', 'spec gap']).status, 0);
  assert.equal(wf(root, ['stage', 'tests']).status, 0, 'same stage is a no-op');
  assert.equal(wf(root, ['stage', 'implementation', '--no-red-check', 'x']).status, 0);
  const state = JSON.parse(read(root, '.claude/state/current.json'));
  assert.equal(state.testLock.snapshot, snap);
  assert.ok(state.testLock.files.includes('lib/a.test.mjs'));
  assert.ok(state.testLock.files.includes('lib/b.test.mjs'));
  const { decide } = await import(join(root, '.claude/hooks/summary-facts.mjs'));
  const d = decide({ type: 'fix', gate: { verdict: 'PASS', rows: [] }, rewinds: state.rewinds });
  assert.ok(d.conditions.some((c) => /from implementation to tests: spec gap/.test(c)));
  rmSync(root, { recursive: true, force: true });
});

test('AC-15: a hotfix has no specs stage to go to', () => {
  const root = makeRepo();
  wf(root, ['start', 'x', 'hotfix', 'incident']);
  assert.equal(wf(root, ['stage', 'specs', '--rewind', 'x']).status, 1);
  rmSync(root, { recursive: true, force: true });
});

test('AC-17: wf start clears the previous item unlock history and lock log', async () => {
  const root = makeRepo();
  write(root, '.claude/state/unlock-history.jsonl', '{"file":"old.test.mjs","at":"t"}\n');
  write(root, '.claude/state/test-lock.log', '{"file":"old.test.mjs"}\n');
  wf(root, ['start', 'x', 'fix', 'auto']);
  assert.equal(existsSync(join(root, '.claude/state/unlock-history.jsonl')), false);
  const { testLockFacts } = await import(join(root, '.claude/hooks/summary-facts.mjs'));
  assert.deepEqual(testLockFacts(root), { blocked: 0, unlocks: [], appends: [] });
  rmSync(root, { recursive: true, force: true });
});

test('AC-16: no tool may write the unlock history', () => {
  const root = locked();
  assert.equal(gd(root, "echo '' > .claude/state/unlock-history.jsonl"), 'deny');
  rmSync(root, { recursive: true, force: true });
});

test('AC-8: node:test type errors stay wrong; a TAP assertion is right', async () => {
  const { classifyFailure } = await import('./red-check.mjs');
  assert.equal(classifyFailure("  ---\n  error: \"Expected a string\"\n  code: 'ERR_TEST_FAILURE'\n  name: 'TypeError'\n"), 'wrong');
  assert.equal(classifyFailure("  ---\n  error: 'Missing expected exception (TypeError).'\n  code: 'ERR_ASSERTION'\n  name: 'AssertionError'\n"), 'right');
  assert.equal(classifyFailure('Error: expect(received).toBe(expected)\n\nExpected: 2\nReceived: 1'), 'right');
  assert.equal(classifyFailure('  ● Test suite failed to run\n\n    Cannot find module'), 'wrong');
});

test('AC-19: a knowledge-card change runs the server and socket suites', async () => {
  const { planCommands } = await import('./gate-mechanic.mjs');
  const cmds = planCommands({ packages: [], scope: 'specific', tests: [], files: ['docs/knowledge/contracts/socket-events/README.md'] }).map((c) => c.cmd);
  assert.ok(cmds.includes('npm --prefix server test'));
  assert.ok(cmds.includes('npm --prefix socket test'));
  const spec = planCommands({ packages: ['server'], scope: 'specific', tests: ['server/src/a.spec.ts'], files: ['docs/knowledge/x.md'] }).map((c) => c.cmd);
  assert.ok(spec.includes('npm --prefix server test'));
  assert.ok(!spec.some((c) => c.startsWith('npm --prefix server test -- ')));
});

test('AC-4: an existing dotted name is still looked up by its last segment', async () => {
  const { checkInterface } = await import('./interface-check.mjs');
  const search = (t) => t === 'list' || t === 'Dup.run';
  assert.equal(checkInterface([{ kind: 'existing', name: 'ReasonService.list' }], search).ok, true);
  assert.equal(checkInterface([{ kind: 'new', name: 'Dup.run' }], search).ok, false);
});

test('AC-2: @Public and accountId outside server code do not add the perms axis', async () => {
  const { riskAxes } = await import('./risk-paths.mjs');
  assert.ok(riskAxes(['server/src/a/a.controller.ts'], () => '@Public()').includes('perms'));
  assert.ok(!riskAxes(['frontend/src/a.tsx'], () => 'accountId').includes('perms'));
});
