// Fix: gate-mutate-phantom-rerun — the FACTS `Mutants:` line says when a
// verdict came from gate-mutate's phantom retry (`phantomRetry`), in exit 0,
// 1 and 2, so the judge and the page see it.
// Run: node --test .claude/hooks/gate-mechanic-phantom-retry.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));

async function summarize(input) {
  const mod = await import(join(HOOKS, 'gate-mechanic.mjs'));
  assert.equal(typeof mod.summarizeMutants, 'function', 'gate-mechanic.mjs exports summarizeMutants');
  return mod.summarizeMutants({ stderr: '', ...input });
}

const entry = (pkg, killed, survived, phantoms, extra = {}) => ({
  pkg,
  mutate: ['src/a.ts:2:6-2:10'],
  killed,
  survived,
  phantoms,
  ...extra,
});

test('AC-9: exit 0 after a retry that killed every phantom names the retry and drops the word clean', async () => {
  // Control: the same run without a retry is `clean`.
  assert.equal(await summarize({ exit: 0, json: { unjustified: [], errors: [], phantomRetry: [] } }), 'clean');
  const line = await summarize({
    exit: 0,
    json: {
      unjustified: [],
      errors: [],
      phantomRetry: [entry('server', ['server/src/a.ts:2', 'server/src/a.ts:4'], [], [])],
    },
  });
  assert.ok(line.includes('phantom retry server: 2 retried → 2 killed, 0 survived, 0 phantom'), line);
  assert.ok(!line.includes('clean'), `not "clean" when a retry decided the verdict: ${line}`);
  assert.ok(!line.includes('failed:'), line);
});

test('AC-9: exit 1 keeps the real survivor and adds the retry counts', async () => {
  const line = await summarize({
    exit: 1,
    json: {
      unjustified: [{ path: 'server/src/a.ts', line: 3, status: 'Survived', mutator: 'ConditionalExpression', replacement: 'true' }],
      phantomRetry: [entry('server', ['server/src/a.ts:2'], ['server/src/a.ts:3'], [])],
    },
  });
  assert.ok(line.includes('server/src/a.ts:3 — Survived — ConditionalExpression → true'), line);
  assert.ok(line.includes('phantom retry server: 2 retried → 1 killed, 1 survived, 0 phantom'), line);
});

test('AC-9: exit 2 with a phantom left after the retry names the error and the retry counts', async () => {
  const line = await summarize({
    exit: 2,
    json: {
      errors: [{ pkg: 'server', reason: 'stryker reported Survived with testsCompleted 0 after --disableBail retry: server/src/a.ts:5' }],
      phantomRetry: [entry('server', [], ['server/src/a.ts:3', 'server/src/a.ts:3'], ['server/src/a.ts:5'])],
    },
  });
  assert.ok(line.includes('server/src/a.ts:5'), line);
  assert.ok(line.includes('phantom retry server: 3 retried → 0 killed, 2 survived, 1 phantom'), line);
  assert.ok(!line.includes('failed:'), `no failure suffix without \`error\`: ${line}`);
});

test('AC-9: a failed retry entry appends — failed: <error>', async () => {
  const line = await summarize({
    exit: 2,
    json: {
      errors: [{ pkg: 'server', reason: 'phantom retry failed (stryker exited 3): server/src/a.ts:2' }],
      phantomRetry: [entry('server', [], [], ['server/src/a.ts:2'], { error: 'stryker exited 3' })],
    },
  });
  assert.ok(line.includes('phantom retry server: 1 retried → 0 killed, 0 survived, 1 phantom — failed: stryker exited 3'), line);
});

test('AC-9: every phantomRetry entry gets its own segment', async () => {
  const line = await summarize({
    exit: 0,
    json: {
      unjustified: [],
      errors: [],
      phantomRetry: [
        entry('frontend', ['frontend/src/b.tsx:2'], [], []),
        entry('server', ['server/src/a.ts:2', 'server/src/a.ts:6', 'server/src/a.ts:7'], [], []),
      ],
    },
  });
  assert.ok(line.includes('phantom retry frontend: 1 retried → 1 killed, 0 survived, 0 phantom'), line);
  assert.ok(line.includes('phantom retry server: 3 retried → 3 killed, 0 survived, 0 phantom'), line);
  assert.ok(!line.includes('clean'), line);
});
