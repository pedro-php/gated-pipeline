// Fix hooks-followups — AC-1, AC-2, AC-3, R-1: the append-only check reads the
// file by tokens (tokenTree), not by raw characters.
// Run: node --test .claude/hooks/hooks-followups-fold.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { appendOnlyProblems } from './test-fold.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FILE = 'x.test.mjs';
const IMPORTS =
  "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n";

// The row's `expected` column: remark stripped, markdown backticks stripped, then JSON.
const expected = (row) =>
  JSON.parse(row.expected.replace(/\s*\(only once\)/, '').replace(/^`|`$/g, ''));
const L = (...lines) => lines.join('\n') + '\n';
const STRIP = "const strip = (c) => String(c).replace(/`/g, '');";
const ONE = "test('one', () => { assert.ok(1); });";

const AC1 = {
  a: () => ({ ref: L(STRIP, ONE), next: L(STRIP, ONE, "test('two', () => { assert.equal(strip('b'), 'b'); });") }),
  b: () => ({
    ref: L(STRIP, 'function helper() {', "  return strip('a');", '}', ONE),
    next: L(STRIP, 'function helper() {', "  strip('z');", "  return strip('a');", '}', ONE),
  }),
  c: () => ({
    ref: L('function helper() {', '  return 1;', '}', ONE),
    next: L('function helper() {', '  // note', '  return 1;', '}', ONE),
  }),
  d: () => ({
    ref: L('const T = `', '{ open', '`;', 'function helper() {', '  return T;', '}', ONE),
    next: L('const T = `', '{ open', '`;', 'function helper() {', '  return T;', '  globalThis.x = 1;', '}', ONE),
  }),
  e: () => ({
    ref: L('const SQL = `', 'select 1', '`;', ONE),
    next: L('const SQL = `', 'select 1', '`;', ONE, "test('two', () => { assert.ok(SQL.length); });"),
  }),
  f: () => ({ ref: L(ONE), next: L(ONE, "test('two', () => { assert.equal('{'.length, 1); });") }),
  g: () => ({
    ref: L("function helper() { const s = '{';", '  return s;', '}', ONE),
    next: L("function helper() { const s = '{';", '  globalThis.y = 2;', '  return s;', '}', ONE),
  }),
};
const DESC = ["describe('a', () => {", "  test('one', () => {});", "  test('two', () => {});", '});'];
const AC2 = {
  a: () => ({ ref: L(ONE), next: L(ONE, 'const re = /[(]/;', "test('two', () => { assert.ok(re.test('(')); });") }),
  b: () => ({ ref: L(ONE), next: L(ONE, 'const s = `)`;', "test('two', () => { assert.equal(s, ')'); });") }),
  c: () => ({ ref: L(...DESC), next: L(DESC[0], DESC[1], '});', "describe('b', () => {", DESC[2], DESC[3]) }),
  d: () => ({ ref: L(...DESC), next: L(DESC[0], DESC[1], "describe('b', () => {", DESC[2], '});', DESC[3]) }),
};
const OPEN = 'const t = `open';
const AC3 = {
  a: () => ({ ref: L(ONE), next: L(ONE, OPEN) }),
  b: () => ({ ref: L(OPEN, ONE), next: L(OPEN, ONE, "test('two', () => { assert.ok(2); });") }),
  c: () => ({ ref: null, next: L(ONE) }),
  d: () => ({ ref: L(OPEN), next: L(OPEN, 'const u = `other') }),
};

function runRows(ac, builders, rows) {
  for (const row of rows) {
    test(`hooks-followups ${ac}.${row.ex}: row ${row.ex} yields the exact list`, () => {
      const { ref, next } = builders[row.ex]();
      const got = appendOnlyProblems(ref === null ? null : IMPORTS + ref, IMPORTS + next, FILE);
      assert.deepStrictEqual(got, expected(row));
    });
  }
}

runRows('AC-1', AC1, specRows('hooks-followups', 'AC-1'));
runRows('AC-2', AC2, specRows('hooks-followups', 'AC-2'));
runRows('AC-3', AC3, specRows('hooks-followups', 'AC-3'));

test('hooks-followups R-1: no versioned test file is `not analysable` against itself', () => {
  const rx = /(\.spec\.tsx?$|\.db-spec\.ts$|\.test\.(js|jsx|ts|tsx|mjs|cjs|mts|cts)$)/;
  const files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 })
    .split('\n')
    .filter((f) => f && rx.test(f));
  const bad = [];
  for (const f of files) {
    let content;
    try {
      if (!statSync(join(ROOT, f)).isFile()) continue;
      content = readFileSync(join(ROOT, f), 'utf8');
    } catch {
      continue;
    }
    const got = appendOnlyProblems(content, content, f);
    if (got.some((p) => p.startsWith('not analysable'))) bad.push(f);
  }
  assert.deepStrictEqual(bad, [], `not analysable: ${bad.join(', ')}`);
});

// Gate round 1 (refute): a statement with no `;` that ends in a token still
// taking an operand in an expression (`=> void`, the `>>` of nested generics,
// `: void`) gets the next line glued to it by the statement split; a top-level
// declaration on that line is still found and compared on its own.
test('hooks-followups AC-1 a comment inserted in a helper declared after a semicolon-less type alias is refused', () => {
  const imp = 'import { expect, test } from "vitest"';
  for (const before of [
    'type Listener = (e: number) => void',
    'type Items = Awaited<ReturnType<typeof api.list>>',
    'let unsubscribe: () => void',
    'declare function track(e: string): void',
  ]) {
    const ref = L(imp, before, '', 'function helper() {', '  return 1', '}', 'test("one", () => { expect(helper()).toBe(1) })');
    const next = L(imp, before, '', 'function helper() {', '  // note', '  return 1', '}', 'test("one", () => { expect(helper()).toBe(1) })');
    assert.deepStrictEqual(appendOnlyProblems(ref, next, 'x.test.ts'), ['declaration changed: helper'], before);
  }
});

// A line-start declaration of the same name continues the one before it: a head
// over two lines (`export default` / `function helper`) or overload signatures.
test('hooks-followups AC-1 a line inserted in a helper whose head spans lines or overloads it is refused', () => {
  for (const head of [
    ['export default', 'function helper() {'],
    ['function helper(a: string): void', 'function helper(a: number): void', 'function helper(a?: unknown) {'],
  ]) {
    const ref = L(...head, '  return 1;', '}', ONE);
    const next = L(...head, '  globalThis.y = 2;', '  return 1;', '}', ONE);
    assert.deepStrictEqual(appendOnlyProblems(IMPORTS + ref, IMPORTS + next, 'x.test.ts'), ['declaration changed: helper'], head.join(' / '));
  }
});
