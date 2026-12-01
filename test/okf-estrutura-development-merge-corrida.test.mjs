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
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, git, write, commitAll } from './test-kit.mjs';
import { validBundle, okFile, indexFile } from './okf-kit.test.mjs';
import { checkBundle } from './okf-check.mjs';
import { readApproval } from './merge-approved.mjs';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');
// The commit before this item: the merge-approved.mjs a normal merge must
// still behave like.
const BASE = '49618eed06b2c7bd0a805098a8d26c65428c0bf3';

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
  'const idx = join(tmpdir(), `okf-corrida-index-${process.pid}`);',
  'const env = { ...process.env, GIT_INDEX_FILE: idx };',
  'const run = (args, input) => {',
  "  const r = spawnSync(process.env.SHIM_REAL, args, { env, input, encoding: 'utf8' });",
  '  if (r.status !== 0) process.exit(1);',
  '  return r.stdout.trim();',
  '};',
  `run(['read-tree', 'refs/heads/${BR}']);`,
  "const blob = run(['hash-object', '-w', '--stdin'], '# bad\\n\\nsem frontmatter\\n');",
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
  const dir = tmp('okf-corrida-shim-');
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
  const dir = mkdtempSync(join(tmpdir(), 'okf-corrida-tree-'));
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
  commitAll(root, 'docs em development');
  git(root, ['checkout', '-qb', OTHER]);
  write(root, 'docs/features/fa.md', okFile('features/fa.md', { body: '# fa\n\nVer [x](/knowledge/x.md).\n' }));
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
  assert.ok(String(r.reason).startsWith('development mudou durante a conferência do bundle OKF'), `the development-moved refusal: ${r.reason}`);
  assert.equal(r.okf, undefined, 'no okf field');
  assert.deepEqual(parents(root, 'refs/heads/development'), [dev, fixA], 'development is the other merge only');
  assert.equal(reflogCount(root), logBefore + 1, 'nothing ran after the other merge: no merge and no undo of ours');
  assert.deepEqual(treeErrors(root, 'refs/heads/development'), [], 'development is left without OKF errors');
  assert.equal(git(root, ['status', '--porcelain']), '', 'checkout clean');
  assert.ok(!existsSync(join(root, '.git', 'MERGE_HEAD')), 'no merge in progress');
});

test('AC-9 R-3: development moves between the pin and git merge (another merge lands right before it) → the merge commit whose tree was not checked is undone and refused; the other merge and uncommitted files stay', async () => {
  const { root, dev, fixA } = buildPair();
  write(root, 'notas.txt', 'rascunho\n');
  const { value: r, fired } = await withShim('before:merge', LAND_OTHER, () => merge(root));
  assert.ok(fired, 'fixture: the other merge landed right before git merge');
  assert.equal(r.ok, false, `refused: ${JSON.stringify(r)}`);
  assert.ok(String(r.reason).startsWith('o commit de merge não tem a árvore conferida pelo bundle OKF'), `the tree-mismatch refusal: ${r.reason}`);
  assert.equal(r.okf, undefined, 'no okf field');
  assert.deepEqual(parents(root, 'refs/heads/development'), [dev, fixA], 'development is back to the other merge');
  assert.deepEqual(treeErrors(root, 'refs/heads/development'), [], 'development is left without OKF errors');
  assert.equal(readFileSync(join(root, 'notas.txt'), 'utf8'), 'rascunho\n', 'the uncommitted file is kept');
  assert.equal(git(root, ['status', '--porcelain']), '?? notas.txt', 'index and working tree match development');
  assert.ok(!existsSync(join(root, '.git', 'MERGE_HEAD')), 'no merge in progress');
});

test('AC-9 R-3: the branch moves while the OKF check runs (a commit with a broken doc lands on it) → the approved sha is merged, never the unchecked tip; the merge commit has the checked tree', async () => {
  const root = makeRepo({ '.gitignore': IGNORE, 'server/src/a.ts': 'a\n' }, { branch: null });
  temps.push(root);
  validBundle(join(root, 'docs'), { 'a.md': true, 'features/y.md': true });
  commitAll(root, 'docs em development');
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

test('AC-9 R-3: a normal merge gives the same result, merge commit and post-merge checks as merge-approved.mjs before this item (only the okf, okfResolved and tokens fields are new)', async () => {
  const shown = spawnSync('git', ['show', `${BASE}:.claude/hooks/merge-approved.mjs`], { cwd: REPO, encoding: 'utf8' });
  assert.equal(shown.status, 0, `git show ${BASE.slice(0, 8)}: ${shown.stderr}`);
  const dates = { GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z' };
  const saved = Object.fromEntries(Object.keys(dates).map((k) => [k, process.env[k]]));
  Object.assign(process.env, dates);
  try {
    const run = async (module) => {
      const root = makeRepo({ '.gitignore': IGNORE, 'server/src/a.ts': 'a\n' }, { branch: null });
      temps.push(root);
      write(root, '.claude/hooks/merge-approved-base.mjs', shown.stdout);
      validBundle(join(root, 'docs'), { 'a.md': true, 'features/y.md': true });
      commitAll(root, 'docs em development');
      git(root, ['checkout', '-qb', BR]);
      write(root, 'docs/features/x.md', okFile('features/x.md'));
      write(root, 'server/src/a.ts', 'b\n');
      write(root, 'e2e/tests/x.spec.ts', 'x\n');
      commitAll(root, 'fix/b');
      git(root, ['checkout', '-q', 'development']);
      // The main checkout already has the server's dependencies (gitignored),
      // so the old script plans no install (mobile-expo-fundacao AC-14 b/f);
      // the temporary merge tree has none, so the new one installs there (AC-2).
      mkdirSync(join(root, 'server', 'node_modules'), { recursive: true });
      approve(root, rev(root, `refs/heads/${BR}`));
      const calls = [];
      const r = await merge(root, module, (cmd, o = {}) => {
        calls.push({ cmd, cwd: o.cwd, phase: o.phase });
        return { status: 0 };
      });
      const { loadPackages } = await import(join(root, '.claude', 'hooks', 'packages.mjs'));
      const server = loadPackages(root).entries.find((e) => e.dir === 'server');
      return { r, calls, root, server, head: rev(root, 'refs/heads/development'), subject: git(root, ['log', '-1', '--format=%s', 'refs/heads/development']) };
    };
    const old = await run('merge-approved-base.mjs');
    const now = await run('merge-approved.mjs');
    assert.equal(old.r.ok, true, `fixture: the old script merges: ${old.r.reason ?? ''}`);
    // `tokens` is new in token-ledger AC-9; its values are pinned by that suite.
    // `checks` changed shape in merge-approved-checa-antes (AC-2, AC-7): compared below.
    const { okf, okfResolved, tokens: _tokens, avisos, checks, ...rest } = now.r;
    const { checks: oldChecks, ...oldRest } = old.r;
    assert.equal(okf, 'clean');
    assert.deepEqual(okfResolved, [], 'no conflict: nothing resolved (AC-1.e)');
    // The spec's Interface names no `avisos` field: absent, or empty on a normal merge.
    if (avisos !== undefined) assert.deepEqual(avisos, [], 'a normal merge has no warnings');
    assert.deepEqual(rest, oldRest, 'same result but for okf, okfResolved, tokens, avisos and checks');
    const isE2e = (c) => c.cmd.startsWith('node scripts/e2e/run.mjs');
    const oldPre = oldChecks.filter((c) => !isE2e(c));
    const oldPost = oldChecks.filter(isE2e);
    assert.ok(oldPre.length > 0 && oldPost.length > 0, 'fixture: the old script ran a package check and an e2e check');
    // AC-2: ci of the checked entry, then its prepareMerge, then its postMerge (the old checks).
    const expectedPre = [`npm --prefix server ci --ignore-scripts`, ...(now.server?.prepareMerge ?? []), ...oldPre.map((c) => c.cmd)];
    assert.deepEqual(
      checks,
      [...expectedPre.map((cmd) => ({ cmd, status: 0, phase: 'pre' })), ...oldPost.map((c) => ({ ...c, phase: 'post' }))],
      'same checks as before, the package ones run pre-merge with their installs (AC-2, AC-7.a/b)',
    );
    assert.deepEqual(old.calls.map((c) => c.cmd), oldChecks.map((c) => c.cmd), 'fixture: the old script called runCheck once per check');
    assert.deepEqual(now.calls.map((c) => c.cmd), checks.map((c) => c.cmd), 'runCheck called once per reported check, in order: nothing of the pre-merge plan runs again after the commit');
    const treePrefix = join(tmpdir(), 'gated-merge-check-');
    for (const c of now.calls.filter((x) => !isE2e(x))) {
      assert.equal(c.phase, 'pre', `${c.cmd} is pre-merge`);
      assert.ok(typeof c.cwd === 'string' && c.cwd.startsWith(treePrefix), `${c.cmd} ran in the temporary merge tree: ${c.cwd}`);
    }
    for (const c of now.calls.filter(isE2e)) {
      assert.equal(c.phase, 'post', `${c.cmd} is post-merge`);
      assert.equal(c.cwd, now.root, `${c.cmd} ran in the main checkout`);
    }
    assert.equal(now.head, old.head, 'the same merge commit (same parents, tree, message, dates)');
    assert.equal(now.subject, `Merge branch '${BR}' into development`);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
