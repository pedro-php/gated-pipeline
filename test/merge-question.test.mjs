// Feature pipeline-exemplos-autonomia — the merge is approved by a question in
// the chat: `wf.mjs merge-question` builds it (AC-15), the `answer-gate.mjs`
// PostToolUse hook records the answer in the main checkout (AC-16) and
// `merge-approved.mjs` merges from that record (AC-18).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/merge-question.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { makeRepo, hook, write, git, commitAll, wf } from './test-kit.mjs';
import { readApproval, approvalPath } from './merge-approved.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const BRANCH = 'fix/b';
const REJECT = 'Não mergear';
const OVERRIDE = 'aprovado na pergunta apesar de NÃO MERGEAR';
const DOC = 'docs/fixes/2026-01-01-x.md';

// The item doc the page decision is computed from. With a test naming AC-1
// and a PASS gate it decides plain MERGE; `result` moves the verdict.
const itemDoc = (result) => `# Fix: x

## Especificações
- [x] **AC-1** — a página cita a base certa · **Sem tabela:** texto de página · **Falha:** base errada

## Validação
- Escopo: specific · **Nível do gate: reduced** — só hook
- Resultado: ${result}

### Rodadas do portão

| rodada | achado | lente | categoria | teste RED | resultado |
|---|---|---|---|---|---|

## Testes alterados entre rodadas
- _(nenhum)_

## Mutantes equivalentes
- _(nenhum)_

## Em resumo
A página cita a base certa.

## O que mudou
- a base é a branch

## Achados e próximos passos
- nenhum achado; próximo passo: publicar a página

## Pré-mortem
- tag velha → base errada

## Reversão
- **Sinal:** página com base errada
- **Limiar:** uma ocorrência

## Não testado
- _(nenhum)_

## Decisões
- ref por refs/heads — tag homônima — nenhuma

## Resultado e próximos passos
- **Cobertura e2e:** NÃO ganhou — mudança de pipeline
`;

const RESULT = {
  MERGE: 'PASS',
  'MERGE COM CONDIÇÕES': 'ROUND CAP REACHED (rodada 3 FAIL)',
  'NÃO MERGEAR': 'FAIL',
};

// Main checkout on `development` plus the item's own worktree on fix/b, whose
// page decides `verdict`. `indisponível`: the branch exists but has no
// worktree, so no page can be computed for it. Every fixture asserts the
// verdict it was built for with the collector merge-approved already uses.
async function itemRepo(verdict) {
  const root = makeRepo({ 'a.txt': 'a\n' });
  temps.push(root);
  git(root, ['checkout', '-q', 'development']);
  let wt = null;
  if (verdict === 'indisponível') {
    git(root, ['checkout', '-q', '-b', BRANCH]);
    write(root, 'a.txt', 'item change\n');
    commitAll(root, 'item change');
    git(root, ['checkout', '-q', 'development']);
  } else {
    wt = join(root, '.claude/worktrees/item');
    git(root, ['worktree', 'add', '-q', '-b', BRANCH, wt]);
    write(wt, 'a.txt', 'item change\n');
    write(wt, DOC, itemDoc(RESULT[verdict]));
    write(wt, 'tools/a.test.mjs', "test('AC-1: cita a base', () => {});\n");
    commitAll(wt, 'item change');
    write(wt, '.claude/state/current.json', JSON.stringify({ item: 'x', slug: 'x', type: 'fix', stage: 'docs', created: '2026-01-01', artifacts: { doc: DOC } }));
  }
  const mod = await import(join(root, '.claude/hooks/merge-approved.mjs'));
  const computed = mod.pageDecision(root, BRANCH);
  assert.equal(computed ?? 'indisponível', verdict, 'fixture: the page decision this test is about');
  return { root, wt, sha: head(root), mergeApproved: mod.mergeApproved };
}

const head = (root, branch = BRANCH) => git(root, ['rev-parse', `refs/heads/${branch}`]);
const questionText = (sha, verdict, branch = BRANCH) => `Mergear ${branch} @ ${sha.slice(0, 8)} em development? Página: ${verdict}`;

// Every approval file the main checkout holds.
function approvals(root) {
  const dir = dirname(approvalPath(root, 'probe'));
  return existsSync(dir) ? readdirSync(dir) : [];
}

// The PostToolUse payload of one AskUserQuestion call, sent from `cwd`.
function answer(cwd, answers, extra = {}) {
  const questions = Object.keys(answers).map((q) => ({
    question: q,
    header: 'Merge',
    multiSelect: false,
    options: [{ label: 'Mergear', description: 'mergeia em development' }, { label: REJECT, description: 'não mergeia' }],
  }));
  return hook(cwd, 'answer-gate.mjs', {
    hook_event_name: 'PostToolUse',
    tool_name: 'AskUserQuestion',
    session_id: 's-1',
    cwd,
    tool_input: { questions },
    tool_response: { questions, answers },
    ...extra,
  });
}

// Control for every "does not record" row: in this same repo, the exact
// question (HEAD and verdict as they are now) answered with the approve label
// of that verdict DOES record.
function assertControlRecords(root, cwd, verdict) {
  const label = verdict === 'MERGE' || verdict === 'MERGE COM CONDIÇÕES' ? 'Mergear' : 'Mergear mesmo assim';
  answer(cwd, { [questionText(head(root), verdict)]: label });
  const a = readApproval(root, BRANCH);
  assert.ok(a, `control: the exact question answered \`${label}\` records the approval`);
  assert.equal(a.sha, head(root));
}

// --- AC-15 ------------------------------------------------------------------

for (const [ex, verdict, approve] of [
  ['a', 'MERGE', 'Mergear'],
  ['b', 'MERGE COM CONDIÇÕES', 'Mergear'],
  ['c', 'NÃO MERGEAR', 'Mergear mesmo assim'],
]) {
  test(`AC-15.${ex}: page verdict ${verdict} → approve \`${approve}\`, and the question names branch, sha8 and that verdict`, async () => {
    const { wt, sha } = await itemRepo(verdict);
    const q = wf(wt, ['merge-question']);
    assert.equal(q.status, 0, q.stderr);
    assert.equal(q.stdout.trim().split('\n').length, 1, `one JSON line: ${q.stdout}`);
    assert.deepEqual(Object.keys(q.json).sort(), ['approve', 'question', 'reject']);
    assert.equal(q.json.question, `Mergear fix/b @ ${sha.slice(0, 8)} em development? Página: ${verdict}`);
    assert.equal(q.json.approve, approve);
    assert.equal(q.json.reject, 'Não mergear');
  });
}

test('AC-15.d: page verdict indisponível → approve `Mergear mesmo assim`, Página: indisponível', async () => {
  const { root, sha } = await itemRepo('indisponível');
  const q = wf(root, ['merge-question', BRANCH]);
  assert.equal(q.status, 0, q.stderr);
  assert.equal(q.json.question, `Mergear fix/b @ ${sha.slice(0, 8)} em development? Página: indisponível`);
  assert.equal(q.json.approve, 'Mergear mesmo assim');
  assert.equal(q.json.reject, 'Não mergear');
});

test('AC-15: without an argument the branch is the one of the tree in the cwd; the explicit form from the main checkout prints the same question', async () => {
  const { root, wt } = await itemRepo('MERGE COM CONDIÇÕES');
  const bare = wf(wt, ['merge-question']);
  const explicit = wf(root, ['merge-question', BRANCH]);
  assert.equal(bare.status, 0, bare.stderr);
  assert.equal(explicit.status, 0, explicit.stderr);
  assert.deepEqual(bare.json, explicit.json);
  assert.match(bare.json.question, /^Mergear fix\/b @ [0-9a-f]{8} em development\? Página: MERGE COM CONDIÇÕES$/);
});

test('AC-15: merge-question only prints — it records no approval', async () => {
  const { root, wt } = await itemRepo('MERGE');
  assert.equal(wf(wt, ['merge-question']).status, 0);
  assert.deepEqual(approvals(root), []);
});

test('AC-15: the sha8 is the BRANCH head, not a same-named tag one commit behind', async () => {
  const { root, wt } = await itemRepo('MERGE COM CONDIÇÕES');
  git(root, ['tag', BRANCH, `refs/heads/${BRANCH}~1`]);
  const q = wf(wt, ['merge-question']);
  assert.equal(q.status, 0, q.stderr);
  assert.ok(q.json.question.startsWith(`Mergear fix/b @ ${head(root).slice(0, 8)} em development?`), q.json.question);
});

test('AC-15: bare merge-question on development is refused', async () => {
  const { root } = await itemRepo('MERGE COM CONDIÇÕES');
  assert.equal(wf(root, ['merge-question', BRANCH]).status, 0, 'control: the explicit form works from this checkout');
  const r = wf(root, ['merge-question']);
  assert.equal(r.status, 1);
  assert.equal(r.stdout.trim(), '', 'a refusal prints no question');
  assert.notEqual(r.stderr.trim(), '');
  // A tag named `development` does not turn the branch into something else.
  git(root, ['tag', 'development']);
  assert.equal(wf(root, ['merge-question']).status, 1);
});

// A second worktree whose HEAD is `ref` (a branch name) or detached (`null`).
async function withOtherWorktree(ref) {
  const fx = await itemRepo('MERGE COM CONDIÇÕES');
  const other = join(fx.root, '.claude/worktrees/other');
  if (ref === null) git(fx.root, ['worktree', 'add', '-q', '--detach', other, 'development']);
  else {
    git(fx.root, ['branch', ref, 'development']);
    git(fx.root, ['worktree', 'add', '-q', other, ref]);
  }
  return { ...fx, other };
}

test('AC-15: bare merge-question in a tree on main is refused', async () => {
  const { other } = await withOtherWorktree('main');
  assert.equal(wf(other, ['merge-question', BRANCH]).status, 0, 'control: the explicit form works from this tree');
  const r = wf(other, ['merge-question']);
  assert.equal(r.status, 1);
  assert.equal(r.stdout.trim(), '');
});

test('AC-15: bare merge-question with a detached HEAD is refused', async () => {
  const { other } = await withOtherWorktree(null);
  assert.equal(wf(other, ['merge-question', BRANCH]).status, 0, 'control: the explicit form works from this tree');
  const r = wf(other, ['merge-question']);
  assert.equal(r.status, 1);
  assert.equal(r.stdout.trim(), '');
});

for (const target of ['development', 'main']) {
  test(`AC-15: merge-question ${target} (explicit) is refused — ${target} is never the branch being merged`, async () => {
    const { root } = await withOtherWorktree('main');
    assert.equal(wf(root, ['merge-question', BRANCH]).status, 0, 'control: an item branch gets its question');
    const r = wf(root, ['merge-question', target]);
    assert.equal(r.status, 1);
    assert.equal(r.stdout.trim(), '');
  });
}

// --- AC-16 ------------------------------------------------------------------

test('AC-16.a: `Mergear` with verdict MERGE COM CONDIÇÕES records { branch, sha, decision, override: null, at, via: "question" } in the main checkout', async () => {
  const { root, wt, sha } = await itemRepo('MERGE COM CONDIÇÕES');
  const r = answer(wt, { [questionText(sha, 'MERGE COM CONDIÇÕES')]: 'Mergear' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '', 'answer-gate prints nothing');
  const a = readApproval(root, BRANCH);
  assert.ok(a, 'the approval must be recorded in the main checkout');
  assert.deepEqual(Object.keys(a).sort(), ['at', 'branch', 'decision', 'override', 'sha', 'via']);
  assert.equal(a.branch, BRANCH);
  assert.equal(a.sha, sha, 'the full HEAD of refs/heads/fix/b');
  assert.equal(a.decision, 'MERGE COM CONDIÇÕES');
  assert.equal(a.override, null);
  assert.equal(a.via, 'question');
  assert.ok(Date.parse(a.at) > 0, `at: ${a.at}`);
  assert.deepEqual(approvals(root), [approvalPath(root, BRANCH).split('/').pop()]);
  assert.equal(existsSync(join(wt, '.claude/state/approvals')), false, 'nothing is written in the item worktree');
});

test('AC-16.a: `Mergear` with verdict MERGE records the approval too, and the question may be asked from the main checkout', async () => {
  const { root, sha } = await itemRepo('MERGE');
  answer(root, { [questionText(sha, 'MERGE')]: 'Mergear' });
  const a = readApproval(root, BRANCH);
  assert.ok(a, 'the approval must be recorded');
  assert.equal(a.decision, 'MERGE');
  assert.equal(a.override, null);
  assert.equal(a.via, 'question');
});

test('AC-16.b: `Mergear mesmo assim` with verdict NÃO MERGEAR records the approval with the override text', async () => {
  const { root, wt, sha } = await itemRepo('NÃO MERGEAR');
  const r = answer(wt, { [questionText(sha, 'NÃO MERGEAR')]: 'Mergear mesmo assim' });
  assert.equal(r.status, 0, r.stderr);
  const a = readApproval(root, BRANCH);
  assert.ok(a, 'the approval must be recorded');
  assert.equal(a.override, 'aprovado na pergunta apesar de NÃO MERGEAR');
  assert.equal(a.decision, 'NÃO MERGEAR');
  assert.equal(a.sha, sha);
  assert.equal(a.via, 'question');
});

test('AC-16: with the page unavailable, `Mergear mesmo assim` to the `indisponível` question records an approval that carries an override', async () => {
  const { root, sha } = await itemRepo('indisponível');
  answer(root, { [questionText(sha, 'indisponível')]: 'Mergear mesmo assim' });
  const a = readApproval(root, BRANCH);
  assert.ok(a, 'the approval must be recorded');
  assert.equal(a.sha, sha);
  assert.equal(typeof a.override, 'string', 'no allowing verdict was seen: the approval is an override');
  assert.notEqual(a.override, '');
  assert.equal(a.via, 'question');
});

test('AC-16.c: the answer `Não mergear` records nothing', async () => {
  const { root, wt, sha } = await itemRepo('MERGE COM CONDIÇÕES');
  const r = answer(wt, { [questionText(sha, 'MERGE COM CONDIÇÕES')]: 'Não mergear' });
  assert.equal(r.status, 0);
  assert.deepEqual(approvals(root), []);
  assertControlRecords(root, wt, 'MERGE COM CONDIÇÕES');
});

test('AC-16.d: a question whose sha8 is not the current HEAD of the branch records nothing', async () => {
  const { root, wt, sha } = await itemRepo('MERGE COM CONDIÇÕES');
  write(wt, 'a.txt', 'one more commit the user did not see\n');
  commitAll(wt, 'later');
  assert.notEqual(head(root), sha, 'precondition: the branch moved');
  const r = answer(wt, { [questionText(sha, 'MERGE COM CONDIÇÕES')]: 'Mergear' });
  assert.equal(r.status, 0);
  assert.deepEqual(approvals(root), []);
  assertControlRecords(root, wt, 'MERGE COM CONDIÇÕES');
});

test('AC-16.d: with a same-named tag one commit behind, only the BRANCH head sha8 is accepted and recorded', async () => {
  const { root, wt, sha } = await itemRepo('MERGE COM CONDIÇÕES');
  git(root, ['tag', BRANCH, `refs/heads/${BRANCH}~1`]);
  const tagSha = git(root, ['rev-parse', `refs/tags/${BRANCH}^{commit}`]);
  answer(wt, { [questionText(tagSha, 'MERGE COM CONDIÇÕES')]: 'Mergear' });
  assert.deepEqual(approvals(root), [], 'the tag commit is not what the user approves');
  answer(wt, { [questionText(sha, 'MERGE COM CONDIÇÕES')]: 'Mergear' });
  assert.equal(readApproval(root, BRANCH)?.sha, sha);
});

test('AC-16.e: a question whose verdict is not the one computed now records nothing', async () => {
  const { root, wt, sha } = await itemRepo('MERGE COM CONDIÇÕES');
  for (const [claimed, label] of [['MERGE', 'Mergear'], ['NÃO MERGEAR', 'Mergear mesmo assim'], ['indisponível', 'Mergear mesmo assim']]) {
    const r = answer(wt, { [questionText(sha, claimed)]: label });
    assert.equal(r.status, 0);
    assert.deepEqual(approvals(root), [], `question claiming "${claimed}"`);
  }
  assertControlRecords(root, wt, 'MERGE COM CONDIÇÕES');
});

test('AC-16.e: the verdict is recomputed at answer time — a page that turned NÃO MERGEAR after the question voids a `Mergear`', async () => {
  const { root, wt, sha } = await itemRepo('MERGE COM CONDIÇÕES');
  const asked = questionText(sha, 'MERGE COM CONDIÇÕES');
  // The doc changes in the working tree (HEAD stays): the gate now reads FAIL.
  write(wt, DOC, itemDoc(RESULT['NÃO MERGEAR']));
  answer(wt, { [asked]: 'Mergear' });
  assert.deepEqual(approvals(root), []);
  assertControlRecords(root, wt, 'NÃO MERGEAR');
});

test('AC-16.f: `Mergear` with verdict NÃO MERGEAR records nothing — only `Mergear mesmo assim` approves it', async () => {
  const { root, wt, sha } = await itemRepo('NÃO MERGEAR');
  const r = answer(wt, { [questionText(sha, 'NÃO MERGEAR')]: 'Mergear' });
  assert.equal(r.status, 0);
  assert.deepEqual(approvals(root), []);
  assertControlRecords(root, wt, 'NÃO MERGEAR');
});

test('AC-16: `Mergear mesmo assim` is not the approve label of an allowing verdict — it records nothing', async () => {
  const { root, wt, sha } = await itemRepo('MERGE COM CONDIÇÕES');
  answer(wt, { [questionText(sha, 'MERGE COM CONDIÇÕES')]: 'Mergear mesmo assim' });
  assert.deepEqual(approvals(root), []);
  assertControlRecords(root, wt, 'MERGE COM CONDIÇÕES');
});

test('AC-16.g: a payload with `agent_type` (a subagent asked) records nothing', async () => {
  const { root, wt, sha } = await itemRepo('MERGE COM CONDIÇÕES');
  const r = answer(wt, { [questionText(sha, 'MERGE COM CONDIÇÕES')]: 'Mergear' }, { agent_type: 'implementer' });
  assert.equal(r.status, 0);
  assert.deepEqual(approvals(root), []);
  assertControlRecords(root, wt, 'MERGE COM CONDIÇÕES');
});

test('AC-16: a question with text added or missing, or a free-text answer around the label, records nothing', async () => {
  const { root, wt, sha } = await itemRepo('MERGE COM CONDIÇÕES');
  const q = questionText(sha, 'MERGE COM CONDIÇÕES');
  for (const text of [`${q} `, `${q}.`, `Confirma? ${q}`, q.replace(' em development', ''), q.replace(sha.slice(0, 8), sha.slice(0, 7)), q.replace(sha.slice(0, 8), sha)]) {
    answer(wt, { [text]: 'Mergear' });
    assert.deepEqual(approvals(root), [], `question text: "${text}"`);
  }
  for (const label of ['Mergear, pode ir', 'Sim, Mergear', 'mergear', 'Mergear ']) {
    answer(wt, { [q]: label });
    assert.deepEqual(approvals(root), [], `answer: "${label}"`);
  }
  assertControlRecords(root, wt, 'MERGE COM CONDIÇÕES');
});

test('AC-16: a question naming development, main or an unknown branch records nothing', async () => {
  const { root, wt, sha } = await itemRepo('MERGE COM CONDIÇÕES');
  const dev = head(root, 'development');
  for (const q of [
    questionText(dev, 'MERGE', 'development'),
    questionText(dev, 'indisponível', 'development'),
    questionText(sha, 'MERGE COM CONDIÇÕES', 'fix/nope'),
    questionText(sha, 'indisponível', 'fix/nope'),
  ]) {
    for (const label of ['Mergear', 'Mergear mesmo assim']) answer(wt, { [q]: label });
  }
  assert.deepEqual(approvals(root), []);
  assertControlRecords(root, wt, 'MERGE COM CONDIÇÕES');
});

test('AC-16: a new approval overwrites the one recorded for an older HEAD', async () => {
  const { root, wt, sha } = await itemRepo('MERGE COM CONDIÇÕES');
  answer(wt, { [questionText(sha, 'MERGE COM CONDIÇÕES')]: 'Mergear' });
  assert.equal(readApproval(root, BRANCH)?.sha, sha, 'precondition: the first approval is recorded');
  write(wt, 'a.txt', 'second review\n');
  commitAll(wt, 'later');
  const now = head(root);
  answer(wt, { [questionText(now, 'MERGE COM CONDIÇÕES')]: 'Mergear' });
  assert.equal(readApproval(root, BRANCH).sha, now);
});

// --- AC-18 ------------------------------------------------------------------

const isAncestor = (root, a, b) => {
  try {
    git(root, ['merge-base', '--is-ancestor', a, b]);
    return true;
  } catch {
    return false;
  }
};
const noChecks = () => ({ status: 0 });

test('AC-18: an approval recorded by the merge question merges the branch into development', async () => {
  const { root, wt, sha, mergeApproved } = await itemRepo('MERGE COM CONDIÇÕES');
  answer(wt, { [questionText(sha, 'MERGE COM CONDIÇÕES')]: 'Mergear' });
  const r = mergeApproved({ root, branch: BRANCH, decision: 'MERGE COM CONDIÇÕES', runCheck: noChecks });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.sha, sha);
  assert.equal(isAncestor(root, `refs/heads/${BRANCH}`, 'refs/heads/development'), true);
});

test('AC-18: a `Mergear mesmo assim` recorded by the question merges a NÃO MERGEAR page as an override', async () => {
  const { root, wt, sha, mergeApproved } = await itemRepo('NÃO MERGEAR');
  answer(wt, { [questionText(sha, 'NÃO MERGEAR')]: 'Mergear mesmo assim' });
  const r = mergeApproved({ root, branch: BRANCH, decision: 'NÃO MERGEAR', runCheck: noChecks });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.override, OVERRIDE);
  assert.equal(isAncestor(root, `refs/heads/${BRANCH}`, 'refs/heads/development'), true);
});

test('AC-18: the branch moving after the question voids the approval, and the refusal asks for the merge question', async () => {
  const { root, wt, sha, mergeApproved } = await itemRepo('MERGE COM CONDIÇÕES');
  answer(wt, { [questionText(sha, 'MERGE COM CONDIÇÕES')]: 'Mergear' });
  write(wt, 'a.txt', 'later\n');
  commitAll(wt, 'later');
  const r = mergeApproved({ root, branch: BRANCH, decision: 'MERGE COM CONDIÇÕES', runCheck: noChecks });
  assert.equal(r.ok, false);
  assert.ok(r.reason.includes(sha.slice(0, 8)), r.reason);
  assert.ok(r.reason.includes('a pergunta de merge'), r.reason);
  assert.doesNotMatch(r.reason, /\/approve/);
  assert.equal(isAncestor(root, `refs/heads/${BRANCH}`, 'refs/heads/development'), false);
});

// An approval written the old way (by `/approve`, no `via` field).
function legacyApproval(root, over = {}) {
  write(
    root,
    '.claude/state/approvals/fix__b.json',
    JSON.stringify({ branch: BRANCH, sha: head(root), override: null, decision: 'MERGE COM CONDIÇÕES', at: new Date().toISOString(), ...over }),
  );
}

test('AC-18: an old approval without `via` still merges', async () => {
  const { root, mergeApproved } = await itemRepo('MERGE COM CONDIÇÕES');
  legacyApproval(root);
  const r = mergeApproved({ root, branch: BRANCH, decision: 'MERGE COM CONDIÇÕES', runCheck: noChecks });
  assert.equal(r.ok, true, r.reason);
  assert.equal(isAncestor(root, `refs/heads/${BRANCH}`, 'refs/heads/development'), true);
});

test('AC-18: an old approval without `via` and with an override still merges a NÃO MERGEAR page', async () => {
  const { root, mergeApproved } = await itemRepo('NÃO MERGEAR');
  legacyApproval(root, { override: 'hotfix em produção', decision: 'NÃO MERGEAR' });
  const r = mergeApproved({ root, branch: BRANCH, decision: 'NÃO MERGEAR', runCheck: noChecks });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.override, 'hotfix em produção');
});

test('AC-18: without an approval the refusal asks for the merge question, never for /approve', async () => {
  const { root, mergeApproved } = await itemRepo('MERGE COM CONDIÇÕES');
  const r = mergeApproved({ root, branch: BRANCH, decision: 'MERGE COM CONDIÇÕES', runCheck: noChecks });
  assert.equal(r.ok, false);
  assert.ok(r.reason.includes('a pergunta de merge'), r.reason);
  assert.doesNotMatch(r.reason, /\/approve/);
});

test('AC-18: a page that decided NÃO MERGEAR with no override refuses, asking for the merge question', async () => {
  const { root, mergeApproved } = await itemRepo('NÃO MERGEAR');
  legacyApproval(root, { decision: 'NÃO MERGEAR' });
  const r = mergeApproved({ root, branch: BRANCH, decision: 'NÃO MERGEAR', runCheck: noChecks });
  assert.equal(r.ok, false);
  assert.ok(r.reason.includes('NÃO MERGEAR'), r.reason);
  assert.ok(r.reason.includes('a pergunta de merge'), r.reason);
  assert.doesNotMatch(r.reason, /\/approve/);
  assert.equal(isAncestor(root, `refs/heads/${BRANCH}`, 'refs/heads/development'), false);
});

test('AC-18: an unavailable page decision with no override refuses, asking for the merge question', async () => {
  const { root, mergeApproved } = await itemRepo('indisponível');
  legacyApproval(root, { decision: undefined });
  const r = mergeApproved({ root, branch: BRANCH, decision: null, runCheck: noChecks });
  assert.equal(r.ok, false);
  assert.match(r.reason, /indispon/i);
  assert.ok(r.reason.includes('a pergunta de merge'), r.reason);
  assert.doesNotMatch(r.reason, /\/approve/);
});

test('AC-18: the merge-approved CLI, run from the main checkout, merges from a question approval', async () => {
  const { root, wt, sha } = await itemRepo('MERGE COM CONDIÇÕES');
  answer(wt, { [questionText(sha, 'MERGE COM CONDIÇÕES')]: 'Mergear' });
  const cli = spawnSync('node', [join(root, '.claude/hooks/merge-approved.mjs'), BRANCH], { cwd: root, encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  assert.equal(isAncestor(root, `refs/heads/${BRANCH}`, 'refs/heads/development'), true);
});
