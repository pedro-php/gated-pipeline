// Shared helpers of the gate-mutate-reuse-t5-*.test.mjs files (item
// gate-mutate-reuse-speedup, run t5: AC-13, AC-14, AC-15, R-2). It holds no
// test of its own; it is named *.test.mjs only so the helpers sit with the tests.
// Imports of the new behaviour are dynamic: an absent export is an assertion
// failure, never an import error.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import * as gm from './gate-mutate.mjs';
import { SAMPLE_FILE } from './gate-mutate.mjs';
import { wf } from './test-kit.mjs';
import { tmp, childEnv } from './heavy-kit.mjs';
import { PKG, SPLIT_STRYKER, src, repoPath, splitRepo, runSplit } from './gate-mutate-split-kit.mjs';

export { PKG, src, repoPath, splitRepo, runSplit, gm };
export const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
export const SLUG = 'gate-mutate-reuse-speedup';
export const STATE = '.claude/state/current.json';

export function fn(name) {
  assert.equal(typeof gm[name], 'function', `gate-mutate.mjs exports ${name}()`);
  return gm[name];
}

// ----------------------------------------------------------- state helpers
export const stateOf = (root) => JSON.parse(readFileSync(join(root, STATE), 'utf8'));
export const memoryOf = (root) => stateOf(root)?.gate?.mutateChunks;
export function patchState(root, patch) {
  const st = stateOf(root);
  st.gate = { ...(st.gate ?? {}), ...patch };
  writeFileSync(join(root, STATE), JSON.stringify(st, null, 2) + '\n');
}
export const seedMemory = (root, memory) => patchState(root, { mutateChunks: memory });

// A fake Stryker = the split fake, plus one prelude: while it runs it patches
// the item state with FAKE_STATE_PATCH ({ gate: {...} } merged into `gate`) —
// "another process writes the state while gate-mutate runs".
export const PATCHING_STRYKER =
  [
    "import { readFileSync as rf, writeFileSync as wf2, existsSync as ex } from 'node:fs';",
    "import { join as j } from 'node:path';",
    'if (process.env.FAKE_STATE_PATCH && process.env.FAKE_STATE_FILE && ex(process.env.FAKE_STATE_FILE)) {',
    "  const st = JSON.parse(rf(process.env.FAKE_STATE_FILE, 'utf8'));",
    '  const patch = JSON.parse(process.env.FAKE_STATE_PATCH);',
    '  st.gate = { ...(st.gate || {}), ...(patch.gate || {}) };',
    "  wf2(process.env.FAKE_STATE_FILE, JSON.stringify(st, null, 2) + '\\n');",
    '}',
  ].join('\n') +
  '\n' +
  SPLIT_STRYKER;

// ------------------------------------------------------------- cell parsing
export const clean = (cell) => String(cell).replace(/`/g, '').trim();
// "`a.ts`, `b.ts`" → ['a', 'b'] (the names a row writes with a `.ts` suffix)
export const namesIn = (text) => [...String(text).matchAll(/`(\w+)\.ts`/g)].map((m) => m[1]);
// Every `{…}` set of a cell, as sorted package-relative paths.
export const setsIn = (cell) =>
  [...String(cell).matchAll(/\{([^}]*)\}/g)].map((m) =>
    m[1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map(src)
      .sort()
  );

// ----------------------------------------------------------- fixtures (AC-14/15)
const pad = (n) => String(n).padStart(3, '0');
// `files`: { a: 30, b: 30 } — the number of tests that guard each file, the
// shared ones included; `shared`: how many of those tests are common to every
// file of `files` (changed test files importing all of them). Each file gets
// `count - shared` sibling specs of its own, so `files: { a: 30, b: 30 },
// shared: 30` is a union of 30, and `shared: 0` keeps the files disjoint.
// `socket`: the same for a second package, in `socket/src`.
export function memFixture({ files, shared = 0, lines = 3, axis = true, socket = null }) {
  const base = {};
  const change = {};
  const list = [];
  for (const [name, count] of Object.entries(files)) {
    assert.ok(shared <= count, `memFixture: ${name} has ${count} tests, fewer than the ${shared} shared`);
    list.push({ rel: src(name), lines, axis, spec: false });
    for (let i = 1; i <= count - shared; i++) base[`${PKG}/src/${name}.t${pad(i)}.spec.ts`] = "it('t', () => {});\n";
  }
  for (let i = 1; i <= shared; i++) {
    change[`${PKG}/src/shared${pad(i)}.spec.ts`] = Object.keys(files).map((n) => `import './${n}';`).join('\n') + "\nit('s', () => {});\n";
  }
  if (socket) {
    for (const [name, count] of Object.entries(socket.files)) {
      base[`socket/src/${name}.ts`] = 'export {};\n';
      change[`socket/src/${name}.ts`] = Array.from({ length: 3 }, (_, i) => `export const ${name}_${i + 1} = ${i + 1} + 1;${i === 0 ? ' // accountId' : ''}`).join('\n') + '\n';
      for (let i = 1; i <= count; i++) base[`socket/src/${name}.t${pad(i)}.spec.ts`] = "it('t', () => {});\n";
    }
  }
  return splitRepo(list, { base, change });
}

export function stateEnv(root, extra = {}) {
  return { FAKE_STATE_FILE: join(root, STATE), ...extra };
}

// The env `wf.mjs` needs to run gate-mutate with the fake Stryker over a
// throwaway heavy queue.
export function wfEnv(root, plan = {}, extra = {}) {
  const dir = tmp('t5-slot-');
  return childEnv({
    HEAVY_SLOT_DIR: dir,
    GATE_MUTATE_SAMPLE: undefined,
    CLAUDE_CODE_SESSION_ID: 's-1',
    CLAUDE_CODE_CHILD_SESSION: '',
    GATE_STRYKER_CMD: join(root, 'fake-stryker.mjs'),
    FAKE_LOG: join(root, 'fake.log'),
    FAKE_PLAN: JSON.stringify(plan),
    ...extra,
  });
}

// Both files (`a`, `b`) run out of memory as a whole, and each of the two
// halves is fine: the packages' first overflow, memory = the halves' tests.
export const OOM_WHOLE = (names) => ({ by: { [names.map(src).sort().join(',')]: { oom: 'stdout' } } });

// `wf.mjs round premutate` over the item, with the fake: a real execution of
// gate-mutate that writes (or not) `gate.mutateChunks`.
export function premutate(root, plan, extra = {}) {
  const m = wf(root, ['model', 'preflight', 'fixture-model']);
  assert.equal(m.status, 0, `model preflight: ${m.stderr}`);
  const r = wf(root, ['round', 'premutate'], wfEnv(root, plan, extra));
  assert.ok(r.status === 0 || r.status === 1, `round premutate exit ${r.status}: ${r.stderr}${r.stdout}`);
  return r;
}

// The sampled run + `--target` over lines outside the draw (AC-14 j..n). 800
// changed lines per file: more than half of mutateSample, so a draw is made.
export function targetFiles(files) {
  return { files, lines: 800, axis: false };
}
export function leftLines(root, names, count = 1) {
  const saved = JSON.parse(readFileSync(join(root, PKG, SAMPLE_FILE), 'utf8'));
  const drawn = new Set(saved.lines);
  const out = [];
  for (const name of names) {
    let got = 0;
    for (let n = 1; n <= 800 && got < count; n++) {
      if (!drawn.has(`src/${name}.ts:${n}`) && !drawn.has(`${PKG}/src/${name}.ts:${n}`)) {
        out.push(`${PKG}/src/${name}.ts:${n}`);
        got++;
      }
    }
  }
  return out;
}
export function predictionFile(entries) {
  const dir = tmp('t5-pred-');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'prediction.txt');
  writeFileSync(file, entries.join('\n') + '\n');
  return file;
}

// The `split` entries of a value that may be an object or a list.
export const entriesOf = (v) => (Array.isArray(v) ? v : v ? [v] : []);
export const existsAt = (root, rel) => existsSync(join(root, rel));
