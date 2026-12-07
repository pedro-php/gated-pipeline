// Feature pipeline-escreve-okf — `wf.mjs finish` checks the full OKF state
// (AC-17) and accepts the recorded escape `--no-okf "<reason>"`, which never
// covers pii-suspect (AC-18). Fixtures: a git repository with a valid bundle
// (unless the row drops it), hooks and scripts copied in, an item in `docs`
// written straight into the state.
// Run: node --test .claude/hooks/wf-okf-finish.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  archived,
  argvOf,
  get,
  gitFixture,
  itemDoc,
  phoneInCell,
  plainWithLines,
  provisional,
  put,
  readState,
  rm,
  setField,
  specRows,
  spans,
  stampFixture,
  stripFm,
  wf,
  writeState,
} from './okf-pipeline2-kit.test.mjs';

const A = 'knowledge/a.md';
const appendBody = (root, rel, text = 'New paragraph written in the item.') => put(root, rel, `${get(root, rel)}\n${text}\n`);

// What the stderr of a refusal must and must not carry, from an `expected` cell.
function stderrParts(want) {
  const seg = /stderr with (.*?)(?:; |$)/.exec(want)?.[1] ?? '';
  const [pos, neg = ''] = seg.split(/ and without /);
  return { has: spans(pos), lacks: spans(neg), summary: /the summary refusal/.test(want) };
}

function assertOutcome(r, dir, want) {
  if (/completes/.test(want)) {
    assert.equal(r.status, 0, `finish concludes: ${r.stderr.slice(0, 500)}`);
    assert.equal(readState(dir), null, 'the item is archived');
    const arch = archived(dir);
    assert.ok(arch, 'an archived state exists');
    for (const [, key, value] of want.matchAll(/`(\w+)` = `([^`]+)`/g)) assert.equal(arch[key], value, `archived ${key}`);
    return;
  }
  assert.equal(r.status, Number(/exit `(\d+)`/.exec(want)[1]), `finish refuses: ${r.stdout.slice(0, 300)}`);
  const { has, lacks, summary } = stderrParts(want);
  for (const s of has) assert.ok(r.stderr.includes(s), `stderr has ${s}:\n${r.stderr}`);
  for (const s of lacks) assert.ok(!r.stderr.includes(s), `stderr lacks ${s}:\n${r.stderr}`);
  if (summary) assert.match(r.stderr, /Published summary/, 'the summary refusal');
  const state = readState(dir);
  assert.equal(state?.stage, 'docs', 'the item stays in docs');
  if (/state without `okfWaived`/.test(want)) assert.ok(!('okfWaived' in state), 'no okfWaived recorded');
}

// ------------------------------------------------------------------- AC-17

const AC17 = specRows('pipeline-escreve-okf', 'AC-17');
const COL17 = 'bundle state (rest of `finish` in order)';

for (const row of AC17) {
  const bundle = row[COL17];
  test(`AC-17.${row.ex}: finish of a ${row.item} with ${bundle} → ${row['expected']}`, async () => {
    const like = /^as in row (\w)/.exec(bundle) ? AC17.find((r) => r.ex === /^as in row (\w)/.exec(bundle)[1])[COL17] : bundle;
    const fx = await gitFixture({ hooks: true, scripts: true, bundle: !/no `docs\/index\.md`/.test(bundle) });
    const { dir, root } = fx;
    try {
      const state = writeState(dir, { type: row.item, stage: 'docs' });
      const docRel = state.artifacts.doc;
      put(dir, docRel, itemDoc(docRel.slice('docs/'.length), { published: !/no link in `## Published summary`/.test(bundle) }));
      if (!/no `docs\/index\.md`/.test(bundle)) stampFixture(dir);
      const link = spans(like).find((x) => x.startsWith('['));
      if (/with the link/.test(like)) appendBody(root, A, `See ${link} here.`);
      if (/`description` of `knowledge\/a\.md` changed/.test(like)) put(root, A, setField(get(root, A), 'description', JSON.stringify('Another description written by hand.')));
      if (/item doc with `description` = the provisional text/.test(like)) put(dir, docRel, setField(get(dir, docRel), 'description', JSON.stringify(await provisional())));
      if (/body of `knowledge\/a\.md` changed/.test(like)) appendBody(root, A);
      const cmd = spans(bundle).find((x) => x.startsWith('finish'));
      const r = wf(dir, cmd ? argvOf(cmd) : ['finish']);
      assertOutcome(r, dir, row['expected']);
    } finally {
      rm(dir);
    }
  });
}

// ------------------------------------------------------------------- AC-18

const AC18 = specRows('pipeline-escreve-okf', 'AC-18');

// The state cell with every "the same as row X" expanded.
function state18(row) {
  const m = /^the same as row (\w)(.*)$/.exec(row.state);
  return m ? `${state18(AC18.find((r) => r.ex === m[1]))}${m[2]}` : row.state;
}

for (const row of AC18) {
  const given = state18(row);
  test(`AC-18.${row.ex}: ${row.command} with ${row.state} → ${row['expected']}`, async () => {
    const fx = await gitFixture({ hooks: true, scripts: true });
    const { dir, root } = fx;
    try {
      const cmds = spans(row.command).filter((x) => /^(finish|bail)/.test(x));
      const bail = cmds.find((x) => x.startsWith('bail'));
      const type = /\(hotfix\)/.test(row.command) ? 'hotfix' : 'feature';
      const startStage = bail ? spans(row.command).find((x) => x === 'implementation') : 'docs';
      const state = writeState(dir, { type, stage: startStage });
      const published = !/no summary published|no link in `## Published summary`/.test(given);
      put(dir, state.artifacts.doc, itemDoc(state.artifacts.doc.slice('docs/'.length), { published }));
      if (/phone number/.test(given)) {
        const n = Number(/line (\d+)/.exec(given)[1]);
        put(root, A, plainWithLines({ [n]: `Call ${phoneInCell(given)} today` }));
      } else if (/`knowledge\/a\.md` without frontmatter/.test(given)) put(root, A, stripFm(get(root, A)));
      if (bail) {
        const b = wf(dir, argvOf(bail));
        assert.equal(b.status, 0, `fixture: ${bail}: ${b.stderr}`);
      }
      const r = wf(dir, argvOf(cmds.find((x) => x.startsWith('finish'))));
      assertOutcome(r, dir, row['expected']);
    } finally {
      rm(dir);
    }
  });
}
