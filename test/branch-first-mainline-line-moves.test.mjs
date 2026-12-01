// Fix branch-first-mainline AC-4 (gate rounds 1–2) — `guard-stage` judges a
// whole command line before it runs and fails closed (pipeline.md, "Falha
// fechada na linha de comando"): it does not predict where each move leaves
// the tree; it collects every branch the line MAY leave it on (the on-disk
// branch and every destination of every move, never discarded by a later
// move; `-`, `@{…}` count as mainline) and denies the committing verb when
// development or main is among them.
// Every line is first run for real (in a twin repo) and the commit's landing
// place is checked against the row's kind:
//   - 'deny'      the commit really lands on development/main → the guard denies
//   - 'over-deny' the commit lands elsewhere, but the line passes through a
//                 mainline-possible move → the guard denies by design (the
//                 accepted over-block: run the move and the commit apart)
//   - 'allow'     the commit lands elsewhere and no move of the line can
//                 reach the mainline → the guard allows
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/branch-first-mainline-line-moves.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeRepo, git, write, hook } from './test-kit.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const SESSION = 's1';
const MAINLINE = ['development', 'main'];

// A tree whose HEAD went development → …path, ending on the last branch of
// `path`; with `remote`, an `origin` holding a branch the tree lacks.
function tree({ path = ['feature-a'], remote = false } = {}) {
  const root = makeRepo({ 'a.txt': 'a\n' }, { branch: path[0] });
  temps.push(root);
  for (const b of path.slice(1)) git(root, ['checkout', '-qb', b]);
  if (remote) {
    const up = makeRepo({ 'a.txt': 'a\n' }, { branch: 'remote-only' });
    temps.push(up);
    git(up, ['branch', 'team/nested']);
    git(root, ['remote', 'add', 'origin', up]);
    git(root, ['fetch', '-q', 'origin']);
  }
  return root;
}

// The item the guard reads: started on the tree's branch, no waiver.
function withItem(root) {
  const state = {
    item: 'meu-item',
    slug: 'meu-item',
    type: 'fix',
    flow: 2,
    stage: 'tests',
    session: SESSION,
    touched: new Date().toISOString(),
    created: new Date().toISOString().slice(0, 10),
    artifacts: { doc: 'docs/fixes/x-meu-item.md', tests: [] },
    startBranch: git(root, ['branch', '--show-current']),
  };
  write(root, '.claude/state/current.json', JSON.stringify(state, null, 2) + '\n');
  return root;
}

const heads = (root) =>
  Object.fromEntries(
    git(root, ['for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads'])
      .split('\n')
      .filter(Boolean)
      .map((l) => l.split(' '))
  );

// Runs `line` for real: which branches the commit moved, and whether it ran.
function truth(opts, line) {
  const root = tree(opts);
  const before = heads(root);
  const headBefore = git(root, ['rev-parse', 'HEAD']);
  const real = line.replaceAll('git commit -m x', 'git commit -q --allow-empty -m x');
  spawnSync('bash', ['-c', real], { cwd: root, encoding: 'utf8' });
  const after = heads(root);
  const moved = Object.keys(after).filter((b) => before[b] !== undefined && before[b] !== after[b]);
  const detachedMoved = git(root, ['branch', '--show-current']) === '' && git(root, ['rev-parse', 'HEAD']) !== headBefore;
  return { moved, ran: moved.length > 0 || detachedMoved || Object.keys(after).some((b) => before[b] === undefined) };
}

// Whether this git detaches HEAD on `git checkout @`. Older git did (`@` was
// read as a commit); newer git reads it as `HEAD` and stays on the branch, so
// the commit after it really lands on development. The guard denies either
// way; only the row's ground truth depends on the git that runs the suite.
const CHECKOUT_AT_DETACHES = (() => {
  const root = tree();
  spawnSync('git', ['checkout', '-q', '@'], { cwd: root, encoding: 'utf8' });
  return git(root, ['branch', '--show-current']) === '';
})();

const decide = (root, command) => hook(root, 'guard-stage.mjs', { tool_name: 'Bash', tool_input: { command }, cwd: root, session_id: SESSION });

// [line, tree options, kind: 'deny' | 'over-deny' | 'allow']
const LINES = [
  // `-` after moves made by the line itself (depth finding).
  ['git switch development && git switch feature-a && git switch - && git commit -m x', { path: ['feature-b', 'feature-a'] }, 'deny'],
  ['git switch development && git switch - && git commit -m x', {}, 'over-deny'],
  ['git switch development && git switch feature-a && git switch @{-2} && git commit -m x', {}, 'over-deny'],
  ['git switch development && git switch feature-a && git switch development && git switch @{-2} && git commit -m x', {}, 'deny'],
  // Beyond the line's own moves, the disk's reflog — offset by them.
  ['git switch feature-b && git switch @{-3} && git commit -m x', { path: ['feature-b', 'feature-a'] }, 'deny'],
  ['git switch development; git switch @{-3}; git commit -m x', {}, 'deny'],
  // `HEAD` as the operand (refute findings): no move. `@` detaches on older git
  // (CHECKOUT_AT_DETACHES).
  ['git switch development && git checkout HEAD && git commit -m x', {}, 'deny'],
  ['git switch development && git checkout HEAD -- && git commit -m x', {}, 'deny'],
  ['git switch development; git checkout HEAD --; git commit -m x', {}, 'deny'],
  ['git switch development; git switch HEAD; git commit -m x', {}, 'deny'],
  ['git switch development && git checkout @ && git commit -m x', {}, CHECKOUT_AT_DETACHES ? 'over-deny' : 'deny'],
  ['git switch development && git checkout HEAD && git switch - && git commit -m x', {}, 'over-deny'],
  // A move git refuses is no move: the line goes on where the tree was.
  ['git switch development; git switch nope; git commit -m x', {}, 'deny'],
  ['git switch development; git checkout nope; git commit -m x', {}, 'deny'],
  ['git switch development; git switch -c feature-a; git commit -m x', {}, 'deny'],
  ['git switch development; git checkout -b feature-a; git commit -m x', {}, 'deny'],
  ['git switch development; git switch --detach nope; git commit -m x', {}, 'deny'],
  ['git switch development; git switch --detach @{-5}; git commit -m x', {}, 'deny'],
  ['git switch development; git switch HEAD~0; git commit -m x', {}, 'deny'],
  ['git switch --detach; git switch development; git switch -; git commit -m x', {}, 'deny'],
  ['git switch --detach; git switch development; git checkout -; git commit -m x', {}, 'over-deny'],
  ['git switch development; git switch --no-guess remote-only; git commit -m x', { remote: true }, 'deny'],
  ['git switch development; git switch nested; git commit -m x', { remote: true }, 'deny'],
  ['git switch development; git switch --create feature-a; git commit -m x', {}, 'deny'],
  ['git switch development; git branch -d nope-x; git switch nope-x; git commit -m x', {}, 'deny'],
  ['git switch development; git branch --list nope-x; git switch nope-x; git commit -m x', {}, 'deny'],
  ['git switch development; git branch -D feature-b; git switch feature-b; git commit -m x', { path: ['feature-b', 'feature-a'] }, 'deny'],
  ['git switch development; git branch -D feature-b; git switch --detach feature-b; git commit -m x', { path: ['feature-b', 'feature-a'] }, 'deny'],
  ['git switch development; git branch -m feature-b feature-c; git switch feature-b; git commit -m x', { path: ['feature-b', 'feature-a'] }, 'deny'],
  // The line visits development and then really moves away before the
  // commit: the commit lands off the mainline, yet development stays among
  // the possible branches, so the guard denies by design (over-block).
  ['git switch development; git switch remote-only; git commit -m x', { remote: true }, 'over-deny'],
  ['git switch development; git checkout remote-only; git commit -m x', { remote: true }, 'over-deny'],
  ['git switch -c fix-y && git switch development && git switch fix-y && git commit -m x', {}, 'over-deny'],
  ['git switch development && git branch fix-z && git switch fix-z && git commit -m x', {}, 'over-deny'],
  ['git switch development && git branch fix-z && git branch -m fix-z fix-w && git checkout fix-w && git commit -m x', {}, 'over-deny'],
  ['git switch development && git branch -c feature-a fix-c && git switch fix-c && git commit -m x', {}, 'over-deny'],
  ['git switch development; git branch -D feature-b; git branch feature-b; git switch feature-b; git commit -m x', { path: ['feature-b', 'feature-a'] }, 'over-deny'],
  ['git switch development; git switch -C feature-a; git commit -m x', {}, 'over-deny'],
  ['git switch development; git switch --force-create feature-a; git commit -m x', {}, 'over-deny'],
  ['git branch fix-y && git switch development && git switch --detach fix-y && git commit -m x', {}, 'over-deny'],
  ['git switch development && git rebase development feature-a && git switch - && git commit -m x', {}, 'over-deny'],
  // No move of the line can reach the mainline: the guard lets it through.
  ['git switch feature-b && git commit -m x', { path: ['feature-b', 'feature-a'] }, 'allow'],
  ['git switch -c fix-y && git commit -m x', {}, 'allow'],
];

for (const [line, opts, kind] of LINES) {
  const expected = kind === 'allow' ? 'allow' : 'deny';
  test(`AC-4 line moves: \`${line}\` → ${kind}`, () => {
    const real = truth(opts, line);
    assert.ok(real.ran, `fixture: the commit of \`${line}\` ran for real`);
    const onMainline = real.moved.some((b) => MAINLINE.includes(b));
    assert.equal(onMainline, kind === 'deny', `ground truth: the commit moved ${JSON.stringify(real.moved)}`);
    const res = decide(withItem(tree(opts)), line);
    assert.equal(res.decision, expected, `${line} — ${res.reason}`);
    if (expected === 'deny') assert.ok(res.reason.includes('merge-approved.mjs'), res.reason);
  });
}

// Each tree keeps its own history: a move aimed at another tree (`-C`) is not
// a move of this one, so this tree's `-` still reads its own past.
test('AC-4 line moves: `git -C <other> switch …` does not count as a move of this tree for `-`', () => {
  const root = withItem(tree());
  const other = join(mkdtempSync(join(tmpdir(), 'wt-other-')), 'tree');
  temps.push(other);
  git(root, ['worktree', 'add', '-q', '-b', 'worktree-y', other]);
  // The other tree leaves worktree-y; this tree went development → feature-a,
  // so its `-` is development.
  const line = `git -C ${other} switch development && git switch - && git commit -m x`;
  const res = decide(root, line);
  assert.equal(res.decision, 'deny', res.reason);
});
