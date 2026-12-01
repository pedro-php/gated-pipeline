// Fix gate-followups — gate round 1 findings on the base rule (Defeito 4),
// pinned here (the suites of the tests stage are locked):
//   AC-10 · AC-11 · AC-12 · AC-13  when `development` absorbed one of the
//         item's OWN commits made after the `from` photograph — a cherry-pick
//         merged through another item, or a branch cut from the item and
//         merged first — the item's change is still the item's: its it.skip,
//         its gutted test config and its source lines stay in `weakened`,
//         `lines`, the gate-mutate plan and `integrity.weakening`, and the
//         paths are not in `viaMerge`. The rule fails closed: a path the
//         item's own commits touched before the base moved is compared from
//         `from` to `to`; a branch that fast-forwarded onto `development`
//         (its first-parent line is development's) gets the plain window.
//   AC-10.e · AC-11.b (committed)  a commit the item makes AFTER merging
//         `development` is not absorbed: on a path `development` also
//         changed, only the item's line is a hit / a range.
// Each scenario is a real run: an item walked by `wf.mjs`, its photographs
// and bases recorded by `round start` itself.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-followups-round1-window.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { windowFrom, weakenedHits, snapshotTree, forkBase, diffLines } from './gate-diff.mjs';
import {
  newItem,
  toValidation,
  openRound,
  mergeDev,
  advanceDev,
  diffCli,
  mutate,
  factsCli,
  git,
  write,
  state,
  cleanup,
  commitAll,
  sourceBody,
  rewriteLines,
  dropLine,
  viaMergePaths,
  SPEC_BASE,
  BRANCH,
} from './gate-followups-kit.test.mjs';

const scratch = [];
after(() => {
  cleanup();
  for (const r of scratch) rmSync(r, { recursive: true, force: true });
});

const SRC = 'server/src/o/outro.service.ts';
const NEWSPEC = 'server/src/o/novo.spec.ts';
const CONFIG = 'server/jest.config.ts';
const SKIPPED = "it.skip('novo', () => {\n  expect(1).toBe(1);\n});\n";

// Round 1 open; then the round-1 fixer of THIS item touches, for the first
// time, a source file (line 10) and adds a test file with it.skip — a commit
// made after the round-1 photograph.
function itemWithRound1Fix() {
  const { root } = newItem({ [SRC]: sourceBody(12), 'server/src/o/outro.spec.ts': "it('guard', () => {});\n" });
  toValidation(root);
  openRound(root);
  rewriteLines(root, SRC, 10, 10, 'a');
  write(root, NEWSPEC, SKIPPED);
  commitAll(root, 'fix: round 1');
  return { root, fix: git(root, ['rev-parse', 'HEAD']) };
}

// merge-approved.mjs's step for another item: a local `git merge --no-ff` on development.
function mergeIntoDevelopment(root, branch) {
  git(root, ['checkout', '-q', 'development']);
  git(root, ['merge', '-q', '--no-ff', '-m', `merge ${branch}`, branch]);
  git(root, ['checkout', '-q', BRANCH]);
}

function baseMoved(root) {
  const b = state(root).gate.bases;
  assert.equal(b.length, 2, `fixture: two bases recorded: ${JSON.stringify(b)}`);
  assert.ok(b[0] && b[1] && b[0] !== b[1], `fixture: the base moved between the photographs: ${JSON.stringify(b)}`);
}

// The item's round-1 fix is the item's in every window reader of round 2.
function assertFixIsTheItems(root, label) {
  const weak = diffCli(root, ['weakened']);
  assert.ok(weak.json, `${label} weakened JSON: ${weak.stderr}${weak.stdout}`);
  assert.deepEqual(weak.json.hits.filter((h) => h.path === NEWSPEC).map((h) => h.kind), ['skip-added'], `${label}: the item's own it.skip is a hit: ${JSON.stringify(weak.json.hits)}`);
  assert.equal(weak.status, 1, `${label}: the unjustified it.skip fails the gate`);
  const via = viaMergePaths(weak.json);
  assert.ok(!via.includes(NEWSPEC) && !via.includes(SRC), `${label}: the item's paths are not viaMerge: ${JSON.stringify(via)}`);
  const lines = diffCli(root, ['lines']);
  const file = (lines.json?.files ?? []).find((f) => f.path === SRC);
  assert.ok(file, `${label}: ${SRC} is in the fix diff: ${JSON.stringify(lines.json)}`);
  assert.deepEqual(file.ranges, [[10, 10]], `${label}: the fix line`);
  const mu = mutate(root, ['--dry-run']);
  assert.ok(mu.json?.dryRun, `${label}: dry-run plan: ${mu.stderr}${mu.stdout}`);
  assert.ok(Object.values(mu.json.packages ?? {}).flat().includes('src/o/outro.service.ts:10-10'), `${label}: line 10 is mutated: ${JSON.stringify(mu.json.packages)}`);
  return via;
}

test('AC-10 · AC-11 · AC-12 (absorbed by cherry-pick): another item picks the round-1 fix, is merged, the item merges development — the fix is still the item\'s', { timeout: 600000 }, () => {
  const { root, fix } = itemWithRound1Fix();
  git(root, ['checkout', '-q', '-b', 'fix/b', 'development']);
  write(root, 'docs/b.md', '# b\n');
  commitAll(root, 'b work');
  git(root, ['cherry-pick', fix]);
  git(root, ['checkout', '-q', BRANCH]);
  mergeIntoDevelopment(root, 'fix/b');
  mergeDev(root);
  openRound(root);
  baseMoved(root);
  const via = assertFixIsTheItems(root, '[cherry-pick]');
  // What only development brought is still development's.
  assert.ok(via.includes('docs/b.md'), `the other item's file is viaMerge: ${JSON.stringify(via)}`);
});

test('AC-10 · AC-11 · AC-12 (absorbed by a stacked branch): a branch cut from the item after the fix is merged first — the fix is still the item\'s', { timeout: 600000 }, () => {
  const { root } = itemWithRound1Fix();
  git(root, ['checkout', '-q', '-b', 'fix/stacked', BRANCH]);
  write(root, 'docs/s.md', '# s\n');
  commitAll(root, 'stacked work');
  git(root, ['checkout', '-q', BRANCH]);
  mergeIntoDevelopment(root, 'fix/stacked');
  write(root, 'bump.txt', 'r2\n');
  openRound(root);
  baseMoved(root);
  assertFixIsTheItems(root, '[stacked]');
});

// Round 1's window (lock photograph → round 1): a branch cut from the item in
// the middle of implementation is merged into development before round 1.
function stackedBeforeRound1() {
  const { root } = newItem({ [CONFIG]: "export default { testMatch: ['**/*.spec.ts'] };\n" });
  write(root, NEWSPEC, SKIPPED);
  write(root, CONFIG, "export default { testMatch: ['**/nada.spec.ts'] };\n");
  commitAll(root, 'feat: implementation');
  git(root, ['checkout', '-q', '-b', 'fix/stacked', BRANCH]);
  write(root, 'docs/s.md', '# s\n');
  commitAll(root, 'stacked item');
  git(root, ['checkout', '-q', BRANCH]);
  mergeIntoDevelopment(root, 'fix/stacked');
  return root;
}

test('AC-10 (round 1, stacked): a branch cut from the item mid-implementation is merged before round 1 — the it.skip and the gutted config are still hits', { timeout: 600000 }, () => {
  const root = stackedBeforeRound1();
  toValidation(root);
  openRound(root);
  const s = state(root);
  assert.ok(s.testLock.base && s.gate.bases[0] && s.testLock.base !== s.gate.bases[0], `fixture: the base moved: ${s.testLock.base} → ${s.gate.bases[0]}`);
  const r = diffCli(root, ['weakened']);
  assert.ok(r.json, `weakened JSON: ${r.stderr}${r.stdout}`);
  assert.deepEqual(r.json.hits.map((h) => `${h.path} ${h.kind}`).sort(), [`${CONFIG} config-changed`, `${NEWSPEC} skip-added`].sort());
  assert.equal(r.status, 1, 'unjustified weakening fails the gate');
});

test('AC-13 (stacked): integrity.weakening still lists the item\'s it.skip and gutted config after development absorbed the commit that made them', { timeout: 600000 }, () => {
  const root = stackedBeforeRound1();
  const w = factsCli(root).json?.integrity?.weakening;
  assert.ok(w, 'integrity.weakening is in the facts');
  assert.deepEqual(w.files, [CONFIG, NEWSPEC].sort(), `weakening.files: ${JSON.stringify(w)}`);
  assert.equal(w.applies, true);
});

// AC-10.e / AC-11.b with the item's post-merge change COMMITTED (the rows'
// runner leaves it uncommitted): a commit made on top of the merged base
// cannot be in that base, so the path keeps the base rule.
test('AC-10.e (committed): the item commits another expect( removal after merging development — only the item\'s line is a hit, and the path is viaMerge', { timeout: 600000 }, () => {
  const path = 'server/src/o/outro.spec.ts';
  const { root } = newItem({ [path]: SPEC_BASE });
  toValidation(root);
  openRound(root);
  advanceDev(root, (r) => {
    dropLine(r, path, 'expect(1)');
    write(r, 'docs/nota-de-development.md', '# nota\n');
  });
  mergeDev(root);
  dropLine(root, path, 'expect(2)');
  commitAll(root, 'fix: after the merge');
  openRound(root);
  baseMoved(root);
  const r = diffCli(root, ['weakened']);
  assert.ok(r.json, `weakened JSON: ${r.stderr}${r.stdout}`);
  const hits = r.json.hits.filter((h) => h.path === path);
  assert.equal(hits.length, 1, `one hit, the item's: ${JSON.stringify(hits)}`);
  assert.equal(hits[0].kind, 'assertion-removed');
  assert.match(hits[0].text, /expect\(2\)/);
  assert.ok(viaMergePaths(r.json).includes(path), `viaMerge: ${JSON.stringify(r.json.viaMerge)}`);
});

test('AC-11.b (committed): the item commits line 10 after merging development\'s lines 1–3 — only [[10,10]] is in the fix diff', { timeout: 600000 }, () => {
  const { root } = newItem({ [SRC]: sourceBody(12) });
  toValidation(root);
  openRound(root);
  advanceDev(root, (r) => {
    rewriteLines(r, SRC, 1, 3, 'd');
    write(r, 'docs/nota-de-development.md', '# nota\n');
  });
  mergeDev(root);
  rewriteLines(root, SRC, 10, 10, 'a');
  commitAll(root, 'fix: after the merge');
  openRound(root);
  baseMoved(root);
  const r = diffCli(root, ['lines']);
  const file = (r.json?.files ?? []).find((f) => f.path === SRC);
  assert.ok(file, `${SRC} in files: ${JSON.stringify(r.json)}`);
  assert.deepEqual(file.ranges, [[10, 10]]);
});

// windowFrom alone, in a bare repository: the fixer's commit after the
// photograph is absorbed by development (a stacked merge), development then
// weakens a test of its own, and the item merges development — with a merge
// commit (`ff: false`), or by a fast-forward when the item made nothing since.
function absorbedRepo({ ff }) {
  const root = mkdtempSync(join(tmpdir(), 'gf-base-rule-'));
  scratch.push(root);
  const sh = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const put = (p, t) => {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), t);
  };
  sh('init', '-q', '-b', 'development');
  put('server/src/a.spec.ts', "it('a', () => {\n  expect(a).toBe(1);\n  expect(b).toBe(2);\n});\n");
  put('server/src/x.ts', 'export const x = 1;\n');
  put('server/src/dev.spec.ts', "it('d', () => {\n  expect(d).toBe(1);\n  expect(e).toBe(2);\n});\n");
  sh('add', '-A');
  sh('commit', '-qm', 'base');
  sh('checkout', '-qb', 'fix/item');
  put('server/src/x.ts', 'export const x = 2;\n');
  sh('commit', '-qam', 'item work');
  const from = snapshotTree(root);
  const fromBase = forkBase(root);
  put('server/src/a.spec.ts', "it('a', () => {\n  expect(a).toBe(1);\n});\n");
  sh('commit', '-qam', 'fix: weaken');
  sh('checkout', '-q', 'development');
  sh('merge', '-q', '--no-ff', '-m', 'merge stacked', 'fix/item');
  put('server/src/dev.spec.ts', "it('d', () => {\n  expect(d).toBe(1);\n});\n");
  sh('commit', '-qam', 'development weakens its own test');
  sh('checkout', '-q', 'fix/item');
  if (!ff) {
    put('bump.txt', 'r2\n');
    sh('add', '-A');
    sh('commit', '-qm', 'item: after the absorption');
  }
  sh('merge', '-q', '--no-edit', 'development');
  const head = sh('rev-parse', 'HEAD');
  assert.equal(head === sh('rev-parse', 'development'), ff, `fixture: the merge ${ff ? 'is' : 'is not'} a fast-forward`);
  const to = snapshotTree(root);
  const toBase = forkBase(root);
  assert.notEqual(fromBase, toBase, 'fixture: the base moved');
  return { root, from, to, fromBase, toBase };
}

test('AC-10 (windowFrom): an own commit development absorbed is compared from → to; what development alone changed stays rebased', () => {
  const { root, from, to, fromBase, toBase } = absorbedRepo({ ff: false });
  const win = windowFrom(root, from, fromBase, toBase);
  assert.equal(win.rebased, true);
  assert.deepEqual(win.viaMerge, ['server/src/dev.spec.ts'], 'only what development alone changed is viaMerge');
  assert.deepEqual(weakenedHits(root, win.from, to).map((h) => `${h.path} ${h.kind}`), ['server/src/a.spec.ts assertion-removed']);
  assert.deepEqual(diffLines(root, win.from, to).map((f) => f.path), ['bump.txt', 'server/src/a.spec.ts']);
});

test('AC-10 (windowFrom, fast-forward): the item branch fast-forwarded onto development — the first-parent line is development\'s, so the window is plain and the item\'s weakening is still a hit', () => {
  const { root, from, to, fromBase, toBase } = absorbedRepo({ ff: true });
  const win = windowFrom(root, from, fromBase, toBase);
  assert.deepEqual(win, { from, viaMerge: [], rebased: false }, 'the plain window');
  const hits = weakenedHits(root, win.from, to).map((h) => `${h.path} ${h.kind}`);
  assert.ok(hits.includes('server/src/a.spec.ts assertion-removed'), `the item's weakening: ${JSON.stringify(hits)}`);
});
