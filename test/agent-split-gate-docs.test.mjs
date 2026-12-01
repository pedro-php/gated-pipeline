// Feature agent-split-token-cut — gate findings on the agent and stage texts.
// (pipeline-essencial AC-1/AC-3: the deep implementer and the depth recheck are
// launched as `implementer`/`validator-depth` with model + effort, so they have
// no file of their own; AC-7: `validator-depth.md` takes its test-run rules from
// `validator-judge.md`, and `implementation.md` points to the `tests` slice for
// the split brief.)
//   AC-12 / AC-5  every agent text that tells to block on `test-output.mjs
//                 wait` (implementer, test-writer and the validators)
//                 launches with `TEST_TAG=<tag>` and waits with
//                 `--tag <tag>` — never a bare `wait`, which takes the newest
//                 run of the worktree, a parallel agent's — and sets the Bash
//                 tool `timeout: 178000` (the default 120 s kills a 170 s wait).
//                 `test-output.mjs wait-agent <arquivo>` is another subcommand,
//                 with no `--tag`: it does not count as a `wait` here
//   AC-8 / AC-11  the split-run brief of tests.md and implementation.md leaves
//                 out the `--ac`/`--rules` flag of an empty list (a flag with
//                 no ids exits 1)
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/agent-split-gate-docs.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { HOOKS } from './test-kit.mjs';
import { parseArgs } from './spec-extract.mjs';

const REPO = join(HOOKS, '..', '..');
const AGENTS = join(REPO, '.claude', 'agents');
const STAGES = join(REPO, '.claude', 'skills', '_pipeline', 'stages');

// The blocks of a markdown text: a list item (`- `, `1. `) with its
// continuation lines, or a paragraph — split at blank lines and item starts.
function blocks(md) {
  const out = [];
  let cur = [];
  const flush = () => {
    if (cur.length) out.push(cur.join('\n'));
    cur = [];
  };
  for (const line of md.split('\n')) {
    if (line.trim() === '') flush();
    else {
      if (/^\s*(?:[-*]|\d+\.) /.test(line)) flush();
      cur.push(line);
    }
  }
  flush();
  return out;
}

const WAITERS = ['implementer', 'test-writer', 'validator-judge'];
const flatOf = (b) => b.replace(/\s*\n\s*/g, ' ');

// validator-depth.md holds no wait block of its own: it takes the test-run rules
// of validator-judge.md and keeps its own TEST_TAG per pass.
function assertDepthDefersTestRuns() {
  const md = readFileSync(join(AGENTS, 'validator-depth.md'), 'utf8');
  const b = blocks(md).map(flatOf).find((x) => /test runs/.test(x) && x.includes('.claude/agents/validator-judge.md'));
  assert.ok(b, 'validator-depth.md: test runs follow exactly the rules of validator-judge.md');
  assert.match(b, /exactly the rules of `\.claude\/agents\/validator-judge\.md`/, 'validator-depth.md: exactly those rules');
  assert.match(b, /your `TEST_TAG` carries your pass/, 'validator-depth.md: its tag is its own (carries its pass)');
}

test('AC-12 / AC-5: every agent block that blocks on test-output.mjs wait tags the launch (TEST_TAG=<tag>), waits with --tag <tag> and sets the Bash timeout: 178000', () => {
  const files = readdirSync(AGENTS).filter((f) => f.endsWith('.md'));
  const seen = new Set();
  for (const f of files) {
    const md = readFileSync(join(AGENTS, f), 'utf8');
    for (const b of blocks(md).filter((x) => /test-output\.mjs wait(?!-)/.test(x))) {
      seen.add(f.slice(0, -3));
      const flat = b.replace(/\s*\n\s*/g, ' ');
      const waits = [...flat.matchAll(/test-output\.mjs wait(?!-)(.{0,8})/g)].map((m) => m[1]);
      for (const rest of waits) assert.match(rest, /^ --tag </, `${f}: \`test-output.mjs wait\` always with --tag: …wait${rest}`);
      assert.ok(flat.includes('TEST_TAG=<tag>'), `${f}: the block tags the launch with TEST_TAG=<tag>: ${flat.slice(0, 160)}`);
      assert.ok(flat.includes('timeout: 178000'), `${f}: the block sets the Bash tool timeout: 178000: ${flat.slice(0, 160)}`);
    }
  }
  for (const name of WAITERS) assert.ok(seen.has(name), `${name}.md tells to block on test-output.mjs wait`);
  assertDepthDefersTestRuns();
});

test('AC-12: the tag of an agent with no run id is its own — the texts say so, as parallel agents share the worktree', () => {
  for (const name of WAITERS) {
    const md = readFileSync(join(AGENTS, `${name}.md`), 'utf8');
    const b = blocks(md).map(flatOf).find((x) => x.includes('TEST_TAG=<tag>') && /random letters/.test(x));
    assert.ok(b, `${name}.md: a tag of your own (your name or lens plus random letters)`);
    assert.match(b, /other (agents|judges) run tests (in this worktree|here) too/, `${name}.md: why — other agents run tests here at the same time`);
  }
  assertDepthDefersTestRuns();
});

test('AC-8 / AC-11: the brief of a split run leaves out the --ac/--rules flag of an empty list (a flag with no ids exits 1)', () => {
  {
    const file = 'tests.md';
    const md = readFileSync(join(STAGES, file), 'utf8');
    const b = blocks(md).find((x) => x.includes('spec-extract.mjs <doc> --ac <acs> --rules <rules>'));
    assert.ok(b, `${file}: the split brief names spec-extract.mjs <doc> --ac <acs> --rules <rules>`);
    const flat = flatOf(b);
    assert.ok(flat.includes('wf.mjs lots test-writer'), `${file}: the same item records the plan (wf.mjs lots test-writer)`);
    assert.match(flat, /flag (of an empty list|whose list is empty)/, `${file}: the flag of an empty list is left out`);
    assert.match(flat, /`acs: \[\]` or `rules: \[\]`/, `${file}: names both empty lists`);
    assert.match(flat, /exits 1/, `${file}: says why — the flag with no ids exits 1`);
  }
  {
    // implementation.md splits "exactly as in the `tests` slice" (pinned above) and restates the rule short.
    const file = 'implementation.md';
    const md = readFileSync(join(STAGES, file), 'utf8');
    const b = blocks(md).map(flatOf).find((x) => /flag (of an empty list|whose list is empty)/.test(x));
    assert.ok(b, `${file}: the split brief leaves out the flag of an empty list`);
    assert.match(b, /exactly as in the `tests` slice/, `${file}: the split follows the tests slice`);
    assert.ok(b.includes('wf.mjs lots implementer'), `${file}: the same item records the plan (wf.mjs lots implementer)`);
  }
  // What the text warns about: a flag with no ids is the usage error; one list alone is a slice.
  assert.ok(parseArgs(['doc.md', '--ac', 'AC-1', '--rules']).error, '--rules with no ids is refused');
  assert.ok(parseArgs(['doc.md', '--ac', '--rules', 'R-1']).error, '--ac with no ids is refused');
  assert.deepEqual(parseArgs(['doc.md', '--rules', 'R-1']), { file: 'doc.md', acs: null, rules: ['R-1'] });
  assert.deepEqual(parseArgs(['doc.md', '--ac', 'AC-2']), { file: 'doc.md', acs: ['AC-2'], rules: null });
});
