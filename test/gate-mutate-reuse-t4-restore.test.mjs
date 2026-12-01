// Feature gate-mutate-reuse-speedup — AC-12: a run that dies (exit 2, 75 or 76)
// hands back the base it found. Before the first Stryker, `mutation.json` and the
// mark of every package that will run are copied to `mutation.pre-run.json` and
// `gate-carry.pre-run.json` (in `reports/mutation/`); a death puts the bytes
// back (at the end of the run for exit 2; at the latest at the start of the next
// run for 75 and 76); exit 0 or 1 drops the copies; an unreadable or missing copy
// is put back as it is or dropped, never thrown, and the reset reasons of today
// (`no-mark`, `mark-corrupt`, `report-mismatch`) decide.
// Runner over the approved rows (spec-rows/gate-mutate-reuse-speedup.json).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-reuse-t4-restore.test.mjs
import { specRows } from './mutate-incremental-kit.test.mjs';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  rows,
  scene,
  openRound1,
  configChange,
  retryWith,
  rewriteLine,
  roundRun,
  killedAll,
  expectOut,
  parked,
  preempt,
  killRun,
  gateMutate,
  read,
  write,
  existsSync,
  rmSync,
  join,
  cleanup,
} from './gate-mutate-reuse-t4-kit.test.mjs';

after(cleanup);

const REPORT = 'reports/mutation/mutation.json';
const MARK = 'reports/mutation/gate-carry.json';
const PRE_REPORT = 'reports/mutation/mutation.pre-run.json';
const PRE_MARK = 'reports/mutation/gate-carry.pre-run.json';

// The report and the mark of each package, as bytes.
const snap = (ctx, pkgs) => Object.fromEntries(pkgs.map((p) => [p, { report: read(ctx.root, `${p}/${REPORT}`), mark: read(ctx.root, `${p}/${MARK}`) }]));
const sameBytes = (ctx, before, pkgs, what) => {
  const now = snap(ctx, pkgs);
  for (const p of pkgs) {
    assert.ok(before[p].report !== null && before[p].mark !== null, `fixture: ${p} had a report and a mark`);
    assert.equal(now[p].report, before[p].report, `${what}: ${p}/mutation.json is back to its bytes`);
    assert.equal(now[p].mark, before[p].mark, `${what}: ${p}/gate-carry.json is back to its bytes`);
  }
};
const noCopies = (ctx, pkgs, what) => {
  for (const p of pkgs) for (const f of [PRE_REPORT, PRE_MARK]) assert.ok(!existsSync(join(ctx.root, p, f)), `${what}: ${p}/${f} is gone`);
};

// A scene with a recorded premutate; `both` adds the socket package. The tree
// changes (server line 40, socket line 3) and can be put back.
function pendingScene({ both = false } = {}) {
  const ctx = scene({ both });
  const pkgs = both ? ['server', 'socket'] : ['server'];
  const before = snap(ctx, pkgs);
  for (const p of pkgs) assert.ok(before[p].mark !== null && before[p].report !== null, `fixture: ${p} has a valid mark`);
  const originals = { [`server/${ctx.rel}`]: read(ctx.root, `server/${ctx.rel}`), ...(both ? { [`socket/${ctx.socketRel}`]: read(ctx.root, `socket/${ctx.socketRel}`) } : {}) };
  return {
    ctx,
    pkgs,
    before,
    change() {
      rewriteLine(ctx, `server/${ctx.rel}`, 40);
      if (both) rewriteLine(ctx, `socket/${ctx.socketRel}`, 3, ' // socket');
    },
    revert() {
      for (const [rel, text] of Object.entries(originals)) write(ctx.root, rel, text);
    },
  };
}
const pending = (ctx, spec, opts = {}) => gateMutate(ctx.root, ['--pending'], { spec, env: opts.env ?? {} });

const SCENARIOS = {
  // --pending, the fake of socket exits 1 → exit 2; both packages are given back.
  async a(row) {
    assert.match(row['execução'], /^`--pending`, fake sai com 1 em `socket` \(exit 2\)$/);
    assert.equal(row['base antes'], 'marcas válidas em `server` e `socket`');
    const s = pendingScene({ both: true });
    s.change();
    const died = pending(s.ctx, { server: { default: 'Killed' }, socket: { default: 'Killed', exit: 1 } });
    assert.equal(died.status, 2, `the run dies with exit 2: ${died.stderr}${died.stdout}`);
    assert.match(row['esperado: `mutation.json` e marca'], /^os de antes, mesmos bytes, nos dois$/);
    sameBytes(s.ctx, s.before, s.pkgs, 'exit 2');
    noCopies(s.ctx, s.pkgs, 'exit 2');
    const next = pending(s.ctx, killedAll(s.ctx));
    return { ctx: s.ctx, next };
  },
  // the round run, Stryker fails → exit 2
  async b(row) {
    assert.match(row['execução'], /^rodada, Stryker com erro \(exit 2\)$/);
    const ctx = scene({});
    const pkgs = ['server'];
    const before = snap(ctx, pkgs);
    openRound1(ctx);
    retryWith(ctx, () => configChange(ctx, 'server'));
    const died = roundRun(ctx, { server: { default: 'Killed', exit: 1 } });
    assert.equal(died.status, 2, `the round dies with exit 2: ${died.stderr}${died.stdout}`);
    assert.match(row['esperado: `mutation.json` e marca'], /^os de antes, mesmos bytes$/);
    sameBytes(ctx, before, pkgs, 'exit 2');
    noCopies(ctx, pkgs, 'exit 2');
    return { ctx, next: roundRun(ctx, killedAll(ctx)) };
  },
  // preempted by a hotfix → 75; at the latest the next run gives the base back
  async c(row) {
    assert.match(row['execução'], /^`--pending` preemptado por hotfix \(exit 75\)$/);
    const s = pendingScene();
    s.change();
    const held = await parked(s.ctx.root, ['--pending'], { spec: { server: { default: 'Killed' } } });
    const req = await preempt(held.run);
    const ended = await held.run.exited;
    await req.s.kill();
    assert.equal(ended.code, 75, `the preempted run exits 75: ${held.run.err()}`);
    s.revert();
    const next = pending(s.ctx, { server: { default: 'Killed' } });
    assert.match(row['esperado: `mutation.json` e marca'], /^os de antes, mesmos bytes, no mais tardar no começo da execução seguinte$/);
    assert.ok(next.json, `the next run prints JSON: ${next.stderr}${next.stdout}`);
    sameBytes(s.ctx, s.before, s.pkgs, 'after the next run started');
    noCopies(s.ctx, s.pkgs, 'next run');
    return { ctx: s.ctx, next };
  },
  // killed by memory (76), source already restored: no mark until the next run
  async d(row) {
    assert.match(row['execução'], /^`--pending` morto por memória \(exit 76\) no meio do `server`, fonte já restaurado$/);
    const s = pendingScene();
    s.change();
    const died = pending(s.ctx, { server: { default: 'Killed' } }, { env: { FAKE_SIGKILL: '1' } });
    assert.equal(died.status, 76, `the run is killed by memory: ${died.stderr}${died.stdout}`);
    assert.match(row['esperado: `mutation.json` e marca'], /^marca ausente até a próxima execução$/);
    assert.equal(read(s.ctx.root, `server/${MARK}`), null, 'the mark is absent until the next run');
    s.revert();
    const next = pending(s.ctx, { server: { default: 'Killed' } });
    assert.ok(next.json, `the next run prints JSON: ${next.stderr}${next.stdout}`);
    sameBytes(s.ctx, s.before, s.pkgs, 'the next run started by putting the base back');
    return { ctx: s.ctx, next };
  },
  // a record with exit 0 and no mark: nothing to give back, and `no-mark` decides
  async e(row) {
    assert.match(row['execução'], /^`--pending`, exit 2$/);
    assert.equal(row['base antes'], 'registro exit 0, nenhuma marca');
    const s = pendingScene();
    rmSync(join(s.ctx.root, 'server', MARK), { force: true });
    s.change();
    const died = pending(s.ctx, { server: { default: 'Killed', exit: 1 } });
    assert.equal(died.status, 2, `the run dies with exit 2: ${died.stderr}${died.stdout}`);
    assert.equal(row['esperado: `mutation.json` e marca'], 'nenhuma marca');
    assert.equal(read(s.ctx.root, `server/${MARK}`), null, 'no mark');
    noCopies(s.ctx, s.pkgs, 'exit 2');
    return { ctx: s.ctx, next: pending(s.ctx, { server: { default: 'Killed' } }) };
  },
  // exit 0: new mark and report, and no copies left
  async f(row) {
    assert.match(row['execução'], /^`--pending`, exit 0$/);
    const s = pendingScene();
    s.change();
    const held = await parked(s.ctx.root, ['--pending'], { spec: { server: { default: 'Killed' } } });
    assert.equal(read(s.ctx.root, `server/${PRE_REPORT}`), s.before.server.report, 'while Stryker runs, mutation.pre-run.json holds the report of before');
    assert.equal(read(s.ctx.root, `server/${PRE_MARK}`), s.before.server.mark, 'while Stryker runs, gate-carry.pre-run.json holds the mark of before');
    held.release();
    const ended = await held.run.exited;
    assert.ok(ended.code === 0 || ended.code === 1, `the run ends: ${held.run.err()}${held.run.outText()}`);
    assert.match(row['esperado: `mutation.json` e marca'], /^marca e relatório novos, sem `mutation\.pre-run\.json` nem `gate-carry\.pre-run\.json`$/);
    noCopies(s.ctx, s.pkgs, 'exit 0');
    const now = snap(s.ctx, s.pkgs);
    assert.ok(now.server.mark !== null && now.server.mark !== s.before.server.mark, 'the mark is the new one');
    assert.ok(now.server.report !== null, 'the report is the new one');
    assert.equal(row['esperado: execução seguinte'], '—');
    return { ctx: s.ctx, next: null };
  },
  // killed with the source still instrumented: the next run says it and puts the base back (exit 2)
  async g(row) {
    assert.match(row['execução'], /^`--pending` morto \(exit 76\) com o fonte ainda instrumentado$/);
    const s = pendingScene();
    s.change();
    const held = await parked(s.ctx.root, ['--pending'], { spec: { server: { default: 'Killed' } }, env: { FAKE_INSTRUMENT: '1' } });
    assert.ok(read(s.ctx.root, `server/${s.ctx.rel}`).includes('stryMutAct_'), 'fixture: the source is instrumented while Stryker runs');
    killRun(held.run, held.fakePid);
    await held.run.exited;
    held.release();
    const second = pending(s.ctx, { server: { default: 'Killed' } });
    assert.equal(second.status, 2, `the next run is today's died-mid-Stryker exit 2: ${second.stderr}${second.stdout}`);
    assert.match(JSON.stringify(second.json?.errors), /previous gate-mutate run died mid-Stryker/);
    assert.match(row['esperado: `mutation.json` e marca'], /a próxima repõe `mutation\.json` e marca e sai exit 2 com `previous gate-mutate run died mid-Stryker`/);
    sameBytes(s.ctx, s.before, s.pkgs, 'the next run');
    const third = pending(s.ctx, { server: { default: 'Killed' } });
    return { ctx: s.ctx, next: third };
  },
  // a copy of the mark with broken bytes: put back as it is, `mark-corrupt` decides
  async h(row) {
    assert.match(row['execução'], /^`--pending` morto \(exit 76\); `gate-carry\.pre-run\.json` com `\{"tree":` \(bytes quebrados\)$/);
    const s = pendingScene();
    s.change();
    const died = pending(s.ctx, { server: { default: 'Killed' } }, { env: { FAKE_SIGKILL: '1' } });
    assert.equal(died.status, 76, `the run is killed by memory: ${died.stderr}${died.stdout}`);
    write(s.ctx.root, `server/${PRE_MARK}`, '{"tree":');
    s.revert();
    const next = pending(s.ctx, { server: { default: 'Killed' } });
    assert.match(row['esperado: `mutation.json` e marca'], /^marca reposta com os bytes quebrados, sem lançar$/);
    assert.ok(next.json, `the next run does not throw, and prints JSON: ${next.stderr}${next.stdout}`);
    assert.ok(!/TypeError|SyntaxError|at .*\.mjs:\d+/.test(next.stderr), `no exception reaches stderr: ${next.stderr}`);
    return { ctx: s.ctx, next };
  },
  // the copy of the report is gone: `report-mismatch` decides
  async i(row) {
    assert.match(row['execução'], /^`--pending` morto \(exit 76\); `mutation\.pre-run\.json` apagado à mão$/);
    const s = pendingScene();
    s.change();
    const died = pending(s.ctx, { server: { default: 'Killed' } }, { env: { FAKE_SIGKILL: '1' } });
    assert.equal(died.status, 76, `the run is killed by memory: ${died.stderr}${died.stdout}`);
    assert.ok(existsSync(join(s.ctx.root, 'server', PRE_REPORT)), 'fixture: the dead run left mutation.pre-run.json');
    rmSync(join(s.ctx.root, 'server', PRE_REPORT), { force: true });
    s.revert();
    const next = pending(s.ctx, { server: { default: 'Killed' } });
    assert.match(row['esperado: `mutation.json` e marca'], /^marca reposta, `mutation\.json` ausente$/);
    assert.ok(next.json, `the next run does not throw: ${next.stderr}${next.stdout}`);
    return { ctx: s.ctx, next };
  },
  // another run is live: refused, nothing touched
  async j(row) {
    assert.match(row['execução'], /^`gate-mutate\.mjs` com outra execução viva no worktree$/);
    const s = pendingScene();
    s.change();
    const held = await parked(s.ctx.root, ['--pending'], { spec: { server: { default: 'Killed' } } });
    const copies = { report: read(s.ctx.root, `server/${PRE_REPORT}`), mark: read(s.ctx.root, `server/${PRE_MARK}`) };
    assert.equal(copies.report, s.before.server.report, 'fixture: the live run holds mutation.pre-run.json with the report of before');
    assert.equal(copies.mark, s.before.server.mark, 'fixture: the live run holds gate-carry.pre-run.json with the mark of before');
    const before = snap(s.ctx, s.pkgs);
    const second = pending(s.ctx, { server: { default: 'Killed' } });
    assert.equal(second.status, 2, `the second run is refused: ${second.stderr}${second.stdout}`);
    assert.match(JSON.stringify(second.json?.errors), /a gate-mutate run is live in this worktree/);
    assert.deepEqual(snap(s.ctx, s.pkgs), before, 'the second run touches neither the report nor the mark');
    assert.equal(read(s.ctx.root, `server/${PRE_REPORT}`), copies.report, 'the second run leaves the live run copy of the report');
    assert.equal(read(s.ctx.root, `server/${PRE_MARK}`), copies.mark, 'the second run leaves the live run copy of the mark');
    held.release();
    await held.run.exited;
    assert.equal(row['esperado: execução seguinte'], '—');
    return { ctx: s.ctx, next: null };
  },
};

for (const row of specRows('gate-mutate-reuse-speedup', 'AC-12')) {
  test(`AC-12.${row.ex}: ${row['execução']} · base ${row['base antes']} → ${row['esperado: `mutation.json` e marca']} · seguinte ${row['esperado: execução seguinte']}`, async () => {
    const scenario = SCENARIOS[row.ex];
    assert.equal(typeof scenario, 'function', `a scenario for the row ${row.ex}`);
    const { ctx, next } = await scenario(row);
    const cell = row['esperado: execução seguinte'];
    if (next) expectOut(ctx, cell, next);
  });
}

// AC-12.j, the run that still waits for its heavy slot: it already holds its copies of
// the base, so it is live from that moment — a second run (`--pending`) is refused and
// leaves the copies, and when the waiting run dies (exit 2) its base comes back.
import { spawnRun, waitFile } from './gate-mutate-reuse-t4-kit.test.mjs';
import { until, readQueueFile } from './heavy-preempt-kit.mjs';

test('gate-mutate-reuse-speedup AC-12.j a run waiting for the slot is live: a second run is refused and the base comes back on its death', { timeout: 300000 }, async () => {
  // Another worktree's run holds the only slot of the queue the waiting run joins.
  const other = scene();
  rewriteLine(other, `server/${other.rel}`, 40);
  const holder = await parked(other.root, ['--pending'], { spec: { server: { default: 'Killed' } }, env: { HEAVY_SLOTS: '1' } });
  const queue = holder.run.queue;

  const s = pendingScene();
  s.change();
  const waiting = spawnRun(s.ctx.root, ['--pending'], { spec: { server: { exit: 1 } }, env: { HEAVY_SLOT_DIR: queue, HEAVY_SLOTS: '1' } });
  await until(() => (readQueueFile(queue)?.entries ?? []).find((e) => e.pid === waiting.child.pid && e.state === 'waiting'), {
    timeout: 120000,
    what: `the second run waits for the slot: ${waiting.err()}`,
  });
  await waitFile(join(s.ctx.root, 'server', PRE_REPORT));
  const copies = { report: read(s.ctx.root, `server/${PRE_REPORT}`), mark: read(s.ctx.root, `server/${PRE_MARK}`) };
  assert.equal(copies.report, s.before.server.report, 'fixture: the waiting run holds mutation.pre-run.json with the report of before');
  assert.equal(copies.mark, s.before.server.mark, 'fixture: the waiting run holds gate-carry.pre-run.json with the mark of before');

  const during = snap(s.ctx, s.pkgs);
  const second = gateMutate(s.ctx.root, ['--pending']);
  assert.equal(second.status, 2, `the second run is refused while the first waits for its slot: ${second.stderr}${second.stdout}`);
  assert.match(JSON.stringify(second.json?.errors), /a gate-mutate run is live in this worktree/);
  assert.deepEqual(snap(s.ctx, s.pkgs), during, 'the second run touches neither the report nor the mark');
  assert.equal(read(s.ctx.root, `server/${PRE_REPORT}`), copies.report, 'the second run leaves the waiting run copy of the report');
  assert.equal(read(s.ctx.root, `server/${PRE_MARK}`), copies.mark, 'the second run leaves the waiting run copy of the mark');

  holder.release();
  const ended = await waiting.exited;
  assert.equal(ended.code, 2, `the waiting run dies with exit 2 once it gets the slot: ${waiting.err()}${waiting.outText()}`);
  sameBytes(s.ctx, s.before, s.pkgs, 'exit 2 after the wait');
  noCopies(s.ctx, s.pkgs, 'exit 2 after the wait');
});
