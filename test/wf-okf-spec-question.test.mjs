// Feature pipeline-escreve-okf — `wf.mjs spec-question` refuses a spec whose
// doc the validator, in structure mode, flags with a SPEC_BLOCKING_RULES rule
// (AC-14). Fixtures: a git repository with a valid bundle (unless the row
// drops it), the hooks copied in, an item `x` in specs.
// Run: node --test .claude/hooks/wf-okf-spec-question.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gitFixture, okDoc, phoneInCell, provisional, put, rm, specRows, spans, stripFm, get, wf } from './okf-pipeline2-kit.test.mjs';

// The spec doc of item x: the AC passes the existing checks; `spec`, `regras`
// and `notas` add lines to their sections.
function specBody({ spec = [], regras = [], notas = [], acTable = null } = {}) {
  return [
    '# Feature: x',
    '',
    '## Especificações',
    acTable ? '- [ ] **AC-1** — faz X · **Falha:** X não acontece' : '- [ ] **AC-1** — faz X · **Sem tabela:** fixture sem exemplos · **Falha:** X não acontece',
    ...(acTable ? ['', ...acTable] : []),
    ...spec,
    '',
    '## Regras',
    '- **R-1** — vale sempre.',
    ...regras,
    '',
    '## Interface',
    '- _(nenhum)_',
    '',
    '## Perguntas das amostras',
    '- _(nenhuma)_',
    '',
    ...(notas.length ? ['## Notas', ...notas, ''] : []),
    '## Spec publicada',
    '- https://claude.ai/public/artifacts/fixture-spec',
    '',
  ].join('\n');
}

const AC14 = specRows('pipeline-escreve-okf', 'AC-14');

for (const row of AC14) {
  const docCell = row['doc do item'];
  const rest = row['resto do bundle'];
  const want = row['esperado'];
  test(`AC-14.${row.ex}: doc ${docCell}, rest ${rest} → ${want}`, async () => {
    const fx = await gitFixture({ hooks: true, bundle: !/sem `docs\/index\.md`/.test(rest) });
    try {
      const { dir, root } = fx;
      const started = wf(dir, ['start', 'x', 'feature']);
      assert.equal(started.status, 0, `fixture: start x feature: ${started.stderr}`);
      const docRel = started.json.artifacts.doc;
      const rel = docRel.slice('docs/'.length);
      const link = spans(docCell).find((x) => x.startsWith('['));
      const parts = {};
      if (link && /`## Regras`/.test(docCell)) parts.regras = [`- Ver ${link} aqui.`];
      else if (link) parts.spec = [`Ver ${link} aqui.`];
      if (/telefone numa tabela/.test(docCell)) parts.notas = ['| caso | contato |', '|---|---|', `| a | ${phoneInCell(docCell)} |`];
      if (/tabela de exemplos sem coluna `esperado`/.test(docCell)) parts.acTable = ['| ex | entrada |', '|---|---|', '| a | 1 |'];
      let text = okDoc(rel, { title: 'x', description: 'Faz o envio agendado escolher o horário certo.', body: specBody(parts) });
      if (/texto provisório/.test(docCell)) text = okDoc(rel, { title: 'x', description: await provisional(), body: specBody(parts) });
      if (/^sem frontmatter/.test(docCell)) text = stripFm(text);
      if (/terminada em `\\r`/.test(docCell)) text = text.replace('\ntitle: "x"\n', '\ntitle: "x"\r\n');
      put(dir, docRel, text);
      if (/`knowledge\/a\.md` sem frontmatter/.test(rest)) put(root, 'knowledge/a.md', stripFm(get(root, 'knowledge/a.md')));

      const r = wf(dir, ['spec-question']);
      if (/pergunta impressa/.test(want)) {
        assert.equal(r.status, Number(/exit `(\d+)`/.exec(want)[1]), `spec-question: ${r.stderr.slice(0, 400)}`);
        assert.equal(typeof r.json?.question, 'string', 'the question is printed');
        return;
      }
      assert.equal(r.status, Number(/exit `(\d+)`/.exec(want)[1]), `refused: ${r.stdout.slice(0, 300)}`);
      const [pos, neg = ''] = (/stderr com (.*)$/.exec(want)?.[1] ?? '').split(/ e sem /);
      for (const s of spans(pos)) assert.ok(r.stderr.includes(s), `stderr has ${s}: ${r.stderr}`);
      for (const s of spans(neg)) assert.ok(!r.stderr.includes(s), `stderr lacks ${s}: ${r.stderr}`);
      if (/recusa das tabelas/.test(pos)) assert.match(r.stderr, /example tables/, 'the refusal of the example tables');
    } finally {
      rm(fx.dir);
    }
  });
}

test('AC-14: SPEC_BLOCKING_RULES lists the rules that block the spec question', async () => {
  const m = await import('./okf-check.mjs');
  assert.deepEqual(m.SPEC_BLOCKING_RULES, ['frontmatter-missing', 'frontmatter-invalid', 'link-relative', 'link-broken', 'pii-suspect']);
});
