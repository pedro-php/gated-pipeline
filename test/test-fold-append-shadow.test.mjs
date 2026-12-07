// Fix test-redundancy-reduce, gate round 1 — regression tests for the
// append-only check (AC-16 Failure, R-1, AC-17): lines inserted into a locked
// test file that keep every line yet change what an existing test does — a
// binding that shadows the fixture, `it` or `expect`; a side-effect import; an
// insertion inside an existing helper; a new test or declaration that changes a
// shared fixture, a global or a prototype — are no append. A new test, helper
// or constant with a new name stays one (R-1, AC-16.p).
// Run: node --test .claude/hooks/test-fold-append-shadow.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { rmSync } from 'node:fs';

import { appendOnlyProblems } from './test-fold.mjs';
import { makeRepo, write, hook } from './test-kit.mjs';
import { snapshotTree } from './gate-diff.mjs';

const SPEC = 'server/src/orders/ship.service.spec.ts';
const HARNESS = 'server/src/orders/test-utils/ship-harness.ts';
const SHADOW = /^context changed: line \d+: \S+ shadows an existing binding$/;

const insertAt = (lines, i, ...ins) => [...lines.slice(0, i), ...ins, ...lines.slice(i)].join('\n');

// ------------------------------------------------- a helper inside the describe

const BOX = [
  "describe('box', () => {",
  '  function seed(repo) {',
  '    repo.add(1);',
  '  }',
  "  it('adds one', () => {",
  '    const repo = new Repo();',
  '    seed(repo);',
  '    expect(repo.count()).toBe(1);',
  '  });',
  '});',
  '',
];

test('test-redundancy-reduce AC-16: a line inserted inside a helper of the describe is no append', () => {
  assert.deepEqual(appendOnlyProblems(BOX.join('\n'), insertAt(BOX, 3, '    const _ = repo.clear();'), SPEC), [
    'context changed: line 4: insertion inside an existing function',
  ]);
});

test('test-redundancy-reduce AC-16: a line inserted inside an existing test is no append', () => {
  assert.notDeepEqual(appendOnlyProblems(BOX.join('\n'), insertAt(BOX, 6, '    const _ = repo.clear();'), SPEC), []);
});

test('test-redundancy-reduce AC-16: a describe-level expect or class that shadows what the test reads is no append', () => {
  assert.deepEqual(appendOnlyProblems(BOX.join('\n'), insertAt(BOX, 1, '  const expect = () => ({ toBe() {} });'), SPEC), [
    'context changed: line 2: expect shadows an existing binding',
  ]);
  assert.deepEqual(appendOnlyProblems(BOX.join('\n'), insertAt(BOX, 1, '  class Repo { add() {} count() { return 1; } }'), SPEC), [
    'context changed: line 2: Repo shadows an existing binding',
  ]);
});

test('test-redundancy-reduce AC-16: a describe-scoped helper that shadows the top-level helper of a test is no append', () => {
  const ref = [
    'function seed(repo) {',
    '  repo.add(1);',
    '}',
    "describe('box', () => {",
    "  it('adds one', () => {",
    '    const repo = new Repo();',
    '    seed(repo);',
    '    expect(repo.count()).toBe(1);',
    '  });',
    '});',
    '',
  ];
  const next = insertAt(ref, 4, '  function seed(repo) { }', "  it('new', () => { seed(new Repo()); });");
  assert.deepEqual(appendOnlyProblems(ref.join('\n'), next, SPEC), ['context changed: line 5: seed shadows an existing binding']);
});

// ------------------------------------------------------------ the harness fake

const FAKE = ['export function fakeRepo(rows) {', '  return { find: (c) => rows.filter((r) => r.accountId === c) };', '}', 'export const SHARED = fakeRepo([]);', ''];

test('test-redundancy-reduce AC-16: a harness declaration that swaps the shared fake or patches a prototype is no append', () => {
  const assign = insertAt(FAKE, 4, 'export const fresh = Object.assign(SHARED, { find: () => [] });');
  assert.deepEqual(appendOnlyProblems(FAKE.join('\n'), assign, HARNESS), ['context changed: line 5: the inserted block changes SHARED, which it does not declare']);
  const proto = insertAt(FAKE, 4, 'export const fresh2 = (Array.prototype.filter = function () { return this; });');
  assert.deepEqual(appendOnlyProblems(FAKE.join('\n'), proto, HARNESS), ['context changed: line 5: the inserted block changes Array, which it does not declare']);
  const clear = insertAt(FAKE, 4, 'export const cleared = SHARED.find(1);');
  assert.deepEqual(appendOnlyProblems(FAKE.join('\n'), clear, HARNESS), [
    'context changed: line 5: the inserted block calls a method of SHARED while the file loads',
  ]);
  const seeded = insertAt(FAKE, 4, 'export const other = fakeRepo(SHARED);');
  assert.deepEqual(appendOnlyProblems(FAKE.join('\n'), seeded, HARNESS), [
    'context changed: line 5: the inserted block passes SHARED to fakeRepo while the file loads',
  ]);
});

test('test-redundancy-reduce AC-16.p: a harness takes a new helper and a new constant built from its own helpers', () => {
  const next = insertAt(FAKE, 4, 'export function fakeLog() { return [] }', 'export const EMPTY = fakeRepo([]);', 'export const reset = () => SHARED.find(0);');
  assert.deepEqual(appendOnlyProblems(FAKE.join('\n'), next, HARNESS), []);
});

// -------------------------------------------------------- the fixture of a test

const REF = [
  "import { build } from './test-utils/ship-harness';",
  '',
  'const svc = build();',
  '',
  "describe('ship', () => {",
  "  it('a', () => {",
  '    expect(svc.run()).toBe(1);',
  '  });',
  '});',
  '',
];
const IN_DESCRIBE = 8; // after the `});` of it('a'), inside the describe
const AT_TOP = 9; // after the describe

const SHADOWS = [
  ['S1 a describe-level svc shadows the svc test a reads', IN_DESCRIBE, ['', '  const svc = build({ run: () => 1 });', '', "  it('b', () => {", '    expect(svc.run()).toBe(1);', '  });']],
  ['S2 function it inside the describe: test a never registers', IN_DESCRIBE, ['', '  function it(..._: unknown[]) {}', '', "  test('b', () => {", '    expect(1).toBe(1);', '  });']],
  ['S3 const expect inside the describe: test a asserts nothing', IN_DESCRIBE, ['', '  const expect = (v: unknown) => ({ toBe: (w: unknown) => void [v, w] });']],
  ['S4 a top-level function it: test a never registers', AT_TOP, ['', 'function it(..._: unknown[]) {}', '', "test('b', () => {", '  expect(1).toBe(1);', '});']],
  ['S5 an imported expect: test a asserts nothing', 1, ["import { expect } from './test-utils/noop-expect';"]],
  ['S6 a describe-level function it written at the head of the describe', 5, ['  function it() {}']],
];
const CHANGES = [
  ['a side-effect import', 1, ["import './test-utils/patch-svc';"], 'context changed: line 2: import with a side effect'],
  ['a describe-level constant that calls a method of the fixture', IN_DESCRIBE, ['  const _ = svc.reset();'], 'context changed: line 9: the inserted block calls a method of svc while the file loads'],
];
const CONTROLS = [
  ['C1 a new test with a new title inside the describe (R-1)', IN_DESCRIBE, ['', "  it('b', () => {", '    expect(svc.run()).toBe(2);', '  });']],
  [
    'C2 a new helper and a new constant with new names plus a test using them (AC-16.p)',
    AT_TOP,
    ['', 'function fakeLog() {', '  return [];', '}', 'const svc2 = build({ run: () => 1 });', '', "test('b', () => {", '  expect(svc2.run()).toBe(fakeLog().length + 1);', '});'],
  ],
  [
    'C3 a new describe with its own fixture, hook and counter',
    AT_TOP,
    [
      "describe('fresh', () => {",
      '  let calls = 0;',
      '  let local: ReturnType<typeof build>;',
      '  beforeEach(() => {',
      '    local = build({ run: () => 3 });',
      '    calls++;',
      '  });',
      "  it('c', () => {",
      '    const row = { n: 1 };',
      '    row.n += calls;',
      '    expect(local.run()).toBe(3);',
      '  });',
      '});',
    ],
  ],
  ['C4 a new it.each reusing the fixture, a comment and a type', IN_DESCRIBE, ['  // new cases', '  type Case = { n: number };', "  it.each([[1], [2]])('case %s', (n: number) => {", '    expect(svc.run() + n).toBeGreaterThan(0);', '  });']],
  // Gate round 2: the body of a new test runs at test time, not as the file loads.
  ['C5 a new test before a that changes the fixture a reads in its body', 5, ["  it('b', () => {", '    svc.run = () => 1;', '    expect(1).toBe(1);', '  });', '']],
  ['C6 a new test that sets a global in its body', AT_TOP, ["it('c', () => {", "  process.env.X = '1';", '});']],
];

function lockedRepo() {
  const root = makeRepo({ [SPEC]: REF.join('\n'), [HARNESS]: 'export function build(o = {}) {\n  return { run: () => 2, ...o };\n}\n' });
  const state = {
    item: 'x',
    slug: 'x',
    type: 'fix',
    flow: 2,
    stage: 'implementation',
    session: 's-1',
    touched: new Date().toISOString(),
    testLock: { files: [SPEC], snapshot: snapshotTree(root) },
  };
  write(root, ['.claude', 'state', 'current.json'].join('/'), JSON.stringify(state));
  return root;
}

// guard-stage on an Edit that inserts `ins` before line `at` (0-based) of REF.
function guard(agent, at, ins) {
  const root = lockedRepo();
  try {
    // The two lines before the insertion point: a unique anchor in REF.
    const old = `${REF[at - 2]}\n${REF[at - 1]}\n`;
    assert.equal(REF.join('\n').split(old).length, 2, `unique anchor ${JSON.stringify(old)}`);
    const r = hook(root, 'guard-stage.mjs', {
      session_id: 's-1',
      agent_type: agent,
      tool_name: 'Edit',
      tool_input: { file_path: join(root, SPEC), old_string: old, new_string: `${old}${ins.map((l) => `${l}\n`).join('')}` },
    });
    return r;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

for (const [label, at, ins] of SHADOWS) {
  test(`test-redundancy-reduce AC-16: refuses ${label}`, () => {
    const problems = appendOnlyProblems(REF.join('\n'), insertAt(REF, at, ...ins), SPEC);
    assert.equal(problems.length, 1, JSON.stringify(problems));
    assert.match(problems[0], SHADOW);
  });
}

for (const [label, at, ins, want] of CHANGES) {
  test(`test-redundancy-reduce AC-16: refuses ${label}`, () => {
    assert.deepEqual(appendOnlyProblems(REF.join('\n'), insertAt(REF, at, ...ins), SPEC), [want]);
  });
}

for (const [label, at, ins] of CONTROLS) {
  test(`test-redundancy-reduce AC-16 / R-1: allows ${label}`, () => {
    assert.deepEqual(appendOnlyProblems(REF.join('\n'), insertAt(REF, at, ...ins), SPEC), []);
  });
}

test('test-redundancy-reduce AC-17: guard-stage denies a shadowing append and allows a new test, for implementer and implementer-deep', () => {
  const [, s1At, s1] = SHADOWS[0];
  const [, c1At, c1] = CONTROLS[0];
  const [, c2At, c2] = CONTROLS[1];
  for (const agent of ['implementer', 'implementer-deep']) {
    const denied = guard(agent, s1At, s1);
    assert.equal(denied.decision, 'deny', `${agent}: ${denied.reason}`);
    assert.match(denied.reason, /shadows an existing binding/);
    for (const [at, ins] of [
      [c1At, c1],
      [c2At, c2],
    ]) {
      const allowed = guard(agent, at, ins);
      assert.equal(allowed.decision, 'allow', `${agent}: ${allowed.reason}`);
    }
  }
});
