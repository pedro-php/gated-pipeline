// Fix okf-estrutura-development — mergeApproved only ever undoes the merge
// commit it made itself (AC-9, R-3). When development moves during the merge
// to someone else's commit — one that already holds the approved sha (an
// approved merge of a stacked branch, a fast-forward, a manual merge of the
// branch), so `git merge --no-ff <sha>` merges nothing, or a commit that lands
// right after this merge — HEAD is not ours: nothing is reset, the call is
// refused and development keeps the foreign commit.
//
// The seam is the same pass-through `git` on PATH as in
// okf-estrutura-development-merge-corrida.test.mjs: one action, once, right
// before or right after the `git merge` of mergeApproved.
// Run: node --test .claude/hooks/okf-estrutura-development-merge-corrida-desfazer.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { makeRepo, git, write, commitAll } from './test-kit.mjs';
import { validBundle, okFile } from './okf-kit.test.mjs';
import { readApproval } from './merge-approved.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const BR = 'fix/b';
const STACKED = 'fix/c';
const OTHER = 'fix/a';
const IGNORE = '.claude/state/\n.claude/worktrees/\nnode_modules/\n';
const STATE_DIR = ['.claude', 'state'];
const NOT_OURS = 'development mudou durante o merge — nada foi desfeito por esta execução';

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

// An action script running each argv with the real git, in the main checkout.
const action = (...runs) =>
  [
    "import { spawnSync } from 'node:child_process';",
    `for (const args of ${JSON.stringify(runs)}) {`,
    '  const r = spawnSync(process.env.SHIM_REAL, args);',
    '  if (r.status !== 0) process.exit(1);',
    '}',
    '',
  ].join('\n');

async function withShim(when, script, fn) {
  assert.ok(REAL_GIT, 'fixture: git is on PATH');
  const dir = mkdtempSync(join(tmpdir(), 'okf-desfazer-shim-'));
  temps.push(dir);
  const shim = join(dir, 'git');
  writeFileSync(shim, SHIM);
  chmodSync(shim, 0o755);
  const act = join(dir, 'action.mjs');
  writeFileSync(act, script);
  const once = join(dir, 'fired');
  const env = { PATH: `${dir}${delimiter}${process.env.PATH}`, SHIM_REAL: REAL_GIT, SHIM_NODE: process.execPath, SHIM_ACTION: act, SHIM_ONCE: once, SHIM_WHEN: when };
  const saved = {};
  for (const k of Object.keys(env)) saved[k] = process.env[k];
  Object.assign(process.env, env);
  try {
    const value = await fn();
    assert.ok(existsSync(once), `fixture: the ${when} action fired`);
    assert.ok(!existsSync(`${once}.failed`), `fixture: the ${when} action ran without error`);
    return value;
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

// ------------------------------------------------------------------ fixture

const rev = (root, r) => git(root, ['rev-parse', r]);
const parents = (root, r) => git(root, ['rev-list', '--parents', '-n', '1', r]).split(' ').slice(1);
const reflog = (root) => git(root, ['reflog', 'show', '--format=%gs', 'refs/heads/development']).split('\n').filter(Boolean);

// development: a clean bundle. fix/b (approved) adds a doc; fix/c is stacked
// on fix/b (it holds the approved sha) and adds another; fix/a is independent.
// The main checkout carries an uncommitted file.
function build() {
  const root = makeRepo({ '.gitignore': IGNORE, 'server/src/a.ts': 'a\n' }, { branch: null });
  temps.push(root);
  validBundle(join(root, 'docs'), { 'a.md': true, 'features/y.md': true });
  commitAll(root, 'docs em development');
  git(root, ['checkout', '-qb', BR]);
  write(root, 'docs/features/x.md', okFile('features/x.md'));
  commitAll(root, 'fix/b');
  git(root, ['checkout', '-qb', STACKED]);
  write(root, 'docs/features/w.md', okFile('features/w.md'));
  commitAll(root, 'fix/c');
  git(root, ['checkout', '-q', 'development']);
  git(root, ['checkout', '-qb', OTHER]);
  write(root, 'docs/features/v.md', okFile('features/v.md'));
  commitAll(root, 'fix/a');
  git(root, ['checkout', '-q', 'development']);
  const sha = rev(root, `refs/heads/${BR}`);
  write(root, join(...STATE_DIR, 'approvals', `${BR.replace(/\//g, '__')}.json`), JSON.stringify({ branch: BR, sha, override: null, decision: 'MERGE', at: '2026-01-01T00:00:00Z' }));
  assert.equal(readApproval(root, BR)?.sha, sha, 'fixture: the approval is recorded for the branch head');
  write(root, 'notas.txt', 'rascunho\n');
  return { root, dev: rev(root, 'refs/heads/development'), sha, fixC: rev(root, `refs/heads/${STACKED}`), fixA: rev(root, `refs/heads/${OTHER}`) };
}

async function merge(root) {
  const { mergeApproved } = await import(join(root, '.claude', 'hooks', 'merge-approved.mjs'));
  return mergeApproved({ root, branch: BR, decision: 'MERGE', runCheck: () => ({ status: 0 }) });
}

// The refusal, and a checkout where nothing was reset: development is the
// foreign commit, no `reset:` in its reflog, no merge in progress, index and
// working tree match it and the uncommitted file is kept.
function assertForeignKept(root, r, foreign, label) {
  assert.equal(r.ok, false, `${label}: refused: ${JSON.stringify(r)}`);
  assert.ok(String(r.reason).startsWith(NOT_OURS), `${label}: the not-ours refusal: ${r.reason}`);
  assert.equal(r.okf, undefined, `${label}: no okf field`);
  assert.equal(rev(root, 'refs/heads/development'), foreign, `${label}: development keeps the foreign commit`);
  assert.deepEqual(
    reflog(root).filter((s) => s.startsWith('reset:')),
    [],
    `${label}: nothing was reset`,
  );
  assert.ok(!existsSync(join(root, '.git', 'MERGE_HEAD')), `${label}: no merge in progress`);
  assert.equal(git(root, ['status', '--porcelain']), '?? notas.txt', `${label}: index and working tree match development`);
  assert.equal(readFileSync(join(root, 'notas.txt'), 'utf8'), 'rascunho\n', `${label}: the uncommitted file is kept`);
}

// ------------------------------------------------------------------- tests

test('AC-9 R-3: an approved merge of a stacked branch (it holds the approved sha) lands right before git merge → nothing merged, nothing reset, refused; development keeps that merge', async () => {
  const { root, dev, fixC } = build();
  const r = await withShim('before:merge', action(['merge', '--no-ff', '-q', '-m', `Merge branch '${STACKED}' into development`, `refs/heads/${STACKED}`]), () => merge(root));
  const tip = rev(root, 'refs/heads/development');
  assert.deepEqual(parents(root, tip), [dev, fixC], 'fixture: the foreign merge of the stacked branch is on development');
  assertForeignKept(root, r, tip, 'stacked merge');
});

test('AC-9 R-3: development fast-forwards to a descendant of the approved sha right before git merge → nothing reset, refused; development stays on that descendant', async () => {
  const { root, fixC } = build();
  const r = await withShim('before:merge', action(['merge', '--ff-only', '-q', `refs/heads/${STACKED}`]), () => merge(root));
  assertForeignKept(root, r, fixC, 'fast-forward');
});

test('AC-9 R-3: someone merges another branch and then the approved branch by hand right before git merge → their merge commit of the approved sha is not taken for ours; nothing reset, refused', async () => {
  const { root, sha } = build();
  const r = await withShim(
    'before:merge',
    action(['merge', '--no-ff', '-q', '-m', 'manual merge fix/a', `refs/heads/${OTHER}`], ['merge', '--no-ff', '-q', '-m', 'manual merge fix/b', `refs/heads/${BR}`]),
    () => merge(root),
  );
  const tip = rev(root, 'refs/heads/development');
  assert.equal(git(root, ['log', '-1', '--format=%s', tip]), 'manual merge fix/b', 'fixture: the manual merge is on development');
  assert.equal(parents(root, tip)[1], sha, 'fixture: the manual merge joins the approved sha');
  assertForeignKept(root, r, tip, 'manual merge');
});

test('AC-9 R-3: another merge lands right after git merge returns → HEAD is not our merge commit; nothing reset, refused; development keeps both', async () => {
  const { root, dev, sha, fixA } = build();
  const r = await withShim('after:merge', action(['merge', '--no-ff', '-q', '-m', `Merge branch '${OTHER}' into development`, `refs/heads/${OTHER}`]), () => merge(root));
  const tip = rev(root, 'refs/heads/development');
  const [ours, other] = parents(root, tip);
  assert.equal(other, fixA, 'fixture: the foreign merge is on top');
  assert.deepEqual(parents(root, ours), [dev, sha], 'our merge commit stays under it');
  assertForeignKept(root, r, tip, 'merge after ours');
});
