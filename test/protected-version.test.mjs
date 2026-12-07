// Feature pipeline-examples-autonomy, round 1 — the PROTECTED VERSION of a
// locked test (AC-44 "Protected version", rows c, j, k, l and the addendum rows
// m, n, o), who may edit a locked test (AC-28), and `current.json` written
// through a temporary file.
//
// One rule: a locked test must equal its protected version — the last content
// the test-owner wrote, or the lock's restore reference while the owner never
// touched the file. An unlock opens nothing to anybody else.
// Run: node --test .claude/hooks/protected-version.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync, mkdirSync, chmodSync, linkSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, write, read, hook, wf, walkTo, git, commitAll } from './test-kit.mjs';
import { snapshotTree } from './gate-diff.mjs';
import { writeState } from './state.mjs';

const A = 'lib/a.test.mjs';
const B = 'lib/b.test.mjs';
// A third locked test no fixture ever changes: it must never be rewritten.
const C = 'lib/c.test.mjs';
const A_OLD = "import { test } from 'node:test';\ntest('a', () => {});\n";
const B_OLD = "import { test } from 'node:test';\ntest('b', () => {});\n";
const STATE = '.claude/state';
const PROTECTED = `${STATE}/protected-tests.json`;
const LOG = `${STATE}/test-lock.log`;
const SID = 's-1';
const now = () => new Date().toISOString();
const done = (root) => rmSync(root, { recursive: true, force: true });

function lockedRepo() {
  const root = makeRepo({ [A]: A_OLD, [B]: B_OLD, [C]: B_OLD, 'lib/a.mjs': 'export const a = 1;\n' });
  const state = { item: 'x', slug: 'x', type: 'feature', flow: 2, stage: 'implementation', session: SID, touched: now() };
  write(root, `${STATE}/current.json`, JSON.stringify({ ...state, testLock: { files: [A, B, C], snapshot: snapshotTree(root) } }, null, 2));
  return root;
}

// The Bash PostToolUse hook, as Claude Code runs it after a command.
function restore(root, extra = {}) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const payload = { session_id: SID, hook_event_name: 'PostToolUse', cwd: root, tool_name: 'Bash', tool_input: { command: 'true' }, ...extra };
  const r = spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'lock-restore.mjs')], { cwd: root, input: JSON.stringify(payload), encoding: 'utf8', env });
  let context = '';
  try {
    context = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
  } catch {
    /* silent hook */
  }
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', context };
}
const logOf = (root) =>
  (read(root, LOG) ?? '')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));

const request = (root, file, session = SID) =>
  write(root, `${STATE}/unlock-requests.json`, JSON.stringify([{ file, reason: 'the spec renamed the field', session, at: now() }]));
const writeTool = (root, file, content) => ({ tool_name: 'Write', tool_input: { file_path: join(root, file), content } });

// The test-owner's Write of a locked test: what the tool did on disk, then the
// PostToolUse hook that records it.
function ownerWrites(root, file, content, over = {}) {
  write(root, file, content);
  return hook(root, 'unlock-record.mjs', {
    hook_event_name: 'PostToolUse',
    session_id: SID,
    agent_type: 'test-owner',
    tool_response: { success: true },
    ...writeTool(root, file, content),
    ...over,
  });
}
const guard = (root, tool, over = {}) => hook(root, 'guard-stage.mjs', { session_id: SID, permission_mode: 'default', ...tool, ...over });

// ------------------------------------------------ AC-44 "Protected version"

test('AC-44.c: an unlocked test changed by a Bash command of another agent goes back to the last version the test-owner wrote', () => {
  const root = lockedRepo();
  request(root, A);
  ownerWrites(root, A, A_OLD + '// owner v1\n');
  write(root, A, 'tampered\n');
  const r = restore(root, { agent_type: 'implementer' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read(root, A), A_OLD + '// owner v1\n', 'not what the command left, and not the photograph either');
  assert.deepEqual(
    logOf(root).map((e) => [e.file, e.tool, e.restored]),
    [[A, 'Bash', true]],
  );
  assert.ok(r.context.includes(A), r.context);
  done(root);
});

test('AC-44.c: the same holds when the Bash command is the main agent\'s, or the test-owner\'s own — only Edit/Write changes a locked test', () => {
  for (const agent of [undefined, 'test-owner']) {
    const root = lockedRepo();
    request(root, A);
    ownerWrites(root, A, A_OLD + '// owner v1\n');
    write(root, A, 'tampered\n');
    const r = restore(root, agent ? { agent_type: agent } : {});
    assert.equal(r.status, 0, r.stderr);
    assert.equal(read(root, A), A_OLD + '// owner v1\n', String(agent));
    done(root);
  }
});

test('AC-44.c: an unlock with no version recorded by the test-owner protects nothing else — the test goes back to the restore reference', () => {
  const root = lockedRepo();
  write(root, `${STATE}/unlocks.json`, JSON.stringify([{ file: A, at: now(), session: SID, via: 'test-owner', reason: 'fixture' }]));
  write(root, A, 'rewritten by a command\n');
  const r = restore(root);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read(root, A), A_OLD, 'being unlocked does not make a command\'s content the protected one');
  done(root);
});

test('AC-44: a test-owner edit older than the protected versions (named in unlock-history.jsonl, no version recorded) is adopted once as the protected version, not undone', () => {
  const root = lockedRepo();
  // An item already in progress: the history names the file, nothing holds its content.
  write(root, `${STATE}/unlock-history.jsonl`, JSON.stringify({ file: A, at: now(), session: 'an-older-session', via: 'test-owner', reason: 'fixture' }) + '\n');
  write(root, A, A_OLD + '// owner, old rules\n');
  write(root, B, 'tampered\n');
  assert.equal(read(root, PROTECTED), null, 'fixture: no protected version yet');

  const first = restore(root);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(read(root, A), A_OLD + '// owner, old rules\n', 'the edit made under the old rules is kept');
  assert.equal(read(root, B), B_OLD, 'a locked test the history does not name still goes back');
  assert.ok(!first.context.includes(A), first.context);
  const versions = JSON.parse(read(root, PROTECTED));
  assert.deepEqual(
    versions.map((e) => [e.file, e.via, Buffer.from(e.content, 'base64').toString('utf8')]),
    [[A, 'history', A_OLD + '// owner, old rules\n']],
  );

  // Adopted once: from here on a command's content is undone like any other.
  write(root, A, 'tampered\n');
  restore(root);
  assert.equal(read(root, A), A_OLD + '// owner, old rules\n');
  assert.equal(JSON.parse(read(root, PROTECTED))[0].at, versions[0].at, 'the adopted version is not replaced');
  done(root);
});

test('AC-44.k: the test-owner edits again a test it already unlocked — the protected version becomes the new one', () => {
  const root = lockedRepo();
  request(root, A);
  ownerWrites(root, A, A_OLD + '// owner v1\n');
  // Second edit: the request was consumed, the unlock of the session stands.
  ownerWrites(root, A, A_OLD + '// owner v2\n');
  const quiet = restore(root);
  assert.equal(quiet.stdout.trim(), '', 'the owner\'s second edit is not undone');
  assert.equal(read(root, A), A_OLD + '// owner v2\n');

  write(root, A, 'tampered\n');
  restore(root);
  assert.equal(read(root, A), A_OLD + '// owner v2\n', 'a command brings back v2, never v1');
  const versions = JSON.parse(read(root, PROTECTED)).filter((e) => e.file === A);
  assert.equal(versions.length, 1, 'one protected version per file');
  done(root);
});

test('AC-44.l: a resumed session (another session_id) leaves a test the test-owner edited intact — and still protects it', () => {
  const root = lockedRepo();
  request(root, A);
  ownerWrites(root, A, A_OLD + '// owner v1\n');
  const r = restore(root, { session_id: 's-resumed' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '', 'nothing restored, nothing said');
  assert.equal(read(root, A), A_OLD + '// owner v1\n');
  assert.deepEqual(logOf(root), []);

  write(root, A, 'tampered in the resumed session\n');
  restore(root, { session_id: 's-resumed' });
  assert.equal(read(root, A), A_OLD + '// owner v1\n', 'the protected version does not depend on the session id');
  done(root);
});

test('AC-44.l: with the active unlocks gone (wf.mjs test-lock, or a resumed session) the version the test-owner wrote is still the protected one', () => {
  const root = lockedRepo();
  request(root, A);
  ownerWrites(root, A, A_OLD + '// owner v1\n');
  const relock = wf(root, ['test-lock', A]);
  assert.equal(relock.status, 0, relock.stderr);
  const r = restore(root);
  assert.equal(r.stdout.trim(), '', 'relocking does not send the file back to the photograph');
  assert.equal(read(root, A), A_OLD + '// owner v1\n');
  done(root);
});

test('AC-44.j: one locked test and one already edited by the test-owner, both changed by the same command — each goes back to its own protected version', () => {
  const root = lockedRepo();
  request(root, B);
  ownerWrites(root, B, B_OLD + '// owner\n');
  write(root, A, 'a tampered\n');
  write(root, B, 'b tampered\n');
  const r = restore(root);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read(root, A), A_OLD, 'never touched by the owner: the photograph');
  assert.equal(read(root, B), B_OLD + '// owner\n', 'edited by the owner: what it wrote');
  assert.deepEqual(
    logOf(root)
      .map((e) => [e.file, e.restored])
      .sort(),
    [
      [A, true],
      [B, true],
    ],
  );
  assert.ok(r.context.includes(A) && r.context.includes(B), r.context);
  done(root);
});

test('AC-44 Protected version: unlock-record stores what the test-owner wrote, only for the test-owner and only for a locked test', () => {
  const root = lockedRepo();
  request(root, A);
  ownerWrites(root, A, 'by an implementer\n', { agent_type: 'implementer' });
  assert.equal(read(root, PROTECTED), null, 'another agent records no protected version');
  ownerWrites(root, 'lib/new.test.mjs', 'new\n');
  assert.equal(read(root, PROTECTED), null, 'a file outside the lock has none');
  write(root, A, A_OLD);

  ownerWrites(root, A, A_OLD + '// owner\n');
  assert.notEqual(read(root, PROTECTED), null, 'the version the test-owner wrote is recorded');
  const list = JSON.parse(read(root, PROTECTED));
  assert.deepEqual(
    list.map((e) => e.file),
    [A],
  );
  assert.equal(Buffer.from(list[0].content, 'base64').toString('utf8'), A_OLD + '// owner\n');
  done(root);
});

// --------------------------------------------------------------- AC-44.n

function rewoundRepo() {
  const root = makeRepo({ [A]: A_OLD, [B]: B_OLD, 'lib/a.mjs': 'export const a = 1;\n' });
  walkTo(root, 'implementation');
  return root;
}
const step = (root, args) => {
  const r = wf(root, args);
  assert.equal(r.status, 0, `wf ${args.join(' ')}: ${r.stderr}`);
  return r.json;
};

test('AC-44.n: after a rewind to tests, a test rewritten there and the return to implementation, the first Bash command does not put the old content back', () => {
  const root = rewoundRepo();
  const original = JSON.parse(read(root, `${STATE}/current.json`)).testLock.snapshot;
  step(root, ['stage', 'tests', '--rewind', 'the test pinned the wrong field']);
  write(root, A, A_OLD + '// rewritten in tests\n');
  const state = step(root, ['stage', 'implementation', '--no-red-check', 'fixture']);

  const r = restore(root);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read(root, A), A_OLD + '// rewritten in tests\n', 'the rewrite made in the tests stage stays');
  assert.equal(r.stdout.trim(), '');
  assert.equal(state.testLock.snapshot, original, 'the original photograph is kept: it is what the weakened-test comparison reads');

  write(root, A, 'tampered after the return\n');
  restore(root);
  assert.equal(read(root, A), A_OLD + '// rewritten in tests\n', 'the lock now restores to what it photographed on this entry');
  done(root);
});

test('AC-44.n: a version the test-owner recorded before the rewind does not come back over the test rewritten in tests', () => {
  const root = rewoundRepo();
  request(root, A);
  ownerWrites(root, A, A_OLD + '// owner, first pass\n');
  step(root, ['stage', 'tests', '--rewind', 'the test pinned the wrong field']);
  write(root, A, A_OLD + '// rewritten in tests\n');
  step(root, ['stage', 'implementation', '--no-red-check', 'fixture']);
  restore(root);
  assert.equal(read(root, A), A_OLD + '// rewritten in tests\n');
  done(root);
});

// --------------------------------------------------------------- AC-44.m

// Round 2 replaced the row: there is no exception for `development`.
test('AC-44.m: a locked test that became equal to the file at refs/heads/development (a merge of development) goes back to its protected version like any change', () => {
  const root = lockedRepo();
  const DEV = A_OLD + '// changed on development\n';
  git(root, ['checkout', '-q', 'development']);
  write(root, A, DEV);
  commitAll(root, 'development moves');
  git(root, ['checkout', '-q', 'feature/x']);
  git(root, ['merge', '-q', 'development']);
  assert.equal(read(root, A), DEV, 'fixture: the merge brought the file');

  const r = restore(root);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read(root, A), A_OLD, 'what development holds is no exception');
  assert.ok(r.context.includes(A) && /restored/.test(r.context), `the context says the file was restored: ${r.context}`);
  assert.deepEqual(
    logOf(root).map((e) => [e.file, e.restored]),
    [[A, true]],
  );
  assert.equal(read(root, PROTECTED), null, 'and nothing is adopted as the protected version');
  done(root);
});

test('AC-44.m: content that only equals the item branch\'s own HEAD is not exempt — a commit by an agent proves nothing', () => {
  const root = lockedRepo();
  write(root, A, A_OLD + '// weakened and committed\n');
  commitAll(root, 'agent commit');
  const r = restore(root);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read(root, A), A_OLD);
  assert.deepEqual(
    logOf(root).map((e) => [e.file, e.restored]),
    [[A, true]],
  );
  done(root);
});

// --------------------------------------------------------------- AC-44.o

test('AC-44.o: a locked path that became a directory does not stop the others — the changed one goes back, the directory is logged restored: false and reported', () => {
  const root = lockedRepo();
  rmSync(join(root, A));
  mkdirSync(join(root, A));
  write(root, B, 'b tampered\n');
  const r = restore(root);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read(root, B), B_OLD, 'the other locked test is restored');
  assert.deepEqual(
    logOf(root)
      .map((e) => [e.file, e.restored])
      .sort(),
    [
      [A, false],
      [B, true],
    ],
  );
  assert.ok(r.context.includes(A) && /NOT/.test(r.context), `the context reports the path it could not restore: ${r.context}`);
  done(root);
});

test('AC-44.o: a locked test made unreadable does not stop the others either', { skip: process.getuid?.() === 0 && 'root ignores file permissions' }, () => {
  const root = lockedRepo();
  chmodSync(join(root, A), 0o000);
  write(root, B, 'b tampered\n');
  try {
    const r = restore(root);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(read(root, B), B_OLD);
    const log = logOf(root);
    assert.deepEqual(
      log.filter((e) => e.file === B).map((e) => e.restored),
      [true],
    );
    assert.deepEqual(
      log.filter((e) => e.file === A).map((e) => e.restored),
      [false],
      'unreadable and unwritable: logged, never silently skipped',
    );
    assert.ok(r.context.includes(A), r.context);
  } finally {
    chmodSync(join(root, A), 0o644);
    done(root);
  }
});

// ----------------------------------------------------------------- AC-28

test('AC-28.c: the main agent is denied a locked test even after the test-owner unlocked it in this session', () => {
  const root = lockedRepo();
  request(root, A);
  ownerWrites(root, A, A_OLD + '// owner\n');
  const r = guard(root, writeTool(root, A, 'x\n'));
  assert.equal(r.decision, 'deny', 'an unlock opens the file to nobody but its owner');
  assert.match(r.reason, /test-owner/);
  done(root);
});

test('AC-28.d: the implementer — any agent that is not the test-owner — is denied a locked test even after an unlock of this session', () => {
  const root = lockedRepo();
  request(root, A);
  ownerWrites(root, A, A_OLD + '// owner\n');
  for (const agent of ['implementer', 'test-writer', 'general-purpose']) {
    const r = guard(root, writeTool(root, A, 'x\n'), { agent_type: agent });
    assert.equal(r.decision, 'deny', agent);
  }
  done(root);
});

test('AC-28.a: the test-owner edits again a test it unlocked in this session, without a new request — explicit allow; with neither request nor unlock, deny (AC-28.b)', () => {
  const root = lockedRepo();
  request(root, A);
  assert.equal(guard(root, writeTool(root, A, 'x\n'), { agent_type: 'test-owner' }).decision, 'allow');
  ownerWrites(root, A, A_OLD + '// owner\n');
  assert.equal(read(root, `${STATE}/unlock-requests.json`), null, 'fixture: the request was consumed');

  const again = guard(root, writeTool(root, A, 'x\n'), { agent_type: 'test-owner', permission_mode: 'bypassPermissions' });
  assert.equal(again.decision, 'allow');
  assert.match(again.stdout, /"permissionDecision":"allow"/, 'an explicit allow, not a silent pass');

  const other = guard(root, writeTool(root, B, 'x\n'), { agent_type: 'test-owner' });
  assert.equal(other.decision, 'deny', 'AC-28.b: no request and no unlock of its own for this file');
  const resumed = guard(root, writeTool(root, A, 'x\n'), { agent_type: 'test-owner', session_id: 's-other' });
  assert.equal(resumed.decision, 'deny', 'AC-28.g: the unlock was made in another session');
  done(root);
});

// ------------------------------------------- the state file is hook-only

test('AC-44 Protected version: no tool writes protected-tests.json — Edit, Write and Bash are denied, a plain read passes, and wf start resets it', () => {
  const root = lockedRepo();
  const bash = (command) => guard(root, { tool_name: 'Bash', tool_input: { command } });
  assert.equal(guard(root, writeTool(root, PROTECTED, '[]')).decision, 'deny', 'Write');
  assert.equal(guard(root, { tool_name: 'Edit', tool_input: { file_path: join(root, PROTECTED), old_string: 'a', new_string: 'b' } }).decision, 'deny', 'Edit');
  for (const cmd of [`echo '[]' > ${PROTECTED}`, `rm ${PROTECTED}`, `node -e "require('fs').writeFileSync('${PROTECTED}','[]')"`, `cp x.json ${PROTECTED}`])
    assert.equal(bash(cmd).decision, 'deny', cmd);
  assert.equal(bash(`cat ${PROTECTED}`).decision, 'allow', 'reading it is free');

  request(root, A);
  ownerWrites(root, A, A_OLD + '// owner\n');
  assert.notEqual(read(root, PROTECTED), null, 'fixture: a version is recorded');
  write(root, `${STATE}/current.json`, JSON.stringify({ item: 'x', slug: 'x', type: 'fix', flow: 2, stage: 'done', touched: now() }));
  const started = wf(root, ['start', 'y', 'fix']);
  assert.equal(started.status, 0, started.stderr);
  assert.equal(read(root, PROTECTED), null, 'a new item never inherits the protected versions of the one before');
  done(root);
});

// ------------------------------------------------------------ current.json

test('current.json: writeState goes through a temporary file + rename — a reader holding the old file never sees it rewritten in place, and no temporary is left', () => {
  const root = makeRepo({ 'a.txt': 'a\n' });
  writeState(root, { item: 'x', stage: 'specs' });
  const file = join(root, STATE, 'current.json');
  // A second name for the same inode: an in-place write shows through it.
  const held = join(root, STATE, 'held.json');
  linkSync(file, held);
  writeState(root, { item: 'x', stage: 'tests' });
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).stage, 'tests');
  assert.equal(JSON.parse(readFileSync(held, 'utf8')).stage, 'specs', 'the old file was replaced, not overwritten');
  assert.deepEqual(readdirSync(join(root, STATE)).sort(), ['current.json', 'held.json']);
  done(root);
});
