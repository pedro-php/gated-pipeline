// Item token-ledger — AC-6 `roleOf({ main, agentType, description })`.
// Run: node --test .claude/hooks/token-ledger-role.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { roleOf } from './token-ledger.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const dash = (v) => (v === '—' || /^\(sem /.test(v) ? undefined : v);

for (const row of specRows('token-ledger', 'AC-6')) {
  test(`AC-6 ${row.ex}: ${row['arquivo']} ${row.agentType} / ${row.description}`, () => {
    const input = { main: row['arquivo'] === 'principal', agentType: dash(row.agentType), description: dash(row.description) };
    assert.equal(roleOf(input), row['esperado: papel']);
  });
}

test('AC-6 agentType outside ^[\\w.:-]{1,64}$ is unknown', () => {
  for (const agentType of ['has space', '', 'x'.repeat(65), 'a/b', undefined]) {
    assert.equal(roleOf({ main: false, agentType, description: 'whatever' }), 'unknown');
  }
});

test('AC-6 the lens that appears first in the description wins, case-insensitive', () => {
  assert.equal(roleOf({ main: false, agentType: 'validator-judge', description: 'Preflight then CONCURRENCY' }), 'validator-judge · preflight');
  assert.equal(roleOf({ main: false, agentType: 'validator-judge', description: 'CONCURRENCY and preflight' }), 'validator-judge · concurrency');
});

test('AC-6 a lens needs whole-word match (hyphen is part of the word)', () => {
  assert.equal(roleOf({ main: false, agentType: 'validator-judge', description: 'xcontract lens' }), 'validator-judge · ?');
  assert.equal(roleOf({ main: false, agentType: 'validator-judge', description: 'contract-tests lens' }), 'validator-judge · ?');
});

test('AC-6 other agent types never take a lens suffix', () => {
  assert.equal(roleOf({ main: false, agentType: 'test-writer', description: 'preflight lens' }), 'test-writer');
});

// pipeline-essencial AC-3: the depth recheck is launched as `validator-depth` (merged agent),
// so the ledger labels it by that agent type plus the lens named in the description.
test('AC-6 a depth recheck launched as validator-depth takes the lens suffix', () => {
  assert.equal(roleOf({ main: false, agentType: 'validator-depth', description: 'depth recheck' }), 'validator-depth · depth');
  assert.equal(roleOf({ main: false, agentType: 'validator-depth', description: 'spec-blind recheck' }), 'validator-depth · spec-blind');
});
