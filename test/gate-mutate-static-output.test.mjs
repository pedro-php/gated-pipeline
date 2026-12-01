// premutate-server-rapido, run OUT: AC-6 (the `static` field of the gate-mutate output), AC-7 (the
// `Mutants:` line of the FACTS: summarizeMutants) and AC-10 (the per-package `timing`: mutationTiming).
// AC-6 and the end-to-end part of AC-10 spawn gate-mutate with the 3-pass fake Stryker of
// gate-mutate-static-kit.mjs (+ gate-mutate-out-kit.mjs: durations, logs); AC-7 and the pure rows of
// AC-10 call the functions.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-static-output.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import * as gm from './gate-mutate.mjs';
import * as mech from './gate-mechanic.mjs';
import { specRows, SLUG, mut, plan, cleanupAll, show, clean, runStatic, entriesOf } from './gate-mutate-static-kit.mjs';
import { outRepo, runAgain, dryLog } from './gate-mutate-out-kit.mjs';

after(cleanupAll);

const ticks = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const num = (re, cell, dflt = 0) => Number(re.exec(cell)?.[1] ?? dflt);
const TESTS = { 'src/a.spec.ts': ['tag'], 'src/b.spec.ts': ['neg'] };
const A_TAG = 'src/a.spec.ts › tag';
const B_NEG = 'src/b.spec.ts › neg';

// ------------------------------------------------------------------ AC-6
// `restricted` static mutants on src/a.ts: the first `full` survive pass 2 (own guards) and go to
// pass 3, of which the first `killed` are killed by src/b.spec.ts; the others die in pass 2.
function staticUniverse(restricted, full, killed) {
  return Array.from({ length: restricted }, (_, i) => {
    if (i >= full) return mut({ line: i + 1, static: true, kills: [A_TAG] });
    return mut({
      line: i + 1,
      static: true,
      p2: { status: 'Survived', testsCompleted: 1 },
      p3: i < killed ? { status: 'Killed', testsCompleted: 1, killedBy: [B_NEG] } : { status: 'Survived', testsCompleted: 1 },
    });
  });
}
const files6 = (n) => [{ rel: 'src/a.ts', lines: n + 2 }, { rel: 'src/b.ts' }];

for (const row of specRows('premutate-server-rapido', 'AC-6')) {
  const cell = row['estáticos por pacote'];
  const wantExit = Number(row.exit);
  const wantCell = row['esperado: `static`'];
  const restricted = num(/(\d+) restritos/, cell);
  const full = num(/(\d+) na passada 3/, cell);
  const killed = num(/(\d+) mortos/, cell);

  test(`${SLUG} AC-6.${row.ex}: ${cell} → static ${wantCell}`, () => {
    const { root } = outRepo(files6(Math.max(restricted, 3)));
    let res;
    if (row.ex === 'c') {
      // no static mutant at all
      const list = [mut({ line: 1, kills: [A_TAG] }), mut({ line: 2, kills: [A_TAG] })];
      res = runStatic(root, plan({ mutants: { 'src/a.ts': list }, tests: TESTS }));
    } else if (row.ex === 'd') {
      res = runStatic(root, plan({ mutants: { 'src/a.ts': staticUniverse(restricted, 5, 2) }, tests: TESTS, pass: { 2: { exit: 1, noReport: true } } }));
    } else if (row.ex === 'e') {
      const universe = staticUniverse(restricted, full, killed);
      const first = runStatic(root, plan({ mutants: { 'src/a.ts': universe }, tests: TESTS, pass: { 2: { after: 20, exit: 1 } } }));
      assert.equal(first.status, 2, `the interrupted run: ${show(first)}`);
      assert.equal(entriesOf(root, 2).length, 20, 'the interrupted run left 20 pass-2 verdicts');
      res = runAgain(root, plan({ mutants: { 'src/a.ts': universe }, tests: TESTS }));
      const pass2 = res.calls.filter((c) => c.pass === 2);
      assert.equal(pass2.flatMap((c) => c.ranges).length, restricted - 20, `only the 17 judged-later statics go to pass 2: ${show(res)}`);
    } else {
      res = runStatic(root, plan({ mutants: { 'src/a.ts': staticUniverse(restricted, full, killed) }, tests: TESTS }));
    }
    assert.ok(res.json, `the run prints JSON: ${show(res)}`);
    assert.equal(res.status, wantExit, show(res));
    if (/campo ausente/.test(wantCell)) {
      assert.equal('static' in res.json, false, `static absent: ${JSON.stringify(res.json.static)}`);
      return;
    }
    // Row b names a `frontend` package; the fixture has only `server`: same counters, package renamed.
    const want = JSON.parse(clean(wantCell).replace('"frontend"', '"server"'));
    assert.deepEqual(res.json.static, want, show(res));
  });
}

// ------------------------------------------------------------------ AC-7
const jsonCell = (cell, key) => {
  const m = new RegExp('`' + key + '` `(\\{[^`]*\\})`').exec(cell);
  return m ? JSON.parse(m[1]) : undefined;
};

for (const row of specRows('premutate-server-rapido', 'AC-7')) {
  const cell = row['saída do `gate-mutate`'];
  const exit = Number(row.exit);
  const want = row['esperado: fim da linha `Mutants:`'];

  test(`${SLUG} AC-7.${row.ex}: ${cell} → ${want}`, () => {
    assert.equal(typeof mech.summarizeMutants, 'function', 'gate-mechanic exports summarizeMutants');
    const json = { unjustified: [], errors: [] };
    const s = /`static` `(\w+)` (\d+)\/(\d+)\/(\d+)/.exec(cell);
    if (s) json.static = { [s[1]]: { restricted: Number(s[2]), fullGuard: Number(s[3]), killedInFullGuard: Number(s[4]) } };
    const progress = jsonCell(cell, 'progress');
    if (progress) json.progress = progress;
    const inc = /carry incremental \((\d+) remutados, (\d+) levados, base `?(\w+)`?\)/.exec(cell);
    if (inc) json.incremental = { remutated: Number(inc[1]), carried: Number(inc[2]), baseTree: inc[3] };
    if (exit === 1) json.unjustified = [{ path: 'server/src/a.ts', line: 3, status: 'Survived', mutator: 'ConditionalExpression', replacement: 'true' }];
    if (exit === 2) json.errors = [{ pkg: 'server', reason: 'stryker exited 1' }];

    const line = mech.summarizeMutants({ exit, json, stderr: '' });
    const spans = ticks(want);
    if (/^começa com/.test(want)) {
      assert.ok(line.startsWith(spans[0]), line);
      assert.ok(line.includes(spans[1]), line);
      assert.ok(!line.includes(spans[2]), line);
    } else if (/^termina em/.test(want)) {
      assert.ok(line.endsWith(spans[0]), line);
    } else if (spans[0] === 'clean') {
      assert.equal(line, 'clean');
    } else {
      assert.ok(line.endsWith(spans[0]), line);
    }
  });
}

// ----------------------------------------------------------------- AC-10
const reportOf = (count, from, ignored = 0) => {
  const mutants = Array.from({ length: count }, (_, i) => ({
    id: `m${from + i}`,
    mutatorName: 'ConditionalExpression',
    replacement: 'true',
    status: 'Killed',
    duration: 10,
    location: { start: { line: from + i, column: 1 }, end: { line: from + i, column: 5 } },
  }));
  for (let i = 0; i < ignored; i++) {
    mutants.push({
      id: `i${i}`,
      mutatorName: 'ConditionalExpression',
      replacement: 'true',
      status: 'Ignored',
      statusReason: 'Static mutant (and "ignoreStatic" was enabled)',
      location: { start: { line: 500 + i, column: 1 }, end: { line: 500 + i, column: 5 } },
    });
  }
  return { files: { 'src/a.ts': { language: 'typescript', source: '', mutants } } };
};

const timingRows = specRows('premutate-server-rapido', 'AC-10');
const LOG_RE = /net (\d+) ms, overhead (\d+) ms/;
// A pass segment with no log text (row b) runs on the pass-1 log of row a, taken from the table.
const defaultPass1Log = LOG_RE.exec(timingRows.find((r) => r.ex === 'a')['relatórios e logs do pacote']);

for (const row of timingRows) {
  const cell = row['relatórios e logs do pacote'];
  const wantMutants = Number(clean(row['esperado: `mutants`']));
  const wantDry = Number(clean(row['esperado: `dryRunMs`']));

  test(`${SLUG} AC-10.${row.ex}: mutationTiming — ${cell.slice(0, 70)}`, () => {
    assert.equal(typeof gm.mutationTiming, 'function', 'gate-mutate exports mutationTiming');
    const reports = [];
    const logs = [];
    // a run of this process = a segment naming a pass (`passada N: …`) or timed mutants; the
    // `sem passada 2` and `retomada: … vereditos do progresso` segments are not runs of this process
    const runs = cell.split(';').filter((s) => /passada \d+:|cronometrado/.test(s));
    for (const seg of runs) {
      const log = LOG_RE.exec(seg) ?? defaultPass1Log;
      const timed = /sem nenhum mutante cronometrado/.test(seg)
        ? 0
        : num(/(\d+) cronometrados/, seg, num(/passada \d+: (\d+)/, seg));
      const ignored = num(/\+ (\d+) `Ignored`/, seg);
      reports.push(reportOf(timed, reports.length * 1000 + 1, ignored));
      logs.push(dryLog(log[1], log[2]));
    }
    if (row.ex === 'b') {
      // pass 1 carries the 37 Ignored; the row has no pass 2 (its 'sem passada 2' segment has no log)
      assert.equal(reports.length, 1);
    }
    const out = gm.mutationTiming({ reports, logs });
    assert.ok(out && typeof out === 'object', `a timing, not null: ${JSON.stringify(out)}`);
    assert.equal(out.mutants, wantMutants, 'mutants');
    assert.equal(out.mutantsMs, wantMutants * 10, 'mutantsMs');
    assert.equal(out.dryRunMs, wantDry, 'dryRunMs');
  });
}

test(`${SLUG} AC-10.b/a end to end: the Ignored static of pass 1 does not count, pass 2 does, dryRunMs sums both runs`, () => {
  const { root } = outRepo([{ rel: 'src/a.ts', lines: 12 }, { rel: 'src/b.ts' }]);
  const list = [
    ...Array.from({ length: 6 }, (_, i) => mut({ line: i + 1, kills: [A_TAG] })),
    ...Array.from({ length: 3 }, (_, i) => mut({ line: i + 7, static: true, kills: [A_TAG] })),
  ];
  const pass = { 1: { stdout: dryLog(100, 900) }, 2: { stdout: dryLog(2000, 3000) } };
  const res = runStatic(root, plan({ mutants: { 'src/a.ts': list }, tests: TESTS, pass }));
  assert.equal(res.status, 0, show(res));
  const t = res.json?.timing?.server;
  assert.ok(t, `timing.server: ${JSON.stringify(res.json?.timing)}`);
  assert.equal(t.mutants, 9, 'pass 1: 6 timed + pass 2: 3 timed, the 3 Ignored not counted');
  assert.equal(t.mutantsMs, 63);
  assert.equal(t.dryRunMs, 6000);
});

test(`${SLUG} AC-10.e end to end: a resume counts only this process (reused verdicts and the interrupted log stay out)`, () => {
  const { root } = outRepo([{ rel: 'src/a.ts', lines: 12 }, { rel: 'src/b.ts' }]);
  const list = Array.from({ length: 10 }, (_, i) => mut({ line: i + 1, kills: [A_TAG] }));
  const first = runStatic(root, plan({ mutants: { 'src/a.ts': list }, tests: TESTS, pass: { 1: { after: 4, exit: 1, stdout: dryLog(500, 500) } } }));
  assert.equal(first.status, 2, show(first));
  const res = runAgain(root, plan({ mutants: { 'src/a.ts': list }, tests: TESTS, pass: { 1: { stdout: dryLog(100, 900) } } }));
  assert.equal(res.status, 0, show(res));
  const t = res.json?.timing?.server;
  assert.ok(t, `timing.server: ${JSON.stringify(res.json?.timing)}`);
  assert.equal(t.mutants, 6, 'the 6 mutants this process judged');
  assert.equal(t.dryRunMs, 1000, 'the dry run of this process only');
});
