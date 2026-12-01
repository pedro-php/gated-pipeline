// Fix test-redundancy-reduce, gate round 1 — regression tests for the webhooks
// areas of the real registry (decision 14, AC-5, AC-8.f/g): one `module: true`
// entry per area, in the spec order, with `helpers: true` and the webhooks
// harness, so a new area file is a fold hit; a `module: true` entry declares a
// module and asks no harness import of the area files.
// Run: node --test .claude/hooks/test-redundancy-webhooks-module.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { foldHits, moduleOf } from './test-fold.mjs';
import { globRe, harnessHits } from './test-weight.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIR = 'server/src/webhooks';
const HARNESS = `${DIR}/test-utils/webhooks-harness.ts`;
const AREAS = ['captura', 'entrega', 'servico', 'integracoes-webhooks'];
const registry = () => JSON.parse(readFileSync(resolve(ROOT, '.claude/test-harness.json'), 'utf8'));
const exists = (rel) => existsSync(resolve(ROOT, rel));
const specsInTree = () =>
  readdirSync(resolve(ROOT, DIR))
    .filter((n) => n.endsWith('.spec.ts'))
    .map((n) => `${DIR}/${n}`);

test('test-redundancy-reduce AC-8.f: the real registry declares one module entry per webhooks area, in the spec order, with the harness and helpers', () => {
  const mods = registry().filter((e) => e.module === true && e.files.startsWith(`${DIR}/`));
  assert.deepEqual(
    mods.map((e) => e.files),
    AREAS.map((a) => `${DIR}/webhooks.${a}*.spec.ts`),
  );
  for (const e of mods) {
    assert.equal(e.harness, HARNESS, e.files);
    assert.equal(e.helpers, true, e.files);
  }
});

test('test-redundancy-reduce AC-8.f: on the real registry a new webhooks area file has the area module and is a fold hit', () => {
  const reg = registry();
  const before = specsInTree();
  for (const area of AREAS) {
    const file = `${DIR}/webhooks.${area}-lote.spec.ts`;
    const mod = `${DIR}/webhooks.${area}*.spec.ts`;
    assert.equal(moduleOf(file, { exists, registry: reg }), mod, file);
    const same = before.filter((b) => globRe(mod).test(b));
    assert.ok(same.length > 0, `${mod} has test files in the tree`);
    assert.deepEqual(foldHits({ added: [file], before, exists, registry: reg }), [
      `arquivo de teste novo em módulo com testes: ${file} → ${mod} (${same.length} existentes)`,
    ]);
  }
});

test('test-redundancy-reduce AC-8.g (control): on the real registry a file of a new webhooks area has no module, and webhooks.swagger.spec.ts is in no area entry', () => {
  const reg = registry();
  assert.equal(moduleOf(`${DIR}/webhooks.nova-area.spec.ts`, { exists, registry: reg }), null);
  const swagger = `${DIR}/webhooks.swagger.spec.ts`;
  assert.deepEqual(
    reg.filter((e) => e.module === true && globRe(e.files).test(swagger)),
    [],
  );
});

test('test-redundancy-reduce AC-5.a: a `module: true` entry asks no harness import of its files; a group entry still does', () => {
  const files = { 'a/test-utils/h.ts': 'export const h = 1;\n', 'a/x.area.spec.ts': "it('a', () => {});\n" };
  const entry = { files: 'a/x.area*.spec.ts', harness: 'a/test-utils/h.ts' };
  assert.deepEqual(harnessHits(files, JSON.stringify([{ ...entry, module: true, helpers: true }])), []);
  assert.deepEqual(harnessHits(files, JSON.stringify([{ ...entry, helpers: true }])), ['sem harness: a/x.area.spec.ts']);
  // The harness itself must still exist for a module entry.
  assert.deepEqual(harnessHits({ 'a/x.area.spec.ts': '' }, JSON.stringify([{ ...entry, module: true }])), ['harness ausente: a/test-utils/h.ts']);
});
