// Fix branch-first-mainline — behaviours of the spec the row runners do not
// reach on their own.
//   AC-5  the merge question comes after `finish`, which archives the state:
//         the waived item is still found (archive/.last-current.json)
//   AC-3  only answer-gate writes the waiver: every tool write is denied, and
//         an answer with no session records nothing (R-3: it could never count)
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/branch-first-mainline-extra.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, wf, git, hook } from './test-kit.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const WAIVER = '.claude/state/mainline-waiver.json';
const wfAs = (root, args, session = 's1') => wf(root, args, { CLAUDE_CODE_SESSION_ID: session, CLAUDE_SESSION_ID: '' });

function onDevelopment() {
  const root = makeRepo({ 'a.txt': 'a\n' }, { branch: null });
  temps.push(root);
  return root;
}

function answer(root, q, label, session) {
  const questions = [{ question: q.question, options: [{ label: q.approve }, { label: q.reject }] }];
  return hook(root, 'answer-gate.mjs', {
    hook_event_name: 'PostToolUse',
    tool_name: 'AskUserQuestion',
    ...(session === undefined ? {} : { session_id: session }),
    cwd: root,
    tool_input: { questions },
    tool_response: { questions, answers: { [q.question]: label } },
  });
}

test('AC-5: after the waived item is archived, merge-question on the mainline still refuses with nothing to merge', () => {
  const root = onDevelopment();
  const q = wfAs(root, ['mainline-question', 'meu-item']);
  assert.equal(q.status, 0, q.stderr);
  answer(root, q.json, q.json.approve, 's1');
  const s = wfAs(root, ['start', 'meu-item', 'fix']);
  assert.equal(s.status, 0, s.stderr);
  // `finish` and `abandon` both archive the state into archive/.last-current.json.
  const gone = wfAs(root, ['abandon']);
  assert.equal(gone.status, 0, gone.stderr);
  assert.equal(existsSync(join(root, '.claude/state/current.json')), false, 'fixture: no active state');
  const r = wfAs(root, ['merge-question']);
  assert.notEqual(r.status, 0);
  assert.ok(r.stderr.includes('ran on development by user waiver'), r.stderr);
  assert.ok(r.stderr.includes('nothing to merge'), r.stderr);
});

test('AC-5: an archived item that was not waived keeps the refusal of today on the mainline', () => {
  const root = makeRepo({ 'a.txt': 'a\n' }, { branch: 'worktree-x' });
  temps.push(root);
  const s = wfAs(root, ['start', 'meu-item', 'fix']);
  assert.equal(s.status, 0, s.stderr);
  assert.equal(wfAs(root, ['abandon']).status, 0);
  git(root, ['checkout', '-q', 'development']);
  const r = wfAs(root, ['merge-question']);
  assert.notEqual(r.status, 0);
  assert.ok(r.stderr.includes('is where item branches are merged'), r.stderr);
  assert.ok(!r.stderr.includes('nothing to merge'), r.stderr);
});

test('AC-3: no tool may write the mainline waiver — Write and Bash naming it are denied', () => {
  const root = onDevelopment();
  const w = hook(root, 'guard-stage.mjs', {
    tool_name: 'Write',
    tool_input: { file_path: join(root, WAIVER), content: '{}' },
    cwd: root,
    session_id: 's1',
  });
  assert.equal(w.decision, 'deny', 'Write is denied');
  const b = hook(root, 'guard-stage.mjs', {
    tool_name: 'Bash',
    tool_input: { command: `echo '{}' > ${WAIVER}` },
    cwd: root,
    session_id: 's1',
  });
  assert.equal(b.decision, 'deny', 'Bash is denied');
});

test('AC-3: an approval that carries no session records nothing (R-3: it could never be used)', () => {
  const root = onDevelopment();
  const q = wfAs(root, ['mainline-question', 'meu-item']);
  assert.equal(q.status, 0, q.stderr);
  answer(root, q.json, q.json.approve, undefined);
  assert.equal(existsSync(join(root, WAIVER)), false, 'nothing recorded without a session');
  answer(root, q.json, q.json.approve, 's1');
  assert.equal(existsSync(join(root, WAIVER)), true, 'control: with the session it records');
});
