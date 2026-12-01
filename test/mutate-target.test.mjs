// What is left of the targeted-hunt suite after pipeline-essencial AC-1.g:
// the directed hunt (`gate-mutate.mjs --target`), its agent and the hunt
// record on the page are gone. The text pins (no `--target` in gate-mutate.mjs
// nor in the skills) live in gate-mutate-exact-wait.test.mjs; this file pins
// the page side — an item with a sampled mutation run shows the sample's
// estimate alone, with no directed-hunt segment.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/mutate-target.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mutationRepo, write, mutantAt } from './test-kit.mjs';
import { scrubEnv, killAll, join, mkdirSync } from './heavy-kit.mjs';
import { SAMPLE_FILE } from './gate-mutate.mjs';
import { collectFacts } from './summary-facts.mjs';
import { renderPage, visibleText } from './summary-page.mjs';

scrubEnv();
delete process.env.GATE_MUTATE_SAMPLE;
const temps = [];
after(async () => {
  await killAll();
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PLAIN = 'server/src/plain.ts';
const body = (n) => Array.from({ length: n }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n';

const DOC = 'docs/fixes/2026-01-01-x.md';
const ITEM_DOC = `# Fix: x

## Especificações
- [x] **AC-1** — a estimativa aparece na página · **Sem tabela:** texto de página · **Falha:** some

## Validação
- Escopo: specific · **Nível do gate: reduced** — só hook
- Resultado: PASS

### Rodadas do portão

| rodada | achado | lente | categoria | teste RED | resultado |
|---|---|---|---|---|---|

## Mutantes equivalentes
- _(nenhum)_

## Em resumo
A estimativa aparece na página.

## O que mudou
- a página mostra a estimativa da amostra

## Achados e próximos passos
- nenhum achado; próximo passo: publicar

## Pré-mortem
- amostra pequena → estimativa larga

## Reversão
- **Sinal:** estimativa inflada
- **Limiar:** uma ocorrência

## Não testado
- _(nenhum)_

## Decisões
- só a amostra entra na estimativa — nenhuma

## Resultado e próximos passos
- **Cobertura e2e:** NÃO ganhou — mudança de pipeline
`;
const SAMPLE = { tree: 't1', pkg: 'server', population: 2000, sampled: 500, lines: [], mutants: 1000, killed: 880, score: 88, margin: 2 };
const ESTIMATE = '5 mutante(s) vivo(s) na amostra fora de caminho de risco — estimativa de ~20 no total (amostra de 500 de 2000 linhas, nota 88.0% ±2.0) em server';

// An item whose sampled report holds 5 survivors (lines 1–5) of plain.ts.
function pageItem() {
  const root = mutationRepo({ [PLAIN]: 'export {};\n' });
  temps.push(root);
  mkdirSync(join(root, 'docs', 'templates'), { recursive: true });
  copyFileSync(join(REPO, 'docs', 'templates', 'artifact-pagina.html'), join(root, 'docs', 'templates', 'artifact-pagina.html'));
  write(root, PLAIN, body(80));
  write(root, 'tools/a.test.mjs', "test('AC-1: estimativa', () => {});\n");
  write(root, DOC, ITEM_DOC);
  write(root, '.claude/state/current.json', JSON.stringify({ item: 'x', slug: 'x', type: 'fix', stage: 'docs', created: '2026-01-01', artifacts: { doc: DOC } }));
  const mutants = [1, 2, 3, 4, 5].map((l, i) => mutantAt(l, 'Survived', 'ArithmeticOperator', `s${i}`));
  write(root, 'server/reports/mutation/mutation.json', JSON.stringify({ files: { 'src/plain.ts': { mutants } } }));
  write(root, `server/${SAMPLE_FILE}`, JSON.stringify(SAMPLE));
  const facts = collectFacts({ cwd: root });
  const condition = facts.decision.conditions.find((c) => c.includes('mutante(s) vivo(s)'));
  return { condition, text: visibleText(renderPage(facts)) };
}

test('AC-1.g: with the directed hunt removed, a sampled item\'s condition is the sample estimate alone and the page carries no hunt text', () => {
  const p = pageItem();
  assert.equal(p.condition, ESTIMATE);
  assert.ok(!p.text.includes('busca dirigida'), p.text);
});
