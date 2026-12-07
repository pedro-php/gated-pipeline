// Fix stryker-find-related-tests — when the gate passes a test list
// (GATE_MUTATE_TESTS), Stryker runs exactly that list, without Jest's
// findRelatedTests filter (its dependency extractor loses imports after a `/*`
// inside a `//` comment). Rows come from spec-rows/stryker-find-related-tests.json.
// Run: node --test .claude/hooks/stryker-find-related-tests.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as opts from './stryker-gate-options.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

// Spec cells: `literal` (backticks stripped), _(absent)_ = unset.
const ABSENT = '_(absent)_';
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

// --------------------------------------------------------------------- AC-1

for (const row of specRows('stryker-find-related-tests', 'AC-1')) {
  test(`AC-1.${row.ex}: findRelatedTestsFor / gateStrykerOptions with GATE_MUTATE_TESTS=${row.GATE_MUTATE_TESTS}`, () => {
    const env = rowEnv(row);
    const want = bool(row['expected']);
    assert.equal(typeof opts.findRelatedTestsFor, 'function', 'findRelatedTestsFor must be exported');
    assert.equal(opts.findRelatedTestsFor(env), want);
    const o = opts.gateStrykerOptions(env);
    assert.equal(o.enableFindRelatedTests, want);
    assert.equal(o.maxTestRunnerReuse, opts.MAX_TEST_RUNNER_REUSE);
    assert.equal(o.concurrency, opts.gateConcurrency(env));
    assert.equal(o.disableTypeChecks, opts.disableTypeChecksFor(env));
  });
}
