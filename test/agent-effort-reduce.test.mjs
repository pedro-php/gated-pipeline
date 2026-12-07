// Fix agent-effort-reduce — every pipeline agent runs at the effort of its
// table, the gate fix goes to the role `implementer-deep` (Opus xhigh, same
// instructions as `implementer`), `wf.mjs model` records the role's effort and
// `summary-facts.mjs` exposes it.
//   AC-1  model and effort per agent (per launch role, for a merged agent)
//   AC-2  the role implementer-deep runs implementer's own file, at another model and effort
//   AC-3  fixerIfFail names implementer-deep below the cap, none at the cap
//   AC-4  wf.mjs model records efforts[role] = effortOf(root, role)
//   AC-5  summary-facts exposes `efforts` next to `models` ({} when not an object)
//   AC-6  the protocol slices and the pipeline card say who fixes, at what effort
//   R-1   every agent: effort in {low, medium, high, xhigh}; Sonnet ⇒ medium|high
//
// Superseded in part by pipeline-essentials (one role, one launch): the agent
// files of the merged roles are gone, `launchFor(root, role)` gives the launch
// `{ agent, model, effort }`, and the pinned roles are recorded with an Opus id
// and `--effort` (its AC-1, AC-3, AC-4). The rows below that pinned a removed
// agent file now pin that launch instead.
//
// Runners over the approved rows (spec-rows/agent-effort-reduce.json).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/agent-effort-reduce.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { HOOKS, makeRepo, wf, write, read, walkTo } from './test-kit.mjs';
import { effortOf, launchFor } from './agent-effort.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const REPO = join(HOOKS, '..', '..');
const AGENTS = join(REPO, '.claude', 'agents');
const STATE = '.claude/state/current.json';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const temp = (files = {}) => {
  const root = makeRepo(files);
  temps.push(root);
  return root;
};

// The code spans of a table cell, in order.
const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);

// Reads an agent file of the repo; a missing file is an assertion failure.
function agent(name) {
  const abs = join(AGENTS, name);
  assert.ok(existsSync(abs), `.claude/agents/${name} exists`);
  return readFileSync(abs, 'utf8');
}

function frontmatter(md) {
  const m = md.match(/^---\n([\s\S]*?)\n---/);
  const out = {};
  for (const line of (m?.[1] ?? '').split('\n')) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (kv) out[kv[1]] = kv[2].trim();
  }
  return out;
}

// Everything after the frontmatter.
function body(md) {
  const m = md.match(/^---\n[\s\S]*?\n---\n?/);
  assert.ok(m, 'the agent file opens with a frontmatter');
  return md.slice(m[0].length);
}

// auto-agents.test.mjs FORBIDDEN, copied exactly: whole word, case-insensitive,
// letters with accents are word characters too.
const FORBIDDEN = ['mutant', 'mutants', 'Stryker', 'judge', 'judges', 'gate', 'round', 'rounds'];
const wholeWord = (w) => new RegExp(`(?<![\\p{L}\\p{N}_])${w}(?![\\p{L}\\p{N}_])`, 'iu');

const EFFORTS = ['low', 'medium', 'high', 'xhigh'];

// Superseded by agent-split-token-cut AC-14 (approved later, by the user's
// decision): implementer and test-writer run on Sonnet at medium; the role
// implementer-deep stays Opus xhigh. The rows of this older item that pin the
// old values (AC-1.a/g, AC-2.c, AC-4.a/m, AC-6.b) read the newer values from
// the AC-14 table instead; every other check of those rows is kept.
const AC14 = new Map(
  specRows('agent-split-token-cut', 'AC-14').map((r) => [
    spans(r.agent)[0],
    { model: spans(r['expected: model'])[0], effort: spans(r['expected: effort'])[0] },
  ]),
);

// pipeline-essentials AC-1: the agent files that are gone (`.claude/agents/<x>.md` absent).
const REMOVED = new Set(
  specRows('pipeline-essentials', 'AC-1')
    .map((r) => String(r['expected: file']).match(/^`\.claude\/agents\/([\w-]+)\.md` absent$/)?.[1])
    .filter(Boolean),
);
// pipeline-essentials AC-3: the launch of each role (`expected: agent` null = no launch).
const LAUNCH = new Map(specRows('pipeline-essentials', 'AC-3').map((r) => [spans(r.role)[0], r]));
// pipeline-essentials AC-4 / R-2: the pinned roles take an id with `opus` and
// `--effort` equal to their pinned effort; `max` is a valid effort.
const PINNED = new Set(['implementer-deep', 'depth-recheck', 'spec-blind-recheck']);
const LAUNCH_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// The protocol slice that launches the gate fix.
const FIX_SLICE = '.claude/skills/_pipeline/stages/validation-fix.md';

function supersede(ac, row) {
  const r = { ...row };
  if (ac === 'AC-1') {
    const n = AC14.get(String(r.agent));
    if (n) Object.assign(r, { 'expected: model': n.model, 'expected: effort': n.effort });
  } else if (ac === 'AC-4' && String(r['agent frontmatter']) === "the repo's") {
    const role = String(r.role).match(/^(\S+)/)[1];
    const n = AC14.get(role);
    if (n) r['expected: efforts[role]'] = n.effort;
  } else if (ac === 'AC-4') {
    // pipeline-essentials AC-4 makes `max` a valid effort: an agent file that
    // declares it is recorded at that effort, no longer as `unknown`.
    const v = spans(r['agent frontmatter'])[0]?.match(/^effort:\s*(\S+)$/)?.[1];
    if (v && LAUNCH_EFFORTS.includes(v)) r['expected: efforts[role]'] = v;
  } else if (ac === 'AC-6' && r.ex === 'a') {
    // pipeline-essentials AC-3/AC-4: no agent of the role's name is spawned; the
    // slice launches implementer at the role's effort and records the role.
    const d = AC14.get('implementer-deep');
    r.file = `\`${FIX_SLICE}\``;
    r.expected =
      `contains \`wf.mjs model implementer-deep <id> --effort ${d.effort}\`` +
      ' and does not contain `subagent_type: "implementer-deep"`; no line rejected by the rule above';
  } else if (ac === 'AC-6' && r.ex === 'b') {
    const i = AC14.get('implementer');
    r.expected = String(r.expected).replace('`(opus, high)`', `\`(${i.model}, ${i.effort})\``);
  }
  return r;
}
const rowsOf = (ac) => specRows('agent-effort-reduce', ac).map((row) => supersede(ac, row));

// ---------------------------------------------------------------------- AC-1

for (const row of rowsOf('AC-1')) {
  const role = String(row.agent);
  if (!REMOVED.has(role)) {
    test(`AC-1.${row.ex}: ${row.agent} declares model ${row['expected: model']} at effort ${row['expected: effort']}`, () => {
      const fm = frontmatter(agent(`${row.agent}.md`));
      assert.equal(fm.name, row.agent, 'name: matches the file');
      assert.equal(fm.model, row['expected: model']);
      assert.equal(fm.effort, row['expected: effort']);
    });
    continue;
  }
  const l = LAUNCH.get(role);
  const launchAgent = l ? spans(l['expected: agent'])[0] : undefined;
  if (!launchAgent) {
    // pipeline-essentials AC-1/AC-3: the agent and its role are gone.
    test(`AC-1.${row.ex}: ${row.agent} has no agent file and no launch (pipeline-essentials AC-1, AC-3)`, () => {
      assert.ok(l, `pipeline-essentials AC-3 has a row for ${role}`);
      assert.equal(String(l['expected: agent']), 'null');
      assert.ok(!existsSync(join(AGENTS, `${role}.md`)), `.claude/agents/${role}.md is gone`);
      assert.equal(launchFor(REPO, role), null, `launchFor(${role})`);
      assert.equal(effortOf(REPO, role), 'unknown', `effortOf(${role})`);
    });
    continue;
  }
  // pipeline-essentials AC-3: the role is launched as another agent, with the
  // model and effort this row pins.
  test(`AC-1.${row.ex}: role ${row.agent} launches agent ${launchAgent} on model ${row['expected: model']} at effort ${row['expected: effort']}`, () => {
    assert.ok(!existsSync(join(AGENTS, `${role}.md`)), `.claude/agents/${role}.md is gone`);
    assert.equal(frontmatter(agent(`${launchAgent}.md`)).name, launchAgent, 'the launched agent file exists');
    assert.deepEqual(launchFor(REPO, role), {
      agent: launchAgent,
      model: row['expected: model'],
      effort: row['expected: effort'],
    });
    assert.equal(effortOf(REPO, role), row['expected: effort'], `effortOf(${role})`);
  });
}

// ---------------------------------------------------------------------- AC-2

// The paragraph that holds `MODEL:` (it may wrap onto the next line).
function modelParagraph(md) {
  const para = body(md)
    .split(/\n\s*\n/)
    .find((p) => p.includes('MODEL:'));
  assert.ok(para, 'a `MODEL:` instruction in the body');
  return para.replace(/\s*\n\s*/g, ' ');
}

for (const row of rowsOf('AC-2')) {
  // a row of a removed agent file pins its launch instead (loop below)
  if (REMOVED.has(String(row.file).match(/^([\w-]+)\.md/)?.[1])) continue;
  test(`AC-2.${row.ex}: ${row.file} — ${row.expected}`, () => {
    const fileCell = String(row.file);
    const expected = String(row.expected);
    assert.doesNotMatch(fileCell, / vs /, `AC-2: a pair row of agents that both exist: ${fileCell}`);
    const file = fileCell.match(/^([\w-]+)\.md/)?.[1];
    assert.ok(file, `AC-2: a file in the row: ${fileCell}`);
    if (/body$/.test(fileCell)) {
      // d: no forbidden word in the body.
      assert.match(expected, /no forbidden word/);
      const text = body(agent(`${file}.md`));
      const found = FORBIDDEN.filter((w) => wholeWord(w).test(text));
      assert.deepEqual(found, [], `forbidden words in ${file}.md: ${found.join(', ')}`);
      return;
    }
    // e/f: the `MODEL:` instruction records with the row's command.
    const [marker, command] = spans(expected);
    assert.equal(marker, 'MODEL:');
    assert.ok(command, `AC-2: a command in the row: ${expected}`);
    const para = modelParagraph(agent(`${file}.md`));
    assert.ok(para.includes(command), `${file}.md: "${para}" names \`${command}\``);
  });
}

// pipeline-essentials AC-3 merged the role's own agent file into another one:
// the role launches that agent's file itself (same body, same tools), at its
// own model and effort. Asserts the file is gone and returns the launch.
function merged(role, into) {
  assert.ok(!existsSync(join(AGENTS, `${role}.md`)), `.claude/agents/${role}.md is gone`);
  const l = launchFor(REPO, role);
  assert.equal(l?.agent, into, `launchFor(${role}).agent`);
  assert.equal(frontmatter(agent(`${into}.md`)).name, into, `${into}.md exists`);
  return l;
}

for (const row of rowsOf('AC-2')) {
  const fileCell = String(row.file);
  const expected = String(row.expected);
  const a = fileCell.match(/^([\w-]+)\.md/)?.[1];
  if (!REMOVED.has(a)) continue; // a row of an agent that still exists runs above
  const into = fileCell.match(/ vs ([\w-]+)\.md/)?.[1] ?? spans(LAUNCH.get(a)?.['expected: agent'])[0];
  const keys = spans(fileCell).map((k) => k.replace(/:$/, ''));

  if (/ vs /.test(fileCell) && /body$/.test(fileCell)) {
    // a: the body of the role's launch is the body of `into` — one file, no copy.
    test(`AC-2.${row.ex}: role ${a} runs ${into}'s own body (${expected})`, () => {
      assert.match(expected, /identical/);
      merged(a, into);
    });
  } else if (/ vs /.test(fileCell) && /^identical$/.test(expected)) {
    // b: same file ⇒ same `tools:`.
    test(`AC-2.${row.ex}: role ${a} runs ${into}'s own file, so the same ${keys.filter((k) => k === 'tools').map((k) => `\`${k}:\``).join('')}`, () => {
      assert.ok(keys.includes('tools'), 'the row lists `tools:`');
      merged(a, into);
      assert.ok(frontmatter(agent(`${into}.md`)).tools, `${into}.md declares tools:`);
    });
  } else if (/ vs /.test(fileCell) && /^differ/.test(expected)) {
    // c: model and effort differ — the role's launch against the agent's own frontmatter.
    const d = AC14.get(a);
    const i = AC14.get(into);
    test(`AC-2.${row.ex}: role ${a} launches at \`${d.model}\`/\`${d.effort}\` against ${into} at \`${i.model}\`/\`${i.effort}\``, () => {
      const l = merged(a, into);
      assert.equal(l.model, d.model, `launchFor(${a}).model`);
      assert.equal(l.effort, d.effort, `launchFor(${a}).effort`);
      const fb = frontmatter(agent(`${into}.md`));
      assert.equal(fb.model, i.model, `${into}.md model:`);
      assert.equal(fb.effort, i.effort, `${into}.md effort:`);
      assert.deepEqual(launchFor(REPO, into), { agent: into, model: i.model, effort: i.effort });
      assert.notEqual(l.model, fb.model, 'model differs');
      assert.notEqual(l.effort, fb.effort, 'effort differs');
    });
  } else if (/body$/.test(fileCell)) {
    // d: the body the role runs has no forbidden word.
    test(`AC-2.${row.ex}: role ${a} runs ${into}'s body — ${expected}`, () => {
      assert.match(expected, /no forbidden word/);
      merged(a, into);
      const text = body(agent(`${into}.md`));
      const found = FORBIDDEN.filter((w) => wholeWord(w).test(text));
      assert.deepEqual(found, [], `forbidden words in ${into}.md: ${found.join(', ')}`);
    });
  } else {
    // e: the role is recorded with the row's command, now with its `--effort`,
    // by the protocol slice that launches it (pipeline-essentials AC-4).
    const [marker, command] = spans(expected);
    test(`AC-2.${row.ex}: role ${a} — ${FIX_SLICE} records it with \`${command} --effort <e>\` at the role's effort`, () => {
      assert.equal(marker, 'MODEL:');
      assert.ok(command, `AC-2: a command in the row: ${expected}`);
      const l = merged(a, into);
      const text = readFileSync(join(REPO, FIX_SLICE), 'utf8').replace(/\s*\n\s*/g, ' ');
      const needle = `${command} --effort ${l.effort}`;
      assert.ok(text.includes(needle), `${FIX_SLICE} names \`${needle}\``);
    });
  }
}

// ---------------------------------------------------------------------- AC-3

// Opens rounds 1..n of an item of `type` in validation; returns the last reply.
function roundStart(root, type) {
  const current = JSON.parse(read(root, STATE) ?? '{}');
  const round = current.gate?.round ?? 0;
  if (round >= 1) write(root, 'bump.txt', `round ${round + 1}\n`);
  if (type !== 'hotfix') {
    const p = wf(root, ['round', 'premutate']);
    assert.equal(p.status, 0, `round premutate: ${p.stderr}${p.stdout}`);
  }
  const r = wf(root, ['round', 'start']);
  assert.equal(r.status, 0, `round start ${round + 1}: ${r.stderr}`);
  return r;
}

for (const row of specRows('agent-effort-reduce', 'AC-3')) {
  test(`AC-3.${row.ex}: ${row.kind}, ${row.command} at round ${row.round} → fixerIfFail ${row['expected: fixerIfFail']}`, () => {
    const root = temp({ 'a.txt': 'one\n' });
    walkTo(root, 'validation', row.kind);
    const n = Number(row.round);
    assert.ok(Number.isInteger(n) && n >= 1, `round ${row.round}`);
    let reply = null;
    for (let i = 1; i <= n; i++) reply = roundStart(root, row.kind);
    assert.equal(reply.json?.round, n);
    const [cmd, sub] = String(row.command).split(' ');
    assert.equal(cmd, 'round');
    if (sub === 'retry') {
      reply = wf(root, ['round', 'retry', `timeout in round ${n}`]);
      assert.equal(reply.status, 0, reply.stderr);
      assert.equal(reply.json?.retry, true);
    } else {
      assert.equal(sub, 'start', `AC-3: unknown command ${row.command}`);
    }
    assert.equal(reply.json?.fixerIfFail, row['expected: fixerIfFail']);
    assert.equal(JSON.parse(read(root, STATE)).fixerIfFail, undefined, 'fixerIfFail is never stored');
    assert.equal(JSON.parse(read(root, STATE)).gate?.fixerIfFail, undefined, 'fixerIfFail is never stored');
  });
}

// ---------------------------------------------------------------------- AC-4

// The repo's agent files, to seed a temp root that reads them "as in the repo".
function repoAgents() {
  const out = {};
  for (const f of readdirSync(AGENTS).filter((f) => f.endsWith('.md'))) {
    out[`.claude/agents/${f}`] = readFileSync(join(AGENTS, f), 'utf8');
  }
  return out;
}

// A synthetic agent file: no `effort:` line, or the row's `effort:` line.
function syntheticAgent(role, effortLine) {
  return [
    '---',
    `name: ${role}`,
    'description: fixture agent',
    'tools: Read',
    'model: opus',
    ...(effortLine ? [effortLine] : []),
    '---',
    'Fixture body.',
    '',
  ].join('\n');
}

for (const row of rowsOf('AC-4')) {
  test(`AC-4.${row.ex}: wf.mjs model ${row.role} records efforts ${row['expected: efforts[role]']} and models ${row['expected: models[role]']}`, () => {
    const roleCell = String(row.role);
    const twice = roleCell.match(/^(\S+) recorded twice/);
    const role = twice ? twice[1] : roleCell;
    assert.match(role, /^[\w:-]+$/, `AC-4: a role in the row: ${roleCell}`);

    const fmCell = String(row['agent frontmatter']);
    const files = repoAgents();
    if (fmCell === "the repo's" || fmCell === '—') {
      // the repo's agents as they are (a role without a file stays without one)
    } else if (/without an `effort:` line/.test(fmCell)) {
      assert.deepEqual(spans(fmCell), ['effort:']);
      files[`.claude/agents/${role}.md`] = syntheticAgent(role, null);
    } else {
      const [line] = spans(fmCell);
      assert.match(line, /^effort:/, `AC-4: an effort line in the row: ${fmCell}`);
      files[`.claude/agents/${role}.md`] = syntheticAgent(role, line);
    }
    const root = temp(files);
    const started = wf(root, ['start', 'x', 'fix', 'auto']);
    assert.equal(started.status, 0, started.stderr);

    // pipeline-essentials AC-4: a pinned role is recorded only with an Opus id
    // and `--effort` equal to its pinned effort (any other effort is refused).
    const pinned = PINNED.has(role);
    const ids = (twice ? ['fixture-model-1', 'fixture-model-2'] : ['fixture-model-1']).map((id) =>
      pinned ? id.replace('fixture-', 'fixture-opus-') : id,
    );
    const flags = pinned ? ['--effort', String(row['expected: efforts[role]'])] : [];
    for (const id of ids) {
      const r = wf(root, ['model', role, id, ...flags]);
      assert.equal(r.status, 0, `wf model ${role} ${id}: ${r.stderr}`);
    }
    const state = JSON.parse(read(root, STATE));
    const expectedModel = { 'the id passed': ids[0], 'the second id': ids[1] }[row['expected: models[role]']];
    assert.ok(expectedModel, `AC-4: unknown models cell ${row['expected: models[role]']}`);
    assert.equal(state.models?.[role], expectedModel, 'models[role]');
    assert.equal(state.efforts?.[role], row['expected: efforts[role]'], 'efforts[role]');
    assert.deepEqual(Object.keys(state.efforts ?? {}), [role], 'one key, the exact role passed');
    assert.equal(effortOf(root, role), row['expected: efforts[role]'], 'effortOf(root, role)');
  });
}

// ---------------------------------------------------------------------- AC-5

// The `state` cell → the value of state.efforts (undefined = key absent).
function effortsOf(cell) {
  const c = String(cell);
  if (/^no `efforts`/.test(c)) return { absent: true };
  const m = c.match(/^`efforts` = (.*)$/);
  assert.ok(m, `AC-5: an efforts cell: ${c}`);
  if (m[1] === 'null') return { value: null };
  if (m[1] === 'list') return { value: ['high', 'xhigh'] };
  const obj = {};
  for (const pair of m[1].split(', ')) {
    const [k, v] = pair.split('→');
    assert.ok(k && v, `AC-5: a role→effort pair: ${pair}`);
    obj[k] = v;
  }
  return { value: obj };
}

// The object of the facts JSON that holds `models`.
function holderOf(node, key) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return null;
  if (Object.hasOwn(node, key)) return node;
  for (const v of Object.values(node)) {
    const found = holderOf(v, key);
    if (found) return found;
  }
  return null;
}

for (const row of specRows('agent-effort-reduce', 'AC-5')) {
  test(`AC-5.${row.ex}: ${row.state} → efforts ${row['expected: efforts in the JSON']}`, () => {
    const root = temp({ 'a.txt': 'one\n' });
    walkTo(root, 'tests', 'fix');
    const seed = effortsOf(row.state);
    const state = JSON.parse(read(root, STATE));
    state.models = { implementer: 'fixture-model-1' };
    delete state.efforts;
    if (!seed.absent) state.efforts = seed.value;
    write(root, STATE, JSON.stringify(state, null, 2) + '\n');

    const r = spawnSync('node', [join(root, '.claude', 'hooks', 'summary-facts.mjs')], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' },
    });
    assert.equal(r.status, 0, r.stderr);
    const facts = JSON.parse(r.stdout);
    const holder = holderOf(facts, 'models');
    assert.ok(holder, 'the facts expose models');
    assert.deepEqual(holder.models, state.models);
    const cell = row['expected: efforts in the JSON'];
    const expected = cell === 'the same object' ? seed.value : JSON.parse(spans(cell)[0]);
    assert.ok(Object.hasOwn(holder, 'efforts'), 'efforts sits next to models');
    assert.deepEqual(holder.efforts, expected);
  });
}

// ---------------------------------------------------------------------- AC-6

// A line with `xhigh` and the name `implementer` without `-deep` passes only
// if the same line also names the role `implementer-deep`.
function lineOk(line) {
  const bare = /(?<![\w-])implementer(?!-deep)(?![\w-])/.test(line);
  if (!/xhigh/.test(line) || !bare) return true;
  return line.includes('implementer-deep');
}

// AC-6.c checked the source repository's own docs/knowledge/pipeline.md; it is
// not a check of the engine.
for (const row of rowsOf('AC-6').filter((r) => r.ex !== 'c')) {
  test(`AC-6.${row.ex}: ${row.file} — ${row.expected}`, () => {
    const fileCell = String(row.file);
    const expected = String(row.expected);
    if (/^line /.test(fileCell)) {
      const [line] = spans(fileCell);
      const verdict = { passes: true, rejected: false }[expected];
      assert.ok(verdict !== undefined, `AC-6: unknown verdict ${expected}`);
      assert.equal(lineOk(line), verdict, line);
      return;
    }
    const [rel] = spans(fileCell);
    const abs = join(REPO, rel);
    assert.ok(existsSync(abs), `${rel} exists`);
    const text = readFileSync(abs, 'utf8');
    const clauses = [...expected.matchAll(/(does not )?contains? `([^`]+)`/g)];
    assert.ok(clauses.length > 0, `AC-6: a contains clause in the row: ${expected}`);
    for (const [, not, needle] of clauses) {
      if (not) assert.ok(!text.includes(needle), `${rel} does not contain ${needle}`);
      else assert.ok(text.includes(needle), `${rel} contains ${needle}`);
    }
    if (/no line rejected/.test(expected)) {
      const bad = text.split('\n').filter((l) => !lineOk(l));
      assert.deepEqual(bad, [], `${rel}: lines that name implementer at xhigh`);
    }
  });
}

// ----------------------------------------------------------------------- R-1

test('R-1: every agent in .claude/agents runs at low|medium|high|xhigh, a Sonnet agent at medium|high, and effortOf reads that effort', () => {
  const files = readdirSync(AGENTS).filter((f) => f.endsWith('.md'));
  assert.ok(files.length > 0, 'agents exist');
  for (const f of files) {
    const fm = frontmatter(agent(f));
    assert.ok(EFFORTS.includes(fm.effort), `${f}: effort ${fm.effort}`);
    if (fm.model === 'sonnet') assert.ok(['medium', 'high'].includes(fm.effort), `${f}: sonnet at ${fm.effort}`);
  }
  for (const f of files) {
    const fm = frontmatter(agent(f));
    const role = f.replace(/\.md$/, '');
    const e = effortOf(REPO, role);
    assert.equal(e, fm.effort, `effortOf(${role})`);
    assert.ok(EFFORTS.includes(e), `${role}: effort ${e}`);
    if (fm.model === 'sonnet') assert.ok(['medium', 'high'].includes(e), `${role}: sonnet at ${e}`);
  }
});
