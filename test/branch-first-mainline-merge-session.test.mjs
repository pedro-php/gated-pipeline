// Fix branch-first-mainline AC-5 (gate round 1, spec-blind finding) — the
// item an argument-less `wf.mjs merge-question` speaks of on the mainline.
// `finish`/`abandon` archive the state into archive/.last-current.json, and
// that file outlives the conversation that closed the item: read as "this
// tree's item" with no owner, it made every later merge question in the tree
// — another conversation, another item — answer "nothing to merge" for an
// item that is long gone, and the agent skipped a real merge.
//   - the archived item counts only for the conversation that closed it (its
//     `session`, not empty, equals this one) and only on the branch it was
//     waived on; otherwise the refusal of today
//   - the conversation that closes an item (`finish`, `abandon`) owns it
//   - the waiver refusal keeps a way out: naming the branch to merge
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/branch-first-mainline-merge-session.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { makeRepo, wf, git, hook, write, read, writeLegacyState } from './test-kit.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const ARCHIVED = '.claude/state/archive/.last-current.json';
const wfAs = (root, args, session = 's1') => wf(root, args, { CLAUDE_CODE_SESSION_ID: session, CLAUDE_SESSION_ID: '' });

function onDevelopment() {
  const root = makeRepo({ 'a.txt': 'a\n' }, { branch: null });
  temps.push(root);
  return root;
}

function approve(root, q, session = 's1') {
  const questions = [{ question: q.question, options: [{ label: q.approve }, { label: q.reject }] }];
  return hook(root, 'answer-gate.mjs', {
    hook_event_name: 'PostToolUse',
    tool_name: 'AskUserQuestion',
    session_id: session,
    cwd: root,
    tool_input: { questions },
    tool_response: { questions, answers: { [q.question]: q.approve } },
  });
}

// A waived item started on development by session `session` and archived.
function waivedAndArchived(session = 's1', closer = session) {
  const root = onDevelopment();
  const q = wfAs(root, ['mainline-question', 'old-item'], session);
  assert.equal(q.status, 0, q.stderr);
  approve(root, q.json, session);
  const s = wfAs(root, ['start', 'old-item', 'fix'], session);
  assert.equal(s.status, 0, `fixture: start: ${s.stderr}`);
  const gone = wfAs(root, ['abandon'], closer);
  assert.equal(gone.status, 0, `fixture: abandon: ${gone.stderr}`);
  return root;
}

test('AC-5: an item archived by another conversation does not answer for this one — the refusal of today', () => {
  const root = waivedAndArchived('s1');
  git(root, ['branch', 'wt-new-item']);
  const r = wfAs(root, ['merge-question'], 's2-later-session');
  assert.notEqual(r.status, 0);
  assert.ok(!r.stderr.includes('nothing to'), `blames an unrelated archived item: ${r.stderr}`);
  assert.ok(r.stderr.includes('is where item branches are merged'), r.stderr);
  // Control: the conversation that closed it still hears that there is nothing to merge.
  const own = wfAs(root, ['merge-question'], 's1');
  assert.notEqual(own.status, 0);
  assert.ok(own.stderr.includes('ran on development by user waiver'), own.stderr);
  assert.ok(own.stderr.includes('nothing to merge'), own.stderr);
});

test('AC-5: the archived item counts only on the branch it was waived on', () => {
  const root = waivedAndArchived('s1');
  git(root, ['checkout', '-qb', 'main']);
  const r = wfAs(root, ['merge-question'], 's1');
  assert.notEqual(r.status, 0);
  assert.ok(!r.stderr.includes('nothing to'), `the item ran on development, not main: ${r.stderr}`);
  assert.ok(r.stderr.includes('main is where item branches are merged'), r.stderr);
});

test('AC-5: an archived item with no session never matches a conversation with none', () => {
  const root = waivedAndArchived('s1');
  const s = JSON.parse(read(root, ARCHIVED));
  s.session = null;
  write(root, ARCHIVED, JSON.stringify(s, null, 2) + '\n');
  const r = wf(root, ['merge-question'], { CLAUDE_CODE_SESSION_ID: '', CLAUDE_SESSION_ID: '' });
  assert.notEqual(r.status, 0);
  assert.ok(!r.stderr.includes('nothing to'), `an empty session matched an empty one: ${r.stderr}`);
  assert.ok(r.stderr.includes('is where item branches are merged'), r.stderr);
});

test('AC-5: the conversation that closes the item owns it — abandoned by s2, it answers s2', () => {
  const root = waivedAndArchived('s1', 's2');
  assert.equal(JSON.parse(read(root, ARCHIVED)).session, 's2', 'abandon records who closed the item');
  const r = wfAs(root, ['merge-question'], 's2');
  assert.notEqual(r.status, 0);
  assert.ok(r.stderr.includes('nothing to merge'), r.stderr);
});

test('AC-5: `finish` too stamps the conversation that closes the item', () => {
  const root = onDevelopment();
  writeLegacyState(root, {
    stage: 'docs',
    session: 's1',
    startBranch: 'development',
    mainlineWaived: { branch: 'development', at: new Date().toISOString() },
  });
  const done = wfAs(root, ['finish', '--no-summary', 'fixture: no page'], 's2');
  assert.equal(done.status, 0, `fixture: finish: ${done.stderr}`);
  assert.equal(JSON.parse(read(root, ARCHIVED)).session, 's2', 'finish records who closed the item');
  const r = wfAs(root, ['merge-question'], 's2');
  assert.notEqual(r.status, 0);
  assert.ok(r.stderr.includes('nothing to merge'), r.stderr);
});

test('AC-5: the waiver refusal names the way out for another item — merge-question <branch>', () => {
  const root = waivedAndArchived('s1');
  const r = wfAs(root, ['merge-question'], 's1');
  assert.notEqual(r.status, 0);
  assert.ok(r.stderr.includes('nothing to merge'), r.stderr);
  assert.ok(r.stderr.includes('merging another item? name its branch: merge-question <branch>'), r.stderr);
});
