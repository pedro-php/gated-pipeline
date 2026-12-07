// Fix test-redundancy-reduce, gate round 1 — regression test for module entries
// of the registry (AC-5): a `module: true` entry declares a module and asks no
// harness import of the area files.
// Run: node --test .claude/hooks/test-redundancy-webhooks-module.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { harnessHits } from './test-weight.mjs';

test('test-redundancy-reduce AC-5.a: a `module: true` entry asks no harness import of its files; a group entry still does', () => {
  const files = { 'a/test-utils/h.ts': 'export const h = 1;\n', 'a/x.area.spec.ts': "it('a', () => {});\n" };
  const entry = { files: 'a/x.area*.spec.ts', harness: 'a/test-utils/h.ts' };
  assert.deepEqual(harnessHits(files, JSON.stringify([{ ...entry, module: true, helpers: true }])), []);
  assert.deepEqual(harnessHits(files, JSON.stringify([{ ...entry, helpers: true }])), ['no harness: a/x.area.spec.ts']);
  // The harness itself must still exist for a module entry.
  assert.deepEqual(harnessHits({ 'a/x.area.spec.ts': '' }, JSON.stringify([{ ...entry, module: true }])), ['harness missing: a/test-utils/h.ts']);
});
