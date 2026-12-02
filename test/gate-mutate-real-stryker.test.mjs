// Item gate-mutate-reuse-speedup — AC-20, and premutate-server-rapido — AC-16: realStrykerFrom finds the
// REAL Stryker 10.1.1 (core, jest-runner and jest) under a directory's node_modules, and a directory
// without it makes the test go red with the reason, never a skip.
// Run: node --test .claude/hooks/gate-mutate-real-stryker.test.mjs
import { specRows } from './mutate-incremental-kit.test.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const STRYKER_VERSION = '10.1.1';

// Core, jest-runner and jest of `dir/node_modules`; throws when Stryker 10.1.1 is not there.
export function realStrykerFrom(dir) {
  const lib = join(dir, 'node_modules');
  const core = join(lib, '@stryker-mutator', 'core');
  const jestRunner = join(lib, '@stryker-mutator', 'jest-runner');
  const jest = join(lib, 'jest');
  const versionOf = (p) => {
    try {
      return JSON.parse(readFileSync(join(p, 'package.json'), 'utf8')).version;
    } catch {
      return null;
    }
  };
  const found = versionOf(core) === STRYKER_VERSION && versionOf(jestRunner) === STRYKER_VERSION && versionOf(jest) !== null;
  if (!found) throw new Error(`Stryker ${STRYKER_VERSION} not found in ${dir}`);
  return { core, jestRunner, jest };
}

const rows = Object.fromEntries(specRows('gate-mutate-reuse-speedup', 'AC-20').map((r) => [r.ex, r]));
const title = (ex) => `AC-20.${ex}: ${rows[ex]?.['shortcut']} → ${rows[ex]?.['expected']}`;

test(title('f'), () => {
  const empty = mkdtempSync(join(tmpdir(), 'real-stryker-empty-'));
  try {
    assert.throws(() => realStrykerFrom(empty), { message: `Stryker ${STRYKER_VERSION} not found in ${empty}` });
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

// ------------------------------------------------- premutate-server-rapido AC-16
const SLUG16 = 'premutate-server-rapido';
const rows16 = Object.fromEntries(specRows('premutate-server-rapido', 'AC-16').map((r) => [r.ex, r]));
const title16 = (ex) => `${SLUG16} AC-16.${ex}: ${rows16[ex]?.['fixture']} → ${rows16[ex]?.['expected: comparison with the full run']} (${rows16[ex]?.['expected: verdict of the static']}; ${rows16[ex]?.['expected: restricted run']})`;

test(title16('d'), () => {
  const empty = mkdtempSync(join(tmpdir(), 'real-stryker-empty-'));
  try {
    assert.throws(() => realStrykerFrom(empty), (e) => e.message.startsWith([...rows16.d['expected: comparison with the full run'].matchAll(/`([^`]+)`/g)].map((m) => m[1]).find((s) => s.startsWith('Stryker'))) && e.message.includes(empty));
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});
