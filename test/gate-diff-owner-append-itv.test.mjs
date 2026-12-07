// Fix gate-diff-owner-append — AC-3 (interview-record.mjs picks the report: payload, transcript,
// re-read up to 3 s), AC-4 (one run per agent_id, closed run fields), AC-5 (interviewStatus ignores
// a late null run). Rows come from spec-rows/gate-diff-owner-append.json.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-diff-owner-append-itv.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { writeFileSync, appendFileSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { specsRepo, seedInterview, readInterview, currentState, cleanup } from './specs-ask-many-questions-kit.mjs';
import { interviewStatus } from './interview.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SLUG = 'gate-diff-owner-append';
const HOOK = 'interview-record.mjs';
const STATE_DIR = '.claude/state';

after(() => cleanup());

let sharedRepo;
const sharedRoot = async () => (sharedRepo ??= (await specsRepo()).root);
let seq = 0;

const ticks = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const NAMES = { scope: 'interview-scope', edges: 'interview-edges', tenancy: 'interview-tenancy' };

const report = (n, checklist = 'interview-scope') => `MODEL: claude-fixture\nCHECKLIST: ${checklist}\nNEW: ${n}`;
const partial = (checklist = 'interview-scope') => `MODEL: claude-fixture\nCHECKLIST: ${checklist}`;
const asst = (content) => ({ type: 'assistant', message: { role: 'assistant', content } });
const textE = (text) => asst([{ type: 'text', text }]);
const handE = (message) => asst([{ type: 'tool_use', id: 'tu', name: 'SubagentHandback', input: { message } }]);
const promptE = (checklist = 'interview-scope') => ({ type: 'user', message: { role: 'user', content: `Item x\nCHECKLIST: ${checklist}` } });

// Spawns the hook; `later` = [{ t, do(tpath) }] run on timers counted from the spawn.
function runHook(root, { entries, payloadExtra, later = [], agentType = 'spec-questioner' }) {
  const tpath = join(root, STATE_DIR, `gdoa-${seq++}.jsonl`);
  mkdirSync(join(root, STATE_DIR), { recursive: true });
  writeFileSync(tpath, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const payload = { hook_event_name: 'SubagentStop', session_id: 's-1', cwd: root, agent_type: agentType, agent_transcript_path: tpath, ...payloadExtra };
  return new Promise((res) => {
    const t0 = Date.now();
    const p = spawn('node', [join(root, '.claude', 'hooks', HOOK)], { cwd: root });
    let stderr = '';
    p.stderr.on('data', (d) => (stderr += d));
    for (const l of later) setTimeout(() => l.do(tpath), l.t);
    p.on('close', (status) => res({ status, stderr, ms: Date.now() - t0 }));
    p.stdin.end(JSON.stringify(payload));
  });
}

// ---- AC-3 --------------------------------------------------------------------

// Per-row builder: the prose of the row is the spec, this is the test code.
const append = (line) => (tpath) => appendFileSync(tpath, JSON.stringify(line) + '\n');
const AC3 = {
  a: { entries: [handE(report(2))], last: report(5) },
  b: { entries: [handE(partial())], last: report(1) },
  c: { entries: [], last: report(0) },
  d: { entries: [handE(partial())], last: '', later: [{ t: 500, do: append(handE(report(3))) }] },
  e: { entries: [], last: undefined, later: [{ t: 800, do: append(textE(report(0))) }] },
  f: { entries: [handE(partial())], last: '', later: [{ t: 500, do: append(textE(partial())) }, { t: 1500, do: append(handE(report(4))) }] },
  g: { entries: [handE(partial())], last: '' },
  h: { entries: [handE(partial())], last: 'Done.' },
  i: { entries: [handE(report(0, 'interview-edges'))], last: '' },
  j: { entries: [handE(partial())], last: '', later: [{ t: 3500, do: append(handE(report(2))) }] },
  k: { entries: [handE(`${partial()}\nNEW: many`)], last: report(1) },
  l: { entries: [handE(partial())], last: report(0, 'interview-edges') },
  m: { entries: [handE(partial())], last: 42 },
  n: { entries: [handE(report(2))], last: undefined },
  o: { entries: [handE(partial())], last: '', later: [{ t: 300, do: (tpath) => rmSync(tpath, { force: true }) }] },
  p: {
    entries: [handE(partial())],
    last: '',
    later: [
      { t: 300, do: (tpath) => appendFileSync(tpath, JSON.stringify(handE(report(1))).slice(0, 40)) },
      { t: 900, do: (tpath) => appendFileSync(tpath, JSON.stringify(handE(report(1))).slice(40) + '\n') },
    ],
  },
  q: { entries: [handE(report(2)), handE(partial())], last: 'Done.' },
};

for (const row of specRows('gate-diff-owner-append', 'AC-3')) {
  test(`AC-3 ${row.ex}: ${row['last candidate at the trigger']} / ${row['arrives later']} → ${row['expected: `newCount`']}`, async () => {
    const b = AC3[row.ex];
    assert.ok(b, `builder for row ${row.ex}`);
    const root = await sharedRoot();
    rmSync(join(root, STATE_DIR, 'interview.json'), { force: true });
    const payloadExtra = b.last === undefined ? {} : { last_assistant_message: b.last };
    const r = await runHook(root, { entries: [promptE(), ...b.entries], payloadExtra, later: b.later });
    assert.equal(r.status, 0, r.stderr);
    const interview = readInterview(root);
    assert.equal(interview?.runs?.length, 1, 'one run recorded');
    const want = ticks(row['expected: `newCount`'])[0];
    assert.equal(interview.runs[0].newCount, want === 'null' ? null : Number(want));
    const t = row['expected: time until recorded'];
    const lower = /≥ ([\d.]+) s/.exec(t);
    if (lower) assert.ok(r.ms >= Number(lower[1]) * 1000, `time >= ${lower[0]} (took ${r.ms} ms)`);
    if (/< 3 s/.test(t)) assert.ok(r.ms < 3000, `time < 3 s (took ${r.ms} ms)`);
  });
}

// ---- AC-4 --------------------------------------------------------------------

const AT_OLD = '2026-11-11T10:00:00Z';
// "`A`:scope `2`, (no agent):edges `0`" -> [{ agent, checklist, newCount }]
function runsOfCell(cell) {
  const clean = String(cell).replace(/ from another `startToken`/, '').replace(/\((?!no agent)[^)]*\)/g, '');
  const out = [];
  for (const part of clean.split(/, (?=`\w+`:|\(no agent\):)/)) {
    const m = /^(?:`(\w+)`|\(no agent\)):(scope|edges|tenancy) `(\d+|null)`/.exec(part.trim());
    if (!m) continue;
    out.push({ agent: m[1], checklist: NAMES[m[2]], newCount: m[3] === 'null' ? null : Number(m[3]) });
  }
  return out;
}
const AGENT_ID = { f: undefined, h: '', k: '  ', l: 7 };

for (const row of specRows('gate-diff-owner-append', 'AC-4')) {
  test(`AC-4 ${row.ex}: ${row['runs before, in order']} + ${row['trigger']} → ${row['expected: runs after, in order']}`, async () => {
    const root = await sharedRoot();
    const before = runsOfCell(row['runs before, in order']);
    const startOver = row.ex === 'i' ? { startToken: 'old-token' } : {};
    rmSync(join(root, STATE_DIR, 'interview.json'), { force: true });
    if (before.length) seedInterview(root, before.map((r) => ({ checklist: r.checklist, newCount: r.newCount, ...(r.agent ? { agent: r.agent } : {}) })), startOver);

    const m = /(scope|edges|tenancy) `(\d+|null)`/.exec(row['trigger']);
    const checklist = NAMES[m[1]];
    const newCount = m[2] === 'null' ? null : Number(m[2]);
    const idCell = /^`(\w+)` (?:scope|edges|tenancy)/.exec(row['trigger']);
    const agentId = idCell ? idCell[1] : AGENT_ID[row.ex];
    const msg = newCount === null ? 'Done.' : report(newCount, checklist);
    const payloadExtra = { last_assistant_message: msg, ...(agentId === undefined ? {} : { agent_id: agentId }) };
    const entries = [promptE(checklist), ...(newCount === null ? [] : [handE(msg)])];
    const r = await runHook(root, { entries, payloadExtra });
    assert.equal(r.status, 0, r.stderr);

    const got = readInterview(root);
    assert.equal(got.startToken, currentState(root).startToken);
    const want = runsOfCell(row['expected: runs after, in order']);
    assert.deepEqual(
      got.runs.map((x) => ({ agent: x.agent, checklist: x.checklist, newCount: x.newCount })),
      want.map((x) => ({ agent: x.agent, checklist: x.checklist, newCount: x.newCount })),
      'runs after',
    );
    for (const x of got.runs) {
      assert.deepEqual(Object.keys(x).filter((k) => !['agent', 'checklist', 'newCount', 'specWritten', 'at'].includes(k)), [], 'only closed fields');
      assert.equal('agent' in x, typeof x.agent === 'string', 'agent only when a string');
    }
    // the fired run: updated in place (new `at`) unless the old one was kept (c) or there was no old run to update
    const fired = got.runs.find((x) => x.agent === agentId && typeof agentId === 'string' && agentId.trim() !== '');
    if (['b', 'd', 'e', 'j'].includes(row.ex)) assert.notEqual(fired.at, AT_OLD, 'at of the new trigger');
    if (row.ex === 'c') assert.equal(fired.at, AT_OLD, 'recorded intact, at included');
  });
}

// ---- AC-5 --------------------------------------------------------------------

function runsOf(cell) {
  const runs = [];
  for (const part of ticks(cell)) {
    for (const tok of part.split(/\s+/).filter(Boolean)) {
      const m = /^(scope|edges|tenancy):(\d+|null)(\*)?$/.exec(tok);
      assert.ok(m, `unreadable run token: ${tok}`);
      runs.push({ checklist: NAMES[m[1]], newCount: m[2] === 'null' ? null : Number(m[2]), specWritten: Boolean(m[3]), at: AT_OLD });
    }
  }
  return runs;
}

for (const row of specRows('gate-diff-owner-append', 'AC-5')) {
  test(`AC-5 ${row.ex}: interviewStatus(${row['runs, in order']})`, () => {
    assert.deepEqual(interviewStatus(runsOf(row['runs, in order'])), {
      passes: Number(ticks(row['expected: `passes`'])[0]),
      dry: ticks(row['expected: `dry`'])[0] === 'true',
      late: Number(ticks(row['expected: `late`'])[0]),
      invalid: Number(ticks(row['expected: `invalid`'])[0]),
    });
  });
}

void readFileSync;
