// Fix test-weight-reduce — the parsers of `test-weight.mjs`: testBodies (AC-1),
// normalizeBody (AC-2), mockSurface (AC-3) and weighFile (AC-10). The approved
// example rows are the cases (specRows); nothing of a row is copied here.
// Run: node --test .claude/hooks/test-weight-parse.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import { testBodies, normalizeBody, mockSurface, weighFile } from './test-weight.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

// Cell conventions of the spec: ` ⏎ ` is a line break, `·` separates list
// items in order, `(nenhum)` / `(nenhuma)` / `(vazio)` is the empty list.
const text = (cell) => String(cell).replaceAll(' ⏎ ', '\n');
const list = (cell) => (/^\((nenhum|nenhuma|vazio)\)$/.test(String(cell).trim()) ? [] : String(cell).split(' · '));
const yes = (cell) => {
  assert.ok(cell === 'sim' || cell === 'não', `a yes/no cell: ${cell}`);
  return cell === 'sim';
};

// ------------------------------------------------------------------- AC-1

for (const row of specRows('test-weight-reduce', 'AC-1')) {
  const want = row['esperado: chaves'];
  test(`AC-1.${row.ex}: testBodies(${row.texto}) → ${want}`, () => {
    const source = text(row.texto);
    if (want === 'não analisável') {
      assert.throws(() => testBodies(source), /não analisável/);
      return;
    }
    const bodies = testBodies(source);
    assert.ok(Array.isArray(bodies), 'testBodies returns an array');
    assert.deepEqual(
      bodies.map((b) => b.key),
      list(want),
    );
  });
}

// ------------------------------------------------------------------- AC-2

for (const row of specRows('test-weight-reduce', 'AC-2')) {
  const want = yes(row['esperado: iguais']);
  test(`AC-2.${row.ex}: normalizeBody(${row['corpo a']}) ${want ? '===' : '!=='} normalizeBody(${row['corpo b']})`, () => {
    const a = normalizeBody(text(row['corpo a']));
    const b = normalizeBody(text(row['corpo b']));
    assert.equal(a === b, want, `normalized a: ${JSON.stringify(a)}\nnormalized b: ${JSON.stringify(b)}`);
  });
}

// ------------------------------------------------------------------- AC-3

for (const row of specRows('test-weight-reduce', 'AC-3')) {
  test(`AC-3.${row.ex}: mockSurface(${row.texto}) → ${row['esperado: caminho']} ${row['esperado: real']}`, () => {
    const surface = mockSurface(text(row.texto));
    assert.ok(Array.isArray(surface), 'mockSurface returns an array');
    assert.equal(surface.length, 1, `one mocked path: ${JSON.stringify(surface)}`);
    const [m] = surface;
    assert.equal(m.path, row['esperado: caminho']);
    assert.equal(m.real, row['esperado: real']);
    assert.deepEqual(m.names, list(row['esperado: nomes']));
    assert.deepEqual(m.specials, list(row['esperado: especiais']));
  });
}

// ------------------------------------------------------------------ AC-10

for (const row of specRows('test-weight-reduce', 'AC-10')) {
  test(`AC-10.${row.ex}: weighFile(${row.nome}, ${row.texto})`, () => {
    const w = weighFile(row.nome, text(row.texto));
    assert.equal(w.lines, Number(row['esperado: lines']), 'lines');
    assert.equal(w.preamble, Number(row['esperado: preamble']), 'preamble');
    assert.equal(w.tests, Number(row['esperado: tests']), 'tests');
    assert.equal(w.mutantFile, yes(row['esperado: mutantFile']), 'mutantFile');
  });
}
