// Feature mutate-only-what-changed — the mark `<pkg>/reports/mutation/gate-carry.json`
// beside the merged report (AC-9) and the run-level rules: the survivor that
// moved is remutated (R-3), what the mark covers (R-4), a full run is the run
// without a record (R-5), a second run over the same tree repeats the first
// (R-6), and a mark on disk always describes the report beside it (R-9).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/mutate-incremental-carry.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  specRows,
  spans,
  fn,
  mutateLib,
  fakeSpec,
  scenario,
  runPending,
  ac7,
  newItem,
  record,
  recordFirst,
  applyChange,
  gateMutate,
  wfRun,
  ok,
  strykerCalls,
  mutateArg,
  clearCalls,
  linesOf,
  lineNo,
  mark,
  markJson,
  reportOf,
  mutantsOf,
  sha256,
  state,
  patchState,
  premutate,
  childSpawn,
  cleanup,
  tmp,
  write,
  read,
  join,
  existsSync,
  writeFileSync,
  readFileSync,
  rmSync,
  CARRY,
  REPORT_PATH,
  SAMPLE_PATH,
  FIXTURE_WAIVER,
  body,
} from './mutate-incremental-kit.test.mjs';

after(cleanup);

const firstSpec = () => fakeSpec(ac7('a')['Stryker returns']);
const reportBytes = (root, pkg = 'server') => read(root, `${pkg}/${REPORT_PATH}`);

// ---------------------------------------------------------------------- AC-9

test('AC-9: CARRY_FILE is exported by gate-mutate.mjs with the path of the mark', async () => {
  const mod = await mutateLib();
  assert.equal(mod.CARRY_FILE, CARRY);
});

// What was on disk right before the run under test.
function snapshot(root) {
  const text = mark(root);
  return { mark: text, markJson: text === null ? null : JSON.parse(text), report: reportBytes(root), reportJson: reportOf(root) };
}

// Clauses of the "expected" cell, split at ";": each one is about the mark,
// about `mutation.json`, about `gate-sample.json`, or is the exit code / a
// statement over both marks.
function expectCarry(ctx, cell, res, before) {
  const root = ctx.root;
  for (const raw of String(cell).split(';')) {
    const clause = raw.trim();
    let n = 0;
    const exit = /^exit (\d+)$/.exec(clause);
    if (exit) {
      assert.equal(res.status, Number(exit[1]), `exit code: ${res.stderr}`);
      n++;
    }
    const neither = /^neither `([^`]+)` nor `([^`]+)` exists$/.exec(clause);
    if (neither) {
      for (const p of [neither[1], neither[2]]) assert.ok(!existsSync(join(root, p)), `${p} does not exist`);
      n++;
    }
    const subject = clause.startsWith('`mutation.json`') ? 'report' : /^`[^`]*gate-sample\.json`/.test(clause) ? 'sample' : /^(mark|`[^`]*gate-carry\.json`)/.test(clause) ? 'mark' : null;
    if (subject === 'mark') n += expectMark(ctx, clause, res, before);
    if (subject === 'report') n += expectReport(ctx, clause, before);
    if (subject === 'sample') n += expectSample(ctx, clause, res);
    assert.ok(n > 0, `clause understood: ${clause}`);
  }
}

function expectMark(ctx, clause, res, before) {
  const root = ctx.root;
  let n = 0;
  if (/absent while Stryker runs$/.test(clause)) {
    assert.ok(before.mark !== null, 'fixture: the record left a mark before the run');
    const calls = strykerCalls(root);
    assert.ok(calls.length > 0, 'Stryker ran');
    assert.ok(calls.every((c) => c.carry === false), `the mark is gone while Stryker runs: ${JSON.stringify(calls.map((c) => c.carry))}`);
    return 1;
  }
  if (/` absent$/.test(clause)) {
    assert.equal(mark(root), null, 'no mark on disk');
    return 1;
  }
  if (/^`[^`]*gate-carry\.json` same as before$/.test(clause)) {
    assert.ok(before.mark !== null, 'fixture: a mark was on disk before the run');
    assert.equal(mark(root), before.mark, 'the mark is untouched');
    return 1;
  }
  const m = markJson(root);
  assert.ok(m, `the mark is on disk: ${res.stderr.slice(-300)}`);
  const mutated = /`mutated` = `([^`]+)`/.exec(clause);
  if (mutated) {
    assert.deepEqual(m.mutated, JSON.parse(mutated[1]), 'mark.mutated');
    n++;
  }
  const leftOut = /`leftOut` = `(\[[^`]*\])`/.exec(clause);
  if (leftOut) {
    assert.deepEqual(m.leftOut, JSON.parse(leftOut[1]), 'mark.leftOut');
    n++;
  }
  for (const key of ['round', 'mutateSample']) {
    const v = new RegExp(`\`${key}\` (\\d+)`).exec(clause);
    if (v) {
      assert.equal(m[key], Number(v[1]), `mark.${key}`);
      n++;
    }
  }
  if (/`tree` equal to the output's `tree`/.test(clause)) {
    assert.equal(m.tree, res.json?.tree, 'mark.tree is the tree of the output');
    n++;
  }
  const rep = /`report` equal to the sha256 of `([^`]+)`/.exec(clause);
  if (rep) {
    assert.equal(m.report, sha256(join(root, rep[1])), 'mark.report is the sha256 of the report beside it');
    n++;
  }
  if (/(a new `tree`|the new run's `tree`)/.test(clause)) {
    assert.equal(m.tree, res.json?.tree, 'mark.tree is the tree of this run');
    if (before.markJson) assert.notEqual(m.tree, before.markJson.tree, 'a new tree');
    n++;
  }
  const same = /((?:`\w+`(?:, )?)+) the same as before/.exec(clause);
  if (same) {
    assert.ok(before.markJson, 'fixture: a mark was on disk before the run');
    for (const key of spans(same[1])) assert.deepEqual(m[key], before.markJson[key], `mark.${key} unchanged`);
    n++;
  }
  return n;
}

function expectReport(ctx, clause, before) {
  const root = ctx.root;
  const rep = reportOf(root);
  assert.ok(rep, 'mutation.json is on disk');
  const all = mutantsOf(rep);
  const allOf = /with (\d+) mutants, all `(\w+)`/.exec(clause);
  if (allOf) {
    assert.equal(all.length, Number(allOf[1]), 'mutants in mutation.json');
    assert.ok(all.every((x) => x.status === allOf[2]), `every mutant ${allOf[2]}: ${JSON.stringify(all.map((x) => x.status))}`);
    return 1;
  }
  const moved = /with (\d+) mutants, those of the old lines (\d+)-(\d+) one line up/.exec(clause);
  if (moved) {
    assert.equal(all.length, Number(moved[1]), 'mutants in mutation.json');
    const [lo, hi] = [Number(moved[2]), Number(moved[3])];
    const want = mutantsOf(before.reportJson)
      .map((x) => x.location.start.line)
      .filter((l) => !ctx.deleted.includes(l))
      .map((l) => (l >= lo && l <= hi ? l - 1 : l))
      .sort((a, b) => a - b);
    assert.deepEqual(
      all.map((x) => x.location.start.line).sort((a, b) => a - b),
      want,
      'the mutants of the old lines moved one line up'
    );
    return 1;
  }
  if (/with the same bytes$/.test(clause)) {
    assert.ok(before.report !== null, 'fixture: a report was on disk before the run');
    assert.equal(reportBytes(root), before.report, 'mutation.json is byte-identical');
    return 1;
  }
  return 0;
}

function expectSample(ctx, clause, res) {
  const m = /^`([^`]+)` with a new `tree` and `leftOut` = the (\d+) lines from `([^`]+):(\d+)` to `\3:(\d+)`$/.exec(clause);
  if (!m) return 0;
  const text = read(ctx.root, m[1]);
  assert.ok(text, `${m[1]} is on disk`);
  const sample = JSON.parse(text);
  assert.equal(sample.tree, res.json?.tree, 'the sample is keyed by the new tree');
  const want = Array.from({ length: Number(m[5]) - Number(m[4]) + 1 }, (_, i) => `${m[3]}:${Number(m[4]) + i}`);
  assert.equal(want.length, Number(m[2]));
  assert.deepEqual([...(sample.leftOut ?? [])].sort(), want.sort(), 'gate-sample.json leftOut');
  return 1;
}

// The execution of an AC-9 row; returns { ctx, res, before }.
function execute(row) {
  const exec = row['run'].trim();
  const viaAc7 = /of row (\w) of AC-7/.exec(exec);
  if (viaAc7) {
    const r7 = ac7(viaAc7[1]);
    const ctx = scenario(r7);
    const before = snapshot(ctx.root);
    return { ctx, before, res: runPending(ctx, fakeSpec(r7['Stryker returns'])) };
  }
  if (/^full `--pending` of the fixture, exit 0$/.test(exec)) {
    const ctx = newItem();
    const before = snapshot(ctx.root);
    const res = runPending(ctx, firstSpec());
    assert.equal(res.status, 0, `the full run exits 0: ${res.stderr}`);
    return { ctx, before, res };
  }
  if (/a window with `server` and `socket`, the fake exits with 1 only in `socket`/.test(exec)) {
    const ctx = newItem({ extra: { 'socket/src/s.spec.ts': "it('s', () => {});\n" }, more: { 'socket/src/s.ts': body(10) } });
    record(ctx, firstSpec(), { others: { socket: { default: 'Killed' } } });
    assert.ok(mark(ctx.root, 'server') && mark(ctx.root, 'socket'), 'fixture: a clean --pending left a mark in both packages');
    patchState(ctx.root, (s) => delete s.gate.premutate);
    const before = snapshot(ctx.root);
    const pkgs = Object.fromEntries(['server', 'socket'].map((p) => [p, { mark: mark(ctx.root, p), report: reportBytes(ctx.root, p) }]));
    const res = gateMutate(ctx.root, ['--pending'], { spec: { server: { default: 'Killed' }, socket: { default: 'Killed', exit: 1 } } });
    // Replaced by AC-12 (gate-mutate-reuse-speedup, row a): a death hands back
    // the base it found — every mark and mutation.json as they were before.
    const replaced = () => {
      assert.equal(res.status, 2, `exit code: ${res.stderr}`);
      for (const [p, was] of Object.entries(pkgs)) {
        assert.equal(mark(ctx.root, p), was.mark, `${p}: the mark is the one from before, same bytes (absent when absent before)`);
        assert.equal(reportBytes(ctx.root, p), was.report, `${p}: mutation.json is the one from before, same bytes`);
      }
    };
    return { ctx, before, res, replaced };
  }
  if (/without `--pending` that runs Stryker/.test(exec)) {
    // A premutate exit 1 (record (r)) is now reused (AC-7), so a config
    // change photographed by `round retry` is what makes the round run Stryker
    // itself (carry from the premutate, reset `config-changed`, AC-10.a).
    const ctx = newItem({ file: 'r' });
    recordFirst(ctx, firstSpec());
    ok(wfRun(ctx.root, ['model', 'preflight', 'fixture-model']), 'model preflight');
    ok(wfRun(ctx.root, ['stage', 'validation', '--survivors', FIXTURE_WAIVER]), 'stage validation');
    record(ctx, firstSpec());
    ok(wfRun(ctx.root, ['round', 'start', '--survivors', FIXTURE_WAIVER]), 'round start');
    assert.ok(mark(ctx.root), 'fixture: the premutate left a mark');
    write(ctx.root, 'server/package.json', '{ "name": "server", "revision": 1 }\n');
    ok(wfRun(ctx.root, ['round', 'retry', 'fixture: config']), 'round retry');
    clearCalls(ctx.root);
    const before = snapshot(ctx.root);
    const res = gateMutate(ctx.root, [], { spec: { server: { default: 'Killed' } } });
    assert.ok(strykerCalls(ctx.root).length > 0, `fixture: the round runs Stryker: ${res.stderr}`);
    // Replaced by AC-10/AC-3 (gate-mutate-reuse-speedup): the round run that
    // ends with exit 0 or 1 writes the mark, with the package's Stryker version.
    const replaced = async () => {
      assert.ok(res.status === 0 || res.status === 1, `the round run ends with exit 0 or 1: ${res.stderr.slice(-300)}`);
      const m = markJson(ctx.root);
      assert.ok(m, `the round run leaves gate-carry.json: ${res.stderr.slice(-300)}`);
      const mod = await mutateLib();
      assert.ok(Object.hasOwn(m, 'strykerVersion'), `the mark carries strykerVersion: ${JSON.stringify(m)}`);
      assert.equal(m.strykerVersion, mod.strykerVersion(ctx.root, 'server'), 'mark.strykerVersion = strykerVersion(root, "server")');
      assert.equal(m.report, sha256(join(ctx.root, 'server', REPORT_PATH)), 'mark.report = sha256 of the mutation.json beside it');
    };
    return { ctx, before, res, replaced };
  }
  if (/without `--pending` with `reused: "premutate"`/.test(exec)) {
    const ctx = newItem();
    recordFirst(ctx, firstSpec());
    ok(wfRun(ctx.root, ['model', 'preflight', 'fixture-model']), 'model preflight');
    ok(wfRun(ctx.root, ['stage', 'validation']), 'stage validation');
    ok(wfRun(ctx.root, ['round', 'start']), 'round start');
    const before = snapshot(ctx.root);
    const res = gateMutate(ctx.root, [], { spec: { server: { default: 'Killed' } } });
    assert.equal(res.json?.reused, 'premutate', `fixture: the round reuses the premutate: ${res.stderr}`);
    return { ctx, before, res };
  }
  if (/^`--target <file>`$/.test(exec)) {
    const ctx = newItem();
    recordFirst(ctx, firstSpec());
    const file = join(tmp('prediction-'), 'prediction.txt');
    writeFileSync(file, `${ctx.src}:50\n`);
    const before = snapshot(ctx.root);
    return { ctx, before, res: gateMutate(ctx.root, ['--pending', '--target', file], { spec: { server: { default: 'Killed' } } }) };
  }
  if (/^`--pending --dry-run`$/.test(exec)) {
    const ctx = newItem();
    recordFirst(ctx, firstSpec());
    const before = snapshot(ctx.root);
    return { ctx, before, res: gateMutate(ctx.root, ['--pending', '--dry-run']) };
  }
  if (/^`--pending` with a change only in the item doc, after record \(a\)$/.test(exec)) {
    const ctx = newItem();
    recordFirst(ctx, firstSpec());
    applyChange(ctx, 'only the item doc');
    const before = snapshot(ctx.root);
    return { ctx, before, res: runPending(ctx, { default: 'Killed' }) };
  }
  const left = /^incremental `--pending` on a package whose mark has `leftOut` = `([^`]+)`, no change on those lines, file without an axis$/.exec(exec);
  if (left) {
    // Record (a) whose mark says the draw left `leftOut` out: the report
    // beside it holds no mutant there, and the mark's hash follows the report.
    const ctx = newItem();
    recordFirst(ctx, firstSpec());
    const m = markJson(ctx.root);
    assert.ok(m, 'fixture: record (a) left a mark');
    const out = new Set(linesOf(JSON.parse(left[1])).map(lineNo));
    const rep = reportOf(ctx.root);
    for (const f of Object.values(rep.files)) f.mutants = f.mutants.filter((x) => !out.has(x.location.start.line));
    write(ctx.root, `server/${REPORT_PATH}`, JSON.stringify(rep));
    const all = Array.from({ length: ctx.n }, (_, i) => i + 1);
    const kept = all.filter((l) => !out.has(l));
    const ranges = [];
    for (const l of kept) {
      const last = ranges.at(-1);
      if (last && last[1] === l - 1) last[1] = l;
      else ranges.push([l, l]);
    }
    const marked = { ...m, mutated: ranges.map(([a, b]) => `${ctx.rel}:${a}-${b}`), leftOut: JSON.parse(left[1]), report: sha256(join(ctx.root, 'server', REPORT_PATH)) };
    write(ctx.root, `server/${CARRY}`, JSON.stringify(marked));
    applyChange(ctx, ac7('b')['change since the record']);
    const before = snapshot(ctx.root);
    return { ctx, before, res: runPending(ctx, { default: 'Killed' }) };
  }
  assert.fail(`AC-9 execution understood: ${exec}`);
}

// Rows c and d are replaced by gate-mutate-reuse-speedup (its `## Replaces`):
// their fixture stays, the assertion is the new contract (`replaced`).
const REPLACED_BY = { c: 'AC-12', d: 'AC-10/AC-3' };

for (const row of specRows('mutate-only-what-changed', 'AC-9')) {
  const title = REPLACED_BY[row.ex]
    ? `AC-9.${row.ex} (replaced by ${REPLACED_BY[row.ex]}): ${row['run']}`
    : `AC-9.${row.ex}: ${row['run']} → ${row['expected']}`;
  test(title, async () => {
    const { ctx, res, before, replaced } = execute(row);
    if (REPLACED_BY[row.ex]) {
      assert.ok(replaced, `AC-9.${row.ex}: the replacing contract is asserted`);
      await replaced();
      return;
    }
    expectCarry(ctx, row['expected'], res, before);
  });
}

// ---------------------------------------------------------------------- R-3

test('R-3: a survivor that only moved is remutated at its new line', () => {
  const ctx = newItem();
  recordFirst(ctx, firstSpec());
  const survivors = Object.entries(firstSpec().lines).filter(([, st]) => st !== 'Killed').map(([l]) => Number(l));
  assert.ok(survivors.length > 0, 'fixture: the first execution has a survivor');
  write(ctx.root, ctx.src, 'export const top1 = 1;\nexport const top2 = 2;\n' + read(ctx.root, ctx.src));
  const res = runPending(ctx, { default: 'Killed' });
  assert.equal(res.status, 0, res.stderr);
  const calls = strykerCalls(ctx.root);
  assert.equal(calls.length, 1, 'one Stryker run');
  const handed = new Set(linesOf(mutateArg(calls[0]).split(',')));
  for (const l of survivors) assert.ok(handed.has(`${ctx.rel}:${l + 2}`), `survivor ${l} → ${l + 2} is remutated: ${mutateArg(calls[0])}`);
  assert.ok(handed.size < ctx.n, `the run is incremental, not the whole window: ${mutateArg(calls[0])}`);
});

// ---------------------------------------------------------------------- R-4

const SAMPLE_20 = { GATE_MUTATE_SAMPLE: '20' };

function checkMark(root, window, riskFiles, what) {
  const m = markJson(root);
  assert.ok(m, `${what}: the mark is on disk`);
  const mutated = linesOf(m.mutated);
  const left = linesOf(m.leftOut);
  assert.equal(new Set(mutated).size, mutated.length, `${what}: mutated has no repeated line`);
  assert.deepEqual([...mutated, ...left].sort(), [...linesOf(window)].sort(), `${what}: mutated ∪ leftOut = the window`);
  const lset = new Set(left);
  assert.ok(
    mutated.every((l) => !lset.has(l)),
    `${what}: mutated ∩ leftOut = ∅`
  );
  assert.ok(
    left.every((l) => !riskFiles.some((f) => l.startsWith(`${f}:`))),
    `${what}: leftOut has no line of a risk-axis file: ${JSON.stringify(m.leftOut)}`
  );
}

test('R-4: a mark written by a --pending of exit ≠ 2 covers exactly the window (mutated ∪ leftOut, disjoint) and leaves no risk-axis line out', () => {
  const ctx = newItem({ extra: { 'server/src/r.spec.ts': "it('r', () => {});\n" }, more: { 'server/src/r.ts': body(30, ' // accountId') } });
  const window = [`${ctx.rel}:1-${ctx.n}`, 'src/r.ts:1-30'];
  const first = record(ctx, { default: 'Killed' }, { env: SAMPLE_20 });
  assert.notEqual(first.status, 2);
  checkMark(ctx.root, window, ['src/r.ts'], 'full run');
  applyChange(ctx, 'lines 10-30 of `a.ts` rewritten');
  const second = runPending(Object.assign(ctx, { env: SAMPLE_20 }), { default: 'Killed' });
  assert.notEqual(second.status, 2, second.stderr);
  checkMark(ctx.root, window, ['src/r.ts'], 'incremental run');
});

// ---------------------------------------------------------------------- R-5

const comparable = (out) => {
  const o = structuredClone(out ?? {});
  delete o.fullRun;
  return o;
};

test('R-5: a full run by fullRunReason hands Stryker and prints what the same run prints without gate.premutate in the state', () => {
  const ctx = newItem();
  recordFirst(ctx, firstSpec(), SAMPLE_20);
  patchState(ctx.root, (s) => (s.gate.premutate.exit = 2));
  const withRecord = gateMutate(ctx.root, ['--pending'], { spec: { server: firstSpec() }, env: SAMPLE_20 });
  assert.ok(withRecord.json?.fullRun?.reason, `the record forces a full run: ${JSON.stringify(withRecord.json?.fullRun)}`);
  const a = strykerCalls(ctx.root).map(mutateArg);
  clearCalls(ctx.root);
  patchState(ctx.root, (s) => delete s.gate.premutate);
  const without = gateMutate(ctx.root, ['--pending'], { spec: { server: firstSpec() }, env: SAMPLE_20 });
  assert.deepEqual(a, strykerCalls(ctx.root).map(mutateArg), 'same --mutate');
  assert.deepEqual(comparable(withRecord.json), comparable(without.json), 'same output, fullRun aside');
  assert.equal(withRecord.status, without.status);
});

test('R-5: a package reset by packageReset gets the --mutate of its full run, with the same seed', () => {
  const ctx = newItem();
  recordFirst(ctx, firstSpec(), SAMPLE_20);
  rmSync(join(ctx.root, 'server', 'reports', 'mutation'), { recursive: true, force: true });
  write(ctx.root, 'scripts/x.mjs', 'export const x = 1;\n');
  const reset = gateMutate(ctx.root, ['--pending'], { spec: { server: { default: 'Killed' } }, env: SAMPLE_20 });
  assert.ok(reset.json?.incremental?.reset?.server, `the server package is reset: ${JSON.stringify(reset.json?.incremental)}`);
  const handed = strykerCalls(ctx.root).map(mutateArg);
  patchState(ctx.root, (s) => delete s.gate.premutate);
  const full = gateMutate(ctx.root, ['--pending', '--dry-run'], { env: SAMPLE_20 });
  assert.deepEqual(handed, [(full.json?.packages?.server ?? []).join(',')], 'the --mutate of the full run of the package');
});

// ---------------------------------------------------------------------- R-6

test('R-6: two --pending runs in a row without any change — the second calls no Stryker and repeats the first', () => {
  const ctx = newItem();
  const spec = { default: 'Killed', mod: [7, 'Survived'] };
  const first = record(ctx, spec, { env: SAMPLE_20 });
  const second = gateMutate(ctx.root, ['--pending'], { spec: { server: spec }, env: SAMPLE_20 });
  assert.deepEqual(strykerCalls(ctx.root), [], 'no Stryker on the second run');
  for (const key of ['survivors', 'justified', 'unjustified', 'warnings', 'sampling']) {
    assert.deepEqual(second.json?.[key], first.json?.[key], key);
  }
  assert.equal(second.status, first.status, 'exit');
});

// ---------------------------------------------------------------------- R-9

function markDescribesReport(root, what, pkg = 'server') {
  const text = mark(root, pkg);
  if (text === null) return false;
  let m;
  assert.doesNotThrow(() => (m = JSON.parse(text)), `${what}: the mark is valid JSON`);
  assert.ok(existsSync(join(root, pkg, REPORT_PATH)), `${what}: the report is beside the mark`);
  assert.equal(m.report, sha256(join(root, pkg, REPORT_PATH)), `${what}: mark.report = sha256 of the current mutation.json`);
  return true;
}

async function waitFile(path, ms = 120000) {
  const end = Date.now() + ms;
  while (!existsSync(path)) {
    assert.ok(Date.now() < end, `waited for ${path}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

test('R-9: after every gate-mutate run — full, incremental, failed or killed in the middle — a mark on disk is valid JSON whose report is the sha256 of mutation.json', async () => {
  const ctx = newItem();
  recordFirst(ctx, firstSpec());
  assert.ok(markDescribesReport(ctx.root, 'full run'), 'the full run leaves a mark');

  applyChange(ctx, ac7('b')['change since the record']);
  record(ctx, { default: 'Killed' });
  markDescribesReport(ctx.root, 'incremental run');

  write(ctx.root, 'scripts/y.mjs', 'export const y = 1;\n');
  applyChange(ctx, 'line 30 of `a.ts` rewritten');
  const failed = gateMutate(ctx.root, ['--pending'], { spec: { server: { default: 'Killed', exit: 1 } } });
  assert.equal(failed.status, 2, failed.stderr);
  markDescribesReport(ctx.root, 'exit 2');

  // A clean run again, then one killed while Stryker holds a fresh report.
  record(ctx, { default: 'Killed' });
  applyChange(ctx, 'line 31 of `a.ts` rewritten');
  const hold = join(tmp('hold-'), 'release');
  const child = childSpawn(ctx.root, 'gate-mutate.mjs', ['--pending'], { spec: { server: { default: 'Survived' } }, env: { FAKE_HOLD: hold } });
  const exited = new Promise((r) => child.once('exit', r));
  try {
    await waitFile(`${hold}.started`);
    const fakePid = Number(readFileSync(`${hold}.started`, 'utf8'));
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
    try {
      process.kill(fakePid, 'SIGKILL');
    } catch {
      /* already gone with the group */
    }
    await exited;
  } finally {
    writeFileSync(hold, '');
  }
  markDescribesReport(ctx.root, 'killed in the middle');
  assert.ok(state(ctx.root), 'the state is still readable');
});
