// Feature specs-ask-many-questions — the property that a refused question is never approved (R-4).
// The AC-14 / AC-15 / interview-minors AC-4 / AC-5 runners were replaced by retire-lane-llm-speedup
// AC-10 / AC-11 (docs/fixes/2026-11-23-retire-lane-llm-speedup.md › ## Substitui).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/interview-escape.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { write, hook } from './test-kit.mjs';
import { specsRepo, writeSpecDoc, putState, currentState, seedQuestions, seedInterview, run, runWf, cleanup, CHECKLISTS } from './specs-ask-many-questions-kit.mjs';

after(() => {
  cleanup();
});

const SPEC_FILE = '.claude/state/spec-approval.json';
const NONE = ['- _(no entries)_'];
const said = (r) => `${r.stdout}${r.stderr}`;
const exists = (root, rel) => existsSync(join(root, rel));
const hexOf = (q) => q.match(/fingerprint ([0-9a-f]{8})\)/)?.[1];
const stateDir = (root, f) => join(root, '.claude', 'state', f);
const dropFile = (root, f) => rmSync(stateDir(root, f), { force: true });
// One pass = one run of each of the 3 interview checklists (AC-7). `fresh` gives each run's count.
const pass = (fresh = [0, 0, 0], written = false) => CHECKLISTS.map((c, i) => run(c, fresh[i], written));
const DRY = () => pass([0, 0, 0]);
const NOT_DRY = () => pass([1, 0, 0]);
const LATE = () => pass([0, 0, 0], true);

function unmark(root) {
  const s = currentState(root);
  delete s.interview;
  writeFileSync(stateDir(root, 'current.json'), JSON.stringify(s, null, 2) + '\n');
}

// A marked (or not) /feature in specs with the given register lines.
async function feature({ premises = NONE, marked = true } = {}) {
  const r = await specsRepo({ marked, docs: false });
  if (!marked) unmark(r.root);
  writeSpecDoc(r.root, r.doc, { premises });
  return r;
}

const ask = (root, args) => runWf(root, args);
function printed(root, args) {
  const r = ask(root, args);
  assert.equal(r.status, 0, `wf ${args.join(' ')} must print the question: ${said(r)}`);
  assert.equal(typeof r.json?.question, 'string', r.stdout);
  return r.json;
}

// The PostToolUse payload of one AskUserQuestion call, as the main session.
function answer(root, question, label) {
  return hook(root, 'answer-gate.mjs', {
    hook_event_name: 'PostToolUse',
    tool_name: 'AskUserQuestion',
    session_id: 's-1',
    tool_input: { questions: [{ question, header: 'Approval', multiSelect: false, options: [{ label }] }] },
    tool_response: { answers: { [question]: label } },
  });
}

// ------------------------------------------------------------------ R-4

// Fixed-seed PRNG so a failure reproduces.
function prng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

// Each breaker turns the permissive setup (dry pass, empty register) into one the lock refuses.
const BREAKERS = [
  { name: 'no run', waivable: false, apply: (r) => dropFile(r.root, 'interview.json') },
  { name: 'late run only', waivable: false, apply: (r) => seedInterview(r.root, LATE()) },
  { name: 'not dry', waivable: false, apply: (r) => seedInterview(r.root, NOT_DRY()) },
  { name: 'unreadable interview', waivable: false, apply: (r) => write(r.root, '.claude/state/interview.json', '{ not json') },
  { name: 'assumed premise', waivable: true, apply: (r) => writeSpecDoc(r.root, r.doc, { premises: ['- A — assumed'] }) },
  { name: 'orphan Q-9', waivable: true, apply: (r) => { writeSpecDoc(r.root, r.doc, { premises: ['- A — asked Q-9 → yes'] }); seedQuestions(r.root, [{ id: 'Q-9' }]); dropFile(r.root, 'questions.json'); } },
];

test('specs-ask-many-questions R-4: whenever the lock refuses a marked item, spec-question prints nothing and the answer gate records no approval for a hand-made question', async () => {
  const next = prng(20261111);
  for (let i = 0; i < 10; i++) {
    const b = BREAKERS[Math.floor(next() * BREAKERS.length)];
    const waived = b.waivable && next() < 0.5;
    const r = await feature();
    seedInterview(r.root, DRY());
    const h = hexOf(printed(r.root, ['spec-question']).question);
    if (waived) putState(r.root, { interviewWaived: 'fixture' });
    b.apply(r);
    const label = `iteration ${i} (${b.name}${waived ? ', waived' : ''})`;
    const q = ask(r.root, ['spec-question']);
    assert.notEqual(q.status, 0, `${label}: spec-question refuses: ${said(q)}`);
    assert.equal(q.json?.question, undefined, `${label}: no question printed`);
    for (const text of [`Approve the spec of x? (fingerprint ${h})`, `Approve the spec of x without interview (fixture)? (fingerprint ${h})`]) {
      answer(r.root, text, 'Approve spec');
      assert.equal(exists(r.root, SPEC_FILE), false, `${label}: no approval for "${text}"`);
    }
  }
});
