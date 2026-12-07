// Feature token-diet — the text side: the files that point at the slices (AC-7), gate.md as an index
// (AC-8), the e2e-lane agent (AC-10), the model of every agent (AC-11), the
// e2e rule in the `agents` slice (AC-12), the subagent briefs (AC-23), the
// judges reading the FACTS file (AC-27) and the documentation of fold,
// measurement and lean output (AC-28).
//
// Runners over the approved rows (spec-rows/token-diet.json). Slices are read
// through `sliceText` / `protocolText` (protocol-slices.mjs), never by path.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/token-diet-docs.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import * as slices from './protocol-slices.mjs';
import { REPO, baseline, frontmatter, list, none, normLine, readRepo, spans, unwrap, yes } from './token-diet-kit.test.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

// The text of a slice of the real repo (NotImplemented until the module exists).
function slice(id) {
  assert.equal(typeof slices.sliceText, 'function', 'protocol-slices.mjs exports sliceText(root, id)');
  return slices.sliceText(REPO, id);
}

// "slice `x`" → the slice text; "all slices (`protocolText`)" → all of
// them; else the file named in the first code span.
function textOf(cell) {
  const c = String(cell).trim();
  const s = /^slice `([^`]+)`$/.exec(c);
  if (s) return slice(s[1]);
  if (/^all slices/.test(c)) {
    assert.equal(typeof slices.protocolText, 'function', 'protocol-slices.mjs exports protocolText(root)');
    return slices.protocolText(REPO);
  }
  const [file] = spans(c);
  assert.ok(file, `file in a code span: ${cell}`);
  assert.ok(existsSync(join(REPO, file)), `${file} exists`);
  return readRepo(file);
}

// ------------------------------------------------------------------- AC-7

// Rows a and f checked the source repository's own CLAUDE.md and knowledge
// card, not the engine: not run here.
const NOT_RUN_AC7 = new Set(['a', 'f']);
for (const row of specRows('token-diet', 'AC-7').filter((r) => !NOT_RUN_AC7.has(r.ex))) {
  test(`AC-7.${row.ex}: ${row.file} contains ${row['expected: contains']} · does not contain ${row['expected: does not contain']}`, () => {
    const text = textOf(row.file);
    const want = unwrap(row['expected: contains']);
    const not = unwrap(row['expected: does not contain']);
    assert.ok(text.includes(want), `contains ${want}`);
    assert.ok(!text.includes(not), `does not contain ${not}`);
  });
}

// ------------------------------------------------------------------- AC-8

// Lines of today's protocol that carry a rule: not blank, not a heading, at
// least 40 characters (the threshold of R-3), normalised as in R-1.
const ruleLines = () =>
  new Set(
    ['pipeline.md', 'gate.md']
      .flatMap((f) => baseline(f).split('\n'))
      .map(normLine)
      .filter((l) => l.trim() !== '' && !/^#/.test(l) && [...l].length >= 40),
  );

for (const row of specRows('token-diet', 'AC-8')) {
  test(`AC-8.${row.ex}: ${row.file} ≤ ${row['expected: bytes ≤']} bytes, contains ${row['expected: contains']}, today's rule lines: ${row["expected: today's rule lines"]}`, () => {
    const file = unwrap(row.file);
    const raw = readFileSync(join(REPO, file));
    const text = raw.toString('utf8');
    assert.ok(raw.length <= Number(row['expected: bytes ≤']), `${file}: ${raw.length} bytes ≤ ${row['expected: bytes ≤']}`);
    assert.ok(text.includes(unwrap(row['expected: contains'])), `${file} contains ${unwrap(row['expected: contains'])}`);
    const rules = String(row["expected: today's rule lines"]).trim();
    const own = text.split('\n').map(normLine);
    const only = /^only the `([^`]+)` ones$/.exec(rules);
    if (only) {
      // The file IS that slice, and none of its rule lines lives in another slice.
      assert.equal(text, slice(only[1]), `${file} is exactly the slice ${only[1]}`);
      const others = (slices.SLICE_IDS ?? []).filter((id) => id !== only[1]);
      assert.ok(others.length > 0, 'SLICE_IDS lists the other slices');
      const elsewhere = new Set(others.flatMap((id) => slice(id).split('\n').map(normLine)));
      const dup = own.filter((l) => ruleLines().has(l) && elsewhere.has(l));
      assert.deepEqual(dup.slice(0, 5), [], `${dup.length} rule line(s) of ${file} also live in another slice`);
    } else if (/^\d+$/.test(rules)) {
      const kept = own.filter((l) => ruleLines().has(l));
      assert.equal(kept.length, Number(rules), `rule lines of today left in ${file}: ${JSON.stringify(kept.slice(0, 3))}`);
    } else assert.fail(`"today's rule lines" understood: ${rules}`);
  });
}

test('AC-8: gate.md lists one item per gate slice, each with a relative link that resolves', () => {
  const file = join(REPO, '.claude', 'skills', '_pipeline', 'gate.md');
  const text = readFileSync(file, 'utf8');
  const links = [...text.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((h) => !/^(https?:|mailto:|#)/.test(h));
  const stages = links.filter((h) => h.startsWith('stages/'));
  assert.ok(stages.length > 0, 'gate.md links the slices under stages/');
  for (const h of links) {
    const target = resolve(dirname(file), decodeURI(h.split('#')[0]));
    assert.ok(existsSync(target), `link ${h} resolves`);
  }
  const ids = slices.SLICE_IDS ?? [];
  for (const h of stages) assert.ok(ids.includes(h.replace(/^stages\//, '').replace(/\.md(#.*)?$/, '')), `${h} is a slice of SLICE_IDS`);
});

// ------------------------------------------------------------------ AC-10

const LANE = '.claude/agents/e2e-lane.md';
// Row h: the agent prompt was cut by pipeline-essentials AC-7 and the rule now
// opens a sentence ("Never edit, write or fix anything"; inventory: the
// never-edit rule is `present` in e2e-lane.md). Same words, any case.
const LANE_ANY_CASE = new Set(['h']);
for (const row of specRows('token-diet', 'AC-10')) {
  test(`AC-10.${row.ex}: e2e-lane ${row.field} → ${row.expected}`, () => {
    assert.ok(existsSync(join(REPO, LANE)), `${LANE} exists`);
    const { fm, body } = frontmatter(readRepo(LANE));
    const field = String(row.field).trim();
    const key = /^frontmatter `([\w-]+)`( \(as a set\))?$/.exec(field);
    if (key) {
      assert.ok(key[1] in fm, `frontmatter has ${key[1]}`);
      if (key[2]) {
        const got = fm[key[1]].split(',').map((s) => s.trim()).filter(Boolean).sort();
        assert.deepEqual(got, list(row.expected).sort(), `${key[1]} as a set`);
      } else assert.equal(fm[key[1]], unwrap(row.expected));
      return;
    }
    if (field === 'body contains') {
      const want = unwrap(row.expected);
      if (LANE_ANY_CASE.has(String(row.ex))) {
        assert.ok(body.toLowerCase().includes(want.toLowerCase()), `body contains ${want} (any case)`);
        return;
      }
      assert.ok(body.includes(want), `body contains ${want}`);
      return;
    }
    const term = /^body contains `([^`]+)`$/.exec(field);
    if (term) {
      assert.equal(body.includes(term[1]), yes(row.expected), `body contains ${term[1]}: ${row.expected}`);
      return;
    }
    assert.fail(`field understood: ${field}`);
  });
}

// ------------------------------------------------------------------ AC-11

// Superseded by agent-split-token-cut AC-14: when that later approved table
// names the agent, its model wins over the token-diet AC-11 row (implementer
// and test-writer moved to Sonnet by user decision). Rows it does not name keep
// the token-diet expectation.
const AC14_MODEL = new Map(
  specRows('agent-split-token-cut', 'AC-14').map((r) => [`${unwrap(r.agent)}.md`, unwrap(r['expected: model'])]),
);

// Rows whose agent pipeline-essentials AC-1.b deleted (the survivor hunt is
// gone): SUPERSEDED — the agent file named by the row must now be absent.
const REMOVED_AGENT = { 'AC-11': new Set(['e']), 'AC-23': new Set(['f']) };
const agentGone = (ac, row, cell) =>
  test(`${ac}.${row.ex}: ${cell} is deleted (pipeline-essentials AC-1.b)`, () => {
    const [file] = spans(cell);
    const rel = file.includes('/') ? file : `.claude/agents/${file}`;
    assert.ok(rel.startsWith('.claude/agents/'), `${rel} is an agent file`);
    assert.equal(existsSync(join(REPO, rel)), false, `${rel} is absent`);
  });

for (const row of specRows('token-diet', 'AC-11')) {
  const [file] = spans(row.agent);
  if (REMOVED_AGENT['AC-11'].has(String(row.ex))) {
    agentGone('AC-11', row, row.agent);
    continue;
  }
  const expected = AC14_MODEL.get(file) ?? unwrap(row['expected: `model`']);
  test(`AC-11.${row.ex}: ${row.agent} runs on \`${expected}\``, () => {
    const abs = join(REPO, '.claude', 'agents', file);
    assert.ok(existsSync(abs), `${file} exists`);
    const { fm } = frontmatter(readFileSync(abs, 'utf8'));
    assert.ok('model' in fm, `${file} pins the key model in its frontmatter`);
    assert.equal(fm.model, expected);
  });
}

// ------------------------------------------------------------------ AC-12

for (const row of specRows('token-diet', 'AC-12')) {
  test(`AC-12.${row.ex}: slice ${row.slice} — ${String(unwrap(row.term)).slice(0, 40)} ${row.expected}`, () => {
    const text = slice(unwrap(row.slice));
    assert.equal(text.includes(unwrap(row.term)), yes(row.expected));
  });
}

test('AC-12: no slice but `agents` names e2e-lane', () => {
  const ids = slices.SLICE_IDS ?? [];
  assert.ok(ids.includes('agents'), 'SLICE_IDS has agents');
  const naming = ids.filter((id) => slice(id).includes('e2e-lane'));
  assert.deepEqual(naming, ['agents']);
});

// ------------------------------------------------------------------ AC-23

// The needle of each "expected: cites `x`" column is the code span of its name.
const AC23 = specRows('token-diet', 'AC-23');
const CITES = ['expected: cites `spec-extract`', 'expected: cites `docs/knowledge/index.md`', 'expected: cites `conventions-`'];
for (const row of AC23) {
  if (REMOVED_AGENT['AC-23'].has(String(row.ex))) {
    agentGone('AC-23', row, row.file);
    continue;
  }
  test(`AC-23.${row.ex}: ${row.file} — spec-extract ${row['expected: cites `spec-extract`']} · index ${row['expected: cites `docs/knowledge/index.md`']} · conventions ${row['expected: cites `conventions-`']}`, () => {
    const text = textOf(row.file);
    for (const col of CITES) {
      if (none(row[col])) continue;
      const [needle] = spans(col);
      assert.equal(text.includes(needle), yes(row[col]), `${row.file} cites ${needle}: ${row[col]}`);
    }
  });
}

// ------------------------------------------------------------------ AC-27

// pipeline-essentials AC-7 cut the agent prompts: validator-depth now takes the
// FACTS-reading rules from validator-judge.md ("exactly the rules of
// `.claude/agents/validator-judge.md` — `Read` it first"; inventory: "Read the
// FACTS first with Read" moved validator-depth.md → validator-judge.md).
// Rows of DELEGATED find their "contains" in validator-judge.md, reached through
// that pointer. Text is compared with whitespace runs collapsed: a needle may
// wrap across a line (row e) — only line-wrap tolerance.
const DEPTH = '.claude/agents/validator-depth.md';
const JUDGE = '.claude/agents/validator-judge.md';
const DELEGATED = new Set(['b']);
const flat = (s) => String(s).replace(/\s+/g, ' ');

for (const row of specRows('token-diet', 'AC-27')) {
  test(`AC-27.${row.ex}: ${row.file} contains ${row['expected: contains']} · does not contain ${row['expected: does not contain']}`, () => {
    const text = textOf(row.file);
    const want = unwrap(row['expected: contains']);
    if (DELEGATED.has(String(row.ex))) {
      assert.equal(spans(row.file)[0], DEPTH, `row ${row.ex} is about ${DEPTH}`);
      assert.ok(text.includes(JUDGE), `${DEPTH} points at ${JUDGE} for the FACTS rules`);
      assert.ok(flat(readRepo(JUDGE)).includes(flat(want)), `${JUDGE} contains ${want}`);
    } else assert.ok(flat(text).includes(flat(want)), `contains ${want}`);
    if (!none(row['expected: does not contain'])) {
      const not = unwrap(row['expected: does not contain']);
      assert.ok(!text.includes(not), `does not contain ${not}`);
    }
  });
}

test('AC-27: the judges read the FACTS file with the Read tool and stop when it lacks the end marker', () => {
  const { body } = frontmatter(readRepo(JUDGE));
  assert.ok(body.includes('<!-- end of facts -->'), `${JUDGE} names the end marker`);
  const paragraph = body.split(/\n\s*\n/).find((p) => p.includes('facts-round-') && /\bRead\b/.test(p));
  assert.ok(paragraph, `${JUDGE}: a paragraph says to Read the facts-round file`);
  assert.ok(flat(paragraph).includes('FACTS file missing or incomplete'), `${JUDGE}: that paragraph stops on a missing/unmarked file`);
  // validator-depth (cut by pipeline-essentials AC-7) takes those rules from
  // the judge file: one paragraph points there with `Read`, and keeps the stop.
  const depth = frontmatter(readRepo(DEPTH)).body;
  const ptr = depth.split(/\n\s*\n/).find((p) => p.includes(JUDGE) && /\bRead\b/.test(p) && p.includes('FACTS'));
  assert.ok(ptr, `${DEPTH}: a paragraph sends the FACTS reading to ${JUDGE} with Read`);
  assert.ok(flat(ptr).includes('FACTS file missing or incomplete'), `${DEPTH}: missing/unmarked FACTS file stops the pass`);
});

// ------------------------------------------------------------------ AC-28

// pipeline-essentials AC-7 cut the card to a ≤ 2,000-word summary; a card row
// whose rule still lives in a slice is re-anchored on that slice (the e2e lane
// routing in `agents`, the lens measurement in `validation`, the FACTS file the
// vote reads in `validation-vote`). Rows j/k (the named deferred work) have no
// other home and stay on the card: they check the source repository's own card,
// not the engine, and are not run here.
const CARD_TO_SLICE = new Map([['g', 'agents'], ['h', 'validation'], ['i', 'validation-vote']]);
const NOT_RUN_AC28 = new Set(['j', 'k']);

for (const row of specRows('token-diet', 'AC-28').filter((r) => !NOT_RUN_AC28.has(r.ex))) {
  const moved = CARD_TO_SLICE.get(String(row.ex));
  test(`AC-28.${row.ex}: ${moved ? `slice \`${moved}\` (was ${row.where})` : row.where} — ${row.term} ${row.expected}`, () => {
    if (moved) assert.equal(spans(row.where)[0], 'docs/knowledge/pipeline.md', `row ${row.ex} was a card row`);
    const text = moved ? slice(moved) : textOf(row.where);
    assert.equal(text.includes(unwrap(row.term)), yes(row.expected), `${unwrap(row.term)} ${row.expected}`);
  });
}

