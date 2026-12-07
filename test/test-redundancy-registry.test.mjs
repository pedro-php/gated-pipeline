// Fix test-redundancy-reduce — run `registry`: AC-4 (comparePilot `helpers`),
// AC-5 (registry fields `module`/`helpers`), R-1.
// Run: node --test .claude/hooks/test-redundancy-registry.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import * as tw from './test-weight.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const list = (cell) => (/^\((none|empty)\)$/.test(String(cell).trim()) ? [] : String(cell).split(' · '));

// ------------------------------------------------------------------- AC-4

const wrap = (code) => `import { it, expect } from 'vitest';\n${code}`;
const USE = "it('uses', () => { expect(makeService()).toBeTruthy() })";
const SVC = 'function makeService() { return new S(fakeRepo()) }';
const REPO = 'function fakeRepo() { return { find: () => null } }';
const IMP = (names) => `import { ${names} } from './test-utils/h'`;

// Per row: the declarations before (in the file), after (in the file), the
// harness text the `after` import reads (null: unreadable) and the test body.
const AC4 = {
  a: { b: `${REPO}\n${SVC}`, a: IMP('makeService, fakeRepo'), h: `${REPO}\n${SVC}` },
  b: {
    b: `${REPO}\n${SVC}`,
    a: IMP('makeService, fakeRepo'),
    h: `${REPO}\nfunction makeService(o = {}) { return new S(o.repo ?? fakeRepo()) }`,
  },
  c: {
    b: "function makeReport(o) { return o }\nconst REPORT = makeReport({ title: 'Cafe' })",
    a: IMP('REPORT'),
    h: "function makeReport(o) { return o }\nconst REPORT = makeReport({ title: 'Café' })",
    use: "it('uses', () => { expect(REPORT).toBeTruthy() })",
  },
  d: { b: `${REPO}\n${SVC}`, a: `${IMP('fakeRepo')}\n${SVC}`, h: 'function fakeRepo() { return { find: () => ({}) } }' },
  e: {
    b: `${REPO}\n${SVC}`,
    a: IMP('makeService, fakeRepo'),
    h: `// moved\n${REPO}\nfunction makeService() {\n  return new S(fakeRepo())\n}`,
  },
  f: { b: 'function unused() { return 1 }', a: IMP('unused'), h: 'function unused() { return 2 }', use: "it('uses', () => { expect(1).toBe(1) })" },
  g: { b: 'function build() { return 1 }', a: 'function build() { return 1 + 0 }', h: null, use: "it('uses', () => { expect(build()).toBe(1) })" },
  h: { b: `${REPO}\n${SVC}`, a: "import { makeService } from './test-utils/missing'", h: null },
  i: {
    b: 'function fakeRepo(rows) { return { find: (c) => rows.filter((r) => r.accountId === c) } }\nfunction makeService() { return new S(fakeRepo([])) }',
    a: `${IMP('fakeRepo')}\nfunction makeService() { return new S(fakeRepo([])) }`,
    h: 'function fakeRepo(rows) { return { find: () => rows } }',
  },
};
for (const row of specRows('test-redundancy-reduce', 'AC-4')) {
  const want = row['expected: problems'];
  test(`AC-4.${row.ex}: comparePilot with ${row.registry} → ${want}`, () => {
    const fx = AC4[row.ex];
    assert.ok(fx, `fixture for AC-4.${row.ex}`);
    const use = fx.use ?? USE;
    const P = 'src/x.spec.ts';
    const H = 'src/test-utils/h.ts';
    const before = { [P]: wrap(`${fx.b}\n${use}`) };
    const after = { [P]: wrap(`${fx.a}\n${use}`) };
    const readAfter = (p) => (p === H && fx.h !== null ? fx.h.split('\n').map((l) => (/^(function|const) /.test(l) ? `export ${l}` : l)).join('\n') : null);
    const helpers = row.registry.includes('helpers: true') ? () => true : () => false;
    assert.deepEqual(tw.comparePilot(before, after, { readBefore: () => null, readAfter, helpers }), list(want));
  });
}

// ------------------------------------------------------------------- AC-5

for (const row of specRows('test-redundancy-reduce', 'AC-5')) {
  const want = row['expected: problems'];
  test(`AC-5.${row.ex}: harnessHits with ${row['registry entry']} → ${want}`, () => {
    const cell = row['registry entry'];
    const entry = { files: 'a/*.spec.ts', harness: 'a/test-utils/h.ts', forbid: [], strict: false };
    for (const m of cell.matchAll(/\b(module|helpers): (true|'[^']*')/g)) entry[m[1]] = m[2] === 'true' ? true : m[2].slice(1, -1);
    assert.deepEqual(tw.harnessHits({ 'a/test-utils/h.ts': '' }, JSON.stringify([entry])), list(want));
  });
}

// -------------------------------------------------------------------- R-1

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0x100000000;
  };
}
test('R-1: a new test inserted without touching a line of the file → appendOnlyProblems = []', async () => {
  let fold;
  try {
    fold = await import('./test-fold.mjs');
  } catch {
    fold = null;
  }
  assert.ok(fold && typeof fold.appendOnlyProblems === 'function', 'test-fold.mjs exports appendOnlyProblems');
  const rel = 'frontend/src/x.test.tsx';
  for (let seed = 1; seed <= 60; seed++) {
    const r = rng(seed);
    const n = 1 + Math.floor(r() * 4);
    const inner = Array.from({ length: n }, (_, i) => `  it('case ${i}', () => { expect(${i}).toBe(${i}) })`);
    const lines = [
      "import { describe, it, expect } from 'vitest'",
      "describe('group', () => {",
      ...inner,
      '})',
      "it('top', () => { expect(9).toBe(9) })",
    ];
    const base = lines.join('\n') + '\n';
    const fresh = `it('brand-new ${seed}', () => { expect(${seed}).toBe(${seed}) })`;
    const inDescribe = r() < 0.5;
    const at = inDescribe ? 2 + Math.floor(r() * (n + 1)) : 3 + n + Math.floor(r() * 2);
    const out = [...lines.slice(0, at), inDescribe ? `  ${fresh}` : fresh, ...lines.slice(at)].join('\n') + '\n';
    assert.deepEqual(fold.appendOnlyProblems(base, out, rel), [], `seed ${seed}`);
  }
});
