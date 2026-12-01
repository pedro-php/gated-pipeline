// Fix heavy-step-queue — the protocol (gate.md) and the knowledge card
// (docs/knowledge/pipeline.md + index.md) must say what the queue now does.
// Run: node --test .claude/hooks/heavy-docs.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { protocolText } from './protocol-slices.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(REPO, rel), 'utf8');
// The gate's rule text moved word for word from gate.md into the protocol
// slices (token-diet AC-9): read it from there.
const gate = protocolText(REPO);
const paragraphs = gate.split(/\n\s*\n/);
const para = (...res) => paragraphs.find((p) => res.every((re) => re.test(p)));

// The pipeline.md section headed "Fila de passos pesados", up to the next
// heading of the same or a higher level.
function section(md, title) {
  const lines = md.split('\n');
  const i = lines.findIndex((l) => /^#{2,4} /.test(l) && l.toLowerCase().includes(title.toLowerCase()));
  if (i === -1) return null;
  const level = lines[i].match(/^#+/)[0].length;
  let j = i + 1;
  while (j < lines.length && !(lines[j].match(/^#+ /) && lines[j].match(/^#+/)[0].length <= level)) j++;
  return lines.slice(i, j).join('\n');
}

// --------------------------------------------------------------------- AC-47

// pipeline-exemplos-autonomia AC-32: `wf.mjs await` only exists in specs, so the
// way out of a queue wait past the ceiling is `wf.mjs bail`.
test('AC-47 · AC-32: gate.md — the main agent launches the mechanic and round premutate with run_in_background: true, works meanwhile, is woken on exit; past the wait ceiling → wf.mjs bail, never wf.mjs await', () => {
  assert.doesNotMatch(gate, /runs in the \*\*foreground\*\*, never in the background/);
  const bg = para(/run_in_background: true/, /gate-mechanic\.mjs/);
  assert.ok(bg, 'a paragraph tells the main agent to run gate-mechanic.mjs with run_in_background: true');
  assert.ok(para(/run_in_background: true/, /wf\.mjs round premutate/), 'round premutate runs in the background too');
  assert.match(bg, /independent/i);
  assert.match(bg, /(woken|wakes|re-?awake|notif)/i);
  const ceiling = para(/wf\.mjs bail/, /(queue|waiting|fila pesada)/i);
  assert.ok(ceiling, 'a queue wait past the ceiling → wf.mjs bail');
  assert.equal(para(/wf\.mjs await/, /(2 ?h\b|2 hours|two hours)/i), undefined, 'the "2 h → wf.mjs await" paragraph is gone');
  assert.doesNotMatch(ceiling, /\b2 ?h\b|2 hours|two hours/i, 'the 2 h ceiling is gone');
  // What stays: the mechanic runs Stryker (gate-mutate) as its own last step, alone, after every
  // other command has exited. pipeline-essencial AC-7 cut the "waits for its exit" sentence; the
  // inventory keeps the rule as "gate-mutate roda por último e sozinho" in mechanic-integrity.md.
  const mutation = para(/gate-mutate\.mjs/, /\*\*last and alone\*\*/);
  assert.ok(mutation, 'the Mutation step of the mechanic runs gate-mutate last and alone');
  assert.match(mutation, /after every[\s\S]*?command has\s+exited/);
  const mut = gate.split('\n').find((l) => l.startsWith('- Mutants:'));
  assert.ok(mut, 'FACTS shape carries the Mutants line');
  // pipeline-essencial AC-7 shortened the FACTS shape; the inventory keeps "RuntimeError nunca
  // conta como morto" in mechanic-integrity.md, where the reported survivor carries the reason.
  const runtime = para(/`RuntimeError` never counts as killed/);
  assert.ok(runtime, 'a RuntimeError mutant never counts as killed');
  assert.match(runtime, /`RuntimeError` never counts as killed and shows `worker morto por memória\/erro de\s+runtime`/);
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
  // pipeline-essencial AC-7 shortened the sentence: the queue paragraph names the script by its
  // full path once (`.claude/hooks/heavy-slot.mjs`) and then `heavy-slot.mjs status`.
  const p = para(/\.claude\/hooks\/heavy-slot\.mjs/, /heavy-slot\.mjs status/) ?? '';
  assert.match(p, /heavy-slot\.mjs status`? shows the queue/);
  assert.match(gate, /node\s+\.claude\/hooks\/heavy-slot\.mjs run -- /);
  const never = para(/never[^.]*kill|kill[^.]*never/i, /(queue|waiting|wait)/i);
  assert.ok(never, `a step waiting in the queue is never killed: ${p.slice(0, 200)}`);
});

// --------------------------------------------------------------------- AC-50

// pipeline-essencial AC-7 cut the card to <= 2,000 words ("vira card curto pt-BR com Mermaid;
// histórico apagado — o git guarda"): the queue internals (git-common-dir, liveness, reentrancy,
// HEAVY_SLOT_ID, 10G/13G, umask, the systemd-oomd subsection) left the card and stay in the history
// of docs/fixes/2026-09-28-heavy-step-queue.md. The card section keeps what an agent needs; the
// slot limit and FIFO live in the protocol (validation-mechanic slice, "The queue").
test('AC-50: pipeline.md has "Fila de passos pesados" — per-machine queue in heavy-slot.mjs, hotfix first, config only by the user, oom_score_adj, status/run, never kill another worktree\'s step; card has Mermaid; slot limit 2 and FIFO in the protocol; index.md links it', () => {
  const card = read('docs/knowledge/pipeline.md');
  const s = section(card, 'Fila de passos pesados');
  assert.ok(s, 'section "Fila de passos pesados"');
  for (const re of [
    /m[áa]quina/i,
    /\.claude\/hooks\/heavy-slot\.mjs/,
    /\/hotfix/,
    /heavy-slot\.mjs config/,
    /s[óo] o usu[áa]rio/i,
    /oom_score_adj/,
    /heavy-slot\.mjs status/,
    /heavy-slot\.mjs run --/,
    /nunca mate[^.]*worktree/i,
  ]) {
    assert.match(s, re);
  }
  assert.match(card, /```mermaid/);
  const queue = para(/\.claude\/hooks\/heavy-slot\.mjs/, /heavy-slot\.mjs status/) ?? '';
  assert.match(queue, /Slots \(2 by default\)/);
  assert.match(queue, /FIFO/);

  const index = read('docs/knowledge/index.md');
  const row = index.split('\n').find((l) => /fila de passos pesados/i.test(l));
  assert.ok(row, 'index.md has a line for the heavy-step queue');
  assert.match(row, /pipeline\.md/);
});

// --------------------------------------------------------------------- AC-51

test('AC-51: the section recommends CLAUDE_CODE_DISABLE_BG_SHELL_PRESSURE_REAP=1, why (reaper of 28/09, instrumented tree, scope + oom_score_adj now), and that it only counts at session start', () => {
  const s = section(read('docs/knowledge/pipeline.md'), 'Fila de passos pesados') ?? '';
  assert.match(s, /CLAUDE_CODE_DISABLE_BG_SHELL_PRESSURE_REAP=1/);
  const i = s.indexOf('CLAUDE_CODE_DISABLE_BG_SHELL_PRESSURE_REAP');
  const around = s.slice(Math.max(0, i - 1200), i + 1200);
  assert.match(around, /reaper/i);
  assert.match(around, /28\/09/);
  assert.match(around, /instrumentad/i);
  assert.match(around, /scope/);
  assert.match(around, /oom_score_adj/);
  assert.match(around, /(in[íi]cio|inicia|abr[ei])[^.]*sess[ãa]o|sess[ãa]o[^.]*(in[íi]cio|inicia)/i);
});
