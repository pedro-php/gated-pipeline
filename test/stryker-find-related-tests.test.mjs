// Fix stryker-find-related-tests — when the gate passes a test list
// (GATE_MUTATE_TESTS), Stryker runs exactly that list, without Jest's
// findRelatedTests filter (its dependency extractor loses imports after a `/*`
// inside a `//` comment). Rows come from spec-rows/stryker-find-related-tests.json.
// Run: node --test .claude/hooks/stryker-find-related-tests.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as opts from './stryker-gate-options.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// Spec cells: `literal` (backticks stripped), _(ausente)_ = unset.
const ABSENT = '_(ausente)_';
const cell = (v) => (v === ABSENT ? undefined : v.replace(/^`|`$/g, ''));
const bool = (v) => {
  assert.ok(v === 'true' || v === 'false', `bad boolean cell ${v}`);
  return v === 'true';
};

function rowEnv(row) {
  const env = {};
  for (const k of ['GATE_MUTATE_TESTS', 'GATE_MUTATE_FILES']) {
    if (k in row && cell(row[k]) !== undefined) env[k] = cell(row[k]);
  }
  return env;
}

const NO_CONFIG = mkdtempSync(join(tmpdir(), 'frt-stryker-cfg-'));

// Import <pkg>/stryker.config.mjs with `env` and print the jest part.
function loadJest(pkg, env) {
  const dir = join(REPO, pkg);
  const src = `
const config = (await import(${JSON.stringify(pathToFileURL(join(dir, 'stryker.config.mjs')).href)})).default;
process.stdout.write(JSON.stringify({ flag: config.jest.enableFindRelatedTests ?? null, config: config.jest.config ?? null }));
`;
  const base = { ...process.env };
  for (const k of Object.keys(base)) if (k.startsWith('GATE_MUTATE_')) delete base[k];
  delete base.NODE_TEST_CONTEXT;
  base.HEAVY_SLOT_DIR = NO_CONFIG;
  Object.assign(base, env);
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', src], { cwd: dir, encoding: 'utf8', env: base });
  assert.equal(r.status, 0, `${pkg}: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

// --------------------------------------------------------------------- AC-1

for (const row of specRows('stryker-find-related-tests', 'AC-1')) {
  test(`AC-1.${row.ex}: findRelatedTestsFor / gateStrykerOptions with GATE_MUTATE_TESTS=${row.GATE_MUTATE_TESTS}`, () => {
    const env = rowEnv(row);
    const want = bool(row['esperado']);
    assert.equal(typeof opts.findRelatedTestsFor, 'function', 'findRelatedTestsFor must be exported');
    assert.equal(opts.findRelatedTestsFor(env), want);
    const o = opts.gateStrykerOptions(env);
    assert.equal(o.enableFindRelatedTests, want);
    assert.equal(o.maxTestRunnerReuse, opts.MAX_TEST_RUNNER_REUSE);
    assert.equal(o.concurrency, opts.gateConcurrency(env));
    assert.equal(o.disableTypeChecks, opts.disableTypeChecksFor(env));
  });
}

// --------------------------------------------------------------------- AC-2

for (const row of specRows('stryker-find-related-tests', 'AC-2')) {
  test(`AC-2.${row.ex}: ${row.pacote} jest.enableFindRelatedTests with GATE_MUTATE_TESTS=${row.GATE_MUTATE_TESTS}`, () => {
    const got = loadJest(row.pacote, rowEnv(row));
    assert.equal(got.flag, bool(row['esperado: enableFindRelatedTests']));
  });
}

// --------------------------------------------------------------------- AC-3

for (const row of specRows('stryker-find-related-tests', 'AC-3')) {
  test(`AC-3.${row.ex}: ${row.pacote} jest.config with GATE_MUTATE_TESTS=${row.GATE_MUTATE_TESTS}`, () => {
    const got = loadJest(row.pacote, rowEnv(row));
    assert.deepEqual(got.config, JSON.parse(cell(row['esperado: jest.config'])));
  });
}

// --------------------------------------------------------------------- AC-4

test('AC-4: real Jest — findRelatedTests drops a spec behind a `/*` comment; the testRegex path lists it', () => {
  const jest = join(REPO, 'server', 'node_modules', 'jest', 'bin', 'jest.js');
  const dir = mkdtempSync(join(tmpdir(), 'frt-fixture-'));
  try {
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', jest: { rootDir: '.', testRegex: '\\.teste\\.js$' } }));
    writeFileSync(join(dir, 'src', 'alvo.js'), 'module.exports = { alvo: () => 1 };\n');
    const helper = (first) => `${first}\nconst { alvo } = require("./alvo");\n/** doc */\nmodule.exports = { h: () => alvo() };\n`;
    writeFileSync(join(dir, 'src', 'a.teste.js'), 'require("./helper");\n');
    writeFileSync(join(dir, 'src', 'b.teste.js'), 'module.exports = 1;\n');
    const list = (...args) => {
      const r = spawnSync(process.execPath, [jest, '--listTests', ...args], { cwd: dir, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout;
    };

    writeFileSync(join(dir, 'src', 'helper.js'), helper('// rota `/x/*`'));
    assert.ok(!list('--findRelatedTests', 'src/alvo.js').includes('a.teste.js'), '(1) Jest defect: a is lost');

    writeFileSync(join(dir, 'src', 'helper.js'), helper('// rota sem curinga'));
    assert.ok(list('--findRelatedTests', 'src/alvo.js').includes('a.teste.js'), '(2) control lists a');

    writeFileSync(join(dir, 'src', 'helper.js'), helper('// rota `/x/*`'));
    const out = list('--testRegex', '/(src/a\\.teste\\.js)$');
    assert.ok(out.includes('a.teste.js'), '(3) testRegex lists a');
    assert.ok(!out.includes('b.teste.js'), '(3) testRegex does not list b');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
