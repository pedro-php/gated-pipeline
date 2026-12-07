// Item gate-mutate-reuse-speedup (run t6) — R-1: for any window, tree and deterministic fake
// verdict per `path:line` (`fakeSpec`), the (killed, alive) sets of a shortcut run (premutate reuse,
// carry from the premutate or from `round-N`, doc-only repeat) equal those of the full run of the
// same window on the same tree. A handful of generated cases; each runs the fake gate-mutate in
// child processes. A shortcut that must not call Stryker is checked on the fake's call log.
// Run: node --test .claude/hooks/gate-mutate-reuse-t6-r1.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  newItem, record, wfRun, gateMutate, patchState, cleanup, ok, mutantsOf, reportOf, read, write,
  strykerCalls, clearCalls, mulberry32, int, FIXTURE_WAIVER, state,
} from './mutate-incremental-kit.test.mjs';

after(cleanup);

const KILLED = new Set(['Killed', 'Timeout', 'CompileError']);
const ALIVE = new Set(['Survived', 'NoCoverage']);

// The (killed, alive) sets of what the run left on disk, as `file:line` lists.
function outcomeSets(root) {
  const rep = reportOf(root) ?? JSON.parse(read(root, 'server/reports/mutation/mutation.pre-run.json') ?? 'null');
  assert.ok(rep, 'the run left a mutation report');
  const mutants = mutantsOf(rep);
  const at = (set) => mutants.filter((m) => set.has(m.status)).map((m) => `${m.file}:${m.location.start.line}`).sort();
  return { killed: at(KILLED), alive: at(ALIVE) };
}

// A deterministic verdict per line: some lines survive, the rest die — the same on every call.
function verdicts(rnd, n) {
  const lines = new Set();
  for (let i = 0; i < int(rnd, 1, 3); i++) lines.add(int(rnd, 1, n));
  // The shape fakeSpec builds from a cell: the listed lines survive, every other line is killed.
  return { lines: Object.fromEntries([...lines].map((l) => [String(l), 'Survived'])), default: 'Killed' };
}

const wipe = (root) => {
  patchState(root, (s) => {
    delete s.gate.premutate;
  });
  rmSync(join(root, 'server', 'reports', 'mutation'), { recursive: true, force: true });
};

function openRound(ctx, spec) {
  const pre = state(ctx.root).gate.premutate;
  const waive = pre.exit === 1 ? ['--survivors', FIXTURE_WAIVER] : [];
  ok(wfRun(ctx.root, ['model', 'preflight', 'fixture-model']), 'model preflight');
  ok(wfRun(ctx.root, ['stage', 'validation', ...waive], { spec: { server: spec } }), 'stage validation');
  ok(wfRun(ctx.root, ['round', 'start', ...waive], { spec: { server: spec } }), 'round start');
}

const KINDS = ['reuse', 'doc-only', 'repeat', 'carry'];

for (let i = 0; i < 4; i++) {
  const kind = KINDS[i];
  test(`R-1: shortcut = full run, same (killed, alive) sets — ${kind}, case ${i}`, () => {
    const rnd = mulberry32(1000 + i * 7919);
    const n = int(rnd, 20, 50);
    const spec = verdicts(rnd, n);
    const ctx = newItem({ file: 'r', n });
    const { root } = ctx;
    const run = (args) => gateMutate(root, args, { spec: { server: spec } });
    record(ctx, spec);

    let shortcut;
    let mustSkipStryker = true;
    if (kind === 'reuse') {
      openRound(ctx, spec);
      clearCalls(root);
      const r = run([]);
      assert.ok(r.status === 0 || r.status === 1, `round run: ${r.stderr}${r.stdout}`);
      shortcut = r;
    } else if (kind === 'doc-only') {
      write(root, ctx.doc, `${read(root, ctx.doc)}\nA new line of prose.\n`);
      clearCalls(root);
      const r = run(['--pending']);
      assert.ok(r.status === 0 || r.status === 1, `second premutate: ${r.stderr}${r.stdout}`);
      shortcut = r;
    } else if (kind === 'repeat') {
      openRound(ctx, spec);
      wipe(root);
      assert.ok([0, 1].includes(run([]).status), 'first run of the round');
      clearCalls(root);
      const r = run([]);
      assert.ok(r.status === 0 || r.status === 1, `second run of the round: ${r.stderr}${r.stdout}`);
      shortcut = r;
    } else {
      mustSkipStryker = false;
      const lines = read(root, `server/${ctx.rel}`).split('\n');
      const from = int(rnd, 1, n - 3);
      for (let k = from; k < from + 3; k++) lines[k - 1] = `export const w${k} = ${k} * 2; // accountId`;
      write(root, `server/${ctx.rel}`, lines.join('\n'));
      clearCalls(root);
      const r = run(['--pending']);
      assert.ok(r.status === 0 || r.status === 1, `carry premutate: ${r.stderr}${r.stdout}`);
      shortcut = r;
    }
    const calls = strykerCalls(root).length;
    const got = outcomeSets(root);
    if (mustSkipStryker) assert.equal(calls, 0, `${kind}: the shortcut does not call Stryker (${shortcut.stderr.slice(-300)})`);

    // The full run of the same tree: no premutate record, no mark, no report.
    wipe(root);
    clearCalls(root);
    const full = run(kind === 'reuse' || kind === 'repeat' ? [] : ['--pending']);
    assert.ok(full.status === 0 || full.status === 1, `full run: ${full.stderr}${full.stdout}`);
    assert.ok(strykerCalls(root).length > 0, 'the full run calls Stryker');
    assert.deepEqual(got, outcomeSets(root), `${kind}: (killed, alive) of the shortcut = of the full run`);
  });
}

// The shortcut kinds write no report, so the verdict is read from the run's own stdout JSON.
function verdictOf(r) {
  return {
    exit: r.status,
    survivors: (r.json?.survivors ?? []).map((s) => `${s.path}:${s.line}`).sort(),
    unjustified: (r.json?.unjustified ?? []).map((s) => `${s.path}:${s.line}`).sort(),
  };
}

function shortcutVerdict(kind, i) {
  const rnd = mulberry32(1000 + i * 7919);
  const n = int(rnd, 20, 50);
  const spec = verdicts(rnd, n);
  const ctx = newItem({ file: 'r', n });
  const { root } = ctx;
  const run = (args) => gateMutate(root, args, { spec: { server: spec } });
  record(ctx, spec);

  let shortcut;
  if (kind === 'reuse') {
    openRound(ctx, spec);
    clearCalls(root);
    shortcut = run([]);
  } else if (kind === 'doc-only') {
    write(root, ctx.doc, `${read(root, ctx.doc)}\nA new line of prose.\n`);
    clearCalls(root);
    shortcut = run(['--pending']);
  } else {
    openRound(ctx, spec);
    wipe(root);
    assert.ok([0, 1].includes(run([]).status), 'first run of the round');
    clearCalls(root);
    shortcut = run([]);
  }
  assert.ok(shortcut.status === 0 || shortcut.status === 1, `${kind} shortcut: ${shortcut.stderr}${shortcut.stdout}`);
  assert.ok(shortcut.json, `${kind}: the shortcut printed its JSON verdict`);
  assert.equal(strykerCalls(root).length, 0, `${kind}: the shortcut was really taken (no Stryker call)`);
  const got = verdictOf(shortcut);

  wipe(root);
  clearCalls(root);
  const full = run(kind === 'doc-only' ? ['--pending'] : []);
  assert.ok(full.status === 0 || full.status === 1, `full run: ${full.stderr}${full.stdout}`);
  assert.ok(strykerCalls(root).length > 0, 'the full run calls Stryker');
  assert.deepEqual(got, verdictOf(full), `${kind}: exit, survivors and unjustified of the shortcut = of the full run`);
}

test('gate-mutate-reuse-speedup R-1 verdict: shortcut stdout verdict = full run — reuse, case 0', () => shortcutVerdict('reuse', 0));
test('gate-mutate-reuse-speedup R-1 verdict: shortcut stdout verdict = full run — doc-only, case 1', () => shortcutVerdict('doc-only', 1));
test('gate-mutate-reuse-speedup R-1 verdict: shortcut stdout verdict = full run — repeat, case 2', () => shortcutVerdict('repeat', 2));
