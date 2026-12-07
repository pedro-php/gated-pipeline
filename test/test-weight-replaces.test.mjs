// Fix test-weight-reduce — the `## Replaces` section: substituiProblems over
// an item doc (AC-11), `wf.mjs stage tests` refusing with its first problem
// before spec-rows are generated (AC-13, in a throwaway pipeline repo), and the
// new rules written where each agent reads them (AC-12).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/test-weight-replaces.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { copyFileSync, mkdirSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { substituiProblems } from './test-weight.mjs';
import { makeRepo, wf, write, read, featureDoc, approveSpec } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');

const text = (cell) => String(cell).replaceAll(' ⏎ ', '\n');
const list = (cell) => (/^\((none|empty)\)$/.test(String(cell).trim()) ? [] : String(cell).split(' · '));

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

// The `## Replaces` part of a doc for a section cell: `(absent)` → no
// section; `(title without a bullet)` → the heading alone; else the heading and
// the cell's lines.
function replacesSection(cell) {
  if (cell === '(absent)') return [];
  if (cell === '(title without a bullet)') return ['## Replaces', ''];
  return ['## Replaces', text(cell), ''];
}

// ------------------------------------------------------------------ AC-11

// An item doc whose `## Specifications` declares the row's ACs, then the
// section the row describes, then the rest of a doc.
function itemDoc(acsCell, sectionCell) {
  const acs = String(acsCell)
    .split(/\s*·\s*|,\s*/)
    .filter(Boolean)
    .map((id) => `- [ ] **${id}** — does the thing · **No table:** fixture · **Failure:** the thing does not happen`);
  return [
    '# Fix: x',
    '',
    '## Specifications',
    '**Acceptance criteria**',
    '',
    ...acs,
    '',
    ...replacesSection(sectionCell),
    '## Rules',
    '- _(no entries)_',
    '',
    '## Interface',
    '- _(none)_',
    '',
  ].join('\n');
}

for (const row of specRows('test-weight-reduce', 'AC-11')) {
  const want = row['expected: problems'];
  test(`AC-11.${row.ex}: substituiProblems with ${row.section} (ACs ${row['doc ACs']}) → ${want}`, () => {
    assert.deepEqual(substituiProblems(itemDoc(row['doc ACs'], row.section)), list(want));
  });
}

// ------------------------------------------------------------------ AC-12

// AC-12.f (validation-fix.md contains `<module>.<slug>.gate.`) is replaced by
// AC-15 of test-redundancy-reduce (its `## Replaces`); that rule now lives in
// test-redundancy-wiring.test.mjs.
const REPLACED_AC12 = new Set(['f']);

// AC-12.b pins the old sentence of test-writer.md; pipeline-essentials AC-7 cut
// the agent prompts and the rule (inventory: "Never a *.mutants.* file
// (mutantNames)", present in test-writer.md) is now worded per name segment.
// Superseded here and re-pinned by meaning below.
const SUPERSEDED_AC12 = new Set(['b']);

test('AC-12.b (re-anchored, pipeline-essentials AC-7): test-writer.md still forbids a test file named with a `mutants` segment', () => {
  const body = readFileSync(join(REPO, '.claude/agents/test-writer.md'), 'utf8');
  const rule = /never name a test file[^\n]*\n?[^\n]*`mutants`[^\n]*\(`mutantNames`\)/.exec(body);
  assert.ok(rule, 'test-writer.md: "never name a test file ... `mutants` ... (`mutantNames`)"');
});

for (const row of specRows('test-weight-reduce', 'AC-12').filter(
  (r) => !REPLACED_AC12.has(r.ex) && !SUPERSEDED_AC12.has(r.ex),
)) {
  const want = row['expected: contains'];
  test(`AC-12.${row.ex}: ${row.file} contains ${want}`, () => {
    const abs = join(REPO, row.file);
    assert.ok(existsSync(abs), `${row.file} exists`);
    assert.ok(readFileSync(abs, 'utf8').includes(want), `${row.file} contains ${want}`);
  });
}

// ------------------------------------------------------------------ AC-13

// A /fix in a throwaway pipeline repo, with `section` appended to its doc and
// the spec approved the way the user does; returns the result of `stage tests`.
function stageTests(sectionCell) {
  const root = makeRepo();
  temps.push(root);
  mkdirSync(join(root, 'spec-rows'), { recursive: true });
  copyFileSync(join(REPO, 'spec-rows', 'load.cjs'), join(root, 'spec-rows', 'load.cjs'));
  const started = wf(root, ['start', 'x', 'fix']);
  assert.equal(started.status, 0, `wf start: ${started.stderr}`);
  const docPath = started.json.artifacts.doc;
  write(root, docPath, featureDoc({ extra: replacesSection(sectionCell).join('\n') }));
  assert.equal(approveSpec(root).approved, true, 'the spec was approved');
  return { root, r: wf(root, ['stage', 'tests']) };
}

for (const row of specRows('test-weight-reduce', 'AC-13')) {
  const want = row['expected: stage tests'];
  test(`AC-13.${row.ex}: stage tests with ${row['section in the doc']} → ${want}`, () => {
    const { root, r } = stageTests(row['section in the doc']);
    const stage = JSON.parse(read(root, '.claude/state/current.json')).stage;
    const refused = /^refusal: (.+)$/.exec(want);
    if (refused) {
      assert.notEqual(r.status, 0, `stage tests refused: ${r.stdout}`);
      assert.ok(r.stderr.includes(refused[1]), `the refusal names ${refused[1]}: ${r.stderr}`);
      assert.equal(stage, 'specs', 'the stage did not move');
      assert.equal(read(root, 'spec-rows/x.json'), null, 'refused before spec-rows were generated');
    } else {
      const motive = /^no refusal for (.+)$/.exec(want);
      assert.ok(motive, `AC-13: an expected value this runner reads: ${want}`);
      assert.ok(!`${r.stdout}${r.stderr}`.includes(motive[1]), `no refusal by ${motive[1]}: ${r.stderr}`);
      assert.equal(r.status, 0, `stage tests: ${r.stderr}`);
      assert.equal(stage, 'tests');
    }
  });
}
