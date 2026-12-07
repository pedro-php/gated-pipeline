// Fix stryker-split-chunks — second set of pins for clauses the row runners
// and gate-mutate-split-pins.test.mjs leave open (gate round 2): the union of
// survivors and of the sample's tally across chunks when an earlier chunk is
// the one that counts (AC-5, AC-7), the merged report reaching the `--pending`
// scoring and the incremental carry (AC-5, AC-7), a chunk whose phantom retry
// failed bringing no file to mutation.json (AC-5), a test counted once per
// chunk (AC-8), and each resolution AC-3 lists (extensions, `.js` read as
// `.tsx`, the exact path).
//
// The fake Stryker (gate-mutate-split-kit.mjs) picks its behaviour from the
// file set of each call's `--mutate`; fixture sources live under `server/src/`.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-split-pins2.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as gm from './gate-mutate.mjs';
import { wf, write, strykerEnv, preValidation } from './test-kit.mjs';
import { tmp } from './heavy-kit.mjs';
import {
  PKG,
  src,
  repoPath,
  keyOf,
  splitRepo,
  runSplit,
  show,
  firstRuns,
  chunkRuns,
  mutationJson,
  ghost,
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
const C = src('c');
const OOM = { oom: 'stdout' };
const statuses = (res) => (res.json?.split?.[0]?.chunks ?? []).map((c) => `${c.files.join('+')}=${c.status}`);
const samplingOf = (res) => (res.json?.sampling ?? []).filter((x) => x.pkg === PKG);

// ---------------------------------------------------------------------- AC-5

test('AC-5: survivors are the union of the chunks — a risk-axis survivor of chunk {a,b} stands after a clean chunk {c}', () => {
  const { root } = splitRepo([{ rel: A }, { rel: B }, { rel: C }]);
  const res = runSplit(root, { by: { [keyOf([A, B, C])]: OOM, [keyOf([A, B])]: { mutants: { [A]: [survivor(1)] } } } });
  assert.deepEqual(
    chunkRuns(res.calls).map((c) => c.files),
    [[A, B], [C]],
    `the package is split in {a,b}, {c}: ${show(res)}`
  );
  assert.deepEqual(
    (res.json?.survivors ?? []).map((s) => s.path),
    [repoPath(A)],
    `the survivor of the first chunk is kept: ${show(res)}`
  );
  assert.equal(res.status, 1, `a risk-axis survivor fails the run: ${show(res)}`);
});

test('AC-5: a chunk whose phantom retry failed is an error and brings no file to mutation.json', () => {
  const g = ghost(2);
  const { root } = splitRepo([{ rel: A }, { rel: B }]);
  const res = runSplit(root, {
    by: { [keyOf([A, B])]: OOM, [keyOf([A])]: { mutants: { [A]: [g] } } },
    retry: { [keyOf([A])]: { exit: 1, stdout: 'Child process [7] ran out of memory', noReport: true } },
  });
  assert.equal(res.status, 2, show(res));
  assert.deepEqual(statuses(res), [`${A}=error`, `${B}=ok`], show(res));
  assert.deepEqual(Object.keys(mutationJson(root)?.files ?? {}).sort(), [B], 'files of mutation.json: only the clean chunk');
});

// --------------------------------------------------------------- AC-5 / AC-7

test('AC-5/AC-7: the plain run scores the sample over every chunk tally — an earlier chunk without risk axis before a risk-axis last chunk', () => {
  // a.ts and b.ts: 300 plain lines each, more than GATE_MUTATE_SAMPLE=400
  // draws (2 mutants a line). c.ts carries a risk axis (accountId): its mutants
  // never enter the score, so only chunk {a,b}'s tally can make the entry.
  const { root } = splitRepo([
    { rel: A, lines: 300, axis: false },
    { rel: B, lines: 300, axis: false },
    { rel: C, lines: 3, axis: true },
  ]);
  // No premutate is recorded, so the plain run has nothing to reuse or carry
  // (AC-7.p, AC-10.h): it runs Stryker over the whole package.
  const env = { ...strykerEnv(root), HEAVY_SLOT_DIR: tmp('split-pins2-slot-'), FAKE_PLAN: JSON.stringify({}) };
  dirs.push(env.HEAVY_SLOT_DIR);
  const run = (args) => wf(root, args, env);
  const v = run(preValidation(run));
  assert.equal(v.status, 0, `stage validation: ${v.stderr}${v.stdout}`);
  const st = run(['round', 'start']);
  assert.equal(st.status, 0, `round start: ${st.stderr}${st.stdout}`);

  const res = runSplit(root, { by: { [keyOf([A, B, C])]: OOM } }, { args: [], env: { GATE_MUTATE_SAMPLE: '400' } });
  assert.ok(res.json, `JSON out: ${show(res)}`);
  assert.equal(res.json.pending, undefined, 'the plain run, not --pending');
  assert.equal(res.json.reused, undefined, 'not the reused premutate');
  const chunks = chunkRuns(res.calls);
  assert.deepEqual(
    chunks.map((c) => c.files),
    [[A, B], [C]],
    `the package is split in {a,b}, {c}: ${show(res)}`
  );
  assert.ok(chunks[0].ranges.length > 0, `chunk {a,b} mutates sampled lines: ${show(res)}`);
  const s = samplingOf(res);
  assert.equal(s.length, 1, `one sampling entry for ${PKG}: ${JSON.stringify(res.json.sampling)}`);
  // The fake kills one mutant per range: the score counts every mutant of
  // chunk {a,b} (c.ts is a risk axis, out of the score).
  assert.equal(s[0].mutants, chunks[0].ranges.length, JSON.stringify(s));
  assert.equal(s[0].killed, chunks[0].ranges.length, JSON.stringify(s));
});

test('AC-5/AC-7: a split --pending run scores the sample over the merged report — one entry, every chunk counted', () => {
  const { root } = splitRepo([
    { rel: A, lines: 300, axis: false },
    { rel: B, lines: 300, axis: false },
  ]);
  const res = runSplit(root, { by: { [keyOf([A, B])]: OOM } }, { env: { GATE_MUTATE_SAMPLE: '400' } });
  assert.equal(res.json?.pending, true, show(res));
  assert.equal(res.status, 0, show(res));
  const chunks = chunkRuns(res.calls);
  assert.deepEqual(
    chunks.map((c) => c.files),
    [[A], [B]],
    `the package is split in {a}, {b}: ${show(res)}`
  );
  const s = samplingOf(res);
  assert.equal(s.length, 1, `one sampling entry for ${PKG}: ${JSON.stringify(res.json?.sampling)}`);
  // One Killed mutant per range, both chunks in the merged report.
  const total = chunks[0].ranges.length + chunks[1].ranges.length;
  assert.equal(s[0].mutants, total, JSON.stringify(s));
  assert.equal(s[0].killed, total, JSON.stringify(s));
});

test('AC-5: an incremental --pending that splits merges the carried file into mutation.json beside the chunks', () => {
  const { root } = splitRepo([
    { rel: A, axis: false },
    { rel: B, axis: false },
    { rel: C, axis: false },
  ]);
  // The record: a clean premutate of a, b and c (no overflow).
  const env = { ...strykerEnv(root), HEAVY_SLOT_DIR: tmp('split-pins2-slot-'), FAKE_PLAN: JSON.stringify({}) };
  dirs.push(env.HEAVY_SLOT_DIR);
  const pre = wf(root, ['round', 'premutate'], env);
  assert.equal(pre.status, 0, `fixture: the recorded premutate is clean: ${pre.stderr}${pre.stdout}`);
  assert.deepEqual(
    Object.keys(mutationJson(root)?.files ?? {}).sort(),
    [A, B, C],
    'fixture: the recorded report covers a, b and c'
  );
  // Only b.ts and c.ts change since the record: a.ts is carried.
  for (const rel of [B, C]) {
    const id = rel.slice(rel.lastIndexOf('/') + 1, -3);
    write(root, repoPath(rel), [1, 2, 3].map((n) => `export const ${id}_${n} = ${n} * 2;`).join('\n') + '\n');
  }
  const res = runSplit(root, { by: { [keyOf([B, C])]: OOM } });
  assert.equal(res.json?.pending, true, show(res));
  assert.ok(res.json?.incremental, `the run is incremental: ${JSON.stringify(res.json?.fullRun ?? null)} ${show(res)}`);
  assert.deepEqual(firstRuns(res.calls)[0]?.files, [B, C], `the whole run remutates b and c only: ${show(res)}`);
  assert.deepEqual(
    chunkRuns(res.calls).map((c) => c.files),
    [[B], [C]],
    `the remutated files are split in {b}, {c}: ${show(res)}`
  );
  assert.equal(res.status, 0, show(res));
  const files = mutationJson(root)?.files ?? {};
  assert.deepEqual(Object.keys(files).sort(), [A, B, C], 'files of mutation.json: the carried a.ts beside the chunks');
  assert.ok((files[A]?.mutants ?? []).length > 0, `the carried a.ts keeps its mutants: ${JSON.stringify(files[A] ?? null)}`);
});

// ---------------------------------------------------------------------- AC-8

test('AC-8: a changed test that guards two files of one chunk counts once in the chunk tests', () => {
  const x = repoPath('src/x.spec.ts');
  const { root } = splitRepo([{ rel: A }, { rel: B }, { rel: C }], {
    base: { [x]: "it('x', () => 1);\n" },
    change: { [x]: "import * as m0 from './a';\nimport * as m1 from './b';\nit('x', () => 1);\n" },
  });
  const res = runSplit(root, { by: { [keyOf([A, B, C])]: OOM } });
  const chunks = chunkRuns(res.calls);
  assert.deepEqual(
    chunks.map((c) => c.files),
    [[A, B], [C]],
    `the package is split in {a,b}, {c}: ${show(res)}`
  );
  assert.deepEqual(chunks[0].tests, ['src/a.spec.ts', 'src/b.spec.ts', 'src/x.spec.ts'], show(res));
  assert.equal(res.json?.split?.[0]?.chunks?.[0]?.tests, 3, show(res));
});

// ---------------------------------------------------------------------- AC-3

// A package on disk holding `files` (package-relative path → text).
function pkgWith(files) {
  const root = mkdtempSync(join(tmpdir(), 'split-pins2-res-'));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    const abs = join(root, PKG, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  }
  return root;
}

// Each resolution AC-3 lists, alone: the mutated module and the line of the
// changed test that names it.
const RESOLUTIONS = [
  ['.tsx', 'src/m.tsx', "import './m';"],
  ['.jsx', 'src/m.jsx', "import './m';"],
  ['.js', 'src/m.js', "import './m';"],
  ['.mjs', 'src/m.mjs', "import './m';"],
  ['.cjs', 'src/m.cjs', "require('./m');"],
  ['`.js` read as `.tsx`', 'src/m.tsx', "import './m.js';"],
  ['the exact path', 'src/m.ts', "import './m.ts';"],
];

for (const [name, mod, line] of RESOLUTIONS) {
  test(`AC-3: testsByFile resolves ${name} — the changed test guards ${mod}`, () => {
    const root = pkgWith({ [mod]: 'export const m = 1;\n', 'src/x.spec.ts': `${line}\nit('x', () => 1);\n` });
    const diff = [
      { path: repoPath(mod), class: 'src', status: 'modified', ranges: [[1, 1]] },
      { path: repoPath('src/x.spec.ts'), class: 'test', status: 'modified', ranges: [[1, 1]] },
    ];
    const byFile = gm.testsByFile(root, PKG, diff, [`${mod}:1-1`]);
    assert.deepEqual(byFile, { [mod]: ['src/x.spec.ts'] }, JSON.stringify(byFile));
  });
}
