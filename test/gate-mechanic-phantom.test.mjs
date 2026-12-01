// Fix: gate-mutate-survivor-zero-testes (preflight) — the FACTS `Mutants:`
// line of an exit-2 run keeps the real survivors gate-mutate reports beside
// a phantom's error, so the fixer does not re-run blind.
// Run: node --test .claude/hooks/gate-mechanic-phantom.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));

test('AC-4: exit-2 Mutants line names the phantom error and the real survivor beside it', async () => {
  const { summarizeMutants } = await import(join(HOOKS, 'gate-mechanic.mjs'));
  const line = summarizeMutants({
    exit: 2,
    json: {
      errors: [{ pkg: 'server', reason: 'stryker reported Survived with testsCompleted 0 (no test ran; rerun): server/src/a.ts:1' }],
      unjustified: [
        { path: 'server/src/b.ts', line: 2, status: 'Survived', mutator: 'ConditionalExpression', replacement: 'true' },
      ],
    },
    stderr: '',
  });
  assert.ok(line.startsWith('exit 2 '), line);
  assert.ok(line.includes('server/src/a.ts:1'), line);
  assert.ok(line.includes('server/src/b.ts:2 — Survived — ConditionalExpression → true'), line);
});

test('AC-4: exit-2 Mutants line without survivors is the error alone', async () => {
  const { summarizeMutants } = await import(join(HOOKS, 'gate-mechanic.mjs'));
  const line = summarizeMutants({ exit: 2, json: { errors: [{ pkg: 'server', reason: 'stryker exited 1' }] }, stderr: '' });
  assert.equal(line, 'exit 2 stryker exited 1');
});
