// Fix: summary-facts-refs-heads — ambiguity the first file does not reach:
// a `development` TAG in a repo whose base branch is `main`, and a tag that
// only moves the base tip the "merged" stamp compares HEAD with.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/summary-facts-refs-heads-extra.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, git, write, commitAll } from './test-kit.mjs';

const roots = [];
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

function facts(root) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'summary-facts.mjs')], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' },
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('AC-1: a `development` tag in a repo whose base branch is main does not hide main as the base', () => {
  const root = makeRepo({ 'README.md': 'base\n' }, { branch: null });
  roots.push(root);
  git(root, ['branch', '-m', 'development', 'main']);
  git(root, ['tag', 'development', 'HEAD']);
  git(root, ['checkout', '-q', '-b', 'fix/b']);
  write(root, 'docs/notes.md', 'n\n');
  commitAll(root, 'item');
  const f = facts(root);
  assert.equal(f.base.ref, 'main');
  assert.equal(f.base.commit, git(root, ['merge-base', 'HEAD', 'refs/heads/main']));
});

test('AC-3: HEAD at the development branch tip is not "merged" even when a development tag sits on a later commit', () => {
  const root = makeRepo({ 'README.md': 'base\n' }, { branch: null });
  roots.push(root);
  const tip = git(root, ['rev-parse', 'refs/heads/development']);
  git(root, ['checkout', '-q', '-b', 'side']);
  write(root, 'x.txt', 'x\n');
  commitAll(root, 'later');
  git(root, ['tag', 'development', 'HEAD']);
  git(root, ['checkout', '-q', '-b', 'fix/b', tip]);
  assert.equal(git(root, ['rev-parse', 'HEAD']), tip);
  assert.equal(facts(root).stamp.merged, false, 'nothing was merged: HEAD is the base tip itself');
});
