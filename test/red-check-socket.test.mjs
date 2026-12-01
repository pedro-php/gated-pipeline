// Fix socket-hardening-leftovers — AC-11: `runItemTests` runs the socket's Jest
// in a Node with `--experimental-vm-modules` (the socket is ESM; without the flag
// every spec is "Test suite failed to run" = RED for the wrong reason), keeps a
// NODE_OPTIONS already in the environment, and gives the flag to the socket
// runner only — server specs and frontend tests in the same list run as before.
//
// The fixture is a throwaway repo (test-kit makeRepo) holding a copy of each
// package's manifest/config and a symlink to its real node_modules, plus one
// probe test per package. Each probe fails ON PURPOSE with an assertion whose
// "Received" text reports what its process saw (vm flag, NODE_OPTIONS), so the
// result message carries the evidence. `runItemTests` is called in a child Node
// whose environment we control (NODE_TEST_CONTEXT removed: nested node --test).
// Run: node --test .claude/hooks/red-check-socket.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync, symlinkSync, copyFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, write } from './test-kit.mjs';
import { classifyFailure } from './red-check.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const VM = '--experimental-vm-modules';
const HEAP = '--max-old-space-size=4096';

const SOCKET_SPEC = 'socket/src/probe-vm.spec.ts';
const SERVER_SPEC = 'server/src/probe-vm.spec.ts';
const FRONTEND_TEST = 'frontend/src/probe-vm.test.ts';

// What the probe process saw, as one string: the failing assertion prints it.
const SEEN =
  "`vm=${[...process.execArgv, ...(process.env.NODE_OPTIONS ?? '').split(/\\s+/)].includes('--experimental-vm-modules')} opts=${process.env.NODE_OPTIONS ?? ''}`";

function linkPackage(root, pkg, configs) {
  for (const f of ['package.json', ...configs]) {
    if (existsSync(join(REPO, pkg, f))) copyFileSync(join(REPO, pkg, f), join(root, pkg, f));
  }
  symlinkSync(join(REPO, pkg, 'node_modules'), join(root, pkg, 'node_modules'), 'dir');
}

function fixture() {
  const root = makeRepo({
    [SOCKET_SPEC]: [
      "import { it, expect } from '@jest/globals';",
      `it('AC-11 socket probe', () => { expect(${SEEN}).toBe('PROBE'); });`,
      '',
    ].join('\n'),
    [SERVER_SPEC]: [`it('AC-11 server probe', () => { expect(${SEEN}).toBe('PROBE'); });`, ''].join('\n'),
    [FRONTEND_TEST]: [
      "import { it, expect } from 'vitest'",
      `it('AC-11 frontend probe', () => { expect(${SEEN}).toBe('PROBE') })`,
      '',
    ].join('\n'),
    // A minimal Vitest config: the probe needs no DOM, plugins or setup file.
    // truncateThreshold 0: chai's default (40 chars) would cut the probe's
    // "Received" text before the NODE_OPTIONS evidence the assertions read.
    'frontend/vite.config.ts':
      "export default { test: { environment: 'node', chaiConfig: { truncateThreshold: 0 } } }\n",
  });
  linkPackage(root, 'socket', ['jest.config.js', 'tsconfig.json']);
  linkPackage(root, 'server', ['jest.setup.ts', 'tsconfig.json']);
  linkPackage(root, 'frontend', ['tsconfig.json', 'tsconfig.app.json', 'tsconfig.node.json']);
  write(
    root,
    'run-item-tests.mjs',
    [
      "import { runItemTests } from './.claude/hooks/red-check.mjs';",
      'const results = await runItemTests(process.cwd(), JSON.parse(process.argv[2]));',
      "process.stdout.write('\\n@@RESULTS@@' + JSON.stringify(results));",
      '',
    ].join('\n'),
  );
  return root;
}

/** Call runItemTests(root, files) in a child Node with NODE_OPTIONS = `nodeOptions` (undefined = unset). */
function runItemTestsIn(root, files, nodeOptions) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  if (nodeOptions !== undefined) env.NODE_OPTIONS = nodeOptions;
  const r = spawnSync(process.execPath, ['run-item-tests.mjs', JSON.stringify(files)], {
    cwd: root,
    env,
    encoding: 'utf8',
    timeout: 300_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const at = (r.stdout ?? '').lastIndexOf('@@RESULTS@@');
  assert.equal(at >= 0, true, `runItemTests printed no results (status ${r.status}): ${clean((r.stderr ?? '').slice(-400))}`);
  return JSON.parse(r.stdout.slice(at + '@@RESULTS@@'.length));
}

const find = (results, label) => results.find((t) => String(t.name ?? '').includes(label) || String(t.file ?? '').includes(label));

// The child's own error text must not leak into THIS test's failure message:
// red-check would read a quoted "SyntaxError" there as a wrong-reason failure.
const clean = (s) =>
  String(s ?? '')
    .replace(/SyntaxError|TypeError|ReferenceError|Cannot find module|Test suite failed to run|error TS\d+/g, '<err>')
    .slice(0, 400);
const sees = (msg, re) => re.test(String(msg ?? ''));

test('AC-11: a socket spec runs its Jest with --experimental-vm-modules and fails for the right reason (its assertion)', () => {
  const root = fixture();
  try {
    const results = runItemTestsIn(root, [SOCKET_SPEC], undefined);
    const probe = find(results, 'socket probe') ?? find(results, SOCKET_SPEC);
    assert.equal(Boolean(probe), true, `no result for the socket probe: ${clean(results.map((t) => t.name).join(', '))}`);
    const message = String(probe.message ?? '');
    assert.equal(sees(message, /vm=true/), true, `the socket Jest ran without ${VM}: ${clean(message)}`);
    assert.equal(probe.status, 'failed');
    assert.equal(classifyFailure(message), 'right', 'the probe fails on its assertion');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AC-11: in a mixed list only the socket runner gets the flag; an existing NODE_OPTIONS survives everywhere and server/frontend results are unchanged', () => {
  const root = fixture();
  try {
    const results = runItemTestsIn(root, [SERVER_SPEC, SOCKET_SPEC, FRONTEND_TEST], HEAP);
    // A suite that fails to run is reported under its file path, not its title.
    const socket = find(results, 'socket probe') ?? find(results, SOCKET_SPEC);
    const server = find(results, 'server probe') ?? find(results, SERVER_SPEC);
    const frontend = find(results, 'frontend probe') ?? find(results, FRONTEND_TEST);
    assert.deepEqual(
      { socket: Boolean(socket), server: Boolean(server), frontend: Boolean(frontend) },
      { socket: true, server: true, frontend: true },
      `one result per probe: ${clean(results.map((t) => t.name).join(', '))}`,
    );

    const socketMsg = String(socket.message ?? '');
    assert.equal(sees(socketMsg, /vm=true/), true, `socket runs with ${VM}: ${clean(socketMsg)}`);
    assert.equal(socketMsg.includes(HEAP), true, `socket keeps the NODE_OPTIONS already set: ${clean(socketMsg)}`);
    assert.equal(socket.status, 'failed');
    assert.equal(classifyFailure(socketMsg), 'right', 'socket: the probe fails on its assertion');

    for (const [name, r] of [
      ['server', server],
      ['frontend', frontend],
    ]) {
      const msg = String(r.message ?? '');
      assert.equal(r.status, 'failed', `${name}: the probe runs and fails on its assertion`);
      assert.equal(sees(msg, /vm=false/), true, `${name} must not get ${VM}: ${clean(msg)}`);
      assert.equal(msg.includes(VM), false, `${name} NODE_OPTIONS without ${VM}: ${clean(msg)}`);
      assert.equal(msg.includes(HEAP), true, `${name} keeps the NODE_OPTIONS already set: ${clean(msg)}`);
      assert.equal(classifyFailure(msg), 'right', `${name}: the probe fails on its assertion`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
