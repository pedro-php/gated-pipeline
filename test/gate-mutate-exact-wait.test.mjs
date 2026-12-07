// pipeline-essentials AC-1.g: the directed hunt is gone. `gate-mutate --target`
// (and `--exact`, which only worked with it) left the code, so the waits, the
// phantom-retry handling and the report put-back of an --exact run that this file
// used to pin no longer exist. What stays pinned: the flags are not in the hook nor
// in the protocol skills, while gate-mutate.mjs itself is still there.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-exact-wait.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOKS = fileURLToPath(new URL('.', import.meta.url));
const ROOT = join(HOOKS, '..', '..');
const GATE_MUTATE = join(HOOKS, 'gate-mutate.mjs');

const filesUnder = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? filesUnder(p) : [p];
  });

test('pipeline-essentials AC-1.g: gate-mutate.mjs is present and has no --target and no --exact text', () => {
  assert.equal(existsSync(GATE_MUTATE), true, 'gate-mutate.mjs is still there');
  const src = readFileSync(GATE_MUTATE, 'utf8');
  assert.equal(src.includes('--target'), false, 'no --target in gate-mutate.mjs');
  assert.equal(src.includes('--exact'), false, 'no --exact in gate-mutate.mjs');
});

test('pipeline-essentials AC-1.g: no file under .claude/skills/ mentions --target', () => {
  const hits = filesUnder(join(ROOT, '.claude', 'skills')).filter((f) => readFileSync(f, 'utf8').includes('--target'));
  assert.deepEqual(hits, [], `--target still in: ${hits.join(', ')}`);
});
