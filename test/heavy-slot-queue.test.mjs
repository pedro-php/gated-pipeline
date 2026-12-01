// Fix heavy-step-queue — the machine-wide FIFO queue for heavy gate steps
// (`heavy-slot.mjs`): shared file, mutex, liveness, reentrancy, notices, status.
// Every test uses a throwaway queue and a fake (or missing) systemd (P5).
// Run: node --test .claude/hooks/heavy-slot-queue.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readdirSync, rmSync, utimesSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  scrubEnv,
  killAll,
  heavyLib,
  gitRepo,
  git,
  tmp,
  join,
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  procStart,
  procPgid,
  alive,
  deadPid,
  sleeper,
  entry,
  heldEntry,
  writeQueue,
  readQueue,
  entriesOf,
  waitFor,
  spawnOwner,
  fakeSystemd,
  probeCommand,
  runCli,
  track,
  withTimeout,
  sleep,
} from './heavy-kit.mjs';

scrubEnv();
after(killAll);

const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();

// ---------------------------------------------------------------------- AC-1

test('AC-1: main checkout and a `git worktree add` worktree share <git-common-dir>/gated-heavy/queue.json, and the worktree stays clean', async () => {
  const { withHeavySlot } = await heavyLib();
  const main = gitRepo('main-co');
  const wt = join(dirname(main), 'wt-linked');
  git(main, ['worktree', 'add', '-q', '-b', 'side', wt]);
  const queueFile = join(main, '.git', 'gated-heavy', 'queue.json');
  let during = null;
  let statusDuring = null;
  await withHeavySlot(
    'run',
    async () => {
      // Not reentrant (no HEAVY_SLOT_ID in this process): the worktree's
      // call enqueues on the same file and takes the second slot.
      await withHeavySlot(
        'run',
        async () => {
          during = JSON.parse(readFileSync(queueFile, 'utf8'));
          statusDuring = [git(wt, ['status', '--porcelain']), git(main, ['status', '--porcelain'])];
        },
        { root: wt }
      );
    },
    { root: main }
  );
  assert.ok(during, 'the queue file lives in the git common dir');
  assert.deepEqual(during.entries.map((e) => e.worktree).sort(), [main, wt].sort());
  assert.deepEqual(statusDuring, ['', ''], 'the queue never dirties a worktree photograph');
  assert.equal(git(wt, ['status', '--porcelain']), '');
  assert.equal(git(main, ['status', '--porcelain']), '');
  assert.ok(!existsSync(join(wt, '.git', 'gated-heavy')) && !existsSync(join(wt, 'gated-heavy')));
  assert.deepEqual(JSON.parse(readFileSync(queueFile, 'utf8')).entries, []);
});

// ---------------------------------------------------------------------- AC-2

test('AC-2: outside a git repo, with no dir given, withHeavySlot rejects "heavy: cannot resolve git common dir", never calls fn and creates nothing', async () => {
  const { withHeavySlot } = await heavyLib();
  const dir = tmp('heavy-nogit-');
  const before = readdirSync(process.cwd());
  let called = false;
  await assert.rejects(
    withHeavySlot(
      'run',
      async () => {
        called = true;
      },
      { root: dir }
    ),
    /heavy: cannot resolve git common dir/
  );
  assert.equal(called, false);
  assert.deepEqual(readdirSync(dir), [], 'no fallback queue next to the caller');
  assert.deepEqual(readdirSync(process.cwd()), before);
});

// ---------------------------------------------------------------------- AC-3

test('AC-3: the entry worktree is heavyWorktreeRoot(root) — the worktree toplevel, never the main checkout', async () => {
  const { withHeavySlot, heavyWorktreeRoot } = await heavyLib();
  const main = gitRepo('main-co3');
  const wt = join(dirname(main), 'wt-three');
  git(main, ['worktree', 'add', '-q', '-b', 'three', wt]);
  mkdirSync(join(wt, 'sub', 'deep'), { recursive: true });
  assert.equal(heavyWorktreeRoot(join(wt, 'sub', 'deep')), wt);
  assert.equal(heavyWorktreeRoot(main), main);
  let mine = null;
  await withHeavySlot(
    'run',
    async (slot) => {
      mine = entriesOf(join(main, '.git', 'gated-heavy')).find((e) => e.id === slot.id);
    },
    { root: join(wt, 'sub', 'deep') }
  );
  assert.equal(mine?.worktree, wt);
  assert.equal(mine?.branch, 'three');
});

// ---------------------------------------------------------------------- AC-4

test('AC-4: with 2 slots, a 3rd concurrent owner runs fn only after one of the first two releases', async () => {
  const dir = tmp('heavy-q4-');
  const root = gitRepo('wt-four');
  const ctl = tmp('heavy-ctl-');
  const owners = [1, 2, 3].map((i) =>
    spawnOwner(`o${i}`, { cwd: root, env: { HEAVY_SLOT_DIR: dir, OWNER_HOLD: join(ctl, `release-o${i}`) } })
  );
  await waitFor(() => owners.filter((o) => o.ev('start')).length >= 2, { owners, what: 'two owners running' });
  await sleep(700);
  const started = owners.filter((o) => o.ev('start'));
  assert.equal(started.length, 2, 'never more than 2 running');
  const q = entriesOf(dir);
  assert.equal(q.filter((e) => e.state === 'running').length, 2);
  assert.equal(q.filter((e) => e.state === 'waiting').length, 1);
  const third = owners.find((o) => !o.ev('start'));
  writeFileSync(join(ctl, `release-${started[0].name}`), '');
  await waitFor(() => third.ev('start'), { owners: [third], what: 'third owner starts' });
  assert.ok(third.ev('start').t >= started[0].ev('end').t, 'the third starts after a release');
  assert.equal(started[1].ev('end'), undefined);
  for (const o of owners) writeFileSync(join(ctl, `release-${o.name}`), '');
  await Promise.all(owners.map((o) => o.exited));
  assert.deepEqual(entriesOf(dir), []);
});

// HEAVY_SLOTS can only tighten the limit (pipeline-exemplos-autonomia AC-51); raising it is pinned in heavy-config.test.mjs.
test('AC-4: HEAVY_SLOTS tightens the limit — with 1 slot the 2nd owner waits for the 1st', async () => {
  const dir = tmp('heavy-q4b-');
  const root = gitRepo('wt-four-b');
  const ctl = tmp('heavy-ctl-');
  const env = (n) => ({ HEAVY_SLOT_DIR: dir, HEAVY_SLOTS: '1', OWNER_HOLD: join(ctl, `release-${n}`) });
  const a = spawnOwner('a', { cwd: root, env: env('a') });
  await waitFor(() => a.ev('start'), { owners: [a], what: 'a starts' });
  const b = spawnOwner('b', { cwd: root, env: env('b') });
  await waitFor(() => entriesOf(dir).some((e) => e.pid === b.pid && e.state === 'waiting'), { owners: [a, b], what: 'b waits' });
  await sleep(500);
  assert.equal(b.ev('start'), undefined);
  writeFileSync(join(ctl, 'release-a'), '');
  await waitFor(() => b.ev('start'), { owners: [b], what: 'b starts' });
  writeFileSync(join(ctl, 'release-b'), '');
  await Promise.all([a.exited, b.exited]);
});

// ---------------------------------------------------------------------- AC-5

test('AC-5: FIFO by seq — seq = file seq + 1 under the mutex, and waiters start in seq order even with enqueuedAt out of order', async () => {
  const dir = tmp('heavy-q5-');
  const root = gitRepo('wt-five');
  const ctl = tmp('heavy-ctl-');
  const h1 = heldEntry({ seq: 40 });
  const h2 = heldEntry({ seq: 41 });
  writeQueue(dir, [h1.e, h2.e], 41);
  const mk = (name, skew) =>
    spawnOwner(name, {
      cwd: root,
      env: { HEAVY_SLOT_DIR: dir, OWNER_SKEW_MS: skew, OWNER_HOLD: join(ctl, `release-${name}`) },
    });
  const owners = [];
  const mine = (o) => entriesOf(dir).find((e) => e.pid === o.pid);
  for (const [name, skew] of [
    ['A', 3_600_000],
    ['B', -3_600_000],
    ['C', 0],
  ]) {
    const o = mk(name, skew);
    owners.push(o);
    await waitFor(() => mine(o)?.state === 'waiting', { owners, what: `${name} waiting` });
  }
  const [A, B, C] = owners;
  assert.deepEqual([mine(A).seq, mine(B).seq, mine(C).seq], [42, 43, 44]);
  assert.equal(readQueue(dir).seq, 44);
  assert.ok(Date.parse(mine(B).enqueuedAt) < Date.parse(mine(A).enqueuedAt), 'fixture: the clocks really disagree');

  await h1.s.kill();
  await waitFor(() => A.ev('start'), { owners, what: 'A (lowest seq) starts first' });
  await sleep(400);
  assert.equal(B.ev('start'), undefined, 'B (older enqueuedAt, higher seq) never jumps A');
  assert.equal(C.ev('start'), undefined);

  await h2.s.kill();
  await waitFor(() => B.ev('start'), { owners, what: 'B starts second' });
  await sleep(300);
  assert.equal(C.ev('start'), undefined);

  writeFileSync(join(ctl, 'release-A'), '');
  await waitFor(() => C.ev('start'), { owners: [B, C], what: 'C starts third' });
  for (const n of ['B', 'C']) writeFileSync(join(ctl, `release-${n}`), '');
  await Promise.all(owners.map((o) => o.exited));
  // Order from the queue each owner saw when it started (not the skewed `t`).
  const stateAtStart = (o, other) => o.ev('start').queue.entries.find((e) => e.pid === other.pid)?.state;
  assert.deepEqual([stateAtStart(A, B), stateAtStart(A, C)], ['waiting', 'waiting'], 'A started while B and C waited');
  assert.deepEqual([stateAtStart(B, A), stateAtStart(B, C)], ['running', 'waiting'], 'B started after A, before C');
  assert.deepEqual([stateAtStart(C, A), stateAtStart(C, B)], [undefined, 'running'], 'C started last');
});

// ---------------------------------------------------------------------- AC-6

test('AC-6: 8 owners racing for the queue — 8 distinct seqs, never more than 2 running, every concurrent read is valid JSON', async () => {
  const dir = tmp('heavy-q6-');
  const root = gitRepo('wt-six');
  const go = join(tmp('heavy-go-'), 'go');
  const owners = Array.from({ length: 8 }, (_, i) =>
    spawnOwner(`r${i}`, { cwd: root, env: { HEAVY_SLOT_DIR: dir, OWNER_GO: go, OWNER_HOLD_MS: '120' } })
  );
  await sleep(400); // every child is up and polling for the barrier
  writeFileSync(go, '');
  let reads = 0;
  let maxRunning = 0;
  const bad = [];
  const allDone = Promise.all(owners.map((o) => o.exited));
  let finished = false;
  allDone.then(() => (finished = true));
  const deadline = Date.now() + 30000;
  while (!finished && Date.now() < deadline) {
    const file = join(dir, 'queue.json');
    if (existsSync(file)) {
      let text = '';
      try {
        text = readFileSync(file, 'utf8');
      } catch {
        text = null; // renamed away between exists and read
      }
      if (text !== null) {
        reads += 1;
        try {
          const q = JSON.parse(text);
          maxRunning = Math.max(maxRunning, q.entries.filter((e) => e.state === 'running').length);
        } catch {
          bad.push(text.slice(0, 80));
        }
      }
    }
    await sleep(3);
  }
  await allDone;
  const starts = owners.map((o) => o.ev('start'));
  assert.ok(
    starts.every(Boolean),
    `every owner ran: ${owners.map((o) => `${o.name}:${o.code} ${JSON.stringify(o.log().slice(-1))}`).join(' | ')}`
  );
  assert.deepEqual(bad, [], 'a reader never sees a torn queue.json');
  assert.ok(reads > 0, 'the test read the queue while it was being written');
  assert.ok(maxRunning <= 2, `max running seen: ${maxRunning}`);
  const seqs = starts.map((s) => s.queue.entries.find((e) => e.id === s.id).seq);
  assert.equal(new Set(seqs).size, 8, `distinct seqs: ${seqs}`);
  for (const s of starts) assert.ok(s.queue.entries.filter((e) => e.state === 'running').length <= 2);
  assert.deepEqual(entriesOf(dir), []);
});

// ---------------------------------------------------------------------- AC-7

async function takesSlot(lockSetup) {
  const { withHeavySlot } = await heavyLib();
  const dir = tmp('heavy-q7-');
  const root = gitRepo('wt-seven');
  mkdirSync(join(dir, 'lock'), { recursive: true });
  lockSetup(join(dir, 'lock'));
  let called = false;
  const t = track(
    withHeavySlot(
      'run',
      async () => {
        called = true;
      },
      { dir, root, pollMs: 30 }
    )
  );
  return { t, dir, called: () => called };
}

test('AC-7: a lock/ whose owner.json names a dead process is removed by the next taker', async () => {
  const { t, dir, called } = await takesSlot((lock) =>
    writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: deadPid(), pidStart: 12345 }))
  );
  await withTimeout(t.p, 5000, 'slot through a dead mutex');
  assert.equal(called(), true);
  assert.ok(!existsSync(join(dir, 'lock')), 'the mutex is free after the edit');
});

test('AC-7: a lock/ whose owner is alive with another pidStart (pid reused) is removed too', async () => {
  const s = sleeper();
  const { t, called } = await takesSlot((lock) =>
    writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: s.pid, pidStart: s.start + 1 }))
  );
  await withTimeout(t.p, 5000, 'slot through a reused-pid mutex');
  assert.equal(called(), true);
  assert.ok(alive(s.pid), 'the process that reused the pid is left alone');
});

test('AC-7: a lock/ without owner.json younger than 10 s is still forming — the taker waits and never removes it', async () => {
  const { t, dir, called } = await takesSlot(() => {});
  await sleep(1200);
  assert.equal(t.pending(), true, 'withHeavySlot must still be waiting on the mutex');
  assert.equal(called(), false);
  assert.ok(existsSync(join(dir, 'lock')), 'a forming mutex is never stolen');
  rmSync(join(dir, 'lock'), { recursive: true, force: true });
  await withTimeout(t.p, 5000, 'slot once the mutex is released');
  assert.equal(called(), true);
});

test('AC-7: a live owner.json (same pidStart) is respected until released', async () => {
  const s = sleeper();
  const { t, dir, called } = await takesSlot((lock) =>
    writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: s.pid, pidStart: s.start }))
  );
  await sleep(800);
  assert.equal(t.pending(), true);
  assert.equal(called(), false);
  rmSync(join(dir, 'lock'), { recursive: true, force: true });
  await withTimeout(t.p, 5000, 'slot once the live owner released');
  assert.equal(called(), true);
});

test('AC-7: a lock/ without owner.json 10 s old or more is removed', async () => {
  const { t, called } = await takesSlot((lock) => {
    const past = new Date(Date.now() - 11_000);
    utimesSync(lock, past, past);
  });
  await withTimeout(t.p, 5000, 'slot through a stale half-made mutex');
  assert.equal(called(), true);
});

// ---------------------------------------------------------------------- AC-8

test('AC-8: parsePidStart reads field 22 counted after the last ")" — comm with spaces and parentheses', async () => {
  const { parsePidStart } = await heavyLib();
  const fields = Array.from({ length: 50 }, (_, i) => String(1000 + i));
  fields[0] = 'S';
  fields[19] = '987654321';
  assert.equal(parsePidStart(`4242 (my (odd) proc) name) ${fields.join(' ')}\n`), 987654321);
  assert.equal(parsePidStart(`7 (x) ${fields.join(' ')}`), 987654321);
  assert.equal(parsePidStart(readFileSync('/proc/self/stat', 'utf8')), procStart(process.pid));

  // Property: any comm (spaces, parens, digits) never shifts the field.
  let seed = 7;
  const rnd = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  const alphabet = 'ab (x) )( 1 2 S R';
  for (let i = 0; i < 300; i++) {
    const comm = Array.from({ length: 1 + rnd(15) }, () => alphabet[rnd(alphabet.length)]).join('');
    const start = rnd(2 ** 31);
    const f = Array.from({ length: 49 }, () => String(rnd(100000)));
    f[0] = 'S';
    f[19] = String(start);
    assert.equal(parsePidStart(`${1 + rnd(99999)} (${comm}) ${f.join(' ')}\n`), start, `comm=${JSON.stringify(comm)}`);
  }
});

test('AC-8: an entry carries id, seq, worktree, branch, kind, pid, pidStart, pgid, pgidStart, scope, state, enqueuedAt, startedAt', async () => {
  const { withHeavySlot } = await heavyLib();
  const dir = tmp('heavy-q8-');
  const root = gitRepo('wt-eight', { branch: 'fix/eight' });
  let mine = null;
  await withHeavySlot(
    'run',
    async (slot) => {
      mine = entriesOf(dir).find((e) => e.id === slot.id);
    },
    { dir, root }
  );
  assert.ok(mine, 'the running owner has an entry');
  for (const k of ['id', 'seq', 'worktree', 'branch', 'kind', 'pid', 'pidStart', 'pgid', 'pgidStart', 'scope', 'state', 'enqueuedAt', 'startedAt']) {
    assert.ok(k in mine, `entry.${k}`);
  }
  assert.equal(mine.kind, 'run');
  assert.equal(mine.pid, process.pid);
  assert.equal(mine.pidStart, procStart(process.pid));
  assert.equal(mine.state, 'running');
  assert.equal(mine.worktree, root);
  assert.equal(mine.branch, 'fix/eight');
  assert.equal(mine.pgid, null, 'no command yet');
  assert.equal(mine.pgidStart, null);
  assert.equal(mine.scope, null);
  assert.equal(typeof mine.seq, 'number');
  assert.ok(!Number.isNaN(Date.parse(mine.enqueuedAt)) && !Number.isNaN(Date.parse(mine.startedAt)));
});

// ---------------------------------------------------------------------- AC-9

async function waitsBehind(e, { ms = 800 } = {}) {
  const { withHeavySlot } = await heavyLib();
  const dir = tmp('heavy-q9-');
  const root = gitRepo('wt-nine');
  writeQueue(dir, [e]);
  let called = false;
  const t = track(
    withHeavySlot(
      'run',
      async (slot) => {
        called = true;
        return entriesOf(dir).map((x) => x.id).filter((id) => id !== slot.id);
      },
      { dir, root, slots: 1, pollMs: 30 }
    )
  );
  await sleep(ms);
  return { t, dir, called: () => called };
}

test('AC-9: no scope, dead owner — the entry lives while its pgid group has a process (leader gone), and is dropped when it empties', async () => {
  const ctl = tmp('heavy-ctl-');
  const orphanFile = join(ctl, 'orphan');
  const leader = spawn('sh', ['-c', `sleep 300 & echo $! > ${orphanFile}; sleep 0.6; exit 0`], { detached: true, stdio: 'ignore' });
  const leaderStart = procStart(leader.pid);
  await waitFor(() => existsSync(orphanFile) && readFileSync(orphanFile, 'utf8').trim(), { what: 'orphan pid' });
  await new Promise((r) => leader.once('exit', r));
  const orphan = Number(readFileSync(orphanFile, 'utf8'));
  try {
    assert.equal(procPgid(orphan), leader.pid, 'fixture: the orphan is in the old group');
    const e = entry({ pid: deadPid(), pidStart: 1, pgid: leader.pid, pgidStart: leaderStart, kind: 'mutate' });
    const { t, called } = await waitsBehind(e);
    assert.equal(t.pending(), true, 'a live group keeps the slot taken');
    assert.equal(called(), false);
    process.kill(orphan, 'SIGKILL');
    const others = await withTimeout(t.p, 5000, 'slot after the group emptied');
    assert.deepEqual(others, [], 'the dead entry was removed');
  } finally {
    try {
      process.kill(orphan, 'SIGKILL');
    } catch {
      /* gone */
    }
  }
});

test('AC-9: no scope, dead owner, live leader with the same pidStart — alive until the group dies', async () => {
  const g = sleeper();
  const e = entry({ pid: deadPid(), pidStart: 1, pgid: g.pid, pgidStart: g.start });
  const { t, called } = await waitsBehind(e);
  assert.equal(t.pending(), true);
  assert.equal(called(), false);
  await g.kill();
  const others = await withTimeout(t.p, 5000, 'slot after the group died');
  assert.deepEqual(others, []);
});

test('AC-9: a reused pgid (leader alive with another pidStart) is dead — the entry is dropped and the group gets no signal', async () => {
  const g = sleeper();
  const e = entry({ pid: deadPid(), pidStart: 1, pgid: g.pid, pgidStart: g.start + 7 });
  const { t } = await waitsBehind(e, { ms: 100 });
  const others = await withTimeout(t.p, 5000, 'slot past a reused group');
  assert.deepEqual(others, []);
  await sleep(200);
  assert.ok(alive(g.pid), 'the process that inherited the group number was not signalled');
  assert.equal(g.child.signalCode, null);
});

// --------------------------------------------------------------------- AC-10

test('AC-10: with a scope, liveness is the scope cgroup — alive while cgroup.procs has a pid, dead once empty', async () => {
  const sd = fakeSystemd();
  const dir = tmp('heavy-q10-');
  const root = gitRepo('wt-ten');
  const scope = 'gated-heavy-held-1.scope';
  const holder = sleeper();
  sd.setProcs(scope, [holder.pid]);
  writeQueue(dir, [entry({ id: 'held', pid: deadPid(), pidStart: 1, scope, pgid: null, pgidStart: null })]);
  const w = spawnOwner('w10', {
    cwd: root,
    env: { HEAVY_SLOT_DIR: dir, HEAVY_SLOTS: '1', HEAVY_SYSTEMCTL: sd.systemctl, HEAVY_CGROUP_FS: sd.cgroupFs },
  });
  await waitFor(() => entriesOf(dir).some((e) => e.pid === w.pid), { owners: [w], what: 'waiter enqueued' });
  await sleep(800);
  assert.equal(w.ev('start'), undefined, 'a scope with a process keeps the slot');
  assert.ok(entriesOf(dir).some((e) => e.id === 'held'));
  assert.ok(
    sd.ctlCalls().some((c) => JSON.stringify(c) === JSON.stringify(['--user', 'show', '-p', 'ControlGroup', '--value', scope])),
    `systemctl calls: ${JSON.stringify(sd.ctlCalls())}`
  );
  sd.setProcs(scope, []);
  await waitFor(() => w.ev('start'), { owners: [w], what: 'waiter starts once the scope is empty' });
  assert.ok(!w.ev('start').queue.entries.some((e) => e.id === 'held'));
  await w.exited;
  assert.ok(alive(holder.pid), 'the liveness check never signals');
});

test('AC-10: with a scope, the pgid is not consulted — empty cgroup.procs means dead even with a live group', async () => {
  const sd = fakeSystemd();
  const dir = tmp('heavy-q10b-');
  const root = gitRepo('wt-ten-b');
  const scope = 'gated-heavy-held2-1.scope';
  const g = sleeper();
  sd.setProcs(scope, []);
  writeQueue(dir, [entry({ id: 'held2', pid: deadPid(), pidStart: 1, scope, pgid: g.pid, pgidStart: g.start })]);
  const w = spawnOwner('w10b', {
    cwd: root,
    env: { HEAVY_SLOT_DIR: dir, HEAVY_SLOTS: '1', HEAVY_SYSTEMCTL: sd.systemctl, HEAVY_CGROUP_FS: sd.cgroupFs },
  });
  await waitFor(() => w.ev('start'), { owners: [w], what: 'waiter starts: the scope is empty' });
  await w.exited;
  assert.ok(alive(g.pid), 'no signal to the pgid');
});

// --------------------------------------------------------------------- AC-11

test('AC-11: a waiting entry whose pid is gone, or whose pidStart changed, is removed by the next toucher', async () => {
  const { heavyQueueStatus, withHeavySlot } = await heavyLib();
  const dir = tmp('heavy-q11-');
  const root = gitRepo('wt-eleven');
  const s = sleeper();
  writeQueue(dir, [
    entry({ id: 'gone', state: 'waiting', seq: 1, pid: deadPid(), pidStart: 5, startedAt: null }),
    entry({ id: 'reused', state: 'waiting', seq: 2, pid: s.pid, pidStart: s.start + 3, startedAt: null }),
  ]);
  const st = heavyQueueStatus({ dir });
  assert.deepEqual(st.entries, []);
  assert.equal(st.waiting, 0);
  assert.deepEqual(entriesOf(dir), [], 'removed from the file too');

  writeQueue(dir, [entry({ id: 'gone2', state: 'waiting', seq: 3, pid: deadPid(), pidStart: 5, startedAt: null })]);
  let called = false;
  await withTimeout(
    withHeavySlot(
      'run',
      async () => {
        called = true;
      },
      { dir, root, slots: 1, pollMs: 30 }
    ),
    5000,
    'a dead waiter never holds first place'
  );
  assert.equal(called, true);
  assert.ok(alive(s.pid));
});

// --------------------------------------------------------------------- AC-12

const termLogger = (termLog, ready) => `
const fs = require('node:fs');
const cp = require('node:child_process');
process.on('SIGTERM', () => fs.appendFileSync(${JSON.stringify(termLog)}, 'TERM ' + Date.now() + '\\n'));
const kid = cp.spawn('sleep', ['300'], { stdio: 'ignore' });
fs.writeFileSync(${JSON.stringify(ready)}, JSON.stringify({ pid: process.pid, kid: kid.pid }));
setInterval(() => {}, 1000);
`;

test('AC-12: fn throws (no scope) — entry removed, error reaches the caller, the command group gets SIGTERM then SIGKILL after killGraceMs', async () => {
  const { withHeavySlot } = await heavyLib();
  const dir = tmp('heavy-q12-');
  const root = gitRepo('wt-twelve');
  const ctl = tmp('heavy-ctl-');
  const termLog = join(ctl, 'term.log');
  const ready = join(ctl, 'ready.json');
  await assert.rejects(
    withHeavySlot(
      'run',
      async (slot) => {
        slot.run(process.execPath, ['-e', termLogger(termLog, ready)]).catch(() => {});
        await waitFor(() => existsSync(ready), { what: 'command up' });
        throw new Error('boom-12');
      },
      { dir, root, killGraceMs: 400 }
    ),
    /boom-12/
  );
  const { pid, kid } = JSON.parse(readFileSync(ready, 'utf8'));
  await waitFor(() => !alive(pid) && !alive(kid), { timeout: 5000, what: 'command group dead' });
  const deadAt = Date.now();
  const term = readFileSync(termLog, 'utf8').trim().split('\n');
  assert.equal(term.length, 1, 'SIGTERM first, once');
  assert.ok(deadAt - Number(term[0].split(' ')[1]) >= 300, 'SIGKILL only after the grace');
  assert.deepEqual(entriesOf(dir), []);
});

test('AC-12 / AC-10: fn throws with a scope — the kill goes through `systemctl --user kill --signal=… <scope>` (TERM, then KILL), never the pgid', async () => {
  const sd = fakeSystemd();
  const dir = tmp('heavy-q12b-');
  const root = gitRepo('wt-twelve-b');
  const ctl = tmp('heavy-ctl-');
  const termLog = join(ctl, 'term.log');
  const ready = join(ctl, 'ready.json');
  const o = spawnOwner('o12', {
    cwd: root,
    env: {
      HEAVY_SLOT_DIR: dir,
      ...sd.env,
      HEAVY_SLOT_KILL_GRACE_MS: '400',
      OWNER_RUNS: JSON.stringify([{ cmd: process.execPath, args: ['-e', termLogger(termLog, ready)], detach: true, ready }]),
      OWNER_THROW: 'boom-scope',
    },
  });
  await o.exited;
  const start = o.ev('start');
  assert.ok(start, `owner never ran: ${o.stderr()}`);
  assert.match(o.ev('error')?.message ?? '', /boom-scope/, 'the error reaches the caller');
  const scope = `gated-heavy-${start.id}-1.scope`;
  const kills = sd.ctlCalls().filter((c) => c.includes('kill'));
  assert.ok(kills.length >= 2, `systemctl kill calls: ${JSON.stringify(sd.ctlCalls())}`);
  assert.deepEqual(kills[0].slice(0, 2), ['--user', 'kill']);
  assert.match(kills[0].find((a) => a.startsWith('--signal=')) ?? '', /^--signal=(SIG)?TERM$/);
  assert.equal(kills[0][kills[0].length - 1], scope);
  assert.match(kills[kills.length - 1].find((a) => a.startsWith('--signal=')) ?? '', /^--signal=(SIG)?KILL$/);
  const { pid, kid } = JSON.parse(readFileSync(ready, 'utf8'));
  await waitFor(() => !alive(pid) && !alive(kid), { timeout: 5000, what: 'scope emptied' });
  assert.equal(readFileSync(termLog, 'utf8').trim().split('\n').length, 1, 'one SIGTERM: none went to the pgid');
  assert.deepEqual(entriesOf(dir), []);
});

// --------------------------------------------------------------------- AC-13

async function fullQueue(dir) {
  const a = heldEntry({ seq: 1 });
  const b = heldEntry({ seq: 2 });
  writeQueue(dir, [a.e, b.e], 2);
  return [a, b];
}

for (const [sig, code] of [
  ['SIGTERM', 143],
  ['SIGINT', 130],
]) {
  test(`AC-13: ${sig} on a waiting owner removes its entry and exits ${code}`, async () => {
    const dir = tmp('heavy-q13-');
    const root = gitRepo('wt-thirteen');
    await fullQueue(dir);
    const o = spawnOwner(`w13-${sig}`, { cwd: root, env: { HEAVY_SLOT_DIR: dir } });
    await waitFor(() => entriesOf(dir).some((e) => e.pid === o.pid && e.state === 'waiting'), { owners: [o], what: 'owner waiting' });
    process.kill(o.pid, sig);
    const { code: c, signal } = await o.exited;
    assert.ok(c === code || signal === sig, `exit ${c}/${signal}`);
    assert.ok(!entriesOf(dir).some((e) => e.pid === o.pid), 'entry removed');
    assert.equal(entriesOf(dir).length, 2);
  });

  test(`AC-13: ${sig} on a running owner kills the current command, removes the entry and exits ${code}`, async () => {
    const dir = tmp('heavy-q13r-');
    const root = gitRepo('wt-thirteen-r');
    const ctl = tmp('heavy-ctl-');
    const ready = join(ctl, 'ready');
    const o = spawnOwner(`r13-${sig}`, {
      cwd: root,
      env: {
        HEAVY_SLOT_DIR: dir,
        OWNER_RUNS: JSON.stringify([{ cmd: 'sh', args: ['-c', `echo $$ > ${ready}; exec sleep 300`], detach: true, ready }]),
        OWNER_HOLD: join(ctl, 'never'),
      },
    });
    await waitFor(() => o.ev('launched'), { owners: [o], what: 'command launched' });
    await waitFor(() => readFileSync(ready, 'utf8').trim(), { what: 'command pid' });
    const cmdPid = Number(readFileSync(ready, 'utf8'));
    process.kill(o.pid, sig);
    const { code: c, signal } = await o.exited;
    assert.ok(c === code || signal === sig, `exit ${c}/${signal}`);
    await waitFor(() => !alive(cmdPid), { timeout: 5000, what: 'command killed' });
    assert.deepEqual(entriesOf(dir), []);
  });
}

// --------------------------------------------------------------------- AC-14

function parentEntry(over = {}) {
  return entry({ id: 'parent-P', kind: 'mechanic', pid: process.pid, pidStart: procStart(process.pid), ...over });
}

test('AC-14: HEAVY_SLOT_ID of a running entry whose pid is an ancestor — fn runs at once, reentrant, no new entry, even with every slot taken', async () => {
  const dir = tmp('heavy-q14-');
  const root = gitRepo('wt-fourteen');
  const other = heldEntry({ seq: 2 });
  const P = parentEntry({ seq: 1 });
  writeQueue(dir, [P, other.e], 2);
  const o = spawnOwner('re14', { cwd: root, env: { HEAVY_SLOT_DIR: dir, HEAVY_SLOT_ID: 'parent-P' } });
  await waitFor(() => o.ev('start'), { owners: [o], timeout: 5000, what: 'reentrant fn runs at once' });
  const start = o.ev('start');
  assert.equal(start.reentrant, true);
  assert.equal(start.id, 'parent-P');
  assert.equal(start.queue.entries.length, 2, 'no entry for a reentrant call');
  await o.exited;
  assert.deepEqual(readQueue(dir).entries, [P, other.e], 'the queue is untouched');
});

test('AC-14: the right HEAVY_SLOT_ID in a process that does not descend from the owner (stale export) enqueues normally', async () => {
  const dir = tmp('heavy-q14b-');
  const root = gitRepo('wt-fourteen-b');
  const stranger = sleeper();
  const P = entry({ id: 'parent-S', kind: 'mechanic', pid: stranger.pid, pidStart: stranger.start, seq: 1 });
  const other = heldEntry({ seq: 2 });
  writeQueue(dir, [P, other.e], 2);
  const o = spawnOwner('re14b', { cwd: root, env: { HEAVY_SLOT_DIR: dir, HEAVY_SLOT_ID: 'parent-S' } });
  await waitFor(() => entriesOf(dir).some((e) => e.pid === o.pid && e.state === 'waiting'), { owners: [o], what: 'stale id waits in line' });
  await sleep(500);
  assert.equal(o.ev('start'), undefined, 'a leaked HEAVY_SLOT_ID never skips the queue');
  await stranger.kill();
  await waitFor(() => o.ev('start'), { owners: [o], what: 'runs when a slot frees' });
  assert.equal(o.ev('start').reentrant, false);
  await o.exited;
});

// --------------------------------------------------------------------- AC-15

test('AC-15: non-reentrant slot.run passes HEAVY_SLOT_ID, detaches the command (pgid = its pid) and records pgid/pgidStart/scope before it exits', async () => {
  const { withHeavySlot } = await heavyLib();
  const dir = tmp('heavy-q15-');
  const root = gitRepo('wt-fifteen');
  const [cmd, args] = probeCommand(dir);
  let res = null;
  let id = null;
  await withHeavySlot(
    'run',
    async (slot) => {
      id = slot.id;
      assert.equal(slot.reentrant, false);
      res = await slot.run(cmd, args);
    },
    { dir, root }
  );
  assert.equal(res.status, 0, res.stderr);
  const p = JSON.parse(res.stdout);
  assert.equal(p.slotId, id);
  assert.equal(p.pgid, p.pid, 'own process group');
  assert.notEqual(p.pgid, procPgid(process.pid));
  assert.equal(p.entry?.pgid, p.pid, 'pgid recorded before the command exits');
  assert.equal(p.entry?.pgidStart, p.start);
  assert.equal(p.entry?.scope, null, 'no systemd-run here');
});

test('AC-15: a reentrant slot.run runs in the caller\'s group and leaves the entry unchanged', async () => {
  const dir = tmp('heavy-q15b-');
  const root = gitRepo('wt-fifteen-b');
  const P = parentEntry({ seq: 1 });
  writeQueue(dir, [P], 1);
  const [cmd, args] = probeCommand(dir);
  const o = spawnOwner('re15', {
    cwd: root,
    env: { HEAVY_SLOT_DIR: dir, HEAVY_SLOT_ID: 'parent-P', OWNER_RUNS: JSON.stringify([{ cmd, args }]) },
  });
  await o.exited;
  const ran = o.ev('ran');
  assert.ok(ran, `no run: ${o.stderr()} ${JSON.stringify(o.log())}`);
  const p = JSON.parse(ran.res.stdout);
  assert.equal(p.pgid, o.ev('start').pgid, 'same group as the caller');
  assert.equal(p.slotId, 'parent-P');
  assert.deepEqual(readQueue(dir).entries, [P]);
});

// --------------------------------------------------------------------- AC-16

test('AC-16: a waiting owner writes "heavy: #<n> in queue, behind <worktree> (<kind>, <m>m<ss>s)" to stderr at once and every noticeMs; nothing on stdout', async () => {
  const dir = tmp('heavy-q16-');
  const alpha = heldEntry({ seq: 1, worktree: '/x/wt-alpha', kind: 'mechanic', startedAt: iso(200_000) });
  const beta = heldEntry({ seq: 2, worktree: '/x/wt-beta', kind: 'mutate', startedAt: iso(65_000) });
  writeQueue(dir, [alpha.e, beta.e], 2);
  const gamma = gitRepo('wt-gamma');
  const delta = gitRepo('wt-delta');
  const env = { HEAVY_SLOT_DIR: dir, HEAVY_SLOT_NOTICE_MS: '300' };
  const a = spawnOwner('a16', { cwd: gamma, env });
  await waitFor(() => /heavy: #1 in queue/.test(a.stderr()), { owners: [a], timeout: 5000, what: 'first notice' });
  const b = spawnOwner('b16', { cwd: delta, env });
  await sleep(1300);
  const aLines = a.stderr().split('\n').filter((l) => l.startsWith('heavy: #'));
  assert.ok(aLines.length >= 4, `repeated every noticeMs: ${JSON.stringify(aLines)}`);
  assert.match(aLines[0], /^heavy: #1 in queue, behind wt-beta \(mutate, 1m0[5-7]s\)/);
  const bLines = b.stderr().split('\n').filter((l) => l.startsWith('heavy: #'));
  assert.ok(bLines.length >= 1, b.stderr());
  assert.match(bLines[0], /^heavy: #2 in queue, behind wt-gamma \(run, 0m0\ds\)/);
  assert.equal(a.stdout(), '');
  assert.equal(b.stdout(), '');
});

// --------------------------------------------------------------------- AC-17

test('AC-17: a running entry held beyond warnMs gets " held >20m" in status and " — held >20m" in the next waiter\'s line; nobody is killed', async () => {
  const dir = tmp('heavy-q17-');
  const root = gitRepo('wt-seventeen');
  // Running order is by startedAt: `first` (26 min) then `old` (25 min), so
  // `old` is the entry immediately ahead of the first waiter.
  const old = heldEntry({ seq: 1, worktree: '/x/wt-old', kind: 'mutate', startedAt: iso(25 * 60_000) });
  const young = heldEntry({ seq: 2, worktree: '/x/wt-first', kind: 'mechanic', startedAt: iso(26 * 60_000) });
  const fresh = heldEntry({ seq: 3, worktree: '/x/wt-fresh', kind: 'run', startedAt: iso(60_000) });
  writeQueue(dir, [old.e, young.e], 2);
  const st = runCli(['status'], { env: { HEAVY_SLOT_DIR: dir } });
  assert.equal(st.status, 0, st.stderr);
  const lines = st.stdout.split('\n').filter((l) => l.startsWith('#'));
  assert.equal(lines.length, 2, st.stdout);
  for (const l of lines) assert.match(l, / held >20m$/);

  const w = spawnOwner('w17', { cwd: root, env: { HEAVY_SLOT_DIR: dir, HEAVY_SLOT_NOTICE_MS: '200' } });
  await waitFor(() => /heavy: #1 in queue/.test(w.stderr()), { owners: [w], what: 'waiter notice' });
  assert.match(w.stderr(), /heavy: #1 in queue, behind wt-old \(mutate, 25m0\ds\) — held >20m/);
  await sleep(400);
  assert.ok(alive(old.s.pid) && alive(young.s.pid), 'a long hold is never killed');

  // Under warnMs: no suffix.
  const dir2 = tmp('heavy-q17b-');
  writeQueue(dir2, [fresh.e]);
  const st2 = runCli(['status'], { env: { HEAVY_SLOT_DIR: dir2 } });
  assert.doesNotMatch(st2.stdout, /held/);
});

// --------------------------------------------------------------------- AC-18

test('AC-18: `heavy-slot.mjs status` prints the header and one line per live entry in queue order, drops the dead, exits 0', async () => {
  const dir = tmp('heavy-q18-');
  const run1 = heldEntry({ seq: 5, worktree: '/x/wt-run', kind: 'mechanic', startedAt: iso(90_000) });
  const wait1 = heldEntry({ seq: 7, state: 'waiting', worktree: '/x/wt-wait', kind: 'run', startedAt: null, enqueuedAt: iso(30_000) });
  const dead = entry({ seq: 6, state: 'waiting', pid: deadPid(), pidStart: 3, worktree: '/x/wt-dead', startedAt: null });
  writeQueue(dir, [wait1.e, dead, run1.e], 7);
  const r = runCli(['status'], { env: { HEAVY_SLOT_DIR: dir } });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split('\n');
  assert.equal(lines[0], 'heavy slots: 2 · used: 1 · waiting: 1');
  assert.equal(lines.length, 3, r.stdout);
  assert.match(lines[1], new RegExp(`^#1 running (\\S*/)?wt-run mechanic pid ${run1.s.pid} 1m3[0-2]s$`));
  assert.match(lines[2], new RegExp(`^#2 waiting (\\S*/)?wt-wait run pid ${wait1.s.pid} 0m3[0-2]s$`));
  assert.doesNotMatch(r.stdout, /wt-dead/);
  assert.ok(!entriesOf(dir).some((e) => e.worktree === '/x/wt-dead'), 'the dead entry is removed');

  const { heavyQueueStatus } = await heavyLib();
  const st = heavyQueueStatus({ dir });
  assert.equal(st.slots, 2);
  assert.equal(st.used, 1);
  assert.equal(st.waiting, 1);
  assert.deepEqual(
    st.entries.map((e) => e.worktree),
    ['/x/wt-run', '/x/wt-wait']
  );
});

test('AC-18: status on an empty or missing queue prints "used: 0 · waiting: 0" and exits 0', () => {
  const empty = tmp('heavy-q18e-');
  writeQueue(empty, []);
  const missing = join(tmp('heavy-q18m-'), 'nope');
  for (const dir of [empty, missing]) {
    const r = runCli(['status'], { env: { HEAVY_SLOT_DIR: dir, HEAVY_SLOTS: '1' } });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'heavy slots: 1 · used: 0 · waiting: 0');
  }
});

// --------------------------------------------------------------------- AC-19

test('AC-19: slot.run timeout counts from the command start — a 0.3 s command with a 1 s timeout, after 1.5 s in the queue, ends with its own code', async () => {
  const dir = tmp('heavy-q19-');
  const root = gitRepo('wt-nineteen');
  const [a] = await fullQueue(dir);
  const o = spawnOwner('t19', {
    cwd: root,
    env: {
      HEAVY_SLOT_DIR: dir,
      OWNER_RUNS: JSON.stringify([
        { cmd: process.execPath, args: ['-e', 'setTimeout(() => process.exit(7), 300)'], opts: { timeout: 1000 } },
      ]),
    },
  });
  await waitFor(() => entriesOf(dir).some((e) => e.pid === o.pid && e.state === 'waiting'), { owners: [o], what: 'queued' });
  await sleep(1500);
  await a.s.kill();
  await o.exited;
  const ran = o.ev('ran');
  assert.ok(ran, `no run: ${o.stderr()}`);
  assert.equal(ran.res.status, 7, JSON.stringify(ran.res));
  assert.equal(ran.res.signal, null);
});
