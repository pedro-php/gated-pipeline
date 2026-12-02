// Feature pipeline-exemplos-autonomia — the agent definitions: the isolated
// implementer (AC-46), the effort pinned per agent (AC-47) and the row types
// the spec-questioner hunts for now that spec mutants are gone (AC-20).
// Run: node --test .claude/hooks/auto-agents.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const AGENTS = join(REPO, '.claude', 'agents');

// Reads an agent file; a missing file is an assertion failure, never an ENOENT.
function agent(name) {
  const abs = join(AGENTS, name);
  assert.ok(existsSync(abs), `.claude/agents/${name} exists`);
  return readFileSync(abs, 'utf8');
}

function frontmatter(md) {
  const m = md.match(/^---\n([\s\S]*?)\n---/);
  const out = {};
  for (const line of (m?.[1] ?? '').split('\n')) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (kv) out[kv[1]] = kv[2].trim();
  }
  return out;
}

// ---------------------------------------------------------------------- AC-20

test('AC-20: spec-questioner lists, among its edges, the row types every example table should have', () => {
  const md = agent('spec-questioner.md');
  const kinds = [
    ['normal case', /normal case|happy path/i],
    ['invalid input', /invalid input/i],
    ['no permission', /no permission|without permission/i],
    ['another account', /another account|other account/i],
    ['empty', /\bempty\b/i],
  ];
  for (const [name, re] of kinds) assert.match(md, re, `row type: ${name}`);
  assert.match(md, /table/i, 'the row types are about the example tables');
});

test('AC-20: spec-questioner asks whether an AC marked "No table" would fit in a table', () => {
  const md = agent('spec-questioner.md');
  const line = md.split('\n').find((l) => /No table/.test(l) && /\?/.test(l));
  assert.ok(line, 'a question that names `No table`');
  assert.match(line, /fit[^\n]*table|table[^\n]*fit/i);
});

// ---------------------------------------------------------------------- AC-46

// Whole word, case-insensitive; letters with accents are word characters too.
const FORBIDDEN = ['mutant', 'mutants', 'Stryker', 'judge', 'judges', 'gate', 'round', 'rounds'];
const wholeWord = (w) => new RegExp(`(?<![\\p{L}\\p{N}_])${w}(?![\\p{L}\\p{N}_])`, 'iu');

// Model/effort superseded by agent-split-token-cut AC-14 (user decision):
// the implementer runs on Sonnet at medium effort; implementer-deep stays Opus.
test('AC-46: implementer.md exists as a Sonnet agent at medium effort (agent-split-token-cut AC-14)', () => {
  const fm = frontmatter(agent('implementer.md'));
  assert.equal(fm.name, 'implementer');
  assert.equal(fm.model, 'sonnet');
  assert.equal(fm.effort, 'medium');
});

test('AC-46: the implementer is handed the spec extract, the tests and the conventions', () => {
  const md = agent('implementer.md');
  assert.match(md, /spec-extract|spec extract/i, 'the spec extract');
  assert.match(md, /\btests?\b/i, 'the tests');
  assert.match(md, /conventions/i, 'the conventions');
});

test('AC-46: the implementer text never names the evaluator — no mutant, Stryker, judge, gate or round, as whole words in any case', () => {
  // The matcher first: it sees every forbidden word in any case, and only whole words.
  for (const w of FORBIDDEN) {
    assert.ok(wholeWord(w).test(`before ${w.toUpperCase()}, after`), w);
    assert.ok(wholeWord(w).test(`(${w})`), w);
  }
  for (const clean of ['gateway', 'investigate', 'around', 'surrounding', 'mutation', 'judgement', 'roundabout']) {
    assert.deepEqual(
      FORBIDDEN.filter((w) => wholeWord(w).test(clean)),
      [],
      clean,
    );
  }
  const md = agent('implementer.md');
  const found = FORBIDDEN.filter((w) => wholeWord(w).test(md));
  assert.deepEqual(found, [], `forbidden words in implementer.md: ${found.join(', ')}`);
});

test('AC-46: for a fix, the implementer is told to reconsider the design instead of patching only the finding', () => {
  const md = agent('implementer.md');
  assert.match(md, /(reconsider|rethink|revisit)[^\n]*design/i);
  assert.match(md, /(instead of|rather than|not just)[^\n]*patch/i);
});

// ---------------------------------------------------------------------- AC-47

const agentFiles = () => readdirSync(AGENTS).filter((f) => f.endsWith('.md'));

test('AC-47: every agent declares effort, none uses max, and a Sonnet agent runs at medium or high', () => {
  const files = agentFiles();
  for (const must of ['implementer.md', 'validator-depth.md', 'validator-judge.md']) {
    assert.ok(files.includes(must), `.claude/agents/${must} exists`);
  }
  for (const f of files) {
    const fm = frontmatter(readFileSync(join(AGENTS, f), 'utf8'));
    assert.ok(fm.effort, `${f} declares effort`);
    assert.match(fm.effort, /^(low|medium|high|xhigh)$/, `${f}: effort ${fm.effort}`);
    assert.notEqual(fm.effort, 'max', `${f} must not run at max`);
    if (fm.model === 'sonnet') assert.match(fm.effort, /^(medium|high)$/, `${f}: a Sonnet agent at ${fm.effort}`);
  }
});

test('AC-47: validator-judge is Sonnet at high effort — the routed lenses and the preflight', () => {
  const md = agent('validator-judge.md');
  const fm = frontmatter(md);
  assert.equal(fm.model, 'sonnet');
  assert.equal(fm.effort, 'high');
  assert.match(md, /preflight/);
});

test('AC-47: validator-depth is Opus at xhigh effort — depth, spec-blind and the refute pass', () => {
  const md = agent('validator-depth.md');
  const fm = frontmatter(md);
  assert.equal(fm.name, 'validator-depth');
  assert.equal(fm.model, 'opus');
  assert.equal(fm.effort, 'xhigh');
  assert.match(md, /depth/);
  assert.match(md, /spec-blind/);
  assert.match(md, /refut/i);
});
