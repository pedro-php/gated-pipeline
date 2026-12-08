// Feature pipeline-pl-1-33 — the protocol text, agents, skills, templates and
// docs the new pipeline is made of. These files ARE the pipeline's program.
// Run: node --test .claude/hooks/pl-docs.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { protocolText } from './protocol-slices.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(REPO, rel), 'utf8');

// The protocol's rule text (token-diet AC-9: pipeline.md and gate.md were
// moved word for word into the slices of protocol-slices.mjs).
const protocol = () => protocolText(REPO);
const gate = protocol;
const judge = () => read('.claude/agents/validator-judge.md');

function frontmatter(md) {
  const m = md.match(/^---\n([\s\S]*?)\n---/);
  const out = {};
  for (const line of (m?.[1] ?? '').split('\n')) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (kv) out[kv[1]] = kv[2].trim();
  }
  return out;
}

// --- specs ---------------------------------------------------------------------

test('AC-3: specs are written by Opus at high effort (spec-writer agent)', () => {
  const fm = frontmatter(read('.claude/agents/spec-writer.md'));
  assert.equal(fm.model, 'opus');
  assert.equal(fm.effort, 'high');
  assert.match(protocol(), /spec-writer/);
});

test('AC-6: spec-questioner is a Sonnet agent with the three checklists', () => {
  const md = read('.claude/agents/spec-questioner.md');
  assert.equal(frontmatter(md).model, 'sonnet');
  for (const lens of ['edge', 'testab', 'tenan']) assert.match(md, new RegExp(lens, 'i'), lens);
  assert.match(protocol(), /spec-questioner/);
  assert.match(protocol(), /Sample questions/);
});

test('AC-4 AC-5 AC-18: templates carry Interface, Failure per AC, a Log hint and the samples section', () => {
  for (const t of ['feature', 'fix']) {
    const md = read(`docs/templates/${t}.md`);
    assert.match(md, /^## Interface$/m, t);
    assert.match(md, /- new: `/, t);
    assert.match(md, /- existing: `/, t);
    assert.match(md, /\*\*AC-1\*\*[^\n]*\*\*Failure:\*\*/, t);
    assert.match(md, /\*\*Log:\*\*/, t);
    assert.match(md, /^## Sample questions$/m, t);
  }
});

// --- tests -----------------------------------------------------------------------

test('AC-7: test-writer is a Sonnet agent that sees only the spec and the Interface', () => {
  const md = read('.claude/agents/test-writer.md');
  // Model moved Opus -> Sonnet by agent-split-token-cut AC-14 (user decision).
  assert.equal(frontmatter(md).model, 'sonnet');
  assert.match(md, /spec-extract/);
  assert.match(md, /never[^\n]*implementation/i);
  assert.match(protocol(), /test-writer/);
});

// --- implementation ------------------------------------------------------------

test('AC-16: test-owner never receives the implementation', () => {
  const md = read('.claude/agents/test-owner.md');
  assert.match(md, /never[^\n]*implementation/i);
  assert.match(protocol(), /test-owner/);
});

// --- validation ----------------------------------------------------------------

test('AC-21: judges may run code in a read-only sandbox and deliver findings as failing tests', () => {
  const md = judge();
  assert.match(md, /LOG_LEVEL=debug/);
  assert.match(md, /scratch/i);
  assert.match(md, /failing test/i);
  assert.doesNotMatch(md, /never\*\* run `npm run lint\|build\|test`/);
});

// pipeline-examples-autonomy AC-47: validator-judge keeps the routed lenses;
// depth and spec-blind moved to validator-depth (pinned in auto-agents.test.mjs).
test('AC-22: the judge carries the routed lenses as short checklists', () => {
  const md = judge();
  for (const l of ['tenancy-perms', 'concurrency', 'input-validation', 'contract']) {
    assert.match(md, new RegExp(`### LENS: ${l}`), l);
  }
  assert.match(gate(), /gate-stats\.mjs/);
});

test('AC-18 AC-21: judges read decision logs as hints, never as proof', () => {
  assert.match(judge(), /log[^\n]*hint[^\n]*proof|proof[^\n]*log/i);
});

test('AC-23: refuter writes a repro; unproven risks have their own section', () => {
  assert.match(gate(), /refut[^\n]*failing test/i);
  for (const t of ['feature', 'fix']) assert.match(read(`docs/templates/${t}.md`), /^## Unproven risks$/m, t);
});

test('AC-24: every pipeline agent pins effort and opens its output with MODEL:', () => {
  const agents = readdirSync(join(REPO, '.claude/agents')).filter((f) => f.endsWith('.md'));
  assert.ok(agents.length >= 6);
  for (const a of agents) {
    const md = read(`.claude/agents/${a}`);
    const fm = frontmatter(md);
    assert.match(fm.model ?? '', /^(opus|sonnet|haiku|inherit)$/, a);
    assert.match(fm.effort ?? '', /^(low|medium|high|xhigh|max)$/, a);
    // origin-tracer answers one `## Origin` line that `gated origin write` takes whole: no MODEL: line.
    if (a !== 'origin-tracer.md') assert.match(md, /MODEL: <id>/, a);
  }
  assert.match(gate(), /wf\.mjs model/);
});

test('AC-25: round 3 is mechanic-only', () => {
  assert.match(gate(), /round 3[^\n]*(mechanic|script)[^\n]*only|judges: "none"/i);
});

test('AC-33: judges receive spec-extract output', () => {
  assert.match(gate(), /spec-extract\.mjs/);
});

// --- merge ---------------------------------------------------------------------

test('AC-1: the hotfix skill asks incident or small and fixes majors in small', () => {
  const md = read('.claude/skills/hotfix/SKILL.md');
  assert.match(md, /incident/);
  assert.match(md, /small/);
  assert.match(md, /--force-lane/);
  assert.doesNotMatch(md, /Fit check \(advisory/);
});
