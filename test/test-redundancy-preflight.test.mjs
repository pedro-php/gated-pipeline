// Fix test-redundancy-reduce — preflight fixes: AC-4 helper identity (describe-scoped
// initializers, nested lookups on the before side) and AC-6 (the fixed list of 13 files).
// The locked test-redundancy-registry.test.mjs cannot take an append, so these live here.
// Run: node --test .claude/hooks/test-redundancy-preflight.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as tw from './test-weight.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const REPORT = resolve(ROOT, 'docs/reports/2026-10-20-redundancia-dos-testes.md');

const USE = "it('usa', () => { expect(makeService()).toBeTruthy() })";
const SVC = 'function makeService() { return new S(fakeRepo()) }';
const REPO = 'function fakeRepo() { return { find: () => null } }';
const IMP = (names) => `import { ${names} } from './test-utils/h'`;

test('test-redundancy-reduce AC-4: a helper read through a describe-scoped initializer is compared', () => {
  const P = 'src/x.spec.ts';
  const H = 'src/test-utils/h.ts';
  const scoped = "describe('g', () => { const svc = makeService(); it('usa', () => { expect(svc).toBeTruthy() }) })";
  const head = "import { describe, it, expect } from 'vitest'";
  const before = { [P]: `${head}\n${REPO}\n${SVC}\n${scoped}` };
  const after = { [P]: `${head}\n${IMP('makeService, fakeRepo')}\n${scoped}` };
  const harness = `export function fakeRepo() { return { find: () => ({}) } }\nexport ${SVC}`;
  const readAfter = (p) => (p === H ? harness : null);
  assert.deepEqual(tw.comparePilot(before, after, { readBefore: () => null, readAfter, helpers: () => true }), ['auxiliar mudou: fakeRepo']);
});

test('test-redundancy-reduce AC-4: the before side follows a nested helper from the file where the name was found', () => {
  const P = 'src/x.spec.ts';
  const H = 'src/test-utils/h.ts';
  const file = `import { it, expect } from 'vitest'\n${IMP('makeService')}\n${USE}`;
  const harnessOf = (found) =>
    `export function fakeRepo() { return { find: () => ${found} } }\nexport function makeService() { return new S(fakeRepo()) }`;
  const readBefore = (p) => (p === H ? harnessOf('null') : null);
  const readAfter = (p) => (p === H ? harnessOf('({})') : null);
  assert.deepEqual(tw.comparePilot({ [P]: file }, { [P]: file }, { readBefore, readAfter, helpers: () => true }), ['auxiliar mudou: fakeRepo']);
});

test('test-redundancy-reduce AC-6: the report lists each of the 13 mutant and gate files exactly once', () => {
  const FILES = [
    'frontend/src/usuario/HomePage.escopo-assigned.mutantes.test.tsx',
    'frontend/src/usuario/HomePage.numeros-whatsapp.mutantes.test.tsx',
    'server/src/chat/conversation.service.mutantes.spec.ts',
    'server/src/chat/ingestion.service.mutantes.spec.ts',
    'server/src/chat/ingestion.service.mutants.spec.ts',
    'server/src/chat/ingestion.integracoes-webhooks.gate.spec.ts',
    'server/src/webhooks/webhooks.captura-mutantes.spec.ts',
    'server/src/webhooks/webhooks.captura-mutantes-2.spec.ts',
    'server/src/webhooks/webhooks.entrega-mutantes.spec.ts',
    'server/src/webhooks/webhooks.servico-mutantes.spec.ts',
    'server/src/webhooks/webhooks.servico-mutantes-2.spec.ts',
    'server/src/webhooks/webhooks.integracoes-webhooks.gate.spec.ts',
    'server/src/webhooks/webhooks.integracoes-webhooks.gate.db-spec.ts',
  ];
  assert.ok(existsSync(REPORT), 'the report exists');
  const lines = readFileSync(REPORT, 'utf8').split('\n');
  for (const f of FILES) {
    const at = lines.filter((l) => l.startsWith(`- \`${f}\` — `));
    assert.equal(at.length, 1, `${f} appears once`);
    assert.match(at[0], /— (juntado em `[^`]+`|não juntável — \S.*)$/, `${f} has a destination or a reason`);
  }
});
