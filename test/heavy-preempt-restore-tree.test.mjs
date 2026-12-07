// Fix heavy-queue-hotfix-priority-preempt — a preempted owner puts the tree
// back to the bytes it had before Stryker (restoreAfterPreempt), after the
// command died, before it exits 75 — for gate-mutate (through wf round
// premutate or alone) and gate-mechanic (its reentrant gate-mutate killed with
// the command) (AC-14). The Stryker is the fake
// of heavy-preempt-kit.mjs; HEAVY_SLOT_KILL_GRACE_MS is 300.
// Run: node --test .claude/hooks/heavy-preempt-restore-tree.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { scrubEnv, killAll } from './heavy-kit.mjs';
import { specRows, unticked, killAllPreempt } from './heavy-preempt-kit.mjs';
import { preemptFlow, cleanup, readText, leftovers } from './heavy-preempt-gate-kit.mjs';

scrubEnv();
after(async () => {
  await killAllPreempt();
  await killAll();
});

// The owner column → { kind, how, args, pkgs, when }.
function ownerOf(cell) {
  const t = cell.trim();
  if (/^`gate-mutate\.mjs --pending` \(via `wf\.mjs round premutate`\)$/.test(t)) return { kind: 'mutate', how: 'premutate', when: 'stryker' };
  if (/^`gate-mutate\.mjs --pending` with two packages, request seen between the 1st and the 2nd Stryker$/.test(t)) {
    return { kind: 'mutate', how: 'mutate', pkgs: ['server', 'frontend'], when: 'between' };
  }
  if (/^`gate-mechanic\.mjs`( \(the reentrant `gate-mutate` is the command\))?$/.test(t)) return { kind: 'mechanic', how: 'mechanic', when: 'stryker' };
  if (/^`gate-mechanic\.mjs` preempted in the test phase, before `gate-mutate`$/.test(t)) return { kind: 'mechanic', how: 'mechanic', when: 'tests' };
  throw new Error(`AC-14: no setup for owner "${cell}"`);
}

// FAKE_STRYKER_ON_TERM → the mode, or null when Stryker never runs.
const modeOf = (cell) => (/^does not run$/.test(cell.trim()) ? null : unticked(cell));

// Rows of the older item superseded by the approved pipeline-essentials spec.
// e: its owner is the directed hunt (`gate-mutate.mjs --target`), removed by
//    pipeline-essentials AC-1.g — the step no longer exists. Tree restore after
//    preemption stays pinned by rows a–d, f, g.
const SUPERSEDED = new Set(['e']);

for (const row of specRows('heavy-queue-hotfix-priority-preempt', 'AC-14').filter((r) => !SUPERSEDED.has(r.ex))) {
  test(`AC-14.${row.ex}: ${row['slot owner']}, FAKE_STRYKER_ON_TERM ${row['`FAKE_STRYKER_ON_TERM`']} → target ${row['expected: target file']}, backup and stryker-setup ${row['expected: `gate-backup.json` and `stryker-setup-<n>.js`']}, exit ${row['expected: exit']}`, async () => {
    const o = ownerOf(row['slot owner']);
    const mode = modeOf(row['`FAKE_STRYKER_ON_TERM`']);
    const f = await preemptFlow(o, mode);
    try {
      assert.ok(f.exited, `the preempted owner exits: ${f.owner.stderr().slice(-1500)}`);
      assert.equal(f.owner.code, Number(row['expected: exit']), `exit: ${f.owner.stderr().slice(-1500)}`);
      assert.match(row['expected: target file'], /^bytes from before$/);
      for (const t of f.repo.targets) assert.equal(readText(f.repo.root, t), f.before[t], `${t}: the bytes from before Stryker`);
      assert.match(row['expected: `gate-backup.json` and `stryker-setup-<n>.js`'], /^absent$/);
      assert.deepEqual(leftovers(f.repo), [], 'no backup, no runner leftover');
    } finally {
      cleanup(f.repo);
    }
  });
}

