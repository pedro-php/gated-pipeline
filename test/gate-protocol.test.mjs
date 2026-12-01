// Fix: gate-rodadas-convergencia — the gate protocol text the agents follow.
// These files ARE the gate's program: a rule missing here is a rule nobody runs.
// Run: node --test .claude/hooks/gate-protocol.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SLICE_IDS, sliceText, protocolText } from './protocol-slices.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(REPO, rel), 'utf8');

// Feature pipeline-pl-1-33: the protocol is split (pipeline.md core + gate.md)
// and the mechanic is a script whose checklist lives in gate.md.
// token-diet AC-9: that text moved word for word into the protocol slices.
// `pipeline` (was pipeline.md + gate.md) reads the whole protocol; `mechanic`
// (was the script + gate.md) reads the script + the slices holding the old gate.md text.
const isGateSlice = (id) =>
  id === 'validation' || id.startsWith('validation-') || id.startsWith('mechanic-') ||
  id === 'hotfix-gate' || id === 'history' || id === 'implementation';
const gateText = SLICE_IDS.filter(isGateSlice).map((id) => sliceText(REPO, id)).join('\n');
const pipeline = protocolText(REPO);
const mechanic = read('.claude/hooks/gate-mechanic.mjs') + gateText;
const judge = read('.claude/agents/validator-judge.md');
const claude = read('CLAUDE.md');
const proof = read('.claude/hooks/backwards-proof.mjs');

// --- fix tsc-spec-drift -------------------------------------------------------

// ts-jest transpiles without type checking and `nest build` excludes specs, so
// only an explicit tsc over the full tsconfig sees a spec that stopped typing.
test('tsc-spec-drift AC-5: the mechanic typechecks the server when it changed', () => {
  // pipeline-essencial AC-7: the cut text wraps the command across a line.
  assert.match(mechanic, /npm --prefix server run\s+typecheck` when `server` changed/);
});

// --- fix gate-m7 -------------------------------------------------------------
// gate-minors round 2: the mechanic ran `wf.mjs round start` on its own (the
// identical-photograph guard refused it). Opening rounds is the main agent's job.
// pipeline-pl-1-33 AC-19: the mechanic is a script now; it must still never
// open a round or move a stage — that stays the main agent's job.
test('gate-m7 AC-5: the mechanic never opens a round or writes pipeline state', () => {
  const script = read('.claude/hooks/gate-mechanic.mjs');
  assert.doesNotMatch(script, /['"]round['"],\s*['"]start['"]|round start['"]/);
  assert.doesNotMatch(script, /writeState\(/);
});

// --- fix gate-minors ---------------------------------------------------------

test("gate-minors AC-5: backwards-proof breaks the lexer's cross-line state, not the whole lexer", () => {
  assert.match(proof, /name: 'template state ends at the line/);
  assert.match(proof, /name: 'block comment ends at the line/);
});

// pipeline-exemplos-autonomia AC-29/AC-30: a justified weakening no longer
// waits for the user (`wf.mjs await` exists only in specs).
test('gate-minors AC-7: CLAUDE.md states the refute rule for justified survivors', () => {
  assert.match(claude, /justified survivor passes only if the refute judge/);
});

test('gate-rodadas AC-12: pipeline.md runs rounds through wf and scopes rounds ≥2 to the fix diff', () => {
  assert.match(pipeline, /wf\.mjs round start/);
  assert.match(pipeline, /SCOPE: fix-diff/);
  assert.match(pipeline, /gate-diff\.mjs lines/);
  // The risk exception that sends a round ≥2 back to a full review.
  assert.match(pipeline, /schema\/migration[^\n]*concorr|concurrency[^\n]*schema\/migration|schema\/migration, concurrency/);
});

// pipeline-pl-1-33 AC-22 (user decision): the panel is routed Sonnet lenses
// plus two Opus passes with different inputs on the full tier.
test('gate-rodadas AC-12: the protocol names the routed Sonnet lenses and the two Opus passes', () => {
  // pipeline-essencial AC-7: the judges slice wraps "(sonnet) for" and the lens list.
  assert.match(pipeline, /"validator-judge"` \(sonnet\) for\s+`tenancy-perms`/);
  assert.match(pipeline, /depth[^\n]*spec-blind[^\n]*opus|opus[^\n]*depth[^\n]*spec-blind/i);
  assert.match(pipeline, /same prompt[^\n]*(correlat|repeat)/i);
});

test('gate-rodadas AC-12: pipeline.md requires Repro, a mandatory refute and a RED test to confirm', () => {
  assert.match(pipeline, /Repro:/);
  assert.match(pipeline, /refute[^\n]*mandatory|mandatory[^\n]*refute/i);
  assert.match(pipeline, /RED/);
  assert.match(pipeline, /did not reproduce|não reproduziu/i);
});

// pipeline-exemplos-autonomia AC-48: every fix below the cap goes to the
// `implementer` agent; `main` and `fresh-subagent` are gone.
test('gate-rodadas AC-12 · AC-48: the protocol hands every fix to the implementer agent and never extends the cap', () => {
  assert.match(pipeline, /fixerIfFail/);
  const line = pipeline.split('\n').find((l) => /fixerIfFail/.test(l) && /implementer/.test(l));
  assert.ok(line, 'a fixerIfFail line that names the implementer');
  assert.doesNotMatch(pipeline, /fresh-subagent/);
  assert.doesNotMatch(pipeline, /fixerIfFail[^\n]*[`"']main[`"']/);
  assert.match(pipeline, /no extension|never extend|cannot be extended/i);
  assert.doesNotMatch(pipeline, /spec problem|problema de spec/i);
});

test('gate-rodadas AC-12: pipeline.md carries the A–G finding categories', () => {
  for (const c of ['A', 'B', 'C', 'D', 'E', 'F', 'G']) {
    assert.match(pipeline, new RegExp(`\\|\\s*\\*\\*${c}\\*\\*\\s*\\|`), `category ${c}`);
  }
});

test('gate-rodadas AC-13: the mechanic runs weakened-test and mutation checks from round 2', () => {
  assert.match(mechanic, /gate-diff\.mjs weakened/);
  assert.match(mechanic, /gate-mutate\.mjs/);
  assert.match(mechanic, /Weakened tests:/);
  assert.match(mechanic, /Mutants:/);
});

// Gate round 1 (adversarial, survived refute): a justification is an excuse the
// gate accepts without looking; it must be visible and never self-granted.
test('gate-rodadas AC-13: FACTS shows every justified weakened test and mutant', () => {
  const weak = mechanic.split('\n').find((l) => l.startsWith('- Weakened tests:'));
  const mut = mechanic.split('\n').find((l) => l.startsWith('- Mutants:'));
  assert.match(weak, /justified <path — kind — line — doc line>/);
  assert.match(mut, /justified <…> \(mark "new this round"\)/);
  // pipeline-essencial AC-7: the FACTS template line was shortened; the
  // mechanic-integrity slice now spells what each justified mutant shows.
  assert.match(mechanic, /every `justified` one with `mutator → replacement` and `justification`/);
});

test('gate-adiados AC-10: gate-mutate runs last and alone; new justifications are flagged', () => {
  const step8 = mechanic.slice(mechanic.indexOf('8. **Mutation**'));
  assert.match(step8.slice(0, 1200), /last and alone/);
  const weak = mechanic.split('\n').find((l) => l.startsWith('- Weakened tests:'));
  const mut = mechanic.split('\n').find((l) => l.startsWith('- Mutants:'));
  assert.match(weak, /new this round/);
  assert.match(mut, /new this round/);
});

// Gate round 1 (adversarial + contract, survived refute): an earlier approval
// excused later weakenings of the same file, a self-granted "equivalent mutant"
// reached no rule, and only the fresh subagent was barred from justifying.
test('gate-adiados AC-10: a new equivalent mutant gets a refute', () => {
  // pipeline-essencial AC-7: the vote table now covers new and earlier entries in one row.
  assert.match(pipeline, /Any `justified` survivor \(a `## Mutantes equivalentes` entry, new or earlier\)[^\n]*refute batch/);
});

// Gate round 2 (adversarial, survived refute): an equivalence entry keyed by
// path:line from an earlier round excused a different mutant on that line.
test('gate-adiados AC-10: every justified survivor gets a refute, and FACTS shows its mutator', () => {
  assert.match(pipeline, /Any `justified` survivor[^\n]*refute/);
  // pipeline-essencial AC-7: the FACTS template line was shortened; the rule
  // (show the mutator, since an entry is keyed by path:line only) lives in the
  // mechanic-integrity slice, and the vote batches it with that mutator.
  assert.match(mechanic, /every `justified` one with `mutator → replacement`[^]{0,120}keyed\s+by `path:line` only, so the mutator shows/);
  assert.match(pipeline, /Any `justified` survivor[^\n]*with the `mutator → replacement` FACTS shows/);
});

test('gate-adiados AC-10: the mechanic lints server with lint:ci and quotes errors[].reason', () => {
  assert.match(mechanic, /never plain `lint`/);
  assert.match(mechanic, /errors\[\]\.reason/);
});

test('gate-rodadas AC-13: judges accept SCOPE: fix-diff and must give a Repro for blocker/major', () => {
  assert.match(judge, /SCOPE: fix-diff/);
  const format = judge.slice(judge.lastIndexOf('```\nLENS:'));
  assert.match(format, /Repro:/);
  assert.match(judge, /without `Repro:`|no `Repro:`/i);
});

test('gate-rodadas AC-14: CLAUDE.md drops the spec-problem claim and the manual reversal ritual', () => {
  assert.doesNotMatch(claude, /spec problem|problema de spec/i);
  assert.match(claude, /gate-mutate/);
});

test('gate-rodadas AC-14: both doc templates record rounds with lens and category', () => {
  for (const rel of ['docs/templates/feature.md', 'docs/templates/fix.md']) {
    const t = read(rel);
    assert.match(t, /Rodadas do portão/, rel);
    assert.match(t, /\|\s*rodada\s*\|\s*achado\s*\|\s*lente\s*\|\s*categoria\s*\|\s*teste RED\s*\|\s*resultado\s*\|/i, rel);
    assert.match(t, /^## Testes alterados entre rodadas$/m, rel);
    assert.match(t, /^## Mutantes equivalentes$/m, rel);
  }
});
