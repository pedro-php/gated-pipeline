// Feature: resumo-publicado-decisao — the templates and protocol the page is
// built from. A section the renderer reads but the template never asks for is
// a gap on every page; a comment in the shell leaks onto every page.
// Run: node --test .claude/hooks/templates.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseExamples } from './spec-rows.mjs';
import { extractSpec } from './spec-extract.mjs';
import { protocolText } from './protocol-slices.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(REPO, p), 'utf8');

const PROSE_SECTIONS = ['O que mudou', 'Prova visual', 'Pré-mortem', 'Reversão', 'Não testado', 'Decisões'];

for (const t of ['feature', 'fix', 'hotfix']) {
  test(`AC-20: ${t}.md asks for every prose section the page renders`, () => {
    const md = read(`docs/templates/${t}.md`);
    for (const s of PROSE_SECTIONS) {
      assert.match(md, new RegExp(`^## ${s}\\s*$`, 'm'), `${t}.md lacks ## ${s}`);
    }
    assert.match(md, /\*\*Sinal:\*\*/);
    assert.match(md, /\*\*Limiar:\*\*/);
  });
}

for (const t of ['feature', 'fix']) {
  test(`AC-20: ${t}.md asks for the severity prefix in the gate rounds table`, () => {
    const md = read(`docs/templates/${t}.md`);
    const table = md.slice(md.indexOf('### Rodadas do portão'));
    assert.match(table, /\[blocker\]/);
    assert.match(table, /\[major\]/);
    assert.match(table, /\[minor\]/);
  });
}

test('AC-3: the page shell carries no instruction comment', () => {
  assert.ok(!read('docs/templates/artifact-pagina.html').includes('<!--'));
});

test('AC-15: e2e/evidencia/ is ignored by git', () => {
  assert.match(read('.gitignore'), /^e2e\/evidencia\/$/m);
});

test('AC-20: the protocol describes the generated page and the asset upload', () => {
  // token-diet AC-9: the protocol's text moved word for word into the slices.
  const md = protocolText(REPO);
  const pages = md.slice(md.indexOf('## Páginas publicadas'), md.indexOf('## Validation gate'));
  assert.match(pages, /summary-page\.mjs/);
  assert.match(pages, /e2e\/evidencia\//);
  assert.match(pages, /assets/);
  assert.match(pages, /MERGE COM CONDIÇÕES/);
});

// ------------------------------------------- pipeline-exemplos-autonomia
// The spec templates teach the example table; the writer follows the template.

// The text of a `## <title>` section, up to the next `## ` (a `###` stays in).
function section(md, title) {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => l.trim() === `## ${title}`);
  assert.notEqual(start, -1, `## ${title} is missing`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^## /.test(l));
  return rest.slice(0, end === -1 ? rest.length : end).join('\n');
}

for (const t of ['feature', 'fix']) {
  test(`AC-5: ${t}.md carries an AC with an example table (ex, inputs, esperado) under ## Especificações`, () => {
    const md = read(`docs/templates/${t}.md`);
    const specs = section(md, 'Especificações');
    assert.ok(/^- \[ \] \*\*AC-1\*\*/m.test(specs), 'the ACs sit under ## Especificações');
    assert.ok(/^\s*\|\s*ex\s*\|.+\|\s*esperado[^|]*\|\s*$/m.test(specs), 'a table whose first column is ex and that has an esperado column');
    const parsed = parseExamples(md);
    const tables = (Array.isArray(parsed) ? parsed : Object.values(parsed)).filter((e) => e.rows.length > 0);
    assert.ok(tables.length >= 1, 'parseExamples reads the template table');
    const [first] = tables;
    assert.ok(first.columns.some((c) => c.startsWith('esperado')), JSON.stringify(first.columns));
    assert.ok(first.columns.some((c) => !c.startsWith('esperado')), 'at least one input column');
  });

  test(`AC-5: ${t}.md shows the Sem tabela marker and asks for the four new sections`, () => {
    const md = read(`docs/templates/${t}.md`);
    assert.ok(md.includes('**Sem tabela:**'), 'the marker is shown');
    for (const s of ['Regras', 'Linhas contestadas', 'Testes enfraquecidos', 'Avisos do teto']) {
      assert.ok(new RegExp(`^## ${s}\\s*$`, 'm').test(md), `${t}.md lacks ## ${s}`);
    }
    assert.ok(section(md, 'Especificações').includes('**Sem tabela:**'), 'the marker sits on an AC line');
    assert.ok(/\*\*R-(n|\d+)\*\* —/.test(section(md, 'Regras')), 'a rule is written `- **R-n** — <fórmula>`');
    assert.ok(/`AC-(n|\d+)\.[a-z]`\s+—/.test(section(md, 'Linhas contestadas')), 'a contested row is written `AC-n.x` — motivo');
  });

  test(`AC-5: ${t}.md no longer mentions spec mutants`, () => {
    const md = read(`docs/templates/${t}.md`);
    assert.ok(!/mutantes? de spec/i.test(md), `${t}.md still says "mutantes de spec"`);
    assert.ok(!/spec-mutants?/i.test(md), `${t}.md still names spec-mutants`);
  });
}

test('AC-5: in fix.md no AC is left under ## Problema, so the spec extract carries them', () => {
  const md = read('docs/templates/fix.md');
  assert.ok(/\*\*AC-1\*\*/.test(section(md, 'Especificações')), 'AC-1 sits under ## Especificações');
  const problema = md.includes('## Problema') ? section(md, 'Problema') : '';
  assert.ok(!/\*\*AC-\d+\*\*/.test(problema), 'no AC under ## Problema');
  assert.ok(/\*\*AC-1\*\*/.test(extractSpec(md)), 'what the agents receive has the ACs');
});

// The agent card that turns approved rows into tests. Every assertion carries
// its own message: the default one quotes the whole card, and the card quotes
// error names the red check would read as a setup failure of this test.
const card = () => read('.claude/agents/test-writer.md').replace(/\s+/g, ' ');
const says = (re, what) => assert.ok(re.test(card()), `test-writer.md ${what}`);

test('AC-26: test-writer.md orders a specRows runner for an AC with a table, titled with the AC-n and the row ex', () => {
  says(/specRows/, 'names specRows');
  says(/spec-rows\/load\.cjs/, 'says where specRows comes from');
  says(/\brunner\b/i, 'asks for a runner');
  says(/`ex`/, 'puts the row id in the title');
  says(/`AC-n`/, 'puts the AC id in the title');
});

test('AC-26: test-writer.md forbids copying row values into the test file', () => {
  says(/\b(never|do not|don't)\b[^.]*\bcop(y|ies|ied|ying)\b/i, 'forbids copying row values');
});

test('AC-26: test-writer.md keeps a Sem tabela AC and an R-n as hand-written tests', () => {
  says(/Sem tabela/, 'names the Sem tabela ACs');
  says(/`R-n`/, 'names the rules');
  says(
    /(Sem tabela|R-n)[^.]*\b(by hand|hand-?written)\b|\b(by hand|hand-?written)\b[^.]*(Sem tabela|R-n)/i,
    'sends Sem tabela ACs and rules to hand-written tests',
  );
});
