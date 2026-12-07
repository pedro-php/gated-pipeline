// Fix test-redundancy-reduce, gate round 2 — regression tests for the
// append-only check (AC-16, R-1). What an inserted block runs while the file
// loads (the top level and the describe bodies) is read statement by statement
// against an allowlist: a spy, a fake timer, a stubbed global, a helper that
// receives a shared fixture, an immediately invoked function are no append. The
// body of a new test runs at test time: what it assigns is no change to the old
// tests. An object key is no binding the new code could shadow.
// Run: node --test .claude/hooks/test-fold-load-time.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { appendOnlyProblems } from './test-fold.mjs';

const SPEC = 'server/src/orders/ship.service.spec.ts';
const insertAt = (lines, i, ...ins) => [...lines.slice(0, i), ...ins, ...lines.slice(i)].join('\n');

// ------------------------------------------------ load-time effects (D-A)

const REF = [
  "import { build, clear } from './test-utils/ship-harness';",
  '',
  'const svc = build();',
  'const rows = [1, 2];',
  'const repo = { rows, find: () => rows };',
  'const obj = { a: 0 };',
  '',
  "describe('ship', () => {",
  "  it('a', () => {",
  '    expect(svc.run()).toBe(rows.length + repo.find().length + obj.a);',
  '  });',
  '});',
  '',
];
const IN_DESCRIBE = 11; // before the `});` of the describe: the new line is line 12
const AT_TOP = 12; // after the describe: the new line is line 13

const EFFECTS = [
  "jest.spyOn(svc, 'run').mockReturnValue(1);",
  'jest.useFakeTimers();',
  "vi.stubGlobal('x', 1);",
  "vi.stubEnv('X', '1');",
  "jest.replaceProperty(obj, 'a', 1);",
  'vi.setSystemTime(0);',
  "function aux() {} jest.spyOn(svc, 'run');",
  "/* x */ jest.spyOn(svc, 'run');",
  "it('b', () => {}); jest.useFakeTimers();",
  'Array.prototype.push.call(rows, 1);',
  'Promise.resolve(rows).then((r) => r.push(1));',
  'const drain = (a) => a.splice(0); const gone = drain(rows);',
  'const r = repo; r.find = () => null;',
  'const gone = (() => rows.splice(0))();',
  '(() => { rows.length = 0 })();',
  'clear(repo.rows);',
  'const g1 = clear(repo.rows);',
  'const g2 = clear(repo!);',
  'const g3 = clear(repo as Repo);',
  'const g4 = clear([repo]);',
  'const g5 = clear({ repo });',
  "const s1 = jest.spyOn(svc, 'run');",
];

for (const stmt of EFFECTS) {
  test(`test-redundancy-reduce AC-16: a describe-level ${JSON.stringify(stmt)} runs as the file loads — no append`, () => {
    const problems = appendOnlyProblems(REF.join('\n'), insertAt(REF, IN_DESCRIBE, `  ${stmt}`), SPEC);
    assert.equal(problems.length, 1, JSON.stringify(problems));
    assert.match(problems[0], /^context changed: line 12: \S/);
  });
  test(`test-redundancy-reduce AC-16: a top-level ${JSON.stringify(stmt)} runs as the file loads — no append`, () => {
    const problems = appendOnlyProblems(REF.join('\n'), insertAt(REF, AT_TOP, stmt), SPEC);
    assert.ok(problems.length > 0, 'refused');
    for (const p of problems) assert.match(p, /^context changed: \S/);
  });
}

// What the allowlist keeps: new names bound to literals, uninvoked functions,
// mock functions, pure helpers that only read, a helper given fresh values.
const INERT = [
  'const run = vi.fn();',
  'const spy2 = jest.fn().mockReturnValue(1);',
  'const ks = Object.keys(obj);',
  'const copy = JSON.parse(JSON.stringify(repo));',
  'const largest = Math.max(...rows);',
  'const doubled = Array.from(rows, (x) => x * 2);',
  'function aux() { return svc.run(); }',
  'const make = () => svc.run();',
  'const other = build({ run: () => 3 });',
  'type Case = { n: number };',
];

for (const stmt of INERT) {
  test(`test-redundancy-reduce AC-16 / R-1: a new ${JSON.stringify(stmt)} runs nothing shared as the file loads — an append`, () => {
    assert.deepEqual(appendOnlyProblems(REF.join('\n'), insertAt(REF, IN_DESCRIBE, `  ${stmt}`), SPEC), []);
    assert.deepEqual(appendOnlyProblems(REF.join('\n'), insertAt(REF, AT_TOP, stmt), SPEC), []);
  });
}

// ------------------------------------------- a method of a fresh value (D-B)

test('test-redundancy-reduce AC-16 / R-1: a new it.each over specRows(…).map(…) in a file that already uses specRows is an append', () => {
  const ref = [
    "import { specRows } from '../../../spec-rows/load.cjs';",
    '',
    "const ROWS = specRows('example-item', 'AC-1');",
    '',
    "describe('example', () => {",
    "  it.each(ROWS.map((r) => [r.ex]))('example-item AC-1.%s', (ex) => {",
    '    expect(ex).toBeDefined();',
    '  });',
    '});',
    '',
  ];
  const row = "it.each(specRows('example-item', 'AC-9').map((r) => [r.ex]))('example-item AC-9.%s', (ex) => { expect(ex).toBeDefined() });";
  assert.deepEqual(appendOnlyProblems(ref.join('\n'), insertAt(ref, 8, `  ${row}`), SPEC), []);
  assert.deepEqual(appendOnlyProblems(ref.join('\n'), insertAt(ref, 9, row), SPEC), []);
});

// ------------------------------------------------- new test bodies (D-C)

const SHARED = [
  "import { build } from './test-utils/ship-harness';",
  '',
  'const svc = build();',
  'let n = 0;',
  '',
  "describe('ship', () => {",
  "  it('a', () => {",
  '    n += 1;',
  '    expect(svc.run() + n).toBe(3);',
  '  });',
  '});',
  '',
];
const FIRST = 6; // before it('a'), inside the describe
const LAST = 10; // before the `});` of the describe
const TOP = 11; // after the describe

const BODIES = [
  ["it('b', () => { process.env.X = '1'; expect(1).toBe(1) });", 'sets a global'],
  ["it('b', () => { expect(1).toBe(1); process.env.X = '1' });", 'sets a global last'],
  ["it('b', () => { n += 2; expect(n).toBe(2) });", 'changes a shared counter'],
];

for (const [body, what] of BODIES) {
  test(`test-redundancy-reduce AC-16 / R-1: a new test whose body ${what} runs at test time — an append, first, last or at the top`, () => {
    for (const at of [FIRST, LAST]) assert.deepEqual(appendOnlyProblems(SHARED.join('\n'), insertAt(SHARED, at, `  ${body}`), SPEC), [], `at ${at}`);
    assert.deepEqual(appendOnlyProblems(SHARED.join('\n'), insertAt(SHARED, TOP, body), SPEC), [], 'at the top');
  });
}

test('test-redundancy-reduce AC-16 / R-1: a JSX attribute in a new .tsx test or harness helper is no assignment', () => {
  const rel = 'frontend/src/orders/Foo.test.tsx';
  const ref = [
    "import { render } from '@testing-library/react';",
    "import { Foo } from './Foo';",
    '',
    "describe('Foo', () => {",
    "  it('a', () => {",
    '    render(<Foo active="x" />);',
    '  });',
    '});',
    '',
  ];
  for (const body of ["it('b', () => { render(<Foo active=\"items\" />) });", "it('b', () => { render(<Foo onClick={vi.fn()} />) });"]) {
    assert.deepEqual(appendOnlyProblems(ref.join('\n'), insertAt(ref, 7, `  ${body}`), rel), [], body);
  }
  const harness = 'frontend/src/orders/test-utils/foo-harness.tsx';
  const href = ["import { render } from '@testing-library/react';", "import { Foo } from '../Foo';", '', 'export function renderA() {', '  return render(<Foo n={0} />);', '}', ''];
  assert.deepEqual(appendOnlyProblems(href.join('\n'), insertAt(href, 6, 'export function renderB() { return render(<Foo n={1} />) }'), harness), []);
  // A JSX element built as the file loads: its attributes assign nothing.
  assert.deepEqual(appendOnlyProblems(ref.join('\n'), insertAt(ref, 8, 'const blank = <Foo active="x" n={1}><b>hi</b></Foo>;'), rel), []);
  // What a JSX expression runs as the file loads is still read.
  const run = appendOnlyProblems(ref.join('\n'), insertAt(ref, 8, 'const full = <Foo n={Foo.reset()} />;'), rel);
  assert.deepEqual(run, ['context changed: line 9: the inserted block calls a method of Foo while the file loads']);
});

// ----------------------------------------------- an object key (D-D)

test('test-redundancy-reduce AC-16 / R-1: a key of an object literal is no binding — a new top-level const of that name is an append', () => {
  const ref = [
    "import { build } from './test-utils/ship-harness';",
    '',
    'function state() {',
    "  return { status: 'ok' };",
    '}',
    '',
    "describe('ship', () => {",
    "  it('a', () => {",
    "    expect(state().status).toBe('ok');",
    '  });',
    '});',
    '',
  ];
  const next = insertAt(ref, 11, "const status = 'new';", "it('b', () => { expect(status).toBe('new') });");
  assert.deepEqual(appendOnlyProblems(ref.join('\n'), next, SPEC), []);
});

test('test-redundancy-reduce AC-16: a name read by a shorthand property or a ternary branch is still a binding the new code may not shadow', () => {
  const ref = [
    'const status = 1;',
    'const other = 2;',
    '',
    "describe('ship', () => {",
    "  it('a', () => {",
    '    expect({ status }).toEqual({ x: true ? other : 0 });',
    '  });',
    '});',
    '',
  ];
  for (const name of ['status', 'other']) {
    const problems = appendOnlyProblems(ref.join('\n'), insertAt(ref, 7, `  const ${name} = String(3);`), SPEC);
    assert.deepEqual(problems, [`context changed: line 8: ${name} shadows an existing binding`]);
  }
});
