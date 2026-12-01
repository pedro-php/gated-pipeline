// Fix gate-followups — Defeito 4, windows after merging `development`:
//   AC-10  `gate-diff.mjs weakened`: in a window whose photographs have
//          different, non-null bases, a path the item had not changed at the
//          `from` photograph is compared from the new base to `to`, and is in
//          `viaMerge` when `development` changed it between the bases; a path
//          the item had changed is compared as before
//   AC-11  `gate-diff.mjs lines` applies the same rule to the fix diff
//
// Runners over the approved rows (spec-rows/gate-followups.json). Each row is
// a real run: an item walked by `wf.mjs` to round 1, `development` advanced
// and merged in the middle, round 2 opened; `gate.bases` holds the fork point
// of each photograph (the value AC-9 records — written here so this file pins
// gate-diff alone).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-followups-window.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  newItem,
  toValidation,
  openRound,
  mergeBase,
  advanceDev,
  mergeDev,
  diffCli,
  git,
  write,
  read,
  state,
  patchState,
  spans,
  onlyCode,
  cleanup,
  SPEC_BASE,
  OWN_CASE,
  dropLine,
  sourceBody,
  rewriteLines,
  viaMergePaths,
} from './gate-followups-kit.test.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
after(cleanup);

const IDIOM = onlyCode(specRows('gate-followups', 'AC-6').find((r) => /^`[^`]+`$/.test(String(r['linha acrescentada']).trim()))['linha acrescentada']);
const VITE = (include) => `export default { test: { include: ${JSON.stringify(include)} } };\n`;
const isConfig = (p) => /(^|\/)(jest|vite|vitest)[\w.-]*\.config\.[cm]?[jt]s$/.test(p);
const isSource = (p) => /\.service\.ts$/.test(p);
const baseOf = (p) => (isConfig(p) ? VITE(['src/**/*.test.tsx']) : isSource(p) ? sourceBody(12) : SPEC_BASE);
const yes = (cell) => /^sim\b/.test(String(cell).trim());

// "o item mudou antes do merge" → whether the file is on `development` from
// the start, and the item's change before round 1.
function before(root, path, cell) {
  const c = String(cell).trim();
  if (c === 'não' || /^não \(criado depois do merge\)$/.test(c)) return;
  assert.equal(c, 'sim', `"o item mudou antes do merge" understood: ${cell}`);
  if (isSource(path)) rewriteLines(root, path, 6, 6, 'i');
  else write(root, path, read(root, path) + OWN_CASE);
}

// "o que o development trouxe" → { merge: false } or the change on development
// and how a conflict resolves.
function devChange(path, cell) {
  const c = String(cell).trim();
  if (/^nada \((sem merge: )?bases iguais\)$/.test(c)) return { merge: false };
  if (c === 'nada') return { merge: true, apply: () => {} };
  if (/^removeu um `expect\(`/.test(c)) return { merge: true, apply: (r) => dropLine(r, path, 'expect(1)'), noBases: /sem base gravada/.test(c) };
  if (/^arquivo novo com `it\.skip\(`$/.test(c)) return { merge: true, apply: (r) => write(r, path, "it.skip('x', () => {\n  expect(1).toBe(1);\n});\n") };
  if (/^apagou o arquivo/.test(c)) return { merge: true, apply: (r) => rmSync(join(r, path)), resolve: (r) => git(r, ['rm', '-q', '--ignore-unmatch', path]) };
  if (c === 'mudou a config de teste') return { merge: true, apply: (r) => write(r, path, VITE(['src/**/*.test.tsx', 'src/**/*.spec.tsx'])) };
  const range = /^linhas? (\d+)(?:–(\d+))?$/.exec(c);
  if (range) return { merge: true, apply: (r) => rewriteLines(r, path, Number(range[1]), Number(range[2] ?? range[1]), 'd') };
  return assert.fail(`"o development trouxe" understood: ${cell}`);
}

// "o item depois do merge" → the item's change after the merge.
function afterMerge(root, path, cell) {
  const c = String(cell).trim();
  if (c === 'nada') return;
  if (c === 'removeu outro `expect(`') return dropLine(root, path, 'expect(2)');
  if (c === 'removeu um `expect(` próprio') return dropLine(root, path, 'expect(9)');
  if (c === 'removeu um `expect(`') return dropLine(root, path, 'expect(1)');
  if (c === 'apagou o arquivo') return rmSync(join(root, path));
  if (c === 'criou com o idioma') return write(root, path, [IDIOM, "suite('x', () => {", "  it('y', () => {", '    expect(1).toBe(1);', '  });', '});', ''].join('\n'));
  const line = /^mudou a linha (\d+)$/.exec(c);
  if (line) return rewriteLines(root, path, Number(line[1]), Number(line[1]), 'a');
  return assert.fail(`"o item depois do merge" understood: ${cell}`);
}

// The whole run of a row: round 1 → (merge) → round 2, bases recorded.
function scenario({ path, itemBefore, dev, itemAfter }) {
  const onDev = !/^não \(criado depois do merge\)$/.test(String(itemBefore).trim()) && !/^arquivo novo/.test(String(dev).trim());
  const { root } = newItem(onDev ? { [path]: baseOf(path) } : {});
  before(root, path, itemBefore);
  toValidation(root);
  openRound(root);
  const bf = mergeBase(root);
  const d = devChange(path, dev);
  if (d.merge) {
    advanceDev(root, (r) => {
      d.apply(r);
      write(r, 'docs/nota-de-development.md', '# nota\n');
    });
    mergeDev(root, d.resolve ?? null);
  }
  afterMerge(root, path, itemAfter);
  openRound(root);
  const bt = mergeBase(root);
  assert.equal(state(root)?.gate?.round, 2, 'fixture: round 2 is open');
  if (d.merge) assert.notEqual(bt, bf, 'fixture: the merge moved the fork point');
  else assert.equal(bt, bf, 'fixture: no merge, same fork point');
  patchState(root, (s) => {
    if (d.noBases) delete s.gate.bases;
    else s.gate.bases = [bf, bt];
  });
  return root;
}

// ---------------------------------------------------------------------- AC-10

const kindsOf = (hits) => [...new Set(hits.map((h) => h.kind))].sort();

for (const row of specRows('gate-followups', 'AC-10')) {
  test(`AC-10.${row.ex}: ${row.arquivo} · antes ${row['o item mudou antes do merge']} · development ${row['o que o `development` trouxe']} · depois ${row['o item depois do merge']} → ${row['esperado: acusações']}, viaMerge ${row['esperado: em `viaMerge`']}`, { timeout: 300000 }, () => {
    const path = onlyCode(row.arquivo);
    const root = scenario({ path, itemBefore: row['o item mudou antes do merge'], dev: row['o que o `development` trouxe'], itemAfter: row['o item depois do merge'] });
    const r = diffCli(root, ['weakened']);
    assert.ok(r.json && Array.isArray(r.json.hits), `gate-diff weakened prints its hits: ${r.stderr}${r.stdout}`);
    const hits = r.json.hits.filter((h) => h.path === path);
    const want = String(row['esperado: acusações']).trim();
    if (want === 'nenhuma') assert.deepEqual(hits, [], 'no hit for the path');
    else {
      const kind = spans(want)[0];
      assert.ok(kind, `kind in a code span: ${want}`);
      assert.deepEqual(kindsOf(hits), [kind], `only ${kind}: ${JSON.stringify(hits)}`);
      if (/só na linha do item/.test(want)) {
        assert.equal(hits.length, 1, `one hit, the item's: ${JSON.stringify(hits)}`);
        assert.match(hits[0].text, /expect\(2\)/, `the item's removed line: ${JSON.stringify(hits[0])}`);
      }
    }
    const via = viaMergePaths(r.json);
    assert.equal(via.includes(path), yes(row['esperado: em `viaMerge`']), `viaMerge: ${JSON.stringify(r.json.viaMerge)}`);
  });
}

// ---------------------------------------------------------------------- AC-11

for (const row of specRows('gate-followups', 'AC-11')) {
  test(`AC-11.${row.ex}: ${row.arquivo} · antes ${row['o item mudou antes do merge']} · development ${row['o `development` trouxe']} · depois ${row['o item depois do merge']} → em files ${row['esperado: em `files`']}, faixas ${row['esperado: faixas']}`, { timeout: 300000 }, () => {
    const path = onlyCode(row.arquivo);
    const root = scenario({ path, itemBefore: row['o item mudou antes do merge'], dev: row['o `development` trouxe'], itemAfter: row['o item depois do merge'] });
    const r = diffCli(root, ['lines']);
    assert.ok(r.json && Array.isArray(r.json.files), `gate-diff lines prints files: ${r.stderr}${r.stdout}`);
    const file = r.json.files.find((f) => f.path === path);
    if (yes(row['esperado: em `files`'])) {
      assert.ok(file, `${path} in files: ${JSON.stringify(r.json.files.map((f) => f.path))}`);
      assert.deepEqual(file.ranges, JSON.parse(onlyCode(row['esperado: faixas'])), 'ranges');
    } else assert.equal(file, undefined, `${path} not in files: ${JSON.stringify(file)}`);
  });
}
