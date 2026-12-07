// Feature token-diet — the protocol in slices (option B, physical move):
// one file per id of SLICE_IDS (AC-2), the only four lines whose text changes
// (AC-6) and the rules over the moved text: every slice is 1..8192 bytes (R-2),
// and a line of 40 characters or more lives in one slice only (R-3). The old
// "every line of today reaches a slice" (R-1) is superseded by pipeline-essentials
// AC-7/AC-9 (hard cut + rule inventory).
//
// Today's text is the fixture `.claude/hooks/fixtures/protocol-baseline/`
// (pipeline.md and gate.md as they were where the item left `development`).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/token-diet-slices.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as slices from './protocol-slices.mjs';
import { REPO, absent, baseline, cleanup, normLine, scratch, unwrap, writeAbs } from './token-diet-kit.test.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
after(cleanup);

const AC2 = specRows('token-diet', 'AC-2');
// The ids of AC-2 in table order (the rows of a present slice) — what
// SLICE_IDS must be.
const EXPECTED_IDS = AC2.filter((r) => String(r['file state']).trim() === 'present').map((r) => unwrap(r.id));

function slicePath(root, id) {
  return id === 'core' ? join(root, '.claude', 'skills', '_pipeline', 'pipeline.md') : join(root, '.claude', 'skills', '_pipeline', 'stages', `${id}.md`);
}

function requireModule() {
  assert.equal(typeof slices.sliceText, 'function', 'protocol-slices.mjs exports sliceText(root, id)');
  assert.deepEqual([...(slices.SLICE_IDS ?? [])], EXPECTED_IDS, 'SLICE_IDS in the order of AC-2');
}

// ------------------------------------------------------------------- AC-2

// Rows of token-diet AC-2 whose `expected: contains` the approved pipeline-essentials
// spec supersedes (the first-line check of the row still runs):
// - h: the anchor is the removed agent's name; pipeline-essentials AC-1.b wants
//   zero occurrences of it under `.claude/**`, so the slice must NOT contain it.
// - r: the anchor was an anecdote (a feature name) of the History slice, cut by
//   pipeline-essentials AC-7; its rule ("tests that pin nothing", inventory AC-9,
//   `present` in history.md) is what the slice must still carry.
const PE_AC1 = specRows('pipeline-essentials', 'AC-1');
const removedName = (ex) => unwrap(PE_AC1.find((r) => r.ex === ex)['name searched']);
const SUPERSEDED_AC2 = new Map([
  ['h', { why: 'pipeline-essentials AC-1.b', check: (text) => assert.ok(!text.includes(removedName('b')), 'slice no longer names the removed agent (pipeline-essentials AC-1.b)') }],
  ['r', { why: 'pipeline-essentials AC-7/AC-9', check: (text) => assert.ok(text.includes('**Tests that pin nothing**'), 'History slice keeps the rule "Tests that pin nothing" (inventory, pipeline-essentials AC-9)') }],
]);

for (const row of AC2) {
  const id = unwrap(row.id);
  const fileState = String(row['file state']).trim();
  const sup = SUPERSEDED_AC2.get(row.ex);
  const containsPart = sup ? `contains superseded by ${sup.why}` : `contains ${row['expected: contains']}`;
  test(`AC-2.${row.ex}: slice '${id}' (${fileState}) — first line ${row['expected: first line starts with']} · ${containsPart} · error ${row['expected: error']}`, () => {
    assert.equal(typeof slices.sliceText, 'function', 'protocol-slices.mjs exports sliceText(root, id)');
    const wantErr = row['expected: error'];
    if (String(wantErr).trim() !== '—') {
      // A root where the slice file is missing or empty; or the real repo for an unknown id.
      let root = REPO;
      if (absent(fileState) || fileState === 'empty') {
        root = scratch('token-diet-ac2-');
        writeAbs(join(root, '.claude', 'skills', '_pipeline', 'pipeline.md'), '# Pipeline protocol — core\n');
        if (fileState === 'empty') writeAbs(slicePath(root, id), '');
      }
      const msg = unwrap(wantErr);
      assert.throws(() => slices.sliceText(root, id), (e) => String(e?.message).includes(msg), `sliceText throws "${msg}"`);
      return;
    }
    requireModule();
    const file = slicePath(REPO, id);
    assert.ok(existsSync(file), `${file} exists`);
    const text = slices.sliceText(REPO, id);
    assert.equal(text, readFileSync(file, 'utf8'), 'sliceText returns the file');
    assert.ok(text.split('\n')[0].startsWith(unwrap(row['expected: first line starts with'])), `first line: ${text.split('\n')[0]}`);
    if (sup) sup.check(text);
    else assert.ok(text.includes(unwrap(row['expected: contains'])), `contains ${unwrap(row['expected: contains'])}`);
  });
}

// ------------------------------------------------------------------- AC-6

// The four lines of today whose text changes (and no other: R-1).
const AC6 = specRows('token-diet', 'AC-6');

for (const row of AC6) {
  test(`AC-6.${row.ex}: ${row["today's file"]} "${row["today's line starts with"]}" → new line with ${row['expected: new line contains']} in slice ${row['expected: slice']}`, () => {
    const file = unwrap(row["today's file"]);
    const prefix = unwrap(row["today's line starts with"]);
    const old = baseline(file).split('\n').map(normLine).filter((l) => l.startsWith(prefix));
    assert.equal(old.length, 1, `exactly one line of today's ${file} starts with "${prefix}"`);
    requireModule();
    const all = EXPECTED_IDS.flatMap((id) => slices.sliceText(REPO, id).split('\n').map(normLine));
    assert.ok(!all.includes(old[0]), 'the old line no longer reaches any slice');
    const today = new Set(['pipeline.md', 'gate.md'].flatMap((f) => baseline(f).split('\n').map(normLine)));
    const term = unwrap(row['expected: new line contains']);
    const fresh = slices
      .sliceText(REPO, unwrap(row['expected: slice']))
      .split('\n')
      .map(normLine)
      .filter((l) => !today.has(l) && l.includes(term));
    assert.ok(fresh.length >= 1, `slice ${unwrap(row['expected: slice'])} has a new line containing ${term}`);
  });
}

// Later items whose approved spec rewrites a baseline line. Each entry names
// the item and the AC that requires the change; the prefix must match exactly
// one baseline line, and that old line must be gone from every slice.
// - agent-effort-reduce AC-6.b: implementation.md says `(opus, high)`, no `xhigh`.
// - agent-effort-reduce AC-6.a: validation-fix.md names `implementer-deep`, never
//   `subagent_type: "implementer"` (and `fixerIfFail` is `implementer-deep`, AC-3).
// - agent-split-token-cut AC-14: the test-writer runs on Sonnet, effort `medium`,
//   so tests.md says `(sonnet, medium)`, no `(opus)`.
// - depth-diff-cap-batch-refute AC-4.c: validation-judges.md says the diff files carry
//   20 lines of context; AC-6: refutes go in batched runs of at most 6 (validation.md
//   tier row, Opus-passes line and Mermaid node; validation-vote.md survivor and
//   one-lens rows).
// - merge-question-asked-twice AC-5.a: merge.md rewraps the `changed packages` line to
//   tell the conflict rule and never merge development after the approval.
// - stage-wait-under-180s AC-3: gate.md rewrites the background-step paragraph so it
//   uses the new wait numbers and drops the false claim that a subagent is not woken.
// - gate-mutate-reuse-speedup AC-21: an exit-1 premutate is reused too (the waiver no
//   longer re-runs Stryker), the round loads from the premutate or `round-N`, and docs
//   count as code only when cited (`codeDocs`), so implementation.md, validation.md,
//   mechanic-integrity.md and validation-vote.md rewrite the old reuse/docs lines.
const LATER = [
  { item: 'agent-effort-reduce', ac: 'AC-6.b', file: 'pipeline.md', prefix: '**implementation** — done by the `implementer` subagent (opus, xhigh)' },
  { item: 'agent-effort-reduce', ac: 'AC-3/AC-6.a', file: 'gate.md', prefix: '- `fixerIfFail: "implementer"` (every round below the cap)' },
  { item: 'agent-effort-reduce', ac: 'AC-6.a', file: 'gate.md', prefix: '  `implementer` agent (`subagent_type: "implementer"`, opus, fresh context each time)' },
  { item: 'agent-split-token-cut', ac: 'AC-14', file: 'pipeline.md', prefix: '**tests** — **Failing** tests that pin the spec, written by the `test-writer` agent (opus)' },
  { item: 'depth-diff-cap-batch-refute', ac: 'AC-6', file: 'gate.md', prefix: '| **full** | same routing |' },
  { item: 'depth-diff-cap-batch-refute', ac: 'AC-6', file: 'gate.md', prefix: 'The two Opus passes differ in **input** on purpose' },
  { item: 'depth-diff-cap-batch-refute', ac: 'AC-6.b', file: 'gate.md', prefix: '    K -- no --> V["mandatory refute' },
  { item: 'depth-diff-cap-batch-refute', ac: 'AC-4.c', file: 'gate.md', prefix: '  to it, does a test pin it. **Exception:**' },
  { item: 'depth-diff-cap-batch-refute', ac: 'AC-6', file: 'gate.md', prefix: '| Any `justified` survivor' },
  { item: 'depth-diff-cap-batch-refute', ac: 'AC-6', file: 'gate.md', prefix: '| `blocker`/`major` from exactly one lens |' },
  { item: 'merge-question-asked-twice', ac: 'AC-5.a', file: 'pipeline.md', prefix: "changed packages and the item's e2e specs. `Do not merge` → stop." },
  { item: 'stage-wait-under-180s', ac: 'AC-3', file: 'gate.md', prefix: '`heavy-slot.mjs run --`), the preflight judge, a refuter — launches it in the background and then polls' },
  { item: 'stage-wait-under-180s', ac: 'AC-3', file: 'gate.md', prefix: 'until the process exits, never ending its turn while the step still runs: a subagent is not woken by' },
  { item: 'cascade-follow-up', ac: 'AC-22', file: 'gate.md', prefix: '`spec-blind` and every refute are `validator-depth`' },
  { item: 'mobile-expo-foundation', ac: 'AC-16', file: 'pipeline.md', prefix: '- `server/` → Jest `*.spec.ts` (Postgres repository specs: `*.db-spec.ts`' },
  { item: 'mobile-expo-foundation', ac: 'AC-16', file: 'pipeline.md', prefix: '- It may create **stubs** so tests compile.' },
  { item: 'gate-mutate-reuse-speedup', ac: 'AC-21', file: 'gate.md', prefix: '   outside the remutated lines. Nothing changed outside `docs/`' },
  { item: 'gate-mutate-reuse-speedup', ac: 'AC-21', file: 'gate.md', prefix: '   survivors classified again (justifying one costs no Stryker)' },
  { item: 'gate-mutate-reuse-speedup', ac: 'AC-21', file: 'gate.md', prefix: '   **excuses nothing** — the round re-runs Stryker' },
  { item: 'gate-mutate-reuse-speedup', ac: 'AC-21', file: 'gate.md', prefix: '   usual way. `/hotfix` is exempt.' },
  { item: 'gate-mutate-reuse-speedup', ac: 'AC-21', file: 'gate.md', prefix: 'changes outside `docs/` after it — open the round' },
  { item: 'gate-mutate-reuse-speedup', ac: 'AC-21', file: 'gate.md', prefix: '| Category **G** finding that touches only `docs/**`' },
  { item: 'gate-mutate-reuse-speedup', ac: 'AC-21', file: 'gate.md', prefix: "   a FAIL, counted on the page), `reused premutate` (the round's proof" },
  { item: 'gate-mutate-reuse-speedup', ac: 'AC-21', file: 'gate.md', prefix: '   on the same tree), and `excludedTests`' },
];

test('R-1: each later-item exception matches exactly one baseline line, and that line reaches no slice', () => {
  requireModule();
  const inSlices = new Set(EXPECTED_IDS.flatMap((id) => slices.sliceText(REPO, id).split('\n').map(normLine)));
  for (const e of LATER) {
    const hits = baseline(e.file).split('\n').map(normLine).filter((l) => l.startsWith(e.prefix));
    assert.equal(hits.length, 1, `${e.item} ${e.ac}: exactly one line of today's ${e.file} starts with "${e.prefix}"`);
    assert.ok(!inSlices.has(hits[0]), `${e.item} ${e.ac}: the old line no longer reaches any slice`);
  }
});

// ------------------------------------------------------------------- rules

// token-diet R-1 "every line of today reaches a slice unchanged" is superseded
// by pipeline-essentials AC-7 (hard word cap on slices + agents) and AC-9 (a rule
// inventory, pinned in pipeline-essentials.test.mjs, replaces the line check).

test('R-2: every slice has 1..PROTOCOL_SLICE_MAX (8192) bytes', () => {
  requireModule();
  assert.equal(slices.PROTOCOL_SLICE_MAX, 8192);
  for (const id of slices.SLICE_IDS) {
    const bytes = Buffer.byteLength(slices.sliceText(REPO, id));
    assert.ok(bytes > 0 && bytes <= slices.PROTOCOL_SLICE_MAX, `${id}: ${bytes} bytes`);
  }
});

test('R-2: an empty slice file throws instead of returning an empty slice', () => {
  requireModule();
  const root = scratch('token-diet-r2-');
  for (const id of EXPECTED_IDS) writeAbs(slicePath(root, id), `# ${id}\n`);
  for (const id of EXPECTED_IDS) {
    writeFileSync(slicePath(root, id), '');
    assert.throws(() => slices.sliceText(root, id), /slice file empty/, `${id} empty`);
    writeFileSync(slicePath(root, id), `# ${id}\n`);
  }
});

test('R-3: a line of 40 characters or more lives in at most one slice file', () => {
  requireModule();
  const where = new Map();
  for (const id of EXPECTED_IDS) {
    for (const raw of new Set(slices.sliceText(REPO, id).split('\n'))) {
      const l = raw.replace(/\r/g, '').replace(/\s+$/, '');
      if ([...l].length < 40) continue;
      where.set(l, [...(where.get(l) ?? []), id]);
    }
  }
  const dups = [...where].filter(([, ids]) => ids.length > 1).map(([l, ids]) => `${ids.join('+')}: ${l.slice(0, 80)}`);
  assert.deepEqual(dups.slice(0, 10), [], `${dups.length} line(s) in more than one slice`);
});

test('R-1: protocolText joins every slice in SLICE_IDS order with \\n', () => {
  requireModule();
  assert.equal(typeof slices.protocolText, 'function', 'protocol-slices.mjs exports protocolText(root)');
  assert.equal(slices.protocolText(REPO), EXPECTED_IDS.map((id) => slices.sliceText(REPO, id)).join('\n'));
});

// ------------------------------------------------- retire-lane-hooks-red AC-3

// The two gate.md lines rewritten by stage-wait-under-180s are LATER exceptions.
const AC3 = specRows('retire-lane-hooks-red', 'AC-3');
const AC3_WAIT_ITEM = 'stage-wait-under-180s';
const ac3Slices = () => new Set(EXPECTED_IDS.flatMap((id) => slices.sliceText(REPO, id).split('\n').map(normLine)));

// Superseded rows: d ("no line lost") — pipeline-essentials AC-7 cuts the text
// hard and AC-9's rule inventory replaces the line check.
const SUPERSEDED_AC3 = new Set(['d']);

for (const row of AC3.filter((r) => !SUPERSEDED_AC3.has(r.ex))) {
  test(`retire-lane-hooks-red AC-3.${row.ex}: ${row['expected']}`, () => {
    requireModule();
    const inSlices = ac3Slices();
    if (row.ex === 'a' || row.ex === 'b') {
      const prefix = unwrap(row[Object.keys(row).find((k) => k.startsWith('baseline line prefix'))]);
      const entries = LATER.filter((e) => e.prefix === prefix && e.item === AC3_WAIT_ITEM);
      assert.equal(entries.length, 1, `LATER has one ${AC3_WAIT_ITEM} entry with prefix "${prefix}"`);
      const hits = baseline(entries[0].file).split('\n').map(normLine).filter((l) => l.startsWith(prefix));
      assert.equal(hits.length, 1, `exactly one baseline line starts with "${prefix}"`);
      assert.ok(!inSlices.has(hits[0]), 'that baseline line reaches no slice');
    } else if (row.ex === 'c') {
      for (const e of LATER) {
        const hits = baseline(e.file).split('\n').map(normLine).filter((l) => l.startsWith(e.prefix));
        assert.equal(hits.length, 1, `${e.item} ${e.ac}: exactly one line of today's ${e.file} starts with "${e.prefix}"`);
        assert.ok(!inSlices.has(hits[0]), `${e.item} ${e.ac}: the old line no longer reaches any slice`);
      }
    } else {
      assert.fail(`retire-lane-hooks-red AC-3.${row.ex}: row not handled by this runner`);
    }
  });
}
