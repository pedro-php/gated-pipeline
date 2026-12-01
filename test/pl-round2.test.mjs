// Feature pipeline-pl-1-33 — regression tests for the findings CONFIRMED in
// gate round 2 (two lenses each). Each must be RED before its fix.
// Run: node --test .claude/hooks/pl-round2.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeRepo, wf, write, read, hook, git, approveSpec, walkTo, preValidation, recordLots, featureDoc } from './test-kit.mjs';

// gate-convergencia-v2 AC-3/AC-13: a fix enters validation with the preflight
// judge recorded and a premutate of the current tree.
const toValidationArgs = (root) => preValidation((a) => wf(root, a));

// ---- R2-1 (blocker, conformance + adversarial): an unlock must survive
// `wf test-lock` and `stage docs`, so the page can still show it (AC-17).
// pipeline-exemplos-autonomia AC-28: the unlock is the test-owner's edit after
// `wf unlock-request` — there is no /unlock any more.
test('AC-17: an unlock recorded for the test-owner is still visible to the page after test-lock and stage docs', async () => {
  const root = makeRepo({ 'lib/a.test.mjs': 'old\n' });
  walkTo(root, 'implementation');
  assert.equal(wf(root, ['unlock-request', 'lib/a.test.mjs', 'fixture asserts the old field name']).status, 0);
  hook(root, 'unlock-record.mjs', {
    hook_event_name: 'PostToolUse',
    tool_response: { success: true },
    session_id: 's-1',
    permission_mode: 'default',
    agent_type: 'test-owner',
    tool_name: 'Edit',
    tool_input: { file_path: join(root, 'lib/a.test.mjs'), old_string: 'old', new_string: 'new' },
  });
  assert.equal(wf(root, ['test-lock', 'lib/a.test.mjs']).status, 0);
  assert.equal(wf(root, toValidationArgs(root)).status, 0);
  assert.equal(wf(root, ['stage', 'docs']).status, 0);
  const { testLockFacts, decide } = await import(join(root, '.claude/hooks/summary-facts.mjs'));
  const facts = testLockFacts(root);
  assert.deepEqual(facts.unlocks.map((u) => u.file), ['lib/a.test.mjs']);
  const d = decide({
    type: 'fix',
    gate: { verdict: 'PASS', rows: [] },
    acEvidence: [],
    integrity: { focusSkips: [] },
    risk: { migrations: [] },
    prose: {},
    missing: [],
    testLock: facts,
  });
  assert.ok(d.conditions.some((c) => /lib\/a\.test\.mjs/.test(c)));
  rmSync(root, { recursive: true, force: true });
});

// ---- R2-3 (major, conformance + adversarial): no page decision means no
// merge, unless the user overrode (AC-27).
test('AC-27: merge-approved refuses when the page decision is unavailable and there is no override', async () => {
  const root = makeRepo({ 'a.txt': 'a\n' });
  write(root, 'a.txt', 'b\n');
  git(root, ['commit', '-qam', 'feature']);
  const sha = git(root, ['rev-parse', 'feature/x']);
  git(root, ['checkout', '-q', 'development']);
  write(root, '.claude/state/approvals/feature__x.json', JSON.stringify({ branch: 'feature/x', sha, override: null }));
  const { mergeApproved } = await import(join(root, '.claude/hooks/merge-approved.mjs'));
  const r = mergeApproved({ root, branch: 'feature/x', decision: null, runCheck: () => ({ status: 0 }) });
  assert.equal(r.ok, false);
  assert.match(r.reason, /indispon|unavailable/i);
  rmSync(root, { recursive: true, force: true });
});

// ---- R2-4 (major, conformance + adversarial): git global options and a
// different target repo must not switch the merge/push guard off (AC-27).
test('AC-27: git -C / -c cannot bypass the merge and push guard', () => {
  const root = makeRepo({ 'a.txt': 'a\n' });
  write(root, 'a.txt', 'b\n');
  git(root, ['commit', '-qam', 'feature']);
  git(root, ['checkout', '-q', 'development']);
  // The session runs from somewhere else (e.g. an item worktree).
  const elsewhere = mkdtempSync(join(tmpdir(), 'wt-else-'));
  const run = (command) => hook(root, 'guard-stage.mjs', { tool_name: 'Bash', tool_input: { command }, cwd: elsewhere }).decision;
  assert.equal(run(`git -C ${root} push origin development`), 'deny');
  assert.equal(run(`git -C ${root} merge --no-ff feature/x`), 'deny');
  assert.equal(run(`git -C ${root} -c core.x=y merge feature/x`), 'deny');
  assert.equal(run(`cd ${root} && git merge feature/x`), 'deny');
  rmSync(root, { recursive: true, force: true });
  rmSync(elsewhere, { recursive: true, force: true });
});

// ====================== single-lens findings that survived the refute pass

const nowIso = () => new Date().toISOString();
function lockState(root, extra = {}) {
  write(
    root,
    '.claude/state/current.json',
    JSON.stringify({
      item: 'x',
      slug: 'x',
      type: 'feature',
      mode: 'auto',
      stage: 'implementation',
      touched: nowIso(),
      testLock: { files: ['lib/a.test.mjs'], snapshot: 's0' },
      ...extra,
    }),
  );
}
const gd = (root, payload) => hook(root, 'guard-stage.mjs', { cwd: root, ...payload }).decision;

// R2 (major): merge-approved merges into development only.
test('AC-27: merge-approved refuses when HEAD is not development', async () => {
  const root = makeRepo({ 'a.txt': 'a\n' });
  const sha = git(root, ['rev-parse', 'feature/x']);
  write(root, '.claude/state/approvals/feature__x.json', JSON.stringify({ branch: 'feature/x', sha, override: null }));
  const { mergeApproved } = await import(join(root, '.claude/hooks/merge-approved.mjs'));
  const r = mergeApproved({ root, branch: 'feature/x', decision: 'MERGE', runCheck: () => ({ status: 0 }) });
  assert.equal(r.ok, false);
  assert.match(r.reason, /development/);
  rmSync(root, { recursive: true, force: true });
});

// R3 (major): stages move forward one step; going back needs a recorded
// --rewind; skipping is refused.
test('AC-15: wf refuses skipping stages and records rewinds', () => {
  const root = makeRepo();
  walkTo(root, 'specs');
  approveSpec(root);
  assert.equal(wf(root, ['stage', 'implementation', '--no-red-check', 'x']).status, 1, 'specs → implementation skips tests');
  assert.equal(wf(root, ['stage', 'tests']).status, 0);
  // agent-split-token-cut AC-7: the stage moves need the run-split plans.
  recordLots((a) => wf(root, a), 'test-writer', featureDoc());
  assert.equal(wf(root, ['stage', 'implementation', '--no-red-check', 'x']).status, 0);
  recordLots((a) => wf(root, a), 'implementer', featureDoc());
  assert.equal(wf(root, toValidationArgs(root)).status, 0);
  assert.equal(wf(root, ['stage', 'tests']).status, 1, 'back without --rewind');
  const r = wf(root, ['stage', 'tests', '--rewind', 'spec gap found in validation']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(read(root, '.claude/state/current.json')).rewinds.at(-1).reason, 'spec gap found in validation');
  rmSync(root, { recursive: true, force: true });
});

test('AC-1: a hotfix cannot jump from implementation to docs past the lane check', () => {
  const root = makeRepo({ 'server/prisma/schema.prisma': 'model A {}\n' });
  wf(root, ['start', 'x', 'hotfix', 'incident']);
  wf(root, ['stage', 'implementation', '--no-red-check', 'x']);
  write(root, 'server/prisma/schema.prisma', 'model A { id Int }\n');
  assert.equal(wf(root, ['stage', 'docs']).status, 1);
  rmSync(root, { recursive: true, force: true });
});

// R4 (major): a stale item in the session's own tree keeps its test lock.
test('AC-15: the test lock holds for a stale item in the own tree', () => {
  const root = makeRepo({ 'lib/a.test.mjs': 'x\n' });
  lockState(root, { touched: new Date(Date.now() - 13 * 3600 * 1000).toISOString() });
  const edit = { tool_name: 'Edit', tool_input: { file_path: join(root, 'lib/a.test.mjs'), old_string: 'x', new_string: 'y' } };
  assert.equal(gd(root, edit), 'deny');
  rmSync(root, { recursive: true, force: true });
});

// R5 (major): the pipeline state file is written only by wf.
test('AC-15: no tool may write .claude/state/current.json', () => {
  const root = makeRepo({ 'lib/a.test.mjs': 'x\n' });
  lockState(root);
  const w = { tool_name: 'Write', tool_input: { file_path: join(root, '.claude/state/current.json'), content: '{}' } };
  assert.equal(gd(root, w), 'deny');
  assert.equal(gd(root, { tool_name: 'Bash', tool_input: { command: "echo '{}' > .claude/state/current.json" } }), 'deny');
  rmSync(root, { recursive: true, force: true });
});

// R6 (major): write paths the Bash scanner missed. pipeline-exemplos-autonomia:
// the test lock no longer denies Bash (a PostToolUse hook restores the file);
// the user-only state files stay out of reach.
test('AC-16: a link over a user-only state file is denied', () => {
  const root = makeRepo({ 'lib/a.test.mjs': 'x\n' });
  lockState(root);
  assert.equal(gd(root, { tool_name: 'Bash', tool_input: { command: 'ln -sf /tmp/u.json .claude/state/unlocks.json' } }), 'deny');
  rmSync(root, { recursive: true, force: true });
});

// R7 (major; user decision: keep plain git merge, the guard re-checks the page
// decision recorded with the approval and fails closed without one).
test('AC-27: a plain git merge needs a page decision that allows it, or an override', () => {
  const root = makeRepo({ 'a.txt': 'a\n' });
  write(root, 'a.txt', 'b\n');
  git(root, ['commit', '-qam', 'feature']);
  const sha = git(root, ['rev-parse', 'feature/x']);
  git(root, ['checkout', '-q', 'development']);
  const approve = (a) =>
    write(root, '.claude/state/approvals/feature__x.json', JSON.stringify({ branch: 'feature/x', sha, ...a }));
  const merge = () => gd(root, { tool_name: 'Bash', tool_input: { command: 'git merge --no-ff feature/x' } });
  approve({ decision: 'NÃO MERGEAR', override: null });
  assert.equal(merge(), 'deny');
  approve({ decision: null, override: null });
  assert.equal(merge(), 'deny', 'no decision → fail closed');
  approve({ decision: 'NÃO MERGEAR', override: 'decisão do usuário' });
  assert.equal(merge(), 'allow');
  approve({ decision: 'MERGE COM CONDIÇÕES', override: null });
  assert.equal(merge(), 'allow');
  rmSync(root, { recursive: true, force: true });
});

// Q1 (major): an assertion ABOUT an error type is still an assertion.
test('AC-8: an assertion that names TypeError is RED for the right reason', async () => {
  const { classifyFailure } = await import('./red-check.mjs');
  assert.equal(
    classifyFailure('expect(received).toThrow(expected)\n\nExpected constructor: TypeError\n\nReceived function did not throw'),
    'right',
  );
  assert.equal(classifyFailure('TypeError: service.create is not a function\n    at Object.<anonymous>'), 'wrong');
});

// Q2 (major): node:test suite rows are not leaf results.
test('AC-8: a describe("AC-n …") with a failing assertion inside is RED for the right reason', async () => {
  const root = makeRepo();
  write(
    root,
    'lib/s.test.mjs',
    "import { describe, it } from 'node:test';\nimport assert from 'node:assert/strict';\ndescribe('AC-3 the thing', () => { it('returns 2', () => { assert.equal(1, 2); }); });\n",
  );
  const { runItemTests, evaluateRed } = await import(join(root, '.claude/hooks/red-check.mjs'));
  const r = evaluateRed(['AC-3'], runItemTests(root, ['lib/s.test.mjs']));
  assert.deepEqual(r.okAcs, ['AC-3']);
  assert.deepEqual(r.wrongReason, []);
  rmSync(root, { recursive: true, force: true });
});

// Q3 (major): a NEW dotted name collides only if the whole name (or its owner) exists.
test('AC-4: a new Class.method is not refused because the method name is common', async () => {
  const { checkInterface } = await import('./interface-check.mjs');
  const search = (t) => t === 'list';
  assert.equal(checkInterface([{ kind: 'novo', name: 'MotivoService.list' }], search).ok, true);
});

// Q4 (major): permission decorators and tenancy filters are a perms risk wherever they live.
test('AC-2: @RequirePerm / contaId edits in server code put the diff in the perms axis', async () => {
  const { riskAxes } = await import('./risk-paths.mjs');
  assert.ok(riskAxes(['server/src/rodizio/rodizio.controller.ts'], () => "@RequirePerm('rodizio.edit')").includes('perms'));
  assert.ok(riskAxes(['server/src/a/a.repository.ts'], () => 'where: { contaId }').includes('perms'));
});

// Q5 (major): hook tests are part of the mechanic's run.
test('AC-19: the mechanic runs the item hook tests', async () => {
  const { planCommands } = await import('./gate-mechanic.mjs');
  const spec = planCommands({ packages: [], scope: 'specific', tests: ['.claude/hooks/a.test.mjs'] }).map((c) => c.cmd);
  assert.ok(spec.includes('node --test .claude/hooks/a.test.mjs'));
  const all = planCommands({ packages: [], scope: 'all', tests: [] }).map((c) => c.cmd);
  assert.ok(all.some((c) => c.startsWith('node --test .claude/hooks')));
});
