// Feature gate-mutate-reuse-speedup — AC-10: the round run carries against the
// newest finished record (the premutate, or an earlier run of the same round)
// of its own window, and says so in `incremental.base` (or `fullRun.reason`).
// Runner over the approved rows (spec-rows/gate-mutate-reuse-speedup.json),
// through the fake Stryker of mutate-incremental-kit.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-reuse-t4-carry.test.mjs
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
  expectOut,
  expectCalls,
  state,
  patchState,
  wfRun,
  ok,
  premutate,
  read,
  write,
  clearCalls,
  callsOf,
  pathLines,
  linesOf,
  join,
  cleanup,
} from './gate-mutate-reuse-t4-kit.test.mjs';

after(cleanup);

// "`server/package.json`" → "server"
const pkgOf = (cell) => {
  const m = /`(\w+)\/package\.json`/.exec(cell);
  assert.ok(m, `the change names a package.json: ${cell}`);
  return m[1];
};

const SURVIVE_2 = { lines: { 2: 'Survived' }, default: 'Killed' };

// Each scenario builds the item, the records and the changes of one row, runs
// the round and returns what the run printed; the `expected` cells are read by
// the kit. `understood` guards the prose of the two input cells.
const SCENARIOS = {
  a(row) {
    assert.match(row['records (newest last)'], /^premutate exit 0 on `T1`; `round retry` snapshotted `T2`$/);
    const ctx = scene({});
    openRound1(ctx);
    const pkg = pkgOf(row['what changed since the base']);
    retryWith(ctx, () => configChange(ctx, pkg));
    return { ctx, res: roundRun(ctx, killedAll(ctx)) };
  },
  b(row) {
    assert.match(row['records (newest last)'], /^premutate exit 0 on `T1` with `server` and `socket`; `round retry` snapshotted `T2`$/);
    const ctx = scene({ both: true });
    openRound1(ctx);
    const pkg = pkgOf(row['what changed since the base']);
    retryWith(ctx, () => configChange(ctx, pkg));
    return { ctx, res: roundRun(ctx, killedAll(ctx)) };
  },
  c(row) {
    assert.match(row['records (newest last)'], /^premutate exit 0 on `T1`; round 1 exit 0 on `T2`$/);
    assert.match(row['what changed since the base'], /^nothing/);
    const ctx = scene({});
    openRound1(ctx);
    retryWith(ctx, () => configChange(ctx, 'server'));
    const first = roundRun(ctx, killedAll(ctx));
    assert.equal(first.status, 0, `fixture: round 1 at T2: ${first.stderr}${first.stdout}`);
    clearCalls(ctx.root);
    return { ctx, res: roundRun(ctx, killedAll(ctx)) };
  },
  d(row) {
    assert.match(row['records (newest last)'], /^premutate exit 1 on `T1`; round 1 exit 1 on `T2`$/);
    const ctx = scene({ file: 'r', prem: SURVIVE_2 });
    assert.equal(premutate(ctx.root).exit, 1, 'fixture: the premutate exits 1');
    openRound1(ctx);
    retryWith(ctx, () => configChange(ctx, 'server'));
    const first = roundRun(ctx, { server: SURVIVE_2 });
    assert.equal(first.status, 1, `fixture: round 1 at T2 exits 1: ${first.stderr}${first.stdout}`);
    ctx.firstUnjustified = pathLines(first.json?.unjustified);
    assert.ok(ctx.firstUnjustified.length > 0, 'fixture: the round has an unjustified survivor');
    clearCalls(ctx.root);
    return { ctx, res: roundRun(ctx, { server: SURVIVE_2 }) };
  },
  e(row) {
    assert.match(row['records (newest last)'], /^premutate exit 0 on `T1`; round 1 died with exit 2 on `T2`$/);
    const ctx = scene({});
    openRound1(ctx);
    retryWith(ctx, () => configChange(ctx, pkgOf(row['what changed since the base'])));
    const died = roundRun(ctx, { server: { default: 'Killed', exit: 1 } });
    assert.equal(died.status, 2, `fixture: round 1 died with exit 2: ${died.stderr}${died.stdout}`);
    clearCalls(ctx.root);
    return { ctx, res: roundRun(ctx, killedAll(ctx)) };
  },
  f(row) {
    assert.match(row['records (newest last)'], /^premutate exit 0 on `T1`$/);
    const m = /`(server\/[\w./-]+\.ts):(\d+)` rewritten/.exec(row['what changed since the base']);
    assert.ok(m, `the change names a rewritten line: ${row['what changed since the base']}`);
    assert.match(row['what changed since the base'], /\(state built by hand\)/);
    const ctx = scene({});
    assert.equal(`${m[1]}`, `server/${ctx.rel}`, 'the fixture file is the one of the row');
    openRound1(ctx);
    moveSnapshot(ctx, () => rewriteLine(ctx, m[1], Number(m[2])), 'T2');
    return { ctx, res: roundRun(ctx, killedAll(ctx)) };
  },
  g(row) {
    assert.match(row['records (newest last)'], /^`gate\.roundMutate` of round 1 on `T2`; premutate of window 1 exit 0 on `T3`; `round retry` of round 2 snapshotted `T4`$/);
    const ctx = scene({});
    openRound1(ctx);
    retryWith(ctx, () => configChange(ctx, 'server'));
    const one = roundRun(ctx, killedAll(ctx));
    assert.equal(one.status, 0, `fixture: round 1 at T2: ${one.stderr}${one.stdout}`);
    assert.ok(state(ctx.root)?.gate?.roundMutate, 'fixture: round 1 left its record');
    // The fixer's change, the premutate of the next window (T3), round 2 (photographs T3).
    rewriteLine(ctx, `server/${ctx.rel}`, 5);
    const pre = wfRun(ctx.root, ['round', 'premutate'], { spec: { server: { default: 'Killed' } } });
    assert.equal(pre.status, 0, `fixture: premutate of window 1: ${pre.stderr}${pre.stdout}`);
    ctx.T.T3 = premutate(ctx.root).tree;
    const start = ok(wfRun(ctx.root, ['round', 'start']), 'round start (round 2)');
    assert.equal(start.json?.snapshot, ctx.T.T3, 'fixture: round 2 opened on T3');
    clearCalls(ctx.root);
    configChange(ctx, 'server');
    const retry = ok(wfRun(ctx.root, ['round', 'retry', 'fixture: config']), 'round retry (round 2)');
    ctx.T.T4 = retry.json?.snapshot;
    assert.notEqual(ctx.T.T4, ctx.T.T3, 'fixture: T4 is another tree');
    // The window of round 2 is T2 → T4: the line the fixer rewrote.
    ctx.windows.server = `${ctx.rel}:5-5`;
    clearCalls(ctx.root);
    return { ctx, res: roundRun(ctx, killedAll(ctx)) };
  },
  h(row) {
    assert.equal(row['records (newest last)'], 'no record');
    const ctx = scene({});
    openRound1(ctx);
    patchState(ctx.root, (s) => {
      delete s.gate.premutate;
      delete s.gate.roundMutate;
    });
    return { ctx, res: roundRun(ctx, killedAll(ctx)) };
  },
  i(row) {
    assert.match(row['records (newest last)'], /^premutate exit 0 on `T1`$/);
    assert.match(row['what changed since the base'], /^`--target server\/src\/a\.ts`$/);
    // A hunt needs a sampled run: 2000 lines are drawn from.
    const ctx = scene({ n: 2000 });
    openRound1(ctx);
    const reused = roundRun(ctx, killedAll(ctx));
    assert.equal(reused.status, 0, `fixture: the round run: ${reused.stderr}${reused.stdout}`);
    const sample = JSON.parse(read(ctx.root, 'server/reports/mutation/gate-sample.json') ?? 'null');
    const left = sample?.leftOut?.[0];
    assert.ok(left, `fixture: the sampled run left lines out: ${JSON.stringify(sample)?.slice(0, 200)}`);
    const prediction = join(ctx.root, '.claude', 'state', 'prediction-t4.txt');
    write(ctx.root, '.claude/state/prediction-t4.txt', `${left} — same shape as the survivor\n`);
    ctx.targetMutate = `${ctx.rel}:${left.slice(left.lastIndexOf(':') + 1)}-${left.slice(left.lastIndexOf(':') + 1)}`;
    clearCalls(ctx.root);
    return { ctx, res: roundRun(ctx, killedAll(ctx), { args: ['--target', prediction] }) };
  },
};

// --target removed by pipeline-essentials AC-1.g: row AC-10.i ran `--target`, which no longer exists.
for (const row of specRows('gate-mutate-reuse-speedup', 'AC-10')) {
  test(`AC-10.${row.ex}: ${row['records (newest last)']} · ${row['what changed since the base']} → ${row['expected: output']} · Stryker ${row['expected: Stryker']}`, { skip: row.ex === 'i' ? '--target removed by pipeline-essentials AC-1.g' : false }, () => {
    const scenario = SCENARIOS[row.ex];
    assert.equal(typeof scenario, 'function', `a scenario for the row ${row.ex}`);
    const { ctx, res } = scenario(row);
    expectOut(ctx, row['expected: output'], res);
    expectCalls(ctx, row['expected: Stryker']);
  });
}
