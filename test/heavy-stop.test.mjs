// Fix heavy-step-queue — the auto-mode Stop gate while a heavy step runs in
// the background: heavyStepRunning(root) and the per-episode ceiling that
// guard-completion.mjs keeps in `heavyWait`.
// Feature pipeline-exemplos-autonomia AC-32: the ceiling is 12 h by default
// and the only way out the Stop text offers is `wf.mjs bail`.
// Run: node --test .claude/hooks/heavy-stop.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, copyFileSync, realpathSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HOOKS, HOOK_MODULES } from './test-kit.mjs';
import { scrubEnv, heavyLib, alive, sleep } from './heavy-kit.mjs';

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
});

const SLEEPER = 'setTimeout(() => {}, 120000);\n';

// A tree with its own copy of the hooks; the heavy entry points are replaced
// by sleepers so a "running heavy step" is just a live process with the
// right argv and cwd.
function makeTree(state) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'heavy-stop-')));
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  mkdirSync(join(root, '.claude', 'state'), { recursive: true });
  mkdirSync(join(root, 'server'), { recursive: true });
  for (const f of HOOK_MODULES) copyFileSync(join(HOOKS, f), join(root, '.claude', 'hooks', f));
  for (const f of ['gate-mechanic.mjs', 'gate-mutate.mjs']) writeFileSync(join(root, '.claude', 'hooks', f), SLEEPER);
  // heavy-slot.mjs stays the real module (guard-completion imports it); its
  // `run`/`status` argv is exercised through a sleeper at a twin path.
  if (state) writeState(root, state);
  return root;
}

// The same tree as its own git repo: the heavy-queue configuration lives in
// the git-common-dir, so this tree reads the defaults, never this machine's.
function makeGitTree(state) {
  const root = makeTree(state);
  const r = spawnSync('git', ['init', '-q', '-b', 'development'], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return root;
}

function writeState(root, state) {
  writeFileSync(join(root, '.claude', 'state', 'current.json'), JSON.stringify(state, null, 2) + '\n');
}
const readState = (root) => JSON.parse(readFileSync(join(root, '.claude', 'state', 'current.json'), 'utf8'));

// Start a live process: `node <script> [args]` with cwd.
async function startStep(cwd, script, args = []) {
  const c = spawn(process.execPath, [script, ...args], { cwd, stdio: 'ignore' });
  running.add(c);
  await sleep(150);
  return {
    c,
    async stop() {
      c.kill('SIGKILL');
      await new Promise((r) => (c.exitCode !== null || c.signalCode !== null ? r() : c.once('exit', r)));
      running.delete(c);
    },
  };
}

// A sleeper whose argv is `.../.claude/hooks/heavy-slot.mjs <args>` — kept
// outside `root` so its cwd decides which tree it belongs to.
function heavySlotTwin() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'heavy-twin-')));
  mkdirSync(join(dir, '.claude', 'hooks'), { recursive: true });
  const file = join(dir, '.claude', 'hooks', 'heavy-slot.mjs');
  writeFileSync(file, SLEEPER);
  return file;
}

function runStop(root, payload) {
  const env = { ...process.env };
  delete env.HEAVY_SLOT_ID;
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'guard-completion.mjs')], {
    cwd: root,
    input: JSON.stringify(payload),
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

const SESSION = 's-1';
const live = (over = {}) => ({
  item: 'x',
  slug: 'x',
  type: 'fix',
  stage: 'implementation',
  mode: 'auto',
  session: SESSION,
  touched: new Date().toISOString(),
  ...over,
});
const hoursAgo = (h) => new Date(Date.now() - h * 3600e3).toISOString();
const rounds = (st) => st.stopRounds?.implementation ?? 0;

// --------------------------------------------------------------------- AC-42

test('AC-42: heavyStepRunning(root) sees gate-mechanic, gate-mutate and `heavy-slot.mjs run` with cwd inside root — not another tree, not `status`', async () => {
  const { heavyStepRunning } = await heavyLib();
  const root = makeTree(null);
  const other = makeTree(null);
  const twin = heavySlotTwin();
  assert.equal(heavyStepRunning(root), false, 'nothing running');

  const cases = [
    [root, join(root, '.claude', 'hooks', 'gate-mechanic.mjs'), [], true],
    [join(root, 'server'), join(root, '.claude', 'hooks', 'gate-mutate.mjs'), ['--pending'], true],
    [root, '.claude/hooks/gate-mechanic.mjs', ['--json'], true],
    [root, twin, ['run', '--', 'npm', 'test'], true],
    [root, twin, ['status'], false],
    [other, join(other, '.claude', 'hooks', 'gate-mechanic.mjs'), [], false],
    [other, join(other, '.claude', 'hooks', 'gate-mutate.mjs'), [], false],
  ];
  for (const [cwd, script, args, want] of cases) {
    const s = await startStep(cwd, script, args);
    try {
      assert.equal(heavyStepRunning(root), want, `${script} ${args.join(' ')} in ${cwd}`);
    } finally {
      await s.stop();
    }
  }
  assert.equal(heavyStepRunning(root), false);
});

// --------------------------------------------------------------------- AC-43

test('AC-43: auto, live item, heavy step running, under the ceiling — the stop is released, stopRounds untouched, heavyWait = { stage, since: now }', async () => {
  const root = makeTree(live({ stopRounds: { implementation: 1 } }));
  const s = await startStep(root, join(root, '.claude', 'hooks', 'gate-mechanic.mjs'));
  try {
    const t0 = Date.now();
    const r = runStop(root, { cwd: root, session_id: SESSION });
    const t1 = Date.now();
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.decision, 'allow', r.stdout);
    const st = readState(root);
    assert.equal(rounds(st), 1, 'a released stop is not counted');
    assert.equal(st.heavyWait?.stage, 'implementation');
    const since = Date.parse(st.heavyWait?.since);
    assert.ok(since >= t0 - 1000 && since <= t1 + 1000, `since ${st.heavyWait?.since}`);

    // Same episode: the clock keeps its start.
    const again = runStop(root, { cwd: root, session_id: SESSION });
    assert.equal(again.decision, 'allow');
    assert.equal(readState(root).heavyWait.since, st.heavyWait.since);
    assert.equal(rounds(readState(root)), 1);
  } finally {
    await s.stop();
  }
});

// --------------------------------------------------------------------- AC-44
// pipeline-exemplos-autonomia AC-32: the ceiling went from 2 h to 12 h and the
// way out is `wf.mjs bail`, never `wf.mjs await`.

test('AC-32: a heavy wait of 3 h and of 11 h is under the default 12 h ceiling — the stop is still released, uncounted', async () => {
  for (const hours of [3.2, 11.5]) {
    const since = hoursAgo(hours);
    const root = makeGitTree(live({ heavyWait: { stage: 'implementation', since } }));
    const s = await startStep(root, join(root, '.claude', 'hooks', 'gate-mutate.mjs'));
    try {
      const r = runStop(root, { cwd: root, session_id: SESSION });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.decision, 'allow', `${hours} h in: ${r.stdout}`);
      const st = readState(root);
      assert.equal(rounds(st), 0, 'a released stop is not counted');
      assert.equal(st.heavyWait?.since, since, 'same episode: the clock keeps its start');
    } finally {
      await s.stop();
    }
  }
});

test('AC-32: past the default 12 h ceiling in the same episode — the stop blocks, counts, and asks for `wf.mjs bail "heavy queue for <N>h"`; nothing is signalled', async () => {
  const root = makeGitTree(live({ heavyWait: { stage: 'implementation', since: hoursAgo(13.2) } }));
  const s = await startStep(root, join(root, '.claude', 'hooks', 'gate-mutate.mjs'));
  try {
    const r = runStop(root, { cwd: root, session_id: SESSION });
    assert.equal(r.decision, 'block', r.stdout);
    assert.ok(r.reason.includes('node .claude/hooks/wf.mjs bail "heavy queue for 13h"'), r.reason);
    assert.doesNotMatch(r.reason, /wf\.mjs await/);
    assert.doesNotMatch(r.reason, /mode pause/);
    assert.equal(rounds(readState(root)), 1, 'counted like any block');
    await sleep(100);
    assert.ok(alive(s.c.pid), 'the heavy step is never killed by the Stop hook');
    assert.equal(s.c.signalCode, null);
  } finally {
    await s.stop();
  }
});

for (const stage of ['tests', 'implementation', 'validation', 'docs']) {
  const way = stage === 'docs' ? 'wf.mjs finish (bail is refused in docs)' : 'wf.mjs bail';
  test(`AC-32: at ${stage}, the Stop block text offers ${way} as the way out — never await, never mode pause`, () => {
    const root = makeGitTree(live({ stage }));
    const r = runStop(root, { cwd: root, session_id: SESSION });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.decision, 'block', `an unfinished item at ${stage} blocks: ${r.stdout}`);
    assert.doesNotMatch(r.reason, /\bawait\b/, r.reason);
    assert.doesNotMatch(r.reason, /mode pause/, r.reason);
    if (stage === 'docs') assert.match(r.reason, /wf\.mjs finish/, r.reason);
    else assert.match(r.reason, /node \.claude\/hooks\/wf\.mjs bail\b/, r.reason);
  });
}

// --------------------------------------------------------------------- AC-45

test('AC-45: a heavyWait from another stage does not count — it is replaced by { stage: current, since: now } and the stop is released', async () => {
  const root = makeTree(live({ heavyWait: { stage: 'tests', since: hoursAgo(5) } }));
  const s = await startStep(root, join(root, '.claude', 'hooks', 'gate-mechanic.mjs'));
  try {
    const t0 = Date.now();
    const r = runStop(root, { cwd: root, session_id: SESSION });
    assert.equal(r.decision, 'allow', r.stdout);
    const st = readState(root);
    assert.equal(st.heavyWait?.stage, 'implementation');
    assert.ok(Date.parse(st.heavyWait.since) >= t0 - 1000, st.heavyWait.since);
    assert.equal(rounds(st), 0);
  } finally {
    await s.stop();
  }
});

test('AC-45: a stop with no heavy step alive deletes heavyWait and takes the normal path; the next wait starts a new episode', async () => {
  const root = makeTree(live({ heavyWait: { stage: 'implementation', since: hoursAgo(1.5) } }));
  const r = runStop(root, { cwd: root, session_id: SESSION });
  assert.equal(r.decision, 'block', 'normal path: an unfinished auto item blocks');
  const st = readState(root);
  assert.equal(st.heavyWait, undefined);
  assert.equal(rounds(st), 1);

  const s = await startStep(root, join(root, '.claude', 'hooks', 'gate-mechanic.mjs'));
  try {
    const t0 = Date.now();
    const next = runStop(root, { cwd: root, session_id: SESSION });
    assert.equal(next.decision, 'allow');
    assert.ok(Date.parse(readState(root).heavyWait?.since) >= t0 - 1000, 'a fresh episode');
  } finally {
    await s.stop();
  }
});

// --------------------------------------------------------------------- AC-46

test('AC-46: with awaitingUser pending and a heavy step alive, awaitingUser is consumed first; the heavy check comes after', async () => {
  const root = makeTree(live({ awaitingUser: 'which inbox?' }));
  const s = await startStep(root, join(root, '.claude', 'hooks', 'gate-mechanic.mjs'));
  try {
    const first = runStop(root, { cwd: root, session_id: SESSION });
    assert.equal(first.decision, 'allow');
    const st = readState(root);
    assert.equal(st.awaitingUser, undefined, 'the hand-back is consumed');
    assert.equal(st.heavyWait, undefined, 'the heavy branch did not run on this stop');

    const second = runStop(root, { cwd: root, session_id: SESSION });
    assert.equal(second.decision, 'allow', 'released by the heavy step now');
    assert.equal(readState(root).heavyWait?.stage, 'implementation');
    assert.equal(rounds(readState(root)), 0);
  } finally {
    await s.stop();
  }
});
