// Item stage-runner-sem-espera-longa — `guard-long-wait.mjs` (PreToolUse Bash),
// its registration, the agent texts that feed it and the wait cap.
// Run: node --test .claude/hooks/guard-long-wait.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');
const GUARD = join(HOOKS, 'guard-long-wait.mjs');
const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const ticks = (cell) => [...String(cell).matchAll(/`([^`]+)`/g)].map((m) => m[1]);

// The frozen rows of stage-runner-sem-espera-longa carry the limit that
// stage-wait-under-180s replaced: the new limit comes from the rows of the new
// spec, and every other fact of the old rows still holds.
const DENY_ROW_TOKENS = ticks(specRows('stage-wait-under-180s', 'AC-2').find((r) => r.ex === 'a')['esperado']);
const LIMIT_MS = Number(DENY_ROW_TOKENS.find((t) => /^\d+$/.test(t)));
const AGENT_LIMIT_TOKEN = ticks(specRows('stage-wait-under-180s', 'AC-3').find((r) => r.ex === 'c')['esperado'])[0];
const currentLimit = (token) => (/^timeout: \d+$/.test(token) ? AGENT_LIMIT_TOKEN : token);

function run(input) {
  const r = spawnSync(process.execPath, [GUARD], { input, encoding: 'utf8', cwd: REPO });
  return { status: r.status, stdout: r.stdout ?? '' };
}

function event({ timeout, bg, command = 'node x.mjs', tool = 'Bash', ...who }) {
  // An explicit `agent: undefined` means a main-agent payload, without `agent_id`.
  const agent = 'agent' in who ? who.agent : 'a-1';
  const ev = { session_id: 's-1', hook_event_name: 'PreToolUse', tool_name: tool, tool_input: {} };
  if (agent !== undefined) ev.agent_id = agent;
  if (command !== undefined) ev.tool_input.command = command;
  if (timeout !== undefined) ev.tool_input.timeout = timeout;
  if (bg !== undefined) ev.tool_input.run_in_background = bg;
  return ev;
}

function expectDeny(r) {
  assert.equal(r.status, 0, 'exit 0 expected');
  let out;
  try {
    out = JSON.parse(r.stdout);
  } catch {
    assert.fail('stdout must be the deny JSON');
  }
  assert.deepEqual(Object.keys(out), ['hookSpecificOutput']);
  const h = out.hookSpecificOutput;
  assert.equal(h.hookEventName, 'PreToolUse');
  assert.equal(h.permissionDecision, 'deny');
  assert.equal(typeof h.permissionDecisionReason, 'string');
  return h.permissionDecisionReason;
}

function expectAllow(r) {
  assert.equal(r.status, 0, 'exit 0 expected');
  assert.equal(r.stdout, '', 'allow prints nothing');
}

const num = (cell) => {
  const c = String(cell).trim();
  if (c === 'ausente' || c === '—') return undefined;
  if (c === '`null`') return null;
  if (c.includes('em texto')) return ticks(c)[0].replace(/^"|"$/g, '');
  return Number(c);
};
const bool = (cell) => {
  const c = String(cell).trim();
  if (c === 'ausente' || c === '—') return undefined;
  if (c.includes('em texto')) return ticks(c)[0].replace(/^"|"$/g, '');
  return ticks(c)[0] === 'true';
};

// Row b allowed the old limit itself; stage-wait-under-180s AC-2.b and AC-2.c
// pin the new boundary and deny that value.
for (const row of specRows('stage-runner-sem-espera-longa', 'AC-3').filter((r) => r.ex !== 'b')) {
  test(`AC-3.${row.ex}: ${row.quem} timeout=${row.timeout} bg=${row.run_in_background} -> ${row['esperado']}`, () => {
    let input;
    if (row.quem.startsWith('stdin que não é JSON')) {
      input = 'not json {{';
    } else {
      const opts = { timeout: num(row.timeout), bg: bool(row.run_in_background) };
      opts.command = ticks(row.comando)[0];
      if (row.quem.startsWith('principal')) opts.agent = undefined;
      else if (row.quem.includes('`""`')) opts.agent = '';
      else if (row.quem.includes('`null`')) opts.agent = null;
      if (row.quem.includes('ferramenta')) opts.tool = ticks(row.quem)[0];
      const ev = event(opts);
      if (row.quem.includes('sem `tool_input`')) delete ev.tool_input;
      input = JSON.stringify(ev);
    }
    const r = run(input);
    if (row['esperado'].startsWith('nega')) {
      const reason = expectDeny(r);
      for (const w of ticks(row['esperado'])) assert.ok(reason.includes(w), `reason cites ${w}`);
    } else {
      assert.ok(row['esperado'].startsWith('permite'));
      expectAllow(r);
    }
  });
}

test('stage-wait-under-180s AC-2: the deny reason names wait-agent, run_in_background and the limit, and does not echo the command', () => {
  const reason = expectDeny(run(JSON.stringify(event({ timeout: 600000, command: 'node SECRETCMD.mjs' }))));
  for (const w of DENY_ROW_TOKENS) assert.ok(reason.includes(w), w);
  assert.ok(!reason.includes('SECRETCMD'));
});

test('R-1: the decision does not depend on the command text', () => {
  let seed = 12345;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const alphabet = ['sleep 600', "grep 'x' f", 'node a.mjs --wait', 'npm test', 'echo "$(date)"', '; rm -rf /', 'timeout 900 x', "a'b", 'é ü ñ'];
  const gen = () => Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join(' ');
  const configs = [
    { timeout: 600000, deny: true },
    { timeout: 120000, deny: false },
    { timeout: 600000, bg: true, deny: false },
  ];
  for (const cfg of configs) {
    for (let i = 0; i < 12; i++) {
      const r = run(JSON.stringify(event({ timeout: cfg.timeout, bg: cfg.bg, command: gen() })));
      if (cfg.deny) expectDeny(r);
      else expectAllow(r);
    }
  }
});

test('stage-wait-under-180s AC-2: WAIT_CAP_S fits under the hook limit', async () => {
  const mod = await import('./test-output.mjs');
  assert.equal(typeof mod.WAIT_CAP_S, 'number');
  assert.ok(LIMIT_MS > 0);
  assert.ok(mod.WAIT_CAP_S * 1000 < LIMIT_MS);
});

const read = (rel) => readFileSync(join(REPO, rel), 'utf8');
function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
const agentFiles = () => readdirSync(join(REPO, '.claude/agents')).filter((n) => n.endsWith('.md')).map((n) => join(REPO, '.claude/agents', n));

// Rows superseded by pipeline-essencial:
// - c, g: the two merged agent files are gone (pipeline-essencial AC-1.d, AC-1.e, AC-8.w, AC-8.x);
//   their wait rule lives in the base agents (rows b and f, and validator-judge.md of row e).
// - f: the cut (pipeline-essencial AC-7) moved validator-depth's test-run rules to
//   validator-judge.md, which validator-depth must read; row e pins the limit there.
const SUPERSEDED_AC2_GONE = new Set(['c', 'g']);
const AC2_RULE_IN_JUDGE = 'f';

for (const row of specRows('stage-runner-sem-espera-longa', 'AC-2')) {
  test(`AC-2.${row.ex}: ${row.arquivo}`, () => {
    const parts = row['esperado'].split(/sem /);
    const must = ticks(parts[0]).map(currentLimit);
    const banned = ticks(parts.slice(1).join(' '));
    if (SUPERSEDED_AC2_GONE.has(row.ex)) {
      assert.ok(!existsSync(join(REPO, ticks(row.arquivo)[0])), 'merged agent file is gone (pipeline-essencial AC-1)');
    } else if (row.ex === AC2_RULE_IN_JUDGE) {
      const text = read(ticks(row.arquivo)[0]);
      assert.ok(text.includes('`.claude/agents/validator-judge.md`'), 'validator-depth defers test runs to validator-judge.md');
      for (const b of banned) assert.ok(!text.includes(b), `no ${b}`);
      const judge = read('.claude/agents/validator-judge.md');
      for (const m of must) assert.ok(judge.includes(m), `validator-judge.md has ${m}`);
    } else if (row.ex === 'h') {
      const cited = ticks(row.arquivo)[1]; // [0] is the glob, [1] is what the file must cite
      const files = agentFiles().filter((f) => readFileSync(f, 'utf8').includes(cited));
      assert.ok(files.length > 0);
      for (const f of files) for (const m of must) assert.ok(readFileSync(f, 'utf8').includes(m), `${f} has ${m}`);
    } else if (row.ex === 'i') {
      const files = [...agentFiles(), ...walk(join(REPO, '.claude/skills/_pipeline'))];
      for (const f of files) for (const b of ticks(row['esperado'])) assert.ok(!readFileSync(f, 'utf8').includes(b), `${f} must not have ${b}`);
    } else {
      const text = read(ticks(row.arquivo)[0]);
      for (const m of must) assert.ok(text.includes(m), `has ${m}`);
      for (const b of banned) assert.ok(!text.includes(b), `no ${b}`);
    }
  });
}

const settings = () => JSON.parse(read('.claude/settings.json'));
const preCommands = () => (settings().hooks.PreToolUse ?? []).flatMap((e) => (e.hooks ?? []).map((h) => ({ matcher: e.matcher, command: h.command })));

for (const row of specRows('stage-runner-sem-espera-longa', 'AC-4')) {
  test(`AC-4.${row.ex}: ${row.onde}`, () => {
    const t = ticks(row['esperado']);
    if (row.ex === 'a') {
      assert.ok(preCommands().some((h) => h.matcher === 'Bash' && h.command === t[1]));
    } else if (row.ex === 'b') {
      assert.ok(settings().permissions.allow.includes(t[0]));
    } else {
      // pipeline-essencial AC-5 merged the separate test filter into bash-output-filter.mjs and
      // deleted its file (AC-1.c): a named hook whose file is gone must no longer be registered.
      const live = t.filter((name) => existsSync(join(HOOKS, name)));
      assert.ok(live.length > 0);
      for (const name of t) {
        const registered = preCommands().some((h) => h.command.includes(name));
        assert.equal(registered, live.includes(name), name);
      }
    }
  });
}

test('pipeline-essencial AC-5: guard-long-wait runs in a PreToolUse group before the Bash group of bash-output-filter', () => {
  const groups = settings().hooks.PreToolUse;
  const at = (name, matcher) => groups.findIndex((e) => (matcher === undefined || e.matcher === matcher) && (e.hooks ?? []).some((h) => h.command.includes(name)));
  const filter = at('bash-output-filter.mjs', 'Bash');
  assert.ok(filter >= 0, 'bash-output-filter.mjs is registered on Bash');
  for (const guard of ['guard-heavy.mjs', 'guard-long-wait.mjs']) {
    const i = at(guard);
    assert.ok(i >= 0 && i < filter, `${guard} comes before bash-output-filter.mjs`);
  }
});

for (const row of specRows('stage-runner-sem-espera-longa', 'AC-8')) {
  test(`AC-8.${row.ex}: ${row.onde}`, () => {
    const token = currentLimit(ticks(row['esperado']).at(-1));
    const text = read(ticks(row.onde)[0]);
    if (row.ex === 'c') {
      const line = text.split('\n').find((l) => l.includes('Subagents poll'));
      assert.ok(line, 'a Subagents poll line exists');
      assert.ok(line.includes(token));
    } else {
      assert.ok(text.includes(token));
    }
  });
}

test('stage-wait-under-180s AC-2: the deny reason keeps wait-agent for a worker transcript and sends a long command to wait --tag', () => {
  const reason = expectDeny(run(JSON.stringify(event({ timeout: 300000, command: 'node SECRETCMD.mjs' }))));
  assert.ok(reason.includes('wait-agent <transcript file>'), reason);
  assert.ok(reason.includes("only a worker's transcript"), reason);
  assert.ok(!reason.includes('the same way'), reason);
  for (const w of ['run_in_background: true', 'TEST_TAG=<tag>', 'test-output.mjs wait --tag <tag>', String(LIMIT_MS)]) assert.ok(reason.includes(w), w);
  assert.ok(!reason.includes('SECRETCMD'));
});

for (const row of specRows('stage-wait-under-180s', 'AC-2')) {
  test(`stage-wait-under-180s AC-2.${row.ex}: ${row.quem} timeout=${row.timeout} bg=${row.run_in_background} -> ${row['esperado']}`, () => {
    const opts = { timeout: num(row.timeout), bg: bool(row.run_in_background) };
    if (row.quem.startsWith('principal')) opts.agent = undefined;
    const r = run(JSON.stringify(event(opts)));
    if (row['esperado'].startsWith('nega')) {
      const reason = expectDeny(r);
      for (const w of ticks(row['esperado'])) assert.ok(reason.includes(w), `reason cites ${w}`);
    } else {
      assert.ok(row['esperado'].startsWith('permite'));
      expectAllow(r);
    }
  });
}

// pipeline-essencial AC-7 cut the card `docs/knowledge/pipeline.md` to a short card (<= 2,000 words):
// the wait rules it repeated (the limit of AC-3.e, the wait-agent exit 3 of AC-7.c) now live only in
// the slice the agents read, `validation-mechanic.md`; the card still must not carry the old values.
const CARD = 'docs/knowledge/pipeline.md';
const WAIT_SLICE = '.claude/skills/_pipeline/stages/validation-mechanic.md';
const cardOrSlice = (rel) => (rel === CARD ? WAIT_SLICE : rel);

for (const row of specRows('stage-wait-under-180s', 'AC-3')) {
  test(`stage-wait-under-180s AC-3.${row.ex}: ${row.arquivo}`, () => {
    const parts = row['esperado'].split(/sem /);
    const must = ticks(parts[0]);
    const banned = ticks(parts.slice(1).join(' '));
    if (ticks(row.arquivo)[0] === CARD) {
      const card = read(CARD);
      const slice = read(WAIT_SLICE);
      for (const m of must) assert.ok(slice.includes(m), `${WAIT_SLICE} has ${m}`);
      for (const b of banned) {
        assert.ok(!card.includes(b), `card: no ${b}`);
        assert.ok(!slice.includes(b), `slice: no ${b}`);
      }
    } else if (row.ex === 'a' || row.ex === 'b') {
      const cited = row.ex === 'a' ? ticks(row.arquivo)[1] : undefined;
      const files = agentFiles().filter((f) => cited === undefined || readFileSync(f, 'utf8').includes(cited));
      assert.ok(files.length > 0);
      for (const f of files) {
        const text = readFileSync(f, 'utf8');
        for (const m of must) assert.ok(text.includes(m), `${f} has ${m}`);
        for (const b of banned) assert.ok(!text.includes(b), `${f} must not have ${b}`);
      }
    } else {
      const text = read(ticks(row.arquivo)[0]);
      for (const m of must) assert.ok(text.includes(m), `has ${m}`);
      for (const b of banned) assert.ok(!text.includes(b), `no ${b}`);
    }
  });
}

for (const row of specRows('stage-wait-under-180s', 'AC-7')) {
  test(`stage-wait-under-180s AC-7.${row.ex}: ${row.arquivo}`, () => {
    const text = read(cardOrSlice(ticks(row.arquivo)[0]));
    if (row.ex === 'a') {
      for (const m of ticks(row['esperado'])) assert.ok(text.includes(m), `has ${m}`);
      assert.match(text, /(relaunch|re-launch)[^\n]{0,80}\bonce\b|\bonce\b[^\n]{0,80}relaunch/i);
    } else if (row.ex === 'b') {
      for (const m of ticks(row['esperado'])) assert.ok(text.includes(m), `has ${m}`);
    } else {
      // The slice is hard-wrapped: the tie is checked inside its `**Subagents poll.**` paragraph.
      const poll = text.split(/\n\s*\n/).find((p) => p.startsWith('**Subagents poll.**'));
      assert.ok(poll, 'the Subagents poll paragraph exists');
      assert.match(poll.replace(/\s*\n\s*/g, ' '), /wait-agent[^.]*exit 3/, 'the paragraph ties wait-agent to exit 3');
    }
  });
}

test('stage-runner-sem-espera-longa AC-3: an agent_id that is not text is no subagent, whatever its truthiness', () => {
  for (const agent of [123, true, { id: 'a-1' }, ['a-1']]) {
    expectAllow(run(JSON.stringify(event({ agent, timeout: 300000 }))));
  }
  expectDeny(run(JSON.stringify(event({ agent: 'a-1', timeout: 300000 }))));
});

test('stage-runner-sem-espera-longa AC-3: a timeout that parses to Infinity is not a number that counts', () => {
  const raw = JSON.stringify(event({ timeout: 'OVERFLOW' })).replace('"OVERFLOW"', '1e999');
  assert.equal(JSON.parse(raw).tool_input.timeout, Infinity);
  expectAllow(run(raw));
});

test('stage-wait-under-180s AC-2: the deny reason gives wait-agent its Bash timeout', () => {
  const reason = expectDeny(run(JSON.stringify(event({ timeout: 300000 }))));
  assert.ok(reason.includes(`wait-agent <transcript file>\` with the Bash tool \`timeout: ${LIMIT_MS}\``), reason);
});

test('stage-wait-under-180s AC-3: the texts give wait-agent its Bash timeout and say what the harness does with a long call', () => {
  const flat = (text) => text.replace(/\s*\n\s*/g, ' ');
  for (const f of agentFiles()) {
    const text = flat(readFileSync(f, 'utf8'));
    assert.ok(!text.includes('kills a wait'), `${f}: the harness moves the call, it does not kill it`);
    if (text.includes('default 120 s')) assert.ok(text.includes('default 120 s the harness moves a wait of up to 170 s to the background'), f);
  }
  assert.ok(read('.claude/agents/pipeline-stage.md').includes(`wait-agent <output file>\` with the Bash tool \`${AGENT_LIMIT_TOKEN}\``));
  const mechanic = read('.claude/skills/_pipeline/stages/validation-mechanic.md');
  assert.ok(!mechanic.includes('not woken'));
  assert.ok(!mechanic.includes('polls its output file'));
  const worker = mechanic.split('\n').find((l) => l.includes('Subagents poll'));
  assert.ok(worker.includes('wait-agent') && worker.includes(AGENT_LIMIT_TOKEN), worker);
  const heavy = flat(mechanic.split(/\n\s*\n/).find((p) => p.startsWith('**Subagents poll.**')));
  for (const w of ['TEST_TAG=<tag>', 'test-output.mjs wait --tag <tag>', AGENT_LIMIT_TOKEN, 'cannot rely on a notice']) assert.ok(heavy.includes(w), w);
  // The card's paragraph on how wait-agent reads a paused worker went with the cut of the card
  // (pipeline-essencial AC-7, card <= 2,000 words).
});
