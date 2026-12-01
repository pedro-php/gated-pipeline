// Fix test-redundancy-reduce — the unique-kill signal: Stryker configs keep every
// matcher (AC-26), uniqueKills classes (AC-27, R-4), uniqueKillLine in the FACTS (AC-28).
// The approved example rows are the cases (specRows). Run: node --test .claude/hooks/unique-kills.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

import { gateStrykerOptions } from './stryker-gate-options.mjs';
import { mechanicFailed } from './gate-mechanic.mjs';
import { uniqueKills, uniqueKillLine } from './unique-kills.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const none = (cell) => /^\((nenhum|nenhuma)/.test(String(cell).trim());

// ------------------------------------------------------------------- AC-26

for (const row of specRows('test-redundancy-reduce', 'AC-26')) {
  test(`AC-26.${row.ex}: ${row.config} → disableBail ${row['esperado: disableBail']}`, async () => {
    const resolved = row.config.startsWith('gateStrykerOptions')
      ? gateStrykerOptions({})
      : (await import(pathToFileURL(resolve(ROOT, row.config)).href)).default;
    assert.equal(String(resolved.disableBail), row['esperado: disableBail']);
  });
}

// ------------------------------------------------------------------- AC-27

const SLUG = 'exemplo-item';
const OLD_FILE = 'old.test.js';
const NEW_FILE = 'new.test.js';
const mids = (cell) => (none(cell) ? [] : (String(cell).match(/m\d/g) ?? []));
const mutantOf = (id, i, status, killedBy, coveredBy) => ({
  id,
  mutatorName: 'Mut',
  replacement: id,
  status,
  location: { start: { line: i + 1, column: 1 }, end: { line: i + 1, column: 9 } },
  ...(killedBy ? { killedBy } : {}),
  coveredBy,
});

// A synthetic report from the cells: one old test ('velho') kills the old set;
// the new tests (named by the `teste novo` cell) kill the `mata` set.
function scenario(row) {
  const cell = row['teste novo'];
  const noNew = none(cell);
  const names = [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  const moved = cell.includes('movido');
  const baseNames = ['velho', ...(moved ? ['soma zero'] : [])];
  const oldKills = mids(row['mortos pelos antigos']);
  const newKills = mids(row.mata);
  const tests = [{ id: 't0', name: 'velho' }];
  const newTests = noNew ? [] : names.map((name, i) => ({ id: `t${i + 1}`, name }));
  const newIds = newTests.map((t) => t.id);
  const status = /Timeout/.test(row.mata) ? 'Timeout' : 'Killed';
  const noKilledBy = row.mata.includes('sem killedBy');
  const all = [...new Set([...oldKills, ...newKills, ...(cell.includes('cobre m1') ? ['m1'] : [])])];
  const mutants = all.map((id, i) => {
    const oldK = oldKills.includes(id);
    const newK = newKills.includes(id);
    if (!newK && !oldK) return mutantOf(id, i, 'Survived', undefined, newIds);
    if (newK && (status === 'Timeout' || noKilledBy)) return mutantOf(id, i, status, noKilledBy ? [] : undefined, newIds);
    const by = [...(oldK ? ['t0'] : []), ...(newK ? newIds : [])];
    return mutantOf(id, i, 'Killed', by, by);
  });
  const testFiles = {
    [OLD_FILE]: { tests },
    ...(newTests.length ? { [NEW_FILE]: { tests: newTests } } : {}),
  };
  return {
    report: { schemaVersion: '2', thresholds: { high: 80, low: 60 }, files: { 'src/soma.js': { language: 'javascript', source: '', mutants } }, testFiles },
    opts: { baseNames, slug: SLUG, existing: cell.includes('já existia') || moved ? [OLD_FILE, NEW_FILE] : [OLD_FILE] },
    names: cell.startsWith('título') ? ['${row.ex} soma'] : names,
    noNew,
  };
}

for (const row of specRows('test-redundancy-reduce', 'AC-27')) {
  test(`AC-27.${row.ex}: ${row['teste novo']} → ${row['esperado: classe']}`, () => {
    const { report, opts, names, noNew } = scenario(row);
    const out = uniqueKills(report, opts);
    assert.ok(Array.isArray(out));
    const want = row['esperado: classe'];
    if (none(want)) {
      assert.deepEqual(out, []);
      return;
    }
    assert.equal(out.length, noNew ? 0 : names.length);
    for (const name of names) {
      const e = out.find((x) => x.name === name);
      assert.ok(e, `entry for ${name}`);
      assert.equal(e.classe, want);
      assert.equal(e.file, NEW_FILE);
    }
  });
}

// --------------------------------------------------------------------- R-4

test('R-4: a new test killing a mutant outside the old union is never redundante', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let n = 0; n < 200; n++) {
    const pick = () => ['m1', 'm2', 'm3', 'm4', 'm5'].filter(() => rnd() < 0.5);
    const oldKills = pick();
    const newKills = pick();
    const row = {
      ex: 'r',
      'teste novo': '`soma zero`',
      mata: newKills.length ? newKills.join(' · ') : '(nenhum)',
      'mortos pelos antigos': oldKills.length ? oldKills.join(' · ') : '(nenhum)',
    };
    const { report, opts } = scenario(row);
    const [e] = uniqueKills(report, opts);
    const outside = newKills.some((k) => !oldKills.includes(k));
    if (outside) assert.notEqual(e.classe, 'redundante', `${oldKills} / ${newKills}`);
    else if (newKills.length) assert.equal(e.classe, 'redundante', `${oldKills} / ${newKills}`);
  }
});

// ------------------------------------------------------------------- AC-28

// Entry shape (Interface gap, see the report): { file, name, classe, mutantFiles }
// with the repo files of the mutants the test kills; `readFile(rel)` feeds riskAxes.
for (const row of specRows('test-redundancy-reduce', 'AC-28')) {
  test(`AC-28.${row.ex}: ${row.classe} → ${row['esperado: FATOS contém']}`, () => {
    const absent = row.classe.startsWith('(relatório');
    const killed = none(row['arquivo do mutante morto']) ? null : row['arquivo do mutante morto'].split(',')[0];
    const withConta = String(row['arquivo do mutante morto']).includes('com `contaId`');
    const readFile = (rel) => (rel === killed && withConta ? 'const contaId = 1;' : 'export const x = 1;');
    const entry = absent ? null : { file: 'server/src/x.spec.ts', name: 'soma zero', classe: row.classe, mutantFiles: [killed] };
    const line = uniqueKillLine(entry, readFile);
    const want = row['esperado: FATOS contém'];
    if (none(want)) assert.ok(!line, `no line, got ${line}`);
    else assert.ok(String(line).includes(want), `${line} should contain ${want}`);
    const lines = line ? [line] : [];
    const failed = mechanicFailed({ commands: [], greps: {}, uniqueKills: lines });
    assert.equal(failed, row['esperado: mechanicFailed'] === 'sim');
  });
}
