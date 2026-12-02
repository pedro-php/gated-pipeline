// Fix gate-followups — Defect 4, AC-12: `gate-mutate.mjs` uses the base rule
// of AC-10 in `--pending` (`round premutate`) and in rounds ≥ 2. A line only
// `development` brought is not mutated; a file only `development` deleted is
// not in `notMutated`. In `--pending` the base of the destination (the work
// tree) is the merge-base of the moment, and the result records it; a
// `--pending` whose previous record was made with another destination base is
// a full run, reason `base-moved`.
//
// Runner over the approved rows (spec-rows/gate-followups.json), always with
// `--dry-run` (the plan is the expectation). The item is walked by `wf.mjs`;
// `gate.bases` holds the fork point of each photograph (the value AC-9
// records — written here so this file pins gate-mutate alone).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-followups-mutate-window.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  newItem,
  toValidation,
  openRound,
  mergeBase,
  advanceDev,
  mergeDev,
  mutate,
  w,
  write,
  state,
  patchState,
  spans,
  onlyCode,
  cleanup,
  sourceBody,
  rewriteLines,
} from './gate-followups-kit.test.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
after(cleanup);

const PKG = 'server';
const rel = (path) => path.slice(PKG.length + 1);
const GUARD = "it('guard', () => {});\n";

// The ranges of `file` (package-relative) in a `packages` map.
const rangesOf = (packages, file) =>
  Object.values(packages ?? {})
    .flat()
    .filter((r) => String(r).startsWith(`${file}:`))
    .sort();
const allRanges = (packages) => Object.values(packages ?? {}).flat().sort();

function devChange(path, cell) {
  const c = String(cell).trim();
  if (/^nothing \(no merge\)$/.test(c)) return null;
  const range = /^lines? (\d+)(?:–(\d+))?$/.exec(c);
  if (range) return (r) => rewriteLines(r, path, Number(range[1]), Number(range[2] ?? range[1]), 'd');
  if (c === 'deleted the file') return (r) => rmSync(join(r, path));
  return assert.fail(`"development brought" not understood: ${cell}`);
}
function itemAfter(root, path, cell) {
  const c = String(cell).trim();
  if (c === 'nothing') return;
  const line = /^changed line (\d+)$/.exec(c);
  assert.ok(line, `"the item after the merge" not understood: ${cell}`);
  rewriteLines(root, path, Number(line[1]), Number(line[1]), 'a');
}

// The whole run of a row; returns the root and the gate-mutate argv.
function scenario(row) {
  const cmd = String(row.command);
  const path = onlyCode(row.file);
  const args = spans(cmd)[0].split(/\s+/).slice(1);
  assert.ok(args.includes('--dry-run'), `fixture: the command is a dry run: ${cmd}`);
  const { root } = newItem({ [path]: sourceBody(12), [path.replace(/\.ts$/, '.spec.ts')]: GUARD });
  const changedBefore = String(row['the item changed before the merge']).trim();
  assert.ok(/^(yes|no)$/.test(changedBefore), `"the item changed before the merge" not understood: ${changedBefore}`);
  if (changedBefore === 'yes') rewriteLines(root, path, 6, 6, 'i');

  const round2 = /in round 2/.test(cmd);
  const noRound = /no open round/.test(cmd);
  let bf = null;
  if (!noRound) {
    toValidation(root);
    openRound(root);
    bf = mergeBase(root);
    patchState(root, (s) => (s.gate.bases = [bf]));
  }
  if (/no earlier record/.test(cmd)) patchState(root, (s) => s.gate && delete s.gate.premutate);
  if (/earlier record of the same window/.test(cmd)) {
    const pre = w(root, ['round', 'premutate']);
    assert.ok(pre.status === 0 || pre.status === 1, `fixture: premutate record: ${pre.stderr}${pre.stdout}`);
    assert.equal(state(root)?.gate?.premutate?.round, 1, 'fixture: the record is of round 1');
  }

  const dev = devChange(path, row['`development` brought']);
  if (dev) {
    advanceDev(root, (r) => {
      dev(r);
      write(r, 'docs/development-note.md', '# note\n');
    });
    mergeDev(root);
    assert.notEqual(mergeBase(root), bf ?? '', 'fixture: the merge moved the fork point');
  }
  itemAfter(root, path, row['the item after the merge']);

  if (round2) {
    write(root, 'bump.txt', 'round 2\n');
    openRound(root);
    assert.equal(state(root)?.gate?.round, 2, 'fixture: round 2 is open');
    patchState(root, (s) => (s.gate.bases = [bf, mergeBase(root)]));
  }
  return { root, path, args };
}

for (const row of specRows('gate-followups', 'AC-12')) {
  test(`AC-12.${row.ex}: ${row.command} · ${row.file} · before ${row['the item changed before the merge']} · development ${row['`development` brought']} · after ${row['the item after the merge']} → ${row['expected: mutation plan']}`, { timeout: 300000 }, () => {
    const { root, path, args } = scenario(row);
    const r = mutate(root, args);
    const out = r.json;
    assert.ok(out && out.dryRun === true, `gate-mutate printed its dry-run plan: ${r.stderr}${r.stdout}`);
    const want = String(row['expected: mutation plan']).trim();
    const file = rel(path);
    const notMutated = (out.notMutated ?? []).map((n) => n.path);
    let understood = 0;
    if (/^file absent from `packages`/.test(want)) {
      assert.deepEqual(rangesOf(out.packages, file), [], `${file} not in packages: ${JSON.stringify(out.packages)}`);
      understood++;
    }
    if (/absent from (`packages` and from )?`notMutated`/.test(want)) {
      assert.ok(!notMutated.includes(path), `${path} not in notMutated: ${JSON.stringify(out.notMutated)}`);
      understood++;
    }
    const fullRun = /`fullRun` = `([^`]+)`/.exec(want);
    if (fullRun) {
      assert.deepEqual(out.fullRun, JSON.parse(fullRun[1]), `fullRun: ${JSON.stringify(out.fullRun)} incremental ${JSON.stringify(out.incremental)}`);
      understood++;
    }
    if (/`incremental` present/.test(want)) {
      assert.ok(out.incremental, `incremental present: fullRun ${JSON.stringify(out.fullRun)}`);
      understood++;
    }
    const only = /`packages` with only (.+)$/.exec(want);
    if (only) {
      assert.deepEqual(allRanges(out.packages), spans(only[1]).sort(), `packages: ${JSON.stringify(out.packages)}`);
      understood++;
    } else if (!understood) {
      const listed = spans(want);
      assert.ok(listed.length && listed.every((s) => s.startsWith(`${file}:`)), `plan cell not understood: ${want}`);
      assert.deepEqual(rangesOf(out.packages, file), listed.sort(), `${file} in packages: ${JSON.stringify(out.packages)}`);
      understood++;
    }
    assert.ok(understood > 0, `plan cell not understood: ${want}`);
  });
}

// "the result records it": a `--pending` run records the destination base it used.
test('AC-12: a --pending result records the merge-base of the moment as its destination base', { timeout: 300000 }, () => {
  const path = 'server/src/i/own.service.ts';
  const { root } = newItem({ [path]: sourceBody(12) });
  toValidation(root);
  openRound(root);
  rewriteLines(root, path, 10, 10, 'a');
  const r = mutate(root, ['--pending', '--dry-run']);
  assert.ok(r.json?.pending, `a --pending result: ${r.stderr}${r.stdout}`);
  const base = mergeBase(root);
  assert.ok(JSON.stringify(r.json).includes(base), `the result carries the destination base ${base}: ${JSON.stringify(r.json).slice(0, 600)}`);
});
