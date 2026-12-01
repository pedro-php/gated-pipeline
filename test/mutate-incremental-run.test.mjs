// Feature mutate-so-o-que-mudou — `gate-mutate.mjs --pending` incremental
// inside the same window (AC-7) and the run that repeats the record without
// Stryker when nothing outside docs/ changed (AC-8), through the fake Stryker
// of the "Fixture de execução".
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/mutate-incremental-run.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { specRows, code, fakeSpec, scenario, runPending, expectMutate, expectResult, cleanup } from './mutate-incremental-kit.test.mjs';

after(cleanup);

// ---------------------------------------------------------------------- AC-7

for (const row of specRows('mutate-so-o-que-mudou', 'AC-7')) {
  test(`AC-7.${row.ex}: registro ${row['registro anterior']} · mudança ${row['mudança desde o registro']} → ${row['esperado: modo']}, exit ${code(row['esperado: exit'])}`, () => {
    const ctx = scenario(row);
    const res = runPending(ctx, fakeSpec(row['Stryker devolve']));
    expectMutate(ctx, row['esperado: `--mutate`']);
    expectResult(ctx, row['esperado: modo'], res);
    assert.equal(res.status, Number(code(row['esperado: exit'])), `exit code: ${res.stderr}`);
  });
}

// ---------------------------------------------------------------------- AC-8
// The rows say what Stryker is handed, not what it reports: when it is called
// here, every line it mutates is killed.

for (const row of specRows('mutate-so-o-que-mudou', 'AC-8')) {
  test(`AC-8.${row.ex}: registro ${row['registro anterior']} · mudança ${row['mudança desde o registro']} → Stryker ${row['esperado: Stryker']}, exit ${code(row['esperado: exit'])}`, () => {
    const ctx = scenario(row);
    const res = runPending(ctx, { default: 'Killed' });
    expectMutate(ctx, row['esperado: Stryker']);
    expectResult(ctx, row['esperado: resultado'], res);
    assert.equal(res.status, Number(code(row['esperado: exit'])), `exit code: ${res.stderr}`);
  });
}
