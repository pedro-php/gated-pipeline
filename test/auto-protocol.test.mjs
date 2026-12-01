// Feature pipeline-exemplos-autonomia — the protocol text the agents follow
// describes the new flow (AC-49) and no longer stops the run for a weakening
// the test owner made on purpose (AC-29). These files ARE the pipeline's
// program: a removed command that is still named here is a command an agent
// will try to run.
// Run: node --test .claude/hooks/auto-protocol.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SLICE_IDS, sliceText, protocolText } from './protocol-slices.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const CLAUDE = 'CLAUDE.md';
const PIPELINE = '.claude/skills/_pipeline/pipeline.md';
const GATE = '.claude/skills/_pipeline/gate.md';

// token-diet AC-9: the rule text of pipeline.md and gate.md moved word for word
// into the protocol slices. PIPELINE reads the whole protocol; GATE reads only
// the slices that carry the old gate.md text (validation side), in SLICE_IDS order.
const isGateSlice = (id) =>
  id === 'validation' || id.startsWith('validation-') || id.startsWith('mechanic-') ||
  id === 'hotfix-gate' || id === 'history' || id === 'implementation';
const gateText = () => SLICE_IDS.filter(isGateSlice).map((id) => sliceText(REPO, id)).join('\n');

function read(rel) {
  assert.ok(existsSync(join(REPO, rel)), `${rel} exists`);
  if (rel === PIPELINE) return protocolText(REPO);
  if (rel === GATE) return gateText();
  return readFileSync(join(REPO, rel), 'utf8');
}
const FEATURE = '.claude/skills/feature/SKILL.md';
const FIX = '.claude/skills/fix/SKILL.md';
const HOTFIX = '.claude/skills/hotfix/SKILL.md';
const CARD = 'docs/knowledge/pipeline.md';
const FLOW_FILES = [CLAUDE, PIPELINE, GATE, FEATURE, FIX, HOTFIX, CARD];

// ---------------------------------------------------------------------- AC-49

// What the old flow called by name and the new one no longer has.
const REMOVED = [
  ['/approve', /\/approve\b/],
  ['/unlock', /\/unlock\b/],
  ['spec-mutant', /spec-mutant/i],
  ['--no-spec-page', /--no-spec-page/],
  ['the pause mode', /\bpause\b/i],
];

for (const rel of FLOW_FILES) {
  test(`AC-49: ${rel} names no removed command — /approve, /unlock, spec-mutant, --no-spec-page, pause mode`, () => {
    const md = read(rel);
    const found = [];
    for (const [name, re] of REMOVED) {
      const line = md.split('\n').find((l) => re.test(l));
      if (line) found.push(`${name}: "${line.trim().slice(0, 120)}"`);
    }
    assert.deepEqual(found, []);
  });
}

test('AC-49: the protocol says the spec is always published and approved by a question built by wf.mjs spec-question', () => {
  // pipeline-essencial AC-7: the card (<= 2,000 words) says the rule in pt-BR
  // (asserted below); the command name lives in the protocol and the skills.
  for (const rel of [PIPELINE, FEATURE, FIX]) assert.match(read(rel), /spec-question(?!er)/, `${rel} names wf.mjs spec-question`);
  const pipeline = read(PIPELINE);
  assert.match(pipeline, /## Spec publicada/, 'the published spec page');
  assert.match(pipeline, /AskUserQuestion|question in the chat|asks? the user/i, 'the approval is a question to the user');
  assert.match(read(CLAUDE), /(spec[^\n]*approv[^\n]*question|question[^\n]*approv[^\n]*spec)/i, 'CLAUDE.md: the spec is approved by a question');
  assert.match(read(CARD), /aprovad[ao][^\n]*pergunta|pergunta[^\n]*aprov/i, 'the card: aprovada por pergunta');
});

test('AC-49: the protocol says the merge is approved by the question of wf.mjs merge-question', () => {
  assert.match(read(PIPELINE), /merge-question/, `${PIPELINE} names wf.mjs merge-question`);
  // pipeline-essencial AC-7: the cut card says it in pt-BR, without the command name
  assert.match(read(CARD), /pergunta de merge/i, 'the card: the merge is a question to the user');
  assert.match(read(CLAUDE), /merge[^\n]*question|question[^\n]*merge/i, 'CLAUDE.md: the merge is approved by a question');
});

test('AC-49: the protocol asks for many questions in specs, because it is the last point of contact with the user', () => {
  for (const rel of [PIPELINE, FEATURE, FIX]) {
    assert.match(read(rel), /last (point of )?contact|last chance to ask|last time the user is asked/i, `${rel}: specs is the last contact`);
  }
  assert.match(read(CARD), /último (ponto de )?contato/i, 'the card says it in pt-BR');
  assert.match(read(PIPELINE), /(many|every|all the)[^\n]*questions?|ask[^\n]*(generously|everything|as many)/i, 'ask a lot while the user is there');
});

test('AC-49: the protocol says /hotfix is exempt from the specs stage', () => {
  const exempt = /(no|without (a|the)?|skips? (the)?|exempt from (the)?)\s*`?specs?`? stage|starts? (at|in) `?tests`?|isento[^\n]*spec|sem (o )?estágio (de )?`?specs?`?|começa em `?tests`?/i;
  assert.match(read(HOTFIX), exempt, 'the hotfix skill');
  // pipeline-essencial AC-7: the cut card says it in the /hotfix row of its lanes table
  assert.match(read(CARD), /^\|\s*`\/hotfix`[^\n]*\bsem `specs`/m, 'the card');
  // and the new vocabulary reached the protocol at all
  assert.match(read(PIPELINE), /spec-question(?!er)/);
});

test('AC-49: the protocol hands a stuck run to wf.mjs bail', () => {
  for (const rel of [PIPELINE, CARD]) assert.match(read(rel), /wf\.mjs bail/, `${rel} names wf.mjs bail`);
});

// ---------------------------------------------------------------------- AC-29

test('AC-29: gate.md no longer sends a justified weakening to wf.mjs await', () => {
  const gate = read(GATE);
  const lines = gate.split('\n').filter((l) => /wf\.mjs await/.test(l));
  assert.deepEqual(
    lines.map((l) => l.trim().slice(0, 140)),
    [],
    'gate.md runs in validation, where wf.mjs await no longer exists',
  );
  assert.match(gate, /destravado/, 'gate.md says how an unlocked file is justified (`destravado: <motivo>`)');
});
