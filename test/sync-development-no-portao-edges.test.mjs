// Hotfix sync-development-no-portao (syncing development during the gate) — the edges of what `wf.mjs sync` accepts
// in the test lock: a merge result equal to the tip of development is still
// "both sides" when the item had changed the test; a locked test development
// deleted stays deleted; an owner version that equalled the old base does not
// undo the sync.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/sync-development-no-portao-edges.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { mutationRepo, walkTo, recordLots, featureDoc, hook } from './test-kit.mjs';
import { FAKE, state } from './mutate-incremental-kit.test.mjs';
import { newItem, toValidation, openRound, advanceDev, w, ok, git, write, read, temps, cleanup, dropLine, SPEC_BASE } from './gate-followups-kit.test.mjs';

after(cleanup);

const TEST = 'server/src/b.spec.ts';
const SRC = 'server/src/i/item.ts';
const DEV_CASE = "\nit('dev', () => {\n  expect(5).toBe(5);\n});\n";
const lockRestore = (root) => hook(root, 'lock-restore.mjs', { tool_name: 'Bash' });

test('sync keeps the item version even when the merge result equals the tip of development', () => {
  // The item dropped a line while at `tests`; development made the same edit and added a case:
  // git takes development's file whole, but the item had changed the test — it is not "only development".
  const root = mutationRepo({ 'fake-stryker.mjs': FAKE, [SRC]: 'export const item = 0;\n', [TEST]: SPEC_BASE });
  temps.push(root);
  walkTo(root, 'tests');
  dropLine(root, TEST, 'expect(2)');
  const own = read(root, TEST);
  recordLots((args) => w(root, args), 'test-writer', featureDoc());
  ok(w(root, ['stage', 'implementation', '--no-red-check', 'fixture']), 'stage implementation');
  advanceDev(root, (r) => write(r, TEST, own + DEV_CASE));

  const r = ok(w(root, ['sync']), 'sync');

  assert.deepEqual(r.json.kept, [TEST]);
  assert.deepEqual(r.json.accepted, []);
  assert.equal(read(root, TEST), own);
  assert.equal(lockRestore(root).stdout.trim(), '');
});

test('sync accepts a locked test development deleted', () => {
  const { root } = newItem({ [TEST]: SPEC_BASE });
  advanceDev(root, (r) => rmSync(join(r, TEST)));

  const r = ok(w(root, ['sync']), 'sync');

  assert.deepEqual(r.json.accepted, [TEST]);
  assert.equal(lockRestore(root).stdout.trim(), '', 'lock-restore does not bring the deleted test back');
  assert.equal(read(root, TEST), null);
});

test('sync does not accept a locked test whose merge result carries an edit the lock never saw', () => {
  // The item committed an edit of a locked test (nothing ran lock-restore in between) and development
  // touched another part of the file: the lock still holds the base blob, but the merged file is not
  // development's — accepting it would bless the item's edit.
  const { root } = newItem({ [TEST]: SPEC_BASE });
  dropLine(root, TEST, 'expect(2)');
  advanceDev(root, (r) => write(r, TEST, SPEC_BASE + DEV_CASE));

  const r = ok(w(root, ['sync']), 'sync');

  assert.deepEqual(r.json.accepted, []);
  assert.deepEqual(r.json.kept, [TEST]);
  assert.equal(read(root, TEST), SPEC_BASE, 'the locked content is back, in the merge commit too');
  assert.equal(git(root, ['status', '--porcelain', '--', TEST]), '');
});

test('sync has nothing to say about a locked test the merge leaves at the content the lock already holds', () => {
  // The owner version is what development also wrote; HEAD still had the base. The merge brings the
  // file to the protected content: nothing to accept, nothing pending for the test-owner.
  const { root } = newItem({ [TEST]: SPEC_BASE });
  const owned = SPEC_BASE + DEV_CASE;
  write(root, TEST, owned);
  const sha = git(root, ['hash-object', '--', TEST]);
  write(root, TEST, SPEC_BASE);
  const entry = { file: TEST, sha, content: Buffer.from(owned).toString('base64'), at: new Date().toISOString(), via: 'test-owner' };
  write(root, '.claude/state/protected-tests.json', JSON.stringify([entry]));
  advanceDev(root, (r) => write(r, TEST, owned));

  const r = ok(w(root, ['sync']), 'sync');

  assert.deepEqual(r.json.accepted, []);
  assert.deepEqual(r.json.kept, []);
  assert.equal(read(root, TEST), owned);
  assert.equal(lockRestore(root).stdout.trim(), '');
});

test('sync leaves the worktree mutex free for the next gate-mutate', () => {
  const { root } = newItem({ [TEST]: SPEC_BASE });
  advanceDev(root, (r) => write(r, 'server/src/d/dev.ts', 'export const dev = 1;\n'));

  ok(w(root, ['sync']), 'sync');

  assert.equal(read(root, '.claude/state/mutate-lock.json'), null);
});

test('sync records a merge commit even when the item has no commit of its own', () => {
  // HEAD is still the fork point: a fast-forward would move HEAD with no merge to commit or abort.
  const { root } = newItem({ [TEST]: SPEC_BASE });
  // What the walk to `implementation` left untracked is not the item's work here.
  write(root, '.git/info/exclude', 'spec-rows/\n');
  const before = git(root, ['rev-parse', 'HEAD']);
  git(root, ['checkout', '-q', 'development']);
  write(root, 'server/src/d/dev.ts', 'export const dev = 1;\n');
  git(root, ['add', '--', 'server/src/d/dev.ts']);
  git(root, ['commit', '-q', '-m', 'development moves on']);
  const tip = git(root, ['rev-parse', 'HEAD']);
  git(root, ['checkout', '-q', '-']);
  assert.equal(git(root, ['rev-parse', 'HEAD']), before, 'fixture: the item has no commit of its own');

  const r = ok(w(root, ['sync']), 'sync');

  assert.equal(r.json.sync, 'merged');
  assert.deepEqual(git(root, ['rev-list', '--parents', '-n', '1', 'HEAD']).split(' ').slice(1), [before, tip]);
});

test('sync after the gate closed does not photograph the last round again', () => {
  const { root } = newItem({ [TEST]: SPEC_BASE });
  toValidation(root);
  openRound(root);
  ok(w(root, ['bail', 'fixture: the run ends here']), 'bail');
  const gateBefore = state(root).gate;
  advanceDev(root, (r) => write(r, 'server/src/d/dev.ts', 'export const dev = 1;\n'));

  const r = ok(w(root, ['sync']), 'sync');

  assert.equal(r.json.rephotographed, false);
  assert.deepEqual(state(root).gate.snapshots, gateBefore.snapshots);
  assert.deepEqual(state(root).gate.bases, gateBefore.bases);
});

test('sync drops an owner version that equalled the old base when it accepts the test', () => {
  const { root } = newItem({ [TEST]: SPEC_BASE });
  // The test-owner wrote the file back to exactly what the base holds: a protected version exists.
  const entry = {
    file: TEST,
    sha: git(root, ['rev-parse', `HEAD:${TEST}`]),
    content: Buffer.from(SPEC_BASE).toString('base64'),
    at: new Date().toISOString(),
    via: 'test-owner',
  };
  write(root, '.claude/state/protected-tests.json', JSON.stringify([entry]));
  advanceDev(root, (r) => write(r, TEST, SPEC_BASE + DEV_CASE));

  const r = ok(w(root, ['sync']), 'sync');

  assert.deepEqual(r.json.accepted, [TEST]);
  assert.equal(lockRestore(root).stdout.trim(), '', 'the stale owner version does not undo the sync');
  assert.equal(read(root, TEST), SPEC_BASE + DEV_CASE);
});
