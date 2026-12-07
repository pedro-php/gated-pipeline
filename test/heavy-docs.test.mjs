// Fix heavy-step-queue — the protocol (gate.md)
// must say what the queue now does.
// Run: node --test .claude/hooks/heavy-docs.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { protocolText } from './protocol-slices.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
// The gate's rule text moved word for word from gate.md into the protocol
// slices (token-diet AC-9): read it from there.
const gate = protocolText(REPO);
const paragraphs = gate.split(/\n\s*\n/);
const para = (...res) => paragraphs.find((p) => res.every((re) => re.test(p)));

// --------------------------------------------------------------------- AC-47

// pipeline-examples-autonomy AC-32: `wf.mjs await` only exists in specs, so the
// way out of a queue wait past the ceiling is `wf.mjs bail`.
test('AC-47 · AC-32: gate.md — the main agent launches the mechanic and round premutate with run_in_background: true, works meanwhile, is woken on exit; past the wait ceiling → wf.mjs bail, never wf.mjs await', () => {
  assert.doesNotMatch(gate, /runs in the \*\*foreground\*\*, never in the background/);
  const bg = para(/run_in_background: true/, /gate-mechanic\.mjs/);
  assert.ok(bg, 'a paragraph tells the main agent to run gate-mechanic.mjs with run_in_background: true');
  assert.ok(para(/run_in_background: true/, /wf\.mjs round premutate/), 'round premutate runs in the background too');
  assert.match(bg, /independent/i);
  assert.match(bg, /(woken|wakes|re-?awake|notif)/i);
  const ceiling = para(/wf\.mjs bail/, /(queue|waiting|heavy queue)/i);
  assert.ok(ceiling, 'a queue wait past the ceiling → wf.mjs bail');
  assert.equal(para(/wf\.mjs await/, /(2 ?h\b|2 hours|two hours)/i), undefined, 'the "2 h → wf.mjs await" paragraph is gone');
  assert.doesNotMatch(ceiling, /\b2 ?h\b|2 hours|two hours/i, 'the 2 h ceiling is gone');
  // What stays: the mechanic runs Stryker (gate-mutate) as its own last step, alone, after every
  // other command has exited. pipeline-essentials AC-7 cut the "waits for its exit" sentence; the
  // inventory keeps the rule as "gate-mutate runs last and alone" in mechanic-integrity.md.
  const mutation = para(/gate-mutate\.mjs/, /\*\*last and alone\*\*/);
  assert.ok(mutation, 'the Mutation step of the mechanic runs gate-mutate last and alone');
  assert.match(mutation, /after every[\s\S]*?command has\s+exited/);
  const mut = gate.split('\n').find((l) => l.startsWith('- Mutants:'));
  assert.ok(mut, 'FACTS shape carries the Mutants line');
  // pipeline-essentials AC-7 shortened the FACTS shape; the inventory keeps "RuntimeError never
  // counts as killed" in mechanic-integrity.md, where the reported survivor carries the reason.
  const runtime = para(/`RuntimeError` never counts as killed/);
  assert.ok(runtime, 'a RuntimeError mutant never counts as killed');
  assert.match(runtime, /`RuntimeError` never counts as killed and shows `worker killed by memory\/runtime\s+error`/);
});

// --------------------------------------------------------------------- AC-48

test('AC-48: gate.md — a subagent running a heavy step launches it in the background and polls its output until it exits, never ending its turn while it runs', () => {
  const p = para(/subagent/i, /background/i, /poll/i);
  assert.ok(p, 'a paragraph for subagents (fresh fixer, preflight) that run heavy steps');
  assert.match(p, /(fixer|preflight)/i);
  assert.match(p, /(until|till)[^.]*exit/i);
  assert.match(p, /(never|not|without)[^.]*(end|ending|finish)[^.]*turn/i);
});

// --------------------------------------------------------------------- AC-49

test('AC-49: gate.md — heavy-slot.mjs status to see the queue, heavy-slot.mjs run -- <command> for an ad-hoc test, and a waiting step is never killed to unblock it', () => {
  // pipeline-essentials AC-7 shortened the sentence: the queue paragraph names the script by its
  // full path once (`.claude/hooks/heavy-slot.mjs`) and then `heavy-slot.mjs status`.
  const p = para(/\.claude\/hooks\/heavy-slot\.mjs/, /heavy-slot\.mjs status/) ?? '';
  assert.match(p, /heavy-slot\.mjs status`? shows the queue/);
  assert.match(gate, /node\s+\.claude\/hooks\/heavy-slot\.mjs run -- /);
  const never = para(/never[^.]*kill|kill[^.]*never/i, /(queue|waiting|wait)/i);
  assert.ok(never, `a step waiting in the queue is never killed: ${p.slice(0, 200)}`);
});
