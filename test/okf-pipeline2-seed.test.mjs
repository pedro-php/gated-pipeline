// Feature pipeline-escreve-okf — seedItemDoc of `.claude/hooks/okf-seed.mjs`:
// the item doc wf.mjs start writes from a template (AC-12) and the property
// R-4 over the repository's own templates.
// Run: node --test .claude/hooks/okf-pipeline2-seed.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CASES, NOW, REPO, SEED, block, int, mulberry32, okfCheck, okfSeed, pick, provisional, readFm, specRows, spans } from './okf-pipeline2-kit.test.mjs';

const seedFn = async () => {
  const m = await okfSeed();
  assert.equal(typeof m.seedItemDoc, 'function', '.claude/hooks/okf-seed.mjs exports seedItemDoc()');
  return m.seedItemDoc;
};

const CAP = { feature: 'Feature', fix: 'Fix', hotfix: 'Hotfix' };
const titleOf = (slug) => {
  const t = slug.replaceAll('-', ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
};

// The four header swaps of AC-12, applied to a template body (forward), or
// undone on a seeded body against its template (back).
function headerEnd(lines) {
  const i = lines.findIndex((l) => l.startsWith('## '));
  return i < 0 ? lines.length : i;
}
function swaps({ type, slug, date, hotfixKind }) {
  return [
    { at: (l) => l.startsWith('# '), from: '<name>', to: titleOf(slug), firstOnly: true },
    { at: (l) => l.startsWith('- **Slug:**'), from: '<slug>', to: slug },
    { at: (l) => l.startsWith('- **Date:**'), from: '<YYYY-MM-DD>', to: date },
    ...(type === 'hotfix' ? [{ at: (l) => l.startsWith('- **Tipo:**'), from: '<incident | small>', to: hotfixKind }] : []),
  ];
}
function forward(body, input) {
  const lines = body.split('\n');
  const end = headerEnd(lines);
  for (const s of swaps(input)) {
    for (let i = 0; i < end; i++) {
      if (s.at(lines[i])) {
        lines[i] = lines[i].replace(s.from, s.to);
        if (s.firstOnly) break;
      }
    }
  }
  return lines.join('\n');
}
function undo(seeded, template, input) {
  const out = seeded.split('\n');
  const tpl = template.split('\n');
  const end = headerEnd(tpl);
  for (let i = 0; i < Math.min(end, out.length); i++) if (out[i] !== tpl[i] && forward(tpl[i], input) === out[i]) out[i] = tpl[i];
  return out.join('\n');
}

// ------------------------------------------------------------------- AC-12

const TEMPLATE_FM = block(['type: Template', 'title: "Template de doc de item"', 'description: "Modelo do doc de item."', 'timestamp: 2026-01-01T00:00:00Z']);

// A template of `type` shaped as the cell describes.
function templateFor(type, cell) {
  const comment = '<!-- Regras OKF: o frontmatter é gerado por wf.mjs start. -->';
  let body;
  if (/sem H1 e sem nenhuma linha `## `/.test(cell)) body = [comment, '', '- **Slug:** <slug>', '- **Date:** <YYYY-MM-DD>', '', 'Texto livre do template, sem seções.', ''].join('\n');
  else
    body = [
      comment,
      '',
      `# ${CAP[type]}: <name>`,
      '',
      '- **Slug:** <slug>',
      '- **Date:** <YYYY-MM-DD>',
      ...(type === 'hotfix' ? ['- **Tipo:** <incident | small>'] : []),
      '- **Status:** specs | tests | implementation | validation | docs | done',
      '',
      '## Especificações',
      '**Objetivo / valor para o usuário:** <o que e por quê>',
      ...(/`<slug>` também numa linha sob `## Especificações`/.test(cell) ? ['O doc do item <slug> cita o slug aqui também.'] : []),
      '',
    ].join('\n');
  if (/sem frontmatter/.test(cell)) return { text: body, body };
  if (/sem fechamento/.test(cell)) return { text: `---\ntype: Template\ntitle: "Template"\n${body}`, body };
  return { text: TEMPLATE_FM + body, body };
}

function inputOf(cell, templateText) {
  const s = spans(cell);
  return {
    templateText,
    type: s[0],
    slug: s[1],
    date: /`date` = `([^`]+)`/.exec(cell)?.[1] ?? NOW.toISOString().slice(0, 10),
    now: /`now` = `([^`]+)`/.exec(cell) ? new Date(/`now` = `([^`]+)`/.exec(cell)[1]) : NOW,
    hotfixKind: /kind `([^`]+)`/.exec(cell)?.[1],
  };
}

for (const row of specRows('pipeline-escreve-okf', 'AC-12')) {
  const want = row['esperado'];
  test(`AC-12.${row.ex}: seedItemDoc(${row['tipo e slug']}) over a template ${row.template} → ${want}`, async () => {
    const seedItemDoc = await seedFn();
    const type = spans(row['tipo e slug'])[0];
    const tpl = templateFor(type, row.template);
    const input = inputOf(row['tipo e slug'], tpl.text);
    const res = seedItemDoc(input);
    if (/error: "template-invalid"/.test(want)) {
      assert.deepEqual(res, { error: 'template-invalid' });
      return;
    }
    assert.equal(typeof res?.text, 'string', `seedItemDoc gives { text }: ${JSON.stringify(res)}`);
    const fm = readFm(res.text);
    assert.ok(fm, `the seeded doc opens with a frontmatter:\n${res.text.slice(0, 300)}`);
    const bodyLines = fm.body.split('\n');
    const w = spans(want);
    if (/^frontmatter com/.test(want)) {
      for (const line of w.filter((x) => /^(type|title): /.test(x))) assert.ok(fm.block.includes(line), `frontmatter line ${line}:\n${fm.block.join('\n')}`);
    }
    if (/linha `- \*\*Tipo:\*\*/.test(want)) assert.ok(bodyLines.includes(w.find((x) => x.startsWith('- **Tipo:**'))), `body has the Tipo line:\n${fm.body}`);
    if (/`description` = o texto provisório/.test(want)) assert.equal(fm.data.description, await provisional());
    for (const line of w.filter((x) => x.startsWith('timestamp: '))) assert.ok(fm.block.includes(line), `frontmatter line ${line}:\n${fm.block.join('\n')}`);
    if (/nenhuma chave `tags`/.test(want)) assert.ok(!fm.keys.includes('tags'), 'no tags key');
    if (/^linhas /.test(want)) {
      const lines = w.filter((x) => /^(# |- \*\*)/.test(x));
      for (const line of lines) assert.ok(bodyLines.includes(line), `line ${line}:\n${fm.body}`);
    }
    const forbidden = /nenhuma linha `([^`]+)`/.exec(want)?.[1];
    if (forbidden) assert.ok(!res.text.split('\n').includes(forbidden), `no line ${forbidden}`);
    if (/essa linha fica igual à do template/.test(want)) {
      const line = tpl.body.split('\n').find((l) => l.includes('<slug>') && !l.startsWith('- **Slug:**'));
      assert.ok(bodyLines.includes(line), `the line under ## Especificações stays as in the template: ${line}`);
    }
    if (/corpo = o template inteiro, com as trocas do cabeçalho|só as linhas `- \*\*Slug:\*\*` e `- \*\*Date:\*\*` trocadas/.test(want)) assert.equal(fm.body, forward(tpl.body, input));
  });
}

test('AC-12: the seeded frontmatter has exactly type, title, description and timestamp, in that order and in the script line format', async () => {
  const seedItemDoc = await seedFn();
  const tpl = templateFor('feature', 'com frontmatter `type: Template`');
  const res = seedItemDoc({ templateText: tpl.text, type: 'feature', slug: 'fila-de-envio', date: NOW.toISOString().slice(0, 10), now: NOW, hotfixKind: undefined });
  const fm = readFm(res?.text);
  assert.ok(fm, 'has a frontmatter');
  assert.deepEqual(fm.keys, ['type', 'title', 'description', 'timestamp']);
  assert.equal(fm.block[0], 'type: Feature');
  assert.equal(fm.block[1], `title: ${JSON.stringify(titleOf('fila-de-envio'))}`);
  assert.equal(fm.block[2], `description: ${JSON.stringify(await provisional())}`);
  assert.equal(fm.block[3], `timestamp: ${NOW.toISOString().replace(/\.\d{3}Z$/, 'Z')}`);
});

// ------------------------------------------------------------------- R-4

const TEMPLATES = Object.fromEntries(['feature', 'fix', 'hotfix'].map((t) => [t, readFileSync(join(REPO, 'docs', 'templates', `${t}.md`), 'utf8')]));
const ALNUM = 'abcdefghijklmnopqrstuvwxyz0123456789';
const kebab = (rng) =>
  Array.from({ length: int(rng, 1, 4) }, () => Array.from({ length: int(rng, 1, 6) }, () => pick(rng, [...ALNUM])).join('')).join('-');

test('R-4: for every kebab-case slug and type, the seeded doc parses with exactly type, title, description, timestamp, and its body with the header swaps undone is the template body (100 seeded slugs)', async () => {
  const seedItemDoc = await seedFn();
  const { parseFrontmatter } = await okfCheck();
  const rng = mulberry32(SEED);
  for (let c = 0; c < CASES; c++) {
    const type = pick(rng, ['feature', 'fix', 'hotfix']);
    const slug = kebab(rng);
    assert.match(slug, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    const input = { templateText: TEMPLATES[type], type, slug, date: NOW.toISOString().slice(0, 10), now: NOW, hotfixKind: type === 'hotfix' ? pick(rng, ['incident', 'small']) : undefined };
    const res = seedItemDoc(input);
    assert.equal(typeof res?.text, 'string', `case ${c}: ${type} ${slug} seeds: ${JSON.stringify(res)}`);
    const parsed = parseFrontmatter(res.text);
    assert.equal(parsed.error, null, `case ${c}: the frontmatter parses`);
    assert.deepEqual(Object.keys(parsed.data ?? {}), ['type', 'title', 'description', 'timestamp'], `case ${c}: exactly the four keys`);
    const tpl = parseFrontmatter(TEMPLATES[type]);
    const tplBody = tpl.data ? tpl.body : TEMPLATES[type];
    assert.equal(undo(parsed.body, tplBody, input), tplBody, `case ${c}: ${type} ${slug}`);
  }
});

