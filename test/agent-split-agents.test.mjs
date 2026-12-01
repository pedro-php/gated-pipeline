// Feature agent-split-token-cut — the configuration side of the token cut, read
// from the real repo files: the project autocompact override (AC-1), the
// round-2 recheck and its effort (AC-10), the protocol slices that name the
// split and the recheck roles (AC-11), the `## Calls` rules of the code and
// test writers (AC-12) and the models of the split runs (AC-14).
// Since pipeline-essencial (AC-1, AC-3) the round-2 recheck and the deep fixer
// are no agent files of their own: they are ROLES (`depth-recheck`,
// `spec-blind-recheck`, `implementer-deep`) launched as an existing agent with
// a model and an effort, given by `launchFor(root, role)`.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/agent-split-agents.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { effortOf, launchFor } from './agent-effort.mjs';
import { REPO, frontmatter, section, spans, unwrap } from './token-diet-kit.test.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const readIf = (rel) => {
  const abs = join(REPO, rel);
  return existsSync(abs) ? readFileSync(abs, 'utf8') : null;
};
const agentFile = (name) => join('.claude', 'agents', `${name}.md`);

// Rows of the older item agent-split-token-cut that the approved
// pipeline-essencial spec supersedes; their new rule is pinned below instead.
//   AC-10.c — pipeline-essencial AC-3: a `lens:` role is only a real lens; the
//             recheck is the role `depth-recheck`, so `lens:depth-recheck` is unknown.
//   AC-11.a, AC-11.f — pipeline-essencial AC-1.e: the recheck agent name is gone
//             from `.claude/**`; the slices name the role `depth-recheck` (AC-11 test).
//   AC-12.b — pipeline-essencial AC-1.d: the deep fixer has no agent file; it runs
//             the implementer agent, whose `## Calls` AC-12.a pins.
//   AC-14.d — pipeline-essencial AC-1.e, AC-3: no recheck agent file; the role
//             `depth-recheck` launches validator-depth on opus at high (AC-10 test).
const SUPERSEDED = new Set(['AC-10.c', 'AC-11.a', 'AC-11.f', 'AC-12.b', 'AC-14.d']);
const live = (ac) => specRows('agent-split-token-cut', ac).filter((row) => !SUPERSEDED.has(`${ac}.${row.ex}`));

// ------------------------------------------------------------------ AC-1

for (const row of specRows('agent-split-token-cut', 'AC-1')) {
  test(`AC-1.${row.ex}: .claude/settings.json ${row['chave em `.claude/settings.json`']} → ${row['esperado']}`, () => {
    const settings = JSON.parse(readIf(join('.claude', 'settings.json')));
    const key = unwrap(row['chave em `.claude/settings.json`']);
    const value = key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), settings);
    const want = String(row['esperado']).trim();
    if (/^ausente/.test(want)) assert.equal(value, undefined, `${key} absent`);
    else {
      assert.match(want, /\(string\)$/, `esperado understood: ${want}`);
      const literal = JSON.parse(spans(want)[0]);
      assert.equal(typeof value, 'string', `${key} is a string`);
      assert.equal(value, literal, `${key} = ${JSON.stringify(literal)}`);
    }
  });
}

// ------------------------------------------------------------------ AC-10

test('AC-10: the round-2 recheck roles depth-recheck and spec-blind-recheck launch the validator-depth agent on opus at effort high (pipeline-essencial AC-3)', () => {
  const depth = frontmatter(readIf(agentFile('validator-depth'))).fm;
  assert.equal(depth.model, 'opus', 'validator-depth: model');
  for (const role of ['depth-recheck', 'spec-blind-recheck']) {
    assert.deepEqual(launchFor(REPO, role), { agent: 'validator-depth', model: 'opus', effort: 'high' }, role);
  }
});

test('AC-10: the recheck is no lens and has no agent file — lens:depth-recheck is unknown and no agent file is a recheck (pipeline-essencial AC-1.e, AC-3)', () => {
  assert.equal(launchFor(REPO, 'lens:depth-recheck'), null, 'launchFor(lens:depth-recheck)');
  assert.equal(effortOf(REPO, 'lens:depth-recheck'), 'unknown', 'effortOf(lens:depth-recheck)');
  const recheckFiles = readdirSync(join(REPO, '.claude', 'agents')).filter((f) => /recheck/.test(f));
  assert.deepEqual(recheckFiles, [], 'no agent file for the round-2 recheck');
});

for (const row of live('AC-10')) {
  test(`AC-10.${row.ex}: effortOf(${row['papel em `wf.mjs model`']}) → ${row['esperado: `effortOf`']}`, () => {
    const role = unwrap(row['papel em `wf.mjs model`']);
    assert.equal(effortOf(REPO, role), unwrap(row['esperado: `effortOf`']));
  });
}

// ------------------------------------------------------------------ AC-11

for (const row of live('AC-11')) {
  test(`AC-11.${row.ex}: ${row.arquivo} contains ${row['esperado: contém']}`, () => {
    const rel = unwrap(row.arquivo);
    const text = readIf(rel);
    assert.ok(text !== null, `${rel} exists`);
    const want = unwrap(row['esperado: contém']);
    assert.ok(text.includes(want), `${rel} contains ${want}`);
  });
}

test('AC-11: validation-judges and validation name the round-2 recheck roles, run as validator-depth at effort high', () => {
  const judges = readIf(join('.claude', 'skills', '_pipeline', 'stages', 'validation-judges.md'));
  assert.ok(judges !== null, 'validation-judges slice exists');
  for (const want of ['wf.mjs model depth-recheck', 'wf.mjs model spec-blind-recheck', '--effort high', '"validator-depth"']) {
    assert.ok(judges.includes(want), `validation-judges names ${want}`);
  }
  const validation = readIf(join('.claude', 'skills', '_pipeline', 'stages', 'validation.md'));
  assert.ok(validation !== null, 'validation slice exists');
  for (const want of ['`depth-recheck`', '`spec-blind-recheck`', '`validator-depth`']) {
    assert.ok(validation.includes(want), `validation names ${want}`);
  }
});

// ------------------------------------------------------------------ AC-12

for (const row of live('AC-12')) {
  test(`AC-12.${row.ex}: ${row.arquivo} has ${row['esperado: contém']}, not ${row['esperado: não contém']}`, () => {
    const rel = unwrap(row.arquivo);
    const text = readIf(rel);
    assert.ok(text !== null, `${rel} exists`);
    for (const want of spans(row['esperado: contém'])) assert.ok(text.includes(want), `${rel} contains ${want}`);
    for (const bad of spans(row['esperado: não contém'])) assert.ok(!text.includes(bad), `${rel} does not contain ${bad}`);
  });
}

test('AC-12: the ## Calls section of implementer and test-writer carries the call rules (test-output.mjs wait, never wf.mjs protocol, never sleep/tail)', () => {
  for (const name of ['implementer', 'test-writer']) {
    const text = readIf(agentFile(name));
    assert.ok(text !== null, `${name}.md exists`);
    const calls = section(text, 'Calls');
    assert.ok(calls, `${name}: has ## Calls`);
    for (const want of ['test-output.mjs wait', 'wf.mjs protocol', 'sleep']) assert.ok(calls.includes(want), `${name}: ## Calls names ${want}`);
  }
});

// ------------------------------------------------------------------ AC-14

// An agent that still has its own file is read from its frontmatter; a name
// whose file pipeline-essencial AC-1 removed is a role now, read from
// `launchFor` (the file must be gone, and the role must launch at the row's
// model and effort).
for (const row of live('AC-14')) {
  test(`AC-14.${row.ex}: ${row.agente} → model ${row['esperado: model']}, effort ${row['esperado: effort']}`, () => {
    const name = unwrap(row.agente);
    const text = readIf(agentFile(name));
    const got = text !== null ? frontmatter(text).fm : launchFor(REPO, name);
    assert.ok(got, `${agentFile(name)} exists or ${name} is a role launchFor knows`);
    assert.equal(got.model, unwrap(row['esperado: model']), `${name}: model`);
    assert.equal(got.effort, unwrap(row['esperado: effort']), `${name}: effort`);
  });
}

test('AC-14: the deep fixer is the implementer agent launched on opus at effort xhigh, with no agent file of its own (pipeline-essencial AC-1, AC-3)', () => {
  assert.equal(readIf(agentFile('implementer-deep')), null, 'no separate agent file for the deep fixer');
  assert.deepEqual(launchFor(REPO, 'implementer-deep'), { agent: 'implementer', model: 'opus', effort: 'xhigh' });
});

test('AC-14: the agents slice lists as Opus spec-writer, test-owner, validator-depth and the roles implementer-deep, depth-recheck and spec-blind-recheck, and names implementer and test-writer as Sonnet by user decision', () => {
  const text = readIf(join('.claude', 'skills', '_pipeline', 'stages', 'agents.md'));
  assert.ok(text !== null, 'agents slice exists');
  // The numbered item that pins the models (AC-10 of cascata-modelo-barato-primeiro removed the
  // "Never move a reasoning role to Sonnet" sentence, so the item is found by its own heading).
  const item = text.split(/\n(?=\d+\. |#)/).find((chunk) => /^\d+\. \*\*Models are pinned/.test(chunk));
  assert.ok(item, 'the numbered item "Models are pinned in each agent\'s frontmatter" is there');
  for (const role of ['spec-writer', 'test-owner', 'validator-depth', 'implementer-deep', 'depth-recheck', 'spec-blind-recheck']) assert.ok(item.includes(role), `the rule names ${role}`);
  const sentences = item.replace(/\n\s*/g, ' ').split(/(?<=\.)\s+/);
  const opus = sentences.find((s) => /^Opus\b/.test(s) || /\bOpus for reasoning roles\b/.test(s));
  assert.ok(opus, 'a sentence lists the Opus roles');
  for (const role of ['spec-writer', 'test-owner', 'validator-depth', 'implementer-deep', 'depth-recheck', 'spec-blind-recheck']) assert.ok(opus.includes(role), `the Opus sentence names ${role}`);
  const sonnet = sentences.find((s) => /Sonnet/.test(s) && /\bimplementer\b(?!-)/.test(s) && /\btest-writer\b/.test(s));
  assert.ok(sonnet, 'a sentence names implementer and test-writer on Sonnet');
  assert.match(sonnet, /\buser\b/i, 'by decision of the user');
});
