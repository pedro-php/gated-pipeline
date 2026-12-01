// Fix heavy-step-oom-auto-resume — heavyStepRunning counts `wait-mem` (AC-6), the
// queue admits by memory with a 60 s reservation (AC-7) and a hotfix incident
// waiting only for memory still preempts (AC-8).
// Run: node --test .claude/hooks/heavy-mem-admit.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scrubEnv, killAll, heavyLib, tmp, heldEntry, writeConfig, entriesOf, sleep, procStart, childEnv, HEAVY_CLI } from './heavy-kit.mjs';
import {
  stateRepo,
  spawnPreemptOwner,
  editQueue,
  until,
  observe,
  killAllPreempt,
  ticks,
  HOTFIX_INCIDENT,
  HOTFIX_SMALL,
  FIX_STATE,
} from './heavy-preempt-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SLUG = 'heavy-step-oom-auto-resume';
const GIB = 2 ** 30;
const SLEEPER = 'setTimeout(() => {}, 120000);\n';

scrubEnv();
const spawned = new Set();
after(async () => {
  for (const c of spawned) {
    try {
      process.kill(c.pid, 'SIGKILL');
    } catch {
      /* gone */
    }
  }
  await killAllPreempt();
  await killAll();
});

// ---------------------------------------------------------------------- AC-6

// <parent>/<name> as a git tree whose .claude/hooks/heavy-slot.mjs is a sleeper.
function tree(parent, name) {
  const root = join(parent, name);
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  mkdirSync(join(root, 'server'), { recursive: true });
  writeFileSync(join(root, '.claude', 'hooks', 'heavy-slot.mjs'), SLEEPER);
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: root }).status, 0);
  return root;
}

const isZombie = (pid) => {
  try {
    const t = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return t.slice(t.lastIndexOf(')') + 2)[0] === 'Z';
  } catch {
    return false;
  }
};

for (const row of specRows('heavy-step-oom-auto-resume', 'AC-6')) {
  test(`heavy-step-oom-auto-resume AC-6.${row.ex}: ${row['processo vivo']} in ${row.cwd} → ${row['esperado']}`, async () => {
    const { heavyStepRunning } = await heavyLib();
    const parent = realpathSync(mkdtempSync(join(tmpdir(), 'heavy-mem6-')));
    const root = tree(parent, 'heavy-step-oom-auto-resume');
    const sibling = tree(parent, 'heavy-step-oom-auto-resume-2');
    const proc = row['processo vivo'];
    const where = row.cwd;
    const cwd = /irmã/.test(where) ? sibling : /server\//.test(where) ? join(root, 'server') : root;
    const script = /absoluto/.test(proc) ? join(root, '.claude', 'hooks', 'heavy-slot.mjs') : '.claude/hooks/heavy-slot.mjs';
    if (/^`grep /.test(proc)) {
      // `grep wait-mem heavy-slot.mjs` blocks opening a FIFO named heavy-slot.mjs.
      spawnSync('mkfifo', [join(cwd, 'heavy-slot.mjs')]);
      spawned.add(spawn('grep', ['wait-mem', 'heavy-slot.mjs'], { cwd, stdio: 'ignore' }));
    } else if (/zumbi/.test(proc)) {
      // perl forks, execs the wait-mem twin in the child and never waits for it.
      const p = spawn(
        'perl',
        ['-e', '$|=1; $p=fork; if(!$p){exec @ARGV} print "$p\\n"; sleep 120', process.execPath, script, 'wait-mem', '--step', 'mechanic'],
        { cwd, stdio: ['ignore', 'pipe', 'ignore'] }
      );
      spawned.add(p);
      const pid = await new Promise((r) => p.stdout.once('data', (d) => r(Number(String(d).trim()))));
      await sleep(200);
      process.kill(pid, 'SIGKILL');
      await until(() => isZombie(pid), { what: 'the wait-mem process becomes a zombie' });
    } else {
      const args = /heavy-slot\.mjs status/.test(proc) ? ['status'] : /heavy-slot\.mjs run/.test(proc) ? ['run', '--', 'npm', 'test'] : ['wait-mem', '--step', 'mechanic'];
      spawned.add(spawn(process.execPath, [script, ...args], { cwd, stdio: 'ignore' }));
    }
    await sleep(250);
    assert.equal(heavyStepRunning(root), row['esperado'].startsWith('true'));
  });
}

// ---------------------------------------------------------------------- AC-7

const memText = (g) => `MemTotal: ${64 * 1024 * 1024} kB\nMemAvailable: ${g * 1024 * 1024} kB\n`;

function memFile(cell) {
  const file = join(tmp('heavy-mem7-info-'), 'meminfo');
  const m = /^(\d+)G$/.exec(cell.trim());
  writeFileSync(file, m ? memText(Number(m[1])) : 'unreadable garbage\n');
  return file;
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

for (const row of specRows('heavy-step-oom-auto-resume', 'AC-7')) {
  test(`heavy-step-oom-auto-resume AC-7.${row.ex}: ${row['slots livres']} free, ${row['quem espera']} waiting, ${row.faixa}, ${row.MemAvailable} → ${row['esperado']}`, async () => {
    const dir = tmp('heavy-mem7-');
    const ctl = tmp('heavy-mem7-ctl-');
    const meminfo = memFile(row.MemAvailable);
    const reentrant = row['quem espera'] === 'reentrante';
    const free = reentrant ? 0 : Number(row['slots livres']);
    const waiters = reentrant ? 1 : parseInt(row['quem espera'], 10);
    const recentM = /^(\d+)(?: \(há (\d+) s\))?/.exec(row['admitidas há < 60 s rodando']);
    const nRecent = Number(recentM[1]);
    const recentAge = recentM[2] ? Number(recentM[2]) : 600;
    const nRecentCounted = recentAge < 60 ? nRecent : 0;
    const runningOld = !reentrant && free === 0 ? 1 : 0;
    const slots = reentrant ? 1 : free + nRecent + runningOld;
    writeConfig(dir, { slots, memHigh: '8G', memMax: '9G' });
    const env = { HEAVY_SLOT_DIR: dir, HEAVY_MEMINFO: meminfo };

    if (reentrant) {
      // The parent: a live `sh` holding a running entry; its child runs `heavy-slot.mjs run`.
      const go = join(ctl, 'go');
      const rc = join(ctl, 'rc');
      const out = join(ctl, 'out');
      const sh = spawn(
        'sh',
        ['-c', `while [ ! -f '${go}' ]; do sleep 0.05; done; '${process.execPath}' '${HEAVY_CLI}' run -- sh -c "echo ran > '${out}'"; echo $? > '${rc}'`],
        { stdio: ['ignore', 'ignore', 'pipe'], env: childEnv({ ...env, HEAVY_SLOT_ID: 'parent-entry' }) }
      );
      spawned.add(sh);
      let err = '';
      sh.stderr.on('data', (d) => (err += d));
      const ago = new Date(Date.now() - 600_000).toISOString();
      await editQueue(dir, (q) => {
        q.entries.push({
          id: 'parent-entry', seq: 1, worktree: '/x/wt-parent', branch: 'fix/p', kind: 'mechanic', lane: 'normal', hotfixKind: null,
          pid: sh.pid, pidStart: procStart(sh.pid), pgid: null, pgidStart: null, scope: null, state: 'running', enqueuedAt: ago, startedAt: ago,
        });
        q.seq = 1;
      });
      writeFileSync(go, '1');
      await until(() => existsSync(rc), { timeout: 8000, what: 'the reentrant command ends' });
      assert.equal(readFileSync(rc, 'utf8').trim(), '0', err);
      assert.ok(existsSync(out), 'the command ran in the parent slot');
      assert.doesNotMatch(err, /waiting for memory|meminfo/);
      assert.deepEqual(entriesOf(dir).map((e) => e.id), ['parent-entry'], 'no new entry was queued');
      return;
    }

    let seq = 0;
    const addRunning = async (ageSec) => {
      seq += 1;
      const f = heldEntry({ seq, lane: 'normal', worktree: `/x/wt-run-${seq}`, startedAt: new Date(Date.now() - ageSec * 1000).toISOString() });
      await editQueue(dir, (q) => {
        q.entries.push(f.e);
        q.seq = seq;
      });
    };
    for (let i = 0; i < runningOld; i++) await addRunning(600);
    for (let i = 0; i < nRecent; i++) await addRunning(recentAge);

    const owners = [];
    for (let i = 0; i < waiters; i++) {
      const name = `W${i + 1}`;
      const root = stateRepo(`wt-mem7-${name}`, row.faixa === 'hotfix' ? HOTFIX_INCIDENT : FIX_STATE);
      const o = spawnPreemptOwner(name, { cwd: root, env: { ...env, OWNER_HOLD: join(ctl, `release-${name}`) } });
      await until(() => entriesOf(dir).find((e) => e.pid === o.pid), { owners: [o], what: `${name} is queued` });
      owners.push(o);
    }

    const exp = row['esperado'];
    const started = (o) => Boolean(o.ev('start'));
    const noStart = async (o, ms = 700) => {
      const hit = await observe(() => (started(o) ? o.name : null), { polls: Math.ceil(ms / 40) });
      assert.equal(hit, null, `${o.name} must not start: ${o.stderr()}`);
    };
    const memLine = (o) => /waiting for memory \(/.test(o.stderr());

    if (/^admitida/.test(exp)) {
      await until(() => started(owners[0]), { owners: [owners[0]], timeout: 8000, what: 'the entry is admitted' });
      assert.doesNotMatch(owners[0].stderr(), /waiting for memory/);
      if (/aviso uma vez/.test(exp)) {
        const lines = owners[0].stderr().split('\n').filter((l) => l === 'heavy: cannot read meminfo — memory check skipped');
        assert.equal(lines.length, 1, owners[0].stderr());
      }
    } else if (/^só a 1ª admitida/.test(exp)) {
      await until(() => started(owners[0]), { owners: [owners[0]], timeout: 8000, what: 'the first is admitted' });
      await until(() => memLine(owners[1]), { owners: [owners[1]], what: 'the second says it waits for memory' });
      await noStart(owners[1]);
      assert.match(owners[1].stderr(), /waiting for memory \(3\.0G free, need 9\.0G\)/);
    } else if (/^espera slot/.test(exp)) {
      await until(() => /in queue, behind /.test(owners[0].stderr()), { owners: [owners[0]], what: 'the queue line' });
      await noStart(owners[0]);
      assert.doesNotMatch(owners[0].stderr(), /waiting for memory/);
    } else if (/^a 2ª segue atrás/.test(exp)) {
      await until(() => memLine(owners[0]), { owners: [owners[0]], what: 'the first waits for memory' });
      await noStart(owners[0]);
      await noStart(owners[1], 300);
      assert.equal(entriesOf(dir).filter((e) => e.state === 'waiting').length, 2);
    } else {
      assert.match(exp, /^espera/, `AC-7.${row.ex}: no check for "${exp}"`);
      const left = row.MemAvailable.trim().replace('G', '') * 1 - 9 * nRecentCounted;
      const wanted = new RegExp(esc(`waiting for memory (${left.toFixed(1)}G free, need 9.0G)`));
      const t = ticks(exp)[0];
      if (t) assert.ok(wanted.test(t), `the spec line ${t}`);
      await until(() => wanted.test(owners[0].stderr()), { owners: [owners[0]], what: `stderr ${wanted}` });
      await noStart(owners[0]);
      assert.equal(entriesOf(dir).find((e) => e.pid === owners[0].pid)?.state, 'waiting');
    }
  });
}

test('heavy-step-oom-auto-resume AC-7: heavyMemAdmit — MemAvailable − limit × recent ≥ limit; free is what is left after the reservation', async () => {
  const { heavyMemAdmit } = await heavyLib();
  let checked = 0;
  for (const row of specRows('heavy-step-oom-auto-resume', 'AC-7')) {
    const m = /^(\d+)G$/.exec(row.MemAvailable.trim());
    if (!m || !/^[1-9]\d*$/.test(row['slots livres'])) continue;
    const cell = row['admitidas há < 60 s rodando'];
    const limit = 9 * GIB;
    const available = Number(m[1]) * GIB;
    const recent = /há 61 s/.test(cell) ? 0 : Number(/^(\d+)/.exec(cell)[1]);
    const got = heavyMemAdmit({ available, limit, recent });
    assert.equal(got.free, available - limit * recent, `AC-7.${row.ex} free`);
    if (/^só a 1ª admitida/.test(row['esperado'])) {
      // Two waiters: the 1st is admitted on its own check; the 2nd then sees the 1st as a
      // reservation admitted < 60 s ago and waits.
      assert.equal(got.admit, true, `AC-7.${row.ex} 1st admit`);
      const second = heavyMemAdmit({ available, limit, recent: recent + 1 });
      assert.equal(second.free, available - limit * (recent + 1), `AC-7.${row.ex} 2nd free`);
      assert.equal(second.admit, false, `AC-7.${row.ex} 2nd admit`);
    } else {
      assert.equal(got.admit, /^admitida/.test(row['esperado']), `AC-7.${row.ex} admit`);
    }
    checked += 1;
  }
  assert.ok(checked >= 5);
});

test('heavy-step-oom-auto-resume AC-7: meminfo is read again at each poll — memory that comes back admits the waiting entry', async () => {
  const dir = tmp('heavy-mem7r-');
  const meminfo = memFile('5G');
  writeConfig(dir, { slots: 1, memHigh: '8G', memMax: '9G' });
  const root = stateRepo('wt-mem7-reread', FIX_STATE);
  const o = spawnPreemptOwner('W', { cwd: root, env: { HEAVY_SLOT_DIR: dir, HEAVY_MEMINFO: meminfo, OWNER_HOLD: join(tmp('heavy-mem7r-ctl-'), 'x') } });
  await until(() => /waiting for memory \(5\.0G free, need 9\.0G\)/.test(o.stderr()), { owners: [o], what: 'waits at 5G' });
  assert.equal(o.ev('start'), undefined);
  writeFileSync(meminfo, memText(12));
  await until(() => o.ev('start'), { owners: [o], timeout: 8000, what: 'admitted once memory is back' });
});

// ---------------------------------------------------------------------- AC-8

for (const row of specRows('heavy-step-oom-auto-resume', 'AC-8')) {
  test(`heavy-step-oom-auto-resume AC-8.${row.ex}: ${row.hotfix}, waits for ${row['espera por']}, ${row['esperando há']} → ${row['esperado']}`, async () => {
    const dir = tmp('heavy-mem8-');
    const ctl = tmp('heavy-mem8-ctl-');
    const forMemory = /^memória/.test(row['espera por']);
    const minutes = Number(/^(\d+) min/.exec(row['esperando há'])[1]);
    const graceM = /graça (\d+)/.exec(row['esperando há']);
    const nRunning = Number(row['normais rodando de outra worktree']);
    const cfg = { slots: forMemory ? nRunning + 1 : nRunning, memHigh: '8G', memMax: '9G' };
    if (graceM) cfg.preemptGraceMinutes = Number(graceM[1]);
    writeConfig(dir, cfg);
    const meminfo = memFile(forMemory ? '5G' : '20G');

    const victims = [];
    for (let i = 0; i < nRunning; i++) {
      const f = heldEntry({ seq: i + 1, lane: 'normal', worktree: `/x/wt-normal-${i + 1}`, startedAt: new Date(Date.now() - (20 - 5 * i) * 60_000).toISOString() });
      victims.push(f);
      await editQueue(dir, (q) => {
        q.entries.push(f.e);
        q.seq = i + 1;
      });
    }
    const newest = victims[victims.length - 1].e;
    const root = stateRepo('wt-mem8-hot', row.hotfix === 'incident' ? HOTFIX_INCIDENT : HOTFIX_SMALL, { branch: 'fix/hot-a' });
    const o = spawnPreemptOwner('H', { cwd: root, env: { HEAVY_SLOT_DIR: dir, HEAVY_MEMINFO: meminfo, OWNER_HOLD: join(ctl, 'release') } });
    const mine = await until(() => entriesOf(dir).find((e) => e.pid === o.pid), { owners: [o], what: 'H is queued' });
    await editQueue(dir, (q) => {
      q.entries.find((e) => e.id === mine.id).enqueuedAt = new Date(Date.now() - minutes * 60_000).toISOString();
    });

    if (/preemptBy/.test(row['esperado'])) {
      await until(() => entriesOf(dir).find((e) => e.id === newest.id)?.preemptBy?.id === mine.id, { timeout: 8000, what: 'preemptBy on the newest normal' });
      const others = entriesOf(dir).filter((e) => e.id !== newest.id && e.id !== mine.id);
      assert.ok(others.every((e) => !e.preemptBy), 'only the newest is asked');
      assert.equal(entriesOf(dir).find((e) => e.id === mine.id).state, 'waiting');
    } else {
      assert.match(row['esperado'], /^nada/);
      if (forMemory) await until(() => /waiting for memory/.test(o.stderr()), { owners: [o], what: 'H waits only for memory' });
      const hit = await observe(() => entriesOf(dir).find((e) => e.preemptBy || e.preemptRequestedAt) ?? null);
      assert.equal(hit, null, `no preemption request: ${JSON.stringify(hit)}`);
    }
  });
}
