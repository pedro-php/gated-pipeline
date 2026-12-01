// Feature pipeline-exemplos-autonomia — the spec page is always published and
// approved by a question in the chat: `wf.mjs spec-question` builds the
// question (AC-8), the `answer-gate.mjs` PostToolUse hook records the answer
// (AC-9), `wf.mjs stage tests` needs that approval (AC-10) and the approved
// rows stay frozen afterwards (AC-11).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/spec-approval.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, hook, write, read, wf } from './test-kit.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const LINK = 'https://claude.ai/public/artifacts/spec-123';
const APPROVAL = '.claude/state/spec-approval.json';
const STATE = '.claude/state/current.json';
const FROZEN = 'a spec mudou depois da aprovação';

// A spec that passes every specs→tests check: AC-1 carries an example table,
// AC-2 declares `Sem tabela`. `cell` is one example cell, `box` the checkbox
// of AC-1, `iface` the Interface body, `published` what sits under
// `## Spec publicada` (null = no such section).
function specDoc({ cell = '3', box = ' ', iface = '- _(nenhum)_', published = `- ${LINK}`, table = true } = {}) {
  return [
    '# Feature: x',
    '',
    '## Especificações',
    '**Critérios de aceitação**',
    `- [${box}] **AC-1** — soma dois números · **Falha:** a conta sai errada`,
    '',
    ...(table ? ['  | ex | a | b | esperado |', '  |---|---|---|---|', `  | a | 1 | 2 | ${cell} |`, '  | b | 2 | 2 | 4 |', ''] : []),
    '- [ ] **AC-2** — o botão diz Salvar · **Sem tabela:** texto de UI · **Falha:** o botão fica sem rótulo',
    '',
    '## Interface',
    iface,
    '',
    '## Perguntas das amostras',
    '- _(nenhuma)_',
    '',
    ...(published === null ? [] : ['## Spec publicada', published, '']),
  ].join('\n');
}

// A started item (stage specs) whose doc is `specDoc(opts)`. The fourth start
// argument is accepted and ignored (AC-12); passing it keeps every test here
// failing for its own AC rather than for the start command.
function item(type = 'feature', opts = {}) {
  const root = makeRepo();
  temps.push(root);
  const s = wf(root, ['start', 'x', type, 'auto']);
  assert.equal(s.status, 0, `wf start x ${type}: ${s.stderr}`);
  const doc = s.json.artifacts.doc;
  // Approval mechanics, not the interview: an unmarked item behaves as before (R-3).
  const { interview, ...unmarked } = JSON.parse(read(root, STATE)); // eslint-disable-line no-unused-vars
  write(root, STATE, JSON.stringify(unmarked, null, 2) + '\n');
  write(root, doc, specDoc(opts));
  return { root, doc };
}

const state = (root) => JSON.parse(read(root, STATE));
const patchState = (root, over) => write(root, STATE, JSON.stringify({ ...state(root), ...over }, null, 2) + '\n');
const approval = (root) => {
  const t = read(root, APPROVAL);
  return t === null ? null : JSON.parse(t);
};
const hex8 = (question) => question.match(/\(impressão ([0-9a-f]{8})\)$/)?.[1];

// `wf.mjs spec-question`, checked: every test that needs the exact question
// asks wf for it, as the agent does.
function question(root) {
  const q = wf(root, ['spec-question']);
  assert.equal(q.status, 0, `wf spec-question must print the question: ${q.stderr}`);
  assert.equal(typeof q.json?.question, 'string', `spec-question stdout: ${q.stdout}`);
  return q.json;
}

// The PostToolUse payload of one AskUserQuestion call. `answers` is the map
// `question text → chosen label` the harness hands to the hook.
function answer(root, answers, extra = {}) {
  const questions = Object.keys(answers ?? {}).map((q) => ({
    question: q,
    header: 'Aprovação',
    multiSelect: false,
    options: [{ label: 'Aprovar spec', description: 'segue para os testes' }, { label: 'Revisar spec', description: 'volta para a spec' }],
  }));
  return hook(root, 'answer-gate.mjs', {
    hook_event_name: 'PostToolUse',
    tool_name: 'AskUserQuestion',
    session_id: 's-1',
    tool_input: { questions },
    tool_response: { questions, answers },
    ...extra,
  });
}

// The user approves the spec as it is now: exact question, exact label.
function approve(root) {
  const q = question(root);
  const r = answer(root, { [q.question]: q.approve });
  assert.equal(r.status, 0, r.stderr);
  return q;
}

// Control for every "does not record" row: in this same tree, the exact
// question answered with the exact label DOES record — so the row above it
// was refused for its own reason, not because the fixture is broken.
function assertControlRecords(root) {
  const q = approve(root);
  const a = approval(root);
  assert.ok(a, 'control: the exact question answered `Aprovar spec` records the approval');
  assert.equal(a.fingerprint.slice(0, 8), hex8(q.question));
}

// --- AC-8 -------------------------------------------------------------------

test('AC-8: spec-question prints one JSON line { question, approve, reject } with the slug and the first 8 hex of the fingerprint', () => {
  const { root } = item('feature');
  const q = wf(root, ['spec-question']);
  assert.equal(q.status, 0, q.stderr);
  assert.equal(q.stdout.trim().split('\n').length, 1, `one JSON line: ${q.stdout}`);
  assert.deepEqual(Object.keys(q.json).sort(), ['approve', 'question', 'reject']);
  assert.match(q.json.question, /^Aprovar a spec de x\? \(impressão [0-9a-f]{8}\)$/);
  assert.equal(q.json.approve, 'Aprovar spec');
  assert.equal(q.json.reject, 'Revisar spec');
});

test('AC-8: spec-question works for a /fix in specs too', () => {
  const { root } = item('fix');
  const q = wf(root, ['spec-question']);
  assert.equal(q.status, 0, q.stderr);
  assert.match(q.json.question, /^Aprovar a spec de x\? \(impressão [0-9a-f]{8}\)$/);
});

test('AC-8: the fingerprint in the question follows the example rows — a changed cell changes it, a ticked checkbox does not', () => {
  const { root, doc } = item('feature');
  const before = question(root).question;
  write(root, doc, specDoc({ box: 'x' }));
  assert.equal(question(root).question, before, '[x] is normalised away');
  write(root, doc, specDoc({ cell: '99' }));
  assert.notEqual(question(root).question, before, 'another cell, another fingerprint');
});

test('AC-8: spec-question changes no state and writes no approval', () => {
  const { root } = item('feature');
  const before = read(root, STATE);
  question(root);
  assert.equal(read(root, STATE), before);
  assert.equal(existsSync(join(root, APPROVAL)), false);
});

for (const [label, published] of [
  ['no `## Spec publicada` section', null],
  ['a section without a claude.ai link', '- TODO publicar'],
  ['the template placeholder', '- <https://claude.ai/…>'],
]) {
  test(`AC-8: spec-question refuses before the page is published (${label})`, () => {
    const { root, doc } = item('feature', { published });
    const before = read(root, STATE);
    const r = wf(root, ['spec-question']);
    assert.equal(r.status, 1);
    assert.equal(r.stdout.trim(), '', 'a refusal prints no question');
    assert.notEqual(r.stderr.trim(), '', 'a refusal explains itself on stderr');
    assert.equal(read(root, STATE), before, 'a refusal changes no state');
    // Control: the same doc with the link is accepted.
    write(root, doc, specDoc());
    question(root);
  });
}

test('AC-8: spec-question refuses while checkExamples has a problem (AC without table and without `Sem tabela`)', () => {
  const { root, doc } = item('feature', { table: false });
  const r = wf(root, ['spec-question']);
  assert.equal(r.status, 1);
  assert.equal(r.stdout.trim(), '');
  assert.notEqual(r.stderr.trim(), '');
  write(root, doc, specDoc());
  question(root);
});

for (const stage of ['tests', 'implementation', 'validation', 'docs']) {
  test(`AC-8: spec-question exists only in the specs stage — refused in ${stage}`, () => {
    const { root } = item('feature');
    question(root); // control: in specs this very item gets its question
    patchState(root, { stage });
    const r = wf(root, ['spec-question']);
    assert.equal(r.status, 1);
    assert.equal(r.stdout.trim(), '');
  });
}

test('AC-8: spec-question is refused for a /hotfix (no spec stage)', () => {
  const { root } = item('feature');
  question(root); // control: a /feature with this doc gets its question
  const hot = makeRepo();
  temps.push(hot);
  const s = wf(hot, ['start', 'x', 'hotfix', 'incident']);
  assert.equal(s.status, 0, s.stderr);
  write(hot, s.json.artifacts.doc, specDoc());
  const r = wf(hot, ['spec-question']);
  assert.equal(r.status, 1);
  assert.equal(r.stdout.trim(), '');
  // Even dragged back to `specs`, a hotfix has no spec to approve.
  patchState(hot, { stage: 'specs' });
  assert.equal(wf(hot, ['spec-question']).status, 1);
});

// --- AC-9 -------------------------------------------------------------------

test('AC-9.a: the exact question answered `Aprovar spec` records { slug, fingerprint, interface, at, session }', () => {
  const { root } = item('feature');
  const q = question(root);
  const r = answer(root, { [q.question]: 'Aprovar spec' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '', 'answer-gate prints nothing');
  const a = approval(root);
  assert.ok(a, `${APPROVAL} must be written`);
  assert.deepEqual(Object.keys(a).sort(), ['at', 'fingerprint', 'interface', 'session', 'slug']);
  assert.equal(a.slug, 'x');
  assert.match(a.fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(a.fingerprint.slice(0, 8), hex8(q.question), 'the fingerprint the user saw in the question');
  assert.equal(typeof a.interface, 'string');
  assert.notEqual(a.interface, '');
  assert.ok(Date.parse(a.at) > 0, `at: ${a.at}`);
  assert.equal(a.session, 's-1');
});

test('AC-9.a: the approval is recorded for a /fix as well, and `interface` follows `## Interface`', () => {
  const { root, doc } = item('fix');
  approve(root);
  const first = approval(root);
  assert.ok(first, `${APPROVAL} must be written`);
  write(root, doc, specDoc({ iface: '- novo: `outraCoisa`' }));
  approve(root);
  const second = approval(root);
  assert.equal(second.fingerprint, first.fingerprint, 'Interface is outside the rows fingerprint');
  assert.notEqual(second.interface, first.interface, 'the Interface hash is recorded on its own');
});

test('AC-9: `session` is recorded for the trail and never compared with the item session', () => {
  const { root } = item('feature');
  const q = question(root);
  answer(root, { [q.question]: q.approve }, { session_id: 'another-session' });
  assert.equal(approval(root)?.session, 'another-session');
});

test('AC-9.b: the answer `Revisar spec` records nothing', () => {
  const { root } = item('feature');
  const q = question(root);
  const r = answer(root, { [q.question]: 'Revisar spec' });
  assert.equal(r.status, 0);
  assert.equal(approval(root), null);
  assertControlRecords(root);
});

test('AC-9.c: a question carrying another fingerprint than the doc has now records nothing', () => {
  const { root, doc } = item('feature');
  const stale = question(root);
  write(root, doc, specDoc({ cell: '99' }));
  const r = answer(root, { [stale.question]: 'Aprovar spec' });
  assert.equal(r.status, 0);
  assert.equal(approval(root), null, 'the approved text is not the spec on disk');
  assertControlRecords(root);
});

test('AC-9.d: a payload with `agent_type` (a subagent asked) records nothing', () => {
  const { root } = item('feature');
  const q = question(root);
  const r = answer(root, { [q.question]: 'Aprovar spec' }, { agent_type: 'implementer' });
  assert.equal(r.status, 0);
  assert.equal(approval(root), null);
  assertControlRecords(root);
});

test('AC-9.e: a `tool_response` without `answers` (or in any other shape) records nothing and exits 0', () => {
  const { root } = item('feature');
  const q = question(root);
  const shapes = [
    { tool_response: {} },
    { tool_response: null },
    { tool_response: 'Aprovar spec' },
    { tool_response: { answers: 'Aprovar spec' } },
    { tool_response: { answers: [q.question, 'Aprovar spec'] } },
    { tool_response: { answers: null } },
  ];
  for (const extra of shapes) {
    const r = answer(root, { [q.question]: 'Aprovar spec' }, extra);
    assert.equal(r.status, 0, `${JSON.stringify(extra)}: ${r.stderr}`);
    assert.equal(approval(root), null, JSON.stringify(extra));
  }
  // Not even valid JSON on stdin: still exit 0, still nothing.
  const raw = hook(root, 'answer-gate.mjs', {});
  assert.equal(raw.status, 0);
  assert.equal(approval(root), null);
  assertControlRecords(root);
});

test('AC-9.f: a question with text added or missing records nothing', () => {
  const { root } = item('feature');
  const q = question(root).question;
  for (const text of [`${q} `, ` ${q}`, `${q} Responda já.`, `Atenção: ${q}`, q.slice(0, -1), q.replace('Aprovar a spec', 'Aprovar spec'), q.toLowerCase()]) {
    const r = answer(root, { [text]: 'Aprovar spec' });
    assert.equal(r.status, 0);
    assert.equal(approval(root), null, `question text: "${text}"`);
  }
  assertControlRecords(root);
});

test('AC-9.g: a free-text answer that contains `Aprovar spec` plus more words records nothing', () => {
  const { root } = item('feature');
  const q = question(root).question;
  for (const label of ['Aprovar spec, mas troque o AC-2', 'Sim: Aprovar spec', 'Aprovar spec ', 'aprovar spec', 'Aprovar spec\nRevisar spec']) {
    const r = answer(root, { [q]: label });
    assert.equal(r.status, 0);
    assert.equal(approval(root), null, `answer: "${label}"`);
  }
  assertControlRecords(root);
});

test('AC-9.h: a call with two questions records when only one is the exact one answered `Aprovar spec`', () => {
  const { root } = item('feature');
  const q = question(root);
  const r = answer(root, { 'Qual caixa de entrada usar?': 'A oficial', [q.question]: 'Aprovar spec' });
  assert.equal(r.status, 0);
  const a = approval(root);
  assert.ok(a, 'each question is judged on its own');
  assert.equal(a.fingerprint.slice(0, 8), hex8(q.question));
});

test('AC-9.h: in a call with two questions, the other question answered `Aprovar spec` does not approve', () => {
  const { root } = item('feature');
  const q = question(root);
  answer(root, { 'Aprovar a spec de y?': 'Aprovar spec', [q.question]: 'Revisar spec' });
  assert.equal(approval(root), null);
  assertControlRecords(root);
});

test('AC-9.i: a new approval overwrites the one recorded for another fingerprint', () => {
  const { root, doc } = item('feature');
  approve(root);
  const first = approval(root);
  assert.ok(first, 'precondition: the first approval is recorded');
  write(root, doc, specDoc({ cell: '99' }));
  const q = approve(root);
  const second = approval(root);
  assert.notEqual(second.fingerprint, first.fingerprint);
  assert.equal(second.fingerprint.slice(0, 8), hex8(q.question));
});

test('AC-9: a refused answer leaves an approval already on disk untouched', () => {
  const { root } = item('feature');
  const q = approve(root);
  const before = read(root, APPROVAL);
  assert.notEqual(before, null, 'precondition: the approval is recorded');
  answer(root, { [q.question]: 'Revisar spec' });
  answer(root, { [`${q.question} `]: 'Aprovar spec' });
  assert.equal(read(root, APPROVAL), before);
});

// --- AC-10 ------------------------------------------------------------------

for (const [label, published] of [
  ['no `## Spec publicada` section', null],
  ['a section without a claude.ai link', '- TODO publicar'],
  ['the template placeholder', '- <https://claude.ai/…>'],
  ['the link sitting under a later heading', `\n## Resumo publicado\n- ${LINK}`],
]) {
  test(`AC-10: stage tests refuses a /feature without a published spec page (${label}), whatever the fourth start argument`, () => {
    for (const fourth of [['auto'], ['pause'], []]) {
      const root = makeRepo();
      temps.push(root);
      const s = wf(root, ['start', 'x', 'feature', ...fourth]);
      assert.equal(s.status, 0, s.stderr);
      write(root, s.json.artifacts.doc, specDoc({ published }));
      const r = wf(root, ['stage', 'tests']);
      assert.equal(r.status, 1, `start ${fourth}`);
      assert.match(r.stderr, /Spec publicada/);
      assert.equal(wf(root, ['get']).json.stage, 'specs', 'the state did not advance behind the refusal');
    }
  });
}

test('AC-10: stage tests refuses a /fix without a published spec page', () => {
  const { root } = item('fix', { published: null });
  const r = wf(root, ['stage', 'tests']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Spec publicada/);
  assert.equal(wf(root, ['get']).json.stage, 'specs');
});

test('AC-10: `--no-spec-page "<motivo>"` no longer waives the page', () => {
  const { root } = item('feature', { published: null });
  const r = wf(root, ['stage', 'tests', '--no-spec-page', 'spec de uma linha']);
  assert.equal(r.status, 1);
  const st = wf(root, ['get']).json;
  assert.equal(st.stage, 'specs');
  assert.equal(st.specPageWaived, undefined, 'no waiver is recorded');
});

test('AC-10: `--no-spec-page "<motivo>"` does not waive the approval either', () => {
  const { root } = item('feature');
  const r = wf(root, ['stage', 'tests', '--no-spec-page', 'spec de uma linha']);
  assert.equal(r.status, 1);
  assert.equal(wf(root, ['get']).json.stage, 'specs');
  approve(root);
  const ok = wf(root, ['stage', 'tests']);
  assert.equal(ok.status, 0, `control: published and approved, the stage opens: ${ok.stderr}`);
});

for (const type of ['feature', 'fix']) {
  test(`AC-10: stage tests of a /${type} refuses with the page published but no spec-approval.json, and opens once approved`, () => {
    const { root } = item(type);
    const r = wf(root, ['stage', 'tests']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /aprova/i, 'the refusal names the missing approval');
    assert.equal(wf(root, ['get']).json.stage, 'specs');
    approve(root);
    const a = approval(root);
    const ok = wf(root, ['stage', 'tests']);
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.json.stage, 'tests');
    // The approval is copied into the state: later checks read it from there.
    assert.deepEqual(state(root).specApproved, { fingerprint: a.fingerprint, interface: a.interface });
  });
}

test('AC-10: stage tests refuses when the approval is of another fingerprint than the doc has now', () => {
  const { root, doc } = item('feature');
  approve(root);
  write(root, doc, specDoc({ cell: '99' }));
  const r = wf(root, ['stage', 'tests']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /aprova/i);
  const st = wf(root, ['get']).json;
  assert.equal(st.stage, 'specs');
  assert.equal(st.specApproved, undefined);
  // Approving the spec as it is now opens the stage.
  approve(root);
  const ok = wf(root, ['stage', 'tests']);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.json.stage, 'tests');
});

test('AC-10: an approval of another slug does not open the stage', () => {
  const { root } = item('feature');
  approve(root);
  const a = approval(root);
  assert.ok(a, 'precondition: the approval is recorded');
  // The file is rewritten here by the fixture (the guard is not in the way of
  // a test): same fingerprint, another item.
  write(root, APPROVAL, JSON.stringify({ ...a, slug: 'outro-item' }));
  const r = wf(root, ['stage', 'tests']);
  assert.equal(r.status, 1);
  assert.equal(wf(root, ['get']).json.stage, 'specs');
});

test('AC-10: a checkbox ticked after the approval does not void it', () => {
  const { root, doc } = item('feature');
  approve(root);
  write(root, doc, specDoc({ box: 'x' }));
  const ok = wf(root, ['stage', 'tests']);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.json.stage, 'tests');
});

// --- AC-11 ------------------------------------------------------------------

// An item already past `specs` whose approved fingerprint is NOT the doc's.
function frozenItem(stage) {
  const { root, doc } = item('feature');
  patchState(root, { stage, specApproved: { fingerprint: '0'.repeat(64), interface: '0'.repeat(64) } });
  return { root, doc };
}

const ADVANCE = {
  tests: ['stage', 'implementation', '--no-red-check', 'fixture'],
  implementation: ['stage', 'validation'],
  validation: ['stage', 'docs'],
};

for (const [stage, args] of Object.entries(ADVANCE)) {
  test(`AC-11: \`wf ${args.slice(0, 2).join(' ')}\` refuses when the spec rows differ from the approved fingerprint`, () => {
    const { root } = frozenItem(stage);
    const r = wf(root, args);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes(FROZEN), `stderr must say "${FROZEN}": ${r.stderr}`);
    assert.equal(wf(root, ['get']).json.stage, stage, 'the stage did not move');
  });
}

test('AC-11: `wf finish` refuses when the spec rows differ from the approved fingerprint', () => {
  const { root } = frozenItem('docs');
  for (const args of [['finish'], ['finish', '--no-summary', 'fixture']]) {
    const r = wf(root, args);
    assert.equal(r.status, 1, args.join(' '));
    assert.ok(r.stderr.includes(FROZEN), `stderr must say "${FROZEN}": ${r.stderr}`);
  }
  assert.equal(wf(root, ['get']).json.item, 'x', 'refusing must not archive');
});

test('AC-11: after a real approval, editing an example cell blocks the next stage; a ticked checkbox or a changed Interface does not trip the freeze', () => {
  const { root, doc } = item('feature');
  approve(root);
  const opened = wf(root, ['stage', 'tests']);
  assert.equal(opened.status, 0, `precondition — stage tests: ${opened.stderr}`);

  write(root, doc, specDoc({ box: 'x', iface: '- novo: `outraCoisa`' }));
  const harmless = wf(root, ['stage', 'implementation', '--no-red-check', 'fixture']);
  assert.ok(!harmless.stderr.includes(FROZEN), `checkbox and Interface are outside the fingerprint: ${harmless.stderr}`);

  patchState(root, { stage: 'tests' }); // whatever the call above did, judge the next one from `tests`
  write(root, doc, specDoc({ cell: '99' }));
  const r = wf(root, ['stage', 'implementation', '--no-red-check', 'fixture']);
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes(FROZEN), r.stderr);
  assert.equal(wf(root, ['get']).json.stage, 'tests');
});

test('AC-11: the freeze reads the approval from the state — deleting spec-approval.json does not lift it', () => {
  const { root, doc } = item('feature');
  approve(root);
  assert.equal(wf(root, ['stage', 'tests']).status, 0, 'precondition — stage tests');
  rmSync(join(root, APPROVAL), { force: true });
  write(root, doc, specDoc({ cell: '99' }));
  const r = wf(root, ['stage', 'implementation', '--no-red-check', 'fixture']);
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes(FROZEN), r.stderr);
});

test('AC-11: a run closed by `bail` is not held by the freeze — bail itself and the finish after it do not cite it', () => {
  const { root } = frozenItem('implementation');
  const b = wf(root, ['bail', 'sem saída']);
  assert.equal(b.status, 0, `wf bail must close the run even with the spec changed: ${b.stderr}`);
  assert.equal(wf(root, ['get']).json.stage, 'docs');
  const f = wf(root, ['finish']);
  assert.ok(!f.stderr.includes(FROZEN), `finish after bail skips the freeze check: ${f.stderr}`);
});
