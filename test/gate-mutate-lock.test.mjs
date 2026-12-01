// Item premutate-server-rapido — AC-15 and R-4: the worktree lock `mutate-lock.json`
// (`takeWorktreeLock`). A live holder is a real sleeping process (heavy-kit `sleeper`), a dead one a
// reaped pid; the end-to-end rows run gate-mutate over the fake Stryker of the t4 kit and look at the
// exit, the message, the lock file and the bytes the refused run must not touch.
// Imports of the new behaviour are dynamic: an absent export is an assertion failure.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-lock.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
  scene,
  parked,
  spawnRun,
  waitFile,
  preempt,
  killRun,
  gateMutate,
  rewriteLine,
  openRound1,
  retryWith,
  roundRun,
  killedAll,
  cleanup,
  read,
  write,
  existsSync,
  rmSync,
  join,
} from './gate-mutate-reuse-t4-kit.test.mjs';
import { configChange } from './gate-mutate-reuse-t4-kit.test.mjs';
import { strykerCalls } from './test-kit.mjs';
import { sleeper, deadPid, procStart, killAll, gitRepo, tmp } from './heavy-kit.mjs';
import { until, readQueueFile } from './heavy-preempt-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SLUG = 'premutate-server-rapido';
const LOCK = '.claude/state/mutate-lock.json';
const PROGRESS = '.claude/state/mutate-progress.json';
const SINCE = '2026-11-18T10:00:00Z';
const SEEDED_PROGRESS = '{"format":1,"entries":[{"key":"live-run-owned"}]}\n';

after(async () => {
  cleanup();
  await killAll();
});

const gm = await import('./gate-mutate.mjs');
const take = (root, over) => {
  assert.equal(typeof gm.takeWorktreeLock, 'function', 'gate-mutate.mjs exports takeWorktreeLock()');
  return gm.takeWorktreeLock(root, over);
};
const lockPath = (root) => join(root, LOCK);
const spans = (cell) => [...String(cell).matchAll(/`([^`]+)`/g)].map((m) => m[1]);
const refusal = (pid, mode, since = SINCE) =>
  `a gate-mutate run is live in this worktree — pid ${pid}, ${mode}, since ${since}: wait for it to finish; nothing was restored or mutated`;

// A live holder: a real sleeping process owns the lock taken through takeWorktreeLock.
function liveHolder(root, mode, since = SINCE) {
  const s = sleeper();
  const got = take(root, { pid: s.pid, pidStart: s.start, mode, now: since });
  assert.equal(got?.ok, true, `fixture: the lock was free for the holder: ${JSON.stringify(got)}`);
  return s;
}

// A scene whose next `--pending` really calls Stryker, with a progress file of "another run" seeded.
function dirtyScene({ round = false } = {}) {
  const ctx = scene({});
  if (round) {
    openRound1(ctx);
    retryWith(ctx, () => configChange(ctx, 'server'));
  } else {
    rewriteLine(ctx, `server/${ctx.rel}`, 40);
  }
  write(ctx.root, PROGRESS, SEEDED_PROGRESS);
  return ctx;
}
const REPORT = 'server/reports/mutation/mutation.json';
const MARK = 'server/reports/mutation/gate-carry.json';
const snap = (ctx) => ({ report: read(ctx.root, REPORT), mark: read(ctx.root, MARK), src: read(ctx.root, `server/${ctx.rel}`), progress: read(ctx.root, PROGRESS) });
const PENDING = ['--pending'];
const KILLED = { server: { default: 'Killed' } };
const ran = (root) => strykerCalls(root).length;

function refused(ctx, res, text, before) {
  assert.equal(res.status, 2, `refused with exit 2: ${res.stderr}${res.stdout}`);
  assert.ok(JSON.stringify(res.json?.errors ?? res.stderr).includes(text), `the message is "${text}": ${JSON.stringify(res.json?.errors)} ${res.stderr}`);
  assert.deepEqual(snap(ctx), before, 'nothing was restored, mutated, reported nor written to the progress');
  assert.equal(ran(ctx.root), 0, 'no Stryker call');
}
function followed(ctx, res) {
  assert.equal(res.status, 0, `the run goes on: ${res.stderr}${res.stdout}`);
  assert.ok(ran(ctx.root) > 0, 'Stryker was called: the lock was taken and the run was normal');
  assert.ok(!existsSync(lockPath(ctx.root)), 'the lock is released at the end');
}
const endedWith = async (run, code, what) => {
  const ended = await run.exited;
  assert.equal(ended.code, code, `${what}: exit ${code}, got ${JSON.stringify(ended)}: ${run.err()}`);
};

// A run parked inside the fake Stryker; the lock file of the worktree must exist meanwhile.
async function parkedWithLock(ctx, spec, env = {}) {
  const held = await parked(ctx.root, PENDING, { spec, env });
  assert.ok(existsSync(lockPath(ctx.root)), 'the running run holds mutate-lock.json');
  return held;
}

const SCENARIOS = {
  async a(row) {
    const ctx = dirtyScene({ round: true });
    const s = liveHolder(ctx.root, '--pending');
    const before = snap(ctx);
    const res = roundRun(ctx, KILLED);
    const text = spans(row['esperado'])[0].replace('4242', String(s.pid));
    refused(ctx, res, text, before);
    assert.equal(read(ctx.root, PROGRESS), SEEDED_PROGRESS, 'the progress of the live run is intact');
  },
  async b() {
    const ctx = dirtyScene();
    const pid = deadPid();
    assert.equal(take(ctx.root, { pid, pidStart: 1, mode: '--pending', now: SINCE })?.ok, true, 'fixture: lock of a dead pid');
    followed(ctx, gateMutate(ctx.root, PENDING, { spec: KILLED }));
  },
  async c() {
    const ctx = dirtyScene();
    const s = sleeper();
    assert.equal(take(ctx.root, { pid: s.pid, pidStart: s.start + 999, mode: '--pending', now: SINCE })?.ok, true, 'fixture: lock of a reused pid');
    followed(ctx, gateMutate(ctx.root, PENDING, { spec: KILLED }));
  },
  async d() {
    const ctx = dirtyScene();
    write(ctx.root, LOCK, '{"pid":');
    followed(ctx, gateMutate(ctx.root, PENDING, { spec: KILLED }));
  },
  async e() {
    const ctx = dirtyScene();
    const s = liveHolder(ctx.root, '--pending');
    const lockBytes = read(ctx.root, LOCK);
    const before = snap(ctx);
    const res = gateMutate(ctx.root, ['--dry-run', '--pending'], { spec: KILLED });
    assert.equal(res.status, 0, `the dry run prints its plan: ${res.stderr}${res.stdout}`);
    assert.equal(read(ctx.root, LOCK), lockBytes, 'the lock of the live run is intact');
    assert.deepEqual(snap(ctx), before, 'the progress and the tree are intact');
    assert.equal(ran(ctx.root), 0, 'no Stryker call');
    assert.ok(s.pid > 0);
  },
  async f() {
    const ctx = dirtyScene();
    const held = await parkedWithLock(ctx, KILLED);
    held.release();
    await endedWith(held.run, 0, 'exit 0');
    killRun(held.run, held.fakePid);
    assert.ok(!existsSync(lockPath(ctx.root)), 'mutate-lock.json is gone');
  },
  async g() {
    const ctx = dirtyScene();
    const held = await parkedWithLock(ctx, { server: { default: 'Killed', exit: 1 } });
    held.release();
    await endedWith(held.run, 2, 'exit 2');
    killRun(held.run, held.fakePid);
    assert.ok(!existsSync(lockPath(ctx.root)), 'mutate-lock.json is gone');
  },
  async h() {
    const other = dirtyScene();
    liveHolder(other.root, '--pending');
    const ctx = dirtyScene();
    followed(ctx, gateMutate(ctx.root, PENDING, { spec: KILLED }));
    assert.ok(existsSync(lockPath(other.root)), 'the lock of the other worktree is untouched');
  },
  async i() {
    const ctx = dirtyScene();
    const held = await parkedWithLock(ctx, KILLED, { FAKE_SIGKILL: '1' });
    held.release();
    await endedWith(held.run, 76, 'exit 76');
    killRun(held.run, held.fakePid);
    assert.ok(!existsSync(lockPath(ctx.root)), 'mutate-lock.json is gone');
  },
  async j() {
    const ctx = dirtyScene();
    const held = await parked(ctx.root, PENDING, { spec: KILLED });
    assert.ok(existsSync(lockPath(ctx.root)), 'fixture: the running run holds the lock');
    process.kill(held.run.child.pid, 'SIGTERM');
    await endedWith(held.run, 143, 'SIGTERM');
    killRun(held.run, held.fakePid);
    assert.ok(!existsSync(lockPath(ctx.root)), 'mutate-lock.json is gone');
  },
  async k() {
    const ctx = dirtyScene();
    const held = await parked(ctx.root, PENDING, { spec: KILLED });
    assert.ok(existsSync(lockPath(ctx.root)), 'fixture: the running run holds the lock');
    process.kill(held.run.child.pid, 'SIGINT');
    await endedWith(held.run, 130, 'SIGINT');
    killRun(held.run, held.fakePid);
    assert.ok(!existsSync(lockPath(ctx.root)), 'mutate-lock.json is gone');
  },
  async l() {
    const ctx = dirtyScene();
    const held = await parkedWithLock(ctx, KILLED);
    const req = await preempt(held.run);
    await endedWith(held.run, 75, 'preempted');
    await req.s.kill();
    assert.ok(!existsSync(lockPath(ctx.root)), 'mutate-lock.json is gone');
  },
  async m(row) {
    // another worktree holds the only slot; this run waits for it and already holds the lock
    const other = dirtyScene();
    const holder = await parked(other.root, PENDING, { spec: KILLED, env: { HEAVY_SLOTS: '1' } });
    const queue = holder.run.queue;
    const ctx = dirtyScene();
    const waiting = spawnRun(ctx.root, PENDING, { spec: { server: { exit: 1 } }, env: { HEAVY_SLOT_DIR: queue, HEAVY_SLOTS: '1' } });
    await until(() => (readQueueFile(queue)?.entries ?? []).find((e) => e.pid === waiting.child.pid && e.state === 'waiting'), {
      timeout: 120000,
      what: `the second run waits for the slot: ${waiting.err()}`,
    });
    assert.ok(existsSync(lockPath(ctx.root)), 'the run that waits for the slot already holds the lock');
    const before = snap(ctx);
    const res = gateMutate(ctx.root, PENDING, { spec: KILLED });
    assert.equal(res.status, 2, `refused with exit 2: ${res.stderr}${res.stdout}`);
    const head = `a gate-mutate run is live in this worktree — pid ${waiting.child.pid}, --pending, since `;
    assert.ok(JSON.stringify(res.json?.errors).includes(head), `the message of the lock names the waiting pid and mode: ${JSON.stringify(res.json?.errors)}`);
    assert.match(JSON.stringify(res.json?.errors), /wait for it to finish; nothing was restored or mutated/);
    assert.deepEqual(snap(ctx), before, 'nothing was restored');
    assert.equal(row['esperado: exit'], '2');
    holder.release();
    await waiting.exited;
  },
  async n(row) {
    const ctx = dirtyScene();
    const s = liveHolder(ctx.root, 'round 2');
    const before = snap(ctx);
    const res = gateMutate(ctx.root, PENDING, { spec: KILLED });
    refused(ctx, res, spans(row['esperado'])[0].replace('4242', String(s.pid)), before);
  },
};

for (const row of specRows('premutate-server-rapido', 'AC-15')) {
  test(`${SLUG} AC-15.${row.ex}: ${row['trava encontrada']} · ${row['comando novo']} → exit ${row['esperado: exit']}`, { timeout: 300000 }, async () => {
    assert.equal(typeof SCENARIOS[row.ex], 'function', `a scenario for the row ${row.ex}`);
    await SCENARIOS[row.ex](row);
  });
}

// --------------------------------------------------------------- the function
test(`${SLUG} AC-15 takeWorktreeLock: a free lock is taken, a live one refuses with the holder, release frees it`, () => {
  const root = gitRepo('lock-wt');
  mkdirSync(join(root, '.claude', 'state'), { recursive: true });
  const s = sleeper();
  const a = take(root, { pid: s.pid, pidStart: s.start, mode: 'round 3', now: SINCE });
  assert.equal(a.ok, true);
  assert.equal(typeof a.release, 'function');
  assert.ok(existsSync(lockPath(root)), 'the lock file exists while held');
  const text = read(root, LOCK);
  assert.ok(text.includes('round 3') && text.includes(String(s.pid)), 'the file keeps the pid and the mode');
  const b = take(root, { pid: process.pid, pidStart: procStart(process.pid), mode: '--pending', now: '2026-11-18T11:00:00Z' });
  assert.equal(b.ok, false);
  assert.deepEqual({ pid: b.holder.pid, mode: b.holder.mode, since: b.holder.since }, { pid: s.pid, mode: 'round 3', since: SINCE });
  a.release();
  assert.ok(!existsSync(lockPath(root)), 'release removes the file');
  assert.equal(take(root, { pid: process.pid, pidStart: procStart(process.pid), mode: '--pending', now: SINCE }).ok, true);
});

test(`${SLUG} AC-15 takeWorktreeLock: a dead owner, a reused pid, an unreadable file or no /proc start are taken; none throws`, () => {
  const root = gitRepo('lock-wt2');
  mkdirSync(join(root, '.claude', 'state'), { recursive: true });
  const me = { pid: process.pid, pidStart: procStart(process.pid), mode: '--pending', now: SINCE };
  const dead = deadPid();
  const s = sleeper();
  for (const seed of [
    () => take(root, { pid: dead, pidStart: 7, mode: '--pending', now: SINCE }),
    () => take(root, { pid: s.pid, pidStart: s.start + 1, mode: '--pending', now: SINCE }),
    () => write(root, LOCK, '{"pid":'),
    () => write(root, LOCK, ''),
    () => write(root, LOCK, '[]'),
    () => take(root, { pid: s.pid, pidStart: null, mode: '--pending', now: SINCE }),
  ]) {
    rmSync(lockPath(root), { force: true });
    seed();
    const got = take(root, me);
    assert.equal(got.ok, true, `taken: ${JSON.stringify(got)}`);
    got.release();
    assert.ok(!existsSync(lockPath(root)));
  }
});

test(`${SLUG} R-4: release never removes a lock that another pid holds now`, () => {
  const root = gitRepo('lock-wt-other');
  mkdirSync(join(root, '.claude', 'state'), { recursive: true });
  const mine = take(root, { pid: process.pid, pidStart: procStart(process.pid), mode: '--pending', now: SINCE });
  assert.equal(mine.ok, true);
  const s = sleeper();
  const other = JSON.stringify({ pid: s.pid, pidStart: s.start, mode: 'round 3', since: SINCE });
  write(root, LOCK, other);
  mine.release();
  assert.equal(read(root, LOCK), other, 'the lock of the other pid is left as it is');
  const holder = take(root, { pid: process.pid, pidStart: procStart(process.pid), mode: '--pending', now: SINCE });
  assert.equal(holder.ok, false, 'the other pid still holds the lock');
  assert.equal(holder.holder.pid, s.pid);
});

// ------------------------------------------------------------------------ R-4
test(`${SLUG} R-4: two gate-mutate started together in a worktree — at most one reaches Stryker, the other exits 2`, { timeout: 600000 }, async () => {
  const ctx = scene({});
  const rounds = 4;
  for (let i = 0; i < rounds; i++) {
    rewriteLine(ctx, `server/${ctx.rel}`, 41 + i);
    rmSync(join(ctx.root, 'fake.log'), { force: true });
    const holds = [0, 1].map(() => join(tmp('r4-hold-'), 'release'));
    const runs = holds.map((hold) => spawnRun(ctx.root, PENDING, { spec: KILLED, env: { FAKE_HOLD: hold } }));
    const first = await Promise.race(runs.map((r, n) => r.exited.then((e) => ({ n, e }))));
    const winner = 1 - first.n;
    assert.equal(first.e.code, 2, `round ${i}: the run that lost exits 2, got ${JSON.stringify(first.e)}: ${runs[first.n].err()}`);
    await waitFile(`${holds[winner]}.started`);
    const started = holds.filter((h) => existsSync(`${h}.started`));
    assert.equal(started.length, 1, `round ${i}: exactly one run reached Stryker`);
    assert.equal(ran(ctx.root), 1, `round ${i}: one Stryker call`);
    assert.ok(existsSync(lockPath(ctx.root)) && read(ctx.root, LOCK).includes(String(runs[winner].child.pid)), `round ${i}: mutate-lock.json names the run that reached Stryker`);
    assert.match(JSON.stringify(runs[first.n].json()?.errors ?? runs[first.n].err()), /a gate-mutate run is live in this worktree/);
    const { writeFileSync } = await import('node:fs');
    writeFileSync(holds[winner], '');
    const done = await runs[winner].exited;
    assert.ok(done.code === 0 || done.code === 1, `round ${i}: the winner finishes: ${JSON.stringify(done)}`);
    assert.ok(!existsSync(lockPath(ctx.root)), `round ${i}: the lock is released`);
  }
});
