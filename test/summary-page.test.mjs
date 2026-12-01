// Feature: resumo-publicado-decisao — the page renderer.
// The page is generated, not hand-filled: these tests read the HTML that
// `summary-page.mjs` writes for a fixture repo and pin its shape.
// Run: node --test .claude/hooks/summary-page.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOOK_MODULES } from './test-kit.mjs';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');
const ENV = { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' };

function sh(cwd, cmd, args) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}
function put(root, path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'wt-page-'));
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  // gate-convergencia-v2: summary-facts may import its gate siblings now.
  for (const f of HOOK_MODULES) {
    copyFileSync(join(HOOKS, f), join(root, '.claude', 'hooks', f));
  }
  mkdirSync(join(root, 'docs', 'templates'), { recursive: true });
  copyFileSync(join(REPO, 'docs', 'templates', 'artifact-pagina.html'), join(root, 'docs', 'templates', 'artifact-pagina.html'));
  sh(root, 'git', ['init', '-q', '-b', 'development']);
  sh(root, 'git', ['config', 'user.email', 't@t']);
  sh(root, 'git', ['config', 'user.name', 't']);
  writeFileSync(join(root, 'README.md'), 'base\n');
  sh(root, 'git', ['add', '-A']);
  sh(root, 'git', ['commit', '-qm', 'base']);
  sh(root, 'git', ['checkout', '-qb', 'work']);
  return root;
}

function start(root) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'wf.mjs'), 'start', 'item-x', 'feature', 'auto'], {
    cwd: root,
    encoding: 'utf8',
    env: ENV,
  });
  return JSON.parse(r.stdout);
}

// Outside the repo, like the scratchpad: a page written inside it would be a
// new untracked file in the next render's facts.
function render(root, extra = []) {
  const out = join(mkdtempSync(join(tmpdir(), 'wt-page-out-')), 'resumo.html');
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'summary-page.mjs'), '--out', out, ...extra], {
    cwd: root,
    encoding: 'utf8',
    env: ENV,
  });
  assert.equal(r.status, 0, r.stderr);
  return readFileSync(out, 'utf8');
}

const DOC = `# Feature: item x

## Especificações
- [x] **AC-1** — primeiro
- [ ] **AC-2** — sem teste

## Validação
- Escopo: specific · **Nível do gate: reduced** — só UI
- Resultado: PASS

### Rodadas do portão

| rodada | achado | lente | categoria | teste RED | resultado |
|---|---|---|---|---|---|
| 1 | [major] a.ts:1 — algo | adversarial | A | a.spec.ts › x | CONFIRMED |

## Em resumo
O atendente passa a ver o valor antes de mandar.

## O que mudou
- O atendente vê <script>alert(1)</script> o valor

## Prova visual
- sem prova visual — e2e não rodou nesta máquina

## Pré-mortem
- valor errado → reclamação
- webhook atrasado

## Reversão
- **Sinal:** 5xx em /pix
- **Limiar:** 1% por 10 min

## Não testado
- WABA real

## Decisões
- centavos — evita IEEE754 — nada muda nos dados

## Resultado e próximos passos
- **Cobertura e2e:** NÃO ganhou — só UI
- **Trabalho adiado**: tooltip
`;

function fixture({ frontend = false } = {}) {
  const root = makeRepo();
  const state = start(root);
  put(root, state.artifacts.doc, DOC);
  put(root, 'server/src/a.spec.ts', "it('AC-1: primeiro', () => {});\n");
  if (frontend) put(root, 'frontend/src/Pix.tsx', 'export const Pix = () => null;\n');
  return root;
}

// Text between two <h2> headings, for "is X inside section Y" checks.
function h2s(html) {
  return [...html.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').trim());
}
function sectionOf(html, title) {
  const i = html.indexOf(`>${title}</h2>`);
  assert.ok(i !== -1, `section ${title} not found`);
  const next = html.indexOf('<h2', i + 1);
  return html.slice(i, next === -1 ? undefined : next);
}

test('AC-1: renders a whole page to --out, the same bytes for the same facts except the time stamp', () => {
  const root = fixture();
  const strip = (h) => h.replace(/<time[^>]*>[\s\S]*?<\/time>/g, '<time/>');
  const a = render(root);
  const b = render(root);
  // Post-cap, user decision 21/09: the Artifact service wraps the page in its
  // own doctype/html/head/body — the page brings only <title>, <style>, content.
  assert.match(a, /^<title>/);
  assert.ok(!/<\/?(html|head|body)\b/i.test(a), 'no document wrapper of its own');
  assert.equal(strip(a), strip(b));
});

test('AC-2: doc text is escaped — a <script> in the prose is text, never an element', () => {
  const html = render(fixture());
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
});

test('AC-3: no HTML comments, one doctype, and the shell stylesheet is reused', () => {
  const html = render(fixture());
  assert.ok(!html.includes('<!--'), 'no comment may reach the published page');
  assert.equal(html.match(/<!doctype/gi), null, 'the service adds the one doctype');
  const shell = readFileSync(join(REPO, 'docs', 'templates', 'artifact-pagina.html'), 'utf8');
  const css = shell.match(/<style>([\s\S]*?)<\/style>/)[1].trim();
  assert.ok(html.includes(css), 'the stylesheet is the shell one, byte for byte');
});

// resumo-tres-secoes (user decision 22/09): only the first three sections stay.
// gate-convergencia-v2 (user decision 24/09): plus Achados e próximos passos.
// token-ledger AC-8: Custo em tokens always follows Achados e próximos passos.
test('AC-4: sections come in contract order — Decisão, Em resumo, O que mudou, Achados e próximos passos, then Custo em tokens (token-ledger AC-8) and nothing else', () => {
  const html = render(fixture({ frontend: true }));
  assert.deepEqual(h2s(html), ['Decisão', 'Em resumo', 'O que mudou', 'Achados e próximos passos', 'Custo em tokens']);
});

test('AC-5 AC-6: the decision block shows the computed verdict, its reasons and the action', () => {
  const html = render(fixture());
  const sec = sectionOf(html, 'Decisão');
  assert.match(sec, /NÃO MERGEAR/);
  assert.match(sec, /AC-2/);
});
