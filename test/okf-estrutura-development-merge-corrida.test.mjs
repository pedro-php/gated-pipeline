// Fix okf-estrutura-development — the tree the OKF check reads is the tree
// the merge commits (AC-9, R-3), also when development or the branch move
// while mergeApproved runs. mergeApproved pins development and the approved
// sha once, checks `git merge-tree --write-tree <dev> <sha>`, refuses when
// development moved before `git merge`, merges the sha (never the branch ref)
// and undoes a merge commit whose tree is not the checked one.
//
// The seam is a pass-through `git` on PATH (written at run time into a temp
// folder) that runs one action, once, right before or right after a chosen
// git subcommand: another merge landing on development, or a commit landing
// on the branch, at that exact point. Nothing in merge-approved.mjs changes
// for the test.
// Run: node --test .claude/hooks/okf-estrutura-development-merge-corrida.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { makeRepo, git, write, commitAll } from './test-kit.mjs';
import { validBundle, okFile, indexFile } from './okf-kit.test.mjs';
import { checkBundle } from './okf-check.mjs';
import { readApproval } from './merge-approved.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const tmp = (prefix) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  temps.push(d);
  return d;
};

const BR = 'fix/b';
const OTHER = 'fix/a';
const IGNORE = '.claude/state/\n.claude/worktrees/\nnode_modules/\n';
const STATE_DIR = ['.claude', 'state'];
const noChecks = () => ({ status: 0 });

// ------------------------------------------------------------------ the git shim

const REAL_GIT = (process.env.PATH ?? '')
  .split(delimiter)
  .map((d) => join(d, 'git'))
  .find((p) => existsSync(p));

const SHIM = [
  '#!/bin/sh',
  'fire() {',
  '  if [ -n "$SHIM_ONCE" ] && [ ! -e "$SHIM_ONCE" ]; then',
  '    : > "$SHIM_ONCE"',
  '    "$SHIM_NODE" "$SHIM_ACTION" >/dev/null 2>&1 || : > "$SHIM_ONCE.failed"',
  '  fi',
  '}',
  'if [ "before:$1" = "$SHIM_WHEN" ]; then fire; fi',
  '"$SHIM_REAL" "$@"',
  'rc=$?',
  'if [ "after:$1" = "$SHIM_WHEN" ]; then fire; fi',
  'exit $rc',
  '',
].join('\n');

// Another approved merge lands on development, in the main checkout (HEAD,
// index and working tree), as a second merge-approved run would.
const LAND_OTHER = [
  "import { spawnSync } from 'node:child_process';",
  `const r = spawnSync(process.env.SHIM_REAL, ['merge', '--no-ff', '-q', '-m', "Merge branch '${OTHER}' into development", 'refs/heads/${OTHER}']);`,
  'process.exit(r.status ?? 1);',
  '',
].join('\n');

// A commit with a doc without frontmatter lands on the approved branch (refs
// only: a temporary index, never the main checkout).
const MOVE_BRANCH = [
  "import { spawnSync } from 'node:child_process';",
  "import { rmSync } from 'node:fs';",
  "import { tmpdir } from 'node:os';",
  "import { join } from 'node:path';",
  'const idx = join(tmpdir(), `okf-race-index-${process.pid}`);',
  'const env = { ...process.env, GIT_INDEX_FILE: idx };',
  'const run = (args, input) => {',
  "  const r = spawnSync(process.env.SHIM_REAL, args, { env, input, encoding: 'utf8' });",
  '  if (r.status !== 0) process.exit(1);',
  '  return r.stdout.trim();',
  '};',
  `run(['read-tree', 'refs/heads/${BR}']);`,
  "const blob = run(['hash-object', '-w', '--stdin'], '# bad\\n\\nno frontmatter\\n');",
  "run(['update-index', '--add', '--cacheinfo', `100644,${blob},docs/features/bad.md`]);",
  "const tree = run(['write-tree']);",
  `const c = run(['commit-tree', tree, '-p', 'refs/heads/${BR}', '-m', 'moved']);`,
  `run(['update-ref', 'refs/heads/${BR}', c]);`,
  'rmSync(idx, { force: true });',
  '',
].join('\n');

// Runs `fn` with the shim first on PATH, firing `action` once at `when`
// (`before:<subcommand>` | `after:<subcommand>`). → { value, fired }.
async function withShim(when, action, fn) {
  assert.ok(REAL_GIT, 'fixture: git is on PATH');
  const dir = tmp('okf-race-shim-');
  const shim = join(dir, 'git');
  writeFileSync(shim, SHIM);
  chmodSync(shim, 0o755);
  const act = join(dir, 'action.mjs');
  writeFileSync(act, action);
  const once = join(dir, 'fired');
  const saved = {};
  const env = { PATH: `${dir}${delimiter}${process.env.PATH}`, SHIM_REAL: REAL_GIT, SHIM_NODE: process.execPath, SHIM_ACTION: act, SHIM_ONCE: once, SHIM_WHEN: when };
  for (const k of Object.keys(env)) saved[k] = process.env[k];
  Object.assign(process.env, env);
  try {
    const value = await fn();
    assert.ok(!existsSync(`${once}.failed`), `fixture: the ${when} action ran without error`);
    return { value, fired: existsSync(once) };
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

// ------------------------------------------------------------------ helpers

const rev = (root, r) => git(root, ['rev-parse', r]);
const parents = (root, r) => git(root, ['rev-list', '--parents', '-n', '1', r]).split(' ').slice(1);
const reflogCount = (root) => git(root, ['reflog', 'show', '--format=%H', 'refs/heads/development']).split('\n').filter(Boolean).length;
const mergeTree = (root, a, b) => git(root, ['merge-tree', '--write-tree', a, b]).split('\n')[0];

// Structure errors of docs/ in `tree`, computed apart from merge-approved.mjs.
function treeErrors(root, tree) {
  const dir = mkdtempSync(join(tmpdir(), 'okf-race-tree-'));
  try {
    const tar = spawnSync('git', ['archive', '--format=tar', tree, 'docs'], { cwd: root, maxBuffer: 1 << 28 });
    assert.equal(tar.status, 0, String(tar.stderr));
    const x = spawnSync('tar', ['-x', '-C', dir], { input: tar.stdout });
    assert.equal(x.status, 0, String(x.stderr));
    return checkBundle(join(dir, 'docs'), { mode: 'structure' }).errors;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function approve(root, sha) {
  write(root, join(...STATE_DIR, 'approvals', `${BR.replace(/\//g, '__')}.json`), JSON.stringify({ branch: BR, sha, override: null, decision: 'MERGE', at: '2026-01-01T00:00:00Z' }));
  assert.equal(readApproval(root, BR)?.sha, sha, 'fixture: the approval is recorded for the branch head');
}

async function merge(root, module = 'merge-approved.mjs', runCheck = noChecks) {
  const { mergeApproved } = await import(join(root, '.claude', 'hooks', module));
  return mergeApproved({ root, branch: BR, decision: 'MERGE', runCheck });
}

// development: a clean bundle with knowledge/x.md. fix/a links x.md from a new
// doc; fix/b deletes x.md (and drops it from its index). Each branch alone is
// clean with development; both together leave a broken link.
function buildPair() {
  const root = makeRepo({ '.gitignore': IGNORE, 'server/src/a.ts': 'a\n' }, { branch: null });
  temps.push(root);
  validBundle(join(root, 'docs'), { 'a.md': true, 'features/y.md': true, 'knowledge/x.md': true, 'knowledge/z.md': true });
  commitAll(root, 'docs on development');
  git(root, ['checkout', '-qb', OTHER]);
  write(root, 'docs/features/fa.md', okFile('features/fa.md', { body: '# fa\n\nSee [x](/knowledge/x.md).\n' }));
  commitAll(root, 'fix/a');
  git(root, ['checkout', '-q', 'development']);
  git(root, ['checkout', '-qb', BR]);
  rmSync(join(root, 'docs', 'knowledge', 'x.md'));
  write(root, 'docs/knowledge/index.md', indexFile('knowledge/', ['/knowledge/z.md']));
  write(root, 'server/src/a.ts', 'b\n');
  commitAll(root, 'fix/b');
  git(root, ['checkout', '-q', 'development']);
  const dev = rev(root, 'refs/heads/development');
  const sha = rev(root, `refs/heads/${BR}`);
  const fixA = rev(root, `refs/heads/${OTHER}`);
  assert.deepEqual(treeErrors(root, mergeTree(root, dev, sha)), [], 'fixture: development + fix/b alone is clean');
  assert.deepEqual(treeErrors(root, mergeTree(root, dev, fixA)), [], 'fixture: development + fix/a alone is clean');
  assert.ok(treeErrors(root, mergeTree(root, fixA, sha)).length > 0, 'fixture: development + fix/a + fix/b breaks a link');
  approve(root, sha);
  return { root, dev, sha, fixA };
}

// ------------------------------------------------------------------- tests

test('AC-9 R-3: development moves while the OKF check runs (another merge lands right after git merge-tree) → refused before any merge, development keeps only the other merge', async () => {
  const { root, dev, fixA } = buildPair();
  const logBefore = reflogCount(root);
  const { value: r, fired } = await withShim('after:merge-tree', LAND_OTHER, () => merge(root));
  assert.ok(fired, 'fixture: the other merge landed during the check');
  assert.equal(r.ok, false, `refused: ${JSON.stringify(r)}`);
  assert.ok(String(r.reason).startsWith('development moved during the OKF bundle check'), `the development-moved refusal: ${r.reason}`);
  assert.equal(r.okf, undefined, 'no okf field');
  assert.deepEqual(parents(root, 'refs/heads/development'), [dev, fixA], 'development is the other merge only');
  assert.equal(reflogCount(root), logBefore + 1, 'nothing ran after the other merge: no merge and no undo of ours');
  assert.deepEqual(treeErrors(root, 'refs/heads/development'), [], 'development is left without OKF errors');
  assert.equal(git(root, ['status', '--porcelain']), '', 'checkout clean');
  assert.ok(!existsSync(join(root, '.git', 'MERGE_HEAD')), 'no merge in progress');
});

test('AC-9 R-3: development moves between the pin and git merge (another merge lands right before it) → the merge commit whose tree was not checked is undone and refused; the other merge and uncommitted files stay', async () => {
  const { root, dev, fixA } = buildPair();
  write(root, 'notes.txt', 'draft\n');
  const { value: r, fired } = await withShim('before:merge', LAND_OTHER, () => merge(root));
  assert.ok(fired, 'fixture: the other merge landed right before git merge');
  assert.equal(r.ok, false, `refused: ${JSON.stringify(r)}`);
  assert.ok(String(r.reason).startsWith('the merge commit does not hold the tree the OKF bundle check read'), `the tree-mismatch refusal: ${r.reason}`);
  assert.equal(r.okf, undefined, 'no okf field');
  assert.deepEqual(parents(root, 'refs/heads/development'), [dev, fixA], 'development is back to the other merge');
  assert.deepEqual(treeErrors(root, 'refs/heads/development'), [], 'development is left without OKF errors');
  assert.equal(readFileSync(join(root, 'notes.txt'), 'utf8'), 'draft\n', 'the uncommitted file is kept');
  assert.equal(git(root, ['status', '--porcelain']), '?? notes.txt', 'index and working tree match development');
  assert.ok(!existsSync(join(root, '.git', 'MERGE_HEAD')), 'no merge in progress');
});

test('AC-9 R-3: the branch moves while the OKF check runs (a commit with a broken doc lands on it) → the approved sha is merged, never the unchecked tip; the merge commit has the checked tree', async () => {
  const root = makeRepo({ '.gitignore': IGNORE, 'server/src/a.ts': 'a\n' }, { branch: null });
  temps.push(root);
  validBundle(join(root, 'docs'), { 'a.md': true, 'features/y.md': true });
  commitAll(root, 'docs on development');
  git(root, ['checkout', '-qb', BR]);
  write(root, 'docs/features/x.md', okFile('features/x.md'));
  write(root, 'server/src/a.ts', 'b\n');
  commitAll(root, 'fix/b');
  git(root, ['checkout', '-q', 'development']);
  const dev = rev(root, 'refs/heads/development');
  const sha = rev(root, `refs/heads/${BR}`);
  approve(root, sha);
  const checked = mergeTree(root, dev, sha);
  assert.deepEqual(treeErrors(root, checked), [], 'fixture: development + the approved sha is clean');
  const { value: r, fired } = await withShim('after:merge-tree', MOVE_BRANCH, () => merge(root));
  assert.ok(fired && rev(root, `refs/heads/${BR}`) !== sha, 'fixture: the branch moved during the check');
  assert.equal(r.ok, true, `merged: ${r.reason ?? ''}`);
  assert.equal(r.okf, 'clean');
  assert.equal(r.sha, sha);
  assert.deepEqual(parents(root, 'refs/heads/development'), [dev, sha], 'the merge commit joins development and the approved sha');
  assert.equal(rev(root, 'refs/heads/development^{tree}'), checked, 'the merge commit has the checked tree');
  assert.equal(spawnSync('git', ['cat-file', '-e', 'refs/heads/development:docs/features/bad.md'], { cwd: root }).status !== 0, true, 'the unchecked doc did not land');
});
