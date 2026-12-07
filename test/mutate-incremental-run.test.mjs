// Feature mutate-only-what-changed — `gate-mutate.mjs --pending` incremental
// inside the same window (AC-7) and the run that repeats the record without
// Stryker when nothing outside docs/ changed (AC-8), through the fake Stryker
// of the "Run fixture".
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/mutate-incremental-run.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { specRows, code, fakeSpec, scenario, runPending, expectMutate, expectResult, cleanup } from './mutate-incremental-kit.test.mjs';

after(cleanup);

// ---------------------------------------------------------------------- AC-7

for (const row of specRows('mutate-only-what-changed', 'AC-7')) {
  test(`AC-7.${row.ex}: record ${row['previous record']} · change ${row['change since the record']} → ${row['expected: mode']}, exit ${code(row['expected: exit'])}`, () => {
    const ctx = scenario(row);
    const res = runPending(ctx, fakeSpec(row['Stryker returns']));
    expectMutate(ctx, row['expected: `--mutate`']);
    expectResult(ctx, row['expected: mode'], res);
    assert.equal(res.status, Number(code(row['expected: exit'])), `exit code: ${res.stderr}`);
  });
}

// ---------------------------------------------------------------------- AC-8
// The rows say what Stryker is handed, not what it reports: when it is called
// here, every line it mutates is killed.

for (const row of specRows('mutate-only-what-changed', 'AC-8')) {
  test(`AC-8.${row.ex}: record ${row['previous record']} · change ${row['change since the record']} → Stryker ${row['expected: Stryker']}, exit ${code(row['expected: exit'])}`, () => {
    const ctx = scenario(row);
    const res = runPending(ctx, { default: 'Killed' });
    expectMutate(ctx, row['expected: Stryker']);
    expectResult(ctx, row['expected: result'], res);
    assert.equal(res.status, Number(code(row['expected: exit'])), `exit code: ${res.stderr}`);
  });
}
