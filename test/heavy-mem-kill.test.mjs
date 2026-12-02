// Fix heavy-step-oom-auto-resume — a step killed for memory inside the slot:
// heavyMemKilled (AC-9, as a unit and through `heavy-slot.mjs run --` under a
// fake systemd-run and a fake cgroup tree) and the callers that must record
// nothing when the slot exits 76 (AC-10).
// Run: node --test .claude/hooks/heavy-mem-kill.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { constants } from 'node:os';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { scrubEnv, killAll, childEnv, tmp, gitRepo, fakeSystemd, HEAVY_LIB } from './heavy-kit.mjs';
import { killAllPreempt, spawnNode, until, readQueueFile, wfRun, fakeLog } from './heavy-preempt-kit.mjs';
import { flowRepo, startOwner, preemptRunning, exitOf, cleanup, stateOf, readText, leftovers } from './heavy-preempt-gate-kit.mjs';
import { hookRegistry } from './packages.mjs';
import { HEAVY_MEM_KILLED_EXIT, heavyMemKilled } from './heavy-slot.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

scrubEnv();
after(async () => {
  await killAllPreempt();
  await killAll();
});

const none = (cell) => /^—$/.test(cell.trim());
const MSG = (kind) => `heavy: killed by memory pressure (${kind}) — run heavy-slot.mjs wait-mem in the background, then the same command`;

// "0→1" → [0, 1]; "unreadable at the end" → [0, null]
function oomOf(cell) {
  const m = /(\d+)→(\d+)/.exec(cell);
  if (m) return [Number(m[1]), Number(m[2])];
  assert.match(cell, /unreadable/, `AC-9: no reading of "${cell}"`);
  return [0, null];
}
const byQueueOf = (cell) => /preemption/.test(cell);

// ---------------------------------------------------------------- AC-9, unit

for (const row of specRows('heavy-step-oom-auto-resume', 'AC-9')) {
  test(`AC-9.${row.ex}: heavyMemKilled — status ${row.status}, signal ${row.signal}, oom_kill ${row['oom_kill before→after']}, ended by the queue: ${row['ended by the queue']} → ${row['expected: process output']}`, () => {
    const [oomBefore, oomAfter] = oomOf(row['oom_kill before→after']);
    const got = heavyMemKilled({
      status: none(row.status) ? null : Number(row.status),
      signal: none(row.signal) ? null : row.signal.trim(),
      oomBefore,
      oomAfter,
      byQueue: byQueueOf(row['ended by the queue']),
    });
    assert.equal(got, row['expected: process output'].trim() === '76');
  });
}

test('AC-9: HEAVY_MEM_KILLED_EXIT is 76', () => {
  assert.equal(HEAVY_MEM_KILLED_EXIT, 76);
});

// ----------------------------------------- AC-9, through `heavy-slot.mjs run`

// The command of a row: writes the oom_kill of its own fake scope (the unit is
// gated-heavy-<HEAVY_SLOT_ID>-<n>), then ends the way the row says.
const COMMAND = [
  "const fs = require('node:fs'); const path = require('node:path');",
  'const cg = process.env.HEAVY_CGROUP_FS; const id = process.env.HEAVY_SLOT_ID;',
  'const after = Number(process.env.T_OOM_AFTER);',
  "if (after >= 0) for (const d of fs.readdirSync(path.join(cg, 'fake'))) {",
  "  if (d.startsWith('gated-heavy-' + id + '-')) fs.writeFileSync(path.join(cg, 'fake', d, 'memory.events'), 'low 0\\nhigh 0\\nmax 0\\noom 0\\noom_kill ' + after + '\\n');",
  '}',
  'if (process.env.T_SIGNAL) process.kill(process.pid, process.env.T_SIGNAL);',
  'else process.exit(Number(process.env.T_STATUS));',
].join('\n');

function runRow(row) {
  const [, after] = oomOf(row['oom_kill before→after']);
  const sd = fakeSystemd();
  const dir = tmp('heavy-kill-q-');
  const cwd = gitRepo('kill-wt');
  const env = childEnv({
    ...sd.env,
    HEAVY_SLOT_DIR: dir,
    HEAVY_SLOT_KILL_GRACE_MS: '300',
    T_OOM_AFTER: after === null ? '-1' : String(after),
    ...(none(row.signal) ? { T_STATUS: row.status.trim() } : { T_SIGNAL: row.signal.trim() }),
  });
  const r = spawnSync(process.execPath, [HEAVY_LIB, 'run', '--', process.execPath, '-e', COMMAND], { cwd, env, encoding: 'utf8', timeout: 60000 });
  return { r, dir, code: r.status ?? 128 + constants.signals[r.signal] };
}

for (const row of specRows('heavy-step-oom-auto-resume', 'AC-9')) {
  const queued = byQueueOf(row['ended by the queue']);
  const before = /^(\d+)→/.exec(row['oom_kill before→after']);
  if (queued || (before && before[1] !== '0')) continue; // preemption: below; a non-zero start cannot be seeded from outside
  test(`AC-9.${row.ex} via heavy-slot.mjs run: status ${row.status}, signal ${row.signal}, oom_kill ${row['oom_kill before→after']} → ${row['expected: process output']}`, () => {
    const { r, dir, code } = runRow(row);
    const want = row['expected: process output'].trim();
    if (want === '76') {
      assert.equal(code, HEAVY_MEM_KILLED_EXIT, `exit: ${r.stderr}`);
      assert.ok(r.stderr.includes(MSG('run')), `the stderr line: ${r.stderr}`);
      assert.deepEqual(readQueueFile(dir)?.entries ?? [], [], 'the slot is freed');
    } else {
      assert.ok(!r.stderr.includes('killed by memory pressure'), `an ordinary end: ${r.stderr}`);
      const expected = none(row.signal) ? Number(row.status) : 128 + constants.signals[row.signal.trim()];
      assert.equal(code, expected, `exit as the command's own: ${r.stderr}`);
    }
  });
}

// A kill by the queue itself (preemption) stays 75, also when escalated to SIGKILL.
for (const row of specRows('heavy-step-oom-auto-resume', 'AC-9')) {
  if (!byQueueOf(row['ended by the queue'])) continue;
  test(`AC-9.${row.ex} via heavy-slot.mjs run: the queue ends it (${row['ended by the queue']}) → ${row['expected: process output']}`, async () => {
    const dir = tmp('heavy-kill-pq-');
    const cwd = gitRepo('kill-pwt');
    const ignore = /escalated/.test(row['ended by the queue']) ? "process.on('SIGTERM', () => {}); " : '';
    const env = { HEAVY_SLOT_DIR: dir, HEAVY_SLOT_KILL_GRACE_MS: '300' };
    const owner = spawnNode('mem-run', HEAVY_LIB, ['run', '--', process.execPath, '-e', `${ignore}setInterval(() => {}, 1000);`], { cwd, env });
    await preemptRunning({ dir }, [owner]);
    const exited = await exitOf(owner, 15000);
    assert.ok(exited, `the owner exits: ${owner.stderr().slice(-800)}`);
    assert.equal(owner.code, Number(/^(\d+)/.exec(row['expected: process output'])[1]), owner.stderr().slice(-800));
    assert.ok(!owner.stderr().includes('killed by memory pressure'), owner.stderr());
  });
}

// The tree: a gate-mutate killed in the slot leaves Stryker's instrumentation,
// the exit is 76, the tree is back to its bytes and the slot is free.
test('AC-9.b end to end: a gate-mutate killed by SIGKILL inside the slot → 76, tree restored, slot freed', async () => {
  const repo = flowRepo('mutate');
  const before = Object.fromEntries(repo.targets.map((t) => [t, readText(repo.root, t)]));
  const owner = startOwner(repo, 'premutate', { FAKE_STRYKER_ON_TERM: 'ignore-mutated', FAKE_BLOCK: '*' });
  try {
    await until(() => fakeLog(join(repo.root, 'fake.log')).some((l) => l.ev === 'instrumented'), { owners: [owner], timeout: 30000, what: 'Stryker running' });
    const running = (readQueueFile(repo.dir)?.entries ?? []).find((e) => e.state === 'running' && e.pgid);
    assert.ok(running, 'the slot holds a command');
    process.kill(running.pgid, 'SIGKILL'); // the command only; Stryker is left behind, instrumented
    const exited = await exitOf(owner, 20000);
    assert.ok(exited, `the owner exits: ${owner.stderr().slice(-1200)}`);
    assert.equal(owner.code, HEAVY_MEM_KILLED_EXIT, owner.stderr().slice(-1200));
    assert.ok(owner.stderr().includes('heavy: killed by memory pressure ('), owner.stderr().slice(-1200));
    assert.ok(owner.stderr().includes('— run heavy-slot.mjs wait-mem in the background, then the same command'), owner.stderr().slice(-1200));
    for (const t of repo.targets) assert.equal(readText(repo.root, t), before[t], `${t}: the bytes from before Stryker`);
    assert.deepEqual(leftovers(repo), [], 'no backup, no runner leftover');
    assert.deepEqual(readQueueFile(repo.dir)?.entries ?? [], [], 'the slot is freed');
  } finally {
    cleanup(repo);
  }
});

// ------------------------------------------------------------------- AC-10

const currentJson = (root) => readFileSync(join(root, '.claude', 'state', 'current.json'), 'utf8');
const APPS = hookRegistry().filter((e) => e.kind === 'app');
const TWO_PKGS = [APPS.find((e) => e.runner === 'jest' && e.dbTests).id, APPS.find((e) => e.runner === 'vitest').id];
const PREMUTATE_MSG =
  'wf: round premutate was killed by memory pressure (exit 76) — nothing was recorded; run heavy-slot.mjs wait-mem --step premutate, then wf.mjs round premutate again (no round is spent)';

const FAKE_GATE_MUTATE = (code) => `process.exit(${code});\n`;

for (const row of specRows('heavy-step-oom-auto-resume', 'AC-10')) {
  test(`AC-10.${row.ex}: ${row.command}, slot exits ${row['slot exits']} → exit ${row['expected: exit']}, ${row['expected: state']}`, async () => {
    const cmd = row.command.replaceAll('`', '').trim();
    const want = Number(row['expected: exit']);
    if (cmd === 'gate-mechanic.mjs') {
      const slotExit = Number(/^(\d+)/.exec(row['slot exits'])[1]);
      const repo = flowRepo('mechanic', { pkgs: TWO_PKGS });
      const mlog = join(repo.root, 'mlog.mjs');
      const ready = join(tmp('heavy-kill-mech-'), 'ready');
      const sd = fakeSystemd();
      let env = {};
      if (slotExit === 76) {
        // The second package's test run dies the way the kernel's OOM killer
        // leaves it: its scope's memory.events counts an oom_kill, exit 1.
        const oom = [
          "if (process.env.MECH_OOM_STEP === step) {",
          "  const fs = await import('node:fs'); const p = await import('node:path');",
          "  for (const d of fs.readdirSync(p.join(process.env.HEAVY_CGROUP_FS, 'fake'))) if (d.startsWith('gated-heavy-' + process.env.HEAVY_SLOT_ID + '-')) fs.writeFileSync(p.join(process.env.HEAVY_CGROUP_FS, 'fake', d, 'memory.events'), 'oom_kill 1\\n');",
          '  process.kill(process.pid, "SIGKILL");',
          '}',
          '',
        ].join('\n');
        writeFileSync(mlog, readFileSync(mlog, 'utf8').replace("const step = process.argv[2];\n", `const step = process.argv[2];\n${oom}`));
        env = { ...sd.env, MECH_OOM_STEP: `${TWO_PKGS[1]}-test` };
      } else {
        env = { MECH_BLOCK: `${TWO_PKGS[0]}-test`, MECH_READY: ready };
      }
      const stateBefore = currentJson(repo.root);
      const owner = startOwner(repo, 'mechanic', env);
      try {
        if (slotExit === 75) {
          await until(() => existsSync(ready), { owners: [owner], timeout: 30000, what: 'the test phase running' });
          await preemptRunning(repo, [owner]);
        }
        const exited = await exitOf(owner, 60000);
        assert.ok(exited, `the mechanic exits: ${owner.stderr().slice(-1200)}`);
        assert.equal(owner.code, want, `exit: ${owner.stderr().slice(-1200)}`);
        assert.equal(owner.stdout(), '', 'no FACTS on stdout');
        assert.equal(currentJson(repo.root), stateBefore, 'current.json byte for byte');
      } finally {
        cleanup(repo);
      }
      return;
    }
    if (/^heavy-slot\.mjs run/.test(cmd)) {
      const dir = tmp('heavy-kill-e-');
      const cwd = gitRepo('kill-e-wt');
      const env = childEnv({ HEAVY_SLOT_DIR: dir, HEAVY_SLOT_KILL_GRACE_MS: '300' });
      const r = spawnSync(process.execPath, [HEAVY_LIB, 'run', '--', process.execPath, '-e', "process.kill(process.pid, 'SIGKILL')"], { cwd, env, encoding: 'utf8', timeout: 60000 });
      assert.equal(r.status, want, r.stderr);
      assert.ok(r.stderr.includes(MSG('run')), r.stderr);
      return;
    }
    assert.equal(cmd, 'wf.mjs round premutate', `no setup for "${cmd}"`);
    const repo = flowRepo('mutate');
    const env = { HEAVY_SLOT_DIR: repo.dir, FAKE_REPORTS: repo.killed };
    if (/^0$/.test(row['slot exits'].trim())) {
      const r = wfRun(repo.root, ['round', 'premutate'], env);
      assert.equal(r.status, want, `${r.stderr}${r.stdout}`);
      assert.equal(stateOf(repo.root).gate?.premutate?.exit, 0, 'gate.premutate recorded');
      return;
    }
    const gm = join(repo.root, '.claude', 'hooks', 'gate-mutate.mjs');
    const real = readFileSync(gm, 'utf8');
    const stateBefore = currentJson(repo.root);
    writeFileSync(gm, FAKE_GATE_MUTATE(Number(row['slot exits'].trim())));
    try {
      const r = wfRun(repo.root, ['round', 'premutate'], env);
      assert.equal(r.status, want, `${r.stderr}${r.stdout}`);
      assert.ok((r.stderr + r.stdout).includes(PREMUTATE_MSG), `the message: ${r.stderr}${r.stdout}`);
      assert.equal(currentJson(repo.root), stateBefore, 'current.json byte for byte');
    } finally {
      writeFileSync(gm, real);
    }
  });
}
