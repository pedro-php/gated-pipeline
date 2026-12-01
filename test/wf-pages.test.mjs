// Feature: published pages — the closing summary page.
// The guard exists because this step is the one an agent silently skips, so
// each test here must fail when its guard is reverted.
// Run: node --test .claude/hooks/wf-pages.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const LINK = 'https://claude.ai/public/artifacts/abc-123';
// The prose the summary page is rendered from (resumo-publicado-decisao AC-19):
// `finish` refuses a linked page whose doc has none of it (gate-convergencia-v2
// AC-15: Achados e próximos passos included).
const PROSE = `
## Em resumo
O atendente passa a ver o valor do Pix antes de mandar a cobrança.

## O que mudou
- o atendente vê o valor antes de mandar

## Pré-mortem
- valor errado → reclamação de cobrança

## Reversão
- **Sinal:** 5xx em /pix
- **Limiar:** 1% por 10 min

## Achados e próximos passos
- medir a conversão do Pix depois do merge
`;

function makeTree() {
  const root = mkdtempSync(join(tmpdir(), 'wt-pages-'));
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  // pipeline-pl-1-33: wf imports its sibling check modules, so copy them all.
  for (const f of readdirSync(HOOKS).filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs'))) {
    copyFileSync(join(HOOKS, f), join(root, '.claude', 'hooks', f));
  }
  return root;
}

function wf(root, args) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'wf.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' },
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {}
  return { ...r, json };
}

// The doc the guards read. `body` is appended after the skeleton so each test
// controls exactly which published section exists.
function writeDoc(root, docPath, body = '') {
  const abs = join(root, docPath);
  mkdirSync(dirname(abs), { recursive: true });
  // pipeline-pl-1-33: a spec that passes the specs→tests checks (Falha per AC,
  // Interface, answered sample questions), so these tests keep pinning pages.
  writeFileSync(
    abs,
    `# Item\n\n## Especificações\n- [ ] **AC-1** — algo · **Falha:** nada acontece\n\n## Interface\n- _(nenhum)_\n\n## Perguntas das amostras\n- _(nenhuma)_\n${body}\n`,
  );
  return abs;
}

// pipeline-exemplos-autonomia: the spec page is no longer gated by a mode —
// it is always published and approved by a question. Those guards (AC-8 to
// AC-11) are pinned in spec-approval.test.mjs; this file keeps the summary page.

test('the URL shape the Artifact tool actually returns is accepted', () => {
  const root = makeTree();
  const { json } = wf(root, ['start', 'x', 'fix', 'auto']);
  writeDoc(root, json.artifacts.doc, `${PROSE}\n## Resumo publicado\n- https://claude.ai/artifact/Fx7exampleLinkFixture0\n`);
  assert.equal(wf(root, ['finish']).status, 0);
});

test('finish refuses while no summary page is linked', () => {
  const root = makeTree();
  const { json } = wf(root, ['start', 'x', 'fix', 'auto']);
  writeDoc(root, json.artifacts.doc);
  const r = wf(root, ['finish']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Resumo publicado/);
  // Refusing must not archive: `get` still finds the item to fix.
  assert.equal(wf(root, ['get']).json.item, 'x');
});

test('finish goes through once the summary link is in the doc', () => {
  const root = makeTree();
  const { json } = wf(root, ['start', 'x', 'fix', 'auto']);
  writeDoc(root, json.artifacts.doc, `${PROSE}\n## Resumo publicado\n- ${LINK}\n`);
  const r = wf(root, ['finish']);
  assert.equal(r.status, 0);
  assert.equal(r.json.finished, 'x');
});

test('finish --no-summary needs a reason, and the waiver is archived with the item', () => {
  const root = makeTree();
  const { json } = wf(root, ['start', 'x', 'fix', 'auto']);
  writeDoc(root, json.artifacts.doc);
  assert.equal(wf(root, ['finish', '--no-summary']).status, 1);
  const r = wf(root, ['finish', '--no-summary', 'sem rede']);
  assert.equal(r.status, 0);
  assert.equal(r.json.summaryWaived, 'sem rede');
  const archived = readFileSync(
    join(root, '.claude', 'state', 'archive', `${json.created}-x.json`),
    'utf8'
  );
  assert.match(archived, /sem rede/);
});

test('AC-19: finish refuses a linked page whose doc lacks the prose sections, naming each one', () => {
  const root = makeTree();
  const { json } = wf(root, ['start', 'x', 'feature', 'auto']);
  writeDoc(root, json.artifacts.doc, `\n## Resumo publicado\n- ${LINK}\n`);
  const r = wf(root, ['finish']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /O que mudou/);
  assert.match(r.stderr, /Pré-mortem/);
  assert.match(r.stderr, /Sinal/);
  assert.equal(wf(root, ['get']).json.item, 'x', 'refusing must not archive');
});

test('AC-19: template placeholders do not count as prose', () => {
  const root = makeTree();
  const { json } = wf(root, ['start', 'x', 'feature', 'auto']);
  const placeholders = `
## O que mudou
<!-- 3–6 linhas em termos de produto -->
- <mudança visível, em termos de produto>

## Pré-mortem
- <causa provável → sinal que a denuncia>

## Reversão
- **Sinal:** <métrica ou log que manda reverter>
- **Limiar:** <a partir de quanto>
`;
  writeDoc(root, json.artifacts.doc, `${placeholders}\n## Resumo publicado\n- ${LINK}\n`);
  const r = wf(root, ['finish']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /O que mudou/);
  assert.match(r.stderr, /Pré-mortem/);
  assert.match(r.stderr, /Sinal/);
});

test('AC-19: only the missing sections are named', () => {
  const root = makeTree();
  const { json } = wf(root, ['start', 'x', 'feature', 'auto']);
  const noSignal = PROSE.replace('- **Sinal:** 5xx em /pix\n', '');
  writeDoc(root, json.artifacts.doc, `${noSignal}\n## Resumo publicado\n- ${LINK}\n`);
  const r = wf(root, ['finish']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Sinal/);
  assert.doesNotMatch(r.stderr, /O que mudou|Pré-mortem/);
});

test('AC-19: --no-summary still finishes without any prose', () => {
  const root = makeTree();
  const { json } = wf(root, ['start', 'x', 'feature', 'auto']);
  writeDoc(root, json.artifacts.doc);
  assert.equal(wf(root, ['finish', '--no-summary', 'incidente']).status, 0);
});
