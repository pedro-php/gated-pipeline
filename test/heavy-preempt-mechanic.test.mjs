// Fix heavy-queue-hotfix-priority-preempt — a preempted gate-mechanic exits
// 75 printing no FACTS (empty stdout) and leaves `state.gate` as it was; a
// command that exits 75 on its own inside the mechanic is a plain failure
// (AC-17).
// Run: node --test .claude/hooks/heavy-preempt-mechanic.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { scrubEnv, tmp, killAll } from './heavy-kit.mjs';
import { specRows, killAllPreempt, until } from './heavy-preempt-kit.mjs';
import { flowRepo, startOwner, preemptRunning, exitOf, cleanup, stateOf, fakeLog } from './heavy-preempt-gate-kit.mjs';

scrubEnv();
after(async () => {
  await killAllPreempt();
  await killAll();
});

const gateJson = (root) => JSON.stringify(stateOf(root).gate ?? null);

for (const row of specRows('heavy-queue-hotfix-priority-preempt', 'AC-17')) {
  test(`AC-17.${row.ex}: the request arrives ${row['when the request arrives']} → exit ${row['expected: exit']}, stdout ${row['expected: stdout']}, state.gate ${row['expected: `state.gate`']}`, async () => {
    const repo = flowRepo('mechanic');
    const gateBefore = gateJson(repo.root);
    const when = row['when the request arrives'].trim();
    const ready = join(tmp('heavy-pre-mech-'), 'ready');
    let env = {};
    if (/^during the test phase$/.test(when)) env = { MECH_BLOCK: 'server-test', MECH_READY: ready };
    else if (/^during the reentrant `gate-mutate`$/.test(when)) env = { FAKE_STRYKER_ON_TERM: 'exit-clean', FAKE_BLOCK: '*' };
    else if (/^never; a package's test exits 75 on its own$/.test(when)) env = { MECH_EXITS: JSON.stringify({ 'server-test': 75 }) };
    else assert.match(when, /^never, with no hotfix in the queue \(control\)$/, `AC-17.${row.ex}: no setup for "${when}"`);
    const owner = startOwner(repo, 'mechanic', env);
    try {
      if (env.MECH_BLOCK) {
        await until(() => existsSync(ready), { owners: [owner], timeout: 30000, what: 'the test phase running' });
        await preemptRunning(repo, [owner]);
      } else if (env.FAKE_BLOCK) {
        await until(() => fakeLog(join(repo.root, 'fake.log')).some((l) => l.ev === 'instrumented'), { owners: [owner], timeout: 30000, what: 'the reentrant gate-mutate running' });
        await preemptRunning(repo, [owner]);
      }
      const exited = await exitOf(owner, env.MECH_BLOCK || env.FAKE_BLOCK ? 12000 : 60000);
      assert.ok(exited, `the mechanic exits: ${owner.stderr().slice(-1200)}`);
      assert.equal(owner.code, Number(row['expected: exit']), `exit: ${owner.stderr().slice(-1200)}`);
      const out = owner.stdout();
      const want = row['expected: stdout'].trim();
      if (want === 'empty') assert.equal(out, '', 'no FACTS at all');
      else if (want === 'complete FACTS') {
        assert.match(out, /^FACTS$/m);
        assert.match(out, /^Commands:$/m);
        assert.match(out, /^- npm --prefix server test.* → exit 0$/m);
        assert.match(out, /^- Mutants: /m, 'down to the mutants');
        assert.match(out, /^Changed files:$/m, 'to the end');
      } else if (want === 'FACTS with the command at exit 75') {
        assert.match(out, /^FACTS$/m);
        assert.match(out, /^- npm --prefix server test.* → exit 75$/m, out);
      } else throw new Error(`AC-17.${row.ex}: no check for "${want}"`);
      assert.match(row['expected: `state.gate`'], /^equal to the one before$/);
      // gate-mutate-reuse-speedup AC-11: a round gate-mutate that ends 0 or 1
      // after running Stryker writes `gate.roundMutate` and only that key; a
      // preempted/dead one (75/76/2) or a skipped one leaves state.gate as is.
      // The exit the reentrant gate-mutate ended with is read from FACTS.
      const mutants = /^- Mutants: (.*)$/m.exec(out)?.[1] ?? null;
      const mutateExit = mutants === null || /^(skipped|exit 2)\b/.test(mutants) ? null : /^clean\b/.test(mutants) ? 0 : 1;
      if (mutateExit === null) {
        assert.equal(gateJson(repo.root), gateBefore, 'state.gate untouched: the round is not counted');
      } else {
        const gate = stateOf(repo.root).gate;
        const { roundMutate, ...rest } = gate;
        assert.equal(JSON.stringify(rest), gateBefore, 'state.gate untouched but for gate.roundMutate: the round is not counted');
        assert.ok(roundMutate, `gate.roundMutate written by the round gate-mutate (AC-11): ${mutants}`);
        assert.equal(roundMutate.round, 1, 'gate.roundMutate.round');
        assert.equal(roundMutate.tree, gate.snapshots.at(-1), 'gate.roundMutate.tree is the round tree');
        assert.equal(roundMutate.exit, mutateExit, `gate.roundMutate.exit is the exit gate-mutate ended with: ${mutants}`);
      }
    } finally {
      cleanup(repo);
    }
  });
}
