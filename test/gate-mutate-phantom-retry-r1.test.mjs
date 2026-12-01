// Fix gate-mutate-phantom-rerun, gate round 1 (depth lens): two fix lines no
// test pinned — the guard that never retries with an empty `--mutate`, and
// `phantomRetry: []` on the outputs that stop before any Stryker run.
// Run: node --test .claude/hooks/gate-mutate-phantom-retry-r1.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { mutationRepo, strykerEnv, strykerCalls, wf, write, featureDoc } from './test-kit.mjs';
import { legacyItem } from './heavy-kit.mjs';

function run(root, args, env = {}) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'gate-mutate.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '', ...strykerEnv(root), ...env },
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* non-JSON output */
  }
  return { json, status: r.status, stdout: r.stdout, stderr: r.stderr };
}
const w = (root, args, env = {}) => wf(root, args, strykerEnv(root, env));
function ok(r, what) {
  assert.equal(r.status, 0, `${what}: ${r.stderr}${r.stdout}`);
  return r;
}

function implementationRepo() {
  const root = mutationRepo({ 'server/src/a.ts': 'export const a = 1;\n', 'server/src/a.spec.ts': "it('a', () => {});\n" });
  const doc = ok(w(root, ['start', 'x', 'fix', 'auto']), 'start').json?.artifacts?.doc;
  // pipeline-exemplos-autonomia: the fixture only needs to reach `implementation`,
  // so the item is one from before flow 2 (no published and approved spec asked).
  legacyItem(root);
  write(root, doc, featureDoc({ extra: '**Mutantes de spec:** não\n' }));
  ok(w(root, ['stage', 'tests']), 'stage tests');
  ok(w(root, ['stage', 'implementation', '--no-red-check', 'fixture', '--no-spec-mutants', 'fixture']), 'stage implementation');
  return root;
}

test('AC-1: a phantom with no range inside the package is never retried — one Stryker call, no --disableBail, exit 2', () => {
  const root = implementationRepo();
  write(root, 'server/src/a.ts', 'export const a = 1;\nexport const b = 2;\n');
  const phantom = {
    id: 'p1',
    mutatorName: 'ConditionalExpression',
    replacement: 'GHOST_REPLACEMENT_TEXT_42',
    status: 'Survived',
    testsCompleted: 0,
    location: { start: { line: 2, column: 7 }, end: { line: 2, column: 11 } },
  };
  const res = run(root, ['--pending'], {
    FAKE_REPORTS: JSON.stringify({ server: { files: { '../frontend/src/x.tsx': { mutants: [phantom] } } } }),
  });
  assert.equal(res.status, 2, res.stdout + res.stderr);
  const calls = strykerCalls(root).filter((c) => c.cwd.endsWith('/server'));
  assert.equal(calls.length, 1, `one Stryker call: ${JSON.stringify(calls)}`);
  assert.ok(!calls[0].args.includes('--disableBail'));
  const reason = (res.json?.errors ?? []).find((e) => e.pkg === 'server')?.reason ?? '';
  assert.match(reason, /no phantom range inside the package/);
  assert.ok(!reason.includes('GHOST_REPLACEMENT_TEXT_42'));
  const entry = (res.json?.phantomRetry ?? []).find((e) => e.pkg === 'server');
  assert.deepEqual(entry?.mutate, []);
  assert.equal(entry?.phantoms?.length, 1);
  rmSync(root, { recursive: true, force: true });
});

test('AC-7: --dry-run output carries phantomRetry []', () => {
  const root = implementationRepo();
  write(root, 'server/src/a.ts', 'export const a = 1;\nexport const b = 2;\n');
  const res = run(root, ['--pending', '--dry-run']);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.deepEqual(res.json?.phantomRetry, []);
  assert.equal(strykerCalls(root).length, 0);
  rmSync(root, { recursive: true, force: true });
});

test('AC-7: a window with no mutable line carries phantomRetry []', () => {
  const root = implementationRepo();
  write(root, 'server/src/styles.css', 'a { color: red; }\n');
  const res = run(root, ['--pending']);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.json?.note ?? '', /nothing to mutate|no mutable lines/);
  assert.deepEqual(res.json?.phantomRetry, []);
  rmSync(root, { recursive: true, force: true });
});
