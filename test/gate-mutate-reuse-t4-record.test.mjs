// Feature gate-mutate-reuse-speedup — AC-11: the round run records
// `gate.roundMutate` ({ round, tree, exit, rewinds, strykerVersions, configHash,
// result }) only when it ends with exit 0 or 1 and ran or carried Stryker; a
// death (2, 75, 76), a reuse, `--dry-run` and `--target` leave it as it was, and
// the write re-reads the state, so a `gate.round` another process wrote while
// Stryker ran is kept.
// Runner over the approved rows (spec-rows/gate-mutate-reuse-speedup.json).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-reuse-t4-record.test.mjs
import { specRows } from './mutate-incremental-kit.test.mjs';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  rows,
  scene,
  openRound1,
  configChange,
  retryWith,
  moveSnapshot,
  rewriteLine,
  roundRun,
  killedAll,
  roundMutateOf,
  parked,
  preempt,
  state,
  patchState,
  wfRun,
  read,
  write,
  clearCalls,
  join,
  cleanup,
} from './gate-mutate-reuse-t4-kit.test.mjs';

after(cleanup);

// The cell of "esperado: `gate.roundMutate`" against the record before and after.
function expectRecord(ctx, cell, before, after) {
  const text = String(cell);
  let n = 0;
  if (/^inalterado/.test(text.trim())) {
    assert.ok(before, 'fixture: there was a record before');
    assert.deepEqual(after, before, 'gate.roundMutate is as it was');
    n++;
  }
  if (/^ausente$/.test(text.trim())) {
    assert.equal(after, undefined, `gate.roundMutate is absent: ${JSON.stringify(after)}`);
    n++;
  }
  const round = /`round` (\d+)/.exec(text);
  if (round) {
    assert.ok(after, 'gate.roundMutate was written');
    assert.equal(after.round, Number(round[1]), `round: ${JSON.stringify(after)}`);
    n++;
  }
  const tree = /`tree` `(T\d)`/.exec(text);
  if (tree) {
    assert.ok(after, 'gate.roundMutate was written');
    assert.ok(ctx.T[tree[1]], `fixture knows ${tree[1]}`);
    assert.equal(after.tree, ctx.T[tree[1]], `tree ${tree[1]}: ${JSON.stringify(after)}`);
    n++;
  }
  const exit = /`exit` (\d+)/.exec(text);
  if (exit) {
    assert.equal(after?.exit, Number(exit[1]), `exit: ${JSON.stringify(after)}`);
    n++;
  }
  if (round || tree || exit) {
    for (const key of ['rewinds', 'strykerVersions', 'configHash', 'result']) assert.ok(key in (after ?? {}), `gate.roundMutate carries ${key}: ${JSON.stringify(after)}`);
    assert.ok(after.result && typeof after.result === 'object', 'result is the run result');
  }
  if (/`gate\.round` novo preservado/.test(text)) {
    assert.equal(state(ctx.root)?.gate?.round, 2, 'the gate.round another process wrote is kept');
    n++;
  }
  assert.ok(n > 0, `record cell understood: ${cell}`);
}

const SURVIVE_2 = { lines: { 2: 'Survived' }, default: 'Killed' };

// Round 1 over T2 (a config change), its run done: the `before` of rows c to f and j.
function ranAtT2() {
  const ctx = scene({});
  openRound1(ctx);
  retryWith(ctx, () => configChange(ctx, 'server'));
  const first = roundRun(ctx, killedAll(ctx));
  assert.equal(first.status, 0, `fixture: round 1 at T2: ${first.stderr}${first.stdout}`);
  const before = roundMutateOf(ctx.root);
  assert.ok(before, 'fixture: round 1 at T2 left its record');
  clearCalls(ctx.root);
  return { ctx, before };
}

const SCENARIOS = {
  async a(row) {
    assert.equal(row['execução da rodada'], 'rodada 1 em `T2`, exit 0');
    const ctx = scene({});
    openRound1(ctx);
    retryWith(ctx, () => configChange(ctx, 'server'));
    assert.equal(roundMutateOf(ctx.root), undefined, 'fixture: no record before');
    const res = roundRun(ctx, killedAll(ctx));
    assert.equal(res.status, 0, `the run: ${res.stderr}${res.stdout}`);
    return { ctx, before: undefined };
  },
  async b(row) {
    assert.equal(row['execução da rodada'], 'rodada 1 em `T2`, exit 1');
    const ctx = scene({ file: 'r' });
    openRound1(ctx);
    retryWith(ctx, () => configChange(ctx, 'server'));
    const res = roundRun(ctx, { server: SURVIVE_2 });
    assert.equal(res.status, 1, `the run exits 1: ${res.stderr}${res.stdout}`);
    return { ctx, before: undefined };
  },
  async c(row) {
    assert.equal(row['execução da rodada'], 'rodada 1 em `T3`, exit 0');
    const { ctx, before } = ranAtT2();
    moveSnapshot(ctx, () => configChange(ctx, 'server'), 'T3');
    const res = roundRun(ctx, killedAll(ctx));
    assert.equal(res.status, 0, `the run: ${res.stderr}${res.stdout}`);
    assert.notDeepEqual(before.tree, ctx.T.T3, 'fixture: T3 is another tree');
    return { ctx, before };
  },
  async d(row) {
    assert.equal(row['execução da rodada'], 'rodada 1, exit 2');
    const { ctx, before } = ranAtT2();
    moveSnapshot(ctx, () => configChange(ctx, 'server'), 'T3');
    const res = roundRun(ctx, { server: { default: 'Killed', exit: 1 } });
    assert.equal(res.status, 2, `the run dies with exit 2: ${res.stderr}${res.stdout}`);
    return { ctx, before };
  },
  async e(row) {
    assert.equal(row['execução da rodada'], 'rodada 1, exit 75 (preempção)');
    const { ctx, before } = ranAtT2();
    moveSnapshot(ctx, () => configChange(ctx, 'server'), 'T3');
    const held = await parked(ctx.root, [], { spec: killedAll(ctx) });
    const req = await preempt(held.run);
    const ended = await held.run.exited;
    await req.s.kill();
    assert.equal(ended.code, 75, `the preempted run exits 75: ${held.run.err()}`);
    return { ctx, before };
  },
  async f(row) {
    assert.equal(row['execução da rodada'], 'rodada 1, morta por memória (exit 76)');
    const { ctx, before } = ranAtT2();
    moveSnapshot(ctx, () => configChange(ctx, 'server'), 'T3');
    const res = roundRun(ctx, killedAll(ctx), { env: { FAKE_SIGKILL: '1' } });
    assert.equal(res.status, 76, `the run dies of memory: ${res.stderr}${res.stdout}`);
    return { ctx, before };
  },
  async g(row) {
    assert.equal(row['execução da rodada'], '`reused: "premutate"`');
    const ctx = scene({});
    openRound1(ctx);
    const res = roundRun(ctx, killedAll(ctx));
    assert.equal(res.json?.reused, 'premutate', `fixture: the round reuses the premutate: ${res.stderr}${res.stdout}`);
    return { ctx, before: undefined };
  },
  async h(row) {
    assert.equal(row['execução da rodada'], '`--dry-run`');
    const ctx = scene({});
    openRound1(ctx);
    retryWith(ctx, () => configChange(ctx, 'server'));
    const res = roundRun(ctx, killedAll(ctx), { args: ['--dry-run'] });
    assert.equal(res.status, 0, `the dry run: ${res.stderr}${res.stdout}`);
    return { ctx, before: undefined };
  },
  async i(row) {
    assert.equal(row['execução da rodada'], '`--target server/src/a.ts`');
    const ctx = scene({ n: 2000 });
    openRound1(ctx);
    roundRun(ctx, killedAll(ctx));
    const sample = JSON.parse(read(ctx.root, 'server/reports/mutation/gate-sample.json') ?? 'null');
    const left = sample?.leftOut?.[0];
    assert.ok(left, 'fixture: the sampled run left lines out');
    write(ctx.root, '.claude/state/prediction-t4.txt', `${left} — same shape\n`);
    const res = roundRun(ctx, killedAll(ctx), { args: ['--target', join(ctx.root, '.claude', 'state', 'prediction-t4.txt')] });
    assert.equal(res.status, 0, `the hunt: ${res.stderr}${res.stdout}`);
    return { ctx, before: undefined };
  },
  async j(row) {
    assert.equal(row['execução da rodada'], '`--pending` (premutate)');
    const { ctx, before } = ranAtT2();
    rewriteLine(ctx, `server/${ctx.rel}`, 7);
    const pre = wfRun(ctx.root, ['round', 'premutate'], { spec: { server: { default: 'Killed' } } });
    assert.equal(pre.status, 0, `the premutate: ${pre.stderr}${pre.stdout}`);
    assert.notEqual(state(ctx.root)?.gate?.premutate?.tree, before.tree, 'fixture: the premutate recorded the new tree');
    return { ctx, before };
  },
  async k(row) {
    assert.equal(row['execução da rodada'], 'rodada 1 em `T2`, exit 0; `wf.mjs` grava `gate.round` enquanto o Stryker roda');
    const ctx = scene({});
    openRound1(ctx);
    retryWith(ctx, () => configChange(ctx, 'server'));
    const held = await parked(ctx.root, [], { spec: killedAll(ctx) });
    patchState(ctx.root, (s) => {
      s.gate.round = 2;
    });
    held.release();
    const ended = await held.run.exited;
    assert.equal(ended.code, 0, `the run ends: ${held.run.err()}${held.run.outText()}`);
    return { ctx, before: undefined };
  },
};

// --target removed by pipeline-essencial AC-1.g: row AC-11.i ran `--target`, which no longer exists.
for (const row of specRows('gate-mutate-reuse-speedup', 'AC-11')) {
  test(`AC-11.${row.ex}: ${row['execução da rodada']} · antes ${row['`gate.roundMutate` antes']} → ${row['esperado: `gate.roundMutate`']}`, { skip: row.ex === 'i' ? '--target removed by pipeline-essencial AC-1.g' : false }, async () => {
    const scenario = SCENARIOS[row.ex];
    assert.equal(typeof scenario, 'function', `a scenario for the row ${row.ex}`);
    const { ctx, before } = await scenario(row);
    expectRecord(ctx, row['esperado: `gate.roundMutate`'], before, roundMutateOf(ctx.root));
  });
}
