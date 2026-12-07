// Feature specs-ask-many-questions — the state of the specs interview:
//   AC-1  `wf start` marks a new /feature, /fix and /retire item with `interview: 1`
//   AC-2  `wf start` (and only it) removes questions.json and interview.json
//   AC-3  `answer-gate.mjs` records the user's answers to the main agent's questions
//   R-2   contiguous ids, also with concurrent writers; approval questions never recorded
//   R-3   an item without `interview` behaves as before and writes neither file
//   R-7   no wf command other than `start` changes the two files
// Rows come from spec-rows/specs-ask-many-questions.json.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/interview-state.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, commitAll, wf, write, approveSpec, walkTo } from './test-kit.mjs';
import { writeBundle2 } from './okf-pipeline2-kit.test.mjs';
import { specsRepo, seedQuestions, seedInterview, readQuestions, readInterview, runWf, runHook, putState, currentState, run, cleanup } from './specs-ask-many-questions-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  cleanup();
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const jsonSpans = (cell) =>
  spans(cell)
    .filter((s) => /^["[]/.test(s))
    .map((s) => JSON.parse(s));
const rawState = (root, name) => {
  const p = join(root, '.claude', 'state', name);
  return existsSync(p) ? readFileSync(p, 'utf8') : null;
};
const bothFiles = (root) => [rawState(root, 'questions.json'), rawState(root, 'interview.json')];

function payload(root, questions, answers, extra = {}) {
  return {
    hook_event_name: 'PostToolUse',
    tool_name: 'AskUserQuestion',
    session_id: 's-1',
    tool_input: { questions: questions.map((question) => ({ question, header: 'q', options: [{ label: 'a' }, { label: 'b' }] })) },
    tool_response: answers === undefined ? {} : { answers },
    ...extra,
  };
}
const answer = (root, questions, answers, extra) => runHook(root, 'answer-gate.mjs', payload(root, questions, answers, extra));

async function freshRepo() {
  const root = makeRepo({ 'server/src/demo/a.spec.ts': "it('a', () => {});\n" });
  temps.push(root);
  await writeBundle2(join(root, 'docs'), {});
  commitAll(root, 'docs bundle');
  return root;
}

// ---------------------------------------------------------------- AC-1
for (const row of specRows('specs-ask-many-questions', 'AC-1')) {
  test(`AC-1.${row.ex}: ${row['command']} -> interview ${row['expected: `interview`']}, flow ${row['expected: `flow`']}`, async () => {
    const cmd = spans(row.command)[0];
    let state;
    if (row.ex === 'e') {
      const root = makeRepo();
      temps.push(root);
      walkTo(root, 'specs', 'feature');
      const f = join(root, '.claude/state/current.json');
      const s = JSON.parse(readFileSync(f, 'utf8'));
      delete s.interview;
      writeFileSync(f, JSON.stringify(s, null, 2) + '\n');
      approveSpec(root);
      const r = wf(root, ['stage', 'tests']);
      assert.equal(r.status, 0, r.stderr);
      state = currentState(root);
    } else {
      const root = await freshRepo();
      const args = [...cmd.matchAll(/'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2]);
      assert.equal(args[0], 'start');
      const r = wf(root, args);
      assert.equal(r.status, 0, r.stderr);
      state = currentState(root);
    }
    const wantInterview = spans(row['expected: `interview`'])[0];
    if (wantInterview === undefined) assert.equal('interview' in state, false, 'no interview field');
    else assert.equal(state.interview, Number(wantInterview));
    assert.equal(state.flow, Number(spans(row['expected: `flow`'])[0]));
  });
}

// ---------------------------------------------------------------- AC-2
for (const row of specRows('specs-ask-many-questions', 'AC-2')) {
  test(`AC-2.${row.ex}: ${row['situation']} / ${row.command}`, async () => {
    const early = ['e', 'f'].includes(row.ex);
    const wantQ = row['expected: `questions.json`'];
    const wantI = row['expected: `interview.json`'];
    assert.equal(early, /intact/.test(wantQ) && /intact/.test(wantI), 'rows e/f keep both files');
    let root;
    if (early) ({ root } = await specsRepo({ marked: true }));
    else {
      // bail only ends a run past specs: walk the previous item to tests
      root = makeRepo();
      temps.push(root);
      walkTo(root, 'tests', 'feature');
    }
    const sit = row['situation'];
    if (early) {
      seedQuestions(root, [{}]);
      seedInterview(root, [run('interview-scope', 1)]);
      const before = bothFiles(root);
      const args = row.ex === 'e' ? ['resume'] : ['bail', 'fixture'];
      runWf(root, args);
      assert.deepEqual(bothFiles(root), before, 'both files intact');
      return;
    }
    const old = currentState(root);
    if (row.ex === 'd') {
      seedQuestions(root, [{}, {}, {}]);
      seedInterview(root, [run('interview-scope', 1)]);
    } else {
      if (/both files/.test(sit)) seedQuestions(root, [{}, {}, {}, {}], { slug: 'y' });
      if (/both files|only `interview.json`/.test(sit)) seedInterview(root, [run('interview-scope', 1)], { slug: 'y' });
    }
    const b = runWf(root, ['bail', 'fixture']);
    assert.equal(b.status, 0, b.stderr);
    // bail leaves the item at docs: archive it so the same slug can start again
    const ab = runWf(root, ['abandon']);
    assert.equal(ab.status, 0, ab.stderr);
    const s= runWf(root, ['start', 'x', 'feature']);
    assert.equal(s.status, 0, s.stderr);
    if (row.ex !== 'd') {
      assert.ok(/absent/.test(wantQ) && /absent/.test(wantI), 'rows a-c expect both absent');
      assert.equal(readQuestions(root), null, 'questions.json absent');
      assert.equal(readInterview(root), null, 'interview.json absent');
      return;
    }
    const fresh = currentState(root);
    assert.notEqual(fresh.startToken, old.startToken, 'new startToken');
    answer(root, ['What is the limit?'], { 'What is the limit?': '10' });
    const q = readQuestions(root);
    assert.ok(q, 'questions.json written');
    assert.equal(q.startToken, fresh.startToken);
    assert.deepEqual(q.questions.map((x) => x.id), ['Q-1']);
    assert.ok(/Q-1/.test(wantQ) && /absent/.test(wantI), 'row d expects only Q-1 and no interview.json');
    assert.equal(readInterview(root), null);
  });
}

// ---------------------------------------------------------------- AC-3
const BIG = 'a'.repeat(600);
for (const row of specRows('specs-ask-many-questions', 'AC-3')) {
  test(`AC-3.${row.ex}: ${row['questions in the call']} -> ${row['expected: `questions.json`']}`, async () => {
    const marked = !/without marker/.test(row.item);
    const { root } = await specsRepo({ marked });
    const none = row.ex === 'u';
    if (none) rmSync(join(root, '.claude/state/current.json'));
    if (row.stage === 'tests') putState(root, { stage: 'tests' });
    const oldToken = 'old-token';
    if (/already with/.test(row.item)) seedQuestions(root, [{}, {}]);
    if (row.ex === 's') seedQuestions(root, [{}, {}, {}, {}], { slug: 'y' });
    if (row.ex === 't') seedQuestions(root, [{}, {}, {}, {}], { startToken: oldToken });

    let questions = jsonSpans(row['questions in the call']);
    if (row.ex === 'z') questions = [questions[0], questions[0]];
    let answers;
    const extra = {};
    if (row.ex === 'o') answers = undefined;
    else {
      const vals = row.ex === 'y' ? [BIG] : jsonSpans(row.answers);
      answers = {};
      questions.forEach((q, i) => {
        if (i < vals.length) answers[q] = vals[i];
        else if (row.ex === 'z') answers[q] = vals[0];
      });
    }
    if (row.ex === 'p') extra.agent_type = spans(row.answers).find((s) => !/^["[]/.test(s));
    const r = answer(root, questions, answers, extra);
    assert.equal(r.status, 0, 'exit 0');

    const got = readQuestions(root);
    const exp = row['expected: `questions.json`'];
    if (/file absent/.test(exp)) {
      assert.equal(got, null, 'questions.json absent');
      return;
    }
    assert.ok(got, 'questions.json written');
    const state = currentState(root);
    assert.equal(got.slug, 'x');
    assert.equal(got.startToken, state.startToken);
    const wantIds = [...new Set([...exp.matchAll(/Q-(\d+)/g)].map((m) => Number(m[1])))];
    const n = Math.max(...wantIds);
    assert.deepEqual(got.questions.map((x) => x.id), Array.from({ length: n }, (_, i) => `Q-${i + 1}`));
    for (const q of got.questions) assert.equal(typeof q.at, 'string');
    if (row.ex === 'c') {
      assert.deepEqual(got.questions.slice(0, 2).map((x) => x.question), ['Question 1?', 'Question 2?']);
    }
    if (row.ex === 'y') {
      assert.equal(got.questions[0].answer, BIG.slice(0, 500));
      return;
    }
    for (const seg of exp.split(';')) {
      const id = seg.match(/Q-(\d+)/g);
      const strs = jsonSpans(seg).filter((x) => typeof x === 'string');
      if (!strs.length) continue;
      const target = got.questions[Number(id.at(-1).slice(2)) - 1];
      assert.equal(target.question, strs[0]);
      if (strs[1] !== undefined) assert.equal(target.answer, strs[1]);
    }
  });
}

// ---------------------------------------------------------------- R-2
test('specs-ask-many-questions R-2: concurrent answer-gate writers get contiguous ids Q-1..Q-N', async () => {
  const { root } = await specsRepo({ marked: true });
  const N = 12;
  const gate = join(root, '.claude', 'hooks', 'answer-gate.mjs');
  const runs = Array.from({ length: N }, (_, i) => {
    const q = `Concurrent question ${i}?`;
    return new Promise((resolve) => {
      const p = spawn('node', [gate], { cwd: root });
      p.on('close', resolve);
      p.stdin.end(JSON.stringify({ cwd: root, ...payload(root, [q], { [q]: `r${i}` }) }));
    });
  });
  await Promise.all(runs);
  const got = readQuestions(root);
  assert.ok(got, 'questions.json written');
  assert.deepEqual(got.questions.map((x) => x.id), Array.from({ length: N }, (_, i) => `Q-${i + 1}`));
  assert.deepEqual(
    got.questions.map((x) => x.question).sort(),
    Array.from({ length: N }, (_, i) => `Concurrent question ${i}?`).sort(),
  );
});

test('specs-ask-many-questions R-2: ids follow the order of the answers across calls', async () => {
  const { root } = await specsRepo({ marked: true });
  const qs = ['A?', 'B?', 'C?', 'D?'];
  answer(root, qs.slice(0, 2), { 'A?': '1', 'B?': '2' });
  answer(root, qs.slice(2), { 'C?': '3', 'D?': '4' });
  const got = readQuestions(root);
  assert.ok(got);
  assert.deepEqual(got.questions.map((x) => [x.id, x.question]), qs.map((q, i) => [`Q-${i + 1}`, q]));
});

test('specs-ask-many-questions R-2: no approval question is ever recorded, even next to a normal one', async () => {
  const { root } = await specsRepo({ marked: true });
  const approvals = [
    'Approve the spec of x? (fingerprint a1b2c3d4)',
    'Approve the spec of x without interview (fixture)? (fingerprint a1b2c3d4)',
    'Approve the retirement scope of x? (fingerprint a1b2c3d4)',
    'Approve the retirement plan of x? (fingerprint a1b2c3d4)',
    'Merge x @ a1b2c3d4 into development? Page: https://claude.ai/public/artifacts/fixture',
    'Work item x directly on development, without a worktree?',
    "Set slots = 2 in this machine's heavy queue? (current: 1)",
  ];
  const all = [...approvals, 'Does it apply to teams?'];
  answer(root, all, Object.fromEntries(all.map((q) => [q, 'ok'])));
  const got = readQuestions(root);
  assert.ok(got, 'the normal question is recorded');
  assert.deepEqual(got.questions.map((x) => [x.id, x.question]), [['Q-1', 'Does it apply to teams?']]);
});

// ---------------------------------------------------------------- R-3
test('specs-ask-many-questions R-3: an item without `interview` — answer-gate writes neither file', async () => {
  const { root } = await specsRepo({ marked: false });
  assert.equal('interview' in currentState(root), false);
  for (const q of ['What is the limit?', 'Does it apply to teams?', 'Approve the spec of x? (fingerprint a1b2c3d4)']) {
    answer(root, [q], { [q]: '10' });
  }
  assert.equal(readQuestions(root), null);
  assert.equal(readInterview(root), null);
});

test('specs-ask-many-questions R-3: an item without `interview` — spec-question still asks and the answer approves', async () => {
  const { root } = await specsRepo({ marked: false });
  const q = runWf(root, ['spec-question']);
  assert.equal(q.status, 0, q.stderr);
  assert.match(q.json.question, /^Approve the spec of x\?/);
  runHook(root, 'answer-gate.mjs', payload(root, [q.json.question], { [q.json.question]: q.json.approve }));
  assert.ok(existsSync(join(root, '.claude/state/spec-approval.json')), 'approval recorded as before');
  assert.equal(readQuestions(root), null);
  assert.equal(readInterview(root), null);
});

test('specs-ask-many-questions R-3: an item without `interview` ignores stray state files', async () => {
  const { root } = await specsRepo({ marked: false });
  seedQuestions(root, [{}]);
  const before = bothFiles(root);
  answer(root, ['What is the limit?'], { 'What is the limit?': '10' });
  assert.deepEqual(bothFiles(root), before);
  const q = runWf(root, ['spec-question']);
  assert.equal(q.status, 0, q.stderr);
  assert.doesNotMatch(q.stderr, /interview/);
});

// ---------------------------------------------------------------- R-7
test('specs-ask-many-questions R-7: no wf command other than start changes questions.json or interview.json', async () => {
  const { root } = await specsRepo({ marked: true });
  seedQuestions(root, [{}, {}]);
  seedInterview(root, [run('interview-scope', 2)]);
  const commands = [['get'], ['resume'], ['tier'], ['pref-get', 'x'], ['protocol'], ['defer', '--cancel'], ['spec-question'], ['stage', 'tests'], ['bail', 'fixture']];
  for (const args of commands) {
    const before = bothFiles(root);
    runWf(root, args);
    assert.deepEqual(bothFiles(root), before, `wf ${args.join(' ')} left the files intact`);
  }
});
