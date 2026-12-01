// Item mobile-expo-fundacao, ACs 11 and 12 — the pipeline sees the `native` risk
// axis (by path, by the entry's riskAxes, by content through contentAxes) and
// routes the `mobile-platform` lens (never foldable). The approved example rows
// are the cases (specRows); each cell is read by a small interpreter.
// Run: node --test .claude/hooks/mobile-risk-lens.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadPackages } from './packages.mjs';
import { riskAxes, tierFor } from './risk-paths.mjs';
import { lensesFor } from './gate-mechanic.mjs';
import { FOLDABLE_LENSES } from './gate-stats.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const spans = (s) => [...String(s).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const list = (s) => String(s).split(/\s*,\s*/).filter(Boolean);
const registry = () => {
  const reg = loadPackages(REPO).entries;
  const mobile = reg.find((e) => e.id === 'mobile');
  assert.ok(mobile, `the registry has a mobile entry: ${JSON.stringify(reg.map((e) => e.id))}`);
  return reg;
};

// ------------------------------------------------------------------ AC-11

const ownRows = specRows('mobile-expo-fundacao', 'AC-11');
const row11 = (ex) => ownRows.find((r) => r.ex === ex);

for (const row of ownRows) {
  test(`AC-11.${row.ex}: riskAxes/tierFor ${row['arquivo alterado']} · ${row['conteúdo']} → ${row['esperado: eixos']}`, () => {
    const reg = registry();
    const want = row['esperado: eixos'];
    if (row.ex === 'ab') {
      const [a, v] = row['arquivo alterado'].match(/\(\w+\)/g).map((m) => m.slice(1, -1));
      const [tierA, tierV] = spans(want);
      const axesOf = (r) => riskAxes(spans(r['arquivo alterado']), () => spans(r['conteúdo']).join('\n'), reg);
      assert.equal(tierFor(axesOf(row11(a))), tierA, `tier of (${a})`);
      assert.equal(tierFor(axesOf(row11(v))), tierV, `tier of (${v})`);
      return;
    }
    const files = spans(row['arquivo alterado']);
    const content = Object.fromEntries(files.map((f) => [f, '']));
    let deleted = [];
    if (row.ex === 'aa') {
      // the cell names three files and a content (`$transaction(`) that sits in a fourth, server file
      const [app, schema, hook, tx] = files;
      files.length = 0;
      files.push(app, schema, hook, 'server/src/x/tx.service.ts');
      content['server/src/x/tx.service.ts'] = tx;
    } else if (row.ex === 't') {
      content[files[0]] = `import {\n  a,\n  b,\n${spans(row['conteúdo'])[0]}\n`;
    } else if (row['conteúdo'] !== 'qualquer' && row['conteúdo'] !== '—') {
      for (const f of files) content[f] = spans(row['conteúdo']).join('\n');
    }
    if (row.ex === 'z') deleted = [files[0]];
    const axes = riskAxes(files, (f) => (deleted.includes(f) ? null : (content[f] ?? '')), reg);
    const wantAxes = /^nenhum/.test(want.trim()) ? [] : row.ex === 'aa' ? list(spans(want)[0]) : [spans(want)[0]];
    assert.deepEqual(axes, wantAxes, 'risk axes');
    assert.equal(tierFor(axes), wantAxes.length ? 'full' : 'reduced', 'tier');
  });
}

// ------------------------------------------------------------------ AC-12

for (const row of specRows('mobile-expo-fundacao', 'AC-12')) {
  test(`AC-12.${row.ex}: lensesFor ${row.arquivos} [${row['eixos']}] ${row.tier} → ${row['esperado: lentes']}`, () => {
    const want = list(spans(row['esperado: lentes'])[0]);
    if (row.ex === 'h') {
      assert.deepEqual([...FOLDABLE_LENSES], want, 'FOLDABLE_LENSES');
      assert.ok(!FOLDABLE_LENSES.includes('mobile-platform'), 'mobile-platform is not foldable');
      return;
    }
    const files = spans(row.arquivos);
    const axes = row['eixos'].trim() === '—' ? [] : spans(row['eixos']);
    const tier = spans(row.tier)[0];
    assert.deepEqual(lensesFor({ axes, files, tier, registry: registry() }), want);
  });
}

test('mobile-expo-fundacao AC-11: a subpath import of a device module raises the native axis', () => {
  const reg = registry();
  for (const text of [
    'import * as FS from "expo-file-system/legacy";\n',
    "import { x } from 'expo-notifications/build/x';\n",
    "const S = require('expo-secure-store/build/SecureStore');\n",
    "jest.mock('@react-native-async-storage/async-storage/jest/async-storage-mock');\n",
  ]) {
    const axes = riskAxes(['mobile/src/files.ts'], () => text, reg);
    assert.deepEqual(axes, ['native'], text);
    assert.equal(tierFor(axes), 'full', text);
  }
});

test('mobile-expo-fundacao AC-11: a module whose name only starts with a listed one raises no axis', () => {
  const reg = registry();
  for (const text of [
    "import x from 'expo-file-system-extra';\n",
    'import x from "expo-linkingx/legacy";\n',
    "// see 'expo-notifications/build\nconst a = 'b';\n",
  ]) {
    const axes = riskAxes(['mobile/src/files.ts'], () => text, reg);
    assert.deepEqual(axes, [], text);
    assert.equal(tierFor(axes), 'reduced', text);
  }
});
