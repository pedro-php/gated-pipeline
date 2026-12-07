// Fix test-redundancy-reduce, gate round 2 — regression tests for the names of
// the unique-kill signal (AC-27, AC-28). A report name is a whole path — the
// describe titles and the test title of one test, joined by a space — and is
// compared only with the paths of the merge-base files: a title made only of
// placeholders marks no name as old, the same title under another describe is
// a new test, and a title read from a variable is matched against the strings
// of its file.
// Run: node --test .claude/hooks/unique-kill-paths.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { uniqueKillFacts, mechanicFailed } from './gate-mechanic.mjs';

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

// A repo whose base has `base` as the spec; the change edits the source (it
// reads accountId: a perms file) and makes the spec `tree`. `mutants` kill by name.
function run({ base, tree, names, mutants }) {
  const root = mkdtempSync(join(tmpdir(), 'uk-paths-'));
  const sh = (...a) => execFileSync('/usr/bin/git', ['-C', root, ...a], { stdio: 'pipe' }).toString().trim();
  const put = (rel, text) => {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  try {
    sh('init', '-q');
    sh('config', 'user.email', 't@t');
    sh('config', 'user.name', 't');
    put(SRC, 'export const f = (accountId: string) => accountId;\n');
    put(SPEC, base);
    sh('add', '-A');
    sh('commit', '-qm', 'base');
    const sha = sh('rev-parse', 'HEAD');
    put(SRC, 'export const f = (accountId: string) => accountId.trim();\n');
    put(SPEC, tree);
    const report = {
      schemaVersion: '2',
      thresholds: { high: 80, low: 60 },
      files: { 'src/chat/x.service.ts': { language: 'typescript', source: '', mutants: mutants.map(([id, killers]) => mutant(id, killers)) } },
      testFiles: { 'src/chat/x.service.spec.ts': { tests: names.map((n) => ({ id: n, name: n })) } },
    };
    put('server/reports/mutation/mutation.json', JSON.stringify(report));
    return uniqueKillFacts(root, [SRC, SPEC], 'example-item', sha);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// --------------------------------------------- a placeholder-only title (D-E)

const ONLY_PLACEHOLDERS = [
  ['%s', 'it.each([["a"]])("%s", () => {});', 'a'],
  ['$name', 'it.each([{ name: "a" }])("$name", () => {});', 'a'],
  ['%i', 'it.each([[1]])("%i", () => {});', '1'],
  ['${x}', 'for (const x of ["a"]) it(`${x}`, () => {});', 'a'],
];

for (const [label, line, oldName] of ONLY_PLACEHOLDERS) {
  test(`test-redundancy-reduce AC-27: a base title made only of ${label} marks no new name as old`, () => {
    const base = `it("guards account", () => {});\n${line}\n`;
    const tree = `${base}it.each([["x"]])("new %s", () => {});\nit("trims account", () => {});\n`;
    const lines = run({
      base,
      tree,
      names: ['guards account', oldName, 'new x', 'trims account'],
      mutants: [
        ['m1', ['guards account', oldName]],
        ['m2', ['new x', 'trims account']],
      ],
    });
    // "new x" is new (a dynamic title: a note); "trims account" kills m2, which no old test kills.
    assert.deepEqual(lines, ['unique kill: not comparable — new x']);
    assert.equal(mechanicFailed({ commands: [], uniqueKills: lines }), false);
  });
}

// ---------------------------------------- the same title in another describe (D-F)

test('test-redundancy-reduce AC-27: an old title written under another describe is a new test — the FAIL line on a perms file', () => {
  const base = [
    "describe('create', () => {",
    "  it('rejects empty', () => {});",
    '});',
    "describe('update', () => {",
    "  it('accepts', () => {});",
    '});',
    '',
  ].join('\n');
  const tree = base.replace("  it('accepts', () => {});", "  it('accepts', () => {});\n  it('rejects empty', () => {});");
  const lines = run({
    base,
    tree,
    names: ['create rejects empty', 'update accepts', 'update rejects empty'],
    mutants: [['m1', ['create rejects empty', 'update accepts', 'update rejects empty']]],
  });
  assert.deepEqual(lines, ['redundant test — FAIL (perms): update rejects empty']);
});

// ------------------------------------------ a title read from a variable (D-G)

test('test-redundancy-reduce AC-27: an untouched base test whose title is a variable is old when a string of its file names it', () => {
  const base = [
    "const CASES = [{ name: 'rejects a' }, { name: 'rejects b' }];",
    'CASES.forEach((c) => it(c.name, () => {}));',
    "describe('Cases', () => {",
    '  CASES.forEach((c) => it(c.name, () => {}));',
    '});',
    "it('guards account', () => {});",
    '',
  ].join('\n');
  const names = ['rejects a', 'rejects b', 'Cases rejects a', 'Cases rejects b', 'guards account'];
  const lines = run({ base, tree: `${base}// touched\n`, names, mutants: [['m1', names]] });
  assert.deepEqual(lines, []);
});
