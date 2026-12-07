// Fix stryker-split-chunks — the `split` field of the JSON output (AC-8), the
// sources restored between chunks (AC-9) and the partition rule R-1.
//
// Runners over the approved rows (spec-rows/stryker-split-chunks.json). The
// rows name files `a.ts` / `a`; the fixtures put them under `server/src/`.
// The fake Stryker (gate-mutate-split-kit.mjs) picks its behaviour from the
// file set of each call's `--mutate`.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-split-output.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import * as gm from './gate-mutate.mjs';
import { write, read } from './test-kit.mjs';
import {
  PKG,
  OOM_LINE,
  src,
  repoPath,
  keyOf,
  body,
  splitRepo,
  runSplit,
  show,
  firstRuns,
  chunkRuns,
  instrumented,
  backupLeft,
  cleanupAll,
} from './gate-mutate-split-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
after(cleanupAll);

function fn(name) {
  assert.equal(typeof gm[name], 'function', `gate-mutate.mjs exports ${name}()`);
  return gm[name];
}

const names = (cell) =>
  String(cell)
    .split(/,|\s+and\s+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map(src)
    .sort();
const setsIn = (cell) => [...String(cell).matchAll(/\{([^}]*)\}/g)].map((m) => names(m[1]));
// The package behind a row that names a single chunk ("{c} without tests"): the
// split of AC-8.a, {a,b} and {c}.
const BACKDROP = [src('a'), src('b'), src('c')];
// Stryker's own output never reaches the JSON: the fake's OOM line carries
// this pid marker, which no path or reason has.
const RAW_MARK = /\[\d+\]/.exec(OOM_LINE)[0];

// ---------------------------------------------------------------------- AC-8

// "case" → { files, oom: [sets], noSpec: Set, overflow }.
function caseOf(cell) {
  const c = String(cell);
  const sets = [];
  const oom = [];
  const noSpec = new Set();
  for (const m of c.matchAll(/\{([^}]*)\}([^{]*)/g)) {
    const set = names(m[1]);
    sets.push(set);
    if (/^\s*overflows/.test(m[2])) oom.push(set);
    if (/^\s*without tests/.test(m[2])) for (const f of set) noSpec.add(f);
  }
  const overflow = !/no package overflowed/.test(c);
  assert.ok(sets.length || !overflow, `"case" understood: ${cell}`);
  let files = [...new Set(sets.flat())].sort();
  if (files.length < 2) files = [...new Set([...BACKDROP, ...files])].sort();
  return { files, oom, noSpec, overflow };
}

// A JSON-like literal of the rows (`{files:["a.ts"],status:"ok"}`) → value,
// with every file mapped to the fixture's path.
function literal(text) {
  const value = JSON.parse(text.replace(/([{,])\s*(\w+)\s*:/g, '$1"$2":'));
  const mapChunk = (ch) => ({ ...ch, ...(ch.files ? { files: ch.files.map(src) } : {}) });
  if (Array.isArray(value) && value[0]?.chunks) return value.map((p) => ({ ...p, chunks: p.chunks.map(mapChunk) }));
  if (Array.isArray(value)) return value.map(mapChunk);
  return mapChunk(value);
}
const pick = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj?.[k]]));

for (const row of specRows('stryker-split-chunks', 'AC-8')) {
  test(`AC-8.${row.ex}: ${row.case} — split ${row['expected: `split`']}`, () => {
    const k = caseOf(row.case);
    const { root } = splitRepo(k.files.map((rel) => ({ rel, spec: !k.noSpec.has(rel) })));
    const by = k.overflow ? { [keyOf(k.files)]: { oom: 'stdout' } } : {};
    for (const set of k.oom) by[keyOf(set)] = { oom: 'stdout' };
    const res = runSplit(root, { by });
    assert.ok(res.json, `JSON output: ${show(res)}`);
    assert.ok(!res.stdout.includes(RAW_MARK), 'no raw Stryker output in the JSON');

    const exp = row['expected: `split`'].trim();
    if (exp === 'absent') {
      assert.equal('split' in res.json, false, `no split field: ${JSON.stringify(res.json.split)}`);
      // The same package, overflowing, does carry it: the absence is the rule,
      // not a field that never exists.
      const control = runSplit(root, { by: { [keyOf(k.files)]: { oom: 'stdout' } } });
      assert.equal(control.json?.split?.length, 1, `the overflowing run reports split: ${show(control)}`);
      return;
    }
    const split = res.json.split;
    assert.ok(Array.isArray(split), `split present: ${show(res)}`);
    let m;
    if ((m = /^`(\[.*\])`$/.exec(exp))) {
      assert.deepEqual(split, literal(m[1]));
      return;
    }
    assert.equal(split.length, 1, `one split package: ${JSON.stringify(split)}`);
    assert.deepEqual(pick(split[0], ['pkg', 'reason']), { pkg: PKG, reason: 'out-of-memory' });
    const chunks = split[0].chunks ?? [];
    if ((m = /^chunks `(\[.*\])`$/.exec(exp))) {
      const want = literal(m[1]);
      assert.equal(chunks.length, want.length, `chunks: ${JSON.stringify(chunks)}`);
      want.forEach((w, i) => assert.deepEqual(pick(chunks[i], Object.keys(w)), w, `chunk ${i}`));
    } else if ((m = /^chunks: (.+)$/.exec(exp))) {
      const want = [...m[1].matchAll(/\{([^}]*)\} `([\w-]+)`/g)].map((x) => ({ files: names(x[1]), status: x[2] }));
      assert.ok(want.length, `"expected: split" understood: ${exp}`);
      assert.deepEqual(
        chunks.map((ch) => pick(ch, ['files', 'status'])),
        want
      );
    } else if ((m = /^chunk `(\{.*\})`$/.exec(exp))) {
      const want = literal(m[1]);
      assert.ok(
        chunks.some((ch) => JSON.stringify(pick(ch, Object.keys(want))) === JSON.stringify(want)),
        `a chunk ${JSON.stringify(want)}: ${JSON.stringify(chunks)}`
      );
    } else {
      assert.fail(`"expected: split" understood: ${exp}`);
    }
  });
}

// ---------------------------------------------------------------------- AC-9

for (const row of specRows('stryker-split-chunks', 'AC-9')) {
  test(`AC-9.${row.ex}: ${row.outcome} — sources ${row['expected: sources at the end']}, next chunk ${row['expected: next chunk']}`, () => {
    // The whole-package run that overflows leaves its targets instrumented in
    // both rows (an out-of-memory Stryker never undoes its in-place mutation):
    // every chunk must start from restored sources.
    const files = [src('a'), src('b')];
    const plan = { by: { [keyOf(files)]: { oom: 'stdout', instrument: true } } };
    const d = row.outcome.trim();
    const left = /^chunk \{(.+)\} overflows leaving (.+) instrumented$/.exec(d);
    if (d !== 'chunks ok') {
      assert.ok(left, `"outcome" understood: ${d}`);
      assert.deepEqual(names(left[2]), names(left[1]), 'the chunk leaves its own file instrumented');
      plan.by[keyOf(names(left[1]))] = { oom: 'stdout', instrument: true };
    }
    const { root, before } = splitRepo(files.map((rel) => ({ rel })));
    const res = runSplit(root, plan);

    const chunks = chunkRuns(res.calls);
    assert.ok(chunks.length >= 2, `the package was split: ${show(res)}`);
    const next = row['expected: next chunk'].trim();
    const over = /^runs on the restored (.+)$/.exec(next);
    assert.ok(next === 'runs' || over, `"next chunk" understood: ${next}`);
    for (const c of chunks) {
      assert.deepEqual(c.dirty, [], `chunk {${c.files}} starts on restored sources: ${show(res)}`);
    }
    if (over) {
      const restored = names(over[1]);
      assert.ok(
        chunks.slice(1).some((c) => !c.files.some((f) => restored.includes(f))),
        `a chunk after the overflow ran: ${show(res)}`
      );
    }

    assert.match(row['expected: sources at the end'], /^same as before$/, '"sources at the end" understood');
    for (const f of files) assert.equal(read(root, repoPath(f)), before[f], `${repoPath(f)} ends as before`);
    assert.deepEqual(instrumented(root), [], 'no stryMutAct_ left in the package');
    assert.equal(backupLeft(root), false, 'no .stryker-tmp/gate-backup.json left');
  });
}

// ----------------------------------------------------------------------- R-1

// Seeded generator (mulberry32): the same seed, the same cases.
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const SEED = 0x5711c3;
const byCodePoint = (x, y) => {
  const a = [...x].map((ch) => ch.codePointAt(0));
  const b = [...y].map((ch) => ch.codePointAt(0));
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
};

test('R-1 (splitInHalves): generated file lists split into two halves that partition them, in code-point order, the first with ⌈n/2⌉', () => {
  const splitInHalves = fn('splitInHalves');
  const rand = prng(SEED);
  // Code units and code points disagree past the BMP: U+1F600 sorts before
  // U+FB00 by UTF-16 unit, after it by code point.
  const alphabet = ['a', 'B', 'z', '0', '_', 'é', 'ﬀ', '\u{1F600}'];
  for (let i = 0; i < 200; i++) {
    const n = 1 + Math.floor(rand() * 9);
    const set = new Set();
    while (set.size < n) {
      const len = 1 + Math.floor(rand() * 3);
      set.add(`src/${Array.from({ length: len }, () => alphabet[Math.floor(rand() * alphabet.length)]).join('')}.ts`);
    }
    const files = [...set];
    const [first, second] = splitInHalves([...files]);
    const ordered = [...files].sort(byCodePoint);
    assert.equal(first.length, Math.ceil(n / 2), `case ${i}: ${JSON.stringify(files)}`);
    assert.deepEqual([...first, ...second], ordered, `case ${i}: halves in code-point order`);
  }
});

// The whole package overflows; each chunk overflows when a seeded hash of its
// file set says so (the fake's oomSeed / oomPct). A leaf is a chunk that did
// not overflow, or overflowed with one file (an error, never split again).
const POOL = ['A', 'b', 'c', 'D', 'e', 'f', 'g', 'h'].map(src);
const STATE = join('.claude', 'state', 'current.json');
function forgetChunkLimit(root) {
  const state = JSON.parse(read(root, STATE));
  if (state.gate && 'mutateChunks' in state.gate) {
    delete state.gate.mutateChunks;
    write(root, STATE, JSON.stringify(state, null, 2) + '\n');
  }
}

test('R-1: over generated file sets and overflows, the leaves partition the mutated files and every --mutate range goes to exactly the leaf of its file', () => {
  const rand = prng(SEED ^ 0x9e3779b9);
  const { root } = splitRepo(POOL.map((rel) => ({ rel })));
  for (let i = 0; i < 12; i++) {
    const n = 2 + Math.floor(rand() * 5);
    const chosen = [...POOL].sort(() => rand() - 0.5).slice(0, n).sort();
    for (const f of POOL) {
      write(root, repoPath(f), chosen.includes(f) ? body(f, { lines: 1 + Math.floor(rand() * 4) }) : 'export {};\n');
    }
    rmSync(join(root, PKG, 'reports'), { recursive: true, force: true });
    rmSync(join(root, PKG, '.stryker-tmp'), { recursive: true, force: true });
    // Each case starts with no remembered limit (gate-mutate-reuse-speedup
    // AC-15): a limit left by an earlier case would split the package
    // beforehand instead of exercising the out-of-memory halving.
    forgetChunkLimit(root);
    const plan = { by: { [keyOf(chosen)]: { oom: 'stdout' } }, oomSeed: Math.floor(rand() * 1e9), oomPct: 55 };
    const res = runSplit(root, plan);
    const ctx = `case ${i} ${JSON.stringify({ chosen, oomSeed: plan.oomSeed })}: ${show(res)}`;

    const whole = firstRuns(res.calls)[0];
    assert.deepEqual(whole?.files, chosen, `the whole run mutates the chosen files — ${ctx}`);
    const leaves = chunkRuns(res.calls).filter((c) => !(c.oom && c.files.length > 1));
    assert.deepEqual(
      leaves.flatMap((c) => c.files).sort(),
      chosen,
      `every file in exactly one leaf — ${ctx}`
    );
    assert.deepEqual(
      leaves.flatMap((c) => c.ranges).sort(),
      [...whole.ranges].sort(),
      `every range in exactly one leaf, none lost — ${ctx}`
    );
    for (const leaf of leaves) {
      for (const r of leaf.ranges) assert.ok(leaf.files.includes(r.slice(0, r.indexOf(':'))), `${r} in the leaf of its file — ${ctx}`);
    }
  }
});
