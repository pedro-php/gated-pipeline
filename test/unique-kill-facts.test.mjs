// Fix test-redundancy-reduce (AC-27): uniqueKillFacts reads the names of every test
// of the package at the merge-base, so a test moved by the fold is old.
// Run: node --test .claude/hooks/unique-kill-facts.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { uniqueKillFacts } from './gate-mechanic.mjs';

const mutant = (id, killedBy) => ({
  id,
  mutatorName: 'Mut',
  replacement: id,
  status: 'Killed',
  location: { start: { line: 1, column: 1 }, end: { line: 1, column: 9 } },
  killedBy,
  coveredBy: killedBy,
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'ukf-'));
  const sh = (...a) => execFileSync('/usr/bin/git', ['-C', root, ...a], { stdio: 'pipe' }).toString().trim();
  const put = (rel, text) => {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  sh('init', '-q');
  sh('config', 'user.email', 't@t');
  sh('config', 'user.name', 't');
  put('server/src/x.ts', 'export const contaId = 1;\n');
  put('server/src/y.spec.ts', "it('old one', () => {});\n");
  put('server/src/x.mutantes.spec.ts', "it('moved x', () => {});\n");
  sh('add', '-A');
  sh('commit', '-qm', 'base');
  const baseSha = sh('rev-parse', 'HEAD');
  rmSync(join(root, 'server/src/x.mutantes.spec.ts'));
  put('server/src/x.spec.ts', "it('moved x', () => {});\nit('brand new', () => {});\n");
  return { root, baseSha, put };
}

const report = (extraTests = []) =>
  JSON.stringify({
    schemaVersion: '2',
    thresholds: { high: 80, low: 60 },
    files: { 'src/x.ts': { language: 'typescript', source: '', mutants: [mutant('m1', ['t0', 't1', ...extraTests.map((t) => t.id)])] } },
    testFiles: {
      'src/y.spec.ts': { tests: [{ id: 't0', name: 'old one' }] },
      'src/x.spec.ts': { tests: [{ id: 't1', name: 'moved x' }, ...extraTests] },
    },
  });

test('test-redundancy-reduce AC-27: a test moved from a file deleted by the fold is old, not a redundant new test', () => {
  const { root, baseSha, put } = setup();
  try {
    put('server/reports/mutation/mutation.json', report());
    const lines = uniqueKillFacts(root, ['server/src/x.ts', 'server/src/x.spec.ts'], 'exemplo-item', baseSha);
    assert.deepEqual(lines, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('test-redundancy-reduce AC-27: a genuinely new redundant test is still reported', () => {
  const { root, baseSha, put } = setup();
  try {
    put('server/reports/mutation/mutation.json', report([{ id: 't2', name: 'brand new' }]));
    const lines = uniqueKillFacts(root, ['server/src/x.ts', 'server/src/x.spec.ts'], 'exemplo-item', baseSha);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /teste redundante.*brand new/);
    assert.ok(!lines[0].includes('moved x'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
