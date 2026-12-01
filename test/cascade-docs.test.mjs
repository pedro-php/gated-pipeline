// Item cascata-modelo-barato-primeiro — docs run.
//   AC-9   the new agent .claude/agents/validator-refute.md
//   AC-10  the protocol texts that state the cascade rule
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/cascade-docs.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HOOKS } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const REPO = join(HOOKS, '..', '..');

const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);

function frontmatter(md) {
  const m = md.match(/^---\n([\s\S]*?)\n---/);
  const out = {};
  for (const line of (m?.[1] ?? '').split('\n')) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (kv) out[kv[1]] = kv[2].trim();
  }
  return out;
}

function readRepo(rel) {
  const abs = join(REPO, rel);
  assert.ok(existsSync(abs), `${rel} exists`);
  return readFileSync(abs, 'utf8');
}

// ---------------------------------------------------------------------- AC-9

for (const row of specRows('cascata-modelo-barato-primeiro', 'AC-9')) {
  test(`AC-9 ${row.ex}: validator-refute.md ${row.campo} — ${row.esperado}`, () => {
    const md = readRepo('.claude/agents/validator-refute.md');
    const fm = frontmatter(md);
    if (row.campo === 'model' || row.campo === 'effort') {
      assert.equal(fm[row.campo], row['esperado']);
      return;
    }
    if (row.campo === 'tools') {
      // "igual ao de `validator-depth.md`": read that agent's tools at test time.
      const [ref] = spans(row.esperado);
      assert.equal(ref, 'validator-depth.md');
      const depth = frontmatter(readRepo(`.claude/agents/${ref}`));
      assert.ok(depth.tools, 'validator-depth.md declares tools');
      assert.equal(fm.tools, depth.tools);
      return;
    }
    assert.equal(row.campo, 'corpo contém');
    const body = md.replace(/^---\n[\s\S]*?\n---\n?/, '');
    const needles = spans(row.esperado);
    assert.ok(needles.length > 0, 'the row lists code spans');
    for (const n of needles) assert.ok(body.includes(n), `body contains ${n}`);
  });
}

// --------------------------------------------------------------------- AC-10

// Cells hold items separated by ` · `; `—` = nothing. Backticks are stripped
// from both the item and the file text (the protocol may or may not wrap a
// phrase in a code span); the comparison is a case-sensitive substring one.
// Row e's "não contém" is a Portuguese literal checked as-is on the cell value.
const items = (cell) => {
  const c = String(cell).trim();
  return c === '—' ? [] : c.split(' · ').map((s) => s.replaceAll('`', ''));
};

// Rows superseded by item pipeline-essencial (its AC-7 cut the protocol text hard; its
// "Contradições" note rewrote the CLAUDE.md fix line to name the `implementer-deep` role, not an
// agent). The rule of each row is still written, in other words: pinned by the tests below.
//   c — validation-vote.md: the refute-routing sentence was shortened (pipeline-essencial AC-7).
//   f — CLAUDE.md: the fix order line was rewritten (pipeline-essencial AC-7 + Contradições).
const SUPERSEDED = new Set(['c', 'f']);

for (const row of specRows('cascata-modelo-barato-primeiro', 'AC-10')) {
  if (SUPERSEDED.has(row.ex)) continue;
  test(`AC-10 ${row.ex}: ${spans(row.arquivo)[0]}`, () => {
    const [rel] = spans(row.arquivo);
    assert.ok(rel, 'the arquivo cell names a path');
    const text = readRepo(rel).replaceAll('`', '');
    for (const n of items(row['esperado: contém'])) assert.ok(text.includes(n), `${rel} contains "${n}"`);
    for (const n of items(row['esperado: não contém'])) assert.ok(!text.includes(n), `${rel} does not contain "${n}"`);
  });
}

import { effortOf } from './agent-effort.mjs';

const BT = String.fromCharCode(96);
const code = (s) => BT + s + BT;
const flat = (s) => String(s).replace(/\s+/g, ' ');
const paragraphOf = (text, needle) => text.split(/\n\s*\n/).map(flat).find((p) => p.includes(needle)) ?? '';
// The role in the first `wf.mjs model <role> <id>` code span of `text` after `from`.
const recordedRole = (text, from = 0) => {
  const at = text.indexOf(BT + 'wf.mjs model ', from);
  return at === -1 ? null : text.slice(at + 1, text.indexOf(BT, at + 1)).split(' ')[2];
};

test('cascata-modelo-barato-primeiro AC-9 the Sonnet refute run is recorded under a role that reads its own effort (validator-refute, high)', () => {
  const md = readRepo('.claude/agents/validator-refute.md');
  const own = frontmatter(md).effort;
  assert.equal(own, 'high');
  const agentRole = recordedRole(md);
  assert.equal(agentRole, 'validator-refute', 'the agent tells the main agent its role');
  const judges = paragraphOf(readRepo('.claude/skills/_pipeline/stages/validation-judges.md'), 'subagent_type: "validator-refute"');
  const judgesRole = recordedRole(judges, judges.indexOf('subagent_type: "validator-refute"'));
  assert.equal(judgesRole, 'validator-refute', 'the judges slice records it the same way');
  for (const role of [agentRole, judgesRole]) assert.equal(effortOf(REPO, role), own, role + ' records the effort of the Sonnet run');
  for (const rel of ['.claude/agents/validator-refute.md', '.claude/skills/_pipeline/stages/validation-judges.md']) {
    assert.ok(!readRepo(rel).includes('wf.mjs model refute <id>'), rel + ': no record under the Opus refute role');
  }
});

test('cascata-modelo-barato-primeiro AC-10 validation.md and agents.md state the refute cascade: rounds 1–2 first to validator-refute, then validator-depth for what is not accepted', () => {
  const text = readRepo('.claude/skills/_pipeline/stages/validation.md');
  const agents = paragraphOf(text, code('spec-blind') + ' and every refute are ' + code('validator-depth'));
  assert.ok(agents.includes(code('validator-refute')) && agents.includes('rounds 1–2'), 'the agents paragraph says the cascade: ' + agents);
  assert.ok(!agents.includes('and every refute stay on ' + code('validator-depth')), 'no refute stays on validator-depth whatever the round');
  const escalate = paragraphOf(text, 'Uncertain Sonnet finding');
  assert.ok(!escalate.includes('refute batch (' + code('validator-depth') + ','), 'the escalation is not to validator-depth alone: ' + escalate);
  // The Mermaid diagram of validation.md was cut (pipeline-essencial AC-7); its refute node said
  // "validator-refute first in rounds 1–2, then validator-depth". The paragraph now carries it.
  assert.ok(
    agents.includes('only what does not come back accepted reaches ' + code('validator-depth')),
    'what validator-refute does not accept goes on to validator-depth: ' + agents,
  );
  assert.ok(agents.includes('round 3 goes straight there'), 'round 3 skips the Sonnet pass: ' + agents);
  const md = readRepo('.claude/skills/_pipeline/stages/agents.md');
  const item6 = md.split(/\n(?=\d+\. )/).find((c) => /^\d+\. \*\*Models are pinned/.test(c)) ?? '';
  // Cut by pipeline-essencial AC-7: item 6 no longer names `validator-refute`; it says validator-depth
  // gets the refutes the cascade leaves to it, and that Sonnet goes first on refute batches in rounds 1–2.
  const sentence = flat(item6).split(/(?<=\.)\s+/).find((s) => s.includes('every refute')) ?? '';
  assert.ok(sentence.includes('every refute the cascade leaves to it'), 'agents.md item 6 says which refutes reach validator-depth: ' + sentence);
  assert.ok(flat(item6).includes('Sonnet also goes first where a running test proves the result (the cascade): refute batches in rounds 1–2'), 'agents.md item 6 says Sonnet refutes first in rounds 1–2: ' + flat(item6));
});

// `wf.mjs cascade refute` records under `<round>/<id>` and the last record of a key wins (AC-6 g):
// ids that restarted in each run of a round would let a later run's `R1` overwrite an earlier one.
test('cascata-modelo-barato-primeiro AC-6 every text that numbers the refute items R1, R2, … says the ids are unique in the round: each run continues the numbering, an item sent on keeps its id', () => {
  const texts = {
    'validation-vote.md': paragraphOf(readRepo('.claude/skills/_pipeline/stages/validation-vote.md'), 'one batched refute run'),
    'validation-judges.md': paragraphOf(readRepo('.claude/skills/_pipeline/stages/validation-judges.md'), 'subagent_type: "validator-refute"'),
    'validator-refute.md': paragraphOf(readRepo('.claude/agents/validator-refute.md'), 'Cheap first pass of the refute batch'),
    // The round-2 recheck is `validator-depth` launched at effort high (pipeline-essencial AC-3/AC-4):
    // its own agent file is gone (AC-1.e), so validator-depth.md is the one text it reads.
    'validator-depth.md': paragraphOf(readRepo('.claude/agents/validator-depth.md'), 'Prompted with a **batch** of items'),
  };
  for (const [file, p] of Object.entries(texts)) {
    assert.ok(p.includes(code('R1') + ', ' + code('R2') + ', …'), file + ' numbers the items: ' + p);
    assert.ok(!/restart/i.test(p), file + ': no id restarts in a run: ' + p);
    assert.ok(p.includes('unique in the round'), file + ': ids are unique in the round: ' + p);
    // The "(after R6, the next run starts at R7)" example was cut by pipeline-essencial AC-7 in every text.
    // validation-judges.md was cut to point at the vote for the batching rules (pipeline-essencial AC-7);
    // the vote text, checked here too, states the continued numbering.
    if (file === 'validation-judges.md') assert.ok(p.includes('batched runs of at most 6 items (rules in the vote)'), file + ': defers the numbering rules to the vote: ' + p);
    else assert.ok(p.includes('continues the numbering'), file + ': a later run continues the numbering: ' + p);
    if (file !== 'validator-refute.md') assert.ok(p.includes('an item sent on keeps its id'), file + ': an item sent on keeps its id: ' + p);
  }
});

// Replaces superseded row AC-10 c (see SUPERSEDED): the same rules, on the cut wording.
test('cascata-modelo-barato-primeiro AC-10 c validation-vote.md: the refute batch goes to validator-refute in runs of at most 6, routed by wf.mjs cascade refute; only route sonnet settles an item; a missing line is an answer', () => {
  const p = paragraphOf(readRepo('.claude/skills/_pipeline/stages/validation-vote.md'), '**Refute batch.**');
  assert.ok(p.includes(code('validator-refute')), 'names validator-refute: ' + p);
  assert.ok(p.includes('at most 6 items per run, split in order above 6'), 'batches of at most 6, split in order: ' + p);
  assert.ok(p.includes('route every line with ' + BT + 'wf.mjs cascade refute <id> <answer> --test'),'routes every line with wf.mjs cascade refute: ' + p);
  assert.ok(p.includes('The Sonnet settles an item only when ' + code('cascade refute') + ' prints ' + code('"route":"sonnet"')), 'only route sonnet settles: ' + p);
  assert.ok(p.includes('only the items that printed ' + code('"route":"opus"')), 'route opus goes on to validator-depth: ' + p);
  assert.ok(p.includes(code('missing')), 'missing is an answer: ' + p);
});

// Replaces superseded row AC-10 f (see SUPERSEDED): CLAUDE.md still sends a FAIL to the
// `implementer` first, then to the `implementer` on Opus xhigh under the role `implementer-deep`.
test('cascata-modelo-barato-primeiro AC-10 f CLAUDE.md: a FAIL goes to the implementer first, then to the implementer on Opus xhigh (role implementer-deep)', () => {
  const text = flat(readRepo('CLAUDE.md'));
  assert.ok(
    text.includes(code('survivor') + '/' + code('C') + ' to ' + code('implementer') + ', then ' + code('implementer') + ' on Opus xhigh (role ' + code('implementer-deep') + ')'),
    'CLAUDE.md states the fix order',
  );
});
