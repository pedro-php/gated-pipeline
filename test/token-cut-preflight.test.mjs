// Preflight regressions of token-cut-stage-session-slices-effort.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/token-cut-preflight.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { bashOutputRewrite } from './bash-output-filter.mjs';
import { cleanup } from './token-diet-kit.test.mjs';
import { capRoot, hookInput } from './token-cut-kit.test.mjs';

after(cleanup);

for (const command of ['if cd /tmp; then ls; fi', 'time cd server', 'command cd server', 'while true; do cd /tmp; done', 'ls && { cd /tmp; }']) {
  test(`AC-10: cd behind a keyword is not cut (${command})`, () => {
    const root = capRoot();
    const v = bashOutputRewrite(command, hookInput(command, { root }));
    assert.equal(v.rewrite, false, JSON.stringify(v));
  });
}

test('AC-10: a leading cd <dir> && is still cut', () => {
  const root = capRoot();
  const command = 'cd . && ls';
  assert.equal(bashOutputRewrite(command, hookInput(command, { root })).kind, 'cap');
});
