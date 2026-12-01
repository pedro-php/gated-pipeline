// Fix heavy-step-queue — memory containment and OOM preference of `slot.run`
// (systemd-run scope, fallback, oom_score_adj) and the `heavy-slot.mjs run`
// CLI. systemd is always a fake that logs its argv (P5).
// Run: node --test .claude/hooks/heavy-slot-contain.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  scrubEnv,
  killAll,
  gitRepo,
  tmp,
  join,
  existsSync,
  readFileSync,
  procStart,
  entry,
  writeQueue,
  entriesOf,
  readQueue,
  spawnOwner,
  fakeSystemd,
  probeCommand,
  runCli,
  NO_SYSTEMD,
} from './heavy-kit.mjs';

scrubEnv();
after(killAll);

const WARN = 'heavy: systemd-run --user unavailable — running without memory containment';
const scoped = (calls) => calls.filter((c) => c.includes('--'));
const beforeDashes = (c) => c.slice(0, c.indexOf('--'));

async function ownerRuns(name, { env = {}, runs, root } = {}) {
  const dir = env.HEAVY_SLOT_DIR ?? tmp('heavy-c-');
  const o = spawnOwner(name, {
    cwd: root ?? gitRepo(`wt-${name}`),
    env: { HEAVY_SLOT_DIR: dir, OWNER_RUNS: JSON.stringify(runs), ...env },
  });
  await o.exited;
  const ran = o.log().filter((l) => l.ev === 'ran');
  // The owner takes the slot OWNER_REPEAT times (default 1) and does every run each time.
  const expected = runs.length * Number(env.OWNER_REPEAT ?? 1);
  assert.equal(ran.length, expected, `owner ${name} ran ${ran.length}/${expected}: ${o.stderr()} ${JSON.stringify(o.log())}`);
  return { o, dir, ran, start: o.ev('start') };
}

// --------------------------------------------------------------------- AC-20

test('AC-20: slot.run wraps each command in `systemd-run --user --scope --quiet --unit=gated-heavy-<id>-<n> -p MemoryHigh=10G -p MemoryMax=13G --` and records scope', async () => {
  const sd = fakeSystemd();
  const dir = tmp('heavy-c20-');
  const [cmd, args] = probeCommand(dir);
  const { ran, start } = await ownerRuns('c20', {
    env: { HEAVY_SLOT_DIR: dir, ...sd.env },
    runs: [
      { cmd, args },
      { cmd, args },
    ],
  });
  const id = start.id;
  const calls = scoped(sd.runCalls());
  assert.equal(calls.length, 2, JSON.stringify(sd.runCalls()));
  for (const [i, c] of calls.entries()) {
    assert.deepEqual(beforeDashes(c), [
      '--user',
      '--scope',
      '--quiet',
      `--unit=gated-heavy-${id}-${i + 1}`,
      '-p',
      'MemoryHigh=10G',
      '-p',
      'MemoryMax=13G',
    ]);
  }
  const probes = ran.map((r) => JSON.parse(r.res.stdout));
  assert.equal(probes[0].entry?.scope, `gated-heavy-${id}-1.scope`);
  assert.equal(probes[1].entry?.scope, `gated-heavy-${id}-2.scope`);
  assert.equal(probes[0].slotId, id);
});

test('AC-20: GATE_MEM_HIGH / GATE_MEM_MAX set MemoryHigh / MemoryMax; HEAVY_SYSTEMD_RUN picks the binary', async () => {
  const sd = fakeSystemd();
  const { start } = await ownerRuns('c20b', {
    env: { ...sd.env, GATE_MEM_HIGH: '7G', GATE_MEM_MAX: '9G' },
    runs: [{ cmd: 'true', args: [] }],
  });
  const [c] = scoped(sd.runCalls());
  assert.ok(c, JSON.stringify(sd.runCalls()));
  assert.deepEqual(beforeDashes(c), [
    '--user',
    '--scope',
    '--quiet',
    `--unit=gated-heavy-${start.id}-1`,
    '-p',
    'MemoryHigh=7G',
    '-p',
    'MemoryMax=9G',
  ]);
});

// --------------------------------------------------------------------- AC-21

test('AC-21: a failing `systemd-run --user --scope --quiet true` probe — warn once per process on stderr, run without the prefix, scope null, own exit code', async () => {
  const sd = fakeSystemd();
  const dir = tmp('heavy-c21-');
  const [cmd, args] = probeCommand(dir);
  const { o, ran } = await ownerRuns('c21', {
    env: { HEAVY_SLOT_DIR: dir, ...sd.env, FAKE_SDR_FAIL: '1', OWNER_REPEAT: '2' },
    runs: [{ cmd: 'sh', args: ['-c', 'exit 4'] }, { cmd, args }],
  });
  // Two slots taken in one process, two runs each: the warning shows once.
  const warnings = o.stderr().split('\n').filter((l) => l.includes(WARN));
  assert.equal(warnings.length, 1, o.stderr());
  assert.ok(
    sd.runCalls().some((c) => c.join(' ') === '--user --scope --quiet true'),
    `the probe is \`<systemd-run> --user --scope --quiet true\`: ${JSON.stringify(sd.runCalls())}`
  );
  assert.deepEqual(scoped(sd.runCalls()), [], 'never prefixed once the probe failed');
  assert.equal(ran[0].res.status, 4);
  const p = JSON.parse(ran[1].res.stdout);
  assert.equal(p.entry?.scope, null);
  assert.equal(ran[1].res.status, 0);
});

test('AC-21: a missing systemd-run binary is the same fallback — warning, plain run, exit code kept', async () => {
  const { o, ran } = await ownerRuns('c21b', {
    env: { HEAVY_SYSTEMD_RUN: NO_SYSTEMD },
    runs: [{ cmd: 'sh', args: ['-c', 'exit 3'] }],
  });
  assert.equal(o.stderr().split('\n').filter((l) => l.includes(WARN)).length, 1, o.stderr());
  assert.equal(ran[0].res.status, 3);
});

// --------------------------------------------------------------------- AC-22

test('AC-22: a reentrant slot.run never prefixes systemd-run — the command inherits the caller\'s scope', async () => {
  const sd = fakeSystemd();
  const dir = tmp('heavy-c22-');
  const P = entry({ id: 'parent-22', kind: 'mechanic', pid: process.pid, pidStart: procStart(process.pid), scope: 'gated-heavy-parent-22-1.scope' });
  writeQueue(dir, [P]);
  const { start, ran } = await ownerRuns('c22', {
    env: { HEAVY_SLOT_DIR: dir, HEAVY_SLOT_ID: 'parent-22', ...sd.env },
    runs: [{ cmd: 'sh', args: ['-c', 'exit 0'] }],
  });
  assert.equal(start.reentrant, true);
  assert.equal(ran[0].res.status, 0);
  assert.deepEqual(scoped(sd.runCalls()), []);
  assert.deepEqual(readQueue(dir).entries, [P]);
});

// --------------------------------------------------------------------- AC-23

for (const [label, withSd] of [
  ['under systemd-run', true],
  ['without systemd-run', false],
]) {
  test(`AC-23: the command's first process has oom_score_adj 1000 before it runs, and its children inherit it (${label})`, async () => {
    const sd = fakeSystemd();
    const [cmd, args] = probeCommand('');
    const { ran } = await ownerRuns(`c23${withSd ? 's' : 'n'}`, {
      env: withSd ? sd.env : { HEAVY_SYSTEMD_RUN: NO_SYSTEMD },
      runs: [{ cmd, args }],
    });
    const p = JSON.parse(ran[0].res.stdout);
    assert.equal(p.oom, '1000');
    assert.equal(p.childOom, '1000');
    if (withSd) assert.equal(scoped(sd.runCalls()).length, 1);
  });
}

// --------------------------------------------------------------------- AC-52

test('AC-52: `heavy-slot.mjs run -- <cmd> [args…]` queues as kind run, runs contained in its own group with oom 1000, passes stdout/stderr through and exits with the command\'s code', () => {
  const sd = fakeSystemd();
  const dir = tmp('heavy-c52-');
  const root = gitRepo('wt-fifty-two');
  const script = `
const fs = require('node:fs');
const stat = fs.readFileSync('/proc/self/stat', 'utf8');
const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
const q = JSON.parse(fs.readFileSync(${JSON.stringify(dir)} + '/queue.json', 'utf8'));
const e = q.entries.find((x) => x.id === process.env.HEAVY_SLOT_ID);
console.log('OUT-52 ' + JSON.stringify({ kind: e && e.kind, worktree: e && e.worktree, pid: process.pid, pgid: Number(rest[2]), oom: fs.readFileSync('/proc/self/oom_score_adj', 'utf8').trim() }));
console.error('ERR-52');
process.exit(5);
`;
  const r = runCli(['run', '--', process.execPath, '-e', script], { cwd: root, env: { HEAVY_SLOT_DIR: dir, ...sd.env } });
  assert.equal(r.status, 5, r.stderr);
  const line = r.stdout.split('\n').find((l) => l.startsWith('OUT-52 '));
  assert.ok(line, `stdout passed through: ${r.stdout}`);
  const got = JSON.parse(line.slice('OUT-52 '.length));
  assert.equal(got.kind, 'run');
  assert.equal(got.worktree, root);
  assert.equal(got.pgid, got.pid, 'own process group');
  assert.equal(got.oom, '1000');
  assert.match(r.stderr, /ERR-52/);
  assert.equal(scoped(sd.runCalls()).length, 1, 'contained by systemd-run');
  assert.deepEqual(entriesOf(dir), [], 'the slot is released');
});

// --------------------------------------------------------------------- AC-53

test('AC-53: unknown subcommand, `run` without `--`, `run --` without a command — exit 2, a usage line on stderr, the queue untouched', () => {
  const root = gitRepo('wt-fifty-three');
  const missing = join(tmp('heavy-c53-'), 'queue-dir');
  const busy = tmp('heavy-c53b-');
  writeQueue(busy, [entry({ id: 'keep', pid: process.pid, pidStart: procStart(process.pid) })]);
  const bytes = readFileSync(join(busy, 'queue.json'), 'utf8');
  for (const args of [['frob'], ['run', 'npm', 'test'], ['run', '--'], ['run']]) {
    for (const dir of [missing, busy]) {
      const r = runCli(args, { cwd: root, env: { HEAVY_SLOT_DIR: dir } });
      assert.equal(r.status, 2, `${args.join(' ')} → ${r.status} ${r.stderr}`);
      assert.match(r.stderr, /usage|uso/i, `${args.join(' ')}: a usage line`);
      assert.equal(r.stdout, '');
    }
  }
  assert.ok(!existsSync(missing), 'no queue dir created');
  assert.equal(readFileSync(join(busy, 'queue.json'), 'utf8'), bytes);
});
