// Feature pipeline-examples-autonomy — defects found before the first gate
// round: Bash wrappers the guard never looked inside (AC-14, AC-54), the
// redirected limits file (AC-51), the wait ceiling that an idle item never
// reached (AC-32), a test-owner edit undone after a resumed session (AC-44),
// the no-table marker matched inside a code span (AC-2) and the explicit allow
// of the test-owner's edit (AC-28).
// Run: node --test .claude/hooks/pre-round-fixes.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, hook, write, read, wf } from './test-kit.mjs';
import { snapshotTree } from './gate-diff.mjs';
import { checkExamples, noTableAcs } from './spec-rows.mjs';

const temps = [];
const running = new Set();
after(() => {
  for (const c of running) {
    try {
      c.kill('SIGKILL');
    } catch {
      /* gone */
    }
  }
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const SID = 's-1';
const SPEC = '.claude/state/spec-approval.json';
const MERGE = '.claude/state/approvals/f.json';
const HEAVY = '.git/gated-heavy/config.json';
const RUN = 'node .claude/hooks/heavy-slot.mjs run --';

function repo(state, files = { 'a.txt': 'a\n' }) {
  const root = makeRepo(files);
  temps.push(root);
  if (state) {
    const full = { item: 'x', slug: 'x', type: 'feature', flow: 2, session: SID, touched: new Date().toISOString(), ...state };
    write(root, '.claude/state/current.json', JSON.stringify(full, null, 2));
  }
  return root;
}
const bash = (root, command, extra = {}) =>
  hook(root, 'guard-stage.mjs', { session_id: SID, permission_mode: 'default', tool_name: 'Bash', tool_input: { command }, ...extra });

// ---------------------------------------------------------------- AC-14 (1)

test('AC-14: a command behind `heavy-slot.mjs run --` is judged like a top-level one — state files, the heavy config and the stage rule for src/', () => {
  const root = repo({ stage: 'specs' });
  for (const inner of [
    `sh -c "echo {} > ${SPEC}"`,
    `sh -c "echo {} > ${MERGE}"`,
    `cp /tmp/x ${SPEC}`,
    `rm ${SPEC}`,
    `sh -c "echo {} > ${HEAVY}"`,
    `tee ${HEAVY}`,
    'sh -c "echo x > server/src/a.ts"',
    'touch server/src/a.ts',
    'timeout 5 bash -lc "cp /tmp/a.ts server/src/a.ts"',
  ]) {
    assert.equal(bash(root, inner).decision, 'deny', `control, top level: ${inner}`);
    assert.equal(bash(root, `${RUN} ${inner}`).decision, 'deny', `wrapped: ${inner}`);
  }
  for (const inner of ['npm --prefix server test', 'sh -c "echo x > docs/note.md"']) {
    const r = bash(root, `${RUN} ${inner}`);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.decision, 'allow', `wrapped, harmless: ${inner} — ${r.reason}`);
  }
  // pipeline-essential AC-6 / R-1: a read of the state dir is a strict allow-list —
  // every segment starts with a literal read verb, so a wrapped read is now denied
  // even though the same read at the top level passes.
  assert.equal(bash(root, `cat ${SPEC}`).decision, 'allow', `top level: cat ${SPEC}`);
  const wrapped = bash(root, `${RUN} cat ${SPEC}`);
  assert.equal(wrapped.status, 0, wrapped.stderr);
  assert.equal(wrapped.decision, 'deny', `wrapped read of the state dir: cat ${SPEC}`);
  assert.match(wrapped.reason, /^Blocked:/);
});

// ---------------------------------------------------------------- AC-14 (2)

const wrappers = (path) => [
  `bash -lc "echo {} > ${path}"`,
  `timeout 5 sh -c "echo {} > ${path}"`,
  `nohup sh -c "echo {} > ${path}" &`,
  `echo x | xargs -I% sh -c "echo % > ${path}"`,
  `curl -o ${path} file:///tmp/x`,
  `F=${path}; cat /tmp/x > $F`,
  `python3 write.py ${path}`,
];

test('AC-14: a Bash command that names spec-approval.json or approvals/ is denied through any wrapper — only a plain read passes', () => {
  for (const state of [{ stage: 'implementation' }, null]) {
    const root = repo(state);
    for (const path of [SPEC, MERGE]) {
      for (const command of wrappers(path)) {
        const r = bash(root, command);
        assert.equal(r.status, 0, `${command}: ${r.stderr}`);
        assert.equal(r.decision, 'deny', command);
      }
    }
  }
});

test('AC-14.d: a plain read of a protected file stays allowed — cat, grep, ls, head, tail, wc, diff, stat, alone or piped to each other', () => {
  const root = repo({ stage: 'implementation' });
  for (const command of [
    `cat ${SPEC}`,
    `grep -c fingerprint ${SPEC}`,
    'ls -la .claude/state/approvals/',
    `head -n 3 ${SPEC} | wc -l`,
    `tail -1 ${MERGE}`,
    `diff ${SPEC} /tmp/other.json`,
    `stat ${SPEC}`,
    `cat ${HEAVY}`,
  ]) {
    const r = bash(root, command);
    assert.equal(r.status, 0, `${command}: ${r.stderr}`);
    assert.equal(r.decision, 'allow', `${command} — ${r.reason}`);
  }
  // pipeline-essential AC-6 / R-1 supersede the old wrapped/`cd` reads: a segment
  // that does not start with a literal read verb (`timeout`, `sh -c`) is denied.
  // (`cd .claude && cat state/…` is not pinned here: AC-6 does not say whether a
  // path relative to a `cd` target "names" the state dir — open question.)
  for (const command of [
    `timeout 5 cat ${SPEC}`,
    `sh -c "cat ${SPEC}"`,
  ]) {
    const r = bash(root, command);
    assert.equal(r.status, 0, `${command}: ${r.stderr}`);
    assert.equal(r.decision, 'deny', command);
    assert.match(r.reason, /^Blocked:/, command);
  }
  // A reader that also writes is not a plain read.
  assert.equal(bash(root, `cat /tmp/x > ${SPEC}`).decision, 'deny');
  assert.equal(bash(root, `cat ${SPEC} | tee ${MERGE}`).decision, 'deny');
});

test('AC-14.e: a command text naming `answer-gate` is denied in every wrapper form', () => {
  const root = repo({ stage: 'implementation' });
  for (const command of [
    'bash -lc "node .claude/hooks/answer-gate.mjs < p.json"',
    'timeout 5 sh -c "node .claude/hooks/answer-gate.mjs < p.json"',
    `${RUN} node .claude/hooks/answer-gate.mjs`,
  ]) {
    assert.equal(bash(root, command).decision, 'deny', command);
  }
});

test('AC-14: a copy option the guard does not know is still judged — the hook does not crash open', () => {
  const root = repo({ stage: 'specs' });
  for (const command of [`cp --backup /tmp/x ${SPEC}`, 'cp --backup /tmp/a.ts server/src/a.ts', 'mv --suffix .bak /tmp/a.ts server/src/a.ts']) {
    const r = bash(root, command);
    assert.equal(r.status, 0, `${command}: ${r.stderr}`);
    assert.equal(r.decision, 'deny', command);
  }
});

// ------------------------------------------------------------------- AC-54

test('AC-54: a Bash command that names gated-heavy/config.json is denied through any wrapper, with or without an item', () => {
  for (const state of [{ stage: 'implementation' }, null]) {
    const root = repo(state);
    for (const path of [HEAVY, join(root, HEAVY)]) {
      for (const command of wrappers(path)) {
        const r = bash(root, command);
        assert.equal(r.status, 0, `${command}: ${r.stderr}`);
        assert.equal(r.decision, 'deny', command);
      }
    }
  }
});

// ------------------------------------------------------------------- AC-51

test('AC-51: a Bash command that names HEAVY_SLOT_DIR is denied — the limits file cannot be redirected from a command', () => {
  for (const state of [{ stage: 'implementation' }, null]) {
    const root = repo(state);
    for (const command of [
      'HEAVY_SLOT_DIR=/tmp/x node .claude/hooks/heavy-slot.mjs run -- npm --prefix server test',
      'export HEAVY_SLOT_DIR=/tmp/x && node .claude/hooks/gate-mechanic.mjs',
      'env HEAVY_SLOT_DIR=/tmp/x node .claude/hooks/heavy-slot.mjs config',
      'bash -lc "HEAVY_SLOT_DIR=/tmp/x node .claude/hooks/gate-mutate.mjs"',
    ]) {
      const r = bash(root, command);
      assert.equal(r.decision, 'deny', command);
      assert.match(r.reason, /HEAVY_SLOT_DIR/, command);
    }
    assert.equal(bash(root, 'HEAVY_SLOTS=1 node .claude/hooks/heavy-slot.mjs config').decision, 'allow', 'tightening by HEAVY_SLOTS stays allowed');
  }
});

// ------------------------------------------------------------------- AC-32

const hoursAgo = (h) => new Date(Date.now() - h * 3600e3).toISOString();

function runStop(root) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('HEAVY_') || k === 'NODE_TEST_CONTEXT') delete env[k];
  const r = spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'guard-completion.mjs')], {
    cwd: root,
    input: JSON.stringify({ cwd: root, session_id: SID }),
    encoding: 'utf8',
    env,
  });
  return { ...r, out: r.stdout.trim() ? JSON.parse(r.stdout) : {} };
}

// A live heavy step of the tree: a process whose argv names the tree's
// gate-mutate.mjs (replaced by a sleeper) and whose cwd is the tree.
async function heavyStep(root) {
  writeFileSync(join(root, '.claude', 'hooks', 'gate-mutate.mjs'), 'setTimeout(() => {}, 120000);\n');
  const c = spawn(process.execPath, [join(root, '.claude', 'hooks', 'gate-mutate.mjs')], { cwd: root, stdio: 'ignore' });
  running.add(c);
  await new Promise((r) => setTimeout(r, 200));
  return c;
}

test('AC-32: an item waiting on a live heavy step is not abandoned — untouched for 12.5 h, past the ceiling, the stop blocks and asks for `wf.mjs bail "heavy queue for 12h"`', async () => {
  const waiting = { stage: 'implementation', touched: hoursAgo(12.5), heavyWait: { stage: 'implementation', since: hoursAgo(12.3) } };
  const root = repo(waiting);
  const step = await heavyStep(root);
  const r = runStop(root);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.out.decision, 'block', `stdout: ${r.stdout}`);
  assert.ok(r.out.reason.includes('node .claude/hooks/wf.mjs bail "heavy queue for 12h"'), r.out.reason);
  step.kill('SIGKILL');

  // Control: the same idle item with NO heavy step is abandoned, as before.
  const idle = repo(waiting);
  const quiet = runStop(idle);
  assert.equal(quiet.stdout, '', 'an abandoned item does not gate');
  // And a heavy step does not make another session's item this session's.
  const foreign = repo({ ...waiting, session: 's-other' });
  const other = await heavyStep(foreign);
  assert.equal(runStop(foreign).stdout, '', 'an item of another session does not gate');
  other.kill('SIGKILL');
});

// ------------------------------------------------------------------- AC-44

const A = 'lib/a.test.mjs';
const B = 'lib/b.test.mjs';
const OLD = "import { test } from 'node:test';\ntest('t', () => {});\n";

test('AC-44: a locked test the test-owner edited is protected at the version it wrote, not at the photograph — after a resumed session (new session_id) the edit stays, and a command that changes it brings that version back', () => {
  const root = makeRepo({ [A]: OLD, [B]: OLD });
  temps.push(root);
  const state = { item: 'x', slug: 'x', type: 'feature', flow: 2, stage: 'implementation', session: SID, touched: new Date().toISOString() };
  write(root, '.claude/state/current.json', JSON.stringify({ ...state, testLock: { files: [A, B], snapshot: snapshotTree(root) } }));
  // The test-owner edited A in session s-1: the request, the Write on disk,
  // then unlock-record, which records the unlock and the protected version.
  const OWNER = OLD + '// edited by the test owner\n';
  const req = wf(root, ['unlock-request', A, 'spec renamed the field'], { CLAUDE_CODE_SESSION_ID: SID });
  assert.equal(req.status, 0, req.stderr);
  write(root, A, OWNER);
  const rec = hook(root, 'unlock-record.mjs', {
    hook_event_name: 'PostToolUse',
    session_id: SID,
    agent_type: 'test-owner',
    tool_name: 'Write',
    tool_input: { file_path: join(root, A), content: OWNER },
    tool_response: { success: true },
  });
  assert.equal(rec.status, 0, rec.stderr);
  write(root, B, OLD + '// edited by a command\n');

  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const resumed = () =>
    spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'lock-restore.mjs')], {
      cwd: root,
      input: JSON.stringify({ session_id: 's-resumed', hook_event_name: 'PostToolUse', cwd: root, tool_name: 'Bash', tool_input: { command: 'true' } }),
      encoding: 'utf8',
      env,
    });
  const r = resumed();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read(root, A), OWNER, 'the test-owner edit survives the new session id');
  assert.equal(read(root, B), OLD, 'control: a locked test the test-owner never touched still goes back to the photograph');
  assert.doesNotMatch(read(root, '.claude/state/test-lock.log') ?? '', /a\.test\.mjs/);

  // Being in the unlock history does not exempt the file: a command that
  // changes it is undone, back to what the test-owner wrote.
  write(root, A, 'tampered in the resumed session\n');
  const again = resumed();
  assert.equal(again.status, 0, again.stderr);
  assert.equal(read(root, A), OWNER, 'the protected version is the test-owner one, in any session');
  assert.match(read(root, '.claude/state/test-lock.log') ?? '', /a\.test\.mjs/, 'and the restore is logged');
});

// -------------------------------------------------------------------- AC-2

const specDoc = (ac) => ['# Feature: x', '', '## Specifications', ac, '', '## Interface', '- _(none)_', ''].join('\n');

test('AC-2: `**No table:**` inside a code span is prose, not the label — the AC still has no table and no reason', () => {
  const quoted = specDoc('- [ ] **AC-1** — the template carries the marker `**No table:**` and the rules section · **Failure:** the writer does not use it');
  assert.deepEqual(checkExamples(quoted), [{ ac: 'AC-1', problem: 'no-table' }]);
  assert.deepEqual(noTableAcs(quoted), []);

  const wrapped = specDoc('- [ ] **AC-1** — does X\n  and quotes `**No table:** text` on the second line · **Failure:** nothing');
  assert.deepEqual(checkExamples(wrapped), [{ ac: 'AC-1', problem: 'no-table' }]);

  // The real label still counts — also after a quoted one, and with a code span in its reason.
  const real = specDoc('- [ ] **AC-1** — quotes `**No table:**` in the text · **No table:** `UI` text without inputs · **Failure:** nothing');
  assert.deepEqual(checkExamples(real), []);
  assert.deepEqual(noTableAcs(real), ['AC-1']);
  const onlyCode = specDoc('- [ ] **AC-1** — does X · **No table:** `copy` · **Failure:** nothing');
  assert.deepEqual(checkExamples(onlyCode), [], 'a reason that is a code span is a reason');
});

// ------------------------------------------------------------------- AC-28

const decisionOf = (r) => (r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput : null);

test("AC-28: the test-owner's edit of a locked test gets an explicit allow decision — no permission prompt in any mode; no other call gets one, and another agent is denied even after the unlock", () => {
  const root = makeRepo({ [A]: OLD, [B]: OLD, 'lib/a.mjs': 'export const a = 1;\n' });
  temps.push(root);
  const state = { item: 'x', slug: 'x', type: 'feature', flow: 2, stage: 'implementation', session: SID, touched: new Date().toISOString() };
  write(root, '.claude/state/current.json', JSON.stringify({ ...state, testLock: { files: [A, B], snapshot: null } }));
  const req = wf(root, ['unlock-request', A, 'spec renamed the field'], { CLAUDE_CODE_SESSION_ID: SID });
  assert.equal(req.status, 0, req.stderr);
  const edit = (rel, extra = {}) =>
    hook(root, 'guard-stage.mjs', {
      session_id: SID,
      agent_type: 'test-owner',
      tool_name: 'Edit',
      tool_input: { file_path: join(root, rel), old_string: 'a', new_string: 'b' },
      ...extra,
    });

  for (const permission_mode of ['default', 'acceptEdits', 'plan', 'bypassPermissions', undefined]) {
    const out = decisionOf(edit(A, { permission_mode }));
    assert.equal(out?.hookEventName, 'PreToolUse', `mode ${permission_mode}`);
    assert.equal(out?.permissionDecision, 'allow', `mode ${permission_mode}`);
  }
  // Once the edit is recorded (the request is consumed), the next edit of the
  // same file by the test-owner needs no click either.
  const rec = hook(root, 'unlock-record.mjs', {
    session_id: SID,
    agent_type: 'test-owner',
    tool_name: 'Edit',
    tool_input: { file_path: join(root, A), old_string: 'a', new_string: 'b' },
  });
  assert.equal(rec.status, 0, rec.stderr);
  assert.equal(decisionOf(edit(A))?.permissionDecision, 'allow', 'second edit of the unlocked file');

  // Nothing else is auto-approved: an ordinary file, a new test — and another
  // agent is denied the locked test even after the test-owner unlocked it.
  assert.equal(edit('lib/a.mjs').stdout, '', 'a source file goes through the normal permission flow');
  assert.equal(edit('lib/new.test.mjs').stdout, '', 'a test outside the lock too');
  assert.equal(decisionOf(edit(A, { agent_type: 'implementer' }))?.permissionDecision, 'deny', 'another agent on the unlocked file is denied');
  assert.equal(decisionOf(edit(A, { agent_type: undefined }))?.permissionDecision, 'deny', 'the main agent on the unlocked file is denied');
  assert.equal(decisionOf(edit(B))?.permissionDecision, 'deny', 'a locked test with no request stays denied');
});
