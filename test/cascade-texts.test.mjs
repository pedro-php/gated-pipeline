// Item cascata-seguimento — texts run: AC-19..AC-22 (exact wording of agent/protocol markdown).
// Rows pinning an exact old sentence are superseded by pipeline-essencial (AC-7 text cut, AC-1/AC-3
// agent merge): each one is excluded from its old-row runner and its rule re-anchored on where it lives now.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/cascade-texts.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HOOKS } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const REPO = join(HOOKS, '..', '..');

const readRepo = (rel) => {
  const abs = join(REPO, rel);
  assert.ok(existsSync(abs), `${rel} exists`);
  return readFileSync(abs, 'utf8');
};
const unquote = (cell) => String(cell).replace(/^`|`$/g, '');
const lineCount = (md, line) => md.split('\n').filter((l) => l.trim() === line).length;
const count = (text, needle) => text.split(needle).length - 1;
// The cut slices wrap sentences across lines: compare on whitespace-collapsed text.
const flat = (md) => md.replace(/\s+/g, ' ');

// Old rows superseded by the approved pipeline-essencial spec (no row values copied).
const SUPERSEDED = new Set([
  'AC-19.a', // pipeline-essencial AC-1.d + AC-3: implementer-deep is no separate agent; description re-anchored below
  'AC-21.a', // pipeline-essencial AC-7: sentence cut; Sonnet/Opus route rule re-anchored below
  'AC-21.b', // pipeline-essencial AC-7: sentence cut; answer spelling rule re-anchored below
  'AC-21.d', // pipeline-essencial AC-1.g: --target gone, `cascade refute --mutant` no longer runs Stryker, so no wait
  'AC-21.e', // pipeline-essencial AC-7: sentence cut; `cascade fix … untried` rule re-anchored below
  'AC-21.f', // pipeline-essencial AC-7: sentence cut; `cascade fix … passed|failed` rule re-anchored below
  'AC-22.a', // pipeline-essencial AC-7: sentence cut; refute cascade line re-anchored below
]);

const OLD_DESC =
  'description: Writes the implementation of a pipeline item from the spec extract, the failing tests and the conventions files, in a context of its own. Never edits an existing test. Spawned by the main agent at stage implementation and for a fix before validation opens; a defect found during validation goes to implementer-deep (the same instructions on Opus at effort xhigh).';
const OLD_REFUTE = '`spec-blind` and every refute are `validator-depth` (opus, effort `xhigh`).';

for (const row of specRows('cascata-seguimento', 'AC-19')) {
  if (SUPERSEDED.has(`AC-19.${row.ex}`)) continue;
  test(`AC-19.${row.ex}: implementer.md description line occurrences`, () => {
    const md = readRepo('.claude/agents/implementer.md');
    assert.equal(lineCount(md, OLD_DESC), Number(row['esperado: ocorrências']));
  });
}

test('AC-19.a (pipeline-essencial AC-3): implementer.md description routes the first survivor/C attempt by cascade fix, and a failed attempt to the same agent on Opus xhigh as role implementer-deep', () => {
  const md = readRepo('.claude/agents/implementer.md');
  const desc = md.split('\n').filter((l) => l.startsWith('description:'));
  assert.equal(desc.length, 1);
  assert.ok(
    desc[0].includes(
      'and for the first fix attempt of a `survivor` or `C` item found during validation, routed by `wf.mjs cascade fix`;',
    ),
    desc[0],
  );
  assert.ok(
    desc[0].includes(
      'any other defect found during validation, and a failed attempt, goes to this same agent launched on Opus at effort xhigh (role `implementer-deep`).',
    ),
    desc[0],
  );
});

for (const row of specRows('cascata-seguimento', 'AC-20')) {
  test(`AC-20.${row.ex}: ${unquote(row.arquivo)} MODEL: ${row.medida}`, () => {
    const md = readRepo(unquote(row.arquivo));
    if (row.ex === 'b') {
      const lines = md.split('\n').filter((l) => l.includes('MODEL:'));
      assert.ok(lines.length > 0, 'a line has MODEL:');
      const start = unquote(row['esperado'].replace(/^começa com /, ''));
      for (const l of lines) assert.ok(l.startsWith(start), `line: ${l}`);
    } else {
      assert.equal(count(md, 'MODEL:'), Number(row['esperado']));
    }
  });
}

for (const row of specRows('cascata-seguimento', 'AC-21')) {
  if (SUPERSEDED.has(`AC-21.${row.ex}`)) continue;
  test(`AC-21.${row.ex}: ${unquote(row.arquivo).split('/').pop()} phrase ${row['esperado']}`, () => {
    const md = readRepo(unquote(row.arquivo));
    if (row['esperado'] === 'presente') assert.ok(md.includes(row.frase), 'phrase present');
    else {
      assert.equal(row['esperado'], 'ausente');
      assert.ok(!md.includes(row.frase), 'phrase absent');
    }
  });
}

const VOTE = '.claude/skills/_pipeline/stages/validation-vote.md';
const FIX = '.claude/skills/_pipeline/stages/validation-fix.md';

test('AC-21.a (pipeline-essencial AC-7): validation-vote.md — the Sonnet settles an item only on route sonnet; only route opus items go to the validator-depth batch', () => {
  assert.ok(
    flat(readRepo(VOTE)).includes(
      'The Sonnet settles an item only when `cascade refute` prints `"route":"sonnet"`; send to the `validator-depth` batch (`LENS: depth`, opus, same batching) only the items that printed `"route":"opus"`.',
    ),
  );
});

test('AC-21.b (pipeline-essencial AC-7): validation-vote.md — the refuter line and the CLI answer spelling', () => {
  const md = flat(readRepo(VOTE));
  assert.ok(md.includes('`Refute <id>: stands | refuted | real, not reproduced`'));
  assert.ok(md.includes('`<answer>` is `stands`, `refuted`, `real-not-reproduced` or `missing`;'));
});

test('AC-21.d (pipeline-essencial AC-1.g): validation-vote.md routes a mutant with --mutant and names no --target proof', () => {
  const md = flat(readRepo(VOTE));
  assert.ok(md.includes('(a mutant also `--mutant <path:line>`)'));
  assert.ok(!md.includes('--target'));
  assert.ok(!md.includes('--exact'));
});

test('AC-21.e/f (pipeline-essencial AC-7): validation-fix.md — cascade fix untried → implementer; passed → done; failed → implementer-deep', () => {
  const md = flat(readRepo(FIX));
  assert.ok(
    md.includes(
      'Call `wf.mjs cascade fix <id> <kind> untried` before the attempt (prints `{"route":"implementer"}`); after it, `… passed` (prints `{"route":"done"}`) or `… failed` (prints `{"route":"implementer-deep"}`).',
    ),
  );
});

for (const row of specRows('cascata-seguimento', 'AC-22')) {
  if (SUPERSEDED.has(`AC-22.${row.ex}`)) continue;
  test(`AC-22.${row.ex}: validation.md refute line occurrences`, () => {
    const md = readRepo('.claude/skills/_pipeline/stages/validation.md');
    assert.equal(lineCount(md, OLD_REFUTE), Number(row['esperado: ocorrências']));
  });
}

test('AC-22.a (pipeline-essencial AC-7): validation.md — every refute is validator-depth, except rounds 1–2 go first to validator-refute', () => {
  const md = flat(readRepo('.claude/skills/_pipeline/stages/validation.md'));
  assert.equal(
    count(
      md,
      '`spec-blind` and every refute are `validator-depth` (opus, `xhigh`). In rounds 1–2 a refute batch goes first to `validator-refute` (sonnet, `high`); only what does not come back accepted reaches `validator-depth`; round 3 goes straight there.',
    ),
    1,
  );
});
