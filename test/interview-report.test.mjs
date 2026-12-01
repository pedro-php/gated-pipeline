// Feature specs-ask-many-questions — `wf.mjs questions` (AC-17), the escape in the final summary
// (AC-21) and the tenancy of the state files (R-6). Runners over the approved rows
// (spec-rows/specs-ask-many-questions.json); setup keyed by the row's `ex`, every expectation read from
// the row's cells. The /retire lock runner (AC-16) was replaced by retire-lane-llm-speedup AC-10
// (docs/fixes/2026-11-23-retire-lane-llm-speedup.md › ## Substitui).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/interview-report.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hook, makeRepo } from './test-kit.mjs';
import { collectFacts, decide } from './summary-facts.mjs';
import { specsRepo, writeSpecDoc, putState, currentState, seedQuestions, seedInterview, run, runWf, readQuestions, readInterview, cleanup, CHECKLISTS } from './specs-ask-many-questions-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const retireRoots = [];
after(() => {
  cleanup();
  for (const d of retireRoots) rmSync(d, { recursive: true, force: true });
});

const NONE = ['- _(nenhuma)_'];
const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const said = (r) => `${r.stdout}${r.stderr}`;
const stateFile = (root, f) => join(root, '.claude', 'state', f);
// One pass = one run of each of the 3 interview checklists (AC-7). `novas` gives each run's count.
const pass = (novas = [0, 0, 0], written = false) => CHECKLISTS.map((c, i) => run(c, novas[i], written));
const DRY = () => pass([0, 0, 0]);
const NOT_DRY = () => pass([1, 0, 0]);
const LATE = () => pass([0, 0, 0], true);

function unmark(root) {
  const s = currentState(root);
  delete s.interview;
  writeFileSync(stateFile(root, 'current.json'), JSON.stringify(s, null, 2) + '\n');
}
async function feature({ premises = NONE, marked = true, docs = false } = {}) {
  const r = await specsRepo({ marked, docs });
  if (!marked) unmark(r.root);
  writeSpecDoc(r.root, r.doc, { premises });
  return r;
}
// ------------------------------------------------------------------ AC-17

const RESOLVED = '- B — resolvido por [a](/knowledge/a.md) → ok';

async function setup17(ex) {
  if (ex === 'm') {
    const root = makeRepo({});
    retireRoots.push(root);
    return { root };
  }
  const premises = {
    a: ['- A — perguntado Q-1 → sim', '- A2 — perguntado Q-2 → não', RESOLVED],
    d: ['- A — perguntado Q-1 → sim'],
    j: ['```', RESOLVED, '```'],
    k: ['- O limite — perguntado Q-1 → por conta'],
  }[ex] ?? NONE;
  const r = await feature({ premises, marked: ex !== 'l', docs: ex === 'a' });
  const { root } = r;
  if (ex === 'a') { seedQuestions(root, [{}, {}]); seedInterview(root, DRY()); }
  if (ex === 'b') seedInterview(root, [...NOT_DRY(), ...NOT_DRY(), ...NOT_DRY()]);
  if (ex === 'c') seedInterview(root, [...NOT_DRY(), ...NOT_DRY(), ...DRY()]);
  if (ex === 'd') { seedQuestions(root, [{}]); seedInterview(root, NOT_DRY()); }
  if (ex === 'e' || ex === 'h') seedInterview(root, LATE());
  if (ex === 'i') seedInterview(root, DRY());
  if (ex === 'k') seedQuestions(root, [{ answer: '10' }]);
  if (['g', 'h', 'i'].includes(ex)) putState(root, { interviewWaived: 'fixture' });
  return r;
}

for (const row of specRows('specs-ask-many-questions', 'AC-17')) {
  test(`AC-17.${row.ex}: ${row['estado']}`, async () => {
    const { root } = await setup17(row.ex);
    const r = runWf(root, ['questions']);
    const sumCell = row['esperado: `summary`'];
    if (row.ex === 'm') {
      assert.equal(r.status, 1, said(r));
      assert.ok(r.stderr.includes('no active item'), r.stderr);
      return;
    }
    assert.equal(r.status, 0, said(r));
    assert.ok(r.json, `JSON in ${r.stdout}`);
    const j = r.json;
    assert.equal(j.slug, currentState(root).slug);
    const sum = spans(sumCell)[0];
    if (sum === 'null') assert.equal(j.summary, null);
    else for (const part of sum.split('…').map((p) => p.trim()).filter(Boolean)) assert.ok(String(j.summary).includes(part), `${part} in ${j.summary}`);
    if (!sum.includes('…') && sum !== 'null') assert.equal(j.summary, sum);

    const other = row['esperado: outro campo'];
    const sp = spans(other);
    if (/ com /.test(other)) {
      const ids = j.questions.map((q) => q.id);
      for (const id of sp.slice(1)) assert.ok(ids.includes(id), `${id} in ${JSON.stringify(ids)}`);
    } else {
      const path = sp[0].split('.');
      const got = path.reduce((o, k) => o?.[k], j);
      assert.deepEqual(got, new Function(`return (${sp[1]})`)(), `${sp[0]} in ${r.stdout}`);
    }
  });
}

// ------------------------------------------------------------------ AC-21

for (const row of specRows('specs-ask-many-questions', 'AC-21')) {
  test(`AC-21.${row.ex}: ${row['estado']}`, async () => {
    const { root } = await feature({ marked: row.ex !== 'c' });
    if (row.ex === 'a') putState(root, { interviewWaived: 'fixture sem amostras' });
    if (row.ex === 'd') {
      putState(root, { interviewWaived: 'fixture' });
      seedInterview(root, DRY());
    }
    const f = collectFacts({ cwd: root });
    const conditions = decide(f).conditions;
    const want = row['esperado: `decide(f).conditions`'];
    if (/contém/.test(want)) {
      const text = spans(want)[0];
      assert.ok(conditions.includes(text), `${text} in ${JSON.stringify(conditions)}`);
      assert.equal(f.escapesPl.interviewWaived, 'fixture sem amostras');
    } else {
      assert.deepEqual(conditions.filter((c) => /entrevista/.test(c)), []);
      assert.equal(f.escapesPl.interviewWaived ?? null, null);
    }
  });
}

// ------------------------------------------------------------------ R-6

const MISMATCHES = [
  { name: 'other slug', over: { slug: 'outro-item' } },
  { name: 'other startToken', over: { startToken: 'outro-token' } },
  { name: 'both', over: { slug: 'outro-item', startToken: 'outro-token' } },
];

test('specs-ask-many-questions R-6: questions.json and interview.json of another slug or startToken count as empty for the lock and for wf questions', async () => {
  for (const m of MISMATCHES) {
    // lock: a dry pass of another item opens nothing, a Q-1 of another item does not make Q-1 asked here
    const r = await feature();
    seedInterview(r.root, DRY(), m.over);
    const a = runWf(r.root, ['spec-question']);
    assert.notEqual(a.status, 0, `${m.name}: interview.json of another item opens no lock: ${said(a)}`);
    assert.ok(a.stderr.includes('entrevista não registrada'), `${m.name}: ${a.stderr}`);

    const q = await feature({ premises: ['- A — perguntado Q-1 → sim'] });
    seedInterview(q.root, DRY());
    seedQuestions(q.root, [{}], m.over);
    const b = runWf(q.root, ['spec-question']);
    assert.notEqual(b.status, 0, `${m.name}: questions.json of another item cites nothing: ${said(b)}`);
    assert.ok(b.stderr.includes('Q-1'), `${m.name}: ${b.stderr}`);

    // wf questions
    seedQuestions(r.root, [{}], m.over);
    const rep = runWf(r.root, ['questions']);
    assert.equal(rep.status, 0, said(rep));
    assert.deepEqual(rep.json?.questions, [], `${m.name}: no questions`);
    assert.equal(rep.json?.interview?.passes, 0, `${m.name}: no passes`);
  }
});

test('specs-ask-many-questions R-6: the next write replaces a questions.json of another slug or startToken', async () => {
  for (const m of MISMATCHES) {
    const { root } = await feature();
    seedQuestions(root, [{ question: 'Pergunta antiga?' }, { question: 'Outra antiga?' }], m.over);
    const r = hook(root, 'answer-gate.mjs', {
      hook_event_name: 'PostToolUse',
      tool_name: 'AskUserQuestion',
      session_id: 's-1',
      tool_input: { questions: [{ question: 'Qual o limite?', header: 'Limite', multiSelect: false, options: [{ label: '10' }, { label: '20' }] }] },
      tool_response: { answers: { 'Qual o limite?': '10' } },
    });
    assert.equal(r.status, 0, r.stderr);
    const got = readQuestions(root);
    const s = currentState(root);
    assert.equal(got?.slug, s.slug, `${m.name}: stamped with this item`);
    assert.equal(got?.startToken, s.startToken, `${m.name}: stamped with this startToken`);
    assert.deepEqual(got?.questions?.map((q) => q.question), ['Qual o limite?'], `${m.name}: the old file is gone`);
    assert.equal(readInterview(root)?.runs?.length ?? 0, 0);
  }
});
