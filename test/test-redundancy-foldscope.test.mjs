// Fix test-redundancy-reduce, preflight findings of run `pf-fold` — regression
// tests for appendOnlyProblems scope (AC-16), the lock-appends reset on
// `wf start` (AC-19) and the fold grep reading the merge-base (AC-14). The
// locked test files of these modules cannot take an append from this run.
// Run: node --test .claude/hooks/test-redundancy-foldscope.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { appendOnlyProblems } from './test-fold.mjs';
import { conventionGreps, mechanicFailed } from './gate-mechanic.mjs';
import { makeRepo, write, wf, git, commitAll } from './test-kit.mjs';

const SPEC = 'server/src/orders/x.spec.ts';
const BASE_D = 'describe("d",()=>{\n  it("a",()=>{\n    expect(1).toBe(2)\n  })\n})\n';
const withInserted = (before, after) => `describe("d",()=>{\n${before}  it("a",()=>{\n    expect(1).toBe(2)\n  })\n${after}})\n`;

test('test-redundancy-reduce AC-16: wrapping an existing test in a new block is not append-only', () => {
  for (const [open, close] of [
    ['  if (false) {\n', '  }\n'],
    ['  [].forEach(() => {\n', '  })\n'],
    ['  describe.skip("x", () => {\n', '  })\n'],
  ]) {
    const problems = appendOnlyProblems(BASE_D, withInserted(open, close), SPEC);
    assert.ok(problems.length > 0, JSON.stringify([open, problems]));
  }
});

test('test-redundancy-reduce AC-16: a statement inserted inside a describe changes the context of its tests', () => {
  for (const stmt of [
    "jest.spyOn(svc, 'run').mockReturnValue(2)",
    'jest.useFakeTimers()',
    "process.env.X = '1'",
    'svc.run = () => 2',
    "const spy = jest.spyOn(svc, 'run')",
  ]) {
    assert.ok(appendOnlyProblems(BASE_D, withInserted(`  ${stmt}\n`, ''), SPEC).length > 0, stmt);
  }
  const newTest = '  it("b",()=>{\n    expect(2).toBe(2)\n  })\n';
  assert.deepEqual(appendOnlyProblems(BASE_D, withInserted('', newTest), SPEC), []);
});

test('test-redundancy-reduce AC-16: a harness file only takes new declarations and exports', () => {
  const ref = 'export function fakeRepo(rows) {\n  return { find: () => rows }\n}\n';
  const rel = 'server/src/orders/test-utils/h.ts';
  for (const stmt of ['fakeRepo.extra = () => null', 'Object.assign(fakeRepo, {})', "vi.mock('./x')", 'vi.useFakeTimers()']) {
    assert.ok(appendOnlyProblems(ref, `${ref}${stmt}\n`, rel).length > 0, stmt);
  }
  assert.deepEqual(appendOnlyProblems(ref, `${ref}export function fakeLog() { return [] }\n`, rel), []);
});

test('test-redundancy-reduce AC-16: a locked file that is not a script takes no insertion', () => {
  const rel = 'server/src/fixtures/x.json';
  assert.ok(appendOnlyProblems('{\n  "a": 1\n}\n', '{\n  "a": 1\n,"b": 2\n}\n', rel).length > 0);
  assert.deepEqual(appendOnlyProblems('{"a":1}\n', '{"a":1}\n', rel), []);
});

test('test-redundancy-reduce AC-19: wf start clears the previous item lock-appends.jsonl', () => {
  const root = makeRepo();
  write(root, '.claude/state/lock-appends.jsonl', '{"file":"old.test.mjs","agent":"implementer","sha":"abc","at":"t"}\n');
  wf(root, ['start', 'x', 'fix', 'auto']);
  assert.equal(existsSync(join(root, '.claude/state/lock-appends.jsonl')), false);
  rmSync(root, { recursive: true, force: true });
});

test('test-redundancy-reduce AC-14: the fold grep fails when the merge-base cannot be read', () => {
  const dir = 'server/src/orders';
  const fork = `${dir}/order.service.fork.spec.ts`;
  const root = makeRepo({
    [`${dir}/order.service.ts`]: 'export const s = 1;\n',
    [`${dir}/order.service.spec.ts`]: "it('a', () => {})\n",
  });
  write(root, fork, "it('b', () => {})\n");
  commitAll(root, 'item');
  git(root, ['branch', '-m', 'development', 'gone']);
  const added = [{ file: fork, line: 1, text: "it('b', () => {})" }];
  const greps = conventionGreps({ root, files: [], doc: '', tests: [], added });
  assert.ok(Array.isArray(greps.fold) && greps.fold.length > 0, JSON.stringify(greps.fold));
  const facts = { scope: 'specific', round: 1, tier: 'reduced', axes: [], files: [], commands: [], greps, db: { run: false, reason: 'x' }, weakened: 'clean', mutants: 'clean', specRows: 'clean', registry: 'clean', okfBundle: 'ok', lenses: [] };
  assert.equal(mechanicFailed(facts), true);
  rmSync(root, { recursive: true, force: true });
});
