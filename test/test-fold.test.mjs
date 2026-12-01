// Fix test-redundancy-reduce, run `fold` — moduleOf (AC-8), foldHits (AC-9),
// justifiedTestFiles (AC-10), itemIdsIn (AC-13), appendOnlyProblems (AC-16) and
// the rules R-1, R-2, R-5, R-6, R-7. The approved example rows are the cases.
// Run: node --test .claude/hooks/test-fold.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import { moduleOf, foldHits, justifiedTestFiles, itemIdsIn, appendOnlyProblems } from './test-fold.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

// Cell conventions: ` ⏎ ` is a line break, ` · ` separates list items,
// `(nenhum)` / `(vazio)` / `(módulo nulo)` is the empty list or value.
// foldHits takes `added` and `before` as repo-relative path arrays, `exists`
// as a predicate over paths (sources and surviving tests) and `justified` as
// an array of paths; it returns an array of hit strings.
const NONE = /^\((nenhum|nenhuma|vazio|módulo nulo)\)$/;
const list = (cell) => (NONE.test(String(cell).trim()) ? [] : String(cell).split(' · '));
const dirOf = (rel) => rel.slice(0, rel.lastIndexOf('/'));
const yes = (cell) => {
  assert.ok(cell === 'sim' || cell === 'não', `a yes/no cell: ${cell}`);
  return cell === 'sim';
};
const globsOf = (cell) => (String(cell).match(/[\w./*-]+\.spec\.ts/g) ?? []).map((files) => ({ files, module: true }));

// ------------------------------------------------------------------- AC-8

for (const row of specRows('test-redundancy-reduce', 'AC-8')) {
  test(`AC-8.${row.ex}: moduleOf(${row.arquivo}) → ${row['esperado: módulo']}`, () => {
    const dir = dirOf(row.arquivo);
    const known = new Set(list(row['fontes no diretório']).map((f) => `${dir}/${f}`));
    const registry = globsOf(row.registro);
    const want = row['esperado: módulo'] === '(nenhum)' ? null : row['esperado: módulo'];
    assert.equal(moduleOf(row.arquivo, { exists: (p) => known.has(p), registry }), want);
  });
}

// ------------------------------------------------------------------- AC-9

for (const row of specRows('test-redundancy-reduce', 'AC-9')) {
  test(`AC-9.${row.ex}: foldHits(${row['arquivo adicionado']}) → ${row['esperado: acerto']}`, () => {
    const cell = row['arquivo adicionado'];
    const added = cell.startsWith('(') ? [] : [cell.split(',')[0]];
    const dir = added.length ? dirOf(added[0]) : 'server/src/chat';
    const moduleCell = row['arquivos do módulo no merge-base, ainda na árvore'];
    const deleted = /apagado na árvore/.test(moduleCell);
    const names = deleted ? ['send.service.spec.ts'] : list(moduleCell);
    const before = names.map((n) => `${dir}/${n}`);
    const known = new Set();
    // the module's source, present in the tree (absent for a null module)
    const nullModule = /módulo nulo/.test(moduleCell) || (added.length > 0 && added[0].endsWith('.mjs'));
    if (added.length && !nullModule) known.add(dir.endsWith('webhooks') ? `${dir}/webhooks.module.ts` : `${dir}/send.service.ts`);
    if (!deleted) for (const b of before) known.add(b);
    const registry = dir.endsWith('webhooks') ? [{ files: 'server/src/webhooks/webhooks.captura*.spec.ts', module: true }] : [];
    const justified = yes(row.justificado) ? added : [];
    const hits = foldHits({ added, before, exists: (p) => known.has(p), registry, justified });
    assert.deepEqual(hits, list(row['esperado: acerto']));
  });
}

// ------------------------------------------------------------------ AC-10

const unwrap = (line) => {
  const dbl = /^`` (.*) ``( seguido de três espaços)?$/.exec(line);
  if (dbl) return dbl[1] + (dbl[2] ? '   ' : '');
  const one = /^`(.*)`$/.exec(line);
  return one ? one[1] : line;
};

for (const row of specRows('test-redundancy-reduce', 'AC-10')) {
  test(`AC-10.${row.ex}: justifiedTestFiles → ${row['esperado: arquivos justificados']}`, () => {
    const cell = row['seção no doc'];
    const body = cell.startsWith('(') ? '' : cell.split(' ⏎ ').map(unwrap).join('\n');
    const doc = `# Fix: exemplo\n\n## Especificações\n\ntexto\n\n${body}\n\n## Regras\n- R-1\n`;
    const got = justifiedTestFiles(doc);
    assert.deepEqual(
      got.map((g) => g.file),
      list(row['esperado: arquivos justificados']),
    );
    for (const g of got) assert.match(g.motivo, /\S/);
  });
}

test('AC-10: only the first section counts and a repeated path counts once', () => {
  const doc = [
    '## Arquivos de teste novos',
    '- `a/x.spec.ts` — um',
    '- `a/x.spec.ts` — dois',
    '',
    '## Arquivos de teste novos',
    '- `b/y.spec.ts` — fora da primeira',
  ].join('\n');
  assert.deepEqual(
    justifiedTestFiles(doc).map((g) => g.file),
    ['a/x.spec.ts'],
  );
});

// ------------------------------------------------------------------ AC-13

for (const row of specRows('test-redundancy-reduce', 'AC-13')) {
  test(`AC-13.${row.ex}: itemIdsIn(${row.texto}) → ${row['esperado: ids']}`, () => {
    const cell = String(row.texto);
    const source = NONE.test(cell) ? '' : cell.slice(1, cell.lastIndexOf('`'));
    const existing = yes(row['arquivo existia na base']);
    const got = itemIdsIn(source, { slug: 'exemplo-item', existing });
    assert.deepEqual([...got].sort(), list(row['esperado: ids']).sort());
  });
}

// ------------------------------------------------------------------ AC-16

const REL = 'server/src/chat/exemplo.spec.ts';
const cellLines = (cell) => {
  let eol = '\n';
  const lines = String(cell)
    .replace(/^harness: /, '')
    .split(' ⏎ ')
    .map((seg) => {
      const m = /^`(.*)`( com fim de linha (CRLF|LF))?$/.exec(seg);
      if (m?.[3] === 'CRLF') eol = '\r\n';
      if (seg === '(linha em branco)') return '';
      return m ? m[1] : seg;
    });
  return { lines, eol };
};

for (const row of specRows('test-redundancy-reduce', 'AC-16')) {
  test(`AC-16.${row.ex}: appendOnlyProblems → ${row['esperado: problemas']}`, () => {
    let reference = null;
    let next;
    let refLines = [];
    if (row['referência'] !== '(nula)') {
      const r = cellLines(row['referência']);
      refLines = r.lines;
      reference = r.lines.join(r.eol);
    }
    if (row['próximo'].startsWith('o mesmo')) {
      const [head, ...tail] = row['próximo'].split(' ⏎ ');
      const lines = [...refLines];
      const ins = /com `(.*)` inserido antes do `(.*)`/.exec(head);
      if (ins) lines.splice(lines.findIndex((l) => l.trim().startsWith(ins[2])), 0, ins[1]);
      for (const t of tail) lines.push(cellLines(t).lines[0]);
      next = lines.join('\n');
    } else {
      const n = cellLines(row['próximo']);
      next = n.lines.join(n.eol);
    }
    assert.deepEqual(appendOnlyProblems(reference, next, REL), list(row['esperado: problemas']));
  });
}

// ------------------------------------------------------------------ rules

let seed = 20261020;
const rand = (n) => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return Math.floor(seed / 65536) % n;
};

const testLine = (i) => `it('t${i}', () => { expect(${i}).toBe(${i}) })`;

test('R-1: a new test inserted between lines of any analyzable file, touching none, is append-only', () => {
  for (let round = 0; round < 60; round++) {
    const n = 1 + rand(5);
    const wrapped = rand(2) === 1;
    const body = Array.from({ length: n }, (_, i) => testLine(i));
    const ref = wrapped ? ["import { x } from './x'", "describe('d', () => {", ...body, '})'] : ["import { x } from './x'", ...body];
    const first = wrapped ? 2 : 1;
    const last = wrapped ? ref.length - 1 : ref.length;
    const at = first + rand(last - first + 1);
    const next = [...ref.slice(0, at), `it('inedito${round}', () => { expect(x).toBeDefined() })`, ...ref.slice(at)];
    assert.deepEqual(appendOnlyProblems(ref.join('\n'), next.join('\n'), REL), [], next.join('\n'));
  }
});

test('R-2: removing any single line of a test file is never append-only', () => {
  const ref = ["import { x } from './x'", '', "describe('d', () => {", "  it('a', () => {", '    expect(x()).toBe(1)', '  })', "  it('b', () => { expect(2).toBe(2) })", '})'];
  for (let i = 0; i < ref.length; i++) {
    const next = ref.filter((_, j) => j !== i).join('\n');
    assert.notDeepEqual(appendOnlyProblems(ref.join('\n'), next, REL), [], `line ${i + 1}`);
  }
});

test('R-5: moduleOf(module + test suffix) gives the module back', () => {
  const suffixes = ['.spec.ts', '.spec.tsx', '.test.ts', '.test.tsx', '.db-spec.ts'];
  const prefixes = ['send.service', 'HomePage', 'a.b.c', 'grupo', 'x-y.z'];
  const dirs = ['server/src/chat', 'frontend/src/usuario', 'socket/src'];
  for (const dir of dirs) {
    for (const prefix of prefixes) {
      for (const s of suffixes) {
        const exists = (p) => p === `${dir}/${prefix}.ts` || p === `${dir}/${prefix}.tsx`;
        const m = moduleOf(`${dir}/${prefix}.fork${s}`, { exists, registry: [] });
        assert.equal(m, `${dir}/${prefix}`);
        assert.equal(moduleOf(m + s, { exists, registry: [] }), m);
      }
    }
  }
});

test('R-6: ids credited to an existing file are a subset of those of a new file', () => {
  const words = ['C3.a:', 'G2', 'exemplo-item', 'outro-item', 'C30', 'R-4', 'AC-7.b', ' ', 'x', 'it(', "'"];
  for (let round = 0; round < 80; round++) {
    const text = Array.from({ length: 1 + rand(10) }, () => words[rand(words.length)]).join(rand(2) ? ' ' : '');
    const slug = ['exemplo-item', 'outro-item', 'x'][rand(3)];
    const old = new Set(itemIdsIn(text, { slug, existing: true }));
    const all = new Set(itemIdsIn(text, { slug, existing: false }));
    for (const id of old) assert.ok(all.has(id), `${id} in ${JSON.stringify(text)}`);
  }
});

test('R-7: a justification only removes hits and no hit cites a justified file', () => {
  const pool = Array.from({ length: 6 }, (_, i) => `server/src/chat/send.service.n${i}z.spec.ts`);
  const before = ['server/src/chat/send.service.spec.ts'];
  const known = new Set(['server/src/chat/send.service.ts', ...before]);
  const exists = (p) => known.has(p);
  for (let round = 0; round < 40; round++) {
    const added = pool.filter(() => rand(2) === 1);
    const justified = added.filter(() => rand(2) === 1);
    const all = foldHits({ added, before, exists, registry: [], justified: [] });
    const some = foldHits({ added, before, exists, registry: [], justified });
    for (const h of some) assert.ok(all.includes(h), h);
    for (const h of some) for (const j of justified) assert.ok(!h.includes(j), `${h} cites ${j}`);
  }
});
