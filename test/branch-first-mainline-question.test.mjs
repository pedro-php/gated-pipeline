// Fix branch-first-mainline — the mainline waiver is asked by a question in
// the chat and recorded only by the answer hook.
//   AC-2  `wf.mjs mainline-question <slug>` prints {question, approve, reject}
//         only when there is something to waive; a refusal is stderr + exit ≠ 0
//   AC-3  the answer hook records the waiver only from the main agent's exact
//         answer, rebuilt at answer time from the current branch and tree
// Runners over the approved rows (spec-rows/branch-first-mainline.json).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/branch-first-mainline-question.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, wf, git, write, read, hook } from './test-kit.mjs';
import * as stateMod from './state.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const STATE = '.claude/state/current.json';
const WAIVER = '.claude/state/mainline-waiver.json';
const ANSWER_HOOK = 'answer-gate.mjs';
const MY_SLUG = 'meu-item';
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);

function repoOn(cell) {
  const detached = cell === '(HEAD destacado)';
  const root = makeRepo({ 'a.txt': 'a\n' }, { branch: detached || cell === 'development' ? null : cell });
  temps.push(root);
  if (detached) git(root, ['checkout', '-q', '--detach']);
  return root;
}

const wfAs = (root, args, session = 's1') => wf(root, args, { CLAUDE_CODE_SESSION_ID: session, CLAUDE_SESSION_ID: '' });

// "`outro` em tests" → an active item `outro` at stage tests.
function activeItem(root, cell) {
  if (cell === 'nenhum') return;
  const m = String(cell).match(/^`([\w-]+)` em (\w+)$/);
  assert.ok(m, `unreadable active-item cell: ${cell}`);
  write(root, STATE, JSON.stringify({ item: m[1], slug: m[1], type: 'fix', flow: 2, stage: m[2], session: 's1', touched: new Date().toISOString() }) + '\n');
}

function writeWaiver(root, w) {
  write(root, WAIVER, JSON.stringify({ session: 's1', ...w, at: new Date().toISOString() }, null, 2) + '\n');
  return read(root, WAIVER);
}

const waiverOn = (root) => {
  const raw = read(root, WAIVER);
  return raw === null ? null : JSON.parse(raw);
};

function questionFor(slug, branch) {
  assert.equal(typeof stateMod.mainlineQuestionFor, 'function', 'state.mjs exports mainlineQuestionFor(slug, branch)');
  return stateMod.mainlineQuestionFor(slug, branch);
}

// "`question` = `…`, `approve` = `…`" → { question: '…', approve: '…' }.
function pairsOf(cell) {
  const out = {};
  for (const m of String(cell).matchAll(/`(\w+)` = `([^`]*)`/g)) out[m[1]] = m[2];
  assert.ok(Object.keys(out).length > 0, `no \`key\` = \`value\` pair in: ${cell}`);
  return out;
}

// ---------------------------------------------------------------------- AC-2

const AC2 = specRows('branch-first-mainline', 'AC-2');

for (const row of AC2) {
  test(`AC-2.${row.ex}: mainline-question ${row.slug} on ${row['branch atual']} (item ${row['item ativo na árvore']}, waiver ${row['aviso pendente']}) → ${row.esperado}`, () => {
    const branch = row['branch atual'];
    const root = repoOn(branch);
    activeItem(root, row['item ativo na árvore']);
    if (row['aviso pendente'] !== 'nenhum') {
      const m = String(row['aviso pendente']).match(/^\{ ([^,]+), ([^}]+?) \}$/);
      assert.ok(m, `unreadable waiver cell: ${row['aviso pendente']}`);
      writeWaiver(root, { slug: m[1], branch: m[2] });
    }
    const slugArgs = row.slug === '(sem slug)' ? [] : [row.slug];
    const r = wfAs(root, ['mainline-question', ...slugArgs]);
    const esperado = String(row.esperado);

    if (/^recusa/.test(esperado)) {
      assert.notEqual(r.status, 0, `mainline-question must refuse: ${r.stdout}`);
      assert.ok(r.stderr.trim().length > 0, 'the refusal is on stderr');
      assert.equal(r.json, null, `no question is printed: ${r.stdout}`);
      // Control: in this same repo, on development with nothing active, the
      // command asks for MY slug — so the refusal above is the row's, not an
      // unknown command.
      rmSync(join(root, STATE), { force: true });
      if (branch !== 'development') git(root, ['checkout', '-q', 'development']);
      const ok = wfAs(root, ['mainline-question', MY_SLUG]);
      assert.equal(ok.status, 0, `control: mainline-question ${MY_SLUG} on development asks: ${ok.stderr}`);
      assert.deepEqual(ok.json, questionFor(MY_SLUG, 'development'));
      return;
    }
    let expected;
    if (/^`question` = /.test(esperado)) expected = pairsOf(esperado);
    else if (/^imprime a mesma pergunta de (\w)$/.test(esperado)) {
      const twin = AC2.find((x) => x.ex === esperado.match(/de (\w)$/)[1]);
      assert.ok(twin, `AC-2: row ${esperado} not found`);
      expected = pairsOf(twin.esperado);
    } else assert.fail(`AC-2: unknown "esperado": ${esperado}`);

    assert.equal(r.status, 0, `mainline-question must ask: ${r.stderr}`);
    assert.ok(r.json, `JSON on stdout: ${r.stdout}`);
    assert.deepEqual(Object.keys(r.json).sort(), ['approve', 'question', 'reject']);
    for (const [k, v] of Object.entries(expected)) assert.equal(r.json[k], v, `${k}`);
    // The hook rebuilds the question with the same function: they must agree.
    assert.deepEqual(r.json, questionFor(row.slug, branch));
  });
}

// ---------------------------------------------------------------------- AC-3

// The PostToolUse payload of one AskUserQuestion call.
function answer(root, q, label, extra = {}) {
  const questions = [
    {
      question: q.question,
      header: 'Linha principal',
      multiSelect: false,
      options: [
        { label: q.approve, description: 'trabalha direto na linha principal' },
        { label: q.reject, description: 'cria a worktree' },
      ],
    },
  ];
  return hook(root, ANSWER_HOOK, {
    hook_event_name: 'PostToolUse',
    tool_name: 'AskUserQuestion',
    session_id: 's1',
    cwd: root,
    tool_input: { questions },
    tool_response: { questions, answers: { [q.question]: label } },
    ...extra,
  });
}

// The exact question `wf.mjs mainline-question <slug>` prints in `root` now.
function exactQuestion(root, slug) {
  const q = wfAs(root, ['mainline-question', slug]);
  assert.equal(q.status, 0, `mainline-question ${slug}: ${q.stderr}`);
  assert.equal(typeof q.json?.question, 'string', `mainline-question ${slug} prints a question: ${q.stdout}`);
  return q.json;
}

for (const row of specRows('branch-first-mainline', 'AC-3')) {
  test(`AC-3.${row.ex}: answer "${row['pergunta respondida']}" with ${row.resposta} by ${row['quem respondeu']} on ${row['branch na hora']} (item ${row['item ativo']}) → ${row.esperado}`, () => {
    const root = repoOn('development');
    const asked = String(row['pergunta respondida']);
    const forSlug = asked.match(/mainline-question ([\w-]+)/)?.[1] ?? asked.match(/para `([\w-]+)`/)?.[1] ?? MY_SLUG;

    // The question, as the agent got it on development.
    let q;
    if (/^texto de `(\w+)`/.test(asked)) {
      q = questionFor(forSlug, asked.match(/^texto de `(\w+)`/)[1]);
    } else if (/^a exata/.test(asked)) {
      q = exactQuestion(root, forSlug);
      if (/um espaço a mais/.test(asked)) q = { ...q, question: q.question.replace(' ', '  ') };
    } else assert.fail(`AC-3: unknown "pergunta respondida": ${asked}`);
    const before = /com aviso de ([\w-]+) já gravado/.test(asked) ? writeWaiver(root, { slug: asked.match(/com aviso de ([\w-]+) já gravado/)[1], branch: 'development' }) : null;

    // The tree at answer time.
    const branchNow = row['branch na hora'];
    if (branchNow !== 'development') git(root, ['checkout', '-qb', branchNow]);
    activeItem(root, row['item ativo']);

    const who = String(row['quem respondeu']);
    const session = who.match(/sessão (\S+)/)?.[1] ?? 's1';
    const extra = { session_id: session, ...(who === 'subagente' ? { agent_type: 'implementer' } : {}) };
    assert.ok(who === 'subagente' || /^agente principal/.test(who), `AC-3: unknown "quem respondeu": ${who}`);
    const [label] = spans(row.resposta);
    answer(root, q, label, extra);

    const esperado = String(row.esperado);
    if (/^grava \{/.test(esperado)) {
      assert.equal(typeof stateMod.mainlineWaiverPath, 'function', 'state.mjs exports mainlineWaiverPath(root)');
      assert.equal(stateMod.mainlineWaiverPath(root), join(root, WAIVER));
      const w = waiverOn(root);
      assert.ok(w, 'the waiver was recorded');
      const want = Object.fromEntries([...esperado.matchAll(/(\w+): ([^,}\s]+)/g)].map((m) => [m[1], m[2]]));
      assert.deepEqual(Object.keys(w).sort(), Object.keys(want).sort(), 'the waiver holds exactly { slug, branch, session, at }');
      for (const [k, v] of Object.entries(want)) {
        if (v === 'ISO') assert.match(String(w[k]), ISO, k);
        else assert.equal(w[k], v, k);
      }
      return;
    }
    if (/^aviso passa a ser \{ slug: ([\w-]+)/.test(esperado)) {
      const w = waiverOn(root);
      assert.ok(w, 'a waiver is there');
      assert.notEqual(read(root, WAIVER), before, 'the new approval overwrote the old waiver');
      assert.equal(w.slug, esperado.match(/slug: ([\w-]+)/)[1]);
      assert.equal(w.branch, branchNow);
      assert.equal(w.session, session);
      return;
    }
    assert.equal(esperado, 'nada gravado', `AC-3: unknown "esperado": ${esperado}`);
    assert.equal(existsSync(join(root, WAIVER)), false, 'nothing recorded');

    // Control: in this same repo, the main agent's exact answer to the exact
    // question, with nothing active and on development, does record — so the
    // row's "nothing" is the row's difference, not a dead hook.
    rmSync(join(root, STATE), { force: true });
    if (branchNow !== 'development') git(root, ['checkout', '-q', 'development']);
    const exact = exactQuestion(root, MY_SLUG);
    answer(root, exact, exact.approve, { session_id: 's1' });
    assert.equal(waiverOn(root)?.slug, MY_SLUG, 'control: the exact approval records');
  });
}
