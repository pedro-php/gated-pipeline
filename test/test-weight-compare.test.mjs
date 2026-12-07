// Fix test-weight-reduce — comparePilot (AC-4) over the approved rows, and the
// rules R-1..R-3 over sets of test files built by a seeded generator (the hook
// suite has no fast-check: every run explores the same cases, and a failure
// names a reproducible seed).
// Run: node --test .claude/hooks/test-weight-compare.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import { comparePilot } from './test-weight.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const list = (cell) => (/^\((none|empty)\)$/.test(String(cell).trim()) ? [] : String(cell).split(' · '));

// ------------------------------------------------------------------- AC-4

for (const row of specRows('test-weight-reduce', 'AC-4')) {
  const want = row['expected: problems'];
  test(`AC-4.${row.ex}: comparePilot(before, after) → ${want}`, () => {
    const before = JSON.parse(row.before);
    const after = JSON.parse(row.after);
    // comparePilot returns its problems sorted; the row lists them in the
    // order its old (Portuguese) messages sorted in, so compare sorted.
    assert.deepEqual(comparePilot(before, after), list(want).sort());
  });
}

// ------------------------------------------------------------------ rules

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0x100000000;
  };
}
const pick = (r, xs) => xs[Math.floor(r() * xs.length)];
const int = (r, lo, hi) => lo + Math.floor(r() * (hi - lo + 1));

const WORDS = ['sums', 'lists', 'opens', 'closes', 'sends', 'shows the badge', 'refuses', 'accepts', 'counts', 'saves'];
const MODS = ['it', 'test'];

// One shared context: the same mock surface, top-level hook and literal
// fixture in every file of a generated set.
function context(r) {
  const mocks = [
    "vi.mock('./api', () => ({ getMe: vi.fn(), listX: vi.fn() }))",
    "vi.mock('./api', async (importOriginal) => ({ ...(await importOriginal()), getMe: vi.fn() }))",
    "vi.mock('../ui/alerts', () => ({ confirmAction: vi.fn().mockResolvedValue(true), notifyError: vi.fn() }))",
  ];
  const hooks = ['beforeEach(() => { vi.clearAllMocks() })', 'beforeEach(() => { vi.useFakeTimers() })', ''];
  const fixtures = ["const ACCOUNT = 'c1'", 'const ACCOUNT = { id: 1, name: "a" }', 'const ACCOUNT = [1, 2, 3]'];
  return { mock: pick(r, mocks), hook: pick(r, hooks), fixture: pick(r, fixtures) };
}

// A test: modifier, title, body. Bodies use the fixture or a plain value.
function genTest(r) {
  const mod = pick(r, MODS);
  const title = `${pick(r, WORDS)} ${int(r, 1, 9)}`;
  const body = pick(r, [
    `{ expect(${int(r, 0, 9)}).toBe(${int(r, 0, 9)}) }`,
    '{ expect(ACCOUNT).toBeTruthy() }',
    `{ const x = ${int(r, 0, 99)}; expect(x).toBeGreaterThan(-1) }`,
  ]);
  return { mod, title, body, key: `${mod}:'${title}'` };
}

// The text of one file: preamble (imports, then the context) and its tests.
function fileText(ctx, tests, imports) {
  return [...imports, ctx.mock, ctx.fixture, ctx.hook, '', ...tests.map((t) => `${t.mod}('${t.title}', () => ${t.body})`), ''].join('\n');
}

const IMPORTS = [
  "import { render } from '@testing-library/react'",
  "import { describe, it, expect, vi, beforeEach } from 'vitest'",
  "import { screen } from '@testing-library/react'",
];

// A generated set: 1..4 files, each with 1..5 tests, all in one context.
function genSet(r) {
  const ctx = context(r);
  const files = [];
  const n = int(r, 1, 4);
  for (let i = 0; i < n; i++) {
    const tests = Array.from({ length: int(r, 1, 5) }, () => genTest(r));
    files.push({ name: `G${i}.test.tsx`, tests });
  }
  return { ctx, files };
}
const asMap = (ctx, files, imports = IMPORTS) => Object.fromEntries(files.map((f) => [f.name, fileText(ctx, f.tests, imports)]));

test('R-1: comparePilot(X, X) is empty for every generated set X', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const r = rng(seed * 2654435761);
    const { ctx, files } = genSet(r);
    const X = asMap(ctx, files);
    assert.deepEqual(comparePilot(X, X), [], `seed ${seed}`);
  }
});

test('R-2: moving whole tests between files of the same context and rewriting non-fixture preamble lines is no problem', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const r = rng(seed * 40503);
    const { ctx, files } = genSet(r);
    const X = asMap(ctx, files);
    // Y: every test lands in a random file of 1..4 files (names may be new),
    // with the imports reordered and a comment line added.
    const all = files.flatMap((f) => f.tests);
    const m = int(r, 1, 4);
    const buckets = Array.from({ length: m }, (_, i) => ({ name: `H${i}.test.tsx`, tests: [] }));
    for (const t of all) pick(r, buckets).tests.push(t);
    const imports = ['// moved by the refactor', ...[...IMPORTS].sort(() => r() - 0.5)];
    const Y = asMap(ctx, buckets.filter((b) => b.tests.length), imports);
    assert.deepEqual(comparePilot(X, Y), [], `seed ${seed}: ${JSON.stringify(Y)}`);
  }
});

test('R-3: removing any test t from X reports lost: <key of t>', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const r = rng(seed * 69069);
    const { ctx, files } = genSet(r);
    const X = asMap(ctx, files);
    const fi = int(r, 0, files.length - 1);
    const ti = int(r, 0, files[fi].tests.length - 1);
    const removed = files[fi].tests[ti];
    const without = files.map((f, i) => (i === fi ? { ...f, tests: f.tests.filter((_, j) => j !== ti) } : f));
    const Y = asMap(ctx, without);
    const problems = comparePilot(X, Y);
    assert.ok(problems.includes(`lost: ${removed.key}`), `seed ${seed}: ${JSON.stringify(problems)} has lost: ${removed.key}`);
  }
});
