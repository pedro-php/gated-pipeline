// Feature pipeline-exemplos-autonomia — `lock-restore.mjs`, the PostToolUse
// hook of Bash that puts a locked test back from the lock photograph after a
// command changed or deleted it (AC-44), and its registration (AC-45).
//
// A PostToolUse hook runs AFTER the command: each test plays the command's
// effect on disk by hand, then feeds the hook the payload Claude Code sends.
// Run: node --test .claude/hooks/lock-restore.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync, existsSync, readFileSync, renameSync, chmodSync, unlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, write, read, hook, wf } from './test-kit.mjs';
import { snapshotTree } from './gate-diff.mjs';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');

const A = 'lib/a.test.mjs';
const B = 'lib/b.test.mjs';
const A_OLD = "import { test } from 'node:test';\ntest('a', () => {});\n";
const B_OLD = "import { test } from 'node:test';\ntest('b', () => {});\n";
const LOG = '.claude/state/test-lock.log';
const SESSION = 's-1';

// A repo whose two tests are locked, photographed as they were when
// `implementation` began. `snapshot: null` is the state of AC-44.f.
function lockedRepo({ stage = 'implementation', snapshot, unlocks } = {}) {
  const root = makeRepo({ [A]: A_OLD, [B]: B_OLD, 'lib/a.mjs': 'export const a = 1;\n' });
  const photo = snapshot === undefined ? snapshotTree(root) : snapshot;
  write(
    root,
    '.claude/state/current.json',
    JSON.stringify(
      {
        item: 'x',
        slug: 'x',
        type: 'feature',
        flow: 2,
        stage,
        session: SESSION,
        touched: new Date().toISOString(),
        testLock: { files: [A, B], snapshot: photo },
      },
      null,
      2,
    ),
  );
  if (unlocks) write(root, '.claude/state/unlocks.json', JSON.stringify(unlocks, null, 2));
  return root;
}

const unlock = (file, session = SESSION) => ({ file, at: new Date().toISOString(), session, via: 'test-owner', reason: 'fixture' });

// AC-44 "Versão protegida": the test-owner's Write of a locked test — the
// request, what the tool did on disk, then the PostToolUse hook
// (`unlock-record.mjs`) that records the unlock and the protected version.
const A_OWNER = A_OLD + '// rewritten by the test-owner\n';
const B_OWNER = B_OLD + '// rewritten by the test-owner\n';
function ownerWrites(root, file, content) {
  const req = wf(root, ['unlock-request', file, 'the spec renamed the field'], { CLAUDE_CODE_SESSION_ID: SESSION });
  assert.equal(req.status, 0, `fixture: wf unlock-request ${file}: ${req.stderr}`);
  write(root, file, content);
  const rec = hook(root, 'unlock-record.mjs', {
    hook_event_name: 'PostToolUse',
    session_id: SESSION,
    agent_type: 'test-owner',
    tool_name: 'Write',
    tool_input: { file_path: join(root, file), content },
    tool_response: { success: true },
  });
  assert.equal(rec.status, 0, `fixture: unlock-record ${file}: ${rec.stderr}`);
}

// Run the hook the way Claude Code does after a Bash call. Returns the exit
// code, the parsed stdout (null when the hook printed nothing) and the log.
function restore(root, command, extra = {}) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const payload = {
    session_id: SESSION,
    hook_event_name: 'PostToolUse',
    cwd: root,
    tool_name: 'Bash',
    tool_input: { command, description: 'x' },
    tool_response: { stdout: '', stderr: '', interrupted: false },
    ...extra,
  };
  const r = spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'lock-restore.mjs')], {
    cwd: root,
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env,
  });
  let out = null;
  if (r.stdout && r.stdout.trim()) {
    try {
      out = JSON.parse(r.stdout);
    } catch {
      out = { unparsable: r.stdout };
    }
  }
  return { status: r.status, out, stdout: r.stdout ?? '', stderr: r.stderr ?? '', context: out?.hookSpecificOutput?.additionalContext ?? '' };
}

function logOf(root) {
  const text = read(root, LOG);
  return text
    ? text
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
}

const done = (root) => rmSync(root, { recursive: true, force: true });

// The hook did nothing at all: exit 0, silent, no log line, file as the command left it.
function assertUntouched(root, r, what) {
  assert.equal(r.status, 0, `${what}: ${r.stderr}`);
  assert.equal(r.stdout.trim(), '', `${what}: the hook stays silent when it restores nothing`);
  assert.deepEqual(logOf(root), [], `${what}: nothing is logged`);
}

// ----------------------------------------------------------------- AC-44

test('AC-44.a: a locked test whose content a Bash command changed goes back to the photograph — log line and additionalContext', () => {
  const root = lockedRepo();
  write(root, A, "test('a', () => { /* weakened */ });\n");
  const before = Date.now();
  const r = restore(root, `sed -i 's/a/b/' ${A}`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read(root, A), A_OLD, 'the content is the photographed one again');
  assert.equal(read(root, B), B_OLD, 'the untouched locked test stays as it was');

  const log = logOf(root);
  assert.equal(log.length, 1, JSON.stringify(log));
  assert.equal(log[0].file, A);
  assert.equal(log[0].tool, 'Bash');
  assert.equal(log[0].stage, 'implementation');
  assert.equal(log[0].restored, true);
  const at = Date.parse(log[0].at);
  assert.ok(at >= before - 1000 && at <= Date.now() + 1000, `at is now: ${log[0].at}`);

  assert.equal(r.out?.hookSpecificOutput?.hookEventName, 'PostToolUse', r.stdout);
  assert.ok(r.context.includes(A), `the context names what was restored: ${r.context}`);
  assert.ok(!r.context.includes(B), `and only that: ${r.context}`);
  done(root);
});

test('AC-44.a: the lock also restores during validation, and the log carries that stage', () => {
  const root = lockedRepo({ stage: 'validation' });
  write(root, B, 'changed\n');
  const r = restore(root, `echo changed > ${B}`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read(root, B), B_OLD);
  assert.deepEqual(
    logOf(root).map((e) => [e.file, e.stage, e.restored]),
    [[B, 'validation', true]],
  );
  done(root);
});

test('AC-44.b: a locked test the command deleted is created again with the photographed content', () => {
  const root = lockedRepo();
  unlinkSync(join(root, A));
  const r = restore(root, `rm ${A}`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(existsSync(join(root, A)), true, 'the file exists again');
  assert.equal(read(root, A), A_OLD);
  assert.deepEqual(
    logOf(root).map((e) => [e.file, e.tool, e.restored]),
    [[A, 'Bash', true]],
  );
  assert.ok(r.context.includes(A), r.context);
  done(root);
});

test('AC-44.c: a test the test-owner unlocked and a Bash command of another agent then changed goes back to the last version the test-owner wrote', () => {
  const root = lockedRepo();
  ownerWrites(root, A, A_OWNER);
  write(root, A, 'rewritten by a command\n');
  const r = restore(root, `sed -i 's/a/b/' ${A}`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read(root, A), A_OWNER, 'neither what the command left nor the photograph: the version the test-owner wrote');
  assert.deepEqual(
    logOf(root).map((e) => [e.file, e.tool, e.stage, e.restored]),
    [[A, 'Bash', 'implementation', true]],
  );
  assert.ok(r.context.includes(A), r.context);
  done(root);
});

test('AC-44.c: an unlock of ANOTHER session, with no version written by the test-owner — the test is restored from the photograph', () => {
  const root = lockedRepo({ unlocks: [unlock(A, 's-other')] });
  write(root, A, 'rewritten\n');
  const r = restore(root, `sed -i 's/a/b/' ${A}`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read(root, A), A_OLD, 'the test-owner never touched the file: the protected version is the photograph');
  assert.deepEqual(
    logOf(root).map((e) => [e.file, e.restored]),
    [[A, true]],
  );
  done(root);
});

test('AC-44.c: the unlock does not open the file to a subagent of the same session — its Bash change goes back to the test-owner version', () => {
  const root = lockedRepo();
  ownerWrites(root, A, A_OWNER);
  write(root, A, 'rewritten by a subagent\n');
  const r = restore(root, `sed -i 's/a/b/' ${A}`, { agent_id: 'agent-7', agent_type: 'implementer' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read(root, A), A_OWNER, 'same session, another agent: the owner version is back');
  assert.deepEqual(
    logOf(root).map((e) => [e.file, e.restored]),
    [[A, true]],
  );
  assert.ok(r.context.includes(A), r.context);
  done(root);
});

test('AC-44.d: a brand-new test file outside the lock, created by the command, is left alone', () => {
  const root = lockedRepo();
  write(root, 'lib/new.test.mjs', "test('new', () => {});\n");
  const r = restore(root, "printf 'x' > lib/new.test.mjs");
  assertUntouched(root, r, 'new test file');
  assert.equal(read(root, 'lib/new.test.mjs'), "test('new', () => {});\n");
  assert.equal(read(root, A), A_OLD);
  done(root);
});

test('AC-44.e: in stage tests or docs nothing is done, even with a locked test changed', () => {
  for (const stage of ['tests', 'docs']) {
    const root = lockedRepo({ stage });
    write(root, A, 'changed\n');
    unlinkSync(join(root, B));
    const r = restore(root, `sed -i 's/a/b/' ${A}; rm ${B}`);
    assertUntouched(root, r, stage);
    assert.equal(read(root, A), 'changed\n', stage);
    assert.equal(existsSync(join(root, B)), false, stage);
    done(root);
  }
});

test('AC-44.f: with testLock.snapshot null nothing is done and the hook exits 0', () => {
  const root = lockedRepo({ snapshot: null });
  write(root, A, 'changed\n');
  const r = restore(root, `sed -i 's/a/b/' ${A}`);
  assertUntouched(root, r, 'no photograph');
  assert.equal(read(root, A), 'changed\n');
  done(root);
});

test('AC-44.g: a locked test renamed by `mv a.test.mjs c.test.mjs` — a.test.mjs is created again and c.test.mjs stays', () => {
  const root = lockedRepo();
  const C = 'lib/c.test.mjs';
  renameSync(join(root, A), join(root, C));
  const r = restore(root, `mv ${A} ${C}`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read(root, A), A_OLD, 'the locked name is back');
  assert.equal(read(root, C), A_OLD, 'the new name is not removed');
  assert.deepEqual(
    logOf(root).map((e) => [e.file, e.restored]),
    [[A, true]],
  );
  assert.ok(r.context.includes(A), r.context);
  done(root);
});

test('AC-44.h: a payload with agent_type (Bash run by a subagent) that changed a locked test restores the same way', () => {
  const root = lockedRepo();
  write(root, A, 'changed by a subagent\n');
  const r = restore(root, `sed -i 's/a/b/' ${A}`, { agent_id: 'agent-9', agent_type: 'implementer' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read(root, A), A_OLD);
  assert.deepEqual(
    logOf(root).map((e) => [e.file, e.tool, e.stage, e.restored]),
    [[A, 'Bash', 'implementation', true]],
  );
  assert.equal(r.out?.hookSpecificOutput?.hookEventName, 'PostToolUse', r.stdout);
  assert.ok(r.context.includes(A), r.context);
  done(root);
});

test('AC-44.i: a restore that fails (no write permission) still exits 0, logs restored: false and says so in the context', { skip: process.getuid?.() === 0 && 'root ignores file permissions' }, () => {
  const root = lockedRepo();
  write(root, A, 'changed and sealed\n');
  // Neither the file nor its directory can be written: no way to put it back.
  chmodSync(join(root, A), 0o444);
  chmodSync(join(root, 'lib'), 0o555);
  try {
    const r = restore(root, `sed -i 's/a/b/' ${A} && chmod 444 ${A} && chmod 555 lib`);
    assert.equal(r.status, 0, `a failed restore never fails the hook: ${r.stderr}`);
    assert.equal(readFileSync(join(root, A), 'utf8'), 'changed and sealed\n', 'fixture: the restore really could not happen');
    const log = logOf(root);
    assert.equal(log.length, 1, JSON.stringify(log));
    assert.equal(log[0].file, A);
    assert.equal(log[0].tool, 'Bash');
    assert.equal(log[0].stage, 'implementation');
    assert.equal(log[0].restored, false);
    assert.equal(r.out?.hookSpecificOutput?.hookEventName, 'PostToolUse', r.stdout);
    assert.ok(r.context.includes(A), `the context warns about the file left changed: ${r.context}`);
  } finally {
    chmodSync(join(root, 'lib'), 0o755);
    chmodSync(join(root, A), 0o644);
    done(root);
  }
});

test('AC-44.j: one locked test and one already edited by the test-owner, both changed by the same command — each goes back to its own protected version', () => {
  const root = lockedRepo();
  ownerWrites(root, B, B_OWNER);
  write(root, A, 'a changed\n');
  write(root, B, 'b changed by a command\n');
  const r = restore(root, `sed -i 's/x/y/' ${A} ${B}`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read(root, A), A_OLD, 'never touched by the test-owner: the photograph');
  assert.equal(read(root, B), B_OWNER, 'edited by the test-owner: what it wrote');
  assert.deepEqual(
    logOf(root)
      .map((e) => [e.file, e.restored])
      .sort(),
    [
      [A, true],
      [B, true],
    ],
  );
  assert.ok(r.context.includes(A) && r.context.includes(B), `both files are reported: ${r.context}`);
  done(root);
});

test('AC-44: every locked test the command changed or deleted is restored in one run, each with its own log line', () => {
  const root = lockedRepo();
  write(root, A, 'a changed\n');
  unlinkSync(join(root, B));
  const r = restore(root, `sed -i 's/x/y/' ${A}; rm ${B}`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read(root, A), A_OLD);
  assert.equal(read(root, B), B_OLD);
  assert.deepEqual(
    logOf(root)
      .map((e) => e.file)
      .sort(),
    [A, B],
  );
  assert.ok(logOf(root).every((e) => e.tool === 'Bash' && e.restored === true && e.stage === 'implementation' && e.at));
  assert.ok(r.context.includes(A) && r.context.includes(B), r.context);
  done(root);
});

test('AC-44: a command that left every locked test as photographed prints nothing and logs nothing; a broken payload still exits 0', () => {
  const root = lockedRepo();
  write(root, 'lib/a.mjs', 'export const a = 2;\n');
  const r = restore(root, 'sed -i s/1/2/ lib/a.mjs');
  assertUntouched(root, r, 'only source changed');
  assert.equal(read(root, 'lib/a.mjs'), 'export const a = 2;\n', 'non-test files are never touched');

  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const broken = spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'lock-restore.mjs')], { cwd: root, input: 'not json', encoding: 'utf8', env });
  assert.equal(broken.status, 0, broken.stderr);
  done(root);
});

// ----------------------------------------------------------------- AC-45

test('AC-45: settings.json registers lock-restore.mjs on PostToolUse with matcher Bash', () => {
  const settings = JSON.parse(readFileSync(join(REPO, '.claude', 'settings.json'), 'utf8'));
  const want = 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/lock-restore.mjs"';
  const post = settings.hooks?.PostToolUse ?? [];
  const reg = post.find((m) => (m.hooks ?? []).some((h) => h.command === want));
  assert.ok(reg, `lock-restore.mjs is registered on PostToolUse: ${JSON.stringify(post)}`);
  assert.equal(reg.matcher, 'Bash');
  assert.equal(reg.hooks.find((h) => h.command === want).type, 'command');
  const pre = JSON.stringify(settings.hooks?.PreToolUse ?? []);
  assert.ok(!pre.includes('lock-restore'), 'it runs after the command, never before');
});
