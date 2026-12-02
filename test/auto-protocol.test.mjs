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
// CLAUDE.md and docs/knowledge/pipeline.md are the source repository's own
// files: their checks are not run here (test/not-run.txt).
const FLOW_FILES = [PIPELINE, GATE, FEATURE, FIX, HOTFIX];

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

// ---------------------------------------------------------------------- AC-29

test('AC-29: gate.md no longer sends a justified weakening to wf.mjs await', () => {
  const gate = read(GATE);
  const lines = gate.split('\n').filter((l) => /wf\.mjs await/.test(l));
  assert.deepEqual(
    lines.map((l) => l.trim().slice(0, 140)),
    [],
    'gate.md runs in validation, where wf.mjs await no longer exists',
  );
  assert.match(gate, /unlocked: /, 'gate.md says how an unlocked file is justified (`unlocked: <reason>`)');
});
