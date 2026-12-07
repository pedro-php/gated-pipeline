// Feature retire-lane — the plan question of a /retire (AC-8.p), the stage-resume decisions of a
// retire (AC-23) and the tests-stage guard over the approved plan (AC-12). The row runners of
// AC-8, AC-9 and AC-23 and the scope-approval tests of AC-10 were replaced by
// retire-lane-llm-speedup AC-10, AC-11 and AC-12 (docs/fixes/2026-11-23-retire-lane-llm-speedup.md › ## Replaces).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/retire-lane-approve.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import * as resumeMod from './stage-resume.mjs';
import { wf, hook, write, read } from './test-kit.mjs';
import { retireRepo, startRetire, readAllSubjects, walkRetireTo, retireDoc, planLine, retireDocPath, DEMO_SPEC } from './retire-lane-kit.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const repo = () => {
  const r = retireRepo();
  temps.push(r);
  return r;
};
const said = (r) => r.stdout + r.stderr;

// ------------------------------------------------------------------ AC-8

test('AC-8.p: two plan-question calls print the same output', () => {
  const root = repo();
  startRetire(root);
  write(root, retireDocPath(), retireDoc({ scope: false }));
  readAllSubjects(root);
  let a = wf(root, ['plan-question']);
  let b = wf(root, ['plan-question']);
  if (a.status !== 0 && /interview/.test(a.stderr ?? '')) {
    a = wf(root, ['plan-question', '--no-interview', 'fixture']);
    b = wf(root, ['plan-question', '--no-interview', 'fixture']);
  }
  assert.equal(a.status, 0, said(a));
  assert.equal(said(a), said(b));
});

// ------------------------------------------------------------------ AC-23

test('AC-23: from tests to docs decide gives a retire the same action as a feature', () => {
  assert.equal(typeof resumeMod.decide, 'function');
  // A real retire state, walked past the approval; the later stages differ from it only in `stage`
  // (the walk itself is the rows' business), and each is put to decide as a retire and as a feature.
  const root = repo();
  walkRetireTo(root, 'tests');
  const got = wf(root, ['get']);
  assert.equal(got.status, 0, said(got));
  assert.equal(got.json?.stage, 'tests', 'walked to tests');
  assert.notEqual(got.json?.type, 'feature', 'the walked item is a retire');
  for (const stage of ['tests', 'validation', 'docs']) {
    const state = { ...got.json, stage };
    const opts = { approved: true, scopeApproved: true };
    const retire = resumeMod.decide(state, opts);
    const feature = resumeMod.decide({ ...state, type: 'feature' }, opts);
    assert.ok(typeof feature?.action === 'string' && feature.action.length > 0, `feature action at ${stage}`);
    assert.equal(retire?.action, feature.action, stage);
  }
});

// ------------------------------------------------------------------ fixes of the validation round

const editIn = (root, rel) => hook(root, 'guard-stage.mjs', { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: join(root, rel) } });
const OTHER_SPEC = 'server/src/demo/other.service.spec.ts';

test('AC-12: a plan grouped under `### L-n` subheadings still cites its files — the guard reads the plan as parsePlan does', () => {
  const root = repo();
  walkRetireTo(root, 'tests', { plan: ['### L-1', planLine()] });
  const cited = editIn(root, DEMO_SPEC);
  assert.equal(cited.decision, 'allow', cited.reason);
  const other = editIn(root, OTHER_SPEC);
  assert.equal(other.decision, 'deny');
  assert.match(other.reason, /outside the approved plan/);
});

test('AC-12: in tests the guard reads only the approved plan — a P-n line added after the approval cites nothing, and every test file is refused until the plan is back', () => {
  const root = repo();
  const rel = walkRetireTo(root, 'tests');
  const before = editIn(root, OTHER_SPEC);
  assert.equal(before.decision, 'deny');
  assert.match(before.reason, /outside the approved plan/);
  assert.equal(editIn(root, DEMO_SPEC).decision, 'allow', 'the cited file of the approved plan');
  assert.equal(editIn(root, rel).decision, 'allow', 'the doc stays writable');
  const approved = read(root, rel);
  write(root, rel, approved.replace('## Published plan', `${planLine({ id: 'P-9', file: OTHER_SPEC, title: 'Other works' })}\n\n## Published plan`));
  for (const file of [OTHER_SPEC, DEMO_SPEC]) {
    const r = editIn(root, file);
    assert.equal(r.decision, 'deny', file);
    assert.match(r.reason, /outside the approved plan/, file);
    assert.match(r.reason, /the plan changed after approval/, file);
  }
  write(root, rel, approved);
  assert.equal(editIn(root, DEMO_SPEC).decision, 'allow', 'the approved plan back');
});

test('AC-12: a path quoted in the proof of an approved line cites nothing — only the file of each line (and the harness path of a `harness` line) is cited', () => {
  const root = repo();
  walkRetireTo(root, 'tests', { plan: [planLine({ proof: `m1 also killed by \`${OTHER_SPEC}\` › Other works` })] });
  const r = editIn(root, OTHER_SPEC);
  assert.equal(r.decision, 'deny');
  assert.match(r.reason, /outside the approved plan/);
  assert.equal(editIn(root, DEMO_SPEC).decision, 'allow');
});
