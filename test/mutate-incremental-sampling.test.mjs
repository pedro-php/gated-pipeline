// Feature mutate-so-o-que-mudou — R-3 and AC-4 under sampling: when an
// incremental run's `remutate` is larger than mutateSample / 2 lines, the draw
// may only leave out lines with no history. A previous survivor's line, and
// the whole span of a dead mutant the change touched, are handed to Stryker
// whole — never sampled out, never written to the mark's `leftOut` — so no
// survivor vanishes without a new proof (R-3, AC-4 › Falha).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/mutate-incremental-sampling.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  newItem,
  recordFirst,
  applyChange,
  gateMutate,
  strykerCalls,
  mutateArg,
  clearCalls,
  linesOf,
  lineNo,
  markJson,
  reportOf,
  mutantsOf,
  sha256,
  read,
  write,
  join,
  cleanup,
  CARRY,
  REPORT_PATH,
} from './mutate-incremental-kit.test.mjs';

after(cleanup);

const SAMPLE = { GATE_MUTATE_SAMPLE: '20' };

// Every `file:line` the single Stryker call of the run was handed.
function handedLines(root) {
  const calls = strykerCalls(root);
  assert.equal(calls.length, 1, `one Stryker call: ${JSON.stringify(calls.map(mutateArg))}`);
  return new Set(linesOf(mutateArg(calls[0]).split(',')));
}

test('R-3 · AC-4: a sampled incremental run hands every previous survivor line to Stryker and never leaves it out', () => {
  const ctx = newItem();
  // First premutate: 10 of the 100 lines drawn, every mutant survives (warnings, exit 0).
  const first = recordFirst(ctx, { default: 'Survived' }, SAMPLE);
  const survivors = (first.json?.warnings ?? []).map((w) => w.line);
  assert.ok(survivors.length > 0, `fixture: the first run has survivors: ${JSON.stringify(first.json?.warnings)}`);
  // 30 rewritten lines + a new test: `remutate` (30 lines with no history plus
  // the survivors outside them) is larger than the draw of 10.
  applyChange(ctx, 'linhas 61-90 de `a.ts` reescritas');
  applyChange(ctx, '`server/src/a.extra.spec.ts` novo');
  const kept = survivors.filter((n) => n < 61 || n > 90);
  assert.ok(kept.length > 0, `fixture: a survivor outside the rewritten lines: ${survivors}`);

  const res = gateMutate(ctx.root, ['--pending'], { spec: { server: { default: 'Killed' } }, env: SAMPLE });
  assert.equal(res.status, 0, res.stderr);
  assert.ok(res.json?.incremental, `the run is incremental: ${JSON.stringify(res.json?.fullRun)}`);
  const handed = handedLines(ctx.root);
  for (const n of kept) assert.ok(handed.has(`${ctx.rel}:${n}`), `survivor line ${n} is remutated: ${[...handed].join(',')}`);
  // The rewritten lines are still drawn: the draw is among them only.
  const drawnNew = [...handed].map(lineNo).filter((n) => n >= 61 && n <= 90);
  assert.equal(drawnNew.length, 10, `10 of the 30 lines with no history are drawn: ${drawnNew}`);
  // Every survivor got a new verdict in the report on disk, and none is left out by the mark.
  const verdicts = new Set(mutantsOf(reportOf(ctx.root)).map((m) => m.location.start.line));
  for (const n of kept) assert.ok(verdicts.has(n), `survivor line ${n} has a verdict in mutation.json`);
  const leftOut = new Set(linesOf(markJson(ctx.root)?.leftOut).map(lineNo));
  for (const n of kept) assert.ok(!leftOut.has(n), `survivor line ${n} is not in the mark's leftOut`);
});

test('R-3 · AC-4: a sampled incremental run hands the whole span of a touched dead mutant to Stryker', () => {
  const ctx = newItem();
  recordFirst(ctx, { default: 'Killed' }, SAMPLE);
  // The previous report holds a dead mutant over lines 30-35; the mark says
  // the whole file was mutated, and its hash follows the report.
  const rep = reportOf(ctx.root);
  const file = Object.keys(rep.files)[0];
  rep.files[file].mutants.push({
    id: 'block-30-35',
    mutatorName: 'BlockStatement',
    replacement: '{}',
    status: 'Killed',
    location: { start: { line: 30, column: 1 }, end: { line: 35, column: 2 } },
  });
  write(ctx.root, `server/${REPORT_PATH}`, JSON.stringify(rep));
  const m = markJson(ctx.root);
  write(ctx.root, `server/${CARRY}`, JSON.stringify({ ...m, mutated: [`${ctx.rel}:1-${ctx.n}`], leftOut: [], report: sha256(join(ctx.root, 'server', REPORT_PATH)) }));
  clearCalls(ctx.root);

  // Two lines inserted inside the span (after 32) touch it; 40 new lines at
  // the end make `remutate` larger than the draw of 10.
  const lines = read(ctx.root, ctx.src).split('\n');
  lines.splice(32, 0, 'export const in1 = 1;', 'export const in2 = 2;');
  const extra = Array.from({ length: 40 }, (_, i) => `export const tail${i} = ${i};`);
  write(ctx.root, ctx.src, [...lines.filter((l, i) => i < lines.length - 1 || l !== ''), ...extra, ''].join('\n'));

  const res = gateMutate(ctx.root, ['--pending'], { spec: { server: { default: 'Killed' } }, env: SAMPLE });
  assert.equal(res.status, 0, res.stderr);
  assert.ok(res.json?.incremental, `the run is incremental: ${JSON.stringify(res.json?.fullRun)} reset ${JSON.stringify(res.json?.incremental?.reset)}`);
  assert.equal(res.json.incremental.reset, undefined, 'no package was reset');
  const handed = handedLines(ctx.root);
  // Old 30-35 is now 30-32 and 35-37, with the inserted 33-34 inside it.
  for (let n = 30; n <= 37; n++) assert.ok(handed.has(`${ctx.rel}:${n}`), `span line ${n} is remutated: ${[...handed].join(',')}`);
  const leftOut = new Set(linesOf(markJson(ctx.root)?.leftOut).map(lineNo));
  for (let n = 30; n <= 37; n++) assert.ok(!leftOut.has(n), `span line ${n} is not in the mark's leftOut`);
});
