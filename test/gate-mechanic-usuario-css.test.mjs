// Item usuario-css-gate-swal-teardown, AC-1: planCommands appends the
// user-css-split test last to the frontend test command in `specific` scope
// when a lowercase `.css` under frontend/src/user/ is in `files` (the
// fixture config's `companionTests` of the frontend app).
// Rows come from spec-rows (specRows); each cell is interpreted by content.
// The table still names the folder `usuario/`; the fixture names it `user/`,
// so every path read from a cell is moved there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { planCommands } from './gate-mechanic.mjs';
import { hookRegistry, packagesTouched } from './packages.mjs';

const require = createRequire(import.meta.url);
const { specRows } = require('../../spec-rows/load.cjs');

const SPLIT = 'src/user-css-split.test.ts';
const WHOLE = 'npm --prefix frontend test';
const SAMPLE_ANY = 'frontend/src/user/LabelsModal.test.tsx';

const toUser = (p) => p.replace(/(^|\/)usuario(?=[/-])/g, '$1user');
const ticks = (cell) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => toUser(m[1]));
const expand = (p) => (p.startsWith('user/') ? `frontend/src/${p}` : p);
const stripFrontend = (p) => p.replace(/^frontend\//, '');

function filesOf(row) {
  const out = ticks(row.files).map(expand);
  assert.ok(out.length > 0, `AC-1.${row.ex}: unknown files cell: ${row.files}`);
  return out;
}

function testsOf(row) {
  const cell = row['item tests'];
  if (cell === 'none') return [];
  if (cell === 'any') return [SAMPLE_ANY];
  const out = ticks(cell).map(expand);
  assert.ok(out.length > 0, `AC-1.${row.ex}: unknown tests cell: ${cell}`);
  return out;
}

// Expected frontend test command (string) or null for "no frontend test command".
function expectedOf(row, tests) {
  const cell = row['expected: frontend test command'];
  const itemArgs = tests.map(stripFrontend).filter((t) => t !== SPLIT);
  const withArgs = (args) => `${WHOLE} -- ${args.join(' ')}`;
  const tk = ticks(cell);
  if (tk.length === 1 && tk[0].startsWith('-- ')) return `${WHOLE} ${tk[0]}`;
  if (cell === "the item's test, then the split last") return withArgs([...itemArgs, SPLIT]);
  if (cell === 'the split only once, in the position the item already had it') {
    return withArgs(tests.map(stripFrontend));
  }
  if (cell === 'no frontend test command') return null;
  if (cell === "only the item's test") return withArgs(itemArgs);
  if (cell.startsWith('whole suite')) return WHOLE;
  throw new Error(`AC-1.${row.ex}: unknown expectation cell: ${cell}`);
}

// Row n (a contracts package plus a user css) checks the source repository's own
// package registry, not the engine: it is not run here.
for (const row of specRows('usuario-css-gate-swal-teardown', 'AC-1').filter((r) => r.ex !== 'n')) {
  test(`AC-1.${row.ex}: planCommands frontend test command (expected: frontend test command)`, () => {
    const files = filesOf(row);
    const tests = testsOf(row);
    const scope = row.scope;
    assert.ok(scope === 'specific' || scope === 'all', `unknown scope cell: ${scope}`);
    const expected = expectedOf(row, tests);
    const packages = packagesTouched(files, hookRegistry());
    const cmds = planCommands({ packages, scope, tests, files });
    const fe = cmds.filter((c) => c.pkg === 'frontend' && c.kind === 'test').map((c) => c.cmd);
    assert.deepEqual(fe, expected === null ? [] : [expected]);
  });
}
