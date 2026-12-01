// Item usuario-css-gate-swal-teardown, AC-1: planCommands appends the
// usuario-css-split test last to the frontend test command in `specific` scope
// when a lowercase `.css` under frontend/src/usuario/ is in `files`.
// Rows come from spec-rows (specRows); each cell is interpreted by content.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { planCommands } from './gate-mechanic.mjs';
import { hookRegistry, packagesTouched } from './packages.mjs';

const require = createRequire(import.meta.url);
const { specRows } = require('../../spec-rows/load.cjs');

const SPLIT = 'src/usuario-css-split.test.ts';
const WHOLE = 'npm --prefix frontend test';
const SAMPLE_ANY = 'frontend/src/usuario/EtiquetasModal.test.tsx';

const ticks = (cell) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
const expand = (p) => (p.startsWith('usuario/') ? `frontend/src/${p}` : p);
const stripFrontend = (p) => p.replace(/^frontend\//, '');

function filesOf(row) {
  const out = ticks(row.files).map(expand);
  assert.ok(out.length > 0, `AC-1.${row.ex}: unknown files cell: ${row.files}`);
  return out;
}

function testsOf(row) {
  const cell = row['tests do item'];
  if (cell === 'nenhum') return [];
  if (cell === 'qualquer') return [SAMPLE_ANY];
  const out = ticks(cell).map(expand);
  assert.ok(out.length > 0, `AC-1.${row.ex}: unknown tests cell: ${cell}`);
  return out;
}

// Expected frontend test command (string) or null for "no frontend test command".
function expectedOf(row, tests) {
  const cell = row['esperado: comando de teste do frontend'];
  const itemArgs = tests.map(stripFrontend).filter((t) => t !== SPLIT);
  const withArgs = (args) => `${WHOLE} -- ${args.join(' ')}`;
  const tk = ticks(cell);
  if (tk.length === 1 && tk[0].startsWith('-- ')) return `${WHOLE} ${tk[0]}`;
  if (cell === 'teste do item, depois o split por último') return withArgs([...itemArgs, SPLIT]);
  if (cell === 'o split uma vez só, na posição em que o item já o tinha') {
    return withArgs(tests.map(stripFrontend));
  }
  if (cell === 'nenhum comando de teste do frontend') return null;
  if (cell === 'só o teste do item') return withArgs(itemArgs);
  if (cell.startsWith('suíte inteira')) return WHOLE;
  throw new Error(`AC-1.${row.ex}: unknown expectation cell: ${cell}`);
}

for (const row of specRows('usuario-css-gate-swal-teardown', 'AC-1')) {
  test(`AC-1.${row.ex}: planCommands frontend test command (esperado: comando de teste do frontend)`, () => {
    const files = filesOf(row);
    const tests = testsOf(row);
    const scope = row['escopo'];
    assert.ok(scope === 'specific' || scope === 'all', `unknown scope cell: ${scope}`);
    const expected = expectedOf(row, tests);
    const packages = packagesTouched(files, hookRegistry());
    const cmds = planCommands({ packages, scope, tests, files });
    const fe = cmds.filter((c) => c.pkg === 'frontend' && c.kind === 'test').map((c) => c.cmd);
    assert.deepEqual(fe, expected === null ? [] : [expected]);
  });
}
