// Fix bash-filter-worktree-guard — the `cap` kind of bashOutputRewrite leaves alone a
// command whose directory is a worktree under .claude/worktrees/<name>/:
//   AC-1  the rows (cwd / leading `cd` decide; cap only)
//   R-1   worktree = consecutive segments .claude, worktrees, <name>; by segment, no symlink
//   R-2   the check lives in `cap` only (step and recipient do not consult it)
//   R-3   <root> is a real tmp dir with the markers; no FULL_OUTPUT in the environment
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/bash-output-filter-worktree.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, cpSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { bashOutputRewrite } from './bash-output-filter.mjs';
import { makeRepo } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

delete process.env.FULL_OUTPUT; // the cap does not apply when it is set

const made = [];
after(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

// A tree root carrying the cap, step and recipient markers (the copied hooks).
function markRoot(dir) {
  const hooks = join(dir, '.claude', 'hooks');
  for (const [file, mark] of [
    ['test-output.mjs', 'bash-output-filter:cap'],
    ['test-output.mjs', 'bash-output-filter:step'],
    ['wf.mjs', 'bash-output-filter:recipient'],
  ]) appendFileSync(join(hooks, file), `\n// ${mark}\n`);
}

// <root> with the worktrees of the rows; each worktree is a root of its own.
function fixture() {
  const rootDir = makeRepo();
  made.push(rootDir);
  markRoot(rootDir);
  for (const rel of ['.claude/worktrees/wt-a', '.claude/worktrees-old/wt-a', '.claude/worktrees/wt-a/.claude/worktrees/wt-b']) {
    const dir = join(rootDir, rel);
    mkdirSync(dir, { recursive: true });
    cpSync(join(rootDir, '.claude', 'hooks'), join(dir, '.claude', 'hooks'), { recursive: true });
  }
  // a subfolder of a worktree: the markers are read from the cwd, so it carries them too
  const sub = join(rootDir, '.claude', 'worktrees', 'wt-a', 'frontend');
  mkdirSync(sub, { recursive: true });
  cpSync(join(rootDir, '.claude', 'hooks'), join(sub, '.claude', 'hooks'), { recursive: true });
  return rootDir;
}

const cell = (text) => String(text).replace(/^`|`$/g, '');
const run = (command, cwd) => bashOutputRewrite(command, { cwd, session_id: 's-1', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });

for (const row of specRows('bash-filter-worktree-guard', 'AC-1')) {
  test(`bash-filter-worktree-guard AC-1.${row.ex}: ${row.command} in ${row.cwd} → rewrite ${row['expected: rewrite']}`, () => {
    assert.equal(process.env.FULL_OUTPUT, undefined, 'no FULL_OUTPUT in the environment');
    const rootDir = fixture();
    const cwd = cell(row.cwd).replaceAll('<root>', rootDir);
    const command = cell(row.command).replaceAll('<root>', rootDir);
    const v = run(command, cwd);
    if (row['expected: rewrite'] === 'false') {
      assert.deepEqual(v, { rewrite: false });
      return;
    }
    assert.equal(v.rewrite, true);
    assert.equal(v.kind, row['expected: kind']);
  });
}

test(`bash-filter-worktree-guard R-1: worktree by segment — .claude/worktrees itself (no name) and a symlink to a worktree are not worktrees`, () => {
  const rootDir = fixture();
  const bare = join(rootDir, '.claude', 'worktrees');
  cpSync(join(rootDir, '.claude', 'hooks'), join(bare, '.claude', 'hooks'), { recursive: true });
  assert.equal(run('ls', bare).rewrite, true, 'worktrees/ without a name');
  const link = join(rootDir, 'link-to-wt');
  symlinkSync(join(rootDir, '.claude', 'worktrees', 'wt-a'), link);
  assert.equal(run('ls', link).rewrite, true, 'a symlink is not followed');
  assert.equal(run('ls', join(rootDir, '.claude', 'worktrees', 'wt-a')).rewrite, false, 'the real path is a worktree');
});

test(`bash-filter-worktree-guard R-2: step and recipient do not consult the worktree check — also inside a nested worktree`, () => {
  const rootDir = fixture();
  for (const cwd of [join(rootDir, '.claude', 'worktrees', 'wt-a'), join(rootDir, '.claude', 'worktrees', 'wt-a', '.claude', 'worktrees', 'wt-b')]) {
    assert.equal(run('node .claude/hooks/wf.mjs get', cwd).kind, 'recipient');
    const step = run('TEST_TAG=t-1 node .claude/hooks/gate-mechanic.mjs', cwd);
    assert.equal(step.rewrite, true);
    assert.equal(step.kind, 'step');
  }
});

test(`bash-filter-worktree-guard R-3: the suite runs without FULL_OUTPUT in the environment`, () => {
  assert.equal(process.env.FULL_OUTPUT, undefined);
});
