// Fix heavy-step-queue, part D — with @swc/jest only transpiling, types are
// the typecheck step's job: the socket gains `npm --prefix socket run
// typecheck` over tsconfig.typecheck.json (specs, test-support, test-utils),
// the mechanic plans it like the server's (kind "typecheck", outside the heavy
// slot, every scope), and it exits 0 on the item's tree. AC-64 (both suites
// green under swc) is proven by the gate with scope all; its anchor here pins
// that planCommands plans both whole suites for that scope.
// Run: node --test .claude/hooks/heavy-socket-typecheck.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planCommands } from './gate-mechanic.mjs';

const SOCKET_TC = { pkg: 'socket', kind: 'typecheck', cmd: 'npm --prefix socket run typecheck' };

// --------------------------------------------------------------------- AC-64

test('AC-64: scope all with server and socket changed plans both whole suites (npm --prefix server test, npm --prefix socket test)', () => {
  const cmds = planCommands({ packages: ['server', 'socket'], scope: 'all', tests: [] });
  const tests = cmds.filter((c) => c.kind === 'test').map((c) => c.cmd);
  assert.ok(tests.includes('npm --prefix server test'), `server whole suite planned: ${JSON.stringify(tests)}`);
  assert.ok(tests.includes('npm --prefix socket test'), `socket whole suite planned: ${JSON.stringify(tests)}`);
});

// --------------------------------------------------------------------- AC-66

// Scope `none` is gone (pipeline-exemplos-autonomia AC-33): only the scopes that remain are planned here.
test('AC-66: planCommands plans npm --prefix socket run typecheck (kind typecheck) when socket changed, in specific and all — after its build, before its test — and not without socket', () => {
  for (const scope of ['specific', 'all']) {
    const cmds = planCommands({ packages: ['socket'], scope, tests: ['socket/src/a.spec.ts'] });
    const at = cmds.findIndex((c) => c.cmd === SOCKET_TC.cmd);
    assert.ok(at !== -1, `${scope}: socket typecheck planned — ${JSON.stringify(cmds)}`);
    assert.deepEqual(
      { pkg: cmds[at].pkg, kind: cmds[at].kind, cmd: cmds[at].cmd },
      SOCKET_TC,
      `${scope}: socket typecheck is kind "typecheck"`,
    );
    assert.equal(cmds.filter((c) => c.cmd === SOCKET_TC.cmd).length, 1, `${scope}: planned once`);
    const build = cmds.findIndex((c) => c.pkg === 'socket' && c.kind === 'build');
    assert.ok(build !== -1 && build < at, `${scope}: after the socket build`);
    const testAt = cmds.findIndex((c) => c.pkg === 'socket' && c.kind === 'test');
    assert.ok(testAt > at, `${scope}: before the socket test`);
  }
  // Without socket among the changed packages it is not planned.
  for (const scope of ['specific', 'all']) {
    const cmds = planCommands({ packages: ['server', 'frontend'], scope, tests: ['server/src/a.spec.ts'] });
    assert.equal(cmds.some((c) => c.cmd === SOCKET_TC.cmd), false, `${scope}: no socket, no socket typecheck`);
    assert.ok(cmds.some((c) => c.cmd === 'npm --prefix server run typecheck'), `${scope}: the server typecheck stays`);
  }
});
