// Refute R2: the gate-progress reporter must not cost quadratic time in the mutant count.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/stryker-progress-reporter-scale.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = process.env.HOOKS_DIR ?? dirname(fileURLToPath(import.meta.url));
const temps = [];
after(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true })));
const logger = { debug() {}, info() {}, warn() {}, error() {}, trace() {}, isDebugEnabled: () => false };

async function drive(n) {
  const mod = await import(join(HERE, 'stryker-progress-reporter.mjs'));
  const Cls = mod.strykerPlugins.find((p) => p.name === 'gate-progress').injectableClass;
  const root = mkdtempSync(join(tmpdir(), 'gp-scale-'));
  temps.push(root);
  mkdirSync(join(root, '.claude', 'state'), { recursive: true });
  process.env.GATE_MUTATE_PROGRESS = join(root, '.claude', 'state', 'mutate-progress.json');
  process.env.GATE_MUTATE_PASS = '1';
  const r = new Cls(logger);
  const tests = Array.from({ length: 60 }, (_, i) => ({ id: String(i), fileName: 'server/src/some/where/a' + i + '.spec.ts', name: 'case number ' + i + ' does something' }));
  r.onDryRunCompleted({ result: { tests } });
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < n; i++) {
    r.onMutantTested({ id: String(i), fileName: 'server/src/f' + (i % 50) + '.ts', mutatorName: 'ConditionalExpression', replacement: 'true', location: { start: { line: i + 1, column: 1 }, end: { line: i + 1, column: 9 } }, status: 'Killed', static: false, testsCompleted: 3, killedBy: ['1'], coveredBy: tests.map((t) => t.id), duration: 12 });
  }
  return Number(process.hrtime.bigint() - t0) / 1e6;
}

// Fastest of `runs` drives: the minimum filters scheduler noise from parallel load, so the
// growth check compares the work done, not how busy the machine was.
async function fastest(n, runs) {
  let best = Infinity;
  for (let i = 0; i < runs; i++) best = Math.min(best, await drive(n));
  return best;
}

test('R2: recording mutants in the progress file stays under 5 s for N=1000 and grows near-linearly (fastest of 5, N=2000 vs 250 under 32x)', { timeout: 300000 }, async () => {
  // Absolute bound first: a quadratic writer takes 15-25 s here and fails before any repeat run.
  const once = await drive(1000);
  assert.ok(once < 5000, '1000 mutants took ' + once.toFixed(0) + ' ms');
  // Growth on 8x the mutants: a linear writer measures about 5-8x alone and up to about 17x
  // under 12 parallel runs (GC, memory pressure); a quadratic one measures about 64-72x.
  // 32 sits far from both.
  const small = await fastest(250, 5);
  const large = await fastest(2000, 5);
  assert.ok(large / small < 32, 'fastest-of-5 time ratio 2000/250 is ' + (large / small).toFixed(2) + ' (' + small.toFixed(1) + ' ms vs ' + large.toFixed(1) + ' ms; linear is about 8, quadratic about 64)');
});
