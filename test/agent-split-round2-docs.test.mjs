// Feature agent-split-token-cut — gate round 2: a new tag for every test launch.
//   AC-5 / AC-12  `test-output.mjs run` cannot tell a foreground run from a
//                 background one (Claude Code gives both the same output
//                 file), so a foreground run is never marked as handed out:
//                 a reused tag can hand back an older run's result when the
//                 new launch never reached the wrapper. Every agent block that
//                 tags a launch for `wait` makes the tag new for each launch;
//                 the split-run briefs of tests.md and implementation.md tag
//                 with `<run id>-<n>`; the pipeline card says what `wait` holds.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/agent-split-round2-docs.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HOOKS } from './test-kit.mjs';

const REPO = join(HOOKS, '..', '..');
const AGENTS = join(REPO, '.claude', 'agents');
const STAGES = join(REPO, '.claude', 'skills', '_pipeline', 'stages');
const flat = (s) => s.replace(/\s*\n\s*/g, ' ');

// The blocks of a markdown text: a list item with its continuation lines, or
// a paragraph — split at blank lines and item starts.
function blocks(md) {
  const out = [];
  let cur = [];
  const flush = () => {
    if (cur.length) out.push(flat(cur.join('\n')));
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

// The agents whose own prompt tags a test launch. pipeline-essentials AC-3/AC-8
// merged the deep twins into their base agents (the roles stay, launched as
// implementer / validator-depth with model + effort), so their rules are read
// here; validator-depth takes its test-run rules from validator-judge.md.
const WAITERS = ['implementer', 'test-writer', 'validator-judge'];

test('AC-5 / AC-12: every agent block that tags a test launch makes the tag new for each launch, and says why', () => {
  for (const name of WAITERS) {
    const md = readFileSync(join(AGENTS, `${name}.md`), 'utf8');
    const tagging = blocks(md).filter((b) => b.includes('TEST_TAG=<tag>'));
    assert.ok(tagging.length > 0, `${name}.md tags its launches`);
    for (const b of tagging) assert.match(b, /new (?:tag )?(?:for|each|per) (?:each )?launch|new for each launch/, `${name}.md: a new tag for each launch — ${b.slice(0, 200)}`);
    const own = tagging.find((b) => b.includes('`-<n>`'));
    assert.ok(own, `${name}.md: the block that makes the tag, with the launch count -<n> after it`);
    assert.match(own, /(?:a tag used before|a reused tag) can (?:hand back|return) an older (?:run's )?result/, `${name}.md: why — a reused tag can hand back an older result`);
    assert.doesNotMatch(md, /no new run of that tag/, `${name}.md: exit 2 is "no run of that tag" — a new tag has no older run`);
  }
});

test('AC-5 / AC-12: validator-depth (and the depth-recheck role launched as it) runs tests by the tagging rules of validator-judge.md', () => {
  const md = readFileSync(join(AGENTS, 'validator-depth.md'), 'utf8');
  const runs = blocks(md).find((b) => b.includes('test runs'));
  assert.ok(runs, 'validator-depth.md: the block of its test runs');
  assert.ok(runs.includes('exactly the rules of `.claude/agents/validator-judge.md`'), `validator-depth.md: test runs follow validator-judge.md — ${runs}`);
  assert.ok(runs.includes('`TEST_TAG`'), 'validator-depth.md: its TEST_TAG carries its pass');
  assert.doesNotMatch(md, /no new run of that tag/, 'validator-depth.md: exit 2 is "no run of that tag"');
});

test('AC-5 / AC-11: the split-run briefs tag each launch `<run id>-<n>` and wait on that tag', () => {
  const tests = flat(readFileSync(join(STAGES, 'tests.md'), 'utf8'));
  assert.ok(tests.includes('TEST_TAG=<run id>-<n>'), 'tests.md: TEST_TAG=<run id>-<n>');
  assert.ok(tests.includes('wait --tag <run id>-<n>'), 'tests.md: wait --tag <run id>-<n>');
  assert.doesNotMatch(tests, /TEST_TAG=<run id>`/, 'tests.md: never the bare run id as the tag');
  // implementation.md splits its runs "exactly as in the `tests` slice", whose
  // brief carries the wait on the same tag.
  const impl = flat(readFileSync(join(STAGES, 'implementation.md'), 'utf8'));
  assert.ok(impl.includes('TEST_TAG=<run id>-<n>'), 'implementation.md: TEST_TAG=<run id>-<n>');
  assert.ok(impl.includes('exactly as in the `tests` slice'), 'implementation.md: runs split (and wait) exactly as in the tests slice');
  assert.doesNotMatch(impl, /TEST_TAG=<run id>`/, 'implementation.md: never the bare run id as the tag');
});

test('AC-5: the agents that wait say what wait holds — 124 waits again on the same tag, 2 is no run of that tag', () => {
  for (const name of ['implementer', 'test-writer', 'validator-judge']) {
    const md = flat(readFileSync(join(AGENTS, `${name}.md`), 'utf8'));
    assert.match(md, /124 = still running/, `${name}.md: exit 124 = still running`);
    assert.match(md, /2(?: from `wait`)? = no run of that tag/, `${name}.md: exit 2 = no run of that tag`);
  }
});
