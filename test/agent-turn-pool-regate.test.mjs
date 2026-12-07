// Fix: agent-turn-pool-regate — the hooks suite passes with any MEMORY.md on
// the machine: pl-docs.test.mjs never reads homedir() nor the user's MEMORY.md.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/agent-turn-pool-regate.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const PL_DOCS = join(HOOKS, 'pl-docs.test.mjs');

test('AC-1: pl-docs.test.mjs text reads neither homedir( nor MEMORY.md', () => {
  const text = readFileSync(PL_DOCS, 'utf8');
  assert.equal(text.includes('homedir('), false, 'pl-docs.test.mjs must not call homedir(');
  assert.equal(text.includes('MEMORY.md'), false, 'pl-docs.test.mjs must not mention MEMORY.md');
});
