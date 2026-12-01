// Fix esc-funil-followups, run `hooks` — AC-5/AC-6/R-1: the summary page joins the
// justified new test files in one line, so the doc's bullets keep their room.
// Run: node --test .claude/hooks/summary-page.justificados.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import { justifiedFilesLine, renderPage, visibleText, ACHADOS_TEXT_MAX } from './summary-page.mjs';
import { decide } from './summary-facts.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const NONE = /^\((nenhum|nenhuma|vazio)\)$/;
const isNone = (cell) => NONE.test(String(cell).trim());
const asLines = (v) => (Array.isArray(v) ? v : v ? String(v).split('\n') : []);

// "frontend/x — m1 · (file vazio) — m2" | "11 arquivos, cada um com motivo de 200 caracteres"
// | "11 (motivo de 200 caracteres cada)" | "1 (motivo de 40 caracteres)"
function justifiedFrom(cell) {
  if (isNone(cell)) return [];
  const gen = /^(\d+)\D+?(\d+) caracteres/.exec(cell);
  if (gen) {
    return Array.from({ length: Number(gen[1]) }, (_, i) => ({
      file: `src/gen/arquivo-${i}.test.ts`,
      motivo: 'm'.repeat(Number(gen[2])),
    }));
  }
  return cell.split(' · ').map((c) => {
    const [file, motivo] = c.split(' — ');
    return { file: /^\(file vazio\)$/.test(file) ? '' : file, motivo };
  });
}

for (const row of specRows('esc-funil-followups', 'AC-5')) {
  test(`esc-funil-followups AC-5.${row.ex}: justificados ${row.justificados} → linhas`, () => {
    const want = isNone(row['esperado: linhas']) ? [] : [row['esperado: linhas']];
    assert.deepEqual(asLines(justifiedFilesLine({ justifiedFiles: justifiedFrom(row.justificados) })), want);
  });
}

const baseFacts = () => ({
  type: 'fix',
  base: { ref: 'development' },
  gate: { verdict: 'PASS', scope: 'all', rows: [] },
  acEvidence: [],
  missing: [],
  testLock: { blocked: 0, unlocks: [], appends: [] },
});

function achadosText(html) {
  const start = html.indexOf('<h2>Achados e próximos passos</h2>');
  assert.ok(start >= 0, 'the findings section is on the page');
  const end = html.indexOf('</section>', start);
  return visibleText(html.slice(start, end));
}

const bulletOf = (i, len) => `B${i}`.padEnd(len, 'x');

for (const row of specRows('esc-funil-followups', 'AC-6')) {
  test(`esc-funil-followups AC-6.${row.ex}: justificados ${row.justificados}, bullets ${row['bullets do doc']}`, () => {
    const [, n, len] = /^(\d+) × (\d+) caracteres/.exec(row['bullets do doc']);
    const findings = Array.from({ length: Number(n) }, (_, i) => bulletOf(i + 1, Number(len)));
    const f = { ...baseFacts(), justifiedFiles: justifiedFrom(row.justificados) };
    const html = renderPage(
      { ...f, item: 'x', flow: 2, decision: decide(f), prose: { summary: 'resumo', changed: ['mudou'], findings }, integrity: {} },
      '',
    );
    const text = achadosText(html);
    const whole = findings.filter((b) => text.includes(b)).length;
    const want = row['esperado: bullets inteiros'];
    if (want === 'os 3') assert.equal(whole, 3, 'all three bullets whole');
    else {
      assert.equal(whole, 2, 'the 1st and the 2nd whole, the 3rd cut');
      assert.ok(text.includes(findings[0]) && text.includes(findings[1]));
      assert.ok(!text.includes(findings[2]), 'the 3rd is cut');
    }
    assert.equal(row['esperado: texto da seção ≤ 1000'], 'sim');
    assert.ok(Array.from(text).length <= ACHADOS_TEXT_MAX, `section text ${Array.from(text).length} <= ${ACHADOS_TEXT_MAX}`);
  });
}

// R-1 — a fixed set of lists, written by hand.
const ok = (file, motivo = 'm') => ({ file, motivo });
const LISTS = [
  undefined,
  null,
  'not an array',
  { file: 'a' },
  42,
  [],
  [ok('a')],
  [ok('a'), ok('a')],
  [ok('a'), ok('b'), ok('c')],
  [null, undefined, 'x', 7, ok('a')],
  [null, undefined, 'x', 7, ok('a'), ok('b')],
  [ok(''), ok('a')],
  [{ file: 5 }, { file: null }, { file: ['a'] }, ok('a'), ok('b')],
  [{ file: 'a' }, { file: 'b' }],
  Array.from({ length: 30 }, (_, i) => ok(`f${i}`, 'z'.repeat(300))),
];

test('R-1: justifiedFilesLine gives at most one line; N>=2 carries the count of non-empty string files', () => {
  for (const j of LISTS) {
    const got = justifiedFilesLine({ justifiedFiles: j });
    assert.ok(got.length <= 1, `at most one line for ${JSON.stringify(j)}`);
    const n = Array.isArray(j) ? j.filter((x) => x && typeof x.file === 'string' && x.file).length : 0;
    if (n >= 2) {
      assert.deepEqual(got, [`Arquivos de teste novos justificados: ${n} (arquivos e motivos em "Arquivos de teste novos" no doc)`]);
    } else assert.equal(got.length, n);
  }
  assert.deepEqual(justifiedFilesLine({}), []);
  assert.deepEqual(justifiedFilesLine(undefined), []);
});
