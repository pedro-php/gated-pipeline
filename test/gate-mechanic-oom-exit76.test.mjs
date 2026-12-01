// Refute R1: a gate-mutate that ran out of memory (exit 76, no JSON) must not read Mutants: clean.
// Run: node --test .claude/hooks/gate-mechanic-oom-exit76.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOKS = process.env.HOOKS_DIR ?? dirname(fileURLToPath(import.meta.url));

test('R1: Mutants line of a gate-mutate that exited 76 (out of memory, no JSON) is not clean', async () => {
  const { summarizeMutants } = await import(join(HOOKS, 'gate-mechanic.mjs'));
  const line = summarizeMutants({ exit: 76, json: null, stderr: 'gate-mutate: ran out of memory with a single mutated file: server/src/a.ts, run it again' });
  assert.notEqual(line, 'clean', 'mutation step never finished but FACTS say: ' + line);
});

// ---- the mechanic itself, when its gate-mutate ends with 76

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { scrubEnv, tmp } from './heavy-kit.mjs';
import { flowRepo, startOwner, exitOf, cleanup, stateOf } from './heavy-preempt-gate-kit.mjs';

// A Stryker whose pass 1 (GATE_MUTATE_STATIC=ignore) leaves one static mutant `Ignored` on line 2 of
// src/a.ts (the mechanic fixture's changed line) and whose pass 2 runs out of memory: one mutated
// file, so gate-mutate ends with 76. Every call is logged to FAKE_LOG (pid for the kit's cleanup).
function oomStryker() {
  return [
    "import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';",
    "if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, JSON.stringify({ pid: process.pid, ev: 'start', pass: process.env.GATE_MUTATE_PASS ?? null }) + '\\n');",
    "if (process.env.GATE_MUTATE_STATIC === 'ignore') {",
    "  const m = { id: '1', mutatorName: 'NumericLiteral', replacement: '0', static: true, status: 'Ignored', statusReason: 'Static mutant (and \"ignoreStatic\" was enabled)', testsCompleted: 0, location: { start: { line: 2, column: 18 }, end: { line: 2, column: 19 } } };",
    "  mkdirSync('reports/mutation', { recursive: true });",
    "  writeFileSync('reports/mutation/mutation.json', JSON.stringify({ schemaVersion: '1', thresholds: { high: 80, low: 60 }, files: { 'src/a.ts': { language: 'typescript', source: '', mutants: [m] } }, testFiles: {} }));",
    "  process.exit(0);",
    "}",
    "process.stdout.write('ran out of memory\\n');",
    "process.exit(1);",
    '',
  ].join('\n');
}

test('premutate-server-rapido AC-9: a gate-mutate out of memory with a single mutated file (exit 76) ends the mechanic with 76 — no FACTS, no state', { timeout: 300000 }, async () => {
  scrubEnv();
  const repo = flowRepo('mechanic');
  try {
    const fake = join(tmp('pmr-oom-fake-'), 'oom-stryker.mjs');
    writeFileSync(fake, oomStryker());
    const outDir = join(repo.root, '.claude', 'state', 'out');
    const outFiles = () => (existsSync(outDir) ? readdirSync(outDir).sort() : []);
    const gateBefore = JSON.stringify(stateOf(repo.root).gate ?? null);
    const outBefore = outFiles();
    const owner = startOwner(repo, 'mechanic', { GATE_STRYKER_CMD: fake });
    const exited = await exitOf(owner, 240000);
    assert.ok(exited, `the mechanic exits: ${owner.stderr().slice(-1200)}`);
    const log = join(repo.root, 'fake.log');
    const passes = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).pass) : [];
    assert.deepEqual(passes, ['1', '2'], 'fixture: pass 1 judged, pass 2 ran out of memory');
    assert.equal(owner.code, 76, `exit 76, not FACTS of a finished round: ${owner.stderr().slice(-1200)}`);
    assert.equal(owner.stdout(), '', 'no FACTS printed');
    assert.ok(owner.stderr().includes('ran out of memory with a single mutated file'), 'the gate-mutate line reaches the mechanic stderr');
    assert.deepEqual(outFiles(), outBefore, 'no FACTS file written');
    assert.equal(JSON.stringify(stateOf(repo.root).gate ?? null), gateBefore, 'state.gate untouched: the round is not counted');
  } finally {
    cleanup(repo);
  }
});
