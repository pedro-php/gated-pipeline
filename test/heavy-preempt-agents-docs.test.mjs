// Fix heavy-queue-hotfix-priority-preempt — AC-19, the agents' side: a preempted
// heavy run exits 75 with `heavy: preempted by hotfix`, and every agent that
// runs heavy commands must read that as "run it again", not as a failure.
// Also: the protocol protects the whole `gated-heavy/` directory (tickets.json
// included), not only config.json. Protocol docs text only.
// Run: node --test .claude/hooks/heavy-preempt-agents-docs.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => {
  const abs = join(REPO, rel);
  assert.ok(existsSync(abs), `${rel} exists`);
  return readFileSync(abs, 'utf8');
};

// pipeline-essentials AC-7 cut the agent prompts: the rule is now one sentence
// ("Exit 75 with `heavy: preempted by hotfix <name>, requeued` ... run it again
// with a new tag"), and validator-depth.md takes its test-run rules from
// validator-judge.md (the pipeline-essentials rule inventory). The three parts of
// the rule must sit together, in the sentence that names exit 75.
const RERUN = /(?:run it again|run again|re-?run(?: it)?) with a new tag/i;
const NOT_FAILED = /did not fail|not (?:a )?fail|no finding/i;
const PREEMPTED = /heavy:\s+preempted by hotfix/;

function exit75Rule(agent, md) {
  const i = md.search(/exit 75/i);
  assert.ok(i !== -1, `${agent} mentions "exit 75"`);
  return md.slice(i, i + 220);
}

function assertRerunRule(agent, md) {
  const rule = exit75Rule(agent, md);
  assert.match(rule, PREEMPTED, `${agent} quotes "heavy: preempted by hotfix" next to exit 75`);
  assert.match(rule, NOT_FAILED, `${agent} says the preempted run is not a failure`);
  assert.match(rule, RERUN, `${agent} tells the agent to run the command again with a new tag`);
}

for (const agent of ['.claude/agents/implementer.md', '.claude/agents/validator-judge.md']) {
  test(`AC-19: ${agent} says a preempted heavy run (exit 75) is rerun, not a failure`, () => {
    assertRerunRule(agent, read(agent));
  });
}

test('AC-19: .claude/agents/validator-depth.md says a preempted heavy run (exit 75) is rerun, not a failure (via the judge rules it adopts)', () => {
  const depth = read('.claude/agents/validator-depth.md');
  assert.match(
    depth,
    /test runs[\s\S]{0,80}exactly the rules of `\.claude\/agents\/validator-judge\.md`/,
    'validator-depth.md adopts the test-run rules of validator-judge.md',
  );
  assertRerunRule('.claude/agents/validator-judge.md', read('.claude/agents/validator-judge.md'));
});

// A markdown bullet: a line starting with `-`/`*` plus its continuation lines,
// up to the next bullet, heading or blank line.
function bullets(md) {
  const out = [];
  let cur = null;
  for (const line of md.split('\n')) {
    if (/^\s*[-*] /.test(line)) {
      if (cur !== null) out.push(cur);
      cur = line;
    } else if (cur !== null && line.trim() !== '' && !/^#/.test(line)) cur += `\n${line}`;
    else if (cur !== null) {
      out.push(cur);
      cur = null;
    }
  }
  if (cur !== null) out.push(cur);
  return out;
}

test('AC-19: pipeline.md protects the whole gated-heavy/ directory (tickets.json included)', () => {
  const md = read('.claude/skills/_pipeline/pipeline.md');
  const hit = bullets(md).find((b) => {
    const i = b.indexOf('gated-heavy/');
    return i !== -1 && b.indexOf('tickets.json', i) !== -1;
  });
  assert.ok(hit, 'a bullet of pipeline.md names `gated-heavy/` and then `tickets.json`');
});
