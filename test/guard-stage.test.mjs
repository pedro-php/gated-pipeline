// Fix: guard-cross-worktree-root — the stage gate must key off the root of the
// FILE being written (its worktree's state), not the session cwd.
// Run: node --test .claude/hooks/guard-stage.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOK = join(dirname(fileURLToPath(import.meta.url)), 'guard-stage.mjs');

// A temp dir that is its own pipeline root: it carries a .claude/ (so findRoot
// stops here) and, optionally, an active state at the given stage.
function makeRoot(prefix, state) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  mkdirSync(join(root, '.claude', 'state'), { recursive: true });
  if (state) {
    writeFileSync(
      join(root, '.claude', 'state', 'current.json'),
      JSON.stringify(state, null, 2) + '\n',
    );
  }
  return root;
}

function runHook(payload) {
  const r = spawnSync('node', [HOOK], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
  });
  let decision = 'allow';
  if (r.stdout && r.stdout.trim()) {
    try {
      decision =
        JSON.parse(r.stdout).hookSpecificOutput?.permissionDecision || 'allow';
    } catch {
      /* non-JSON stdout => treat as allow */
    }
  }
  return { decision, status: r.status, stdout: r.stdout };
}

// `touched` is what separates a live item from an abandoned worktree's
// leftovers; state written by wf always carries it.
const now = () => new Date().toISOString();
const SPECS = { item: 'x', slug: 'x', type: 'fix', stage: 'specs', touched: now() };
const TESTS = { item: 'x', slug: 'x', type: 'fix', stage: 'tests', touched: now() };

test('guard-cross-worktree-root: src write during specs is denied using the FILE root, not cwd', () => {
  const fileRoot = makeRoot('wt-file-', SPECS); // has active specs state
  const cwdRoot = makeRoot('wt-cwd-', null); // cwd elsewhere, no state
  const res = runHook({
    tool_name: 'Write',
    tool_input: { file_path: join(fileRoot, 'frontend/src/x.ts') },
    cwd: cwdRoot,
  });
  assert.equal(res.decision, 'deny');
  rmSync(fileRoot, { recursive: true, force: true });
  rmSync(cwdRoot, { recursive: true, force: true });
});

test('guard-cross-worktree-root: a Bash redirect target is classified against its own file root', () => {
  const fileRoot = makeRoot('wt-file-', SPECS);
  const cwdRoot = makeRoot('wt-cwd-', null);
  const res = runHook({
    tool_name: 'Bash',
    tool_input: { command: `echo hi > ${join(fileRoot, 'server/src/y.ts')}` },
    cwd: cwdRoot,
  });
  assert.equal(res.decision, 'deny');
  rmSync(fileRoot, { recursive: true, force: true });
  rmSync(cwdRoot, { recursive: true, force: true });
});

test('guard-cross-worktree-root: docs write during specs is allowed (common case, cwd == file root)', () => {
  const root = makeRoot('wt-', SPECS);
  const res = runHook({
    tool_name: 'Write',
    tool_input: { file_path: join(root, 'docs/x.md') },
    cwd: root,
  });
  assert.equal(res.decision, 'allow');
  rmSync(root, { recursive: true, force: true });
});

test('guard-cross-worktree-root: no active state anywhere allows a src write', () => {
  const root = makeRoot('wt-', null);
  const res = runHook({
    tool_name: 'Write',
    tool_input: { file_path: join(root, 'frontend/src/x.ts') },
    cwd: root,
  });
  assert.equal(res.decision, 'allow');
  rmSync(root, { recursive: true, force: true });
});

// --- loop fixes -----------------------------------------------------------

// NOTE: the superseded version of this test asserted that a stale item in the
// SESSION'S OWN tree stops gating. That silently disabled the stage order —
// source became writable during `specs` with no denial. Staleness now only
// disarms FOREIGN roots (see the AC-13 sweep test); the own-tree case denies
// with a revive/abandon message (see the AC-5 own-tree test below).

test('AC-9: deny names the command that unblocks it and the state file it read', () => {
  const root = makeRoot('wt-', SPECS);
  const res = runHook({
    tool_name: 'Write',
    tool_input: { file_path: join(root, 'frontend/src/x.ts') },
    cwd: root,
  });
  assert.equal(res.decision, 'deny');
  assert.match(res.stdout, /wf\.mjs stage tests/);
  assert.match(res.stdout, /current\.json/);
  rmSync(root, { recursive: true, force: true });
});

test('AC-7: test-support files under src/ are writable during the tests stage', () => {
  const root = makeRoot('wt-', TESTS);
  for (const p of [
    'frontend/src/test-utils/render.tsx',
    'server/src/__mocks__/prisma.ts',
    'frontend/src/__tests__/a.tsx',
    'server/src/app.e2e-spec.ts',
    'frontend/src/setupTests.ts',
  ]) {
    const res = runHook({
      tool_name: 'Write',
      tool_input: { file_path: join(root, p) },
      cwd: root,
    });
    assert.equal(res.decision, 'allow', `${p} must be writable during tests`);
  }
  rmSync(root, { recursive: true, force: true });
});

// Asserted at SPECS, where `test` is denied and `other` is allowed — at the
// tests stage both classes pass and the assertion would prove nothing.
test('AC-7: test-support names outside src/ stay "other" and stay writable', () => {
  const root = makeRoot('wt-', SPECS);
  for (const p of ['scripts/fixtures/seed.json', 'templates/frontend/__mocks__/a.js']) {
    const res = runHook({
      tool_name: 'Write',
      tool_input: { file_path: join(root, p) },
      cwd: root,
    });
    assert.equal(res.decision, 'allow', `${p} is not app test-support`);
  }
  rmSync(root, { recursive: true, force: true });
});

test('AC-7: real source is still locked during the tests stage', () => {
  const root = makeRoot('wt-', TESTS);
  const res = runHook({
    tool_name: 'Write',
    tool_input: { file_path: join(root, 'frontend/src/pages/Home.tsx') },
    cwd: root,
  });
  assert.equal(res.decision, 'deny');
  rmSync(root, { recursive: true, force: true });
});

test('AC-8: a read-only Bash command mentioning a src path is not a write target', () => {
  const root = makeRoot('wt-', SPECS);
  const src = join(root, 'frontend/src/x.ts');
  for (const command of [
    `grep -rn 'a -> ${src}' .`,
    `echo "see ${src}"`,
    `sed -n '1,5p' ${src}`,
  ]) {
    const res = runHook({ tool_name: 'Bash', tool_input: { command }, cwd: root });
    assert.equal(res.decision, 'allow', `must not deny: ${command}`);
  }
  rmSync(root, { recursive: true, force: true });
});

test('AC-8: real Bash writes are still gated', () => {
  const root = makeRoot('wt-', SPECS);
  const src = join(root, 'frontend/src/x.ts');
  for (const command of [`echo hi > ${src}`, `sed -i 's/a/b/' ${src}`, `touch ${src}`]) {
    const res = runHook({ tool_name: 'Bash', tool_input: { command }, cwd: root });
    assert.equal(res.decision, 'deny', `must deny: ${command}`);
  }
  rmSync(root, { recursive: true, force: true });
});

// Quoting a path is the normal way to write one. Blanking quoted runs deleted
// the target along with the quotes and turned the gate off for anyone who
// quoted — while the deny text suggested quoting as a workaround.
test('AC-8: quoting the target does not hide the write', () => {
  const root = makeRoot('wt-', SPECS);
  const src = join(root, 'frontend/src/x.ts');
  for (const command of [
    `echo hi > "${src}"`,
    `echo hi > '${src}'`,
    `echo hi >> "${src}"`,
    `printf x | tee "${src}"`,
    `sed -i s/a/b/ "${src}"`,
    `sed --in-place s/a/b/ ${src}`,
    `sed -i.bak s/a/b/ ${src}`,
  ]) {
    const res = runHook({ tool_name: 'Bash', tool_input: { command }, cwd: root });
    assert.equal(res.decision, 'deny', `must deny: ${command}`);
  }
  rmSync(root, { recursive: true, force: true });
});

test('AC-8: a write is not hidden by trailing statements or redirects', () => {
  const root = makeRoot('wt-', SPECS);
  const src = join(root, 'frontend/src/x.ts');
  for (const command of [
    `cp /tmp/a.ts ${src}\necho done`,
    `cp /tmp/a.ts ${src} > /dev/null`,
    `cp -t ${join(root, 'frontend/src')} /tmp/a.ts`,
    `touch /tmp/a.ts ${src}`,
    `dd if=/tmp/a.ts of=${src}`,
    `mkdir -p /tmp/z && echo hi > ${src}`,
  ]) {
    const res = runHook({ tool_name: 'Bash', tool_input: { command }, cwd: root });
    assert.equal(res.decision, 'deny', `must deny: ${command}`);
  }
  rmSync(root, { recursive: true, force: true });
});

// The redirect flag must mark exactly ONE token. When it leaked, `2>&1` armed
// it across the statement, `tee` was eaten as a redirect target and dropped
// out of argv, and the write it performed was never gated.
test('AC-8: a redirect elsewhere in the statement does not swallow the writer', () => {
  const root = makeRoot('wt-', SPECS);
  const src = join(root, 'frontend/src/x.ts');
  for (const command of [
    `npm --prefix frontend run build 2>&1 | tee ${src}`,
    `grep -rn foo . 2>/dev/null | tee ${src}`,
    `echo a > /tmp/log | cp /tmp/a.ts ${src}`,
    `> /tmp/a.log cp /tmp/x.ts ${src}`,
    `sed -i 2>/dev/null 's/a/b/' ${src}`,
  ]) {
    const res = runHook({ tool_name: 'Bash', tool_input: { command }, cwd: root });
    assert.equal(res.decision, 'deny', `must deny: ${command}`);
  }
  rmSync(root, { recursive: true, force: true });
});

// A trailing comment made `fixture` the "last operand" of cp/mv.
test('AC-8: a trailing shell comment is not the destination', () => {
  const root = makeRoot('wt-', SPECS);
  const src = join(root, 'frontend/src/x.ts');
  for (const command of [
    `cp /tmp/a.ts ${src}   # copy the fixture`,
    `mv /tmp/a.ts ${src} #rename`,
  ]) {
    const res = runHook({ tool_name: 'Bash', tool_input: { command }, cwd: root });
    assert.equal(res.decision, 'deny', `must deny: ${command}`);
  }
  // A comment mentioning a path is still just a comment.
  const readonly = runHook({
    tool_name: 'Bash',
    tool_input: { command: `ls /tmp   # see ${src}` },
    cwd: root,
  });
  assert.equal(readonly.decision, 'allow');
  rmSync(root, { recursive: true, force: true });
});

test('AC-8: install and rsync destinations are gated too', () => {
  const root = makeRoot('wt-', SPECS);
  const src = join(root, 'frontend/src/x.ts');
  for (const command of [
    `install -m 644 /tmp/a.ts ${src}`,
    `rsync -a /tmp/a.ts ${src}`,
    `echo hi >| ${src}`,
  ]) {
    const res = runHook({ tool_name: 'Bash', tool_input: { command }, cwd: root });
    assert.equal(res.decision, 'deny', `must deny: ${command}`);
  }
  rmSync(root, { recursive: true, force: true });
});

test('AC-8: read-only commands stay allowed after the tokenizer rewrite', () => {
  const root = makeRoot('wt-', SPECS);
  const src = join(root, 'frontend/src/x.ts');
  for (const command of [
    `grep -rn 'a -> ${src}' .`,
    `grep -rn "x => y" ${src}`,
    `sed -n '1,5p' ${src}`,
    `cat ${src} | head -20`,
    `npm --prefix server run lint 2>&1 | tail -5`,
    `node --test ${src} > /tmp/out.log`,
    `diff ${src} /tmp/other.ts`,
    // The redirect flag must mark ONE token. If it leaks, the word after the
    // redirect target is also treated as written and this denies a path that
    // nothing writes.
    `echo hi > /tmp/out.log ${src}`,
    `cat ${src} 2>/dev/null | head -5`,
  ]) {
    const res = runHook({ tool_name: 'Bash', tool_input: { command }, cwd: root });
    assert.equal(res.decision, 'allow', `must not deny: ${command}`);
  }
  rmSync(root, { recursive: true, force: true });
});

// AC-12: `cp a b dest/` writes ONE path (dest/), not two. Reading the second
// operand as the destination accuses a source file of being written.
test('AC-12: cp/mv destination is the last operand, not the second', () => {
  const root = makeRoot('wt-', SPECS);
  const a = join(root, 'frontend/src/a.ts');
  const b = join(root, 'frontend/src/b.ts');
  const outside = '/tmp/somewhere-else';
  const res = runHook({
    tool_name: 'Bash',
    tool_input: { command: `cp ${a} ${b} ${outside}/` },
    cwd: root,
  });
  assert.equal(res.decision, 'allow', 'sources are read, only the last operand is written');

  const into = runHook({
    tool_name: 'Bash',
    tool_input: { command: `cp /tmp/x.ts /tmp/y.ts ${join(root, 'frontend/src')}/` },
    cwd: root,
  });
  assert.equal(into.decision, 'deny', 'copying INTO gated src must still be denied');

  const two = runHook({
    tool_name: 'Bash',
    tool_input: { command: `mv /tmp/x.ts ${b}` },
    cwd: root,
  });
  assert.equal(two.decision, 'deny', 'two-operand mv still gates its destination');
  rmSync(root, { recursive: true, force: true });
});

// AC-13: the validator sweeps broad paths from a subagent. A dead item in
// ANOTHER worktree must not deny those calls.
test('AC-13: a dead item in another worktree does not deny the validator sweep', () => {
  const dead = makeRoot('wt-dead-', {
    ...SPECS,
    touched: new Date(Date.now() - 72 * 3600e3).toISOString(),
  });
  const mine = makeRoot('wt-mine-', null);
  const res = runHook({
    tool_name: 'Bash',
    tool_input: { command: `echo x > ${join(dead, 'server/src/y.ts')}` },
    cwd: mine,
  });
  assert.equal(res.decision, 'allow');
  for (const r of [dead, mine]) rmSync(r, { recursive: true, force: true });
});

// The write gate is the stage order. Dropping it for a stale item would let
// source be written during `specs` with no denial at all.
test('AC-5: a stale item in the SESSION\'s own tree still gates, and says so', () => {
  const root = makeRoot('wt-', {
    ...SPECS,
    touched: new Date(Date.now() - 48 * 3600e3).toISOString(),
  });
  const res = runHook({
    tool_name: 'Write',
    tool_input: { file_path: join(root, 'frontend/src/x.ts') },
    cwd: root,
  });
  assert.equal(res.decision, 'deny');
  assert.match(res.stdout, /12h/);
  assert.match(res.stdout, /abandon/);
  rmSync(root, { recursive: true, force: true });
});

test('AC-13: a live foreign item denies with cross-tree wording, not this stage', () => {
  // The fixture MUST carry a session: every foreign worktree belongs to another
  // session, so comparing sessions here disarmed the cross-tree gate entirely.
  // Without this key the test passed while the branch was unreachable.
  const foreign = makeRoot('wt-foreign-', { ...SPECS, session: 's-other' });
  const mine = makeRoot('wt-mine-', {
    item: 'mine',
    slug: 'mine',
    type: 'fix',
    stage: 'validation',
    touched: now(),
  });
  const res = runHook({
    tool_name: 'Write',
    tool_input: { file_path: join(foreign, 'frontend/src/x.ts') },
    cwd: mine,
    // A real payload always carries the session id. Omitting it made the
    // session comparison a no-op, hiding that foreign items had stopped
    // gating entirely.
    session_id: 's-mine',
  });
  assert.equal(res.decision, 'deny');
  assert.match(res.stdout, /another worktree/);
  // The old text ordered a stage advance that would mutate the WRONG root.
  assert.doesNotMatch(res.stdout, /You are in the SPECS stage/);
  assert.doesNotMatch(res.stdout, /wf\.mjs stage tests/);
  for (const r of [foreign, mine]) rmSync(r, { recursive: true, force: true });
});

test('AC-7: every class the AC names is asserted', () => {
  const root = makeRoot('wt-', TESTS);
  // Paths must sit UNDER an app src/ root: `server/jest.setup.ts` classifies as
  // "other" and is writable at every stage, so asserting it pinned nothing.
  for (const p of [
    'frontend/src/fixtures/a.ts',
    'server/src/jest.setup.ts',
    'frontend/src/vitest.setup.ts',
  ]) {
    const res = runHook({
      tool_name: 'Write',
      tool_input: { file_path: join(root, p) },
      cwd: root,
    });
    assert.equal(res.decision, 'allow', `${p} must be writable during tests`);
  }
  // Not in AC-7: a plausible production module must stay locked.
  const creep = runHook({
    tool_name: 'Write',
    tool_input: { file_path: join(root, 'frontend/src/testing/widget.ts') },
    cwd: root,
  });
  assert.equal(creep.decision, 'deny', 'src/testing/ is not test-support');
  rmSync(root, { recursive: true, force: true });
});
