// Fix test-redundancy-reduce, gate round 1 — regression tests for the names of
// the unique-kill signal (AC-27, AC-28). Jest and Stryker report expanded names
// (`it.each` rows, template-literal titles): an old test with such a title is
// old, a name no title produces is "não comparável" (a note, never a FAIL), and
// a report without tests is "sem relatório" for its package.
// Run: node --test .claude/hooks/unique-kill-titles.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { uniqueKillFacts, mechanicFailed } from './gate-mechanic.mjs';
import * as uk from './unique-kills.mjs';

const VCS = '/usr/bin/git';
const SRC = 'server/src/chat/x.service.ts';
const SPEC = 'server/src/chat/x.service.spec.ts';

const mutant = (id, killedBy) => ({
  id,
  mutatorName: 'Mut',
  replacement: id,
  status: 'Killed',
  location: { start: { line: 1, column: 1 }, end: { line: 1, column: 9 } },
  killedBy,
  coveredBy: killedBy,
});

// A repo whose base has `spec`; the change edits the source (it reads contaId:
// a perms file) and appends `added` to the spec. `mutants` kill by test name.
function run({ spec, added = '', names, mutants, testFiles }) {
  const root = mkdtempSync(join(tmpdir(), 'uk-titles-'));
  const sh = (...a) => execFileSync(VCS, ['-C', root, ...a], { stdio: 'pipe' }).toString().trim();
  const put = (rel, text) => {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  try {
    sh('init', '-q');
    sh('config', 'user.email', 't@t');
    sh('config', 'user.name', 't');
    put(SRC, 'export const f = (contaId: string) => contaId;\n');
    put(SPEC, spec);
    sh('add', '-A');
    sh('commit', '-qm', 'base');
    const base = sh('rev-parse', 'HEAD');
    put(SRC, 'export const f = (contaId: string) => contaId.trim();\n');
    put(SPEC, spec + added);
    const report = {
      schemaVersion: '2',
      thresholds: { high: 80, low: 60 },
      files: { 'src/chat/x.service.ts': { language: 'typescript', source: '', mutants: mutants.map(([id, killers]) => mutant(id, killers)) } },
      testFiles: testFiles ?? { 'src/chat/x.service.spec.ts': { tests: names.map((n) => ({ id: n, name: n })) } },
    };
    put('server/reports/mutation/mutation.json', JSON.stringify(report));
    return uniqueKillFacts(root, [SRC, SPEC], 'exemplo-item', base);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const OLD = ['XService guards conta', 'XService rejeita a', 'XService rejeita b'];

test('test-redundancy-reduce AC-27: old it.each rows, untouched, are old tests (no redundant line)', () => {
  const spec = 'describe("XService", () => {\n  it("guards conta", () => {});\n  it.each([["a"], ["b"]])("rejeita %s", () => {});\n});\n';
  const lines = run({ spec, added: 'it("trims conta", () => {});\n', names: [...OLD, 'trims conta'], mutants: [['m1', OLD], ['m2', ['trims conta']]] });
  assert.deepEqual(lines, []);
});

test('test-redundancy-reduce AC-27: old template-literal titles in a loop, untouched, are old tests', () => {
  const spec = 'describe("XService", () => {\n  it("guards conta", () => {});\n  for (const x of ["a", "b"]) it(`rejeita ${x}`, () => {});\n});\n';
  const lines = run({ spec, added: 'it("trims conta", () => {});\n', names: [...OLD, 'trims conta'], mutants: [['m1', OLD], ['m2', ['trims conta']]] });
  assert.deepEqual(lines, []);
});

test('test-redundancy-reduce AC-27: an old spec-row test (`AC-3.${row.ex}: soma`) the item never touched is old', () => {
  const spec = "const rows = [{ ex: 'a' }];\nfor (const row of rows) it(`AC-3.${row.ex}: soma`, () => {});\nit('static', () => {});\n";
  const lines = run({ spec, added: '// touched\n', names: ['static', 'AC-3.a: soma'], mutants: [['m1', ['static', 'AC-3.a: soma']]] });
  assert.deepEqual(lines, []);
});

test('test-redundancy-reduce AC-27: old `$name` and `%d` .each titles, untouched, are old tests', () => {
  const spec = 'it("guards conta", () => {});\nit.each([{ n: 1 }])("soma $n", () => {});\ntest.each([[2]])("dobra %d vezes", () => {});\n';
  const names = ['guards conta', 'soma 1', 'dobra 2 vezes'];
  const lines = run({ spec, added: 'it("trims conta", () => {});\n', names: [...names, 'trims conta'], mutants: [['m1', names], ['m2', ['trims conta']]] });
  assert.deepEqual(lines, []);
});

test('test-redundancy-reduce AC-27: a base string that is no test title does not make a new test of that name old', () => {
  const spec = 'const rotulo = "rejeita de novo";\nit("guards conta", () => {});\n';
  const lines = run({ spec, added: 'it("rejeita de novo", () => {});\n', names: ['guards conta', 'rejeita de novo'], mutants: [['m1', ['guards conta', 'rejeita de novo']]] });
  assert.deepEqual(lines, ['teste redundante — FAIL (perms): rejeita de novo']);
});

test('test-redundancy-reduce AC-27: a new it.each row that kills only old kills is "não comparável", a note and never a FAIL', () => {
  const spec = 'it("guards conta", () => {});\n';
  const lines = run({
    spec,
    added: 'it.each([["x"]])("nova %s", () => {});\n',
    names: ['guards conta', 'nova x'],
    mutants: [['m1', ['guards conta', 'nova x']]],
  });
  assert.deepEqual(lines, ['morte única: não comparável — nova x']);
  assert.equal(mechanicFailed({ commands: [], uniqueKills: lines }), false);
});

test('test-redundancy-reduce AC-27: a name that no title of the base or the tree produces is "não comparável", never a FAIL', () => {
  const spec = 'it("guards conta", () => {});\n';
  const lines = run({ spec, names: ['guards conta', 'nome que nenhum título gera'], mutants: [['m1', ['guards conta', 'nome que nenhum título gera']]] });
  assert.deepEqual(lines, ['morte única: não comparável — nome que nenhum título gera']);
  assert.equal(mechanicFailed({ commands: [], uniqueKills: lines }), false);
});

test('test-redundancy-reduce AC-27: a new static test that kills only old kills on a perms file is still the FAIL line', () => {
  const spec = 'it.each([["a"]])("rejeita %s", () => {});\n';
  const lines = run({ spec, added: 'it("rejeita a de novo", () => {});\n', names: ['rejeita a', 'rejeita a de novo'], mutants: [['m1', ['rejeita a', 'rejeita a de novo']]] });
  assert.deepEqual(lines, ['teste redundante — FAIL (perms): rejeita a de novo']);
});

test('test-redundancy-reduce AC-28: a report test entry that is null is skipped, not a crash', () => {
  const spec = 'it("guards conta", () => {});\n';
  const lines = run({
    spec,
    names: [],
    mutants: [['m1', ['guards conta']]],
    testFiles: { 'src/chat/x.service.spec.ts': { tests: [null, { id: 'guards conta', name: 'guards conta' }] } },
  });
  assert.ok(Array.isArray(lines));
  assert.ok(!lines.some((l) => / — FAIL \(/.test(l)), JSON.stringify(lines));
});

test('test-redundancy-reduce AC-28: a report with no test files is "morte única: sem relatório" for its package', () => {
  const lines = run({ spec: 'it("guards conta", () => {});\n', names: [], mutants: [['m1', []]], testFiles: {} });
  assert.deepEqual(lines, ['morte única: sem relatório — server']);
});

test('test-redundancy-reduce AC-27: testTitles reads statics and .each/template titles as patterns; titleChain joins describe titles', () => {
  assert.equal(typeof uk.testTitles, 'function', 'unique-kills exports testTitles');
  assert.equal(typeof uk.titleChain, 'function', 'unique-kills exports titleChain');
  const { testTitles, titleChain } = uk;
  const t = testTitles('describe("Svc", () => {\n  it.each([[1]])("caso %i ok", () => {});\n  it(`linha ${n} fim`, () => {});\n  it("fixo", () => {});\n});\n');
  assert.ok(t.statics.has('Svc') && t.statics.has('fixo'));
  assert.equal(t.statics.size, 2);
  assert.ok(titleChain('Svc caso 3 ok', t));
  assert.ok(titleChain('Svc linha 9 fim', t));
  assert.ok(titleChain('Svc fixo', t));
  assert.ok(!titleChain('Svc outro', t));
  assert.ok(!titleChain('caso 3 ok x', { statics: new Set(), templates: t.templates }));
  // `%` outside `.each` is literal text, not a placeholder.
  assert.ok(testTitles('it("100%s certo", () => {});').statics.has('100%s certo'));
});
