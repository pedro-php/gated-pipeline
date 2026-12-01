// Feature pipeline-exemplos-autonomia, round 1 addendum — AC-15.e / AC-15.f:
// the merge question is asked AFTER `wf.mjs finish`, when the item's state is
// already archived. Its verdict must be the one of the published page: the
// page decision is computed from the newest archived state, never from "no
// active item".
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/merge-after-finish.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, write, git, commitAll, wf, hook } from './test-kit.mjs';
import { readApproval } from './merge-approved.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const BRANCH = 'fix/b';
const DOC = 'docs/fixes/2026-01-01-x.md';

// A doc whose page decides plain MERGE: a test names AC-1 and the gate passed.
const ITEM_DOC = `# Fix: x

## Especificações
- [x] **AC-1** — a página cita a base certa · **Sem tabela:** texto de página · **Falha:** base errada

## Validação
- Escopo: specific · **Nível do gate: reduced** — só hook
- Resultado: PASS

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

## Resumo publicado
- https://claude.ai/public/artifacts/fixture-resumo
`;

// Main checkout on `development` plus the item's worktree on fix/b, with a
// live item at `stage` (an item from before flow 2: no spec approval to carry).
function itemRepo(stage) {
  const root = makeRepo({ 'a.txt': 'a\n' });
  temps.push(root);
  git(root, ['checkout', '-q', 'development']);
  const wt = join(root, '.claude/worktrees/item');
  git(root, ['worktree', 'add', '-q', '-b', BRANCH, wt]);
  write(wt, 'a.txt', 'item change\n');
  write(wt, DOC, ITEM_DOC);
  write(wt, 'tools/a.test.mjs', "test('AC-1: cita a base', () => {});\n");
  commitAll(wt, 'item change');
  const state = { item: 'x', slug: 'x', type: 'fix', stage, created: '2026-01-01', touched: new Date().toISOString(), artifacts: { doc: DOC } };
  write(wt, '.claude/state/current.json', JSON.stringify(state, null, 2) + '\n');
  return { root, wt, sha: git(root, ['rev-parse', `refs/heads/${BRANCH}`]) };
}

const ask = (wt) => {
  const q = wf(wt, ['merge-question']);
  assert.equal(q.status, 0, q.stderr);
  return q.json;
};

function finish(wt) {
  const done = wf(wt, ['finish']);
  assert.equal(done.status, 0, `wf finish: ${done.stderr}`);
  assert.ok(!existsSync(join(wt, '.claude/state/current.json')), 'fixture: finish archived the state');
}

test('AC-15.e: merge-question after the `finish` of an item whose page decided MERGE says `Página: MERGE`', () => {
  const { wt, sha } = itemRepo('docs');
  const before = ask(wt);
  assert.equal(before.question, `Mergear ${BRANCH} @ ${sha.slice(0, 8)} em development? Página: MERGE`, 'fixture: the page decides MERGE while the item is live');
  finish(wt);
  const q = ask(wt);
  assert.equal(q.question, before.question, 'the verdict after finish is the one of the published page');
  assert.equal(q.approve, 'Mergear');
});

test('AC-15.e: the question asked after `finish` from the main checkout, by branch name, carries the same verdict', () => {
  const { root, wt, sha } = itemRepo('docs');
  finish(wt);
  const q = wf(root, ['merge-question', BRANCH]);
  assert.equal(q.status, 0, q.stderr);
  assert.equal(q.json.question, `Mergear ${BRANCH} @ ${sha.slice(0, 8)} em development? Página: MERGE`);
});

test('AC-15.f: merge-question after `bail` + `finish` says `Página: NÃO MERGEAR` and offers `Mergear mesmo assim`', () => {
  const { wt, sha } = itemRepo('implementation');
  const bailed = wf(wt, ['bail', 'sem saída']);
  assert.equal(bailed.status, 0, `wf bail: ${bailed.stderr}`);
  const before = ask(wt);
  assert.equal(before.question, `Mergear ${BRANCH} @ ${sha.slice(0, 8)} em development? Página: NÃO MERGEAR`, 'fixture: a bailed run decides NÃO MERGEAR while live');
  finish(wt);
  const q = ask(wt);
  assert.equal(q.question, before.question, 'the bail survives the archive');
  assert.equal(q.approve, 'Mergear mesmo assim');
});

test('AC-15.f: after `bail` + `finish`, `Mergear` records nothing and `Mergear mesmo assim` records the override', () => {
  const { root, wt, sha } = itemRepo('implementation');
  assert.equal(wf(wt, ['bail', 'sem saída']).status, 0);
  finish(wt);
  const q = ask(wt);
  const answer = (label) =>
    hook(wt, 'answer-gate.mjs', {
      hook_event_name: 'PostToolUse',
      tool_name: 'AskUserQuestion',
      session_id: 's-1',
      cwd: wt,
      tool_input: { questions: [{ question: q.question }] },
      tool_response: { answers: { [q.question]: label } },
    });
  answer('Mergear');
  assert.equal(readApproval(root, BRANCH), null, '`Mergear` is not the approve label of NÃO MERGEAR');
  answer('Mergear mesmo assim');
  const a = readApproval(root, BRANCH);
  assert.equal(a?.sha, sha);
  assert.equal(a?.decision, 'NÃO MERGEAR');
  assert.ok(a?.override, 'the approval carries the override');
});
