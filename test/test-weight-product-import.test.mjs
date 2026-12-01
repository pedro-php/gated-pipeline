// Fix test-redundancy-reduce, gate round 1 (defect 10) — the literal fixtures
// of a test follow its imports into test support only (a harness, `test-utils`,
// another test file), as the helper identity does: the product code a test
// imports is not a fixture, so a product change to an imported literal (a new
// `TOUR_CATALOGO` entry) is no `contexto mudou`, while a changed support
// literal still is (AC-4 of test-weight-reduce: "do harness, seguindo o import").
// Run: node --test .claude/hooks/test-weight-product-import.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { comparePilot } from './test-weight.mjs';

const TEST = 'frontend/src/HomePage.menu.test.tsx';

// One test file that imports `name` from `spec` and uses it in its body; the
// imported module is read at `path`, with `before` and `after` as its texts.
function run({ spec, path, name, before, after }) {
  const file = `import { ${name} } from '${spec}'\nit('abre o tour', () => { expect(${name}).toBeTruthy() })\n`;
  const reader = (text) => (p) => (p === path ? text : null);
  return comparePilot({ [TEST]: file }, { [TEST]: file }, { readBefore: reader(before), readAfter: reader(after) });
}

const catalog = (ids) => `export const TOUR_CATALOGO = [${ids.map((id) => `{ id: '${id}', perm: null }`).join(', ')}]\n`;

test('test-redundancy-reduce AC-4: a product module literal a test imports is no fixture — a new entry in it is no `contexto mudou`', () => {
  assert.deepEqual(
    run({
      spec: './usuario/tourCatalog',
      path: 'frontend/src/usuario/tourCatalog.ts',
      name: 'TOUR_CATALOGO',
      before: catalog(['agenda', 'integracoes']),
      after: catalog(['agenda', 'integracoes', 'suporte']),
    }),
    [],
  );
});

test('test-redundancy-reduce AC-4: a product module above the test folder (`../perms`) is no fixture either — a changed literal in it is no `contexto mudou`', () => {
  assert.deepEqual(
    run({
      spec: '../perms',
      path: 'frontend/perms.ts',
      name: 'PERMS',
      before: "export const PERMS = ['a']\n",
      after: "export const PERMS = ['a', 'b']\n",
    }),
    [],
  );
});

test('test-redundancy-reduce AC-4 (control): a changed literal of a `test-utils` module the test imports is still `contexto mudou`', () => {
  const lit = (v) => `export const CONTA = { id: '${v}' }\n`;
  const row = { spec: './test-utils/homepage-harness', path: 'frontend/src/test-utils/homepage-harness.ts', name: 'CONTA' };
  assert.deepEqual(run({ ...row, before: lit('c1'), after: lit('c1') }), []);
  assert.deepEqual(run({ ...row, before: lit('c1'), after: lit('c2') }), ["contexto mudou: it:'abre o tour'"]);
});

test('test-redundancy-reduce AC-4 (control): a changed literal of a `-harness` file or of another test file the test imports is still `contexto mudou`', () => {
  const lit = (v) => `export const PERMS = ['${v}']\n`;
  for (const [spec, path] of [
    ['./menu-harness', 'frontend/src/menu-harness.ts'],
    ['./HomePage.base.test', 'frontend/src/HomePage.base.test.tsx'],
  ]) {
    const row = { spec, path, name: 'PERMS' };
    assert.deepEqual(run({ ...row, before: lit('a'), after: lit('b') }), ["contexto mudou: it:'abre o tour'"], path);
  }
});
