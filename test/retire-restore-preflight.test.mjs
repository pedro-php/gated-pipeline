// Feature retire-restore-completo — preflight fixes: the `fusão desfeita` justification needs the
// base block of every member (AC-7); a present, unkept candidate is accused with no evidence file (AC-4).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/retire-restore-preflight.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import * as retire from './retire.mjs';
import { wf, write } from './test-kit.mjs';
import { DEMO_SPEC, planLine, walkRetireTo, measureRepo } from './retire-lane-kit.mjs';

const stateOf = (root) => wf(root, ['get']).json;

test('retire-restore-completo AC-4 a present unkept candidate is accused with no evidence file', () => {
  const root = measureRepo({ [DEMO_SPEC]: "describe('DemoService', () => {\n  it('soma dois valores', () => {});\n  it('soma três valores', () => {});\n});\n" });
  walkRetireTo(root, 'tests', { plan: [planLine({ id: 'P-1' })] });
  rmSync(retire.retireEvidencePath(root), { force: true });
  const problems = retire.retireProblems(root, stateOf(root), retire.retireDeps);
  assert.ok(problems.some((x) => /P-1: no plano, presente e não mantido/.test(x)), JSON.stringify(problems));
});

test('retire-restore-completo AC-7 a restored group whose members were gutted is not justified', () => {
  const base = "describe('DemoService', () => {\n  it('soma dois valores', () => { expect(1).toBe(1); });\n  it('soma três valores', () => { expect(2).toBe(2); });\n});\n";
  const root = measureRepo({ [DEMO_SPEC]: base });
  walkRetireTo(root, 'tests', { plan: [planLine({ id: 'P-1', action: 'fundir G-1', title: 'DemoService soma dois valores' }), planLine({ id: 'P-2', action: 'fundir G-1', title: 'DemoService soma três valores' })] });
  const table = "describe('DemoService', () => {\n  it.each(['soma dois valores', 'soma três valores'])('%s', (t) => { expect(t).toBeTruthy(); });\n});\n";
  const gutted = "describe('DemoService', () => {\n  it('soma dois valores', () => {});\n  it('soma três valores', () => {});\n});\n";
  const evp = retire.retireEvidencePath(root);
  write(root, evp.replace(`${root}/`, ''), JSON.stringify({ slug: 'limpa-demo', verdicts: {}, testLines: {}, kept: [{ id: 'P-1', key: 'k1', reason: 'portão' }, { id: 'P-2', key: 'k2', reason: 'portão' }] }));
  const justify = retire.retireJustifier(root, stateOf(root));
  const hit = { kind: 'test-removed', path: DEMO_SPEC, line: 2, text: '' };
  assert.equal(justify(hit, table, gutted), null);
  assert.equal(justify(hit, table, base), 'fusão desfeita: G-1');
});
