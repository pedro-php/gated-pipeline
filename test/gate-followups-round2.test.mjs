// Fix gate-followups — gate round 2 finding on the base rule (Defeito 4),
// pinned here (the suites of the earlier stages and rounds are locked):
//   AC-10.a · AC-11.b · AC-12.a/b · AC-13.a · R-3  `development` merged into
//         the item branch by a FAST-FORWARD (the branch has no commit of its
//         own yet: spec, tests and code stay uncommitted until the first
//         commit), or the branch REBASED onto `development`: what
//         `development` alone changed is still compared from the new base —
//         no hit, in `viaMerge`, no range, not mutated, not in
//         `integrity.weakening`.
//   AC-10 · AC-13 (own commits stay the item's)  the item's own commits are
//         read from the branch reflog, anchored by the HEAD every photograph
//         records (`testLock.head`, `gate.heads`): a commit `development`
//         absorbed — a stacked branch merged first and then fast-forwarded
//         into the item, a cherry-pick that the item's rebase then dropped,
//         commits a `reset` brought onto the branch — is still the item's (a
//         hit, never `viaMerge`).
//   AC-10 (fails closed)  without the recorded heads (an older state), with a
//         reflog that does not reach them, or with HEAD off the branch, a
//         window whose first-parent line runs through `development` is
//         compared plainly, as before this round.
// Each scenario is a real run: an item walked by `wf.mjs`, its photographs,
// bases and heads recorded by `wf.mjs` itself.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-followups-round2.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newItem,
  toValidation,
  openRound,
  diffCli,
  mutate,
  factsCli,
  w,
  ok,
  git,
  write,
  state,
  patchState,
  temps,
  cleanup,
  commitAll,
  sourceBody,
  rewriteLines,
  dropLine,
  viaMergePaths,
  SPEC_BASE,
  BRANCH,
} from './gate-followups-kit.test.mjs';

after(() => cleanup());

const SPEC = 'server/src/o/outro.spec.ts';
const SRC = 'server/src/o/outro.service.ts';
const NEWSPEC = 'server/src/i/novo.spec.ts';
const CONFIG = 'server/jest.config.ts';
const SKIPPED = "it.skip('novo', () => {\n  expect(1).toBe(1);\n});\n";
const ITEM_FILE = 'server/src/i/item.ts';

const rev = (root, ref = 'HEAD') => git(root, ['rev-parse', ref]);
const isFastForwarded = (root) => rev(root) === rev(root, 'refs/heads/development');
const kinds = (hits) => hits.map((h) => `${h.path} ${h.kind}`).sort();

// `development` moves by one commit made in ANOTHER worktree — another item
// merged while this one still has its work uncommitted.
function advanceDevElsewhere(root, apply, msg = 'development: another item merged') {
  const other = mkdtempSync(join(tmpdir(), 'gf-dev-'));
  temps.push(other);
  git(root, ['worktree', 'add', '-q', other, 'development']);
  apply(other);
  commitAll(other, msg);
  git(root, ['worktree', 'remove', '--force', other]);
}

function baseMoved(root, i = 0) {
  const s = state(root);
  const before = i === 0 ? s.testLock.base : s.gate.bases[i - 1];
  const after = s.gate.bases[i];
  assert.ok(before && after && before !== after, `fixture: the base moved between the photographs: ${before} → ${after}`);
}

// The item has no commit yet; `development` drops an expect( from SPEC and
// rewrites SRC lines 1–3; the item merges it by a fast-forward, then commits
// its implementation.
function fastForwarded() {
  const { root } = newItem({ [SPEC]: SPEC_BASE, [SRC]: sourceBody(12) });
  assert.ok(isFastForwarded(root), 'fixture: the item has no commit of its own yet');
  advanceDevElsewhere(root, (r) => {
    dropLine(r, SPEC, 'expect(1)');
    rewriteLines(r, SRC, 1, 3, 'd');
  });
  git(root, ['merge', '-q', '--ff-only', 'development']);
  assert.ok(isFastForwarded(root), 'fixture: the merge was a fast-forward');
  write(root, ITEM_FILE, 'export const item = 1;\n');
  commitAll(root, 'feat: implementation');
  return root;
}

test('AC-10.a · R-3 (fast-forward): the item fast-forwards onto development before its first commit — the expect( development removed is viaMerge, no hit', { timeout: 600000 }, () => {
  const root = fastForwarded();
  toValidation(root);
  openRound(root);
  baseMoved(root);
  const r = diffCli(root, ['weakened']);
  assert.ok(r.json, `weakened JSON: ${r.stderr}${r.stdout}`);
  assert.deepEqual(r.json.hits, [], `no hit: ${JSON.stringify(r.json.hits)}`);
  assert.equal(r.status, 0);
  const via = viaMergePaths(r.json);
  assert.ok(via.includes(SPEC) && via.includes(SRC), `development's paths are viaMerge: ${JSON.stringify(r.json.viaMerge)}`);
  assert.ok(!via.includes(ITEM_FILE), `the item's file is not viaMerge: ${JSON.stringify(via)}`);
});

test('AC-13.a · R-3 (fast-forward): integrity.weakening — only development changed a test, files [] and applies false', { timeout: 600000 }, () => {
  const root = fastForwarded();
  const wk = factsCli(root).json?.integrity?.weakening;
  assert.ok(wk, 'integrity.weakening is in the facts');
  assert.deepEqual(wk.files, [], `weakening: ${JSON.stringify(wk)}`);
  assert.equal(wk.applies, false);
});

// Round 1 is open with all the item's work uncommitted (HEAD = the fork
// point); `development` rewrites SRC lines 1–3 elsewhere; the item
// fast-forwards onto it and then changes SRC line 10.
function fastForwardedAfterRoundStart() {
  const { root } = newItem({ [SRC]: sourceBody(12) });
  toValidation(root);
  openRound(root);
  assert.ok(isFastForwarded(root), 'fixture: round 1 opened before any item commit');
  advanceDevElsewhere(root, (r) => rewriteLines(r, SRC, 1, 3, 'd'));
  git(root, ['merge', '-q', '--ff-only', 'development']);
  assert.ok(isFastForwarded(root), 'fixture: the merge was a fast-forward');
  rewriteLines(root, SRC, 10, 10, 'a');
  return root;
}

const plannedFor = (json, file) => Object.values(json?.packages ?? {}).flat().filter((p) => p.startsWith(`${file}:`) || p === file);

test('AC-12.a · AC-12.b · R-3 (fast-forward after round start): --pending --dry-run — development\'s lines 1–3 are not planned, the item\'s line 10 is', { timeout: 600000 }, () => {
  const root = fastForwardedAfterRoundStart();
  const mu = mutate(root, ['--pending', '--dry-run']);
  assert.ok(mu.json?.dryRun, `dry-run plan: ${mu.stderr}${mu.stdout}`);
  assert.deepEqual(plannedFor(mu.json, 'src/o/outro.service.ts'), ['src/o/outro.service.ts:10-10'], `plan: ${JSON.stringify(mu.json.packages)}`);
});

test('AC-11.b · R-3 (fast-forward after round start): round 2\'s fix diff holds only the item\'s line 10', { timeout: 600000 }, () => {
  const root = fastForwardedAfterRoundStart();
  openRound(root);
  baseMoved(root, 1);
  const r = diffCli(root, ['lines']);
  const file = (r.json?.files ?? []).find((f) => f.path === SRC);
  assert.ok(file, `${SRC} in files: ${JSON.stringify(r.json)}`);
  assert.deepEqual(file.ranges, [[10, 10]]);
});

// The item commits its implementation, `development` drops an expect( from
// SPEC elsewhere, and the item rebases onto it.
function rebased() {
  const { root } = newItem({ [SPEC]: SPEC_BASE });
  write(root, ITEM_FILE, 'export const item = 1;\n');
  commitAll(root, 'feat: implementation');
  advanceDevElsewhere(root, (r) => dropLine(r, SPEC, 'expect(1)'));
  git(root, ['rebase', '-q', 'development']);
  assert.equal(git(root, ['rev-parse', 'HEAD~1']), rev(root, 'refs/heads/development'), 'fixture: the item sits on top of development');
  return root;
}

test('AC-10.a · R-3 (rebase): the item rebases onto development — the expect( development removed is viaMerge, no hit', { timeout: 600000 }, () => {
  const root = rebased();
  toValidation(root);
  openRound(root);
  baseMoved(root);
  const r = diffCli(root, ['weakened']);
  assert.ok(r.json, `weakened JSON: ${r.stderr}${r.stdout}`);
  assert.deepEqual(r.json.hits, [], `no hit: ${JSON.stringify(r.json.hits)}`);
  assert.ok(viaMergePaths(r.json).includes(SPEC), `viaMerge: ${JSON.stringify(r.json.viaMerge)}`);
});

test('AC-13.a · R-3 (rebase): integrity.weakening — files [] and applies false', { timeout: 600000 }, () => {
  const root = rebased();
  const wk = factsCli(root).json?.integrity?.weakening;
  assert.ok(wk, 'integrity.weakening is in the facts');
  assert.deepEqual(wk.files, []);
  assert.equal(wk.applies, false);
});

// The item commits an it.skip and a gutted test config; `development` drops an
// expect( of its own; a branch cut from the item is merged into development;
// the item then fast-forwards onto development (which now holds its commit).
function stackedThenFastForwarded() {
  const { root } = newItem({ [SPEC]: SPEC_BASE, [CONFIG]: "export default { testMatch: ['**/*.spec.ts'] };\n" });
  write(root, NEWSPEC, SKIPPED);
  write(root, CONFIG, "export default { testMatch: ['**/nada.spec.ts'] };\n");
  commitAll(root, 'feat: implementation');
  advanceDevElsewhere(root, (r) => dropLine(r, SPEC, 'expect(1)'));
  git(root, ['checkout', '-q', '-b', 'fix/stacked', BRANCH]);
  write(root, 'docs/s.md', '# s\n');
  commitAll(root, 'stacked item');
  git(root, ['checkout', '-q', 'development']);
  git(root, ['merge', '-q', '--no-ff', '-m', 'merge fix/stacked', 'fix/stacked']);
  git(root, ['checkout', '-q', BRANCH]);
  git(root, ['merge', '-q', '--ff-only', 'development']);
  assert.ok(isFastForwarded(root), 'fixture: the item fast-forwarded onto development');
  return root;
}

test('AC-10 (own commit absorbed, then fast-forward): the item\'s it.skip and gutted config are still hits; what development alone changed is viaMerge', { timeout: 600000 }, () => {
  const root = stackedThenFastForwarded();
  toValidation(root);
  openRound(root);
  baseMoved(root);
  const r = diffCli(root, ['weakened']);
  assert.ok(r.json, `weakened JSON: ${r.stderr}${r.stdout}`);
  assert.deepEqual(kinds(r.json.hits), [`${CONFIG} config-changed`, `${NEWSPEC} skip-added`].sort());
  assert.equal(r.status, 1, 'the unjustified weakening fails the gate');
  const via = viaMergePaths(r.json);
  assert.ok(via.includes(SPEC) && via.includes('docs/s.md'), `development's paths are viaMerge: ${JSON.stringify(via)}`);
  assert.ok(!via.includes(NEWSPEC) && !via.includes(CONFIG), `the item's paths are not viaMerge: ${JSON.stringify(via)}`);
});

test('AC-13 (own commit absorbed, then fast-forward): integrity.weakening lists the item\'s it.skip and config, not development\'s test', { timeout: 600000 }, () => {
  const root = stackedThenFastForwarded();
  const wk = factsCli(root).json?.integrity?.weakening;
  assert.ok(wk, 'integrity.weakening is in the facts');
  assert.deepEqual(wk.files, [CONFIG, NEWSPEC].sort(), `weakening: ${JSON.stringify(wk)}`);
  assert.equal(wk.applies, true);
});

// The item commits an it.skip; another item cherry-picks that commit into
// development, which also drops an expect( of its own; the item rebases onto
// development and the rebase drops the picked commit (already upstream).
function pickedThenRebased() {
  const { root } = newItem({ [SPEC]: SPEC_BASE });
  commitAll(root, 'item: docs');
  write(root, NEWSPEC, SKIPPED);
  commitAll(root, 'feat: novo teste');
  const picked = rev(root);
  advanceDevElsewhere(root, (r) => {
    git(r, ['cherry-pick', picked]);
    write(r, 'docs/b.md', '# b\n');
    dropLine(r, SPEC, 'expect(1)');
  }, 'b: its own work');
  git(root, ['rebase', '-q', 'development']);
  assert.deepEqual(git(root, ['log', '--format=%s', 'refs/heads/development..HEAD']).split('\n'), ['item: docs'], 'fixture: the rebase dropped the picked commit');
  return root;
}

test('AC-10 (own commit absorbed by a cherry-pick, then dropped by a rebase): the item\'s it.skip is still a hit; development\'s own test change is viaMerge', { timeout: 600000 }, () => {
  const root = pickedThenRebased();
  toValidation(root);
  openRound(root);
  baseMoved(root);
  const r = diffCli(root, ['weakened']);
  assert.ok(r.json, `weakened JSON: ${r.stderr}${r.stdout}`);
  assert.deepEqual(kinds(r.json.hits), [`${NEWSPEC} skip-added`]);
  assert.equal(r.status, 1);
  const via = viaMergePaths(r.json);
  assert.ok(via.includes(SPEC) && via.includes('docs/b.md'), `development's paths are viaMerge: ${JSON.stringify(via)}`);
  assert.ok(!via.includes(NEWSPEC), `the item's it.skip is not viaMerge: ${JSON.stringify(via)}`);
});

test('AC-13 (own commit absorbed by a cherry-pick, then dropped by a rebase): integrity.weakening lists only the item\'s it.skip', { timeout: 600000 }, () => {
  const root = pickedThenRebased();
  const wk = factsCli(root).json?.integrity?.weakening;
  assert.ok(wk, 'integrity.weakening is in the facts');
  assert.deepEqual(wk.files, [NEWSPEC]);
  assert.equal(wk.applies, true);
});

// The item commits on a detached HEAD (an it.skip, then its implementation)
// and moves its branch there with `reset --hard`; a branch cut from it is
// merged into development, which also drops an expect( of its own; the item
// then fast-forwards onto development.
function resetThenFastForwarded() {
  const { root } = newItem({ [SPEC]: SPEC_BASE });
  git(root, ['checkout', '-q', '--detach']);
  write(root, NEWSPEC, SKIPPED);
  commitAll(root, 'feat: novo teste');
  write(root, ITEM_FILE, 'export const item = 1;\n');
  commitAll(root, 'feat: implementation');
  const tip = rev(root);
  git(root, ['checkout', '-q', BRANCH]);
  git(root, ['reset', '-q', '--hard', tip]);
  advanceDevElsewhere(root, (r) => dropLine(r, SPEC, 'expect(1)'));
  git(root, ['checkout', '-q', '-b', 'fix/stacked', BRANCH]);
  write(root, 'docs/s.md', '# s\n');
  commitAll(root, 'stacked item');
  git(root, ['checkout', '-q', 'development']);
  git(root, ['merge', '-q', '--no-ff', '-m', 'merge fix/stacked', 'fix/stacked']);
  git(root, ['checkout', '-q', BRANCH]);
  git(root, ['merge', '-q', '--ff-only', 'development']);
  assert.ok(isFastForwarded(root), 'fixture: the item fast-forwarded onto development');
  return root;
}

test('AC-10 (own commits brought by a reset, absorbed, then fast-forward): every commit the reset brought is the item\'s — its it.skip is still a hit', { timeout: 600000 }, () => {
  const root = resetThenFastForwarded();
  toValidation(root);
  openRound(root);
  baseMoved(root);
  const r = diffCli(root, ['weakened']);
  assert.ok(r.json, `weakened JSON: ${r.stderr}${r.stdout}`);
  assert.deepEqual(kinds(r.json.hits), [`${NEWSPEC} skip-added`]);
  const via = viaMergePaths(r.json);
  assert.ok(via.includes(SPEC) && via.includes('docs/s.md'), `development's paths are viaMerge: ${JSON.stringify(via)}`);
  assert.ok(!via.includes(NEWSPEC), `the item's it.skip is not viaMerge: ${JSON.stringify(via)}`);
});

// Information missing: the fast-forward window is compared plainly.
function plainWeakened(root, label) {
  const r = diffCli(root, ['weakened']);
  assert.ok(r.json, `${label} weakened JSON: ${r.stderr}${r.stdout}`);
  assert.deepEqual(kinds(r.json.hits), [`${SPEC} assertion-removed`], `${label}: the plain comparison: ${JSON.stringify(r.json.hits)}`);
  assert.deepEqual(viaMergePaths(r.json), [], `${label}: nothing is viaMerge`);
}

test('AC-10 (fails closed, older state): photographs without recorded heads — the fast-forward window is compared plainly', { timeout: 600000 }, () => {
  const root = fastForwarded();
  toValidation(root);
  openRound(root);
  patchState(root, (s) => {
    delete s.testLock.head;
    delete s.gate.heads;
  });
  plainWeakened(root, '[no heads]');
  const wk = factsCli(root).json?.integrity?.weakening;
  assert.deepEqual(wk?.files, [SPEC], `weakening: ${JSON.stringify(wk)}`);
});

test('AC-10 (fails closed, reflog gone): a branch reflog that no longer reaches the photographs\' heads — the window is compared plainly', { timeout: 600000 }, () => {
  const root = fastForwarded();
  toValidation(root);
  openRound(root);
  git(root, ['reflog', 'expire', '--expire=now', '--expire-unreachable=now', `refs/heads/${BRANCH}`]);
  plainWeakened(root, '[reflog expired]');
});

test('AC-10 (fails closed, reflog short of the round photograph): the entry that set the round photograph\'s HEAD is gone — the window is compared plainly', { timeout: 600000 }, () => {
  const root = fastForwarded();
  toValidation(root);
  openRound(root);
  assert.equal(state(root).gate.heads[0], rev(root), 'fixture: the round photographed the branch tip');
  git(root, ['reflog', 'delete', `refs/heads/${BRANCH}@{0}`]);
  plainWeakened(root, '[newest entry deleted]');
});

test('AC-10 (fails closed, HEAD off the branch): a detached HEAD has no branch reflog — the window is compared plainly', { timeout: 600000 }, () => {
  const root = fastForwarded();
  toValidation(root);
  openRound(root);
  git(root, ['checkout', '-q', '--detach']);
  plainWeakened(root, '[detached]');
});

test('AC-9 · AC-10: every photograph records the HEAD of its moment — testLock.head at the lock, gate.heads[round-1] at round start and round retry, the lock\'s kept on re-entry', { timeout: 600000 }, () => {
  const { root } = newItem({ [SRC]: sourceBody(12) });
  const lockHead = rev(root);
  assert.equal(state(root).testLock.head, lockHead, 'testLock.head');
  write(root, ITEM_FILE, 'export const item = 1;\n');
  commitAll(root, 'feat: implementation');
  assert.notEqual(rev(root), lockHead, 'fixture: HEAD moved after the lock');
  ok(w(root, ['stage', 'tests', '--rewind', 'faltou um teste']), 'stage tests --rewind');
  ok(w(root, ['stage', 'implementation', '--no-red-check', 'fixture without tests']), 're-entry in implementation');
  assert.equal(state(root).testLock.head, lockHead, 'testLock.head kept on re-entry');
  toValidation(root);
  openRound(root);
  assert.deepEqual(state(root).gate.heads, [rev(root)], 'gate.heads after round 1');
  const atStart = rev(root);
  commitAll(root, 'chore: same tree');
  assert.notEqual(rev(root), atStart, 'fixture: HEAD moved after round start');
  ok(w(root, ['round', 'retry', 'infra']), 'round retry');
  assert.deepEqual(state(root).gate.heads, [rev(root)], 'gate.heads[0] rewritten by the retry');
});
