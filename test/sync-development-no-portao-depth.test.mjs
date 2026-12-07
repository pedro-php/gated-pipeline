// Hotfix sync-development-no-portao (syncing development during the gate) — the two majors of the depth judge:
// `wf.mjs sync` judges the locked tests only while the lock applies, and it
// refuses a merge in which development moved or deleted a locked test the item
// had changed (instead of leaving the test at two paths).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/sync-development-no-portao-depth.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { newItem, advanceDev, w, ok, git, write, read, state, cleanup, dropLine, SPEC_BASE, OWN_CASE } from './gate-followups-kit.test.mjs';

after(cleanup);

const TEST = 'server/src/b.spec.ts';
const MOVED = 'server/src/moved/b.spec.ts';

test('sync at the tests stage leaves a test both sides changed as the merge made it', () => {
  // After a rewind the tests are writable again: the old lock has no say over what the test-writer wrote.
  const { root } = newItem({ [TEST]: SPEC_BASE });
  assert.ok(state(root).testLock.files.includes(TEST), 'fixture: the test is locked');
  ok(w(root, ['stage', 'tests', '--rewind', 'fixture: tests need rework']), 'rewind to tests');
  write(root, TEST, SPEC_BASE + OWN_CASE);
  advanceDev(root, (r) => dropLine(r, TEST, 'expect(2)'));

  const r = ok(w(root, ['sync']), 'sync');

  const merged = read(root, TEST);
  assert.ok(merged.includes(OWN_CASE.trim()), 'the case written at `tests` survives');
  assert.ok(!merged.includes('expect(2)'), "development's change is in");
  assert.deepEqual(r.json.kept, []);
  assert.deepEqual(r.json.accepted, []);
  assert.deepEqual(state(root).syncs.at(-1).kept, []);
});

test('sync refuses when development moved a locked test the item had changed', () => {
  const { root } = newItem({ [TEST]: SPEC_BASE });
  ok(w(root, ['stage', 'tests', '--rewind', 'fixture: tests need rework']), 'rewind to tests');
  write(root, TEST, SPEC_BASE + OWN_CASE);
  ok(w(root, ['stage', 'implementation', '--no-red-check', 'fixture']), 'back to implementation');
  advanceDev(root, (r) => {
    write(r, MOVED, read(r, TEST));
    rmSync(join(r, TEST));
  });
  const head = git(root, ['rev-parse', 'HEAD']);

  const r = w(root, ['sync']);

  assert.notEqual(r.status, 0, 'sync is refused');
  assert.match(r.stderr, /sync: development moved or deleted a locked test the item changed: server\/src\/b\.spec\.ts/);
  assert.equal(git(root, ['rev-parse', 'HEAD']), head, 'no merge commit');
  assert.equal(read(root, '.git/MERGE_HEAD'), null, 'no merge left open');
  assert.equal(read(root, MOVED), null, 'the test is not at the new path');
  assert.equal(read(root, TEST), SPEC_BASE + OWN_CASE, 'the item still holds its version');
  assert.equal(git(root, ['status', '--porcelain', '--untracked-files=no']), '');
});
