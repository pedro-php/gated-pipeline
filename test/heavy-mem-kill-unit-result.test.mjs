// Fix heavy-step-oom-auto-resume, gate round 1 — AC-9 where systemd stops the
// whole scope on an OOM kill (OOMPolicy=stop, its default): the rest of the
// scope gets SIGTERM and the cgroup is removed within milliseconds, so a
// sampled oom_kill almost never sees the rise. The unit's Result (`oom-kill`,
// kept on the failed unit until `reset-failed`) is the record. Also AC-3: the
// ceiling of `wait-mem` is measured on a monotonic clock.
// Run: node --test .claude/hooks/heavy-mem-kill-unit-result.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { constants } from 'node:os';
import { join } from 'node:path';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { scrubEnv, killAll, childEnv, tmp, gitRepo, fakeSystemd, spawnOwner, waitFor, writeConfig, entriesOf, sleep, HEAVY_LIB } from './heavy-kit.mjs';
import { makeRepoAt } from './heavy-preempt-kit.mjs';
import { HEAVY_MEM_KILLED_EXIT, heavyMemKilled } from './heavy-slot.mjs';

const SLUG = 'heavy-step-oom-auto-resume';
const MSG = 'heavy: killed by memory pressure (run) — run heavy-slot.mjs wait-mem in the background, then the same command';
const GIB_KB = 1024 * 1024;

scrubEnv();
const children = new Set();
after(async () => {
  for (const c of children) {
    try {
      c.kill('SIGKILL');
    } catch {
      /* gone */
    }
  }
  await killAll();
});

// The kit's fake systemd-run and cgroup tree, with a systemctl that keeps each
// unit's end the way systemd does: `<results>/<unit>` holds the Result the
// command left for its own unit. `show` answers ControlGroup, ActiveState and
// Result (`--value`: the values, else `Key=Value` lines) — active while the
// unit's cgroup holds a live pid and no Result was left, failed for a Result
// other than success; `reset-failed` drops a failed unit's Result; anything
// else (kill) goes to the kit's fake.
function systemdWithResult() {
  const sd = fakeSystemd();
  const results = join(sd.dir, 'results');
  mkdirSync(results, { recursive: true });
  const log = join(sd.dir, 'systemctl-result.log');
  const sctl = join(sd.dir, 'systemctl-result');
  writeFileSync(
    sctl,
    [
      '#!/usr/bin/env node',
      "const fs = require('node:fs');",
      "const { spawnSync } = require('node:child_process');",
      'const args = process.argv.slice(2);',
      `fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');`,
      'const unit = args[args.length - 1];',
      `const file = ${JSON.stringify(results)} + '/' + unit;`,
      "const result = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : null;",
      "const alive = (p) => { try { const t = fs.readFileSync('/proc/' + p + '/stat', 'utf8'); return t.slice(t.lastIndexOf(')') + 2)[0] !== 'Z'; } catch { return false; } };",
      `const procs = () => { try { return fs.readFileSync(${JSON.stringify(sd.cgroupFs)} + '/fake/' + unit + '/cgroup.procs', 'utf8').split('\\n').filter(Boolean); } catch { return []; } };`,
      "if (args.includes('show')) {",
      "  const active = result !== null ? (result === 'success' ? 'inactive' : 'failed') : procs().some(alive) ? 'active' : 'inactive';",
      "  const values = { ControlGroup: '/fake/' + unit, ActiveState: active, Result: result ?? 'success' };",
      "  const props = args.filter((a, i) => args[i - 1] === '-p');",
      "  process.stdout.write(props.map((p) => (args.includes('--value') ? values[p] : p + '=' + values[p])).join('\\n') + '\\n');",
      '  process.exit(0);',
      '}',
      "if (args.includes('reset-failed')) {",
      "  if (result !== null && result !== 'success') fs.rmSync(file, { force: true });",
      '  process.exit(0);',
      '}',
      `const r = spawnSync(${JSON.stringify(sd.systemctl)}, args, { stdio: 'inherit' });`,
      'process.exit(r.status ?? 1);',
      '',
    ].join('\n')
  );
  chmodSync(sctl, 0o755);
  return {
    ...sd,
    results,
    env: { ...sd.env, HEAVY_SYSTEMCTL: sctl },
    calls: () =>
      existsSync(log)
        ? readFileSync(log, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((l) => JSON.parse(l))
        : [],
  };
}

const UNIT = /^gated-heavy-.+-1\.scope$/;

// The command: leaves the Result of its own unit (systemd's record), removes
// its scope's cgroup the way systemd does when it stops the scope — no
// oom_kill is ever readable — then ends with the status or signal it is given.
const COMMAND = [
  "const fs = require('node:fs'); const path = require('node:path');",
  "const root = path.join(process.env.HEAVY_CGROUP_FS, 'fake');",
  "const unit = fs.readdirSync(root).find((d) => d.startsWith('gated-heavy-' + process.env.HEAVY_SLOT_ID + '-'));",
  "fs.writeFileSync(path.join(process.env.T_RESULTS, unit), process.env.T_RESULT + '\\n');",
  'fs.rmSync(path.join(root, unit), { recursive: true, force: true });',
  'if (process.env.T_SIGNAL) process.kill(process.pid, process.env.T_SIGNAL);',
  'else process.exit(Number(process.env.T_STATUS));',
].join('\n');

// `heavy-slot.mjs run -- <COMMAND>` at the default poll (HEAVY_SLOT_POLL_MS unset).
function runWithResult({ result, status = null, signal = null }) {
  const sd = systemdWithResult();
  const dir = tmp('heavy-unit-q-');
  const env = childEnv({
    ...sd.env,
    HEAVY_SLOT_DIR: dir,
    HEAVY_SLOT_KILL_GRACE_MS: '300',
    HEAVY_SLOT_POLL_MS: undefined,
    T_RESULTS: sd.results,
    T_RESULT: result,
    ...(signal ? { T_SIGNAL: signal } : { T_STATUS: String(status) }),
  });
  const r = spawnSync(process.execPath, [HEAVY_LIB, 'run', '--', process.execPath, '-e', COMMAND], {
    cwd: gitRepo('unit-result-wt'),
    env,
    encoding: 'utf8',
    timeout: 60000,
  });
  return { r, sd, dir, code: r.status ?? 128 + constants.signals[r.signal] };
}

// ------------------------------------------------- AC-9, the unit's Result

test(`${SLUG} AC-9: status 1, scope gone before the exit, oom_kill never readable, unit Result=oom-kill, default poll → 76, slot freed, unit reset`, () => {
  const { r, sd, dir, code } = runWithResult({ result: 'oom-kill', status: 1 });
  assert.equal(code, HEAVY_MEM_KILLED_EXIT, `exit: ${r.stderr}`);
  assert.ok(r.stderr.includes(MSG), `the stderr line: ${r.stderr}`);
  assert.deepEqual(entriesOf(dir), [], 'the slot is freed');
  const calls = sd.calls();
  const unit = calls.find((c) => c.includes('show') && c.includes('Result') && UNIT.test(c.at(-1)))?.at(-1);
  assert.ok(unit, `the unit's Result was asked: ${JSON.stringify(calls)}`);
  assert.ok(
    calls.some((c) => c[0] === '--user' && c[1] === 'reset-failed' && c.at(-1) === unit),
    `the failed unit is reset: ${JSON.stringify(calls)}`
  );
  assert.ok(!existsSync(join(sd.results, unit)), 'no failed scope is left behind');
});

test(`${SLUG} AC-9: killed by SIGTERM (systemd stopping the scope, OOMPolicy=stop) with unit Result=oom-kill → 76`, () => {
  const { r, dir, code } = runWithResult({ result: 'oom-kill', signal: 'SIGTERM' });
  assert.equal(code, HEAVY_MEM_KILLED_EXIT, `exit: ${r.stderr}`);
  assert.ok(r.stderr.includes(MSG), `the stderr line: ${r.stderr}`);
  assert.deepEqual(entriesOf(dir), [], 'the slot is freed');
});

for (const [result, end, want] of [
  ['success', { status: 1 }, 1],
  ['exit-code', { status: 1 }, 1],
  ['success', { signal: 'SIGTERM' }, 128 + constants.signals.SIGTERM],
]) {
  const how = end.signal ? `killed by ${end.signal}` : `status ${end.status}`;
  test(`${SLUG} AC-9: ${how}, unit Result=${result} → ${want}, an ordinary end`, () => {
    const { r, code } = runWithResult({ result, ...end });
    assert.equal(code, want, `exit as the command's own: ${r.stderr}`);
    assert.ok(!r.stderr.includes('killed by memory pressure'), `an ordinary end: ${r.stderr}`);
  });
}

// The queue's own kill (here the slot.run timeout) wins over the unit's Result.
test(`${SLUG} AC-9: a command the queue ended (timeout) is never a memory kill, whatever the unit's Result`, async () => {
  const sd = systemdWithResult();
  const dir = tmp('heavy-unit-tq-');
  const HANG = [
    "const fs = require('node:fs'); const path = require('node:path');",
    "const unit = fs.readdirSync(path.join(process.env.HEAVY_CGROUP_FS, 'fake')).find((d) => d.startsWith('gated-heavy-' + process.env.HEAVY_SLOT_ID + '-'));",
    "fs.writeFileSync(path.join(process.env.T_RESULTS, unit), 'oom-kill\\n');",
    'setInterval(() => {}, 1000);',
  ].join('\n');
  const o = spawnOwner('unit-timeout', {
    cwd: gitRepo('unit-timeout-wt'),
    env: {
      ...sd.env,
      HEAVY_SLOT_DIR: dir,
      HEAVY_SLOT_KILL_GRACE_MS: '300',
      HEAVY_SLOT_POLL_MS: undefined,
      T_RESULTS: sd.results,
      OWNER_RUNS: JSON.stringify([{ cmd: process.execPath, args: ['-e', HANG], opts: { timeout: 1000 } }]),
    },
  });
  await o.exited;
  assert.equal(o.code, 0, `the caller gets its result back: ${o.stderr()}`);
  assert.ok(!o.stderr().includes('killed by memory pressure'), o.stderr());
  const ran = o.ev('ran');
  assert.ok(ran, `slot.run returned: ${JSON.stringify(o.log())}`);
  assert.notEqual(ran.res.status, 0, 'the timeout ended the command');
  assert.deepEqual(entriesOf(dir), [], 'the slot is freed');
});

// --------------------------------------------- AC-9, heavyMemKilled + SIGTERM

for (const [label, input, want] of [
  ['SIGTERM, oom_kill 0→1, not by the queue', { status: null, signal: 'SIGTERM', oomBefore: 0, oomAfter: 1, byQueue: false }, true],
  ['SIGTERM, oom_kill 0→1, by the queue', { status: null, signal: 'SIGTERM', oomBefore: 0, oomAfter: 1, byQueue: true }, false],
  ['SIGTERM, oom_kill 0→0, not by the queue', { status: null, signal: 'SIGTERM', oomBefore: 0, oomAfter: 0, byQueue: false }, false],
]) {
  test(`${SLUG} AC-9: heavyMemKilled — ${label} → ${want}`, () => {
    assert.equal(heavyMemKilled(input), want);
  });
}

// --------------------------------------------- AC-9, on the real systemd

// A real scope and a real kernel OOM kill of a child (capped at 96 MiB, no
// swap) under the user's systemd with DefaultOOMPolicy=stop. Skipped when
// `systemd-run --user` is unavailable, the policy differs, or the scope's
// memory files cannot be written (the hog exits 99 before allocating).
const HOG = `
const fs = require('node:fs');
const cg = '/sys/fs/cgroup' + fs.readFileSync('/proc/self/cgroup', 'utf8').trim().split(':')[2];
try {
  fs.writeFileSync(cg + '/memory.max', String(96 * 1024 * 1024));
  fs.writeFileSync(cg + '/memory.swap.max', '0');
} catch {
  process.exit(99);
}
const a = [];
for (;;) a.push(Buffer.alloc(8 << 20, 1));
`;

function realStopPolicy() {
  const probe = spawnSync('systemd-run', ['--user', '--scope', '--quiet', 'true'], { stdio: 'ignore', timeout: 15000 });
  if (probe.status !== 0) return false;
  const policy = spawnSync('systemctl', ['--user', 'show', '-p', 'DefaultOOMPolicy', '--value'], { encoding: 'utf8', timeout: 10000 });
  return policy.status === 0 && policy.stdout.trim() === 'stop';
}
const REAL = realStopPolicy();

test(
  `${SLUG} AC-9: real systemd scope, a child killed by the kernel OOM killer, the top-level ends right after (status 1 or the stop's SIGTERM), default poll → 76`,
  { skip: REAL ? false : 'no `systemd-run --user` with DefaultOOMPolicy=stop' },
  (t) => {
    const hog = join(tmp('heavy-unit-hog-'), 'hog.cjs');
    writeFileSync(hog, HOG);
    const shells = [
      `${process.execPath} ${hog}; rc=$?; [ $rc = 99 ] && exit 99; exit 1`,
      `trap "exit 1" TERM; ${process.execPath} ${hog}; rc=$?; [ $rc = 99 ] && exit 99; exit 1`,
      `${process.execPath} ${hog}; rc=$?; [ $rc = 99 ] && exit 99; exit 1`,
    ];
    for (const sh of shells) {
      const env = childEnv({
        HEAVY_SYSTEMD_RUN: undefined,
        HEAVY_SLOT_DIR: tmp('heavy-unit-real-q-'),
        HEAVY_SLOT_KILL_GRACE_MS: '300',
        HEAVY_SLOT_POLL_MS: undefined,
        GATE_MEM_HIGH: '1G',
        GATE_MEM_MAX: '1G',
      });
      const r = spawnSync(process.execPath, [HEAVY_LIB, 'run', '--', 'sh', '-c', sh], { cwd: gitRepo('unit-real-wt'), env, encoding: 'utf8', timeout: 120000 });
      if (r.status === 99) {
        t.skip('the scope memory files are not writable');
        return;
      }
      assert.equal(r.status, HEAVY_MEM_KILLED_EXIT, `${sh}\n${r.stderr}`);
      assert.ok(r.stderr.includes(MSG), r.stderr);
    }
  }
);

// --------------------------------------------- AC-3, a monotonic clock

// Preload: 300 ms after start the wall clock (Date.now) jumps 2 h ahead; the
// monotonic clocks do not move.
const WALL_JUMP = `
const H2 = 2 * 3600 * 1000;
const realNow = Date.now.bind(Date);
const start = realNow();
Date.now = () => realNow() + (realNow() - start > 300 ? H2 : 0);
`;

const meminfo = (file, availGiB, totalGiB = 30) =>
  writeFileSync(file, `MemTotal:       ${totalGiB * GIB_KB} kB\nMemFree:        1 kB\nMemAvailable:   ${Math.round(availGiB * GIB_KB)} kB\n`);

test(`${SLUG} AC-3: wait-mem measures the ceiling on a monotonic clock — a 2 h jump of the wall clock past a 1 h ceiling keeps it waiting`, async () => {
  const root = makeRepoAt(tmp('heavy-unit-mw-'), 'wt', { 'server/src/a.ts': 'export const a = 1;\n' });
  mkdirSync(join(root, '.claude', 'state'), { recursive: true });
  writeFileSync(
    join(root, '.claude', 'state', 'current.json'),
    JSON.stringify({ item: 'x', slug: 'x', type: 'fix', stage: 'validation', gate: { round: 1 } }, null, 2) + '\n'
  );
  const dir = tmp('heavy-unit-mw-q-');
  writeConfig(dir, { waitCeilingHours: 1 });
  const info = join(tmp('heavy-unit-mw-m-'), 'meminfo');
  meminfo(info, 1);
  const preload = join(tmp('heavy-unit-mw-pre-'), 'preload.mjs');
  writeFileSync(preload, WALL_JUMP);
  const child = spawn(process.execPath, [join(root, '.claude', 'hooks', 'heavy-slot.mjs'), 'wait-mem', '--step', 'mechanic'], {
    cwd: root,
    env: childEnv({ HEAVY_SLOT_DIR: dir, HEAVY_MEMINFO: info, NODE_OPTIONS: `--import ${preload}` }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.add(child);
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));
  const exited = new Promise((r) => child.once('exit', (code, signal) => r({ code, signal })));
  let done = null;
  exited.then((e) => (done = e));
  await waitFor(() => done || stderr.includes('heavy: waiting for memory'), { timeout: 15000, what: 'wait-mem waiting' });
  // Well past the jump: many polls (40 ms) read a wall clock 2 h ahead.
  const until = Date.now() + 1200;
  while (!done && Date.now() < until) await sleep(25);
  meminfo(info, 20);
  const end = await Promise.race([exited, sleep(15000).then(() => null)]);
  assert.ok(end, `wait-mem exits once memory is back: ${stderr}`);
  assert.ok(!stderr.includes('did not come back'), `no ceiling on a wall-clock jump: ${stderr}`);
  assert.equal(end.code, 0, stderr);
});
