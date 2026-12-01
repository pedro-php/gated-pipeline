// Item mobile-expo-fundacao AC-4 — the stage guard applies the AC-3 class to mobile/.
// Observed like guard-stage.test.mjs: node guard-stage.mjs with the hook JSON payload;
// the observable is the denial output.
// Run: node --test .claude/hooks/mobile-guard-stage.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { makeRepo, hook, write } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const code = (s) => [...String(s).matchAll(/`([^`]*)`/g)][0]?.[1] ?? String(s).trim();
const DECISION = { negado: 'deny', permitido: 'allow' };
const contentFor = (p) => (/\.(test|spec)\.[jt]sx?$/.test(p) ? "it('a', () => {});\n" : /\.json$/.test(p) ? '{}\n' : 'export const a = 1;\n');

for (const row of specRows('mobile-expo-fundacao', 'AC-4')) {
  test(`AC-4.${row.ex}: guard-stage in ${row['estágio']} — Write ${row['path escrito (Write)']} is ${row['esperado']}`, () => {
    const root = makeRepo();
    temps.push(root);
    write(root, '.claude/state/current.json', JSON.stringify({ item: 'x', slug: 'x', type: 'fix', stage: code(row['estágio']), touched: new Date().toISOString() }, null, 2));
    const target = code(row['path escrito (Write)']);
    assert.equal(existsSync(join(root, target)), false, 'a Write in the rows is of a new file');
    const r = hook(root, 'guard-stage.mjs', { tool_name: 'Write', tool_input: { file_path: join(root, target), content: contentFor(target) } });
    assert.equal(r.status, 0, `the hook runs: ${r.stderr}`);
    assert.equal(r.decision, DECISION[row['esperado'].trim()], `${row['esperado']} expected: ${r.reason}`);
  });
}
