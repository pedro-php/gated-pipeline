// Hotfix sync-development-no-portao (syncing development during the gate) — `wf.mjs sync`: an item past `tests`
// receives `development` by a real merge. A locked test only `development`
// changed is accepted and becomes the lock's reference; one both sides changed
// stays at the item's version and is listed for the test-owner; a loose
// checkout of a test is still reverted (AC-44.m). An open round whose
// photograph still equals the tree is photographed again without spending a
// round. Refused, with nothing changed: a dirty tree, a git conflict, a live
// gate-mutate.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/sync-development-no-portao.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mutationRepo, walkTo, recordLots, featureDoc, hook } from './test-kit.mjs';
import { FAKE } from './mutate-incremental-kit.test.mjs';
import {
  newItem,
  toValidation,
  openRound,
  mergeBase,
  advanceDev,
  w,
  ok,
  git,
  write,
  read,
  state,
  temps,
  cleanup,
  factsCli,
  dropLine,
  SPEC_BASE,
  OWN_CASE,
} from './gate-followups-kit.test.mjs';
import { snapshotTree } from './gate-diff.mjs';
import { takeWorktreeLock } from './gate-mutate.mjs';

after(cleanup);

const TEST = 'server/src/b.spec.ts';
const SRC = 'server/src/i/item.ts';
const DEV_CASE = "\nit('dev', () => {\n  expect(5).toBe(5);\n});\n";
const head = (root) => git(root, ['rev-parse', 'HEAD']);
const devTip = (root) => git(root, ['rev-parse', 'refs/heads/development']);
const dirty = (root) => git(root, ['status', '--porcelain', '--untracked-files=all']);
const lockRestore = (root) => hook(root, 'lock-restore.mjs', { tool_name: 'Bash' });
const merging = (root) => spawnSync('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: root }).status === 0;

// An item at `implementation` that rewrote `TEST` while it was at `tests`:
// the lock photographs the item's version, not the base's.
function itemWithOwnTest() {
  const root = mutationRepo({ 'fake-stryker.mjs': FAKE, [SRC]: 'export const item = 0;\n', [TEST]: SPEC_BASE });
  temps.push(root);
  walkTo(root, 'tests');
  write(root, TEST, SPEC_BASE + OWN_CASE);
  recordLots((args) => w(root, args), 'test-writer', featureDoc());
  ok(w(root, ['stage', 'implementation', '--no-red-check', 'fixture']), 'stage implementation');
  return root;
}

test('sync merges development and accepts a locked test only development changed', () => {
  const { root } = newItem({ [TEST]: SPEC_BASE });
  advanceDev(root, (r) => write(r, TEST, SPEC_BASE + DEV_CASE));
  const tip = devTip(root);

  const r = ok(w(root, ['sync']), 'sync');

  assert.equal(r.json.sync, 'merged');
  assert.equal(mergeBase(root), tip, 'the fork point moved to the tip of development');
  assert.deepEqual(r.json.accepted, [TEST]);
  assert.deepEqual(r.json.kept, []);
  assert.equal(lockRestore(root).stdout.trim(), '', 'lock-restore leaves the accepted test alone');
  assert.equal(read(root, TEST), SPEC_BASE + DEV_CASE);
  assert.equal(dirty(root), '', 'the merge is committed');
});

test('after a sync, a loose checkout of a locked test from development is still reverted', () => {
  const { root } = newItem({ [TEST]: SPEC_BASE });
  advanceDev(root, (r) => write(r, TEST, SPEC_BASE + DEV_CASE));
  ok(w(root, ['sync']), 'sync');
  // development moves again; the item takes the file alone, without a sync.
  advanceDev(root, (r) => write(r, TEST, SPEC_BASE));
  git(root, ['checkout', 'development', '--', TEST]);

  const restored = lockRestore(root);

  assert.match(restored.stdout, /restored to the protected version/);
  assert.equal(read(root, TEST), SPEC_BASE + DEV_CASE, 'back to the version the sync accepted');
});

test('sync keeps the item version of a locked test both sides changed and lists it for the test-owner', () => {
  const root = itemWithOwnTest();
  // development edits the top of the file, the item appended at its end: git merges it clean.
  advanceDev(root, (r) => dropLine(r, TEST, 'expect(2)'));

  const r = ok(w(root, ['sync']), 'sync');

  assert.deepEqual(r.json.kept, [TEST]);
  assert.deepEqual(r.json.accepted, []);
  assert.equal(read(root, TEST), SPEC_BASE + OWN_CASE, 'the item version is on disk');
  assert.equal(git(root, ['show', `HEAD:${TEST}`]), (SPEC_BASE + OWN_CASE).trim(), 'and in the merge commit');
  assert.equal(dirty(root), '');
  assert.equal(lockRestore(root).stdout.trim(), '');
  assert.deepEqual(state(root).syncs.map((s) => s.kept), [[TEST]]);
  const facts = JSON.parse(ok(factsCli(root), 'summary-facts').stdout);
  const line = facts.decision.conditions.find((c) => c.includes(TEST));
  assert.ok(line, `a condition names the test: ${JSON.stringify(facts.decision.conditions)}`);
  assert.match(line, /test owner/);
});

test('sync refuses a dirty tree and changes nothing', () => {
  const { root } = newItem();
  advanceDev(root, (r) => write(r, 'notes-dev.txt', 'dev\n'));
  write(root, SRC, 'export const item = 1;\n');
  const before = head(root);

  const r = w(root, ['sync']);

  assert.equal(r.status, 1);
  assert.match(r.stderr, /sync needs a clean tree/);
  assert.ok(r.stderr.includes(SRC), r.stderr);
  assert.equal(head(root), before);
  assert.equal(state(root).syncs, undefined);
});

test('sync refuses a git conflict and leaves no merge behind', () => {
  const { root } = newItem();
  write(root, SRC, 'export const item = 1;\n');
  advanceDev(root, (r) => write(r, SRC, 'export const item = 2;\n'));
  const before = head(root);

  const r = w(root, ['sync']);

  assert.equal(r.status, 1);
  assert.match(r.stderr, /sync: the merge of development conflicts/);
  assert.ok(r.stderr.includes(SRC), r.stderr);
  assert.equal(head(root), before);
  assert.equal(merging(root), false, 'the merge was aborted');
  assert.equal(dirty(root), '');
  assert.equal(read(root, SRC), 'export const item = 1;\n');
});

test('sync refuses while a gate-mutate of this worktree is alive', () => {
  const { root } = newItem();
  advanceDev(root, (r) => write(r, 'notes-dev.txt', 'dev\n'));
  const before = head(root);
  const held = takeWorktreeLock(root, { mode: '--pending' });
  assert.equal(held.ok, true, 'fixture: the test process holds the mutate lock');

  const refused = w(root, ['sync']);

  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /sync: gate-mutate is running/);
  assert.equal(head(root), before);
  held.release();
  ok(w(root, ['sync']), 'sync after the lock is released');
  assert.equal(mergeBase(root), devTip(root));
});

test('sync with nothing new in development is a no-op', () => {
  const { root } = newItem();
  const before = head(root);

  const r = ok(w(root, ['sync']), 'sync');

  assert.equal(r.json.sync, 'up-to-date');
  assert.equal(head(root), before);
  assert.equal(state(root).syncs, undefined);
});

test('sync photographs the open round again, without spending a round or a retry', () => {
  const { root } = newItem();
  toValidation(root);
  openRound(root);
  const before = state(root).gate;
  advanceDev(root, (r) => write(r, 'notes-dev.txt', 'dev\n'));
  const tip = devTip(root);

  const r = ok(w(root, ['sync']), 'sync');

  const gate = state(root).gate;
  assert.equal(r.json.rephotographed, true);
  assert.equal(gate.round, before.round);
  assert.equal(gate.snapshots.length, before.snapshots.length);
  assert.notEqual(gate.snapshots.at(-1), before.snapshots.at(-1));
  assert.equal(gate.snapshots.at(-1), snapshotTree(root), 'the round photograph is the merged tree');
  assert.equal(gate.bases.at(-1), tip);
  assert.equal(gate.heads.at(-1), head(root));
  assert.deepEqual(gate.retries ?? [], []);
  assert.ok(gate.premutate, 'no Stryker config moved: the premutate record stays');
  assert.equal(r.json.premutateDropped, false);
});

test('sync leaves the round photograph alone when the item already changed code after it', () => {
  const { root } = newItem();
  toValidation(root);
  openRound(root);
  const before = state(root).gate;
  // A fix made after the photograph (committed by advanceDev): the next `round start` reviews it.
  write(root, SRC, 'export const item = 1;\n');
  advanceDev(root, (r) => write(r, 'notes-dev.txt', 'dev\n'));

  const r = ok(w(root, ['sync']), 'sync');

  assert.equal(r.json.rephotographed, false);
  assert.deepEqual(state(root).gate.snapshots, before.snapshots);
  assert.deepEqual(state(root).gate.bases, before.bases);
});

test('sync drops the premutate record when development changed a Stryker config', () => {
  const { root } = newItem();
  toValidation(root);
  assert.ok(state(root).gate.premutate, 'fixture: a premutate record exists');
  advanceDev(root, (r) => write(r, 'server/stryker.config.mjs', 'export default {};\n'));

  const r = ok(w(root, ['sync']), 'sync');

  assert.equal(r.json.premutateDropped, true);
  assert.equal(state(root).gate.premutate, undefined);
});

test('sync writes its line in the rounds table of the item doc and runs again over that edit', () => {
  const { root, doc } = newItem();
  const table = '\n### Gate rounds\n\n| round | finding | lens | category | RED test | result |\n|---|---|---|---|---|---|\n';
  write(root, doc, read(root, doc) + table);
  advanceDev(root, (r) => write(r, 'notes-dev.txt', 'dev\n'));
  const tip = devTip(root);

  ok(w(root, ['sync']), 'sync');

  const row = read(root, doc)
    .split('\n')
    .find((l) => l.startsWith('| sync |'));
  assert.ok(row, 'a `sync` row in the table');
  assert.equal(row.split('|').length - 2, 6, 'six cells, like every row of the table');
  assert.ok(row.includes(tip.slice(0, 9)), row);
  // The item doc is now changed on disk: it never counts as a dirty tree.
  advanceDev(root, (r) => write(r, 'notes-dev-2.txt', 'dev\n'));
  write(root, doc, read(root, doc) + '\nnote\n');
  ok(w(root, ['sync']), 'second sync over the edited doc');
  assert.equal(mergeBase(root), devTip(root));
});
