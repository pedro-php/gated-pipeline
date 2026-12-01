// Fix heavy-queue-hotfix-priority-preempt — "finished work wins" (AC-9.i,
// R-5) when the last command left a background child in its process group.
// The command itself exited 0; only a stray `sleep` of it lives on while the
// closure holds the slot in JS. A preemption request seen then ended no
// command and refused no slot.run: the owner must finish normally — exit 0,
// no ticket — and the stray child is still reaped by the normal release.
// Run: node --test .claude/hooks/heavy-preempt-stray-child.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { scrubEnv, tmp, join, writeFileSync, entriesOf, killAll } from './heavy-kit.mjs';
import {
  stateRepo,
  spawnPreemptOwner,
  until,
  killAllPreempt,
  ticketList,
  readPid,
  alivePid,
  trackPid,
  within,
  FIX_STATE,
  HOTFIX_INCIDENT,
} from './heavy-preempt-kit.mjs';

scrubEnv();
after(async () => {
  await killAllPreempt();
  await killAll();
});

test('AC-9.i: a request seen after the last slot.run, while only a stray background child of that command lives in its group, never turns finished work into 75 — exit 0, no ticket, the child reaped on release', async () => {
  const dir = tmp('heavy-stray-');
  const ctl = tmp('heavy-stray-ctl-');
  const childPid = join(ctl, 'child.pid');
  const script = join(ctl, 'bg.sh');
  // The command: a background sleep in its own group, then exit 0 at once.
  writeFileSync(script, `sleep 30 >/dev/null 2>&1 &\necho $! > '${childPid}'\nexit 0\n`);
  const env = { HEAVY_SLOT_DIR: dir, HEAVY_SLOTS: '1' };

  const victim = spawnPreemptOwner('V', {
    cwd: stateRepo('wt-V', FIX_STATE),
    env: {
      ...env,
      OWNER_OPTS: JSON.stringify({ slots: 1 }),
      OWNER_RUNS: JSON.stringify([{ cmd: 'sh', args: [script] }, { waitMs: 4000 }]),
    },
  });
  await until(() => victim.ev('ran'), { owners: [victim], what: 'the command of V finished' });
  assert.equal(victim.ev('ran').res.status, 0, 'fixture: the command exited 0');
  const stray = await until(() => readPid(childPid), { owners: [victim], what: 'the stray child' });
  trackPid(stray);
  assert.ok(alivePid(stray), 'fixture: the stray child still lives after its command exited');

  // An incident hotfix of another worktree arrives while V holds the slot in JS.
  const hot = spawnPreemptOwner('H', {
    cwd: stateRepo('wt-H', HOTFIX_INCIDENT, { branch: 'fix/hot-a' }),
    env: { ...env, OWNER_OPTS: JSON.stringify({ slots: 1, preemptGraceMs: 200 }), OWNER_HOLD: join(ctl, 'release-H') },
  });
  await until(() => entriesOf(dir).some((e) => e.pid === victim.child.pid && e.preemptBy), {
    owners: [victim, hot],
    what: 'the request written on V',
  });

  const exited = await within(victim.exited, 10000);
  assert.ok(exited, `V exits: ${victim.stderr()}`);
  assert.equal(victim.code, 0, `finished work wins — exit 0, not 75: ${victim.stderr()}`);
  assert.doesNotMatch(victim.stderr(), /heavy: preempted/);
  assert.ok(victim.ev('done'), `withHeavySlot returned: ${JSON.stringify(victim.log())}`);
  assert.deepEqual(ticketList(dir), [], 'no ticket for work that was finished');
  await until(() => !alivePid(stray), { timeout: 4000, what: 'the stray child reaped by the release' });
  await until(() => hot.ev('start'), { owners: [hot], what: 'H gets the freed slot' });
  writeFileSync(join(ctl, 'release-H'), '');
  await within(hot.exited, 5000);
});
