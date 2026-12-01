// Fix branch-first-mainline AC-4 (gate round 2) — `guard-stage` judges a
// whole command line before it runs, and no prediction of where each move
// leaves the tree holds: the shell skips statements (`&&`, `||`), git refuses
// moves (a branch checked out in another worktree, a bad start point, an
// unmerged delete, an invalid name) and reads names this hook cannot
// (`@{-01}`, `@{-+1}`, a variable, a substitution, an abbreviated option).
// So the guard keeps, per target tree, every branch the line may have left
// it on — the branch on disk first — and never drops one; a name that is not
// provably a plain branch counts as development/main. A committing git verb
// is denied when development or main is among them.
// Every DENY row is first run for real (in a twin repo): the commit must
// land on development/main there, so each row is a commit the guard let
// through before. The ALLOW rows are moves the guard can still prove: a
// create lands on the new branch whatever its start point, a detach and a
// path checkout leave no branch, and `xargs` appends only to its own
// statement.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/branch-first-mainline-possible.test.mjs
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
const tmp = (prefix) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  temps.push(d);
  return d;
};

// A repository that is not the tree: `git -C <it> branch x` creates x there.
const OTHER = tmp('other-repo-');
git(OTHER, ['init', '-q', '-b', 'development']);
git(OTHER, ['config', 'user.email', 't@t']);
git(OTHER, ['config', 'user.name', 't']);
git(OTHER, ['commit', '-q', '--allow-empty', '-m', 'o']);

// A tree whose HEAD went development → …path (so `@{-1}` is the branch
// before the last), with the options each row needs:
//   elsewhere   a branch checked out in another worktree (git refuses it here)
//   unmerged    a branch given a commit development lacks (`branch -d` refuses it)
//   remotes     remotes and the branches each holds (`shared` on two = ambiguous)
//   stash       a stash entry (`git stash branch`)
//   on          the branch the tree ends on (default: the last of `path`)
function tree({ path = ['feature-a'], elsewhere, unmerged, remotes = {}, stash = false, on } = {}) {
  const root = makeRepo({ 'a.txt': 'a\n' }, { branch: path[0] });
  temps.push(root);
  for (const b of path.slice(1)) git(root, ['checkout', '-qb', b]);
  if (on) git(root, ['checkout', '-q', on]);
  if (elsewhere) git(root, ['worktree', 'add', '-q', '-b', elsewhere, join(tmp('wt-else-'), 't')]);
  if (unmerged) {
    const sha = git(root, ['commit-tree', `${unmerged}^{tree}`, '-p', unmerged, '-m', 'only-here']);
    git(root, ['update-ref', `refs/heads/${unmerged}`, sha]);
  }
  for (const [name, branch] of Object.entries(remotes)) {
    const up = makeRepo({ 'a.txt': 'a\n' }, { branch });
    temps.push(up);
    git(root, ['remote', 'add', name, up]);
    git(root, ['fetch', '-q', name]);
  }
  if (stash) {
    write(root, 'a.txt', 'changed\n');
    git(root, ['stash', '-q']);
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

// Runs `line` for real and returns the branches that hold its commit — a
// branch the line created counts (`switch --cre=main`), and so does one that
// points at development through a symbolic ref. null = the commit never ran.
function landing(opts, line) {
  const root = tree(opts);
  const real = line.replaceAll('git commit -m x', 'git commit -q --allow-empty -m probe-commit');
  spawnSync('bash', ['-c', real], { cwd: root, encoding: 'utf8' });
  const sha = git(root, ['log', '--all', '--format=%H', '--grep=^probe-commit$']);
  if (!sha) return null;
  return git(root, ['branch', '--format=%(refname:short)', '--contains', sha]).split('\n').filter(Boolean);
}

const decide = (root, command) => hook(root, 'guard-stage.mjs', { tool_name: 'Bash', tool_input: { command }, cwd: root, session_id: SESSION });

// [id, line, tree options]: the commit lands on development/main for real.
const DENIED = [
  // Gate round 2, depth: `@{-N}` written another way, a switch git refuses
  // (the branch is checked out in another worktree) then `-`, an unmerged
  // delete git refuses, a rebase onto a branch that does not exist.
  ['depth A', 'git switch @{-01} && git commit -m x', {}],
  ['depth B', 'git checkout @{-01} && git commit -m x', {}],
  ['depth A2', 'git switch @{-+1} && git commit -m x', {}],
  ['depth C', 'git switch wt-c; git switch -; git commit -m x', { elsewhere: 'wt-c' }],
  ['depth C2', 'git switch wt-c || git switch - && git commit -m x', { elsewhere: 'wt-c' }],
  ['depth D', 'git switch development; git rebase development nope; git commit -m x', {}],
  [
    'depth G',
    'git branch -d feature-b; git switch development; git switch feature-b; git switch -; git commit -m x',
    { path: ['feature-b', 'feature-a'], unmerged: 'feature-b' },
  ],
  ['depth I', 'git switch development && git checkout refs/heads/feature-b && git checkout - && git commit -m x', { path: ['feature-b', 'feature-a'] }],
  ['depth F', 'git switch @{-1} && git commit -m x', {}],
  // Gate round 2, spec-blind: branches the line deletes, creates from a bad
  // start point, names git refuses, a branch made in another repository, a
  // `--track` of a branch the remote lacks, an ambiguous remote guess.
  ['blind P1', 'git switch development; git branch -D feature-a; git switch -; git commit -m x', {}],
  ['blind P2', 'git switch development; git branch -D feature-a; git checkout -; git commit -m x', {}],
  ['blind P3', 'git switch development; git branch fix-q nope; git switch fix-q; git commit -m x', {}],
  ['blind P4', 'git switch development; git branch a..b; git switch a..b; git commit -m x', {}],
  ['blind P5', 'git switch development; git branch -d feature-a; git switch -c feature-a; git commit -m x', { unmerged: 'feature-a' }],
  ['blind P6', `git switch development; git -C ${OTHER} branch fix-q; git switch fix-q; git commit -m x`, {}],
  ['blind P7', 'git switch development; git switch -c fix-q nope; git commit -m x', {}],
  ['blind P8', 'git switch development; git switch --track origin/nope; git commit -m x', {}],
  ['blind P9', 'git switch development; git rebase development nope; git commit -m x', {}],
  ['blind P10', 'git switch development; git switch shared; git commit -m x', { remotes: { origin: 'shared', upstream: 'shared' } }],
  ['blind P11', 'git switch development; git branch -D feature-a; git checkout feature-a; git commit -m x', {}],
  ['blind P12', 'git switch development; git switch -c; git commit -m x', {}],
  // Gate round 2, concurrency: the statements `||` / `&&` skip.
  ['concurrency 1', 'git switch development || git switch feature-a; git commit -m x', {}],
  ['concurrency 2', 'git switch development && git switch nope && git switch feature-a; git commit -m x', {}],
  // The branch on disk stays possible: a tree on development whose switch
  // away git refuses commits on development.
  ['disk stays', 'git switch wt-c; git commit -m x', { elsewhere: 'wt-c', on: 'development' }],
  // Gate round 2, input: creates git refuses, path checkouts, `HEAD`.
  ['input 1', 'git switch development; git switch -c "bad name"; git commit -m x', {}],
  ['input 2', 'git switch development; git checkout -b newb nonexistent-ref; git commit -m x', {}],
  ['input 3', 'git switch development; git switch -c newb2 nonexistent-ref; git commit -m x', {}],
  ['input 4', 'git switch development; git checkout -- feature-a; git commit -m x', {}],
  ['input 5', 'git switch development; git checkout -q HEAD; git commit -m x', {}],
  ['input 6', 'git switch development; git checkout -- ; git commit -m x', {}],
  ['input 7', 'git switch development; git checkout -p feature-a; git commit -m x', {}],
  // Names the shell computes when it runs: a variable, a substitution, a
  // brace, the operands `xargs` appends.
  ['shell $VAR', 'B=development; git switch $B && git commit -m x', {}],
  ['shell $( )', 'git switch $(echo development) && git commit -m x', {}],
  ['shell backtick', 'git switch `echo development` && git commit -m x', {}],
  ['shell brace', 'git switch {development,} && git commit -m x', {}],
  ['shell xargs', 'echo development | xargs git switch && git commit -m x', {}],
  // Options git takes abbreviated: the branch they create is development/main.
  ['option --cre=', 'git switch --cre=main && git commit -m x', {}],
  ['option --orp=', 'git checkout --orp=main && git commit -m x', {}],
  ['option --tra', 'git checkout --tra origin/main && git commit -m x', { remotes: { origin: 'main' } }],
  // Other git verbs that leave the tree on a branch: a symbolic ref (HEAD,
  // or a branch that points at development) and `stash branch`.
  ['symbolic-ref HEAD', 'git symbolic-ref HEAD refs/heads/development && git commit -m x', {}],
  ['symbolic-ref alias', 'git symbolic-ref refs/heads/alias refs/heads/development && git switch alias && git commit -m x', {}],
  ['stash branch', 'git stash branch main && git commit -m x', { stash: true }],
  // A create of development/main, its name in the next word or the cluster.
  ['create -c main', 'git switch -c main && git commit -m x', {}],
  ['create --create main', 'git switch --create main && git commit -m x', {}],
  ['create -qbmain', 'git checkout -qbmain && git commit -m x', {}],
  // Forms whose branch is still read: after `--` for switch, before an empty
  // `--` for checkout, and the <branch> of `rebase --root`.
  ['switch --', 'git switch -- development && git commit -m x', {}],
  ['checkout <branch> --', 'git checkout development -- && git commit -m x', {}],
  ['rebase --root', 'git rebase --root development && git commit -m x', {}],
];

for (const [id, line, opts] of DENIED) {
  test(`AC-4 possible branches (${id}): \`${line}\` may commit on the mainline → denied`, () => {
    const on = landing(opts, line);
    assert.ok(on, `fixture: the commit of \`${line}\` ran for real`);
    assert.ok(
      on.some((b) => MAINLINE.includes(b)),
      `fixture: the commit of \`${line}\` lands on development/main for real (it landed on ${JSON.stringify(on)})`
    );
    const res = decide(withItem(tree(opts)), line);
    assert.equal(res.decision, 'deny', `${line} — ${res.reason}`);
    assert.ok(res.reason.includes('merge-approved.mjs'), res.reason);
  });
}

// [id, line, tree options]: moves the guard can prove do not reach the
// mainline, from a tree on feature-a. The commit lands off the mainline for
// real, and the guard allows it.
const ALLOWED = [
  // A create lands on the new branch: its start point is not where it goes.
  ['create -c', 'git switch -c fix-y development && git commit -m x', {}],
  ['create -b', 'git checkout -b fix-y development && git commit -m x', {}],
  ['create --create=', 'git switch --create=fix-y development && git commit -m x', {}],
  ['create --create', 'git switch --create fix-y development && git commit -m x', {}],
  ['create -qcname', 'git switch -qcfix-y development && git commit -m x', {}],
  // A detach leaves no branch to commit on.
  ['detach', 'git switch --detach development && git commit -m x', {}],
  ['detach -d', 'git switch -d development && git commit -m x', {}],
  ['checkout -d', 'git checkout -d development && git commit -m x', {}],
  // A path checkout and `HEAD` leave the branch where it is.
  ['path --', 'git checkout development -- a.txt && git commit -m x', {}],
  ['patch -p', 'git checkout -p development && git commit -m x', {}],
  ['patch --patch', 'git checkout --patch development && git commit -m x', {}],
  ['HEAD', 'git checkout HEAD && git commit -m x', {}],
  // `xargs` appends operands only to its own statement.
  ['xargs elsewhere', 'echo HEAD | xargs git log -1 && git switch -c fix-y && git commit -m x', {}],
  // A plain branch name that is not the mainline.
  ['other branch', 'git switch -c fix-y && git switch feature-a && git commit -m x', {}],
  // A rebase commits on its <branch> operand; its <upstream> is not a move.
  ['rebase <up> <branch>', 'git rebase development feature-a && git commit -m x', {}],
  // A symbolic ref that only reads.
  ['symbolic-ref read', 'git symbolic-ref HEAD && git commit -m x', {}],
];

for (const [id, line, opts] of ALLOWED) {
  test(`AC-4 possible branches (${id}): \`${line}\` commits off the mainline → allowed`, () => {
    const on = landing(opts, line);
    assert.ok(on, `fixture: the commit of \`${line}\` ran for real`);
    assert.ok(!on.some((b) => MAINLINE.includes(b)), `fixture: the commit of \`${line}\` lands off the mainline (on ${JSON.stringify(on)})`);
    const res = decide(withItem(tree(opts)), line);
    assert.equal(res.decision, 'allow', `${line} — ${res.reason}`);
  });
}

// The mainline checks that read the branch (pull, reset, a bare push, merge)
// read the same possibilities: `@{-01}` from feature-a is development.
for (const command of ['git switch @{-01} && git pull', 'git switch @{-01} && git reset --hard feature-a', 'git switch @{-01} && git push']) {
  test(`AC-4 possible branches neighbour: \`${command}\` from feature-a → denied`, () => {
    const res = decide(withItem(tree()), command);
    assert.equal(res.decision, 'deny', res.reason);
  });
}

test('AC-4 possible branches neighbour: `git switch @{-01} && git merge feature-a` from feature-a, without approval → denied', () => {
  const res = decide(withItem(tree()), 'git switch @{-01} && git merge feature-a');
  assert.equal(res.decision, 'deny', res.reason);
  assert.ok(res.reason.includes('merge-question'), res.reason);
});
