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

// The row's `esperado` column: remark stripped, markdown backticks stripped, then JSON.
const expected = (row) =>
  JSON.parse(row['esperado'].replace(/\s*\(uma vez só\)/, '').replace(/^`|`$/g, ''));
const L = (...lines) => lines.join('\n') + '\n';
const STRIP = "const strip = (c) => String(c).replace(/`/g, '');";
const UM = "test('um', () => { assert.ok(1); });";

const AC1 = {
  a: () => ({ ref: L(STRIP, UM), next: L(STRIP, UM, "test('dois', () => { assert.equal(strip('b'), 'b'); });") }),
  b: () => ({
    ref: L(STRIP, 'function helper() {', "  return strip('a');", '}', UM),
    next: L(STRIP, 'function helper() {', "  strip('z');", "  return strip('a');", '}', UM),
  }),
  c: () => ({
    ref: L('function helper() {', '  return 1;', '}', UM),
    next: L('function helper() {', '  // nota', '  return 1;', '}', UM),
  }),
  d: () => ({
    ref: L('const T = `', '{ aberto', '`;', 'function helper() {', '  return T;', '}', UM),
    next: L('const T = `', '{ aberto', '`;', 'function helper() {', '  return T;', '  globalThis.x = 1;', '}', UM),
  }),
  e: () => ({
    ref: L('const SQL = `', 'select 1', '`;', UM),
    next: L('const SQL = `', 'select 1', '`;', UM, "test('dois', () => { assert.ok(SQL.length); });"),
  }),
  f: () => ({ ref: L(UM), next: L(UM, "test('dois', () => { assert.equal('{'.length, 1); });") }),
  g: () => ({
    ref: L("function helper() { const s = '{';", '  return s;', '}', UM),
    next: L("function helper() { const s = '{';", '  globalThis.y = 2;', '  return s;', '}', UM),
  }),
};
const DESC = ["describe('a', () => {", "  test('um', () => {});", "  test('dois', () => {});", '});'];
const AC2 = {
  a: () => ({ ref: L(UM), next: L(UM, 'const re = /[(]/;', "test('dois', () => { assert.ok(re.test('(')); });") }),
  b: () => ({ ref: L(UM), next: L(UM, 'const s = `)`;', "test('dois', () => { assert.equal(s, ')'); });") }),
  c: () => ({ ref: L(...DESC), next: L(DESC[0], DESC[1], '});', "describe('b', () => {", DESC[2], DESC[3]) }),
  d: () => ({ ref: L(...DESC), next: L(DESC[0], DESC[1], "describe('b', () => {", DESC[2], '});', DESC[3]) }),
};
const OPEN = 'const t = `aberto';
const AC3 = {
  a: () => ({ ref: L(UM), next: L(UM, OPEN) }),
  b: () => ({ ref: L(OPEN, UM), next: L(OPEN, UM, "test('dois', () => { assert.ok(2); });") }),
  c: () => ({ ref: null, next: L(UM) }),
  d: () => ({ ref: L(OPEN), next: L(OPEN, 'const u = `outro') }),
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

test('hooks-followups R-1: no versioned test file is `não analisável` against itself', () => {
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
    if (got.some((p) => p.startsWith('não analisável'))) bad.push(f);
  }
  assert.deepStrictEqual(bad, [], `não analisável: ${bad.join(', ')}`);
});

// Gate round 1 (refute): a statement with no `;` that ends in a token still
// taking an operand in an expression (`=> void`, the `>>` of nested generics,
// `: void`) gets the next line glued to it by the statement split; a top-level
// declaration on that line is still found and compared on its own.
test('hooks-followups AC-1 a comment inserted in a helper declared after a semicolon-less type alias is refused', () => {
  const imp = 'import { expect, test } from "vitest"';
  for (const before of [
    'type Listener = (e: number) => void',
    'type Contas = Awaited<ReturnType<typeof api.list>>',
    'let unsubscribe: () => void',
    'declare function track(e: string): void',
  ]) {
    const ref = L(imp, before, '', 'function helper() {', '  return 1', '}', 'test("um", () => { expect(helper()).toBe(1) })');
    const next = L(imp, before, '', 'function helper() {', '  // nota', '  return 1', '}', 'test("um", () => { expect(helper()).toBe(1) })');
    assert.deepStrictEqual(appendOnlyProblems(ref, next, 'x.test.ts'), ['declaração mudou: helper'], before);
  }
});

// A line-start declaration of the same name continues the one before it: a head
// over two lines (`export default` / `function helper`) or overload signatures.
test('hooks-followups AC-1 a line inserted in a helper whose head spans lines or overloads it is refused', () => {
  for (const head of [
    ['export default', 'function helper() {'],
    ['function helper(a: string): void', 'function helper(a: number): void', 'function helper(a?: unknown) {'],
  ]) {
    const ref = L(...head, '  return 1;', '}', UM);
    const next = L(...head, '  globalThis.y = 2;', '  return 1;', '}', UM);
    assert.deepStrictEqual(appendOnlyProblems(IMPORTS + ref, IMPORTS + next, 'x.test.ts'), ['declaração mudou: helper'], head.join(' / '));
  }
});
