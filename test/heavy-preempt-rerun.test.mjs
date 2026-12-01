// Fix heavy-queue-hotfix-priority-preempt — the rerun of a step after a
// preemption starts clean (AC-15): none of the restoration messages, the
// same mutants as a run that was never preempted, and exit 0.
// The preemption is the one of AC-14 (heavy-preempt-restore-tree.test.mjs).
// Run: node --test .claude/hooks/heavy-preempt-rerun.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { scrubEnv, killAll, childEnv } from './heavy-kit.mjs';
import { specRows, unticked, killAllPreempt, wfRun, gateEnv } from './heavy-preempt-kit.mjs';
import { flowRepo, cleanup, dropCarry, preemptFlow, dropRequester, RESTORE_MESSAGES } from './heavy-preempt-gate-kit.mjs';

scrubEnv();
after(async () => {
  await killAllPreempt();
  await killAll();
});

// The state column → the AC-14 flow that leaves it.
function stateOf(cell) {
  const t = cell.trim();
  if (/^`gate-mutate --pending` preemptado com o Stryker morto por SIGKILL e `stryMutAct_` no alvo$/.test(t)) {
    return { o: { kind: 'mutate', how: 'premutate', when: 'stryker' }, mode: 'ignore-mutated' };
  }
  if (/^`gate-mechanic\.mjs` preemptado durante o `gate-mutate` reentrante$/.test(t)) return { o: { kind: 'mechanic', how: 'mechanic', when: 'stryker' }, mode: 'ignore-mutated' };
  if (/^`gate-mechanic\.mjs` preemptado com só `\/\/ @ts-nocheck` no alvo$/.test(t)) return { o: { kind: 'mechanic', how: 'mechanic', when: 'stryker' }, mode: 'ignore-nocheck' };
  throw new Error(`AC-15: no setup for "${cell}"`);
}

function rerun(repo, cmd) {
  const env = childEnv(gateEnv(repo.root, { HEAVY_SLOT_DIR: repo.dir, FAKE_REPORTS: repo.killed }));
  const t = cmd.trim();
  let r;
  if (t === 'wf.mjs round premutate') {
    const w = wfRun(repo.root, ['round', 'premutate'], { HEAVY_SLOT_DIR: repo.dir, FAKE_REPORTS: repo.killed });
    return { status: w.status, stdout: w.stdout, out: w.stdout + w.stderr };
  }
  if (t === 'gate-mechanic.mjs --json') r = spawnSync(process.execPath, [join(repo.root, '.claude', 'hooks', 'gate-mechanic.mjs'), '--json'], { cwd: repo.root, encoding: 'utf8', env, timeout: 120000 });
  else throw new Error(`AC-15: no setup for rerun "${cmd}"`);
  return { status: r.status, stdout: r.stdout ?? '', out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

const factsOf = (stdout) => {
  try {
    return JSON.parse(stdout);
  } catch {
    return null;
  }
};

// Row d preempted and reran the directed hunt (`gate-mutate.mjs` with a target
// file): superseded by pipeline-essencial AC-1.g — the directed hunt and its
// flag are gone from the gate, so that step no longer exists to be preempted.
// Rows a–c still pin the clean rerun of every surviving step (premutate and
// mechanic).
const SUPERSEDED = new Set(['d']);

for (const row of specRows('heavy-queue-hotfix-priority-preempt', 'AC-15')) {
  if (SUPERSEDED.has(row.ex)) continue;
  test(`AC-15.${row.ex}: after ${row['estado deixado pela preempção']}, ${row['reexecução']} → restoration messages ${row['esperado: mensagens de restauração']}, exit ${row['esperado: exit']}`, async () => {
    const s = stateOf(row['estado deixado pela preempção']);
    const f = await preemptFlow(s.o, s.mode);
    try {
      assert.ok(f.exited && f.owner.code === 75, `fixture: the step was preempted (exit 75): ${f.exited ? f.owner.code : 'still running'} ${f.owner.stderr().slice(-800)}`);
      await dropRequester(f.repo, f.asked.requester);
      // The carry of the fixture's own earlier runs (survivors, so the round
      // ran Stryker) would be reused as is; the rerun mutates afresh.
      if (s.o.kind === 'mechanic') dropCarry(f.repo);
      const cmd = unticked(row['reexecução']);
      const r = rerun(f.repo, cmd);
      const msgs = row['esperado: mensagens de restauração'].trim();
      assert.match(msgs, /^nenhuma/);
      for (const m of RESTORE_MESSAGES) assert.ok(!r.out.includes(m), `"${m}" in the rerun: ${r.out.slice(-1500)}`);
      assert.equal(r.status, Number(row['esperado: exit']), `exit: ${r.out.slice(-1500)}`);
      if (/`mutants` igual ao da execução nunca preemptada/.test(msgs)) {
        const fresh = flowRepo(s.o.kind);
        const never = rerun(fresh, cmd);
        const a = factsOf(r.stdout);
        const b = factsOf(never.stdout);
        assert.ok(a && 'mutants' in a, `FACTS JSON of the rerun: ${r.stdout.slice(0, 500)}`);
        assert.ok(b && 'mutants' in b, `FACTS JSON of the never-preempted run: ${never.stdout.slice(0, 500)}`);
        assert.deepEqual(a.mutants, b.mutants, 'the same mutants as a run never preempted');
      }
    } finally {
      cleanup(f.repo);
    }
  });
}
