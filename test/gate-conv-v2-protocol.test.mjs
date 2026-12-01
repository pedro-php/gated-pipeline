// Fix: gate-convergencia-v2 — the protocol text the agents follow must say
// what the code now does (premutate, retry, arid, last-round deferral,
// preflight, the frozen scope of round 2 and the fourth page section).
// Run: node --test .claude/hooks/gate-conv-v2-protocol.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { protocolText } from './protocol-slices.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
// token-diet AC-9: the rule text of pipeline.md and gate.md moved word for word
// into the protocol slices; both paths read the joined slices.
const PROTOCOL_FILES = ['.claude/skills/_pipeline/pipeline.md', '.claude/skills/_pipeline/gate.md'];
const read = (rel) => (PROTOCOL_FILES.includes(rel) ? protocolText(REPO) : readFileSync(join(REPO, rel), 'utf8'));
const gate = protocolText(REPO); // gate.md rule text lives in the protocol slices (AC-9)
const rows = gate.split('\n').filter((l) => l.startsWith('|'));

// ---------------------------------------------------------------------- AC-12

test('gate-conv-v2 AC-12: in the full-panel exception of round 2, an out-of-diff finding fails only as a blocker with a RED test', () => {
  const row = rows.find(
    (l) => /outside/i.test(l) && /fix diff/i.test(l) && /schema/i.test(l) && /(perms|tenancy)/i.test(l) && /money/i.test(l) && /concurrency/i.test(l)
  );
  assert.ok(row, 'a vote-table row for out-of-diff findings under the full-panel exception');
  assert.match(row, /`?blocker`?[^|]*RED/);
  assert.match(row, /`?major`?\s*\/\s*`?minor`?[^|]*deferred/);
});

test('gate-conv-v2 AC-12: a category G finding that touches only docs/** is fixed inside the round and does not fail it', () => {
  const line = gate.split('\n').find((l) => l.includes('G — corrigido na rodada'));
  assert.ok(line, 'gate.md names the `G — corrigido na rodada` record');
  assert.match(line, /docs\/\*\*/);
  assert.match(line, /main agent/i);
  assert.match(line, /drift/i);
});

// ---------------------------------------------------------------------- AC-13

test('gate-conv-v2 AC-13: validator-judge.md defines LENS: preflight — one Sonnet judge, combined lenses, before stage validation, no vote', () => {
  const judge = read('.claude/agents/validator-judge.md');
  const i = judge.indexOf('LENS: preflight');
  assert.ok(i !== -1, 'LENS: preflight is defined');
  const block = judge.slice(i, i + 1500);
  assert.match(block, /sonnet/i);
  assert.match(block, /stage validation/);
  // pipeline-essencial AC-7 rewrapped the prompt: the phrase may break across lines and bold markers.
  assert.match(block, /(does\W+not|never)\W+vote|no vote/i);
  assert.match(block, /(combined|all)[^\n]*lenses|lenses[^\n]*combined/i);
  const format = judge.slice(judge.lastIndexOf('LENS: <'));
  assert.match(format.split('\n')[0], /preflight/, 'the report format lists preflight among the lenses');
});

// ---------------------------------------------------------------------- AC-16

for (const t of ['feature', 'fix', 'hotfix']) {
  test(`gate-conv-v2 AC-16: ${t}.md has ## Achados e próximos passos with its budget comment`, () => {
    const md = read(`docs/templates/${t}.md`);
    const i = md.search(/^## Achados e próximos passos\s*$/m);
    assert.ok(i !== -1, `${t}.md lacks ## Achados e próximos passos`);
    const next = md.indexOf('\n## ', i + 1);
    const body = md.slice(i, next === -1 ? undefined : next);
    assert.match(body, /<!--[^>]*\d{3,4}[^>]*-->/);
  });
}

// pipeline-exemplos-autonomia AC-36/AC-37: the budgets doubled and two more
// sections may follow; what stays pinned here is that the section is named.
test('gate-conv-v2 AC-16: CLAUDE.md and both pipeline cards name the Achados e próximos passos section', () => {
  const claude = read('CLAUDE.md').split('\n').find((l) => l.startsWith('**Every item ends in a published page'));
  assert.ok(claude);
  assert.match(claude, /Achados e próximos passos/);

  const pipeline = read('.claude/skills/_pipeline/pipeline.md');
  const row = pipeline.split('\n').find((l) => l.startsWith('| **Resumo**'));
  assert.ok(row, 'Resumo row');
  assert.match(row, /Achados e próximos passos/);
  assert.doesNotMatch(row, /só três seções/);

  // pipeline-essencial AC-7 cut docs/knowledge/pipeline.md to a short map; the page-section rule
  // now lives in the pages slice (rule inventory: "Achados ≤ 1000 caracteres ..." → stages/pages.md).
  const pages = read('.claude/skills/_pipeline/stages/pages.md');
  assert.match(pages, /^`## Achados e próximos passos`/m);
  assert.match(pages, /Achados e próximos passos\*\* \(≤ 1000, `ACHADOS_TEXT_MAX`\)/);
});

test('gate-conv-v2 AC-16: gate.md describes round premutate, round retry, arid lines and preflight', () => {
  assert.match(gate, /wf\.mjs round premutate/);
  assert.match(gate, /gate-mutate\.mjs --pending/);
  assert.match(gate, /round retry/);
  assert.match(gate, /--survivors/);
  assert.match(gate, /\barid\b/i);
  assert.match(gate, /isAridLine|logger|@Api/);
  assert.match(gate, /LENS: preflight|preflight/);
  assert.match(gate, /--no-preflight/);
  const mut = gate.split('\n').find((l) => l.startsWith('- Mutants:'));
  assert.ok(mut, 'FACTS shape carries the Mutants line');
  // pipeline-essencial AC-7 shortened the FACTS shape to its field names; the arid rule itself
  // (never counts, listed under `arid` in FACTS) is pinned on the vote table row.
  assert.match(mut, /· arid ·/);
  assert.match(mut, /reused premutate/);
  const aridRow = rows.find((l) => /\*\*arid\*\*/.test(l));
  assert.ok(aridRow, 'vote table row for surviving mutants on arid lines');
  assert.match(aridRow, /isAridLine/);
  assert.match(aridRow, /never counts: FACTS lists it under `arid`/);
});
