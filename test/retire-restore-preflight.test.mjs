// Feature retire-restore-complete — preflight fixes: the `merge undone` justification needs the
// base block of every member (AC-7); a present, unkept candidate is accused with no evidence file (AC-4).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/retire-restore-preflight.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import * as retire from './retire.mjs';
import { wf, write } from './test-kit.mjs';
import { DEMO_SPEC, planLine, walkRetireTo, measureRepo } from './retire-lane-kit.mjs';

const stateOf = (root) => wf(root, ['get']).json;

test('retire-restore-complete AC-4 a present unkept candidate is accused with no evidence file', () => {
  const root = measureRepo({ [DEMO_SPEC]: "describe('DemoService', () => {\n  it('adds two values', () => {});\n  it('adds three values', () => {});\n});\n" });
  walkRetireTo(root, 'tests', { plan: [planLine({ id: 'P-1' })] });
  rmSync(retire.retireEvidencePath(root), { force: true });
  const problems = retire.retireProblems(root, stateOf(root), retire.retireDeps);
  assert.ok(problems.some((x) => /P-1: in the plan, present and not kept/.test(x)), JSON.stringify(problems));
});

test('retire-restore-complete AC-7 a restored group whose members were gutted is not justified', () => {
  const base = "describe('DemoService', () => {\n  it('adds two values', () => { expect(1).toBe(1); });\n  it('adds three values', () => { expect(2).toBe(2); });\n});\n";
  const root = measureRepo({ [DEMO_SPEC]: base });
  walkRetireTo(root, 'tests', { plan: [planLine({ id: 'P-1', action: 'combine G-1', title: 'DemoService adds two values' }), planLine({ id: 'P-2', action: 'combine G-1', title: 'DemoService adds three values' })] });
  const table = "describe('DemoService', () => {\n  it.each(['adds two values', 'adds three values'])('%s', (t) => { expect(t).toBeTruthy(); });\n});\n";
  const gutted = "describe('DemoService', () => {\n  it('adds two values', () => {});\n  it('adds three values', () => {});\n});\n";
  const evp = retire.retireEvidencePath(root);
  write(root, evp.replace(`${root}/`, ''), JSON.stringify({ slug: 'cleanup-demo', verdicts: {}, testLines: {}, kept: [{ id: 'P-1', key: 'k1', reason: 'gate' }, { id: 'P-2', key: 'k2', reason: 'gate' }] }));
  const justify = retire.retireJustifier(root, stateOf(root));
  const hit = { kind: 'test-removed', path: DEMO_SPEC, line: 2, text: '' };
  assert.equal(justify(hit, table, gutted), null);
  assert.equal(justify(hit, table, base), 'merge undone: G-1');
});
