// Fix stryker-split-chunks — pins for clauses of the spec the row runners
// (gate-mutate-split*.test.mjs) leave open: the union of `phantomRetry` and of
// the sample's tally across chunks (AC-5, AC-7), a chunk's `error` status
// (AC-8), a run killed by a signal that ran out of memory (AC-1), each import
// form testsByFile follows (AC-3), and the merged report when no chunk ran
// clean or when two did (AC-5).
//
// The fake Stryker (gate-mutate-split-kit.mjs) picks its behaviour from the
// file set of each call's `--mutate`; fixture sources live under `server/src/`.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-split-pins.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as gm from './gate-mutate.mjs';
import { wf, strykerEnv, preValidation, FIXTURE_WAIVER } from './test-kit.mjs';
import { tmp } from './heavy-kit.mjs';
import { patchState } from './mutate-incremental-kit.test.mjs';
import {
  PKG,
  OOM_LINE,
  src,
  repoPath,
  keyOf,
  splitRepo,
  runSplit,
  show,
  firstRuns,
  chunkRuns,
  retryRuns,
  mutationJson,
  ghost,
  verdict,
  survivor,
  cleanupAll,
} from './gate-mutate-split-kit.mjs';

const dirs = [];
after(() => {
  cleanupAll();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const A = src('a');
const B = src('b');
const OOM = { oom: 'stdout' };
const fileOf = (range) => range.slice(0, range.indexOf(':'));
const statuses = (res) => (res.json?.split?.[0]?.chunks ?? []).map((c) => `${c.files.join('+')}=${c.status}`);

// A clean report as Stryker writes it: one Killed mutant at line 1 of each
// file, plus the top-level fields `extra` names.
function cleanReport(files, extra = {}) {
  const report = { schemaVersion: '1.0', thresholds: { high: 80, low: 60 }, ...extra, files: {} };
  for (const f of files) {
    report.files[f] = {
      language: 'typescript',
      source: '',
      mutants: [
        {
          id: `${f}#k`,
          mutatorName: 'ConditionalExpression',
          replacement: 'true',
          status: 'Killed',
          testsCompleted: 1,
          location: { start: { line: 1, column: 1 }, end: { line: 1, column: 5 } },
        },
      ],
    };
  }
  return JSON.stringify(report);
}

// ---------------------------------------------------------------------- AC-5

test('AC-5: phantomRetry of a split package is the union of every chunk retry — one entry per chunk, with its own ranges and killed lines', () => {
  const g = ghost(2);
  const { root } = splitRepo([{ rel: A }, { rel: B }]);
  const res = runSplit(root, {
    by: {
      [keyOf([A, B])]: OOM,
      [keyOf([A])]: { mutants: { [A]: [g] } },
      [keyOf([B])]: { mutants: { [B]: [g] } },
    },
    retry: {
      [keyOf([A])]: { mutants: { [A]: [verdict(g, 'Killed')] } },
      [keyOf([B])]: { mutants: { [B]: [verdict(g, 'Killed')] } },
    },
  });
  assert.deepEqual(
    retryRuns(res.calls).map((c) => c.files),
    [[A], [B]],
    `one retry per chunk: ${show(res)}`
  );
  assert.equal(res.status, 0, `every phantom killed on its retry: ${show(res)}`);
  const pr = res.json?.phantomRetry ?? [];
  assert.equal(pr.length, 2, `one phantomRetry entry per chunk: ${JSON.stringify(pr)}`);
  assert.deepEqual(
    pr.map((x) => x.pkg),
    [PKG, PKG],
    JSON.stringify(pr)
  );
  assert.deepEqual(
    pr.map((x) => [...new Set((x.mutate ?? []).map(fileOf))]),
    [[A], [B]],
    `each entry mutates only its chunk's file: ${JSON.stringify(pr)}`
  );
  assert.deepEqual(
    pr.map((x) => x.killed),
    [[`${repoPath(A)}:2`], [`${repoPath(B)}:2`]],
    `each entry names the phantom its retry killed: ${JSON.stringify(pr)}`
  );
});

test('AC-5/AC-7: the plain (non --pending) run of a split package keeps one sampling entry for the package, scored over the chunks’ tally', () => {
  // a.ts carries a risk axis (accountId) and is never sampled; b.ts has 300
  // plain lines, more than GATE_MUTATE_SAMPLE=400 draws (2 mutants per line).
  const { root } = splitRepo([
    { rel: A, lines: 3, axis: true },
    { rel: B, lines: 300, axis: false },
  ]);
  // The round opens on a premutate with a risk-axis survivor (exit 1); the
  // record is then dropped (the /hotfix shape, gate-mutate-reuse-speedup
  // AC-7.p, AC-10.h), so the round's own run below neither reuses nor carries
  // anything: a full run (`fullRun.reason` = "no-record") of the package.
  const env = {
    ...strykerEnv(root),
    HEAVY_SLOT_DIR: tmp('split-pins-slot-'),
    GATE_MUTATE_SAMPLE: '400',
    FAKE_PLAN: JSON.stringify({ by: { [keyOf([A, B])]: { mutants: { [A]: [survivor(1)] } } } }),
  };
  dirs.push(env.HEAVY_SLOT_DIR);
  const run = (args) => wf(root, args, env);
  const v = run(preValidation(run));
  assert.equal(v.status, 0, `stage validation: ${v.stderr}${v.stdout}`);
  const pre = run(['round', 'premutate']);
  assert.equal(pre.status, 1, `premutate holds the risk-axis survivor: ${pre.stderr}${pre.stdout}`);
  const st = run(['round', 'start', '--survivors', FIXTURE_WAIVER]);
  assert.equal(st.status, 0, `round start: ${st.stderr}${st.stdout}`);
  patchState(root, (s) => delete s.gate.premutate);

  const res = runSplit(root, { by: { [keyOf([A, B])]: OOM } }, { args: [], env: { GATE_MUTATE_SAMPLE: '400' } });
  assert.ok(res.json, `JSON out: ${show(res)}`);
  assert.equal(res.json.pending, undefined, 'the plain run, not --pending');
  assert.equal(res.json.reused, undefined, 'not the reused premutate');
  assert.equal(res.json.fullRun?.reason, 'no-record', `a full run, nothing carried: ${show(res)}`);
  assert.deepEqual(
    chunkRuns(res.calls).map((c) => c.files),
    [[A], [B]],
    `the package is split in {a}, {b}: ${show(res)}`
  );
  assert.deepEqual(statuses(res), [`${A}=ok`, `${B}=ok`], show(res));
  const bRanges = chunkRuns(res.calls)[1].ranges.filter((r) => fileOf(r) === B);
  assert.ok(bRanges.length > 0, `chunk {b} mutates sampled lines of b: ${show(res)}`);
  const s = (res.json.sampling ?? []).filter((x) => x.pkg === PKG);
  assert.equal(s.length, 1, `one sampling entry for ${PKG}: ${JSON.stringify(res.json.sampling)}`);
  // The fake kills one mutant per range: the score counts every mutant of
  // b's chunk (a.ts is a risk axis, out of the score).
  assert.equal(s[0].mutants, bRanges.length, JSON.stringify(s));
  assert.equal(s[0].killed, bRanges.length, JSON.stringify(s));
});

test('AC-5: when no chunk ran clean, no mutation.json is left on disk', () => {
  const bad = { raw: '{"files":{"src/' };
  const { root } = splitRepo([{ rel: A }, { rel: B }]);
  const res = runSplit(root, { by: { [keyOf([A, B])]: OOM, [keyOf([A])]: bad, [keyOf([B])]: bad } });
  assert.deepEqual(
    chunkRuns(res.calls).map((c) => c.files),
    [[A], [B]],
    show(res)
  );
  assert.equal(res.status, 2, show(res));
  assert.equal((res.json?.errors ?? []).filter((e) => /unreadable report/.test(e?.reason)).length, 2, show(res));
  assert.equal(
    existsSync(join(root, PKG, 'reports', 'mutation', 'mutation.json')),
    false,
    'no chunk report survives as the package report'
  );
});

test('AC-5: the merged mutation.json takes the union of files and every other field from the first chunk report', () => {
  const { root } = splitRepo([{ rel: A }, { rel: B }]);
  const res = runSplit(root, {
    by: {
      [keyOf([A, B])]: OOM,
      [keyOf([A])]: { raw: cleanReport([A], { thresholds: { high: 81, low: 61 }, projectRoot: 'first' }) },
      [keyOf([B])]: { raw: cleanReport([B], { thresholds: { high: 92, low: 72 }, projectRoot: 'second' }) },
    },
  });
  assert.equal(res.status, 0, show(res));
  const report = mutationJson(root);
  assert.ok(report, 'the package report is written');
  assert.deepEqual(Object.keys(report.files).sort(), [A, B], JSON.stringify(Object.keys(report.files)));
  assert.equal(report.projectRoot, 'first', 'fields beside files come from the first chunk report');
  assert.deepEqual(report.thresholds, { high: 81, low: 61 });
});

// ---------------------------------------------------------------------- AC-8

test('AC-8: a chunk that fails without the phrase has status "error", the next chunk still runs, exit 2', () => {
  const { root } = splitRepo([{ rel: A }, { rel: B }]);
  const res = runSplit(root, {
    by: {
      [keyOf([A, B])]: OOM,
      [keyOf([A])]: { exit: 1, stdout: 'Stryker failed: initial test run did not pass', noReport: true },
    },
  });
  assert.equal(res.status, 2, show(res));
  assert.deepEqual(statuses(res), [`${A}=error`, `${B}=ok`], show(res));
  assert.deepEqual(
    (res.json?.errors ?? []).map((e) => e?.reason),
    ['stryker exited 1'],
    show(res)
  );
});

// ---------------------------------------------------------------------- AC-1

test('AC-1: a run killed by a signal whose output says "ran out of memory" is out of memory — isOutOfMemory and the split', () => {
  assert.equal(gm.isOutOfMemory({ status: null, signal: 'SIGKILL', stdout: OOM_LINE, stderr: '' }), true, 'signal + phrase on stdout');
  assert.equal(gm.isOutOfMemory({ status: null, signal: 'SIGKILL', stdout: '', stderr: OOM_LINE }), true, 'signal + phrase on stderr');
  assert.equal(gm.isOutOfMemory({ status: null, signal: 'SIGKILL', stdout: '', stderr: '' }), false, 'signal without the phrase');

  // The whole run dies by SIGSEGV, not SIGKILL: since heavy-step-oom-auto-resume
  // AC-9 a SIGKILL (or 137) inside the slot is a memory kill and the slot exits
  // 76 before gate-mutate sees the result; any other signal (AC-9 k) still
  // reaches gate-mutate's own out-of-memory split.
  const { root } = splitRepo([{ rel: A }, { rel: B }]);
  const res = runSplit(root, { by: { [keyOf([A, B])]: { signal: 'SIGSEGV', stdout: OOM_LINE } } });
  assert.equal(firstRuns(res.calls).length, 3, `whole run + 2 chunks: ${show(res)}`);
  assert.deepEqual(
    chunkRuns(res.calls).map((c) => c.files),
    [[A], [B]],
    show(res)
  );
  assert.equal(res.status, 0, show(res));
  assert.equal(res.json?.split?.[0]?.reason, 'out-of-memory', show(res));
});

// ---------------------------------------------------------------------- AC-3

// Each form AC-3 lists, written alone in a changed test that names `./a`.
const FORMS = [
  ['import … from', "import { a_1 } from './a';\nit('x', () => a_1);"],
  ['export … from', "export { a_1 } from './a';\nit('x', () => 1);"],
  ["import '…'", "import './a';\nit('x', () => 1);"],
  ['import type', "import type { A } from './a';\nit('x', () => 1);"],
  ["import('…')", "it('x', async () => import('./a'));"],
  ["require('…')", "const a = require('./a');\nit('x', () => a);"],
  ["jest.mock('…')", "jest.mock('./a');\nit('x', () => 1);"],
  ["vi.mock('…')", "vi.mock('./a', () => ({}));\nit('x', () => 1);"],
];

// A package on disk with src/a.ts and src/b.ts (no sibling spec) and the
// changed test src/x.spec.ts.
function formsPkg(testText) {
  const root = mkdtempSync(join(tmpdir(), 'split-pins-forms-'));
  dirs.push(root);
  const put = (rel, text) => {
    const abs = join(root, PKG, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  };
  put(A, 'export const a_1 = 1;\n');
  put(B, 'export const b_1 = 1;\n');
  put('src/x.spec.ts', `${testText}\n`);
  return root;
}

for (const [form, text] of FORMS) {
  test(`AC-3: testsByFile follows ${form} — the changed test guards a.ts only`, () => {
    const root = formsPkg(text);
    const diff = [
      { path: repoPath(A), class: 'src', status: 'modified', ranges: [[1, 1]] },
      { path: repoPath(B), class: 'src', status: 'modified', ranges: [[1, 1]] },
      { path: repoPath('src/x.spec.ts'), class: 'test', status: 'modified', ranges: [[1, 1]] },
    ];
    const byFile = gm.testsByFile(root, PKG, diff, [`${A}:1-1`, `${B}:1-1`]);
    assert.deepEqual(byFile, { [A]: ['src/x.spec.ts'], [B]: [] }, JSON.stringify(byFile));
  });
}
