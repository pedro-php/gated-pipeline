// Fix cascade-follow-up — AC-15 (cascade refute --mutant inherits the exact
// wait) and AC-23 (the measurement runs outside cascade.lock).
// pipeline-essentials AC-1.g removed the directed hunt (`gate-mutate --target`
// / `--exact`): a mutant refute no longer runs Stryker nor waits for another
// live run; it always answers {"route":"opus","proof":"none"}. Old rows that
// expected the Sonnet mutant-only route are SUPERSEDED and pinned to the new
// rule; the rows that still hold run unchanged.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/cascade-wait.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rmSync } from 'node:fs';
import { strykerEnv, write, read, item, liveRun, wfAsync, reportOf, clean, liveOf, parseCascade, STATE, SRC, TITLE, PASSING } from './cascade-wait-kit.mjs';
import { strykerCalls } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const stateOf = (root) => JSON.parse(read(root, STATE));
const SLEEPY = `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('sum', async () => {\n  await new Promise((r) => setTimeout(r, 5000));\n  assert.equal(1, 2);\n});\n`;
const MUTANT_ARGS = ['--test', 'server/proof.test.mjs', '--name', TITLE, '--mutant', `${SRC}:9`];
// pipeline-essentials AC-1.g — no directed hunt, so a mutant refute is never mutant-only/Sonnet.
const OPUS_NONE = { route: 'opus', proof: 'none' };

const SUPERSEDED_AC15 = new Set([
  'a', // pipeline-essentials AC-1.g — no hunt to wait for; mutant refute -> opus/none
  'c', // pipeline-essentials AC-1.g — no hunt to run; mutant refute -> opus/none
]);

for (const row of specRows('cascade-follow-up', 'AC-15')) {
  const superseded = SUPERSEDED_AC15.has(row.ex);
  const title = superseded
    ? `pipeline-essentials AC-1.g: cascade-follow-up AC-15.${row.ex} inputs (live run "${row['other live run']}") -> opus, proof none, no hunt`
    : `AC-15.${row.ex}: refute --mutant with live run "${row['other live run']}"`;
  test(title, async () => {
    const root = item(temps);
    write(root, 'server/proof.test.mjs', PASSING);
    const live = liveOf(row['other live run']);
    const other = live === undefined ? null : liveRun(root);
    if (typeof live === 'number') other.endAfter(live);
    const wait = clean(row['`GATE_MUTATE_EXACT_WAIT_MS`']);
    try {
      const before = strykerCalls(root).length;
      const r = await wfAsync(root, ['cascade', 'refute', 'M1', 'refuted', ...MUTANT_ARGS], {
        ...strykerEnv(root, reportOf([[9, 'Killed']])),
        GATE_MUTATE_EXACT_WAIT_MS: wait === 'unset' ? undefined : wait,
      });
      assert.equal(r.status, 0, r.stderr + r.stdout);
      if (superseded) {
        assert.deepEqual(r.json, OPUS_NONE);
        assert.deepEqual(stateOf(root).cascade?.refute, { [`${stateOf(root).gate.round}/M1`]: 'opus' });
        assert.equal(strykerCalls(root).length, before, 'no directed mutant hunt runs');
      } else {
        assert.deepEqual(r.json, JSON.parse(clean(row['expected: output'])));
        assert.deepEqual(stateOf(root).cascade?.refute, parseCascade(row['expected: state.cascade']).refute);
      }
    } finally {
      other?.stop();
    }
  });
}

const SUPERSEDED_AC23 = new Set([
  'b', // pipeline-essentials AC-1.g — the parallel mutant refute is recorded as opus, not sonnet
]);

for (const row of specRows('cascade-follow-up', 'AC-23')) {
  const superseded = SUPERSEDED_AC23.has(row.ex);
  const label = clean(row['in parallel']).slice(0, 40);
  const title = superseded
    ? `pipeline-essentials AC-1.g: cascade-follow-up AC-23.${row.ex} a parallel cascade fix does not wait (${label}); mutant refute -> opus`
    : `AC-23.${row.ex}: a parallel cascade fix does not wait for the measurement (${label})`;
  test(title, async () => {
    const root = item(temps);
    const withMutant = row['in parallel'].includes('--mutant');
    let other = null;
    let args;
    if (withMutant) {
      write(root, 'server/proof.test.mjs', PASSING);
      other = liveRun(root);
      other.endAfter(Number(/ends (\d+) s later/.exec(row['in parallel'])[1]) * 1000);
      args = ['cascade', 'refute', 'M1', 'refuted', ...MUTANT_ARGS];
    } else {
      write(root, 'server/sleepy.test.mjs', SLEEPY);
      args = ['cascade', 'refute', 'R1', 'stands', '--test', 'server/sleepy.test.mjs', '--name', 'sum'];
    }
    try {
      const env = { ...strykerEnv(root, reportOf([[9, 'Killed']])), GATE_MUTATE_EXACT_WAIT_MS: withMutant ? '60000' : undefined };
      const refute = wfAsync(root, args, env);
      await new Promise((r) => setTimeout(r, 500));
      const fix = await wfAsync(root, ['cascade', 'fix', 'S-1', 'survivor', 'passed'], env);
      assert.equal(fix.status, 0, fix.stderr + fix.stdout);
      const limit = Number(/< (\d+) ms/.exec(row['expected: duration of `fix S-1 survivor passed`'])[1]);
      assert.ok(fix.ms < limit, `fix took ${fix.ms} ms (limit ${limit})`);
      const done = await refute;
      assert.equal(done.status, 0, done.stderr + done.stdout);
      const want = parseCascade(row['expected: keys written']);
      const got = stateOf(root).cascade;
      if (superseded) {
        assert.deepEqual(done.json, OPUS_NONE);
        assert.deepEqual(got?.refute, { [`${stateOf(root).gate.round}/M1`]: 'opus' });
      } else {
        assert.deepEqual(got?.refute, want.refute);
      }
      assert.deepEqual(got?.fix, want.fix);
    } finally {
      other?.stop();
    }
  });
}
