// Fix e2e-stack-heavy-queue AC-11 — the CI rule of guard-heavy.mjs also covers `env CI=1`,
// `export CI=1`, and any path ending in scripts/e2e/run.mjs.
// Run: node --test .claude/hooks/guard-heavy-ci-forms.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { denyReason } from './guard-heavy.mjs';

const DENIED = [
  'env CI=1 node scripts/e2e/run.mjs',
  'export CI=1; node scripts/e2e/run.mjs',
  'export CI=1 && node scripts/e2e/run.mjs',
  'CI=1 node /abs/path/scripts/e2e/run.mjs',
  'CI=true node ./scripts/e2e/run.mjs --keep',
  'env FOO=1 CI=1 node scripts/e2e/run.mjs',
];
for (const cmd of DENIED) {
  test(`e2e-stack-heavy-queue AC-11: ${cmd} is denied`, () => {
    const reason = denyReason(cmd);
    assert.ok(reason && reason.includes('Setting CI on the e2e stack'), `${cmd} → ${reason}`);
  });
}

const ALLOWED = ['node scripts/e2e/run.mjs', 'node /abs/scripts/e2e/run.mjs --keep', 'env FOO=1 node scripts/e2e/run.mjs', 'export FOO=1 && node scripts/e2e/run.mjs'];
for (const cmd of ALLOWED) {
  test(`e2e-stack-heavy-queue AC-11: ${cmd} is not denied by the CI rule`, () => {
    assert.equal(denyReason(cmd), null);
  });
}

test('e2e-stack-heavy-queue AC-11: CI=1 on another command is not denied by the CI rule', () => {
  assert.equal(denyReason('CI=1 npm --prefix server run lint'), null);
});
