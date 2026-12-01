// Fix branch-first-mainline — the instructions carry the rule.
//   AC-7  `/feature`, `/fix`, `/hotfix` get step 0 (EnterWorktree and
//         `git merge --ff-only development` before `wf.mjs start`; with the
//         user's request, `wf.mjs mainline-question`); the `core` and `merge`
//         slices and the pipeline card describe it. Sem tabela: the AC line
//         fixes the strings each file must hold.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/branch-first-mainline-docs.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HOOKS } from './test-kit.mjs';

const REPO = join(HOOKS, '..', '..');

function text(rel) {
  const abs = join(REPO, rel);
  assert.ok(existsSync(abs), `${rel} exists`);
  return readFileSync(abs, 'utf8');
}

const SKILL_STRINGS = ['EnterWorktree', 'git merge --ff-only development', 'wf.mjs mainline-question'];

for (const skill of ['feature', 'fix', 'hotfix']) {
  test(`AC-7: .claude/skills/${skill}/SKILL.md has step 0 — EnterWorktree, git merge --ff-only development, wf.mjs mainline-question`, () => {
    const md = text(`.claude/skills/${skill}/SKILL.md`);
    for (const s of SKILL_STRINGS) assert.ok(md.includes(s), `${skill}/SKILL.md names \`${s}\``);
  });
}

test('AC-7: the core slice (.claude/skills/_pipeline/pipeline.md) names mainline-question', () => {
  assert.ok(text('.claude/skills/_pipeline/pipeline.md').includes('mainline-question'));
});

test('AC-7: the merge slice (.claude/skills/_pipeline/stages/merge.md) says nothing to merge', () => {
  assert.ok(text('.claude/skills/_pipeline/stages/merge.md').includes('nothing to merge'));
});

test('AC-7: the pipeline card (docs/knowledge/pipeline.md) names mainline-question and EnterWorktree', () => {
  const md = text('docs/knowledge/pipeline.md');
  assert.ok(md.includes('mainline-question'), 'names `mainline-question`');
  assert.ok(md.includes('EnterWorktree'), 'names `EnterWorktree`');
});
