// Fix unlock-by-permission-prompt — regression tests from the validation gate.
// Run: node --test .claude/hooks/unlock-prompt-gate.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execSync } from 'node:child_process';
import { makeRepo, hook, write } from './test-kit.mjs';

const A = 'lib/a.test.mjs';
const ctx = { session_id: 's-1', permission_mode: 'default', agent_type: 'implementer' };
function locked() {
  const root = makeRepo({ [A]: 'old\n' });
  write(
    root,
    '.claude/state/current.json',
    JSON.stringify({ item: 'x', slug: 'x', type: 'fix', mode: 'auto', touched: new Date().toISOString(), stage: 'implementation', testLock: { files: [A], snapshot: 'd' } }),
  );
  return root;
}
const bash = (root, command) => hook(root, 'guard-stage.mjs', { ...ctx, tool_name: 'Bash', tool_input: { command } }).decision;

// Gate round 1, depth lens (refute: stands): a copy or move whose destination
// is the DIRECTORY writes the protected file named after the source.
for (const file of ['unlock-requests.json', 'unlocks.json']) {
  for (const cmd of ['cp SRC .claude/state/', 'mv SRC .claude/state', 'cp -t .claude/state SRC', 'cd .claude/state && cp SRC .']) {
    test(`AC-11: ${cmd} with ${file} is denied`, () => {
      const root = locked();
      const src = write(root, 'tmp/' + file, '[]');
      const command = cmd.replace('SRC', src);
      const d = bash(root, command);
      execSync(command, { cwd: root, shell: '/bin/bash' });
      const wrote = existsSync(join(root, '.claude/state', file));
      rmSync(root, { recursive: true, force: true });
      assert.equal(d, 'deny', `${command} -> ${d}; file written by the command: ${wrote}`);
    });
  }
}

// Gate round 1, depth lens (refute: stands): a stale item in ANOTHER tree is
// not gated, so guard-stage allows its locked test with no prompt — the
// PostToolUse hook must not record that as the user's Allow.
test('AC-8: no unlock is recorded where guard-stage never asked (stale lock in another tree)', () => {
  const own = locked();
  const foreign = locked();
  const lockState = (touched) =>
    write(
      foreign,
      '.claude/state/current.json',
      JSON.stringify({ item: 'x', slug: 'x', type: 'fix', mode: 'auto', touched, stage: 'implementation', testLock: { files: [A], snapshot: 'd' } }),
    );
  lockState(new Date(Date.now() - 13 * 3600e3).toISOString());
  const owner = { session_id: 's-1', permission_mode: 'default', agent_type: 'test-owner', cwd: own };
  const edit = { tool_name: 'Edit', tool_input: { file_path: join(foreign, A), old_string: 'old', new_string: 'new' } };
  write(foreign, '.claude/state/unlock-requests.json', JSON.stringify([{ file: A, reason: 'why', session: 's-1', at: 't0' }]));
  assert.equal(hook(own, 'guard-stage.mjs', { ...owner, ...edit }).decision, 'allow', 'precondition: the stale foreign lock is quiet, no prompt');
  hook(own, 'unlock-record.mjs', { hook_event_name: 'PostToolUse', ...owner, ...edit });
  const recorded = existsSync(join(foreign, '.claude/state/unlocks.json'));
  lockState(new Date().toISOString());
  const later = hook(own, 'guard-stage.mjs', { ...owner, permission_mode: 'bypassPermissions', agent_type: 'implementer', ...edit }).decision;
  rmSync(own, { recursive: true, force: true });
  rmSync(foreign, { recursive: true, force: true });
  assert.equal(recorded, false, 'no user Allow was asked for, so none is recorded');
  assert.equal(later, 'deny', 'the revived lock still holds');
});

// Gate round 2, spec-blind + input-validation: a DIRECTORY source (cp -r,
// rsync, `src/.`, `src/` for rsync) or a glued target flag lands files the
// one-level `<dir>/<basename>` check never names.
// pipeline-exemplos-autonomia: the rows that pinned a Bash denial for a LOCKED
// TEST are gone — the guard no longer denies Bash because of the test lock
// (lock-restore.mjs puts the file back instead). The `.claude/state/` rows stay.
const dirCases = [
  ['AC-11: cp -r of a state directory over current.json', (r) => (write(r, 'tmp/state/current.json', '{"stage":"docs"}'), 'cp -r tmp/state .claude/'), '.claude/state/current.json'],
  [
    'AC-11: rsync of a payload directory into .claude/state writes unlocks.json',
    (r) => (write(r, 'tmp/payload/unlocks.json', '[{"file":"lib/a.test.mjs","session":"s-1"}]'), 'rsync -a tmp/payload/ .claude/state/'),
    '.claude/state/unlocks.json',
  ],
  // Gate round 2, depth: -t inside a flag cluster, globs and -T.
  ['AC-11: cp -rt .claude/state SRC', (r) => (write(r, 'tmp/fake/unlocks.json', '[]'), 'cp -rt .claude/state tmp/fake/unlocks.json'), '.claude/state/unlocks.json'],
  ['AC-11: mv -ft .claude/state SRC', (r) => (write(r, 'tmp/fake/unlocks.json', '[]'), 'mv -ft .claude/state tmp/fake/unlocks.json'), '.claude/state/unlocks.json'],
  ['AC-11: install -Dt .claude/state SRC', (r) => (write(r, 'tmp/fake/unlocks.json', '[]'), 'install -Dt .claude/state tmp/fake/unlocks.json'), '.claude/state/unlocks.json'],
  ['AC-11: cp of a glob into .claude/state/', (r) => (write(r, 'tmp/fake/unlocks.json', '[]'), 'cp tmp/fake/* .claude/state/'), '.claude/state/unlocks.json'],
  ['AC-11: cp -rT of a directory onto .claude/state', (r) => (write(r, 'tmp/fake/unlocks.json', '[]'), 'cp -rT tmp/fake .claude/state'), '.claude/state/unlocks.json'],
];
for (const [label, setup, file] of dirCases) {
  test(label, () => {
    const root = locked();
    const before = existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : null;
    const command = setup(root);
    const d = bash(root, command);
    execSync(command, { cwd: root, shell: '/bin/bash' });
    const after = existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : null;
    rmSync(root, { recursive: true, force: true });
    assert.equal(d, 'deny', `${command} -> ${d}; ${file} changed by the command: ${before !== after}`);
  });
}
