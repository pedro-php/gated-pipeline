// Pins the mobile-platform lens and the native axis in the pipeline docs and lens lists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { effortOf } from './agent-effort.mjs';
import { appendLensRun, FOLDABLE_LENSES } from './gate-stats.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

test('mobile-expo-fundacao AC-12 docs name the mobile-platform lens', () => {
  for (const p of [
    '.claude/skills/_pipeline/stages/validation-judges.md',
    '.claude/skills/_pipeline/stages/validation.md',
    '.claude/skills/_pipeline/stages/mechanic-integrity.md',
    '.claude/agents/validator-judge.md',
  ]) assert.match(read(p), /mobile-platform/, p);
});

test('mobile-expo-fundacao AC-16 docs name the native axis', () => {
  for (const p of [
    '.claude/skills/_pipeline/stages/validation.md',
    '.claude/skills/hotfix/SKILL.md',
    'CLAUDE.md',
  ]) assert.match(read(p), /\bnative\b/, p);
});

test('mobile-expo-fundacao AC-12 effortOf knows the lens, the ledger accepts it, it is not foldable', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'mlens-'));
  mkdirSync(join(tmp, '.claude', 'agents'), { recursive: true });
  writeFileSync(join(tmp, '.claude', 'agents', 'validator-judge.md'), '---\nname: validator-judge\nmodel: sonnet\neffort: high\n---\n### LENS: mobile-platform\n\nFixture lens.\n');
  // pipeline-essencial AC-3.h: the lens role is named `lens:mobile-platform` (launched as validator-judge).
  assert.equal(effortOf(tmp, 'lens:mobile-platform'), 'high');
  const r = appendLensRun(tmp, { slug: 'x', round: 1, lens: 'mobile-platform', tier: 'full' });
  assert.ok(!r?.skipped, JSON.stringify(r));
  assert.ok(!FOLDABLE_LENSES.includes('mobile-platform'));
});
