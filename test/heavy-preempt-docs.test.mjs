// Fix heavy-queue-hotfix-priority-preempt — the docs say what the queue now
// does (AC-19): the protocol (gate.md) and the /heavy-config skill. Docs text only.
// Run: node --test .claude/hooks/heavy-preempt-docs.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { specRows, unticked } from './heavy-preempt-kit.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const GATE = '.claude/skills/_pipeline/gate.md';
const read = (rel) => {
  const abs = join(REPO, rel);
  assert.ok(existsSync(abs), `${rel} exists`);
  const text = readFileSync(abs, 'utf8');
  // token-diet split gate.md into stages/*.md: the protocol is the index plus its slices.
  if (rel !== GATE) return text;
  const dir = join(REPO, '.claude/skills/_pipeline/stages');
  return [text, ...readdirSync(dir).sort().map((f) => readFileSync(join(dir, f), 'utf8'))].join('\n\n');
};

// The section headed `title` (any level 2–4), up to the next heading of the
// same or a higher level.
function section(md, title) {
  const lines = md.split('\n');
  const i = lines.findIndex((l) => /^#{2,4} /.test(l) && l.toLowerCase().includes(title.toLowerCase()));
  if (i === -1) return null;
  const level = lines[i].match(/^#+/)[0].length;
  let j = i + 1;
  while (j < lines.length && !(lines[j].match(/^#+ /) && lines[j].match(/^#+/)[0].length <= level)) j++;
  return lines.slice(i, j).join('\n');
}

const paragraphs = (md) => md.split(/\n\s*\n/);
const mermaidBlocks = (md) => [...md.matchAll(/```mermaid\n([\s\S]*?)```/g)].map((m) => m[1]);
const tableLines = (md) =>
  md
    .split('\n')
    .filter((l) => l.trim().startsWith('|'))
    .join('\n');

// The "where" column → the text the row looks in (null when it does not exist).
function scope(file, where) {
  const md = read(file);
  const w = where.trim();
  let m;
  if ((m = /^paragraph that contains `([^`]+)` and `([^`]+)`$/.exec(w))) return paragraphs(md).filter((p) => p.includes(m[1]) && p.includes(m[2])).join('\n\n') || null;
  if ((m = /^paragraph that contains `([^`]+)`$/.exec(w))) return paragraphs(md).filter((p) => p.includes(m[1])).join('\n\n') || null;
  if ((m = /^paragraph that starts with `([^`]+)`$/.exec(w))) return paragraphs(md).find((p) => p.trimStart().startsWith(m[1])) ?? null;
  if ((m = /^mermaid block of the section "([^"]+)"$/.exec(w))) {
    const s = section(md, m[1]);
    const blocks = s ? mermaidBlocks(s) : [];
    return blocks.length ? blocks.join('\n') : null;
  }
  if ((m = /^table of the section "([^"]+)"$/.exec(w))) {
    const s = section(md, m[1]);
    return s ? tableLines(s) || null : null;
  }
  if ((m = /^section "([^"]+)"$/.exec(w))) return section(md, m[1]);
  if (/^keys table$/.test(w)) return tableLines(md) || null;
  throw new Error(`AC-19: no setup for "${where}"`);
}

// Rows superseded by pipeline-essentials AC-7 (card cut to <= 2,000 words, protocol slices cut;
// rule inventory in the pipeline-essentials feature doc). Each protocol rule is re-pinned
// below where it lives now.
const SUPERSEDED = new Set([
  'a', // card paragraph cut (AC-7) — "only the queue preempts, the agent never kills": "The queue." paragraph
  'b', // card cut (AC-7) — the preemption stderr lives in the "Exit 75" paragraph of the protocol
  'c', // card cut (AC-7) — the exit name lives in the "Exit 75" paragraph of the protocol
  'd', // card cut (AC-7) — ticket file name dropped; "keeps its place" lives in the "Exit 75" paragraph
  'e', // card cut (AC-7) — the hotfix priority lives in "The queue." paragraph of the protocol
  'f', // card section lost its Mermaid (AC-7)
  'g', // card section lost its Mermaid (AC-7) — the hotfix lane lives in "The queue." paragraph
  'h', // card section "Machine configuration" cut (AC-7) — key stays in the /heavy-config table (row n)
  'i', // card cut (AC-7) — the default slot count lives in "The queue." paragraph of the protocol
  'j', // AC-7 slice rewrite: exit 75 moved from "Subagents poll." to its own "Exit 75" paragraph
  'm', // AC-7 slice rewrite: the sentence now opens the clause ("Never kill …"), same rule
]);

for (const row of specRows('heavy-queue-hotfix-priority-preempt', 'AC-19')) {
  if (SUPERSEDED.has(row.ex)) continue;
  test(`AC-19.${row.ex}: ${row.file} — ${row.where}: ${row.text} ${row.expected}`, () => {
    const file = unticked(row.file);
    const text = unticked(row.text);
    const where = scope(file, row.where);
    assert.ok(where, `${file}: "${row.where}" exists`);
    if (row.expected.trim() === 'present') assert.ok(where.includes(text), `${file} › ${row.where} contains ${JSON.stringify(text)}`);
    else {
      assert.equal(row.expected.trim(), 'absent', `AC-19.${row.ex}: no check for "${row.expected}"`);
      assert.ok(!where.includes(text), `${file} › ${row.where} does not contain ${JSON.stringify(text)}`);
    }
  });
}

// Re-pins of the superseded rows, where pipeline-essentials AC-7 left each rule.
const flat = (s) => s.replace(/\s+/g, ' ');
const startsWith = (file, head) => {
  const p = paragraphs(read(file)).find((x) => x.trimStart().startsWith(head));
  assert.ok(p, `${file}: paragraph starting with ${JSON.stringify(head)} exists`);
  return flat(p);
};
const has = (text, needle, label) => assert.ok(text.includes(needle), `${label} contains ${JSON.stringify(needle)}`);

test('AC-19 (re-pinned, pipeline-essentials AC-7): gate protocol "Exit 75" paragraph — EX_TEMPFAIL, the preemption stderr, keeps its place, re-run, never round retry/start', () => {
  const p = startsWith(GATE, '**Exit 75');
  const label = `${GATE} › **Exit 75**`;
  has(p, 'exit 75 (`EX_TEMPFAIL`)', label);
  has(p, '`heavy: preempted by hotfix <name>, requeued`', label);
  has(p, 'keeping its place in the queue', label);
  has(p, '`heavy-slot.mjs run --`', label);
  has(p, 'run the same command again', label);
  has(p, 'never `round retry` for it, never `round start` to get past it', label);
});

test('AC-19 (re-pinned, pipeline-essentials AC-7): gate protocol "The queue." paragraph — hotfix lane first, preemptGraceMinutes, 2 slots by default, the agent never kills, preemption is the queue\'s alone', () => {
  const p = startsWith(GATE, '**The queue.**');
  const label = `${GATE} › **The queue.**`;
  has(p, 'the steps of an active `/hotfix` are admitted before every normal one', label);
  has(p, '`preemptGraceMinutes`', label);
  has(p, 'Slots (2 by default)', label);
  has(p, 'Never kill a waiting or running heavy step', label);
  has(p, "the preemption is the queue's alone, never the agent's", label);
});
