// Fix test-redundancy-reduce, gate round 1 — regression tests for renamed test
// files (AC-9 row i, AC-12): a test file the item renamed is a new file, for the
// fold and for the `*.mutants.*` name check, whether the rename is committed,
// only staged or only on disk. A pure rename has no added line.
// Run: node --test .claude/hooks/test-redundancy-rename.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, renameSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { addedLines, conventionGreps } from './gate-mechanic.mjs';

const VCS = '/usr/bin/git';
const OLD = 'server/src/orders/order.service.provider.spec.ts';
const NEW = 'server/src/orders/order.service.supplier.spec.ts';
const hit = (n) => `new test file in a module with tests: ${NEW} → server/src/orders/order.service (${n} existing)`;

function repo() {
  const root = mkdtempSync(join(tmpdir(), 'rename-fold-'));
  const g = (...a) => execFileSync(VCS, a, { cwd: root, stdio: 'pipe' }).toString();
  g('init', '-q', '-b', 'development');
  g('config', 'user.email', 't@t');
  g('config', 'user.name', 't');
  mkdirSync(join(root, 'server/src/orders'), { recursive: true });
  writeFileSync(join(root, 'server/src/orders/order.service.ts'), 'export const x = 1;\n');
  writeFileSync(join(root, 'server/src/orders/order.service.spec.ts'), 'it("base", () => { expect(1).toBe(1); });\n');
  writeFileSync(join(root, OLD), ['it("p1", () => { expect(1).toBe(1); });', 'it("p2", () => { expect(2).toBe(2); });', ''].join('\n'));
  g('add', '-A');
  g('commit', '-qm', 'base');
  g('checkout', '-q', '-b', 'feature');
  return { root, g };
}

const greps = (root, files = [NEW]) => conventionGreps({ root, files, doc: '', tests: [], added: addedLines(root) });

function withRepo(fn) {
  const r = repo();
  try {
    fn(r);
  } finally {
    rmSync(r.root, { recursive: true, force: true });
  }
}

test('test-redundancy-reduce AC-9.i (control): a brand-new file in the module is a fold hit', () =>
  withRepo(({ root, g }) => {
    writeFileSync(join(root, NEW), 'it("n", () => { expect(9).toBe(9); });\n');
    g('add', '-A');
    g('commit', '-qm', 'new');
    assert.deepEqual(greps(root).fold, [hit(2)]);
  }));

test('test-redundancy-reduce AC-9.i: a rename with a line added is a fold hit', () =>
  withRepo(({ root, g }) => {
    g('mv', OLD, NEW);
    appendFileSync(join(root, NEW), 'it("p3", () => { expect(3).toBe(3); });\n');
    g('add', '-A');
    g('commit', '-qm', 'rename+edit');
    assert.deepEqual(greps(root).fold, [hit(1)]);
  }));

test('test-redundancy-reduce AC-9.i: a pure rename, committed, is a fold hit', () =>
  withRepo(({ root, g }) => {
    g('mv', OLD, NEW);
    g('commit', '-qm', 'rename');
    assert.deepEqual(greps(root).fold, [hit(1)]);
  }));

test('test-redundancy-reduce AC-9.i: a pure rename, only staged, is a fold hit', () =>
  withRepo(({ root, g }) => {
    g('mv', OLD, NEW);
    assert.deepEqual(greps(root).fold, [hit(1)]);
  }));

test('test-redundancy-reduce AC-9.i (control): a pure rename only on disk (the new name untracked) is a fold hit', () =>
  withRepo(({ root }) => {
    renameSync(join(root, OLD), join(root, NEW));
    assert.deepEqual(greps(root).fold, [hit(1)]);
  }));

test('test-redundancy-reduce AC-12: a test file renamed to a `*.mutants.*` name is a mutant-name hit', () =>
  withRepo(({ root, g }) => {
    const MUT = 'server/src/orders/order.service.mutants.spec.ts';
    g('mv', OLD, MUT);
    g('commit', '-qm', 'rename to mutants');
    assert.deepEqual(greps(root, [MUT]).mutantNames, [`mutants name: ${MUT}`]);
  }));

test('test-redundancy-reduce AC-12: a `*.mutants.*` file of the merge-base the item edits is no hit; the one it renamed in is', () =>
  withRepo(({ root, g }) => {
    const KEPT = 'server/src/orders/order.service.mutants.spec.ts';
    const MUT = 'server/src/orders/order.service.other-mutants.spec.ts';
    writeFileSync(join(root, KEPT), 'it("k", () => { expect(1).toBe(1); });\n');
    g('add', '-A');
    g('commit', '-qm', 'base mutants');
    g('branch', '-f', 'development', 'HEAD');
    appendFileSync(join(root, KEPT), 'it("k2", () => { expect(2).toBe(2); });\n');
    g('mv', OLD, MUT);
    g('commit', '-qam', 'edit + rename');
    assert.deepEqual(greps(root, [KEPT, MUT]).mutantNames, [`mutants name: ${MUT}`]);
  }));
