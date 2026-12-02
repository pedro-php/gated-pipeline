// Fix heavy-queue-hotfix-priority-preempt — the Stop hook restarts the wait
// episode of a worktree that gave its slot to a hotfix (AC-18):
// heavyLastPreemptAt(root) later than heavyWait.since moves `since` there.
// Same harness as heavy-stop.test.mjs: a tree with its own copy of the hooks,
// gate-mechanic/gate-mutate replaced by sleepers, its queue in its own
// git-common-dir.
// Run: node --test .claude/hooks/heavy-preempt-stop-hook.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, copyFileSync, realpathSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HOOKS, HOOK_MODULES } from './test-kit.mjs';
import { scrubEnv, sleep, heldEntry, writeQueue, writeConfig, killAll } from './heavy-kit.mjs';
import { specRows, ticks, durationMs, writeTicketsRaw, TTL_MS } from './heavy-preempt-kit.mjs';

scrubEnv();
const running = new Set();
after(async () => {
  for (const c of running) {
    try {
      c.kill('SIGKILL');
    } catch {
      /* gone */
    }
  }
  await killAll();
});

const SLEEPER = 'setTimeout(() => {}, 120000);\n';
const SESSION = 's-1';

function makeTree(state) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'heavy-pre-stop-')));
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  mkdirSync(join(root, '.claude', 'state'), { recursive: true });
  for (const f of HOOK_MODULES) copyFileSync(join(HOOKS, f), join(root, '.claude', 'hooks', f));
  for (const f of ['gate-mechanic.mjs', 'gate-mutate.mjs']) writeFileSync(join(root, '.claude', 'hooks', f), SLEEPER);
  writeFileSync(join(root, '.claude', 'state', 'current.json'), JSON.stringify(state, null, 2) + '\n');
  const r = spawnSync('git', ['init', '-q', '-b', 'development'], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return root;
}

const readState = (root) => JSON.parse(readFileSync(join(root, '.claude', 'state', 'current.json'), 'utf8'));
const queueDirOf = (root) => join(root, '.git', 'gated-heavy');

async function startStep(cwd, script) {
  const c = spawn(process.execPath, [script], { cwd, stdio: 'ignore' });
  running.add(c);
  await sleep(150);
  return c;
}

function runStop(root) {
  const env = { ...process.env };
  delete env.HEAVY_SLOT_ID;
  delete env.HEAVY_SLOT_DIR;
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'guard-completion.mjs')], {
    cwd: root,
    input: JSON.stringify({ cwd: root, session_id: SESSION }),
    encoding: 'utf8',
    env,
  });
  let out = {};
  try {
    out = r.stdout.trim() ? JSON.parse(r.stdout) : {};
  } catch {
    /* non-JSON stdout => allow */
  }
  return { decision: out.decision === 'block' ? 'block' : 'allow', reason: out.reason ?? '', status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const agoIso = (ms) => new Date(Date.now() - ms).toISOString();

// AC-18 with a ticket that is still valid (a 1 h old ticket of the rows has
// already expired: the TTL is 30 min) — of this worktree, and of another one.
for (const [whose, want] of [
  ['this worktree', 'allow'],
  ['another worktree', 'block'],
]) {
  test(`AC-18: heavyWait.since 13 h ago and a valid ticket of ${whose} preempted 10 min ago → ${want === 'allow' ? 'released, since = its preemptedAt' : 'blocked, since unchanged'}`, async () => {
    const since = agoIso(13 * 3600e3);
    const root = makeTree({ item: 'x', slug: 'x', type: 'fix', stage: 'implementation', mode: 'auto', session: SESSION, touched: new Date().toISOString(), heavyWait: { stage: 'implementation', since } });
    const dir = queueDirOf(root);
    writeConfig(dir, { waitCeilingHours: 12 });
    const preemptedAt = agoIso(10 * 60_000);
    writeTicketsRaw(dir, {
      tickets: [
        { worktree: whose === 'this worktree' ? root : '/x/other-worktree', kind: 'mutate', seq: 7, preemptedAt, expiresAt: new Date(Date.parse(preemptedAt) + TTL_MS).toISOString(), by: 'hotfix-requester' },
      ],
    });
    const step = await startStep(root, join(root, '.claude', 'hooks', 'gate-mutate.mjs'));
    try {
      const r = runStop(root);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.decision, want, r.stdout);
      const st = readState(root);
      if (want === 'allow') {
        assert.equal(Date.parse(st.heavyWait?.since), Date.parse(preemptedAt), `since = the ticket preemptedAt: ${st.heavyWait?.since}`);
        assert.equal(st.stopRounds?.implementation ?? 0, 0, 'not counted');
      } else {
        assert.equal(st.heavyWait?.since, since, 'another worktree never restarts this episode');
        assert.ok(r.reason.includes('wf.mjs bail "heavy queue for 13h"'), r.reason);
      }
    } finally {
      step.kill('SIGKILL');
    }
  });
}

for (const row of specRows('heavy-queue-hotfix-priority-preempt', 'AC-18')) {
  test(`AC-18.${row.ex}: heavyWait.since ${row['`heavyWait.since`']}, latest preemption ${row['most recent preemption of the worktree']}, heavy step alive ${row['heavy step alive']}, ceiling ${row.ceiling} → ${row['expected: stop']}; since ${row['expected: `heavyWait.since` after']}`, async () => {
    const since = agoIso(durationMs(row['`heavyWait.since`']));
    const root = makeTree({
      item: 'x',
      slug: 'x',
      type: 'fix',
      stage: 'implementation',
      mode: 'auto',
      session: SESSION,
      touched: new Date().toISOString(),
      heavyWait: { stage: 'implementation', since },
    });
    const dir = queueDirOf(root);
    const ceiling = /^(\d+) h$/.exec(row.ceiling.trim());
    if (!ceiling) throw new Error(`AC-18.${row.ex}: no setup for ceiling "${row.ceiling}"`);
    writeConfig(dir, { waitCeilingHours: Number(ceiling[1]) });

    // The latest preemption of the worktree, as the row puts it.
    const pre = row['most recent preemption of the worktree'].trim();
    let preemptedAt = null;
    let m;
    if ((m = /^ticket( of another worktree)? with `preemptedAt` (\d+ (?:h|min)) ago$/.exec(pre))) {
      preemptedAt = agoIso(durationMs(m[2]));
      writeTicketsRaw(dir, {
        tickets: [
          {
            worktree: m[1] ? '/x/other-worktree' : root,
            kind: 'mutate',
            seq: 7,
            preemptedAt,
            expiresAt: new Date(Date.parse(preemptedAt) + TTL_MS).toISOString(),
            by: 'hotfix-requester',
          },
        ],
      });
    } else if ((m = /^resumed entry with `preemptedAt` (\d+ (?:h|min)) ago$/.exec(pre))) {
      preemptedAt = agoIso(durationMs(m[1]));
      const e = heldEntry({ seq: 3, worktree: root, kind: 'mutate', state: 'waiting', startedAt: null, lane: 'normal', hotfixKind: null, preemptedAt });
      writeQueue(dir, [e.e], 3);
    } else if (pre !== 'none') throw new Error(`AC-18.${row.ex}: no setup for "${pre}"`);

    const alive = row['heavy step alive'].trim();
    const step = alive === 'yes' ? await startStep(root, join(root, '.claude', 'hooks', 'gate-mutate.mjs')) : null;
    if (alive !== 'yes') assert.equal(alive, 'no');
    try {
      const r = runStop(root);
      assert.equal(r.status, 0, r.stderr);
      const st = readState(root);
      const rounds = st.stopRounds?.implementation ?? 0;
      const want = row['expected: stop'].trim();
      if (want === 'released, without counting') {
        assert.equal(r.decision, 'allow', r.stdout);
        assert.equal(r.stdout.trim(), '', 'released = exit 0 with an empty stdout');
        assert.equal(rounds, 0, 'a released stop is not counted');
      } else if ((m = /^blocked, asks for `([^`]+)`$/.exec(want))) {
        assert.equal(r.decision, 'block', r.stdout);
        assert.ok(r.reason.includes(m[1]), `the block asks for ${m[1]}: ${r.reason}`);
      } else if (want === 'blocked and counted (normal path)') {
        assert.equal(r.decision, 'block', r.stdout);
        assert.equal(rounds, 1, 'counted like any block');
      } else throw new Error(`AC-18.${row.ex}: no check for "${want}"`);

      const after = row['expected: `heavyWait.since` after'].trim();
      if (/^the (ticket|entry)'s `preemptedAt`$/.test(after)) {
        assert.ok(st.heavyWait, 'heavyWait kept');
        assert.equal(Date.parse(st.heavyWait.since), Date.parse(preemptedAt), `since = the preemptedAt: ${st.heavyWait.since}`);
      } else if (after === 'unchanged') {
        assert.equal(st.heavyWait?.since, since, 'since unchanged');
      } else if (after === '`heavyWait` removed') {
        assert.equal(st.heavyWait, undefined);
      } else throw new Error(`AC-18.${row.ex}: no check for "${after}" ${ticks(after)}`);
    } finally {
      if (step) step.kill('SIGKILL');
    }
  });
}
