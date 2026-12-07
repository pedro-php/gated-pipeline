// Fix test-redundancy-reduce — preflight fixes: AC-4 helper identity (describe-scoped
// initializers, nested lookups on the before side).
// The locked test-redundancy-registry.test.mjs cannot take an append, so these live here.
// Run: node --test .claude/hooks/test-redundancy-preflight.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import * as tw from './test-weight.mjs';

const USE = "it('uses', () => { expect(makeService()).toBeTruthy() })";
const SVC = 'function makeService() { return new S(fakeRepo()) }';
const REPO = 'function fakeRepo() { return { find: () => null } }';
const IMP = (names) => `import { ${names} } from './test-utils/h'`;

test('test-redundancy-reduce AC-4: a helper read through a describe-scoped initializer is compared', () => {
  const P = 'src/x.spec.ts';
  const H = 'src/test-utils/h.ts';
  const scoped = "describe('g', () => { const svc = makeService(); it('uses', () => { expect(svc).toBeTruthy() }) })";
  const head = "import { describe, it, expect } from 'vitest'";
  const before = { [P]: `${head}\n${REPO}\n${SVC}\n${scoped}` };
  const after = { [P]: `${head}\n${IMP('makeService, fakeRepo')}\n${scoped}` };
  const harness = `export function fakeRepo() { return { find: () => ({}) } }\nexport ${SVC}`;
  const readAfter = (p) => (p === H ? harness : null);
  assert.deepEqual(tw.comparePilot(before, after, { readBefore: () => null, readAfter, helpers: () => true }), ['helper changed: fakeRepo']);
});

test('test-redundancy-reduce AC-4: the before side follows a nested helper from the file where the name was found', () => {
  const P = 'src/x.spec.ts';
  const H = 'src/test-utils/h.ts';
  const file = `import { it, expect } from 'vitest'\n${IMP('makeService')}\n${USE}`;
  const harnessOf = (found) =>
    `export function fakeRepo() { return { find: () => ${found} } }\nexport function makeService() { return new S(fakeRepo()) }`;
  const readBefore = (p) => (p === H ? harnessOf('null') : null);
  const readAfter = (p) => (p === H ? harnessOf('({})') : null);
  assert.deepEqual(tw.comparePilot({ [P]: file }, { [P]: file }, { readBefore, readAfter, helpers: () => true }), ['helper changed: fakeRepo']);
});
