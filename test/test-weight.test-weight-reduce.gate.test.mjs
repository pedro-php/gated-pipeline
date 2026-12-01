// Fix test-weight-reduce — gate findings on test-weight.mjs: a row removed
// from an `.each` table (a named `it.each(rows)` table, an inline or named
// `describe.each(…)` table) is reported (AC-1, AC-4); the Jest aliases
// `xit`/`xtest`/`xdescribe` read as `.skip` and `fit`/`fdescribe` as `.only`
// (AC-1, AC-4); the strict harness check has no `overrides` loophole (AC-5).
// Run: node --test .claude/hooks/test-weight.test-weight-reduce.gate.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { testBodies, comparePilot, harnessHits } from './test-weight.mjs';

const one = (before, after) => comparePilot({ 'A.test.tsx': before }, { 'A.test.tsx': after });

// ---------------------------------------------------------- AC-1 / AC-4: tables

test('AC-4: a row removed from a named it.each / test.each table is a context change', () => {
  for (const fn of ['it', 'test']) {
    const t = (rows) => `const rows = ${rows}\n${fn}.each(rows)('par %i', (a, b) => { expect(a).toBeLessThan(b) })`;
    assert.deepEqual(one(t('[[1, 2], [3, 4]]'), t('[[1, 2], [3, 4]]')), [], `${fn}: the same table`);
    assert.deepEqual(one(t('[[1, 2], [3, 4]]'), t('[[1, 2]]')), [`contexto mudou: ${fn}.each(rows):'par %i'`], fn);
  }
});

test('AC-4: a named it.each table declared in the describe callback is compared too', () => {
  const t = (rows) => `describe('x', () => {\n  const rows = ${rows}\n  it.each(rows)('n=%s', (n) => { expect(n).toBeTruthy() })\n})`;
  assert.deepEqual(one(t("['a', 'b']"), t("['a']")), ["contexto mudou: it.each(rows):'n=%s'"]);
});

test('AC-4: a case removed from an inline describe.each / describe.for table loses every inner test, as it.each does', () => {
  for (const mod of ['each', 'for']) {
    const t = (table) => `describe.${mod}(${table})('%s', (m) => {\n  it('a', () => { expect(m).toBeTruthy() })\n  test('b', () => {})\n})`;
    assert.deepEqual(one(t("['M', 'I']"), t("['M', 'I']")), [], mod);
    assert.deepEqual(
      one(t("['M', 'I']"), t("['M']")),
      [`perdido: describe.${mod}(['M','I'])>it:'a'`, `perdido: describe.${mod}(['M','I'])>test:'b'`],
      mod,
    );
  }
});

test('AC-4: a row removed from a named describe.each table is a context change of every inner test', () => {
  const t = (rows) => `const canais = ${rows}\ndescribe.each(canais)('%s', (c) => {\n  it('a', () => { expect(c).toBeTruthy() })\n})`;
  assert.deepEqual(one(t("['M', 'I']"), t("['M', 'I']")), []);
  assert.deepEqual(one(t("['M', 'I']"), t("['M']")), ["contexto mudou: describe.each(canais)>it:'a'"]);
});

test('AC-4: a describe.each table nested in describe.each keeps both tables in the key', () => {
  const t = (inner) => `describe.each([1, 2])('o%i', () => {\n  describe.each(${inner})('i%i', () => {\n    it('a', () => {})\n  })\n})`;
  assert.deepEqual(one(t('[3, 4]'), t('[3]')), ["perdido: describe.each([1,2])>describe.each([3,4])>it:'a'"]);
});

test('AC-4: a new it.only inside describe.each with object rows is reported as only', () => {
  const inner = "it('a', () => {})";
  const t = (extra) => `describe.each([{ canal: 'M' }])('x', ({ canal }) => {\n  ${inner}\n  ${extra}\n})`;
  assert.deepEqual(one(t(''), t("it.only('b', () => {})")), ["only: describe.each([{canal:'M'}])>it.only:'b'"]);
});

test('AC-4: the real S file — dropping INSTAGRAM from its describe.each loses the tests of that describe', () => {
  const path = 'server/src/chat/conversation.service.session-window-canal.spec.ts';
  const now = readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  const table = "describe.each(['MESSENGER', 'INSTAGRAM'])";
  assert.ok(now.includes(table), `${path} still has ${table}`);
  const cut = now.replace(table, "describe.each(['MESSENGER'])");
  assert.deepEqual(comparePilot({ [path]: now }, { [path]: now }), []);
  const problems = comparePilot({ [path]: now }, { [path]: cut });
  assert.ok(problems.length > 0, 'the removed case is reported');
  for (const p of problems) assert.ok(p.startsWith("perdido: describe.each(['MESSENGER','INSTAGRAM'])>it:"), p);
});

// ----------------------------------------------------------- AC-1 / AC-4: aliases

test('AC-1: the Jest aliases xit / xtest / fit read as it.skip / test.skip / it.only', () => {
  const bodies = testBodies("xit('a', () => {}); xtest('b', () => {}); fit('c', () => {}); fit.each([1])('d %i', () => {})");
  assert.deepEqual(
    bodies.map((b) => b.key),
    ["it.skip:'a'", "test.skip:'b'", "it.only:'c'", "it.only.each([1]):'d %i'"],
  );
});

test('AC-1: xdescribe / fdescribe are describes, read as describe.skip / describe.only', () => {
  const bodies = testBodies("xdescribe('x', () => { it('a', () => {}) }); fdescribe('y', () => { it('b', () => {}) })");
  assert.deepEqual(
    bodies.map((b) => [b.key, b.describes]),
    [
      ["it:'a'", ["describe.skip:'x'"]],
      ["it:'b'", ["describe.only:'y'"]],
    ],
  );
});

test('AC-4: describe → xdescribe loses its tests, exactly as describe.skip does', () => {
  const t = (d) => `${d}('x', () => { it('a', () => { expect(1).toBe(1) }) })`;
  assert.deepEqual(one(t('describe'), t('describe.skip')), ["perdido: it:'a'"]);
  assert.deepEqual(one(t('describe'), t('xdescribe')), ["perdido: it:'a'"]);
  assert.deepEqual(one(t('describe.skip'), t('xdescribe')), []);
});

test('AC-4: describe → fdescribe is reported as only, exactly as describe.only is', () => {
  const t = (d) => `${d}('x', () => { it('a', () => {}) })\ndescribe('y', () => { it('b', () => {}) })`;
  const want = ["only: describe.only>it:'a'", "perdido: it:'a'"];
  assert.deepEqual(one(t('describe'), t('describe.only')), want);
  assert.deepEqual(one(t('describe'), t('fdescribe')), want);
});

test('AC-4: it → fit is reported as only; it.skip ↔ xit and test.skip ↔ xtest are no change', () => {
  assert.deepEqual(one("it('a', () => {})", "fit('a', () => {})"), ["only: it.only:'a'", "perdido: it:'a'"]);
  assert.deepEqual(one("it.skip('a', () => { f() })", "xit('a', () => { f() })"), []);
  assert.deepEqual(one("test.skip('a', () => { f() })", "xtest('a', () => { f() })"), []);
  assert.deepEqual(one("it('a', () => {})", "xit('a', () => {})"), ["perdido: it:'a'"]);
});

test('AC-4: a body change of an xit inside an xdescribe is a body change, not a setup change of the file', () => {
  const t = (v) => `it('top', () => {})\nxdescribe('x', () => { xit('a', () => { expect(${v}).toBe(1) }) })`;
  assert.deepEqual(one(t('1'), t('2')), ["corpo mudou: describe.skip>it.skip:'a'"]);
});

test('AC-4: a brace-less loop over xit / xdescribe is read as the same loop over it / describe', () => {
  const loop = (inner) => (rows) => `it('top', () => {})\nfor (const n of ${rows})\n  ${inner}`;
  const changed = (inner) => one(loop(inner)('[1, 2]'), loop(inner)('[1]'));
  assert.deepEqual(changed("it('a', () => {})"), ["contexto mudou: it:'a'", "contexto mudou: it:'top'"]);
  assert.deepEqual(changed("xit('a', () => {})"), ["contexto mudou: it.skip:'a'", "contexto mudou: it:'top'"]);
  assert.deepEqual(changed("xdescribe('d', () => { it('a', () => {}) })"), [
    "contexto mudou: describe.skip>it:'a'",
    "contexto mudou: it:'top'",
  ]);
});

// ------------------------------------------------------------------ AC-5: strict

const REG = JSON.stringify([{ files: 'q/a*.spec.ts', harness: 'q/h.ts', forbid: [], strict: true }]);

test('AC-5: under strict, a lenient useValue is padrão frouxo even when its line names overrides; overrides alone or strictFake( is no hit', () => {
  const lenient = "export const build = (overrides) => ({ provide: X, useValue: overrides.get('X') ?? {} })\n";
  assert.deepEqual(harnessHits({ 'q/h.ts': lenient }, REG), ['padrão frouxo: q/h.ts:1']);
  const strictLine = "  useValue: overrides.get(slot.name) ?? strictFake(slot.name, {}),\n";
  assert.deepEqual(harnessHits({ 'q/h.ts': strictLine }, REG), []);
  const harness = [
    '  { provide: A, useValue: overrides.A },',
    "  { provide: B, useValue: overrides.get('B') },",
    "  { provide: C, useValue: overrides.get('C') ?? {} },",
    '  { provide: D, useValue: overrides.get(slot.name) ?? strictFake(slot.name, {}) },',
    '  { provide: E, useValue: overrides.E || {} },',
    '  { provide: F, useValue: overrides.F ? overrides.F : {} },',
    '  { provide: G, useValue: overrides?.[slot.name] },',
    '',
  ].join('\n');
  assert.deepEqual(harnessHits({ 'q/h.ts': harness }, REG), [
    'padrão frouxo: q/h.ts:3',
    'padrão frouxo: q/h.ts:5',
    'padrão frouxo: q/h.ts:6',
  ]);
});

test('AC-5: under strict, a fallback on the next line or a lenient useValue sharing the line does not pass as an overrides read', () => {
  const nextLine = '  { provide: A, useValue: overrides.A\n    ?? {} },\n';
  assert.deepEqual(harnessHits({ 'q/h.ts': nextLine }, REG), ['padrão frouxo: q/h.ts:1']);
  const shared = '  { provide: A, useValue: overrides.A }, { provide: B, useValue: {} },\n';
  assert.deepEqual(harnessHits({ 'q/h.ts': shared }, REG), ['padrão frouxo: q/h.ts:1']);
  const closedBelow = '  { provide: A, useValue: overrides.A\n  },\n';
  assert.deepEqual(harnessHits({ 'q/h.ts': closedBelow }, REG), []);
});

// ------------------------------------------------- round 2: AC-5 strict per value

const strictHits = (text) => harnessHits({ 'q/h.ts': text }, REG);

test('AC-5: under strict, each useValue is judged by its own value — a lenient value sharing its line with a strictFake( is padrão frouxo', () => {
  const shared = "  providers: [{ provide: A, useValue: {} }, { provide: B, useValue: strictFake('B', {}) }],\n";
  assert.deepEqual(strictHits(shared), ['padrão frouxo: q/h.ts:1']);
  const strictFirst = "  providers: [{ provide: B, useValue: strictFake('B', {}) }, { provide: A, useValue: { find: () => [] } }],\n";
  assert.deepEqual(strictHits(strictFirst), ['padrão frouxo: q/h.ts:1']);
  const inside = "  { provide: A, useValue: { find: () => strictFake('X', {}) } },\n";
  assert.deepEqual(strictHits(inside), ['padrão frouxo: q/h.ts:1'], 'a strictFake( inside a literal fake does not make the literal strict');
  const deadDefault = "  { provide: A, useValue: {} ?? strictFake('A', {}) },\n";
  assert.deepEqual(strictHits(deadDefault), ['padrão frouxo: q/h.ts:1'], 'the left of ?? is a literal, the strictFake never runs');
  const before = (left) => strictHits(`  { provide: A, useValue: ${left} ?? strictFake('A', {}) },\n`);
  for (const built of ['autoFake(slot.name)', "fakes.make('A')", 'new Repo()', '[]', '() => ({})', '0', "'fake'"]) {
    assert.deepEqual(before(built), ['padrão frouxo: q/h.ts:1'], `${built}: what runs before the strictFake is a value of its own`);
  }
  assert.deepEqual(strictHits("  { provide: A, useValue: autoFake('A', {}) },\n"), ['padrão frouxo: q/h.ts:1'], 'only strictFake( is strict');
  assert.deepEqual(strictHits('  { provide: A, useValue: overrides.A ?? autoFake(slot.name, {}) },\n'), ['padrão frouxo: q/h.ts:1']);
  for (const read of ['given[slot.name]', 'given?.[slot.name]', 'given.slots.A', 'given?.A', 'given[slot.name]!']) {
    assert.deepEqual(before(read), [], `${read}: a read of the given overrides falling back to strictFake( uses strictFake(`);
  }
  assert.deepEqual(strictHits('  { provide: A, useValue: given[slot.name] },\n'), ['padrão frouxo: q/h.ts:1'], 'neither overrides nor strictFake(');
  assert.deepEqual(strictHits('  { provide: A, useValue: given.A ?? overrides.A },\n'), ['padrão frouxo: q/h.ts:1'], 'neither overrides alone nor strictFake(');
  const bothStrict = "  providers: [{ provide: A, useValue: strictFake('A', {}) }, { provide: B, useValue: overrides.B }],\n";
  assert.deepEqual(strictHits(bothStrict), []);
});

test('AC-5: under strict, a Prettier-wrapped useValue is judged by its value on the next line and reported at the useValue: line', () => {
  const wrap = (value) =>
    `export const providers = slots.map((dependencySlot) => ({\n  provide: dependencySlot.token as InjectionToken,\n  useValue:\n    ${value},\n}));\n`;
  assert.deepEqual(strictHits(wrap('overrides.get(dependencySlot.name) ?? strictFake(dependencySlot.name, {})')), []);
  assert.deepEqual(strictHits(wrap('strictFake(dependencySlot.name, {})')), []);
  assert.deepEqual(strictHits(wrap('overrides.get(dependencySlot.name)')), []);
  assert.deepEqual(strictHits(wrap('overrides.get(dependencySlot.name) ?? {}')), ['padrão frouxo: q/h.ts:3']);
});

test('AC-5: under strict, a pure overrides read behind a trailing as / satisfies / non-null assertion is no hit; a fallback after the cast still is', () => {
  const at = (value) => strictHits(`  { provide: A, useValue: ${value} },\n`);
  for (const v of [
    'overrides.A as ContactRepository',
    'overrides.A!',
    'overrides.A satisfies object',
    "overrides.get('A') as unknown as Partial<Foo>",
    'overrides!.A',
    "strictFake('A', {}) as Foo",
    "(overrides.A ?? strictFake('A', {})) as Foo",
    'overrides[slot.name as string]',
    'overrides.A as Foo | undefined',
    'overrides.A as Repo & object',
    'overrides.A as Ns.Repo',
    'overrides.A as Foo[]',
    'overrides.A as [Foo, Bar]',
    'overrides.A as Partial<Array<Foo>>',
    'overrides.A as Partial<Array<Set<Foo>>>',
    "overrides.mode as 'a' | 'b'",
    'overrides.level as 1 | 2',
  ]) {
    assert.deepEqual(at(v), [], v);
  }
  for (const v of [
    'overrides.A as Foo ?? {}',
    'overrides.A as Foo || {}',
    'overrides.A! ?? {}',
    'overrides.A as Foo ? overrides.A : {}',
    '(overrides.A ?? {}) as Foo',
    "strictFake('A', {}) || {}",
    "strictFake('A', {}).partial",
  ]) {
    assert.deepEqual(at(v), ['padrão frouxo: q/h.ts:1'], v);
  }
});

test('AC-5: under strict, only a useValue: key is judged — a useValue name read or destructured is no hit', () => {
  assert.deepEqual(strictHits('const { useValue } = provider\nexpect(provider.useValue).toBe(fake)\n'), []);
});

test('AC-5: under strict, a harness the tokenizer cannot read has every useValue: line flagged — no value in it is shown strict', () => {
  const h = "  { provide: A, useValue: {} }, { provide: B, useValue: strictFake('B', {}) },\n  { provide: C, useValue: strictFake('C', {}) },\nconst open = `never closed\n";
  assert.deepEqual(strictHits(h), ['padrão frouxo: q/h.ts:1', 'padrão frouxo: q/h.ts:2']);
});

// ---------------------------------------------- round 2: AC-1 / AC-4 Vitest suite

test('AC-1: Vitest suite is describe — suite / suite.skip / suite.only / suite.each read as describe / describe.skip / describe.only / describe.each', () => {
  const bodies = testBodies(
    "suite('x', () => { it('a', () => {}) }); suite.skip('y', () => { it('b', () => {}) }); suite.only('z', () => { it('c', () => {}) }); suite.each([1])('w %i', () => { it('d', () => {}) })",
  );
  assert.deepEqual(
    bodies.map((b) => [b.key, b.describes]),
    [
      ["it:'a'", ["describe:'x'"]],
      ["it:'b'", ["describe.skip:'y'"]],
      ["it:'c'", ["describe.only:'z'"]],
      ["it:'d'", ["describe.each([1]):'w %i'"]],
    ],
  );
});

test('AC-4: describe → suite.skip loses its tests and describe → suite.only is reported as only, exactly as describe.skip / describe.only', () => {
  const t = (d) => `${d}('x', () => { it('a', () => { expect(1).toBe(1) }) })\ndescribe('y', () => { it('b', () => {}) })`;
  assert.deepEqual(one(t('describe'), t('suite.skip')), ["perdido: it:'a'"]);
  assert.deepEqual(one(t('describe'), t('suite.only')), ["only: describe.only>it:'a'", "perdido: it:'a'"]);
  assert.deepEqual(one(t('describe.skip'), t('suite.skip')), []);
});

test('AC-4: describe → suite is no change — plain, with its own beforeEach, and suite.each over the same table', () => {
  const plain = (d) => `${d}('x', () => { it('a', () => { expect(1).toBe(1) }) })`;
  assert.deepEqual(one(plain('describe'), plain('suite')), []);
  const hooked = (d) => `${d}('x', () => {\n  beforeEach(() => { vi.useFakeTimers() })\n  it('a', () => { expect(1).toBe(1) })\n})`;
  assert.deepEqual(one(hooked('describe'), hooked('suite')), []);
  const table = (d) => `const rows = [1, 2]\n${d}.each(rows)('%i', (n) => { it('a', () => { expect(n).toBeTruthy() }) })`;
  assert.deepEqual(one(table('describe'), table('suite')), []);
});

// ------------------------------------- round 2: AC-4 nested describe refs / only

test('AC-4: a row removed from a named describe.each table reaches a test two describes deep', () => {
  const t = (rows) =>
    `const canais = ${rows}\ndescribe.each(canais)('%s', (c) => {\n  describe('inner', () => {\n    it('a', () => { expect(c).toBeTruthy() })\n  })\n})`;
  assert.deepEqual(one(t('[1, 2]'), t('[1, 2]')), []);
  assert.deepEqual(one(t('[1, 2]'), t('[1]')), ["contexto mudou: describe.each(canais)>it:'a'"]);
});

test('AC-4: a flipped describe.skipIf condition reaches a test two describes deep', () => {
  const t = (v) => `const off = ${v}\ndescribe.skipIf(off)('x', () => {\n  describe('y', () => {\n    it('a', () => {})\n  })\n})`;
  assert.deepEqual(one(t('false'), t('false')), []);
  assert.deepEqual(one(t('false'), t('true')), ["contexto mudou: describe.skipIf(off)>it:'a'"]);
});

test('AC-4: a new test inside describe.only > describe (or fdescribe > describe) is reported as only', () => {
  const base = "it('old', () => {})\n";
  for (const d of ['describe.only', 'fdescribe']) {
    const added = `${base}${d}('x', () => {\n  describe('y', () => {\n    it('new', () => {})\n  })\n})\n`;
    assert.deepEqual(one(base, added), ["only: describe.only>it:'new'"], d);
  }
});
