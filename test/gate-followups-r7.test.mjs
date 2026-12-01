// Fix gate-followups — Defeito 2, R-7: no hook test reads the user's home.
// ∀ file `.claude/hooks/*.test.mjs` except this one (the file that holds the
// test of this rule) and `agent-turn-pool-regate.test.mjs` (whose AC-1 only asserts that
// pl-docs.test.mjs does NOT call homedir()): it neither calls `homedir()` nor cites `.claude/projects/`.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-followups-r7.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const EXEMPT = new Set([basename(SELF), 'agent-turn-pool-regate.test.mjs']);
const HOOKS = dirname(SELF);

const CALLS_HOMEDIR = /\bhomedir\s*\(/;
const CITES_PROJECTS = '.claude/projects/';

test('R-7: no .claude/hooks/*.test.mjs (but this one) calls homedir() or cites .claude/projects/', () => {
  const files = readdirSync(HOOKS).filter((f) => f.endsWith('.test.mjs') && !EXEMPT.has(f));
  assert.ok(files.length > 10, `the hook suite is there: ${files.length} files`);
  const offenders = [];
  for (const f of files) {
    const text = readFileSync(join(HOOKS, f), 'utf8');
    if (CALLS_HOMEDIR.test(text)) offenders.push(`${f}: homedir()`);
    if (text.includes(CITES_PROJECTS)) offenders.push(`${f}: ${CITES_PROJECTS}`);
  }
  assert.deepEqual(offenders, [], 'hook tests that depend on the machine home');
});
