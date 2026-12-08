// Item rastreio-origem-defeito (T1) — the `## Origem` section: parse, final line, problems, write.
//   AC-1  parseOrigem        AC-2  finalOrigem       AC-3  origemProblems (form + content)
//   AC-4  origemProblems (personal data) + origemContext      AC-9  writeOrigem      R-2  writeOrigem property
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { makeRepo, git } from './test-kit.mjs';
import { piiMatches } from './okf-check.mjs';
import { parseOrigem, finalOrigem, origemProblems, writeOrigem, origemContext } from './origem.mjs';
import { readFileSync } from 'node:fs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SLUG = 'rastreio-origem-defeito';

// ---------------------------------------------------------------- fixtures
const slugs = (o) => (o.length ? o.map((s) => `\`${s}\``).join(', ') : '—');
const L = (fonte, classe, { o = [], c = 'média', e = '—', m = 'o filtro perdeu o fuso horário' } = {}) =>
  `- **${fonte}:** ${classe} · origem: ${slugs(o)} · confiança: ${c} · evidência: ${e} · motivo: ${m}`;
const docWith = (lines, { resumo = true, comment } = {}) =>
  `# Fix x\n\n## Especificações\n\n- **AC-1** — texto\n\n## Origem\n${comment ? comment + '\n' : ''}${lines.join('\n')}\n${resumo ? '\n## Em resumo\n\nresumo do item\n' : ''}`;
const lineNo = (doc, text) => doc.split('\n').findIndex((l) => l === text) + 1;
const sectionLines = (doc) => {
  const m = /^## Origem\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(doc);
  return m ? m[1].split('\n').filter((l) => l.trim()) : null;
};
const outside = (doc) =>
  doc.replace(/^## Origem\n[\s\S]*?(?=^## |(?![\s\S]))/m, '').replace(/\n{3,}/g, '\n\n').trim();
const quoted = (s) => (s.match(/"([^"]+)"/g) || []).map((q) => q.slice(1, -1));

// ---------------------------------------------------------------- AC-1
const D1 = L('docs', 'regressão', { o: ['item-a'], e: 'abc1234', m: 'x quebrou y' });
const AC1 = {
  a: { doc: docWith([D1]), n: 1, check: (r) => {
    const e = r.entries[0];
    assert.equal(e.fonte, 'docs'); assert.equal(e.classe, 'regressão');
    assert.deepEqual(e.origens, ['item-a']); assert.equal(e.confianca, 'média');
    assert.deepEqual(e.evidencia, ['abc1234']); assert.equal(e.motivo, 'x quebrou y');
  } },
  b: { doc: docWith([L('specs', 'regressão', { o: ['item-a'] }), D1]), n: 2, check: (r) =>
    assert.deepEqual(r.entries.map((e) => e.fonte), ['specs', 'docs']) },
  c: { doc: docWith([L('docs', 'regressão', { o: ['item-a', 'item-b'] })]), n: 1, check: (r) =>
    assert.deepEqual(r.entries[0].origens, ['item-a', 'item-b']) },
  d: { doc: docWith([L('docs', 'externa')]), n: 1, check: (r) => {
    assert.deepEqual(r.entries[0].origens, []); assert.deepEqual(r.entries[0].evidencia, []);
  } },
  e: { doc: docWith([L('docs', 'bug', { o: ['item-a'] })]), n: 0, inv: (r, d) => assert.equal(r.invalid[0].line, lineNo(d, L('docs', 'bug', { o: ['item-a'] }))) },
  f: { doc: docWith(['- **docs:** regressão · origem: `item-a` · confiança: média · evidência: abc1234']), n: 0 },
  g: { doc: docWith([D1, L('docs', 'externa')]), n: 1, check: (r) => assert.equal(r.entries[0].classe, 'regressão'),
    inv: (r) => assert.match(r.invalid[0].reason, /fonte repetida/) },
  h: { doc: '# Fix x\n\n## Especificações\n\ntexto\n', n: 0 },
  i: { doc: '# Fix x\n\n## Origem\n   \n\n## Em resumo\n\nr\n', n: 0 },
  j: { doc: docWith([], { comment: '<!-- texto de comentário do template -->' }), n: 0 },
  k: { doc: docWith([D1], { comment: '<!-- um\ndois\ntrês -->' }), n: 1 },
  l: { doc: docWith(['ver o fix anterior']), n: 0, inv: (r, d) => {
    assert.equal(r.invalid[0].reason, 'fora do formato'); assert.equal(r.invalid[0].line, lineNo(d, 'ver o fix anterior'));
  } },
  m: { doc: docWith([L('docs', 'regressão', { o: ['item-a'], e: 'abc1234, [okf](/knowledge/okf.md), AC-3' })]), n: 1, check: (r) =>
    assert.deepEqual(r.entries[0].evidencia, ['abc1234', '[okf](/knowledge/okf.md)', 'AC-3']) },
  n: { doc: docWith([L('docs', 'regressão', { o: ['item-a'], m: 'm'.repeat(201) })]), n: 0, inv: (r) =>
    assert.match(r.invalid[0].reason, /motivo acima de 200/) },
};
for (const row of specRows('rastreio-origem-defeito', 'AC-1')) {
  test(`AC-1.${row.ex}: ${row['seção']}`, () => {
    const b = AC1[row.ex];
    assert.ok(b, `no builder for row ${row.ex}`);
    const r = parseOrigem(b.doc);
    assert.equal(String(r.present), row['esperado: present']);
    const wantN = /^\d/.test(row['esperado: entries']) ? parseInt(row['esperado: entries'], 10) : b.n;
    assert.equal(r.entries.length, wantN);
    assert.equal(r.invalid.length, parseInt(row['esperado: invalid'], 10));
    b.check?.(r);
    b.inv?.(r, b.doc);
  });
}

// ---------------------------------------------------------------- AC-2
const E = (fonte, classe, origens, confianca = 'média') => ({ fonte, classe, origens, confianca, evidencia: [], motivo: 'm', line: 1 });
const AC2 = {
  a: [E('specs', 'regressão', ['a'])],
  b: [E('specs', 'regressão', ['a']), E('docs', 'regressão', ['a'])],
  c: [E('specs', 'regressão', ['a']), E('docs', 'implementação', ['b'])],
  d: [E('specs', 'regressão', ['a']), E('docs', 'implementação', ['b']), E('correção', 'lacuna-de-spec', ['c'], 'alta')],
  e: [E('docs', 'regressão', ['a', 'b']), E('specs', 'regressão', ['b', 'a'])],
  f: [E('backfill', 'externa', []), E('correção', 'externa', [], 'alta')],
  g: [],
  h: [E('backfill', 'regressão', ['a']), E('docs', 'regressão', ['b'])],
  i: [E('specs', 'regressão', ['a'], 'baixa'), E('docs', 'regressão', ['a'], 'alta')],
  j: [E('specs', 'regressão', ['a'])],
  k: [E('specs', 'regressão', ['a']), E('docs', 'regressão', ['a']), E('correção', 'regressão', ['a'], 'alta')],
};
for (const row of specRows('rastreio-origem-defeito', 'AC-2')) {
  test(`AC-2.${row.ex}: ${row['linhas presentes']}`, () => {
    const entries = AC2[row.ex];
    assert.ok(entries, `no builder for row ${row.ex}`);
    const r = finalOrigem(entries);
    const want = row['esperado: final'];
    if (want === 'null') assert.equal(r.final, null);
    else assert.equal(r.final.fonte, want);
    assert.equal(r.divergencias.length, parseInt(row['esperado: divergencias'], 10));
  });
}

// ---------------------------------------------------------------- AC-3
const ctxOf = (o = {}) => ({ shaExists: () => true, slugHasDoc: () => true, selfSlug: 'self-item', authors: [], denyNames: [], ...o });
const NEUTRO = 'o filtro perdeu o fuso horário';
const V = (classe, o = {}) => L('docs', classe, o);
const AC3 = {
  a: { line: V('regressão', { o: ['item-a'], e: 'abc1234' }), ctx: ctxOf({ shaExists: (s) => s === 'abc1234', slugHasDoc: (s) => s === 'item-a' }) },
  b: { doc: '# Fix x\n\n## Especificações\n\ntexto\n' },
  c: { doc: '# Fix x\n\n## Origem\n  \n\n## Em resumo\n\nr\n' },
  d: { line: 'prosa solta sem formato' },
  e: { line: V('regressão', { o: ['item-z'] }), ctx: ctxOf({ slugHasDoc: (s) => s !== 'item-z' }) },
  f: { line: V('lacuna-de-spec', { o: ['pré-pipeline'] }), ctx: ctxOf({ slugHasDoc: (s) => s !== 'pré-pipeline' }) },
  g: { line: V('externa', { e: 'deadbee' }), ctx: ctxOf({ shaExists: () => false }) },
  h: { line: V('desconhecida', { m: 'n/a' }) },
  i: { line: V('não-determinada', { m: 'teto de 40 chamadas atingido' }) },
  j: { line: V('não-se-aplica', { m: 'sem motivo claro aq' }) },
  k: { line: V('regressão', { o: [] }) },
  l: { line: V('externa', { o: [] }) },
  m: { line: L('correção', 'regressão', { o: ['item-a'], c: 'baixa' }) },
  n: { line: '- **docs:** regressão · origem: `Item A` · confiança: média · evidência: — · motivo: ' + NEUTRO },
  o: { line: V('regressão', { o: ['self-item'] }), ctx: ctxOf({ selfSlug: 'self-item' }) },
  p: { doc: '# Fix x\n\n## Origem\n<!-- uma linha por fonte; veja o formato no doc do item -->\n\n## Em resumo\n\nr\n' },
};
for (const row of specRows('rastreio-origem-defeito', 'AC-3')) {
  test(`AC-3.${row.ex}: ${row['seção']}`, () => {
    const b = AC3[row.ex];
    assert.ok(b, `no builder for row ${row.ex}`);
    const doc = b.doc ?? docWith([b.line]);
    const n = b.line ? lineNo(doc, b.line) : 0;
    const want = quoted(row['esperado']).map((q) => q.replace(/\bN\b/, String(n)));
    assert.deepEqual(origemProblems(doc, b.ctx ?? ctxOf()), want);
  });
}

// ---------------------------------------------------------------- AC-4
const NON_SYNTH_PHONE = '(21) 97531-8642';
const M = (motivo, o = {}) => L('docs', 'externa', { m: motivo, ...o });
const AC4 = {
  a: { line: M('o filtro perdeu o fuso'), ctx: ctxOf({ authors: ['Fulano Teste', 'fulano@exemplo.test'] }) },
  b: { line: M('Fulano Teste errou o filtro'), ctx: ctxOf({ authors: ['Fulano Teste'] }), leak: ['Fulano'] },
  c: { line: M('ver fulano@exemplo.test'), ctx: ctxOf({ authors: ['fulano@exemplo.test'] }), leak: ['fulano@exemplo.test'] },
  d: { line: M(`cliente ligou do ${NON_SYNTH_PHONE}`), ctx: ctxOf(), leak: ['97531', '8642'] },
  e: { line: M('a Loja Sintética Alfa perdeu pedidos'), ctx: ctxOf({ denyNames: ['Loja Sintética Alfa'] }), leak: ['Alfa'] },
  f: { line: M('o carrinho de outra conta'), ctx: ctxOf({ denyNames: [] }) },
  g: { line: M('Ana mudou'), ctx: ctxOf({ authors: ['Ana'] }) },
  h: { line: M('telefone (11) 99999-0000 sintético'), ctx: ctxOf() },
  i: { line: M('FULANO TESTE errou'), ctx: ctxOf({ authors: ['Fulano Teste'] }), leak: ['FULANO'] },
  j: { line: M('a loja sintetica alfa perdeu'), ctx: ctxOf({ denyNames: ['Loja Sintética Alfa'] }), leak: ['alfa'] },
  k: { line: M('o fulanoteste quebrou'), ctx: ctxOf({ authors: ['Fulano Teste'] }) },
  l: { line: L('docs', 'regressão', { o: ['fulano-teste-filtro'], m: NEUTRO }), ctx: ctxOf({ authors: ['Fulano Teste'] }) },
  m: { line: L('docs', 'externa', { e: '1234567890123', m: NEUTRO }), ctx: ctxOf() },
};
test('AC-4.d: the test phone is non synthetic and the (11) 99999-0000 one is synthetic for piiMatches', () => {
  assert.equal(piiMatches(NON_SYNTH_PHONE)[0].synthetic, false);
  assert.equal(piiMatches('(11) 99999-0000')[0].synthetic, true);
});
const seedRepo = () => {
  const root = makeRepo({ 'a.txt': 'a' });
  git(root, ['config', 'user.name', 'Fulano Teste']);
  git(root, ['config', 'user.email', 'fulano@exemplo.test']);
  writeFileSync(join(root, 'b.txt'), 'b');
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'feat: b\n\nCo-authored-by: dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>\nCo-authored-by: Claude <noreply@anthropic.com>']);
  return root;
};
for (const row of specRows('rastreio-origem-defeito', 'AC-4')) {
  test(`AC-4.${row.ex}: ${row['texto do motivo']}`, () => {
    if (row.ex === 'n') {
      const root = seedRepo();
      const common = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
      writeFileSync(join(common, 'origem-nomes-proibidos.txt'), '# comentário\n\nLoja Sintética Alfa\n');
      const c = origemContext({ cwd: root });
      assert.ok(c.authors.includes('Fulano Teste'));
      assert.ok(!c.authors.includes('dependabot[bot]'));
      assert.ok(!c.authors.some((a) => /noreply|Claude/.test(a)));
      assert.deepEqual(c.denyNames, ['Loja Sintética Alfa']);
      return;
    }
    const b = AC4[row.ex];
    assert.ok(b, `no builder for row ${row.ex}`);
    const doc = docWith([b.line]);
    const n = lineNo(doc, b.line);
    const want = quoted(row['esperado']).map((q) => (q.startsWith('linha') ? q : `linha N: ${q}`).replace(/\bN\b/, String(n)));
    const got = origemProblems(doc, b.ctx);
    assert.deepEqual(got, want);
    for (const secret of b.leak ?? []) assert.ok(!got.join('\n').includes(secret), `leaks ${secret}`);
  });
}
test('AC-4.f: origemContext without the deny file gives an empty list and a warning, never a refusal', () => {
  const root = seedRepo();
  const c = origemContext({ cwd: root });
  assert.deepEqual(c.denyNames, []);
  assert.ok(c.warnings.length >= 1);
});

// ---------------------------------------------------------------- AC-9
const S = L('specs', 'regressão', { o: ['item-a'] });
const D = L('docs', 'regressão', { o: ['item-a'] });
const Dold = L('docs', 'implementação', { o: ['item-b'] });
const C = L('correção', 'lacuna-de-spec', { o: ['item-c'], c: 'alta' });
const INV = 'linha inválida solta';
const CMT = '<!-- comentário do template -->';
const AC9 = {
  a: { doc: '# Fix x\n\n## Especificações\n\ntexto\n\n## Em resumo\n\nr\n', line: D, sec: [D] },
  b: { doc: docWith([S]), line: D, sec: [S, D] },
  c: { doc: docWith([Dold]), line: D, sec: [D] },
  d: { doc: docWith([C, Dold]), line: L('docs', 'externa'), sec: [C, L('docs', 'externa')] },
  e: { doc: docWith([C]), line: L('correção', 'lacuna-de-spec', { o: ['item-d'], c: 'alta' }), sec: [L('correção', 'lacuna-de-spec', { o: ['item-d'], c: 'alta' })] },
  f: { doc: '# Fix x\n\n## Especificações\n\ntexto\n', line: L('backfill', 'desconhecida', { m: 'histórico sem evidência suficiente' }), sec: [L('backfill', 'desconhecida', { m: 'histórico sem evidência suficiente' })], atEnd: true },
  g: { doc: docWith([S], { comment: CMT }), line: D, sec: [CMT, S, D] },
  h: { doc: docWith([D, INV]), line: L('specs', 'externa'), after: [D, L('specs', 'externa')], keep: [INV] },
  i: { doc: docWith([D]), line: D, same: true },
  j: { doc: docWith([S]), line: `${D}\nextra`, throws: true },
  k: { doc: docWith([S, Dold, C]), line: L('docs', 'implementação', { o: ['item-x'] }), sec: [S, L('docs', 'implementação', { o: ['item-x'] }), C] },
};
for (const row of specRows('rastreio-origem-defeito', 'AC-9')) {
  test(`AC-9.${row.ex}: ${row['doc antes']} + ${row.entrada}`, () => {
    const b = AC9[row.ex];
    assert.ok(b, `no builder for row ${row.ex}`);
    if (b.throws) {
      assert.throws(() => writeOrigem(b.doc, b.line), (err) => !/NotImplemented/.test(err.message));
      return;
    }
    const out = writeOrigem(b.doc, b.line);
    if (b.same) assert.equal(out, b.doc);
    assert.equal(outside(out), outside(b.doc));
    if (b.sec) assert.deepEqual(sectionLines(out), b.sec);
    if (b.after) {
      const sec = sectionLines(out);
      for (const l of b.keep) assert.ok(sec.includes(l));
      assert.ok(sec.indexOf(b.after[1]) > sec.indexOf(b.after[0]));
    }
    if (b.atEnd) assert.ok(out.trimEnd().endsWith(b.sec[0]));
    if (row.ex === 'a') assert.ok(out.indexOf('## Origem') < out.indexOf('## Em resumo'));
    assert.equal(writeOrigem(out, b.line), out, 'same line again changes nothing');
  });
}

// ---------------------------------------------------------------- R-2
test('R-2: writeOrigem keeps the other sources and the text outside ## Origem (generated cases)', () => {
  let seed = 12345;
  const rnd = (n) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed % n);
  const FONTES = ['specs', 'docs', 'backfill', 'correção'];
  const CLASSES = ['regressão', 'implementação', 'lacuna-de-spec', 'externa'];
  const mk = (f) => {
    const cl = CLASSES[rnd(4)];
    const o = cl === 'externa' ? [] : [`item-${'abc'[rnd(3)]}`];
    return L(f, cl, { o, c: f === 'correção' ? 'alta' : ['alta', 'média', 'baixa'][rnd(3)], m: `motivo gerado ${rnd(1000)}` });
  };
  for (let i = 0; i < 40; i++) {
    const present = FONTES.filter(() => rnd(2));
    const lines = present.map(mk);
    if (rnd(3) === 0) lines.splice(rnd(lines.length + 1), 0, 'linha inválida gerada');
    const before = `# Fix ${i}\n\n## Especificações\n\ntexto ${rnd(99)}\n\n`;
    const after = rnd(2) ? `\n## Em resumo\n\nresumo ${rnd(99)}\n` : '';
    const doc = `${before}${lines.length || rnd(2) ? `## Origem\n${lines.join('\n')}\n` : ''}${after}`;
    const f = FONTES[rnd(4)];
    const line = mk(f);
    const out = writeOrigem(doc, line);
    const others = (d) => parseOrigem(d).entries.filter((e) => e.fonte !== f);
    assert.deepEqual(others(out), others(doc), `case ${i}: other sources kept`);
    assert.equal(outside(out), outside(doc), `case ${i}: text outside kept`);
    assert.equal(parseOrigem(out).entries.filter((e) => e.fonte === f).length, 1);
  }
});

// ---------------------------------------------------------------- gate round 1 (folded)
test('rastreio-origem-defeito AC-1: an evidência token outside the forms (sha, caminho:linha, AC-n, root link) makes the line invalid', () => {
  const prose = L('docs', 'externa', { e: 'o cliente reclamou no suporte ontem' });
  const r = parseOrigem(docWith([prose]));
  assert.equal(r.entries.length, 0);
  assert.equal(r.invalid[0].reason, 'fora do formato');
  for (const e of ['abc1234', 'ABC1234', '1234567890123', 'server/src/a.ts:12', 'server/src/a.ts:12-30', 'AC-3', '[okf](/knowledge/okf.md)', 'abc1234, AC-3, [okf](/knowledge/okf.md)']) {
    assert.equal(parseOrigem(docWith([L('docs', 'externa', { e })])).entries.length, 1, e);
  }
  for (const e of ['abc1234 e mais', 'abc12', 'AC-', 'http://x.y/z', '[okf](knowledge/okf.md)', 'abc1234, o log mostrou']) {
    assert.equal(parseOrigem(docWith([L('docs', 'externa', { e })])).entries.length, 0, e);
  }
});

test('rastreio-origem-defeito AC-3: an uppercase sha goes through the existence check like a lowercase one', () => {
  const asked = [];
  const ctx = ctxOf({ shaExists: (s) => { asked.push(s); return false; } });
  const probs = (e) => origemProblems(docWith([V('externa', { e })]), ctx);
  assert.notDeepEqual(probs('ABCDEF1'), []);
  assert.deepEqual(probs('ABCDEF1'), probs('abcdef1'));
  assert.ok(asked.includes('ABCDEF1'), 'shaExists was never asked about the uppercase sha');
});

test('rastreio-origem-defeito AC-3: an index.md is not an item doc — slugHasDoc("index") is false, a dated doc counts', () => {
  const root = makeRepo({ 'docs/fixes/index.md': '# Fixes\n', 'docs/features/index.md': '# Features\n', 'docs/hotfixes/index.md': '# Hotfixes\n', 'docs/fixes/2026-11-02-item-x.md': '# x\n' });
  const c = origemContext({ cwd: root });
  assert.equal(c.slugHasDoc('index'), false);
  assert.equal(c.slugHasDoc('item-x'), true);
  assert.equal(c.slugHasDoc('2026-11-02-item-x'), false);
});

for (const type of ['fix', 'hotfix']) {
  test(`rastreio-origem-defeito AC-9: writeOrigem on a doc seeded from the ${type} template leaves no placeholder bullet`, () => {
    const tpl = readFileSync(new URL(`../../docs/templates/${type}.md`, import.meta.url), 'utf8');
    assert.ok(tpl.includes('_(preenchido pelo origin-tracer)_'), 'the template carries the placeholder');
    const one = writeOrigem(tpl, D);
    assert.deepEqual(origemProblems(one, ctxOf()), []);
    assert.ok(!one.includes('_(preenchido pelo origin-tracer)_'), 'placeholder left after write');
    assert.equal(outside(one), outside(tpl));
    const two = writeOrigem(one, S);
    assert.deepEqual(parseOrigem(two).entries.map((e) => e.fonte), ['docs', 'specs']);
    assert.deepEqual(origemProblems(two, ctxOf()), []);
  });
}

test('rastreio-origem-defeito AC-9: a placeholder bullet is replaced in place, and dropped when the section already has entries', () => {
  const PH = '- _(preenchido pelo origin-tracer)_';
  assert.deepEqual(sectionLines(writeOrigem(docWith([PH], { comment: CMT }), D)), [CMT, D]);
  assert.deepEqual(sectionLines(writeOrigem(docWith([S, PH]), D)), [S, D]);
  assert.deepEqual(sectionLines(writeOrigem(docWith([S, INV]), D)), [S, D, INV]);
});
