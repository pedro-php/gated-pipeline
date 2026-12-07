// Feature mutate-only-what-changed — AC-4 · AC-5 · R-2 at the edge of a span: a
// line inserted right BEFORE the first line, or right AFTER the last line, of
// a multi-line expression changes the node around it (`a &&\n!b` with a guard
// `x &&` on top is `(x && a) && !b`: the old `a && !b` is gone). The old
// mutants of that span are touched — never carried as dead ("ghosts") — and
// `remutate` covers the inserted line through the whole span, in one range, so
// Stryker (which only mutates a node wholly inside one `--mutate` range) can
// build the new node's mutants.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/mutate-incremental-edge.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  fn,
  call,
  mutateLib,
  newItem,
  recordFirst,
  gateMutate,
  strykerCalls,
  mutateArg,
  clearCalls,
  markJson,
  reportOf,
  mutantsOf,
  linesOf,
  sha256,
  read,
  write,
  join,
  cleanup,
  CARRY,
  REPORT_PATH,
} from './mutate-incremental-kit.test.mjs';

after(cleanup);

// The ranges of a `--mutate` list, each as [file, a, b].
const ranges = (list) =>
  list.map((r) => {
    const m = /^(.+):(\d+)-(\d+)$/.exec(r);
    assert.ok(m, `a file:a-b range: ${r}`);
    return [m[1], Number(m[2]), Number(m[3])];
  });
// Whether one single range of the list holds file:lo-hi whole.
const oneRangeHolds = (list, file, lo, hi) => ranges(list).some(([f, a, b]) => f === file && a <= lo && b >= hi);

// `if (\n<condition lines>\n) {` at lines 2–…: the condition starts at line 3.
// The previous report holds a dead mutant of the whole condition
// (LogicalOperator, over its span) and one of an operand.
const dead = (start, end, mutatorName, column = 5) => ({
  id: `${mutatorName}-${start}`,
  mutatorName,
  replacement: mutatorName === 'LogicalOperator' ? 'a || !b' : 'b',
  status: 'Killed',
  location: { start: { line: start, column }, end: { line: end, column: 7 } },
});

// `want`: the lines one `remutate` range must hold; `keep`: the touched
// span's lines no sample may draw out (R-3) — the added edge line included,
// so the new node stays buildable when the run is sampled.
const CASES = [
  // A: `x &&` inserted before `a &&` / `!b` (prettier layout). Old 3-4 is now 4-5.
  { name: 'A — a guard line inserted right before the first line of a two-line condition', span: [3, 4], headers: ['@@ -2,0 +3 @@'], window: ['src/a.ts:3-5'], want: [3, 5], keep: ['src/a.ts:3-5'] },
  // C: `&& x` appended after `a` / `&& !b` (leading-operator layout). Old 3-4 stays 3-4.
  { name: 'C — an operand line appended right after the last line of a two-line condition', span: [3, 4], headers: ['@@ -4,0 +5 @@'], window: ['src/a.ts:3-5'], want: [3, 5], keep: ['src/a.ts:3-5'] },
  // D: `x &&` inserted before a one-line `a && !b`. Old 3 is now 4.
  { name: 'D — a guard line inserted right before a one-line condition', span: [3, 3], headers: ['@@ -2,0 +3 @@'], window: ['src/a.ts:3-4'], want: [3, 4], keep: ['src/a.ts:3-4'] },
  // E: `&& x` appended after a one-line `a && !b`. Old 3 stays 3.
  { name: 'E — an operand line appended right after a one-line condition', span: [3, 3], headers: ['@@ -3,0 +4 @@'], window: ['src/a.ts:3-4'], want: [3, 4], keep: ['src/a.ts:3-4'] },
  // F: the `if (` line right above a two-line condition rewritten to `if (x &&`.
  { name: 'F — the line right before a two-line condition rewritten into it', span: [3, 4], headers: ['@@ -2 +2 @@'], window: ['src/a.ts:2-4'], want: [2, 4], keep: ['src/a.ts:2-4'] },
  // G: a line inserted at the very top of the file, right before a one-line span on line 1.
  { name: 'G — a line inserted at the top of the file, right before a one-line span on line 1', span: [1, 1], headers: ['@@ -0,0 +1 @@'], window: ['src/a.ts:1-2'], want: [1, 2], keep: ['src/a.ts:1-2'] },
];

for (const c of CASES) {
  const [s, e] = c.span;
  const killed = [`src/a.ts:${s}-${e}`, `src/a.ts:${e}-${e}`];
  const previous = () => ({ files: { 'src/a.ts': { mutants: [dead(s, e, 'LogicalOperator'), dead(e, e, 'BooleanLiteral', 6)] } } });

  const windowOf = async () =>
    call('incrementalWindow', await fn(mutateLib, 'incrementalWindow'), {
      window: c.window,
      history: { mutated: [`src/a.ts:${s}-${e}`], leftOut: [] },
      survivors: [],
      killed,
      headers: { 'src/a.ts': c.headers },
      risky: [],
    });

  test(`AC-4 · R-2: ${c.name} touches the span — remutate covers the added line through the whole span`, async () => {
    const got = await windowOf();
    assert.ok(oneRangeHolds(got?.remutate ?? [], 'src/a.ts', ...c.want), `one range holds src/a.ts:${c.want.join('-')}: ${JSON.stringify(got?.remutate)}`);
  });

  test(`AC-4 · R-3: ${c.name} — keep holds the added line through the whole span, so no sample draws it out`, async () => {
    const got = await windowOf();
    assert.deepEqual(got?.keep, c.keep, `keep: ${JSON.stringify(got?.keep)}`);
  });

  test(`AC-5: ${c.name} — the merged report carries no mutant of the old span`, async () => {
    const mergeCarriedReport = await fn(mutateLib, 'mergeCarriedReport');
    const got = call('mergeCarriedReport', mergeCarriedReport, {
      previous: previous(),
      current: { files: {} },
      headers: { 'src/a.ts': c.headers },
      window: c.window,
    });
    const ghosts = mutantsOf(got).filter((m) => m.mutatorName === 'LogicalOperator');
    assert.deepEqual(ghosts, [], 'the dead mutant of the whole old condition is not carried');
  });
}

// The edge rule's limit (AC-7.c): a rewritten line next to a ONE-line span
// does not touch it — that mutant is carried, and only the rewritten line is
// remutated.
test('AC-4 · AC-5: a one-line span next to a rewritten line is not touched — carried, not remutated', async () => {
  const incrementalWindow = await fn(mutateLib, 'incrementalWindow');
  const mergeCarriedReport = await fn(mutateLib, 'mergeCarriedReport');
  const headers = { 'src/a.ts': ['@@ -20 +20 @@'] };
  const window = ['src/a.ts:1-100'];
  const got = call('incrementalWindow', incrementalWindow, { window, history: { mutated: window, leftOut: [] }, survivors: [], killed: ['src/a.ts:19-19', 'src/a.ts:21-21'], headers, risky: [] });
  assert.deepEqual(got?.remutate, ['src/a.ts:20-20']);
  const merged = call('mergeCarriedReport', mergeCarriedReport, {
    previous: { files: { 'src/a.ts': { mutants: [dead(19, 19, 'BooleanLiteral'), dead(21, 21, 'BooleanLiteral')] } } },
    current: { files: {} },
    headers,
    window,
  });
  assert.deepEqual(mutantsOf(merged).map((m) => m.location.start.line).sort((a, b) => a - b), [19, 21]);
});

// End to end: the item's real `--pending` with the fake Stryker. The previous
// report holds a dead two-line mutant over 30-31; then one line is inserted at
// its edge. Stryker must get the inserted line and the span in one range, and
// the report on disk must not keep the old mutant.
function edgeItem(insertAt, { sample = null, tail = 0 } = {}) {
  const ctx = newItem();
  recordFirst(ctx, { default: 'Killed' });
  const rep = reportOf(ctx.root);
  const file = Object.keys(rep.files)[0];
  rep.files[file].mutants.push({
    id: 'logical-30-31',
    mutatorName: 'LogicalOperator',
    replacement: 'a || b',
    status: 'Killed',
    location: { start: { line: 30, column: 3 }, end: { line: 31, column: 9 } },
  });
  write(ctx.root, `server/${REPORT_PATH}`, JSON.stringify(rep));
  const m = markJson(ctx.root);
  // `sample`: the mutateSample the mark was written under (the next run uses the same).
  write(ctx.root, `server/${CARRY}`, JSON.stringify({ ...m, ...(sample ? { mutateSample: sample } : {}), report: sha256(join(ctx.root, 'server', REPORT_PATH)) }));
  clearCalls(ctx.root);
  const lines = read(ctx.root, ctx.src).split('\n');
  lines.splice(insertAt - 1, 0, 'export const guard = 0;');
  // `tail` new lines at the end of the file (before its final newline).
  lines.splice(lines.length - 1, 0, ...Array.from({ length: tail }, (_, i) => `export const tail${i} = ${i};`));
  write(ctx.root, ctx.src, lines.join('\n'));
  return ctx;
}

for (const [name, insertAt, span] of [
  ['A — before the first line', 30, [30, 32]],
  ['C — after the last line', 32, [30, 32]],
]) {
  test(`AC-4 · AC-5 · R-2: --pending with a line inserted ${name} of a two-line dead mutant`, () => {
    const ctx = edgeItem(insertAt);
    const res = gateMutate(ctx.root, ['--pending'], { spec: { server: { default: 'Killed' } } });
    assert.equal(res.status, 0, res.stderr);
    assert.ok(res.json?.incremental, `the run is incremental: ${JSON.stringify(res.json?.fullRun)}`);
    assert.equal(res.json.incremental.reset, undefined, 'no package was reset');
    const calls = strykerCalls(ctx.root);
    assert.equal(calls.length, 1, 'Stryker ran once');
    const handed = mutateArg(calls[0]).split(',');
    assert.ok(oneRangeHolds(handed, ctx.rel, ...span), `one --mutate range holds ${ctx.rel}:${span.join('-')}: ${handed.join(',')}`);
    const ghosts = mutantsOf(reportOf(ctx.root)).filter((x) => x.mutatorName === 'LogicalOperator');
    assert.deepEqual(ghosts, [], 'mutation.json keeps no mutant of the old span');
  });
}

// ------------------------------------------------- the edge cap (gate round 2)
// At most EDGE_KEEP_MAX (8) added lines at each edge of a touched span join its
// `keep`: enough for the node an edge insertion builds (a guard line, an
// appended operand), while a big inserted block stays new code the sample
// draws from (AC-4) — every added line stays in `remutate`.
for (const [name, headers, keep] of [
  ['before', ['@@ -2,0 +3,20 @@'], ['src/a.ts:15-23']],
  ['after', ['@@ -3,0 +4,20 @@'], ['src/a.ts:3-11']],
]) {
  test(`AC-4 · R-3: 20 lines inserted right ${name} a one-line dead span — keep holds the span and only the 8 added lines next to it; all 20 stay in remutate`, async () => {
    const incrementalWindow = await fn(mutateLib, 'incrementalWindow');
    const got = call('incrementalWindow', incrementalWindow, {
      window: ['src/a.ts:3-23'],
      history: { mutated: ['src/a.ts:3-3'], leftOut: [] },
      survivors: [],
      killed: ['src/a.ts:3-3'],
      headers: { 'src/a.ts': headers },
      risky: [],
    });
    assert.deepEqual(got?.keep, keep, `keep: ${JSON.stringify(got?.keep)}`);
    assert.deepEqual(got?.remutate, ['src/a.ts:3-23'], `remutate: ${JSON.stringify(got?.remutate)}`);
  });
}

test('AC-4 · R-3: a 600-line block inserted between two one-line dead spans is still drawn by the sample (default mutateSample) — only the 8 lines next to each span are kept', () => {
  const ctx = newItem();
  recordFirst(ctx, { default: 'Killed' });
  const lines = read(ctx.root, ctx.src).split('\n');
  lines.splice(50, 0, ...Array.from({ length: 600 }, (_, i) => `export const block${i} = ${i};`));
  write(ctx.root, ctx.src, lines.join('\n'));
  const res = gateMutate(ctx.root, ['--pending', '--dry-run']);
  assert.equal(res.status, 0, res.stderr);
  assert.ok(res.json?.incremental, `the run is incremental: ${JSON.stringify(res.json?.fullRun)}`);
  assert.equal(res.json.incremental.reset, undefined, 'no package was reset');
  const draw = (res.json.sampling ?? []).find((d) => d.pkg === 'server');
  assert.ok(draw, `the block is drawn: ${JSON.stringify(res.json.sampling)}`);
  assert.equal(draw.population, 600 - 2 * 8, 'the draw is over the block minus the 8 lines kept next to each span');
  const handed = linesOf(res.json.packages?.server ?? []);
  assert.equal(handed.length, 500 + 2 * (1 + 8), `500 drawn + each span with its 8 kept lines: ${handed.length}`);
});

test('AC-4 · R-3: under a sample, a guard line inserted before a two-line dead span is handed with the span in one range, while other new lines are drawn', () => {
  const ctx = edgeItem(30, { sample: 4, tail: 20 });
  const res = gateMutate(ctx.root, ['--pending', '--dry-run'], { env: { GATE_MUTATE_SAMPLE: '4' } });
  assert.equal(res.status, 0, res.stderr);
  assert.ok(res.json?.incremental, `the run is incremental: ${JSON.stringify(res.json?.fullRun)}`);
  assert.equal(res.json.incremental.reset, undefined, 'no package was reset');
  assert.ok((res.json.sampling ?? []).some((d) => d.pkg === 'server'), `the run is sampled: ${JSON.stringify(res.json.sampling)}`);
  const handed = res.json.packages?.server ?? [];
  assert.ok(oneRangeHolds(handed, ctx.rel, 30, 32), `one --mutate range holds ${ctx.rel}:30-32: ${handed.join(',')}`);
});
