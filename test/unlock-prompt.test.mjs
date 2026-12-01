// Fix unlock-by-permission-prompt, as changed by feature
// pipeline-exemplos-autonomia (AC-28): a locked test is unlocked without a
// prompt — `wf.mjs unlock-request` records why, the `test-owner` agent's
// Edit/Write/MultiEdit is allowed in any permission mode, and the PostToolUse
// hook `unlock-record.mjs` records the unlock (`via: "test-owner"`), scoped to
// the session. Titles with `AC-28` pin the new rule; the others keep the
// parts of the old fix that still hold.
// Run: node --test .claude/hooks/unlock-prompt.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, hook, write, read, wf, walkTo, preValidation } from './test-kit.mjs';
import { testLockFacts, decide } from './summary-facts.mjs';
import { protocolText } from './protocol-slices.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const readReal = (rel) => readFileSync(join(REPO, rel), 'utf8');

const SID = 's-1';
const A = 'lib/a.test.mjs';
const B = 'lib/b.test.mjs';
const REQ = '.claude/state/unlock-requests.json';
const UNLOCKS = '.claude/state/unlocks.json';
const HISTORY = '.claude/state/unlock-history.jsonl';
const LOG = '.claude/state/test-lock.log';

const now = () => new Date().toISOString();
function setState(root, extra) {
  write(
    root,
    '.claude/state/current.json',
    JSON.stringify({ item: 'x', slug: 'x', type: 'fix', flow: 2, touched: now(), ...extra }, null, 2),
  );
}
function lockedRepo(stage = 'implementation') {
  const root = makeRepo({ [A]: 'old\n', [B]: 'old\n', 'lib/other.mjs': 'x\n' });
  setState(root, { stage, testLock: { files: [A, B], snapshot: 'deadbeef' } });
  return root;
}
const rm = (root) => rmSync(root, { recursive: true, force: true });
const json = (root, rel) => {
  const t = read(root, rel);
  return t === null ? null : JSON.parse(t);
};
const lines = (root, rel) => {
  const t = read(root, rel);
  return t === null ? null : t.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
};
const bySessionFile = (a, b) => `${a.file}|${a.session}`.localeCompare(`${b.file}|${b.session}`);

// The caller context the Interface names: session_id, permission_mode, agent_type.
// Pass `undefined` to drop a field.
const ctx = (over = {}) => ({ session_id: SID, permission_mode: 'default', agent_type: 'test-owner', ...over });
const guard = (root, tool, over = {}) => hook(root, 'guard-stage.mjs', { ...ctx(over), ...tool });
const record = (root, tool, over = {}) =>
  hook(root, 'unlock-record.mjs', { hook_event_name: 'PostToolUse', tool_response: { success: true }, ...ctx(over), ...tool });

const editTool = (root, rel) => ({
  tool_name: 'Edit',
  tool_input: { file_path: join(root, rel), old_string: 'old', new_string: 'new' },
});
const writeTool = (root, rel, content = 'new\n') => ({ tool_name: 'Write', tool_input: { file_path: join(root, rel), content } });
const multiTool = (root, rel) => ({
  tool_name: 'MultiEdit',
  tool_input: { file_path: join(root, rel), edits: [{ old_string: 'old', new_string: 'new' }] },
});
const bash = (command) => ({ tool_name: 'Bash', tool_input: { command } });
const FILE_TOOLS = [
  ['Edit', editTool],
  ['Write', writeTool],
  ['MultiEdit', multiTool],
];

// Requests are written only by wf (AC-11); fixtures go through it too.
function request(root, file, reason, session = SID) {
  const r = wf(root, ['unlock-request', file, reason], { CLAUDE_CODE_SESSION_ID: session });
  assert.equal(r.status, 0, `wf unlock-request ${file} (${session}) failed: ${r.stderr}`);
  return r;
}

const REASON_A = 'fixture asserts the old field name; spec AC-3 renamed it to total';

// --- AC-28: the test-owner edits a locked test without a prompt -------------------

const ANY_MODE = ['default', 'acceptEdits', 'auto', 'bypassPermissions', 'dontAsk', 'plan', undefined, 'somethingNew'];

test('AC-28.a: test-owner with a request of this session is allowed for Edit/Write/MultiEdit — never asked — and the unlock is recorded', () => {
  for (const [name, tool] of FILE_TOOLS) {
    const root = lockedRepo();
    request(root, A, REASON_A);
    const r = guard(root, tool(root, A));
    assert.equal(r.decision, 'allow', name);
    assert.equal(r.status, 0, name);
    assert.doesNotMatch(r.stdout, /"ask"/, `${name}: no permission prompt`);
    assert.equal(read(root, LOG), null, 'an allowed edit is not a blocked attempt');
    // The edit went through: the PostToolUse hook records the unlock.
    const rec = record(root, tool(root, A));
    assert.equal(rec.status, 0, `${name}: ${rec.stderr}`);
    const unlocks = json(root, UNLOCKS);
    assert.ok(Array.isArray(unlocks) && unlocks.length === 1, `${name}: one unlock recorded`);
    const { at, ...rest } = unlocks[0];
    assert.deepEqual(rest, { file: A, session: SID, via: 'test-owner', reason: REASON_A }, name);
    assert.ok(!Number.isNaN(Date.parse(at)), name);
    assert.deepEqual(lines(root, HISTORY), [unlocks[0]], `${name}: the same line goes to the history`);
    rm(root);
  }
});

test('AC-28.a: the allow also holds in validation and for a path relative to cwd', () => {
  const root = lockedRepo();
  request(root, A, REASON_A);
  setState(root, { stage: 'validation', testLock: { files: [A, B], snapshot: 'deadbeef' } });
  assert.equal(guard(root, editTool(root, A)).decision, 'allow');
  const rel = guard(root, { cwd: join(root, 'lib'), tool_name: 'Edit', tool_input: { file_path: 'a.test.mjs', old_string: 'old', new_string: 'new' } });
  assert.equal(rel.decision, 'allow', 'relative to cwd normalises to the locked path');
  assert.equal(read(root, LOG), null);
  rm(root);
});

test('AC-28.b: test-owner without a request is denied, and the reason names wf.mjs unlock-request', () => {
  const root = lockedRepo();
  for (const [name, tool] of FILE_TOOLS) {
    const r = guard(root, tool(root, A));
    assert.equal(r.decision, 'deny', name);
    assert.match(r.reason, /wf\.mjs unlock-request/, name);
  }
  assert.equal(read(root, UNLOCKS), null);
  request(root, A, REASON_A);
  assert.equal(guard(root, editTool(root, A)).decision, 'allow', 'control: the request is what opens it');
  rm(root);
});

test('AC-28.c: the main agent is denied even with a request, and the reason names test-owner', () => {
  const root = lockedRepo();
  request(root, A, REASON_A);
  for (const [name, tool] of FILE_TOOLS) {
    const r = guard(root, tool(root, A), { agent_type: undefined });
    assert.equal(r.decision, 'deny', name);
    assert.match(r.reason, /test-owner/, name);
  }
  assert.equal(guard(root, editTool(root, A)).decision, 'allow', 'control: the test-owner is allowed');
  rm(root);
});

test('AC-28.d: implementer — and any agent that is not exactly test-owner — is denied even with a request', () => {
  const root = lockedRepo();
  request(root, A, REASON_A);
  for (const agent of ['implementer', 'general-purpose', 'Test-Owner', '']) {
    for (const [name, tool] of FILE_TOOLS) {
      for (const mode of ['default', 'bypassPermissions']) {
        const r = guard(root, tool(root, A), { agent_type: agent, permission_mode: mode });
        assert.equal(r.decision, 'deny', `${name} by ${agent} in ${mode}`);
        assert.match(r.reason, /test-owner/, `${name} by ${agent}`);
      }
    }
  }
  assert.equal(guard(root, editTool(root, A)).decision, 'allow', 'control: the test-owner is allowed');
  rm(root);
});

test('AC-28.e: the allow holds in every permission mode — bypassPermissions included — and nothing is logged as blocked', () => {
  const root = lockedRepo();
  request(root, A, REASON_A);
  for (const mode of ANY_MODE) {
    const r = guard(root, editTool(root, A), { permission_mode: mode });
    assert.equal(r.decision, 'allow', String(mode));
    assert.doesNotMatch(r.stdout, /"ask"/, String(mode));
  }
  assert.equal(read(root, LOG), null, 'no attempt was blocked');
  // Without the request the mode changes nothing.
  assert.equal(guard(root, editTool(root, B), { permission_mode: 'bypassPermissions' }).decision, 'deny');
  rm(root);
});

test('AC-28.f: a request for another file does not open this one', () => {
  const root = lockedRepo();
  request(root, B, 'another file, same session');
  const r = guard(root, editTool(root, A));
  assert.equal(r.decision, 'deny');
  assert.match(r.reason, /wf\.mjs unlock-request/);
  assert.equal(guard(root, editTool(root, B)).decision, 'allow', 'control: the requested file is open to the test-owner');
  rm(root);
});

test('AC-28.g: a request of another session does not open the file in this one', () => {
  const root = lockedRepo();
  request(root, A, REASON_A, 's-2');
  const r = guard(root, editTool(root, A));
  assert.equal(r.decision, 'deny', 'a request from s-2 does not count in s-1');
  assert.match(r.reason, /wf\.mjs unlock-request/);
  // The s-2 request is real: in s-2 the test-owner is allowed.
  assert.equal(guard(root, editTool(root, A), { session_id: 's-2' }).decision, 'allow');
  rm(root);
});

test('AC-28: an empty or missing session_id is a deny, logged — no session, no request of the session', () => {
  const root = lockedRepo();
  request(root, A, REASON_A);
  for (const sid of ['', undefined]) {
    assert.equal(guard(root, editTool(root, A), { session_id: sid }).decision, 'deny', JSON.stringify(sid));
  }
  assert.equal((lines(root, LOG) ?? []).length, 2);
  assert.equal(guard(root, editTool(root, A)).decision, 'allow', 'control: with the session it is allowed');
  rm(root);
});

// --- AC-6: wf.mjs unlock-request --------------------------------------------------

test('AC-6: unlock-request records {file, reason, session, at} in unlock-requests.json and does not unlock', () => {
  const root = lockedRepo();
  request(root, join(root, A), REASON_A);
  const reqs = json(root, REQ);
  assert.ok(Array.isArray(reqs), 'the requests file is a list of entries');
  assert.equal(reqs.length, 1);
  const { at, ...rest } = reqs[0];
  assert.deepEqual(rest, { file: A, reason: REASON_A, session: SID });
  assert.ok(!Number.isNaN(Date.parse(at)), `at is a timestamp: ${at}`);
  assert.equal(read(root, UNLOCKS), null, 'a request is not an unlock');
  assert.equal(read(root, HISTORY), null);
  assert.equal(guard(root, editTool(root, A), { agent_type: 'implementer' }).decision, 'deny');
  const leftovers = readdirSync(join(root, '.claude/state')).filter((f) => f.startsWith('unlock-requests') && f !== 'unlock-requests.json');
  assert.deepEqual(leftovers, [], 'the temp file is renamed into place');
  rm(root);
});

test('AC-6: one request per file and session — the last one wins; other sessions and files keep theirs', () => {
  const root = lockedRepo();
  request(root, A, 'first reason');
  request(root, A, 'second reason');
  request(root, A, 'from s-2', 's-2');
  request(root, B, 'for b');
  const reqs = json(root, REQ).map(({ file, session, reason }) => ({ file, session, reason })).sort(bySessionFile);
  assert.deepEqual(reqs, [
    { file: A, session: SID, reason: 'second reason' },
    { file: A, session: 's-2', reason: 'from s-2' },
    { file: B, session: SID, reason: 'for b' },
  ]);
  rm(root);
});

test('AC-6: the reason is trimmed, newlines and control characters become spaces, and it is cut at 500 characters', () => {
  const root = lockedRepo();
  request(root, A, '  first\nsecond\tthird\u0007fourth  ');
  assert.equal(json(root, REQ)[0].reason, 'first second third fourth');
  request(root, A, 'y'.repeat(600));
  assert.equal(json(root, REQ)[0].reason, 'y'.repeat(500));
  rm(root);
});

test('AC-6: unlock-request refuses an empty reason, a file outside the lock, a wrong stage and a missing session', () => {
  const cases = [
    ['reason', (root) => wf(root, ['unlock-request', A, '  \n\t  '])],
    ['not locked', (root) => wf(root, ['unlock-request', 'lib/other.mjs', 'why'])],
    ['not locked', (root) => wf(root, ['unlock-request', 'lib/c.test.mjs', 'why'])],
    [
      'stage',
      (root) => {
        setState(root, { stage: 'tests', testLock: { files: [A, B], snapshot: 'deadbeef' } });
        return wf(root, ['unlock-request', A, 'why']);
      },
    ],
    [
      'stage',
      (root) => {
        setState(root, { stage: 'docs', testLock: { files: [A, B], snapshot: 'deadbeef' } });
        return wf(root, ['unlock-request', A, 'why']);
      },
    ],
    [
      'stage',
      (root) => {
        rmSync(join(root, '.claude/state/current.json'));
        return wf(root, ['unlock-request', A, 'why']);
      },
    ],
    ['session', (root) => wf(root, ['unlock-request', A, 'why'], { CLAUDE_CODE_SESSION_ID: '' })],
  ];
  for (const [word, run] of cases) {
    const root = lockedRepo();
    const r = run(root);
    assert.notEqual(r.status, 0, `${word}: must refuse`);
    assert.ok(r.stderr.includes(word), `${word}: stderr was ${JSON.stringify(r.stderr)}`);
    assert.equal(read(root, REQ), null, `${word}: nothing recorded`);
    rm(root);
  }
});

// --- AC-7: unlock-record.mjs records the approved prompt ----------------------------

test('AC-7: settings.json registers unlock-record.mjs as a PostToolUse hook for Edit, Write and MultiEdit', () => {
  const settings = JSON.parse(readReal('.claude/settings.json'));
  const entries = settings.hooks?.PostToolUse ?? [];
  const entry = entries.find((e) => JSON.stringify(e.hooks ?? []).includes('unlock-record.mjs'));
  assert.ok(entry, 'a PostToolUse entry runs unlock-record.mjs');
  const tools = String(entry.matcher ?? '').split('|');
  for (const t of ['Edit', 'Write', 'MultiEdit']) assert.ok(tools.includes(t), `matcher has ${t}: ${entry.matcher}`);
});

test('AC-7 · AC-28: after the test-owner\'s Edit/Write/MultiEdit the unlock is recorded with via "test-owner" and the request reason, in any permission mode, and the request is consumed', () => {
  const combos = [
    ['default', editTool],
    ['acceptEdits', writeTool],
    ['auto', multiTool],
    ['bypassPermissions', editTool],
  ];
  for (const [mode, tool] of combos) {
    const root = lockedRepo();
    request(root, A, REASON_A);
    request(root, B, 'for b');
    request(root, A, 'from s-2', 's-2');
    const t = tool(root, A);
    t.tool_input.reason = 'forged reason from the tool input';
    const r = record(root, t, { permission_mode: mode });
    assert.equal(r.status, 0, `${mode}: ${r.stderr}`);
    const unlocks = json(root, UNLOCKS);
    assert.ok(Array.isArray(unlocks) && unlocks.length === 1, `${mode}: one unlock recorded`);
    const { at, ...rest } = unlocks[0];
    assert.deepEqual(rest, { file: A, session: SID, via: 'test-owner', reason: REASON_A }, mode);
    assert.ok(!Number.isNaN(Date.parse(at)), mode);
    const hist = lines(root, HISTORY);
    assert.deepEqual(hist, [unlocks[0]], `${mode}: the same line goes to the history`);
    const left = json(root, REQ).map(({ file, session }) => ({ file, session })).sort(bySessionFile);
    assert.deepEqual(left, [
      { file: A, session: 's-2' },
      { file: B, session: SID },
    ]);
    // The unlock opens the file to nobody else: another agent stays denied.
    assert.equal(guard(root, editTool(root, A), { agent_type: 'implementer', permission_mode: mode }).decision, 'deny', `${mode}: implementer after the unlock`);
    assert.equal(guard(root, editTool(root, A), { agent_type: undefined, permission_mode: mode }).decision, 'deny', `${mode}: main agent after the unlock`);
    rm(root);
  }
});

// --- AC-8: unlock-record.mjs records nothing when a condition is missing -----------

test('AC-8: unlock-record writes nothing when any AC-7 condition is missing, and always exits 0', () => {
  const cases = [
    ['stage docs', (root) => setState(root, { stage: 'docs', testLock: { files: [A, B], snapshot: 'd' } }), (root) => [editTool(root, A)]],
    ['stage tests', (root) => setState(root, { stage: 'tests', testLock: { files: [A, B], snapshot: 'd' } }), (root) => [editTool(root, A)]],
    ['file outside the lock', (root) => setState(root, { stage: 'implementation', testLock: { files: [B], snapshot: 'd' } }), (root) => [editTool(root, A)]],
    [
      'already unlocked in this session',
      (root) => write(root, UNLOCKS, JSON.stringify([{ file: A, at: 't0', session: SID, via: 'test-owner', reason: null }])),
      (root) => [editTool(root, A)],
    ],
    ['empty session', null, (root) => [editTool(root, A), { session_id: '' }]],
    ['missing session', null, (root) => [editTool(root, A), { session_id: undefined }]],
    ['no agent_type', null, (root) => [editTool(root, A), { agent_type: undefined }]],
    ['other agent_type', null, (root) => [editTool(root, A), { agent_type: 'implementer' }]],
    ['no request of this session', null, (root) => [editTool(root, A), { session_id: 's-3' }]],
    ['no request for this file', null, (root) => [editTool(root, B)]],
    ['Bash is outside the matcher', null, () => [bash(`echo x > ${A}`)]],
    ['Read is outside the matcher', null, (root) => [{ tool_name: 'Read', tool_input: { file_path: join(root, A) } }]],
  ];
  for (const [name, arrange, act] of cases) {
    const root = lockedRepo();
    request(root, A, REASON_A);
    if (arrange) arrange(root);
    const before = { unlocks: read(root, UNLOCKS), history: read(root, HISTORY), requests: read(root, REQ) };
    const [tool, over] = act(root);
    const r = record(root, tool, over);
    assert.equal(r.status, 0, `${name}: exit code (${r.stderr})`);
    assert.equal(read(root, UNLOCKS), before.unlocks, `${name}: unlocks untouched`);
    assert.equal(read(root, HISTORY), before.history, `${name}: history untouched`);
    assert.equal(read(root, REQ), before.requests, `${name}: request not consumed`);
    rm(root);
  }
});

test('AC-8: unlock-record exits 0 on empty or malformed input', () => {
  const root = lockedRepo();
  for (const input of ['', 'not json', '{"tool_name":']) {
    const r = spawnSync('node', [join(root, '.claude/hooks/unlock-record.mjs')], { cwd: root, input, encoding: 'utf8' });
    assert.equal(r.status, 0, `${JSON.stringify(input)}: ${r.stderr}`);
  }
  assert.equal(read(root, UNLOCKS), null);
  rm(root);
});

// --- AC-9: unlocks are scoped to the session --------------------------------------

test('AC-9: an unlock opens the file only to the test-owner of its session, without a prompt — every other agent stays denied on Edit/Write/MultiEdit, and Bash is never denied by the lock', () => {
  const root = lockedRepo();
  write(
    root,
    UNLOCKS,
    JSON.stringify([
      { file: A, at: 't0', session: 's-2', via: 'unlock', reason: null },
      { file: B, at: 't0', via: 'unlock', reason: null },
    ]),
  );
  for (const agent of [undefined, 'implementer', 'test-owner']) {
    assert.equal(guard(root, editTool(root, A), { agent_type: agent }).decision, 'deny', `A unlocked by s-2, caller s-1 (${agent})`);
    assert.equal(guard(root, editTool(root, B), { agent_type: agent }).decision, 'deny', `B unlock without session (${agent})`);
  }
  write(
    root,
    UNLOCKS,
    JSON.stringify([
      { file: A, at: 't1', session: SID, via: 'test-owner', reason: REASON_A },
      { file: B, at: 't0', session: 's-2', via: 'unlock', reason: null },
    ]),
  );
  const logBefore = read(root, LOG);
  for (const mode of ['default', 'bypassPermissions']) {
    for (const [name, tool] of FILE_TOOLS) {
      const r = guard(root, tool(root, A), { agent_type: 'test-owner', permission_mode: mode });
      assert.equal(r.decision, 'allow', `${name} by test-owner in ${mode}`);
      assert.doesNotMatch(r.stdout, /"ask"/, `${name} by test-owner in ${mode}: no permission prompt`);
    }
    // AC-43: the guard never denies a Bash command because of the test lock.
    for (const agent of [undefined, 'implementer', 'test-owner']) {
      assert.equal(guard(root, bash(`echo x > ${A}`), { agent_type: agent, permission_mode: mode }).decision, 'allow', `Bash by ${agent} in ${mode}`);
    }
  }
  assert.equal(read(root, LOG), logBefore, 'allowed edits are not logged');
  // The unlock does not open the file to any other agent.
  for (const agent of [undefined, 'implementer']) {
    for (const mode of ['default', 'bypassPermissions']) {
      for (const [name, tool] of FILE_TOOLS) {
        const r = guard(root, tool(root, A), { agent_type: agent, permission_mode: mode });
        assert.equal(r.decision, 'deny', `${name} by ${agent} in ${mode}`);
      }
    }
  }
  assert.equal(guard(root, editTool(root, B), { agent_type: 'implementer' }).decision, 'deny', 'B is unlocked only in s-2');
  assert.equal(guard(root, editTool(root, B), { agent_type: 'implementer', session_id: 's-2' }).decision, 'deny', 'and in s-2 the unlock still opens nothing to the implementer');
  rm(root);
});

// --- AC-11: nobody but wf writes the unlock files ---------------------------------

test('AC-11: no tool writes unlock-requests.json, unlocks.json or unlock-history.jsonl; only wf records requests', () => {
  const root = lockedRepo();
  for (const rel of [REQ, UNLOCKS, HISTORY]) {
    for (const agent of ['test-owner', 'implementer']) {
      const over = { agent_type: agent };
      assert.equal(guard(root, writeTool(root, rel, '[]'), over).decision, 'deny', `Write ${rel} (${agent})`);
      assert.equal(guard(root, editTool(root, rel), over).decision, 'deny', `Edit ${rel} (${agent})`);
      assert.equal(guard(root, multiTool(root, rel), over).decision, 'deny', `MultiEdit ${rel} (${agent})`);
      for (const command of [
        `echo '[]' > ${rel}`,
        `cp /tmp/x ${rel}`,
        `tee ${rel} < /dev/null`,
        `ln -sf /tmp/x ${rel}`,
        `node -e "require('fs').writeFileSync('${rel}','[]')"`,
        `python3 -c "open('${rel}','w').write('[]')"`,
      ]) {
        assert.equal(guard(root, bash(command), over).decision, 'deny', `${command} (${agent})`);
      }
    }
  }
  assert.equal(guard(root, bash(`node .claude/hooks/wf.mjs unlock-request ${A} "fixture is stale"`)).decision, 'allow', 'wf itself may be run');
  rm(root);
});

// --- AC-12: cleanup ---------------------------------------------------------------

test('AC-12: wf test-lock drops every unlock and request of the file, from any session, and keeps the others', () => {
  const root = lockedRepo();
  request(root, A, 'a in s-1');
  request(root, A, 'a in s-2', 's-2');
  request(root, B, 'b in s-1');
  write(
    root,
    UNLOCKS,
    JSON.stringify([
      { file: A, at: 't0', session: SID, via: 'test-owner', reason: 'a in s-1' },
      { file: A, at: 't0', session: 's-2', via: 'unlock', reason: null },
      { file: B, at: 't0', session: SID, via: 'unlock', reason: null },
    ]),
  );
  const r = wf(root, ['test-lock', A]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(
    json(root, UNLOCKS).map(({ file, session }) => ({ file, session })),
    [{ file: B, session: SID }],
  );
  assert.deepEqual(
    json(root, REQ).map(({ file, session }) => ({ file, session })),
    [{ file: B, session: SID }],
  );
  rm(root);
});

test('AC-12: a request made in implementation still holds in validation; stage docs removes unlocks and requests, the history stays', () => {
  const root = makeRepo({ [A]: 'old\n', [B]: 'old\n' });
  walkTo(root, 'implementation');
  request(root, A, REASON_A);
  request(root, B, 'for b');
  // The test-owner used the request of B: that unlock is in the history.
  assert.equal(record(root, editTool(root, B)).status, 0);
  // gate-convergencia-v2 AC-3/AC-13: preflight + premutate before validation.
  const val = wf(root, preValidation((a) => wf(root, a)));
  assert.equal(val.status, 0, val.stderr);
  assert.deepEqual(json(root, REQ).map((q) => q.file), [A], 'the request survives implementation → validation');
  assert.equal(guard(root, editTool(root, A)).decision, 'allow');
  assert.equal(wf(root, ['stage', 'docs']).status, 0);
  assert.equal(existsSync(join(root, UNLOCKS)), false, 'stage docs removes unlocks.json');
  assert.equal(existsSync(join(root, REQ)), false, 'stage docs removes unlock-requests.json');
  assert.deepEqual(lines(root, HISTORY).map((u) => u.file), [B], "the history keeps today's rule");
  rm(root);
});

test('AC-12: wf start removes a previous unlock-requests.json', () => {
  const root = makeRepo();
  write(root, REQ, JSON.stringify([{ file: A, reason: 'old item', session: SID, at: 't0' }]));
  assert.equal(wf(root, ['start', 'x', 'fix', 'auto']).status, 0);
  assert.equal(existsSync(join(root, REQ)), false);
  rm(root);
});

// --- AC-13: the summary page shows how each test was unlocked ---------------------

const BASE_FACTS = {
  type: 'fix',
  gate: { verdict: 'PASS', rows: [] },
  acEvidence: [],
  integrity: { focusSkips: [] },
  risk: { migrations: [] },
  prose: { naoTestado: [] },
  missing: [],
};

test('AC-13: testLockFacts returns file, at, via and reason (null when absent) for every unlock', () => {
  const root = makeRepo();
  write(
    root,
    HISTORY,
    [
      { file: A, at: 't1', session: SID, via: 'test-owner', reason: REASON_A },
      { file: B, at: 't2', session: 's-2', via: 'unlock', reason: null },
      { file: 'lib/c.test.mjs', at: 't3', session: SID, via: 'unlock' },
    ]
      .map((e) => JSON.stringify(e))
      .join('\n') + '\n',
  );
  const facts = testLockFacts(root);
  assert.equal(facts.blocked, 0);
  const got = facts.unlocks.map((u) => ({ file: u.file, at: u.at, via: u.via, reason: u.reason })).sort((a, b) => a.file.localeCompare(b.file));
  assert.deepEqual(got, [
    { file: A, at: 't1', via: 'test-owner', reason: REASON_A },
    { file: B, at: 't2', via: 'unlock', reason: null },
    { file: 'lib/c.test.mjs', at: 't3', via: 'unlock', reason: null },
  ]);
  for (const u of facts.unlocks) assert.ok('reason' in u && 'via' in u, `${u.file} carries via and reason`);
  rm(root);
});

test('AC-13: an unlock by the test-owner keeps the page at MERGE COM CONDIÇÕES', () => {
  const root = makeRepo();
  write(root, HISTORY, JSON.stringify({ file: A, at: 't1', session: SID, via: 'test-owner', reason: REASON_A }) + '\n');
  const facts = testLockFacts(root);
  assert.equal(facts.unlocks[0]?.via, 'test-owner');
  const d = decide({ ...BASE_FACTS, testLock: facts });
  assert.equal(d.verdict, 'MERGE COM CONDIÇÕES');
  assert.ok(d.conditions.some((c) => c.includes(A)));
  assert.equal(decide({ ...BASE_FACTS, testLock: { blocked: 0, unlocks: [] } }).verdict, 'MERGE', 'control: no unlock, no condition');
  rm(root);
});

// --- AC-14: protocol and docs describe the new flow -------------------------------

const FLOW_DOCS = [
  '.claude/skills/_pipeline/pipeline.md',
  '.claude/skills/_pipeline/gate.md',
  '.claude/skills/feature/SKILL.md',
  '.claude/skills/fix/SKILL.md',
  '.claude/skills/hotfix/SKILL.md',
  '.claude/agents/test-owner.md',
  'docs/knowledge/pipeline.md',
];

// token-diet AC-9: the rule text of pipeline.md and gate.md moved word for word
// into the protocol slices; both paths read the joined slices.
const PROTOCOL_FILES = ['.claude/skills/_pipeline/pipeline.md', '.claude/skills/_pipeline/gate.md'];
const readDoc = (rel) => (PROTOCOL_FILES.includes(rel) ? protocolText(REPO) : readReal(rel));

test('AC-14: every protocol, skill, agent and card file describes wf.mjs unlock-request', () => {
  for (const rel of FLOW_DOCS) assert.match(readDoc(rel), /unlock-request/, rel);
  for (const rel of ['.claude/skills/_pipeline/pipeline.md', 'docs/knowledge/pipeline.md']) {
    assert.match(readDoc(rel), /test-owner/, rel);
  }
});

test('AC-28: the test-owner agent and the protocol no longer describe a permission prompt for a locked test', () => {
  const stale = /permission prompt|prompt de permissão|user'?s Allow|clica em Allow/i;
  for (const rel of ['.claude/agents/test-owner.md', '.claude/skills/_pipeline/pipeline.md', 'docs/knowledge/pipeline.md']) {
    const line = readDoc(rel).split('\n').find((l) => stale.test(l));
    assert.equal(line, undefined, `${rel}: "${line?.trim().slice(0, 140)}"`);
  }
});
